import React, { useEffect } from 'react';
import {
  Cloud,
  Copy,
  Maximize2,
  Moon,
  Move,
  PenTool,
  Play,
  Redo2,
  RotateCcw,
  RotateCw,
  Square,
  Sun,
  Sunset,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useAppStore } from '../../shared/store';
import type { AnimationPreset, TransformGizmoMode } from '../../shared/types';
import { SpatialScene } from '../../spatial/SpatialScene';
import { AirWritingCanvas } from '../../spatial/AirWritingCanvas';
import { multimodalEngine } from '../../interaction/MultimodalEngine';

const ANIM_PRESETS: Array<{ id: AnimationPreset; label: string; loop: boolean }> = [
  { id: 'fly_and_land', label: 'Fly & Land', loop: false },
  { id: 'hover', label: 'Hover', loop: true },
  { id: 'spin', label: 'Spin', loop: true },
  { id: 'orbit', label: 'Orbit', loop: true },
  { id: 'bounce', label: 'Bounce', loop: true },
];

export const SpatialWorkspaceView: React.FC<{
  onGazeRaycastObject: (id: string | null) => void;
}> = ({ onGazeRaycastObject }) => {
  const objects = useAppStore((s) => s.objects);
  const selectedObjectId = useAppStore((s) => s.selectedObjectId);
  const selectedPartIndex = useAppStore((s) => s.selectedPartIndex);
  const transformMode = useAppStore((s) => s.transformMode);
  const selectObject = useAppStore((s) => s.selectObject);
  const selectPart = useAppStore((s) => s.selectPart);
  const setTransformMode = useAppStore((s) => s.setTransformMode);
  const updateObject = useAppStore((s) => s.updateObject);
  const updatePart = useAppStore((s) => s.updatePart);
  const deletePart = useAppStore((s) => s.deletePart);
  const duplicateObject = useAppStore((s) => s.duplicateObject);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const resetScene = useAppStore((s) => s.resetScene);
  const undoStackLen = useAppStore((s) => s.undoStack.length);
  const redoStackLen = useAppStore((s) => s.redoStack.length);
  const airWritingEnabled = useAppStore((s) => s.settings.airWritingEnabled);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const world = useAppStore((s) => s.world);

  const selectedObj = objects.find((o) => o.id === selectedObjectId) ?? null;
  const selectedPart =
    selectedObj && selectedPartIndex !== null && selectedObj.parts
      ? selectedObj.parts[selectedPartIndex] ?? null
      : null;

  // Blender-style keyboard shortcuts (G = Move, R = Rotate, S = Scale, Esc = Whole Object)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'g') setTransformMode('translate');
      else if (k === 'r') setTransformMode('rotate');
      else if (k === 's') setTransformMode('scale');
      else if (k === 'escape') selectPart(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setTransformMode, selectPart]);

  const handleDeleteSelected = () => {
    if (!selectedObj) return;
    multimodalEngine.handleVoiceCommand({
      intent: 'delete_object',
      arguments: { target: selectedObj.id },
      targetReference: selectedObj.id,
      confidence: 1,
      transcript: `Delete ${selectedObj.name}`,
      source: 'local-fallback',
      timestamp: Date.now(),
    });
  };

  const triggerAnimation = (preset: AnimationPreset, loop: boolean) => {
    if (!selectedObj) return;
    multimodalEngine.handleVoiceCommand({
      intent: 'animate_object',
      arguments: {
        target: selectedObj.id,
        preset,
        durationSec: preset === 'fly_and_land' ? 5.5 : 3.0,
        height: preset === 'fly_and_land' ? 4.5 : 1.5,
        loop,
      },
      targetReference: selectedObj.id,
      confidence: 1,
      transcript: `Animate ${selectedObj.name}: ${preset}`,
      source: 'local-fallback',
      timestamp: Date.now(),
    });
  };

  const setAtmosphere = (mode: 'void' | 'day' | 'sunset' | 'night') => {
    multimodalEngine.handleVoiceCommand({
      intent: 'modify_world',
      arguments: {
        timeOfDay: mode,
        skyEnabled: mode !== 'void',
        cloudsEnabled: mode === 'day' || mode === 'sunset',
        stars: mode === 'night' || mode === 'sunset',
      },
      confidence: 1,
      transcript: `Switch atmosphere to ${mode}`,
      source: 'local-fallback',
      timestamp: Date.now(),
    });
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-black">
      <SpatialScene onGazeRaycastObject={onGazeRaycastObject} />

      {airWritingEnabled && <AirWritingCanvas />}

      {/* Left Floating Compact Studio Controls */}
      <div className="absolute top-4 left-4 z-20 glass-panel rounded-2xl p-2.5 flex flex-col gap-2 w-44">
        {/* Transform Gizmo Modes */}
        <div className="px-1 text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
          Model Gizmo
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              { id: 'translate', label: 'Move', icon: Move },
              { id: 'rotate', label: 'Rotate', icon: RotateCw },
              { id: 'scale', label: 'Scale', icon: Maximize2 },
            ] as Array<{ id: TransformGizmoMode; label: string; icon: React.FC<{ className?: string }> }>
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              data-gaze-id={`gizmo-${id}`}
              onClick={() => setTransformMode(id)}
              className={`py-1.5 rounded-lg text-[10px] font-medium flex flex-col items-center gap-0.5 border transition ${
                transformMode === id
                  ? 'bg-white text-black border-white'
                  : 'bg-zinc-950 text-zinc-400 border-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Atmosphere Quick Switch */}
        <div className="pt-1.5 border-t border-white/10">
          <div className="px-1 text-[10px] font-semibold uppercase tracking-widest text-zinc-500 mb-1.5">
            Sky & World
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(
              [
                { id: 'void', title: 'Void', icon: Square },
                { id: 'day', title: 'Sky', icon: Cloud },
                { id: 'sunset', title: 'Sunset', icon: Sunset },
                { id: 'night', title: 'Night', icon: Moon },
              ] as const
            ).map(({ id, title, icon: Icon }) => (
              <button
                key={id}
                data-gaze-id={`sky-${id}`}
                onClick={() => setAtmosphere(id)}
                title={title}
                className={`p-1.5 rounded-lg border flex justify-center transition ${
                  world.timeOfDay === id
                    ? 'bg-white text-black border-white'
                    : 'bg-zinc-950 text-zinc-400 border-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            ))}
          </div>
        </div>

        <div className="pt-1.5 border-t border-white/10 flex flex-col gap-1.5">
          <button
            data-gaze-id="toggle-air-writing"
            onClick={() => updateSettings({ airWritingEnabled: !airWritingEnabled })}
            className={`flex items-center justify-center gap-2 py-1.5 px-2.5 rounded-lg text-xs font-medium transition ${
              airWritingEnabled
                ? 'bg-white text-black'
                : 'bg-zinc-950 hover:bg-zinc-900 border border-white/10 text-zinc-200'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            Air Sketch
          </button>

          <div className="grid grid-cols-4 gap-1">
            <button
              data-gaze-id="scene-undo"
              disabled={undoStackLen === 0}
              onClick={undo}
              className="p-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-white/10 disabled:opacity-30 text-zinc-200 flex justify-center"
              title="Undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              data-gaze-id="scene-redo"
              disabled={redoStackLen === 0}
              onClick={redo}
              className="p-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-white/10 disabled:opacity-30 text-zinc-200 flex justify-center"
              title="Redo"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              data-gaze-id="scene-duplicate"
              disabled={!selectedObj}
              onClick={() => selectedObj && duplicateObject(selectedObj.id, 1)}
              className="p-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-white/10 disabled:opacity-30 text-zinc-200 flex justify-center"
              title="Duplicate"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              data-gaze-id="scene-delete"
              disabled={!selectedObj}
              onClick={handleDeleteSelected}
              className="p-1.5 rounded-lg bg-zinc-950 hover:bg-white hover:text-black border border-white/10 disabled:opacity-30 text-zinc-300 flex justify-center"
              title="Delete"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            data-gaze-id="scene-reset"
            disabled={objects.length === 0}
            onClick={resetScene}
            className="flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-900 border border-white/10 disabled:opacity-30 text-[11px] text-zinc-400 hover:text-white transition"
          >
            <RotateCcw className="w-3 h-3" />
            Clear Scene
          </button>
        </div>
      </div>

      {/* Right Floating Figure, Sub-Part & Animation Inspector */}
      {objects.length > 0 && (
        <div className="absolute top-4 right-4 z-20 glass-panel rounded-2xl p-3 w-64 max-h-[calc(100%-12rem)] flex flex-col gap-3 overflow-y-auto">
          {/* Scene Objects */}
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 mb-1.5">
              Scene Figures ({objects.length})
            </div>
            <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
              {objects.map((obj) => {
                const selected = obj.id === selectedObjectId;
                return (
                  <button
                    key={obj.id}
                    data-gaze-id={`obj-${obj.id}`}
                    onClick={() => selectObject(obj.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition ${
                      selected
                        ? 'bg-white text-black font-medium'
                        : 'hover:bg-white/10 text-zinc-300'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/30"
                        style={{ backgroundColor: obj.color || '#ffffff' }}
                      />
                      <span className="truncate">{obj.name}</span>
                    </span>
                    <span className={`font-mono text-[10px] ${selected ? 'text-zinc-600' : 'text-zinc-500'}`}>
                      {obj.animation ? '▶' : obj.parts?.length ? `${obj.parts.length}p` : obj.type}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedObj && (
            <>
              {/* Instant Animation Controls */}
              <div className="pt-2.5 border-t border-white/10 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
                    Animate
                  </span>
                  {selectedObj.animation && (
                    <button
                      onClick={() => triggerAnimation('none', false)}
                      className="text-[10px] px-2 py-0.5 rounded bg-white text-black font-medium"
                    >
                      Stop
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {ANIM_PRESETS.map((a) => {
                    const active = selectedObj.animation?.preset === a.id;
                    return (
                      <button
                        key={a.id}
                        data-gaze-id={`anim-${a.id}`}
                        onClick={() => triggerAnimation(a.id, a.loop)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-medium flex items-center gap-1 border transition ${
                          active
                            ? 'bg-white text-black border-white'
                            : 'bg-zinc-950 text-zinc-300 border-white/10 hover:border-white/40 hover:text-white'
                        }`}
                      >
                        <Play className="w-2.5 h-2.5" />
                        {a.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Per-Part Modeling Selector (Double-click in 3D or pick here!) */}
              {selectedObj.parts && selectedObj.parts.length > 0 && (
                <div className="pt-2.5 border-t border-white/10 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
                      Parts (Model Separately)
                    </span>
                    {selectedPartIndex !== null && (
                      <button
                        onClick={() => selectPart(null)}
                        className="text-[10px] text-zinc-400 hover:text-white underline"
                      >
                        Whole
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {selectedObj.parts.map((part, idx) => {
                      const isPartSel = selectedPartIndex === idx;
                      return (
                        <button
                          key={`${part.name ?? part.shape}-${idx}`}
                          onClick={() => selectPart(isPartSel ? null : idx)}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-mono border transition flex items-center gap-1.5 ${
                            isPartSel
                              ? 'bg-white text-black border-white font-semibold'
                              : 'bg-zinc-950 text-zinc-300 border-white/10 hover:border-white/35'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full border border-black/30"
                            style={{ backgroundColor: part.color }}
                          />
                          {part.name ?? part.shape}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Material & Color Editor (Applies to Selected Part OR Whole Figure!) */}
              <div className="pt-2.5 border-t border-white/10 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
                    {selectedPart ? `Part: ${selectedPart.name ?? selectedPart.shape}` : 'Material'}
                  </span>
                  {selectedPart && selectedPartIndex !== null && (
                    <button
                      onClick={() => deletePart(selectedObj.id, selectedPartIndex)}
                      className="text-[10px] text-zinc-400 hover:text-white"
                      title="Delete this part"
                    >
                      Remove Part
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Color</span>
                  <input
                    type="color"
                    value={(selectedPart ? selectedPart.color : selectedObj.color) || '#ffffff'}
                    onChange={(e) => {
                      if (selectedPart && selectedPartIndex !== null) {
                        updatePart(selectedObj.id, selectedPartIndex, { color: e.target.value });
                      } else {
                        updateObject(selectedObj.id, { color: e.target.value });
                      }
                    }}
                    className="w-7 h-6 rounded bg-transparent border border-white/20 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Metallic</span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={selectedPart ? (selectedPart.metalness ?? 0.3) : selectedObj.metalness}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (selectedPart && selectedPartIndex !== null) {
                        updatePart(selectedObj.id, selectedPartIndex, { metalness: val });
                      } else {
                        updateObject(selectedObj.id, { metalness: val });
                      }
                    }}
                    className="w-28 accent-white"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 flex items-center gap-1">
                    <Sun className="w-3 h-3" /> Glow
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="2.5"
                    step="0.1"
                    value={selectedPart ? (selectedPart.emissiveIntensity ?? 0) : (selectedObj.emissiveIntensity ?? 0)}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      const glowColor = (selectedPart ? selectedPart.color : selectedObj.color) || '#ffffff';
                      if (selectedPart && selectedPartIndex !== null) {
                        updatePart(selectedObj.id, selectedPartIndex, {
                          emissive: val > 0 ? glowColor : undefined,
                          emissiveIntensity: val,
                        });
                      } else {
                        updateObject(selectedObj.id, {
                          emissive: val > 0 ? glowColor : undefined,
                          emissiveIntensity: val,
                        });
                      }
                    }}
                    className="w-28 accent-white"
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
