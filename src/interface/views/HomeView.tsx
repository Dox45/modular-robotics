import React from 'react';
import {
  ArrowRight,
  Box,
  Camera,
  CheckCircle2,
  Eye,
  Hand,
  Layers,
  Loader2,
  Mic,
  Sparkles,
} from 'lucide-react';
import { useAppStore } from '../../shared/store';
import type { InteractionMode } from '../../shared/types';

interface HomeViewProps {
  onInitCamera: () => Promise<void>;
}

const MODES: Array<{
  id: InteractionMode;
  title: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'fusion',
    title: 'Fusion Mode',
    desc: 'Eyes select targets, hands sculpt 3D space, Gemini voice writes objects & worlds into existence.',
    icon: Sparkles,
  },
  {
    id: 'gaze',
    title: 'Gaze Mode',
    desc: 'Webcam iris tracking drives the cursor, dwell selection, and blink confirmation.',
    icon: Eye,
  },
  {
    id: 'gesture',
    title: 'Gesture Mode',
    desc: 'Real-time hand landmarks control pinch-grab, raising, two-hand scaling, stretching, and air writing.',
    icon: Hand,
  },
];

export const HomeView: React.FC<HomeViewProps> = ({ onInitCamera }) => {
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const cameraError = useAppStore((s) => s.cameraError);
  const modelsLoaded = useAppStore((s) => s.modelsLoaded);
  const gazeCalibration = useAppStore((s) => s.gazeCalibration);
  const interactionMode = useAppStore((s) => s.interactionMode);
  const setInteractionMode = useAppStore((s) => s.setInteractionMode);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const geminiConfigured = useAppStore((s) => s.geminiConfigured);

  return (
    <div className="h-full w-full overflow-y-auto spatial-grid-bg px-8 py-10 pb-28">
      <div className="max-w-5xl mx-auto space-y-8">
        {/* Hero */}
        <div className="glass-panel rounded-3xl p-8 md:p-10 relative overflow-hidden">
          <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-white/[0.04] blur-3xl pointer-events-none" />
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-zinc-200 text-xs font-medium mb-4">
            <Layers className="w-3.5 h-3.5" />
            <span>Multimodal Spatial Computing OS</span>
          </div>

          <h1 className="text-3xl md:text-5xl font-semibold tracking-tight text-white">
            Transform Anything
          </h1>
          <p className="mt-3 text-zinc-400 max-w-2xl text-sm md:text-base leading-relaxed">
            Speak and write 3D objects and virtual worlds into existence using your{' '}
            <span className="text-white">eyes</span>, <span className="text-white">hands</span>, and{' '}
            <span className="text-white">voice</span> — without ever touching a keyboard.
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button
              data-gaze-id="home-init-camera"
              onClick={() => void onInitCamera()}
              disabled={cameraStatus === 'initializing'}
              className={`px-5 py-3 rounded-xl font-medium text-sm flex items-center gap-2 transition ${
                cameraStatus === 'active'
                  ? 'bg-white/15 text-white border border-white/35'
                  : 'bg-white hover:bg-zinc-200 text-black'
              }`}
            >
              {cameraStatus === 'initializing' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Initializing Vision Models...
                </>
              ) : cameraStatus === 'active' ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  Webcam & MediaPipe Active
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" />
                  Initialize Webcam & Vision
                </>
              )}
            </button>

            <button
              data-gaze-id="home-open-spatial"
              onClick={() => setActiveSection('spatial')}
              className="px-5 py-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/15 text-white text-sm font-medium flex items-center gap-2 transition"
            >
              <Box className="w-4 h-4 text-white" />
              Open Spatial Workspace
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              data-gaze-id="home-open-gaze"
              onClick={() => setActiveSection('gaze')}
              className="px-4 py-3 rounded-xl bg-zinc-950 hover:bg-zinc-900 border border-white/10 text-zinc-300 hover:text-white text-sm font-medium flex items-center gap-2 transition"
            >
              <Eye className="w-4 h-4 text-zinc-300" />
              {gazeCalibration ? `Recalibrate Gaze (${gazeCalibration.errorPx}px)` : 'Calibrate GazeOS'}
            </button>
          </div>

          {cameraError && (
            <div className="mt-4 px-4 py-2.5 rounded-xl bg-white/10 border border-white/20 text-zinc-200 text-xs">
              {cameraError} — Manual pointer & text fallbacks remain fully usable.
            </div>
          )}
        </div>

        {/* Interaction Mode Selector */}
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-widest text-zinc-500 mb-3">
            Interaction Operating Mode
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {MODES.map((m) => {
              const Icon = m.icon;
              const active = interactionMode === m.id;
              return (
                <button
                  key={m.id}
                  data-gaze-id={`mode-${m.id}`}
                  onClick={() => setInteractionMode(m.id)}
                  className={`text-left p-5 rounded-2xl transition border ${
                    active
                      ? 'glass-panel border-white/45 ring-1 ring-white/20'
                      : 'bg-zinc-950/70 border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div
                      className={`p-2 rounded-xl ${
                        active ? 'bg-white text-black' : 'bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    {active && (
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-white text-black font-semibold">
                        Active
                      </span>
                    )}
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold text-white">{m.title}</h3>
                  <p className="mt-1 text-xs text-zinc-400 leading-relaxed">{m.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Readiness Status Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <StatusTile
            icon={Camera}
            label="Vision Pipeline"
            value={cameraStatus === 'active' ? 'Live 30fps' : 'Not Started'}
            ok={cameraStatus === 'active' && modelsLoaded}
          />
          <StatusTile
            icon={Eye}
            label="Gaze Calibration"
            value={gazeCalibration ? `Calibrated (±${gazeCalibration.errorPx}px)` : 'Geometric Default'}
            ok={Boolean(gazeCalibration)}
          />
          <StatusTile
            icon={Hand}
            label="GestureOS"
            value={modelsLoaded ? '2-Hand Ready' : 'Waiting for Vision'}
            ok={modelsLoaded}
          />
          <StatusTile
            icon={Mic}
            label="IntentOS / Gemini"
            value={geminiConfigured ? 'Gemini API Ready' : 'Local Fallback Active'}
            ok={geminiConfigured}
          />
        </div>
      </div>
    </div>
  );
};

const StatusTile: React.FC<{
  icon: React.FC<{ className?: string }>;
  label: string;
  value: string;
  ok: boolean;
}> = ({ icon: Icon, label, value, ok }) => (
  <div className="glass-pill rounded-xl px-4 py-3 flex items-center gap-3">
    <div className={`p-2 rounded-lg ${ok ? 'bg-white text-black' : 'bg-zinc-900 text-zinc-400'}`}>
      <Icon className="w-4 h-4" />
    </div>
    <div className="min-w-0">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className="text-xs font-medium text-white truncate">{value}</div>
    </div>
  </div>
);
