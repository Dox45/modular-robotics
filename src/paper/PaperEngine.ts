import { clamp } from '../shared/math';
import type { GestureType, Vec3 } from '../shared/types';
import type { PaperControl, PaperOutputEvent } from './paperTypes';

export interface PaperTrackingOptions {
  trackpadMode: 'relative' | 'absolute';
  sensitivity: number; // 0.5 .. 3.0
  buttonDwellMs: number; // e.g. 180ms
  buttonCooldownMs: number; // e.g. 650ms
}

export const DEFAULT_PAPER_OPTIONS: PaperTrackingOptions = {
  trackpadMode: 'relative',
  sensitivity: 1.6,
  buttonDwellMs: 180,
  buttonCooldownMs: 650,
};

export function pointInBox(
  x: number,
  y: number,
  box: { x: number; y: number; width: number; height: number },
  padding = 0.012,
): boolean {
  return (
    x >= box.x - padding &&
    x <= box.x + box.width + padding &&
    y >= box.y - padding &&
    y <= box.y + box.height + padding
  );
}

/**
 * Pure, deterministic fingertip-to-paper-control interpreter.
 * Maps live MediaPipe fingertip coordinates onto Gemini-detected paper trackpads,
 * buttons, sliders, and scroll pads at 30-60fps with zero extra API calls.
 */
export class PaperEngine {
  private lastTrackpadPos: { x: number; y: number } | null = null;
  private lastScrollY: number | null = null;
  private wasPinching = false;
  private lastClickMs = 0;

  private hoveredButtonId: string | null = null;
  private hoveredButtonSinceMs = 0;
  private buttonLastFired = new Map<string, number>();

  public reset(): void {
    this.lastTrackpadPos = null;
    this.lastScrollY = null;
    this.wasPinching = false;
    this.hoveredButtonId = null;
    this.hoveredButtonSinceMs = 0;
  }

  public processFinger(
    fingerTip: Vec3 | null,
    gesture: GestureType,
    controls: PaperControl[],
    timestampMs: number,
    options: PaperTrackingOptions = DEFAULT_PAPER_OPTIONS,
  ): {
    events: PaperOutputEvent[];
    activeControlId: string | null;
    sliderUpdates: Array<{ id: string; value: number }>;
  } {
    const events: PaperOutputEvent[] = [];
    const sliderUpdates: Array<{ id: string; value: number }> = [];

    if (!fingerTip || gesture === 'open_palm') {
      this.lastTrackpadPos = null;
      this.lastScrollY = null;
      this.wasPinching = false;
      this.hoveredButtonId = null;
      return { events, activeControlId: null, sliderUpdates };
    }

    const fx = clamp(fingerTip.x, 0, 1);
    const fy = clamp(fingerTip.y, 0, 1);
    const isPinching = gesture === 'pinch';

    // Find which paper control the fingertip is currently over
    const hit = controls.find((c) => pointInBox(fx, fy, c.bounds));
    if (!hit) {
      this.lastTrackpadPos = null;
      this.lastScrollY = null;
      this.hoveredButtonId = null;
      this.wasPinching = isPinching;
      return { events, activeControlId: null, sliderUpdates };
    }

    // 1. PAPER TRACKPAD -> Move real OS mouse + pinch-to-click
    if (hit.kind === 'trackpad') {
      this.hoveredButtonId = null;
      this.lastScrollY = null;

      const relX = clamp((fx - hit.bounds.x) / Math.max(hit.bounds.width, 0.05), 0, 1);
      const relY = clamp((fy - hit.bounds.y) / Math.max(hit.bounds.height, 0.05), 0, 1);

      if (options.trackpadMode === 'absolute') {
        events.push({ type: 'move_abs', nx: relX, ny: relY });
      } else {
        if (this.lastTrackpadPos) {
          const dx = (relX - this.lastTrackpadPos.x) * 1400 * options.sensitivity;
          const dy = (relY - this.lastTrackpadPos.y) * 900 * options.sensitivity;
          if (Math.hypot(dx, dy) > 1.2) {
            events.push({ type: 'move_rel', dx: Math.round(dx), dy: Math.round(dy) });
          }
        }
        this.lastTrackpadPos = { x: relX, y: relY };
      }

      if (isPinching && !this.wasPinching && timestampMs - this.lastClickMs > 320) {
        events.push({ type: 'click', button: 'left' });
        this.lastClickMs = timestampMs;
      }
      this.wasPinching = isPinching;
      return { events, activeControlId: hit.id, sliderUpdates };
    }

    // 2. PAPER SCROLL PAD -> Slide up/down to scroll OS window
    if (hit.kind === 'scroll_pad') {
      this.lastTrackpadPos = null;
      this.hoveredButtonId = null;
      const relY = clamp((fy - hit.bounds.y) / Math.max(hit.bounds.height, 0.05), 0, 1);
      if (this.lastScrollY !== null) {
        const delta = relY - this.lastScrollY;
        if (Math.abs(delta) > 0.035) {
          events.push({ type: 'scroll', dy: delta > 0 ? -2 : 2 });
          this.lastScrollY = relY;
        }
      } else {
        this.lastScrollY = relY;
      }
      this.wasPinching = isPinching;
      return { events, activeControlId: hit.id, sliderUpdates };
    }

    // 3. PAPER SLIDER -> Continuous 0..1 value (volume, brightness, synth)
    if (hit.kind === 'slider') {
      this.lastTrackpadPos = null;
      this.lastScrollY = null;
      this.hoveredButtonId = null;

      const isHorizontal = hit.bounds.width >= hit.bounds.height;
      const val = isHorizontal
        ? clamp((fx - hit.bounds.x) / Math.max(hit.bounds.width, 0.04), 0, 1)
        : clamp(1 - (fy - hit.bounds.y) / Math.max(hit.bounds.height, 0.04), 0, 1);

      const rounded = Math.round(val * 100) / 100;
      sliderUpdates.push({ id: hit.id, value: rounded });
      events.push({ type: 'slider', controlId: hit.id, action: hit.action, value: rounded });
      this.wasPinching = isPinching;
      return { events, activeControlId: hit.id, sliderUpdates };
    }

    // 4. PAPER BUTTON -> Tap/dwell or pinch to trigger real OS shortcut / audio
    if (hit.kind === 'button') {
      this.lastTrackpadPos = null;
      this.lastScrollY = null;

      if (this.hoveredButtonId !== hit.id) {
        this.hoveredButtonId = hit.id;
        this.hoveredButtonSinceMs = timestampMs;
      }

      const lastFired = this.buttonLastFired.get(hit.id) ?? -Infinity;
      const canFire = timestampMs - lastFired >= options.buttonCooldownMs;
      const dwellReady = timestampMs - this.hoveredButtonSinceMs >= options.buttonDwellMs;
      const pinchTriggered = isPinching && !this.wasPinching;

      if (canFire && (dwellReady || pinchTriggered)) {
        this.buttonLastFired.set(hit.id, timestampMs);
        this.hoveredButtonSinceMs = timestampMs + options.buttonCooldownMs;
        events.push({
          type: 'button',
          controlId: hit.id,
          label: hit.label,
          action: hit.action,
          noteHz: hit.noteHz,
        });
      }

      this.wasPinching = isPinching;
      return { events, activeControlId: hit.id, sliderUpdates };
    }

    this.wasPinching = isPinching;
    return { events, activeControlId: hit.id, sliderUpdates };
  }
}

export const paperEngine = new PaperEngine();
