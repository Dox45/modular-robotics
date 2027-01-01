import React, { useEffect, useState } from 'react';
import { Brain, Camera, CheckCircle2, Cpu, Database, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useAppStore } from '../../shared/store';
import { perceptionEngine } from '../../perception/PerceptionEngine';

interface HealthInfo {
  status: string;
  gemini_configured: boolean;
  model: string;
}

export const SettingsView: React.FC<{ onInitCamera: () => Promise<void> }> = ({ onInitCamera }) => {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const pushFeedback = useAppStore((s) => s.pushFeedback);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [skillCount, setSkillCount] = useState<number>(0);
  const [episodeCount, setEpisodeCount] = useState<number>(0);
  const [clearingMemory, setClearingMemory] = useState(false);

  const refreshSystemStatus = async () => {
    try {
      const [hRes, sRes, eRes] = await Promise.all([
        fetch('/api/health').then((r) => (r.ok ? r.json() : null)),
        fetch('/api/ghost/skills').then((r) => (r.ok ? r.json() : [])),
        fetch('/api/ghost/episodes').then((r) => (r.ok ? r.json() : [])),
      ]);
      if (hRes) setHealth(hRes as HealthInfo);
      if (Array.isArray(sRes)) setSkillCount(sRes.length);
      if (Array.isArray(eRes)) setEpisodeCount(eRes.length);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshSystemStatus();
    if (navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices.enumerateDevices().then((devs) => {
        setCameras(devs.filter((d) => d.kind === 'videoinput'));
      });
    }
  }, []);

  const handleClearMemory = async () => {
    setClearingMemory(true);
    try {
      await fetch('/api/ghost/memory/clear', { method: 'POST' });
      pushFeedback('Agentic memory cleared', 'system', 'success');
    } catch {
      pushFeedback('Could not clear memory', 'system', 'error');
    } finally {
      setClearingMemory(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-[#09090b] px-6 py-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-white">Settings &amp; Memory</h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              Configure Modular Robotics memory, Gemini/Gemma pipeline, and camera mirroring.
            </p>
          </div>
          <button
            onClick={() => void refreshSystemStatus()}
            className="px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 text-xs font-medium text-white flex items-center gap-1.5 transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        {/* Gemini Teacher & Gemma Student Runtime Status */}
        <section className="p-5 rounded-3xl bg-[#121215] border border-white/10 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Cpu className="w-4 h-4" />
            <span>AI Runtime (Teacher &amp; Student)</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/8 space-y-1">
              <div className="text-zinc-400">Gemini Teacher API</div>
              <div className="text-white font-medium flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{health?.gemini_configured ? health.model : 'Checking...'}</span>
              </div>
            </div>
            <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/8 space-y-1">
              <div className="text-zinc-400">Gemma Student (No Vision)</div>
              <div className="text-white font-medium">Auto-resolved (`gemma-4-26b-a4b-it`)</div>
            </div>
          </div>
        </section>

        {/* Agentic Memory & Distilled Policies */}
        <section className="p-5 rounded-3xl bg-[#121215] border border-white/10 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Brain className="w-4 h-4" />
              <span>Agentic Memory &amp; Datasets</span>
            </div>
            <button
              onClick={() => void handleClearMemory()}
              disabled={clearingMemory}
              className="px-3.5 py-1.5 rounded-full bg-white/10 hover:bg-white hover:text-black text-xs font-medium text-white flex items-center gap-1.5 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {clearingMemory ? 'Clearing...' : 'Clear Episodic Memory'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/8">
              <div className="text-zinc-400">Distilled Skill Cards</div>
              <div className="text-lg font-semibold text-white mt-0.5 tabular-nums">{skillCount}</div>
            </div>
            <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/8">
              <div className="text-zinc-400 flex items-center gap-1">
                <Database className="w-3 h-3" /> Recorded LeRobot Episodes
              </div>
              <div className="text-lg font-semibold text-white mt-0.5 tabular-nums">{episodeCount}</div>
            </div>
          </div>
          <p className="text-xs text-zinc-500">
            Episodic memory tracks the last task instruction, failure diagnoses, and learned recovery lessons across runs.
            Auto-recovery retries can be adjusted live (`1×–10×`) in the top-right Auto-Recover pill.
          </p>
        </section>

        {/* Camera & Hand Mirroring */}
        <section className="p-5 rounded-3xl bg-[#121215] border border-white/10 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Camera className="w-4 h-4" />
              <span>Local Camera &amp; Hand Mirroring</span>
            </div>
            <button
              onClick={() => void onInitCamera()}
              className="px-3.5 py-1.5 rounded-full bg-white text-black hover:bg-zinc-200 text-xs font-semibold transition"
            >
              {cameraStatus === 'active' ? 'Restart Camera' : 'Connect Camera'}
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-300">Show floating camera preview</span>
              <button
                onClick={() => updateSettings({ showCameraPreview: !settings.showCameraPreview })}
                className={`px-3 py-1 rounded-full font-medium transition ${
                  settings.showCameraPreview ? 'bg-white text-black' : 'bg-white/10 text-zinc-400'
                }`}
              >
                {settings.showCameraPreview ? 'On' : 'Off'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-300">Pinch sensitivity ({settings.pinchThreshold.toFixed(3)})</span>
              <input
                type="range"
                min={0.05}
                max={0.13}
                step={0.005}
                value={settings.pinchThreshold}
                onChange={(e) => updateSettings({ pinchThreshold: Number(e.target.value) })}
                className="w-40 accent-white"
              />
            </div>

            {cameras.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <label className="text-zinc-400">Camera input device</label>
                <select
                  value={settings.selectedCameraId}
                  onChange={(e) => {
                    updateSettings({ selectedCameraId: e.target.value });
                    perceptionEngine.stopCamera();
                  }}
                  className="w-full bg-white/[0.06] border border-white/12 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="" className="bg-zinc-900">
                    Default Camera
                  </option>
                  {cameras.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId} className="bg-zinc-900">
                      {cam.label || `Camera ${cam.deviceId.slice(0, 6)}`}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </section>

        {/* Safety & Verification */}
        <section className="p-5 rounded-3xl bg-[#121215] border border-white/10 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="w-4 h-4" />
            <span>Safety &amp; Runtime Verification</span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            All Gemini and Gemma waypoint plans are clamped to safe 7-DOF Franka Emika Panda joint &amp; workspace
            bounds and verified at 500 Hz by the declarative Runtime Constraint Engine (zero arbitrary code execution).
          </p>
        </section>
      </div>
    </div>
  );
};
