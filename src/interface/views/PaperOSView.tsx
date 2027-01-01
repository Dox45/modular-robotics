import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Loader2,
  MousePointer2,
  PlusSquare,
  Power,
  ScanLine,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../../shared/store';
import { perceptionEngine } from '../../perception/PerceptionEngine';
import type { OSBridgeStatus, PaperControl } from '../../paper/paperTypes';
import { DEFAULT_PAPER_OPTIONS, paperEngine } from '../../paper/PaperEngine';
import { osControlClient } from '../../paper/OSControlClient';

export const PaperOSView: React.FC<{ onInitCamera: () => Promise<void> }> = ({ onInitCamera }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const gestureEvent = useAppStore((s) => s.gestureEvent);
  const pushFeedback = useAppStore((s) => s.pushFeedback);

  const [controls, setControls] = useState<PaperControl[]>([]);
  const [scanSummary, setScanSummary] = useState<string>('');
  const [isScanning, setIsScanning] = useState(false);
  const [osControlEnabled, setOsControlEnabled] = useState(false);
  const [trackpadMode, setTrackpadMode] = useState<'relative' | 'absolute'>('relative');
  const [osStatus, setOsStatus] = useState<OSBridgeStatus | null>(null);
  const [activeControlId, setActiveControlId] = useState<string | null>(null);
  const [flashedId, setFlashedId] = useState<string | null>(null);
  const [virtualCursor, setVirtualCursor] = useState({ x: 50, y: 50, clicking: false });
  const [lastEventText, setLastEventText] = useState<string>('Show a hand-drawn trackpad or buttons to the camera and click Scan Paper.');

  // Manual box drawing state
  const [manualDrawMode, setManualDrawMode] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);

  // Attach live camera stream to stage video
  useEffect(() => {
    if (cameraStatus === 'active' && videoRef.current) {
      perceptionEngine.attachVideoElement(videoRef.current);
    }
  }, [cameraStatus]);

  // Check backend OS mouse driver status
  useEffect(() => {
    void osControlClient.checkStatus().then(setOsStatus);
  }, []);

  // Connect / disconnect OS WebSocket when Real OS Control is toggled
  useEffect(() => {
    if (osControlEnabled) {
      osControlClient.connect();
    } else {
      osControlClient.disconnect();
    }
    return () => osControlClient.disconnect();
  }, [osControlEnabled]);

  // Emergency Pause with Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && osControlEnabled) {
        setOsControlEnabled(false);
        pushFeedback('Real OS Mouse paused (Escape)', 'system', 'warning');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [osControlEnabled, pushFeedback]);

  // Process live MediaPipe index fingertip against detected paper controls at 30fps
  useEffect(() => {
    if (controls.length === 0) return;

    const finger = gestureEvent && gestureEvent.handCount > 0 ? gestureEvent.indexTipPosition : null;
    const gesture = gestureEvent?.gestureType ?? 'none';

    const { events, activeControlId: activeId, sliderUpdates } = paperEngine.processFinger(
      finger,
      gesture,
      controls,
      gestureEvent?.timestamp ?? performance.now(),
      { ...DEFAULT_PAPER_OPTIONS, trackpadMode },
    );

    setActiveControlId(activeId);

    if (sliderUpdates.length > 0) {
      setControls((prev) =>
        prev.map((c) => {
          const upd = sliderUpdates.find((u) => u.id === c.id);
          return upd ? { ...c, value: upd.value } : c;
        }),
      );
    }

    for (const ev of events) {
      if (osControlEnabled) {
        osControlClient.sendEvent(ev);
      }

      if (ev.type === 'move_rel') {
        setVirtualCursor((prev) => ({
          x: Math.max(2, Math.min(98, prev.x + ev.dx * 0.08)),
          y: Math.max(2, Math.min(98, prev.y + ev.dy * 0.1)),
          clicking: false,
        }));
        setLastEventText(`TRACKPAD MOVE (${ev.dx > 0 ? '+' : ''}${ev.dx}, ${ev.dy > 0 ? '+' : ''}${ev.dy})`);
      } else if (ev.type === 'move_abs') {
        setVirtualCursor({ x: ev.nx * 100, y: ev.ny * 100, clicking: false });
        setLastEventText(`TRACKPAD ABS (${Math.round(ev.nx * 100)}%, ${Math.round(ev.ny * 100)}%)`);
      } else if (ev.type === 'click') {
        osControlClient.playTactileTone(880, 0.04);
        setVirtualCursor((prev) => ({ ...prev, clicking: true }));
        setTimeout(() => setVirtualCursor((prev) => ({ ...prev, clicking: false })), 180);
        setLastEventText('TRACKPAD LEFT CLICK');
      } else if (ev.type === 'scroll') {
        setLastEventText(`SCROLL ${ev.dy > 0 ? 'UP' : 'DOWN'}`);
      } else if (ev.type === 'button') {
        osControlClient.playTactileTone(ev.noteHz ?? 620, 0.09);
        setFlashedId(ev.controlId);
        setTimeout(() => setFlashedId((cur) => (cur === ev.controlId ? null : cur)), 260);
        setLastEventText(`BUTTON TRIGGERED: ${ev.label} (${ev.action})`);
        pushFeedback(`Paper button "${ev.label}" → ${ev.action}`, 'gesture', 'success');
      } else if (ev.type === 'slider') {
        setLastEventText(`SLIDER: ${Math.round(ev.value * 100)}%`);
      }
    }
  }, [gestureEvent, controls, osControlEnabled, trackpadMode, pushFeedback]);

  const handleScanPaper = useCallback(async () => {
    if (cameraStatus !== 'active') {
      await onInitCamera();
    }
    const video = videoRef.current ?? perceptionEngine.getVideoElement();
    if (!video || video.videoWidth === 0) {
      pushFeedback('Camera not ready yet — click Start Eye Tracking / Camera first', 'system', 'warning');
      return;
    }

    setIsScanning(true);
    try {
      // Capture MIRRORED frame matching what the user sees on screen
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

      const result = await osControlClient.scanPaper(dataUrl);
      setControls(result.controls);
      setScanSummary(result.summary);
      paperEngine.reset();
      osControlClient.playTactileTone(760, 0.08);
      pushFeedback(result.summary, 'voice', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Paper scan failed';
      pushFeedback(msg, 'system', 'error');
      setLastEventText(msg);
    } finally {
      setIsScanning(false);
    }
  }, [cameraStatus, onInitCamera, pushFeedback]);

  // Manual trackpad box drawing on camera stage (zero API tokens fallback)
  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!manualDrawMode || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    dragStartRef.current = { x, y };
    setDraftBox({ x, y, width: 0, height: 0 });
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!manualDrawMode || !dragStartRef.current || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const sx = dragStartRef.current.x;
    const sy = dragStartRef.current.y;
    setDraftBox({
      x: Math.min(sx, cx),
      y: Math.min(sy, cy),
      width: Math.abs(cx - sx),
      height: Math.abs(cy - sy),
    });
  };

  const onStagePointerUp = () => {
    if (!manualDrawMode || !draftBox) return;
    dragStartRef.current = null;
    if (draftBox.width > 0.06 && draftBox.height > 0.06) {
      const newCtrl: PaperControl = {
        id: `manual-trackpad-${Date.now()}`,
        kind: 'trackpad',
        label: 'PAPER TRACKPAD',
        action: 'mouse_trackpad',
        bounds: draftBox,
      };
      setControls((prev) => [...prev, newCtrl]);
      pushFeedback('Manual trackpad region mapped', 'system', 'success');
    }
    setDraftBox(null);
    setManualDrawMode(false);
  };

  const fingerTip = gestureEvent && gestureEvent.handCount > 0 ? gestureEvent.indexTipPosition : null;

  return (
    <div className="relative w-full h-full bg-black overflow-hidden flex flex-col">
      {/* Top Floating PaperOS Action Bar */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 glass-panel rounded-2xl px-3 py-2 flex flex-wrap items-center justify-center gap-2 max-w-[95vw]">
        {cameraStatus !== 'active' ? (
          <button
            onClick={() => void onInitCamera()}
            className="px-4 py-2 rounded-xl bg-white hover:bg-zinc-200 text-black text-xs font-semibold flex items-center gap-2 transition"
          >
            <Camera className="w-3.5 h-3.5" />
            Enable Camera
          </button>
        ) : (
          <button
            onClick={() => void handleScanPaper()}
            disabled={isScanning}
            className="px-4 py-2 rounded-xl bg-white hover:bg-zinc-200 disabled:opacity-60 text-black text-xs font-semibold flex items-center gap-2 transition"
          >
            {isScanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanLine className="w-3.5 h-3.5" />}
            {isScanning ? 'Gemini Scanning Paper...' : 'Scan Paper with Gemini'}
          </button>
        )}

        <button
          onClick={() => setManualDrawMode((m) => !m)}
          className={`px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 border transition ${
            manualDrawMode
              ? 'bg-white text-black border-white'
              : 'bg-zinc-950 text-zinc-200 border-white/15 hover:border-white/40'
          }`}
          title="Drag a box directly on the camera feed to define a trackpad without using API tokens"
        >
          <PlusSquare className="w-3.5 h-3.5" />
          {manualDrawMode ? 'Drag Box on Paper...' : 'Draw Trackpad Box'}
        </button>

        <button
          onClick={() => setTrackpadMode((m) => (m === 'relative' ? 'absolute' : 'relative'))}
          className="px-3 py-2 rounded-xl bg-zinc-950 text-zinc-300 border border-white/15 hover:border-white/40 text-xs font-mono"
        >
          Mode: {trackpadMode.toUpperCase()}
        </button>

        <button
          onClick={() => setOsControlEnabled((v) => !v)}
          className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition ${
            osControlEnabled
              ? 'bg-white text-black border-white'
              : 'bg-zinc-950 text-zinc-300 border-white/15 hover:border-white/40'
          }`}
        >
          <Power className="w-3.5 h-3.5" />
          Real OS Mouse: {osControlEnabled ? 'ON (Esc to Pause)' : 'OFF'}
        </button>

        {controls.length > 0 && (
          <button
            onClick={() => {
              setControls([]);
              setScanSummary('');
            }}
            className="p-2 rounded-xl bg-zinc-950 text-zinc-400 hover:text-white border border-white/15"
            title="Clear detected paper controls"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Main Full-Bleed Live Camera + AR Paper Overlay Stage */}
      <div
        ref={stageRef}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        className={`relative flex-1 w-full h-full bg-black ${manualDrawMode ? 'cursor-crosshair' : ''}`}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover scale-x-[-1] grayscale contrast-110 opacity-75"
        />

        {/* AR Monochrome Wireframe Controls Anchored on Your Real Paper */}
        {controls.map((ctrl) => {
          const isActive = activeControlId === ctrl.id;
          const isFlashed = flashedId === ctrl.id;
          return (
            <div
              key={ctrl.id}
              style={{
                left: `${ctrl.bounds.x * 100}%`,
                top: `${ctrl.bounds.y * 100}%`,
                width: `${ctrl.bounds.width * 100}%`,
                height: `${ctrl.bounds.height * 100}%`,
              }}
              className={`absolute rounded-xl border-2 transition-all pointer-events-none flex flex-col justify-between p-2 ${
                isFlashed
                  ? 'bg-white/45 border-white shadow-[0_0_30px_rgba(255,255,255,0.7)]'
                  : isActive
                    ? 'bg-white/15 border-white shadow-[0_0_20px_rgba(255,255,255,0.35)]'
                    : 'bg-black/30 border-white/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="px-2 py-0.5 rounded bg-black/80 text-white font-mono text-[10px] font-semibold tracking-wider uppercase border border-white/25">
                  {ctrl.label}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-white text-black font-mono text-[9px] uppercase font-bold">
                  {ctrl.kind}
                </span>
              </div>

              {ctrl.kind === 'slider' && (
                <div className="w-full h-2 rounded-full bg-black/70 border border-white/30 overflow-hidden">
                  <div
                    className="h-full bg-white transition-all duration-75"
                    style={{ width: `${Math.round((ctrl.value ?? 0.5) * 100)}%` }}
                  />
                </div>
              )}

              {ctrl.kind === 'trackpad' && (
                <div className="text-[10px] font-mono text-white/80 bg-black/60 px-2 py-0.5 rounded self-end">
                  Slide finger to move · Pinch to click
                </div>
              )}
            </div>
          );
        })}

        {/* Manual Draft Box Preview */}
        {draftBox && (
          <div
            style={{
              left: `${draftBox.x * 100}%`,
              top: `${draftBox.y * 100}%`,
              width: `${draftBox.width * 100}%`,
              height: `${draftBox.height * 100}%`,
            }}
            className="absolute border-2 border-dashed border-white bg-white/15 rounded-xl pointer-events-none"
          />
        )}

        {/* Live Fingertip Reticle on Paper */}
        {fingerTip && (
          <div
            style={{
              left: `${fingerTip.x * 100}%`,
              top: `${fingerTip.y * 100}%`,
            }}
            className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none z-20"
          >
            <div
              className={`rounded-full border-2 border-white flex items-center justify-center transition-all ${
                gestureEvent?.gestureType === 'pinch' ? 'w-8 h-8 bg-white/50 scale-90' : 'w-6 h-6 bg-white/15'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-white" />
            </div>
          </div>
        )}

        {/* Live Virtual Screen Preview (Bottom-Left) so you can see the paper trackpad driving a cursor immediately */}
        <div className="absolute bottom-20 left-4 z-20 glass-panel rounded-2xl p-3 w-64 space-y-2">
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-400">
            <span className="flex items-center gap-1.5 text-white">
              <MousePointer2 className="w-3 h-3" />
              Live Trackpad Output
            </span>
            <span>{osStatus?.driver ?? 'checking...'}</span>
          </div>

          <div className="relative w-full h-32 rounded-xl bg-black border border-white/15 overflow-hidden">
            <div
              style={{ left: `${virtualCursor.x}%`, top: `${virtualCursor.y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 transition-all duration-75"
            >
              <div
                className={`w-3.5 h-3.5 rounded-full border-2 border-white ${
                  virtualCursor.clicking ? 'bg-white scale-150' : 'bg-black'
                } transition-transform`}
              />
            </div>
          </div>

          <div className="text-[11px] font-mono text-zinc-300 truncate">{lastEventText}</div>
          {scanSummary && (
            <div className="text-[10px] text-zinc-400 flex items-center gap-1.5 truncate">
              <Sparkles className="w-3 h-3 text-white shrink-0" />
              <span className="truncate">{scanSummary}</span>
            </div>
          )}
          {osStatus && !osStatus.available && osStatus.installHint && (
            <div className="text-[10px] text-zinc-500 leading-snug pt-1 border-t border-white/10">
              {osStatus.installHint}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

