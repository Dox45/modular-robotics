import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Crosshair, Eye, RefreshCw, Sparkles } from 'lucide-react';
import { useAppStore } from '../../shared/store';
import type { EyeFeatures, GazeCalibrationPoint } from '../../shared/types';
import { CALIBRATION_TARGETS, extractEyeFeatures, trainGazeCalibration } from '../../gaze/GazeEngine';
import { perceptionEngine } from '../../perception/PerceptionEngine';

const SAMPLES_PER_POINT = 15;

export const GazeOSView: React.FC<{ onInitCamera: () => Promise<void> }> = ({ onInitCamera }) => {
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const faceDetected = useAppStore((s) => s.faceDetected);
  const gazeEvent = useAppStore((s) => s.gazeEvent);
  const gazeCalibration = useAppStore((s) => s.gazeCalibration);
  const setGazeCalibration = useAppStore((s) => s.setGazeCalibration);
  const isCalibrating = useAppStore((s) => s.isCalibratingGaze);
  const setIsCalibrating = useAppStore((s) => s.setIsCalibratingGaze);
  const pushFeedback = useAppStore((s) => s.pushFeedback);

  const [stepIdx, setStepIdx] = useState(0);
  const [sampleCount, setSampleCount] = useState(0);
  const [liveFeatures, setLiveFeatures] = useState<EyeFeatures | null>(null);
  const [activatedTiles, setActivatedTiles] = useState<Record<string, number>>({});

  const pointsRef = useRef<GazeCalibrationPoint[]>([]);
  const collectingRef = useRef(false);

  useEffect(() => {
    if (cameraStatus !== 'active') return;
    return perceptionEngine.subscribe((frame) => {
      if (!frame.faceLandmarks) {
        setLiveFeatures(null);
        return;
      }
      const feat = extractEyeFeatures(frame.faceLandmarks);
      if (!feat) return;
      setLiveFeatures(feat);

      if (collectingRef.current && pointsRef.current[stepIdx]) {
        const pt = pointsRef.current[stepIdx];
        if (pt.samples.length < SAMPLES_PER_POINT) {
          pt.samples.push(feat);
          setSampleCount(pt.samples.length);
          if (pt.samples.length >= SAMPLES_PER_POINT) {
            collectingRef.current = false;
            if (stepIdx + 1 < CALIBRATION_TARGETS.length) {
              setStepIdx((i) => i + 1);
              setSampleCount(0);
            } else {
              const model = trainGazeCalibration(
                pointsRef.current,
                window.innerWidth,
                window.innerHeight,
              );
              setIsCalibrating(false);
              if (model) {
                setGazeCalibration(model);
                pushFeedback(
                  `GazeOS calibrated across ${model.pointCount} targets (avg error ±${model.errorPx}px)`,
                  'gaze',
                  'success',
                );
              }
            }
          }
        }
      }
    });
  }, [cameraStatus, stepIdx, setGazeCalibration, setIsCalibrating, pushFeedback]);

  const startCalibration = async () => {
    if (cameraStatus !== 'active') {
      await onInitCamera();
    }
    pointsRef.current = CALIBRATION_TARGETS.map((t) => ({
      id: t.id,
      targetX: t.x,
      targetY: t.y,
      samples: [],
    }));
    setStepIdx(0);
    setSampleCount(0);
    collectingRef.current = false;
    setIsCalibrating(true);
  };

  const captureCurrentTarget = () => {
    if (!faceDetected) {
      pushFeedback('Face not detected — position your face in the camera view', 'gaze', 'warning');
      return;
    }
    collectingRef.current = true;
  };

  const triggerTile = (id: string, label: string) => {
    setActivatedTiles((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
    pushFeedback(`GazeOS desktop tile activated: ${label}`, 'gaze', 'success');
  };

  const currentTarget = CALIBRATION_TARGETS[stepIdx];

  return (
    <div className="h-full w-full overflow-y-auto spatial-grid-bg px-8 py-8 pb-28">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="glass-panel rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-zinc-300 text-xs font-semibold uppercase tracking-wider">
              <Eye className="w-4 h-4 text-white" />
              GazeOS · Webcam Eye Tracking
            </div>
            <h1 className="text-2xl font-semibold text-white mt-1">
              Eye Calibration & Gaze Desktop
            </h1>
            <p className="text-xs text-zinc-400 mt-1">
              Local MediaPipe iris & head-pose geometry mapped to screen space via 9-point ridge regression.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => void startCalibration()}
              className="px-4 py-2.5 rounded-xl bg-white hover:bg-zinc-200 text-black font-semibold text-xs flex items-center gap-2 transition"
            >
              <Crosshair className="w-4 h-4" />
              {gazeCalibration ? 'Recalibrate 9-Point Grid' : 'Start 9-Point Calibration'}
            </button>
            {gazeCalibration && (
              <button
                onClick={() => setGazeCalibration(null)}
                className="px-3 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-300 text-xs flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Live Telemetry */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500">Calibration Model</div>
            <div className="mt-1 text-sm font-semibold text-white">
              {gazeCalibration ? `Calibrated (±${gazeCalibration.errorPx}px)` : 'Uncalibrated Fallback'}
            </div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500">Iris Ratio (X, Y)</div>
            <div className="mt-1 font-mono text-sm text-white">
              {liveFeatures
                ? `${liveFeatures.avgIrisX.toFixed(3)}, ${liveFeatures.avgIrisY.toFixed(3)}`
                : '—'}
            </div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500">Eye Aspect Ratio (Blink)</div>
            <div className="mt-1 font-mono text-sm text-white">
              {liveFeatures ? liveFeatures.avgEAR.toFixed(3) : '—'}{' '}
              {gazeEvent?.isBlinking && <span className="text-zinc-400 ml-1">BLINK</span>}
            </div>
          </div>
          <div className="glass-pill rounded-xl p-4">
            <div className="text-zinc-500">Gaze Cursor (px)</div>
            <div className="mt-1 font-mono text-sm text-white">
              {gazeEvent
                ? `${Math.round(gazeEvent.targetPosition.x)}, ${Math.round(gazeEvent.targetPosition.y)}`
                : '—'}
            </div>
          </div>
        </div>

        {/* Interactive Gaze Desktop Targets */}
        <div className="glass-panel rounded-3xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Gaze-Interactive Desktop Targets
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Look at any tile and hold your gaze (dwell) or perform a deliberate blink to activate it.
              </p>
            </div>
            <span className="text-xs text-zinc-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-white" />
              Focused: {gazeEvent?.focusedElement ?? 'None'}
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { id: 'gaze-tile-alpha', label: 'Focus Alpha' },
              { id: 'gaze-tile-beta', label: 'Focus Beta' },
              { id: 'gaze-tile-gamma', label: 'Focus Gamma' },
              { id: 'gaze-tile-delta', label: 'Focus Delta' },
            ].map((tile) => {
              const isFocused = gazeEvent?.focusedElement === tile.id;
              const hits = activatedTiles[tile.id] ?? 0;
              return (
                <button
                  key={tile.id}
                  data-gaze-id={tile.id}
                  onClick={() => triggerTile(tile.id, tile.label)}
                  className={`h-32 rounded-2xl p-4 bg-zinc-950 border transition flex flex-col justify-between text-left ${
                    isFocused
                      ? 'border-white ring-2 ring-white/40 scale-[1.02] bg-zinc-900'
                      : 'border-white/15 hover:border-white/35'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white">{tile.label}</span>
                    {hits > 0 && <CheckCircle2 className="w-4 h-4 text-white" />}
                  </div>
                  <div className="text-xs font-mono text-zinc-500">
                    Activations: <span className="text-white">{hits}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Fullscreen 9-Point Calibration Overlay */}
      {isCalibrating && currentTarget && (
        <div className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md">
          <div className="absolute top-6 left-1/2 -translate-x-1/2 glass-panel rounded-2xl px-6 py-3 flex items-center gap-4 text-xs">
            <span className="text-white font-semibold">
              Point {stepIdx + 1} / {CALIBRATION_TARGETS.length}
            </span>
            <span className="text-zinc-300">
              Look directly at the pulsing white target and click it (or press Space) while holding steady.
            </span>
            <button
              onClick={() => setIsCalibrating(false)}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/15 text-zinc-300"
            >
              Cancel
            </button>
          </div>

          <button
            autoFocus
            onClick={captureCurrentTarget}
            onKeyDown={(e) => {
              if (e.code === 'Space' || e.code === 'Enter') {
                e.preventDefault();
                captureCurrentTarget();
              }
            }}
            style={{
              left: `${currentTarget.x * 100}%`,
              top: `${currentTarget.y * 100}%`,
            }}
            className="absolute -translate-x-1/2 -translate-y-1/2 w-14 h-14 rounded-full flex items-center justify-center focus:outline-none"
          >
            <span className="absolute inset-0 rounded-full bg-white/25 animate-ping" />
            <span className="relative w-10 h-10 rounded-full bg-white/20 border-2 border-white flex items-center justify-center text-[11px] font-mono text-white">
              {sampleCount > 0 ? `${sampleCount}` : '●'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};
