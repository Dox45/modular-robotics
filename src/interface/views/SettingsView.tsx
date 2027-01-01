import React, { useEffect, useState } from 'react';
import { Camera, Eye, ShieldCheck, Sliders } from 'lucide-react';
import { useAppStore } from '../../shared/store';

export const SettingsView: React.FC<{ onInitCamera: () => Promise<void> }> = ({ onInitCamera }) => {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => setCameras(devices.filter((d) => d.kind === 'videoinput')))
      .catch(() => {});
  }, []);

  return (
    <div className="h-full w-full overflow-y-auto spatial-grid-bg px-8 py-8 pb-28">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="glass-panel rounded-3xl p-6">
          <div className="flex items-center gap-2 text-zinc-300 text-xs font-semibold uppercase tracking-wider">
            <Sliders className="w-4 h-4 text-white" />
            System Configuration
          </div>
          <h1 className="text-2xl font-semibold text-white mt-1">Settings & Safety</h1>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Camera className="w-4 h-4 text-white" />
              Camera & Overlay
            </h2>

            <div className="space-y-1.5 text-xs">
              <label className="text-zinc-400">Webcam Device</label>
              <select
                value={settings.selectedCameraId}
                onChange={(e) => {
                  updateSettings({ selectedCameraId: e.target.value });
                  void onInitCamera();
                }}
                className="w-full rounded-xl bg-zinc-950 border border-white/15 px-3 py-2 text-zinc-200"
              >
                <option value="">Default System Camera</option>
                {cameras.map((cam, idx) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <ToggleRow
              label="Show Camera Preview"
              checked={settings.showCameraPreview}
              onChange={(v) => updateSettings({ showCameraPreview: v })}
            />
            <ToggleRow
              label="Render Face & Hand Landmarks"
              checked={settings.showLandmarks}
              onChange={(v) => updateSettings({ showLandmarks: v })}
            />
            <ToggleRow
              label="Enable GazeOS Tracking"
              checked={settings.gazeEnabled}
              onChange={(v) => updateSettings({ gazeEnabled: v })}
            />
            <ToggleRow
              label="Enable GestureOS Tracking"
              checked={settings.gestureEnabled}
              onChange={(v) => updateSettings({ gestureEnabled: v })}
            />
          </div>

          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Eye className="w-4 h-4 text-white" />
              GazeOS Calibration & Dwell
            </h2>

            <RangeField
              label="Gaze Sensitivity"
              value={settings.gazeSensitivity}
              min={0.5}
              max={2.0}
              step={0.1}
              display={`${settings.gazeSensitivity.toFixed(1)}×`}
              onChange={(v) => updateSettings({ gazeSensitivity: v })}
            />
            <RangeField
              label="Cursor Smoothing"
              value={settings.gazeSmoothing}
              min={0.05}
              max={0.5}
              step={0.02}
              display={settings.gazeSmoothing.toFixed(2)}
              onChange={(v) => updateSettings({ gazeSmoothing: v })}
            />
            <RangeField
              label="Dwell Click Duration"
              value={settings.dwellDurationMs}
              min={400}
              max={2000}
              step={100}
              display={`${settings.dwellDurationMs} ms`}
              onChange={(v) => updateSettings({ dwellDurationMs: v })}
            />
            <ToggleRow
              label="Blink Confirmation Click"
              checked={settings.blinkClickEnabled}
              onChange={(v) => updateSettings({ blinkClickEnabled: v })}
            />
          </div>

          <div className="glass-panel rounded-2xl p-5 space-y-4 md:col-span-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-white" />
              Safety & Reliability
            </h2>
            <ToggleRow
              label="Require confirmation for destructive actions (delete)"
              checked={settings.confirmDestructiveActions}
              onChange={(v) => updateSettings({ confirmDestructiveActions: v })}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

const ToggleRow: React.FC<{ label: string; checked: boolean; onChange: (val: boolean) => void }> = ({
  label,
  checked,
  onChange,
}) => (
  <label className="flex items-center justify-between gap-3 text-xs text-zinc-300 cursor-pointer">
    <span>{label}</span>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="w-4 h-4 accent-white rounded"
    />
  </label>
);

const RangeField: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step, display, onChange }) => (
  <div className="space-y-1 text-xs">
    <div className="flex justify-between">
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
