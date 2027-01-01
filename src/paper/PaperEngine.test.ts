import { describe, expect, it } from 'vitest';
import { DEFAULT_PAPER_OPTIONS, PaperEngine } from './PaperEngine';
import type { PaperControl } from './paperTypes';

const CONTROLS: PaperControl[] = [
  {
    id: 'pad-1',
    kind: 'trackpad',
    label: 'TRACKPAD',
    action: 'mouse_trackpad',
    bounds: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 },
  },
  {
    id: 'btn-play',
    kind: 'button',
    label: 'PLAY',
    action: 'play_pause',
    bounds: { x: 0.7, y: 0.2, width: 0.15, height: 0.15 },
  },
  {
    id: 'slider-vol',
    kind: 'slider',
    label: 'VOLUME',
    action: 'volume_slider',
    bounds: { x: 0.2, y: 0.7, width: 0.5, height: 0.1 },
    value: 0.5,
  },
];

describe('PaperOS PaperEngine', () => {
  it('emits relative mouse movement and left click on pinch inside paper trackpad', () => {
    const engine = new PaperEngine();
    engine.processFinger({ x: 0.3, y: 0.3, z: 0 }, 'point', CONTROLS, 100, DEFAULT_PAPER_OPTIONS);
    const moved = engine.processFinger({ x: 0.4, y: 0.35, z: 0 }, 'point', CONTROLS, 133, DEFAULT_PAPER_OPTIONS);

    expect(moved.activeControlId).toBe('pad-1');
    const moveEv = moved.events.find((e) => e.type === 'move_rel');
    expect(moveEv).toBeDefined();
    if (moveEv && moveEv.type === 'move_rel') {
      expect(moveEv.dx).toBeGreaterThan(0);
      expect(moveEv.dy).toBeGreaterThan(0);
    }

    const clicked = engine.processFinger({ x: 0.4, y: 0.35, z: 0 }, 'pinch', CONTROLS, 500, DEFAULT_PAPER_OPTIONS);
    expect(clicked.events.some((e) => e.type === 'click')).toBe(true);
  });

  it('triggers drawn paper button on dwell and respects cooldown', () => {
    const engine = new PaperEngine();
    const r1 = engine.processFinger({ x: 0.75, y: 0.25, z: 0 }, 'point', CONTROLS, 100, DEFAULT_PAPER_OPTIONS);
    expect(r1.events.length).toBe(0);

    const r2 = engine.processFinger({ x: 0.75, y: 0.25, z: 0 }, 'point', CONTROLS, 320, DEFAULT_PAPER_OPTIONS);
    expect(r2.events.some((e) => e.type === 'button' && e.action === 'play_pause')).toBe(true);
  });

  it('maps horizontal fingertip position onto drawn paper slider (0..1)', () => {
    const engine = new PaperEngine();
    const res = engine.processFinger({ x: 0.45, y: 0.75, z: 0 }, 'point', CONTROLS, 100, DEFAULT_PAPER_OPTIONS);
    expect(res.sliderUpdates[0]?.value).toBeCloseTo(0.5, 1);
  });
});

