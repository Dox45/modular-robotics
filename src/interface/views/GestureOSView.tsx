import React from 'react';
import { Hand, Move, RotateCw, Scaling } from 'lucide-react';
import { radToDeg } from '../../shared/math';
import { useAppStore } from '../../shared/store';

const GESTURE_MAPPINGS = [
  { gesture: 'Pinch or Fist', action: 'Grab object to raise, lower & move in 3D space', id: 'pinch' },
  { gesture: 'Rotate Wrist (While Grabbing)', action: 'Twist and rotate selected 3D object', id: 'pinch' },
  { gesture: 'Two Hands Apart / Together', action: 'Uniformly expand or shrink object size', id: 'two_hand_scale' },
  { gesture: 'Two Hands Horizontal Pull', action: 'Stretch or compress object wider (X-axis)', id: 'two_hand_scale' },
  { gesture: 'Two Hands Vertical Pull', action: 'Stretch or compress object taller (Y-axis)', id: 'two_hand_scale' },
  { gesture: 'Index Point', action: 'Highlight target / Air Writing stroke', id: 'point' },
  { gesture: 'Open Palm', action: 'Release object manipulation', id: 'open_palm' },
];

export const GestureOSView: React.FC = () => {
  const gestureEvent = useAppStore((s) => s.gestureEvent);
  const handsDetected = useAppStore((s) => s.handsDetected);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const activeGesture = gestureEvent?.gestureType ?? 'none';

  return (
    <div className="h-full w-full overflow-y-auto spatial-grid-bg px-8 py-8 pb-28">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="glass-panel rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-zinc-300 text-xs font-semibold uppercase tracking-wider">
              <Hand className="w-4 h-4 text-white" />
              GestureOS · Real-Time Hand Tracking
            </div>
            <h1 className="text-2xl font-semibold text-white mt-1">
              Gesture Recognition & Tuning
            </h1>
            <p className="text-xs text-zinc-400 mt-1">
              21-point MediaPipe Hand Landmarker with 2D pinch invariance, hysteresis, and anchor-based 2-hand sculpting.
            </p>
          </div>
          <div className="px-4 py-2.5 rounded-2xl bg-white/10 border border-white/25 text-right">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">Active Gesture</div>
            <div className="text-lg font-semibold font-mono text-white">
              {activeGesture.replace('_', ' ').toUpperCase()}
            </div>
          </div>
        </div>

        {/* Live Hand Telemetry Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500 flex items-center gap-1.5">
              <Hand className="w-3.5 h-3.5 text-white" /> Hands Tracked
            </div>
            <div className="mt-1 text-lg font-mono font-semibold text-white">{handsDetected}</div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500 flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-white" /> Pinch Ratio
            </div>
            <div className="mt-1 text-lg font-mono font-semibold text-white">
              {gestureEvent ? gestureEvent.pinchDistance.toFixed(2) : '—'}
            </div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500 flex items-center gap-1.5">
              <RotateCw className="w-3.5 h-3.5 text-white" /> Wrist Roll
            </div>
            <div className="mt-1 text-lg font-mono font-semibold text-white">
              {gestureEvent ? `${Math.round(radToDeg(gestureEvent.handOrientation.roll))}°` : '—'}
            </div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500 flex items-center gap-1.5">
              <Scaling className="w-3.5 h-3.5 text-white" /> Two-Hand Span
            </div>
            <div className="mt-1 text-lg font-mono font-semibold text-white">
              {gestureEvent?.twoHandSpan ? gestureEvent.twoHandSpan.toFixed(2) : '—'}
            </div>
          </div>
        </div>

        {/* Mapping Table & Sensitivity Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="glass-panel rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white">Gesture Interaction Map</h2>
            <div className="space-y-1.5">
              {GESTURE_MAPPINGS.map((m) => {
                const isLive = activeGesture === m.id && m.id !== 'none';
                return (
                  <div
                    key={m.gesture}
                    className={`px-3 py-2 rounded-xl flex items-center justify-between text-xs border transition ${
                      isLive
                        ? 'bg-white text-black border-white font-medium'
                        : 'bg-zinc-950 border-white/10 text-zinc-300'
                    }`}
                  >
                    <span className="font-medium">{m.gesture}</span>
                    <span className={`text-[11px] ${isLive ? 'text-zinc-700' : 'text-zinc-500'}`}>
                      {m.action}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Gesture Sensitivity & Debounce</h2>

            <SliderRow
              label="Pinch Sensitivity"
              value={settings.pinchThreshold}
              min={0.04}
              max={0.12}
              step={0.005}
              display={settings.pinchThreshold.toFixed(3)}
              onChange={(v) => updateSettings({ pinchThreshold: v })}
            />
            <SliderRow
              label="Confidence Threshold"
              value={settings.gestureConfidenceThreshold}
              min={0.45}
              max={0.95}
              step={0.05}
              display={`${Math.round(settings.gestureConfidenceThreshold * 100)}%`}
              onChange={(v) => updateSettings({ gestureConfidenceThreshold: v })}
            />
            <SliderRow
              label="State Debounce"
              value={settings.gestureDebounceMs}
              min={20}
              max={250}
              step={10}
              display={`${settings.gestureDebounceMs} ms`}
              onChange={(v) => updateSettings({ gestureDebounceMs: v })}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step, display, onChange }) => (
  <div className="space-y-1.5">
    <div className="flex justify-between text-xs">
      <span className="text-zinc-300">{label}</span>
      <span className="font-mono text-white">{display}</span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-white"
    />
  </div>
);
