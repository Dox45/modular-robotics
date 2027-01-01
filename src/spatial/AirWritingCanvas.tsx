import React, { useEffect, useRef } from 'react';
import { Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { useAppStore } from '../shared/store';
import type { AirPoint } from '../shared/types';
import { recognizeAirDrawing, smoothPoints } from './AirWritingEngine';
import { multimodalEngine } from '../interaction/MultimodalEngine';

export const AirWritingCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const airStrokes = useAppStore((s) => s.airStrokes);
  const recognizedDrawing = useAppStore((s) => s.recognizedDrawing);
  const gestureEvent = useAppStore((s) => s.gestureEvent);
  const addAirStroke = useAppStore((s) => s.addAirStroke);
  const undoAirStroke = useAppStore((s) => s.undoAirStroke);
  const clearAirStrokes = useAppStore((s) => s.clearAirStrokes);
  const setRecognizedDrawing = useAppStore((s) => s.setRecognizedDrawing);
  const setIsAirDrawing = useAppStore((s) => s.setIsAirDrawing);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const activeStrokeRef = useRef<AirPoint[]>([]);
  const pointerDrawingRef = useRef(false);

  // Capture live index-finger pointing trajectory when in Air Writing mode
  useEffect(() => {
    if (!gestureEvent) return;

    if (gestureEvent.gestureType === 'point') {
      setIsAirDrawing(true);
      const pt: AirPoint = {
        x: gestureEvent.indexTipPosition.x,
        y: gestureEvent.indexTipPosition.y,
        t: gestureEvent.timestamp,
      };
      const prev = activeStrokeRef.current[activeStrokeRef.current.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.005) {
        activeStrokeRef.current.push(pt);
      }
    } else if (activeStrokeRef.current.length > 0) {
      setIsAirDrawing(false);
      if (activeStrokeRef.current.length >= 4) {
        const smoothed = smoothPoints(activeStrokeRef.current, 3);
        const stroke = {
          id: `stroke-${Date.now()}`,
          points: smoothed,
          color: '#ffffff',
        };
        addAirStroke(stroke);
        const all = [...useAppStore.getState().airStrokes];
        setRecognizedDrawing(recognizeAirDrawing(all));
      }
      activeStrokeRef.current = [];
    }
  }, [gestureEvent, addAirStroke, setRecognizedDrawing, setIsAirDrawing]);

  // Render strokes + live fingertip indicator
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const render = () => {
      const rect = canvas.getBoundingClientRect();
      if (canvas.width !== rect.width || canvas.height !== rect.height) {
        canvas.width = rect.width;
        canvas.height = rect.height;
      }
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const drawStroke = (pts: AirPoint[], color: string, glowing = false) => {
        if (pts.length < 2) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = glowing ? 5 : 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = color;
        ctx.shadowBlur = glowing ? 16 : 10;
        ctx.beginPath();
        ctx.moveTo(pts[0].x * w, pts[0].y * h);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x * w, pts[i].y * h);
        }
        ctx.stroke();
        ctx.restore();
      };

      const strokes = useAppStore.getState().airStrokes;
      for (const s of strokes) {
        drawStroke(s.points, s.color);
      }
      if (activeStrokeRef.current.length > 1) {
        drawStroke(activeStrokeRef.current, '#ffffff', true);
      }

      const g = useAppStore.getState().gestureEvent;
      if (g && g.handCount > 0) {
        const fx = g.indexTipPosition.x * w;
        const fy = g.indexTipPosition.y * h;
        ctx.save();
        ctx.beginPath();
        ctx.arc(fx, fy, g.gestureType === 'point' ? 9 : 6, 0, Math.PI * 2);
        ctx.fillStyle = g.gestureType === 'point' ? '#ffffff' : 'rgba(255,255,255,0.4)';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Pointer fallback for drawing without webcam
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    pointerDrawingRef.current = true;
    activeStrokeRef.current = [
      { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height, t: performance.now() },
    ];
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointerDrawingRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    activeStrokeRef.current.push({
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
      t: performance.now(),
    });
  };

  const handlePointerUp = () => {
    if (!pointerDrawingRef.current) return;
    pointerDrawingRef.current = false;
    if (activeStrokeRef.current.length >= 4) {
      const smoothed = smoothPoints(activeStrokeRef.current, 3);
      addAirStroke({ id: `stroke-${Date.now()}`, points: smoothed, color: '#ffffff' });
      const all = [...useAppStore.getState().airStrokes];
      setRecognizedDrawing(recognizeAirDrawing(all));
    }
    activeStrokeRef.current = [];
  };

  const handleTransformTo3D = () => {
    multimodalEngine.handleVoiceCommand({
      intent: 'draw_shape',
      arguments: { from_air_writing: true, shape: recognizedDrawing?.suggestedPrimitive ?? 'cube' },
      confidence: 0.95,
      transcript: 'Transform this drawing into a 3D object',
      source: 'local-fallback',
      timestamp: Date.now(),
    });
  };

  return (
    <div className="absolute inset-0 z-20 pointer-events-auto bg-black/55 backdrop-blur-[2px]">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        className="w-full h-full cursor-crosshair"
      />

      {/* Top Air Writing HUD */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 glass-panel rounded-2xl px-4 py-2.5 flex items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-white animate-pulse" />
          <span className="text-xs font-semibold uppercase tracking-wider text-white">
            Air Writing Canvas
          </span>
        </div>
        <span className="text-xs text-zinc-400">
          Point index finger to write (or drag with pointer)
        </span>
        {recognizedDrawing && (
          <div className="flex items-center gap-2 pl-3 border-l border-white/15">
            <span className="text-xs text-zinc-400">Recognized:</span>
            <span className="px-2 py-0.5 rounded-md bg-white text-black font-mono text-xs font-semibold">
              {recognizedDrawing.label}
              {recognizedDrawing.suggestedPrimitive ? ` → ${recognizedDrawing.suggestedPrimitive}` : ''}
            </span>
          </div>
        )}
        <div className="flex items-center gap-1.5 pl-2 border-l border-white/15">
          <button
            data-gaze-id="air-transform-3d"
            disabled={airStrokes.length === 0}
            onClick={handleTransformTo3D}
            className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white hover:bg-zinc-200 disabled:opacity-40 text-black text-xs font-medium transition"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Transform to 3D
          </button>
          <button
            data-gaze-id="air-undo"
            onClick={() => {
              undoAirStroke();
              const remaining = useAppStore.getState().airStrokes;
              setRecognizedDrawing(recognizeAirDrawing(remaining));
            }}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 transition"
            title="Undo stroke"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            data-gaze-id="air-clear"
            onClick={clearAirStrokes}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 transition"
            title="Clear canvas"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            data-gaze-id="air-close"
            onClick={() => updateSettings({ airWritingEnabled: false })}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 transition"
            title="Exit Air Writing"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

