import React, { useEffect, useRef } from 'react';
import { Camera, Eye, Hand, Maximize2, Minimize2, X } from 'lucide-react';
import { useAppStore } from '../shared/store';
import { drawLandmarksOnCanvas, perceptionEngine } from '../perception/PerceptionEngine';

export const CameraPreviewOverlay: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const faceDetected = useAppStore((s) => s.faceDetected);
  const handsDetected = useAppStore((s) => s.handsDetected);
  const fps = useAppStore((s) => s.fps);
  const gestureType = useAppStore((s) => s.gestureEvent?.gestureType ?? 'none');
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);

  useEffect(() => {
    if (cameraStatus === 'active' && videoRef.current) {
      perceptionEngine.attachVideoElement(videoRef.current);
    }
  }, [cameraStatus, settings.cameraPreviewMinimized, settings.showCameraPreview]);

  useEffect(() => {
    if (cameraStatus !== 'active' || !settings.showLandmarks || settings.cameraPreviewMinimized) {
      return;
    }
    return perceptionEngine.subscribe((frame) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (canvas.width !== 240 || canvas.height !== 180) {
        canvas.width = 240;
        canvas.height = 180;
      }
      drawLandmarksOnCanvas(ctx, canvas.width, canvas.height, frame);
    });
  }, [cameraStatus, settings.showLandmarks, settings.cameraPreviewMinimized]);

  if (!settings.showCameraPreview || cameraStatus !== 'active') {
    return null;
  }

  if (settings.cameraPreviewMinimized) {
    return (
      <div className="fixed bottom-4 right-4 z-40 glass-pill rounded-full px-3.5 py-2 flex items-center gap-3 text-xs">
        <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
        <span className="text-zinc-100 font-medium">Vision Active</span>
        <span className="font-mono text-zinc-400">{fps} FPS</span>
        <button
          onClick={() => updateSettings({ cameraPreviewMinimized: false })}
          className="p-1 rounded-full hover:bg-zinc-800 text-zinc-300"
          title="Expand camera preview"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 right-4 z-40 w-60 glass-panel rounded-2xl overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/10 text-[11px]">
        <div className="flex items-center gap-1.5 text-zinc-200 font-medium">
          <Camera className="w-3.5 h-3.5 text-white" />
          <span>Vision Feed</span>
          <span className="font-mono text-zinc-500 ml-1">{fps}fps</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => updateSettings({ cameraPreviewMinimized: true })}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white"
            title="Minimize"
          >
            <Minimize2 className="w-3 h-3" />
          </button>
          <button
            onClick={() => updateSettings({ showCameraPreview: false })}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white"
            title="Hide preview (tracking stays active)"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="relative w-60 h-[180px] bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover scale-x-[-1] grayscale opacity-80"
        />
        {settings.showLandmarks && (
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full pointer-events-none"
          />
        )}
        <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 text-[10px]">
          <span
            className={`px-1.5 py-0.5 rounded-md flex items-center gap-1 backdrop-blur border ${
              faceDetected
                ? 'bg-white/15 border-white/30 text-white'
                : 'bg-black/70 border-white/10 text-zinc-500'
            }`}
          >
            <Eye className="w-3 h-3" />
            {faceDetected ? 'Face' : 'Lost'}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-md flex items-center gap-1 backdrop-blur border ${
              handsDetected > 0
                ? 'bg-white/20 border-white/35 text-white'
                : 'bg-black/70 border-white/10 text-zinc-500'
            }`}
          >
            <Hand className="w-3 h-3" />
            {handsDetected > 0 ? `${handsDetected} · ${gestureType.replace('_', ' ')}` : 'No hand'}
          </span>
        </div>
      </div>
    </div>
  );
};
