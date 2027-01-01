import React, { useCallback, useEffect, useRef } from 'react';
import { Bot, Camera, Settings, Sparkles } from 'lucide-react';
import { eventBus } from './shared/eventBus';
import { useAppStore } from './shared/store';
import type { AppSection } from './shared/types';
import { perceptionEngine } from './perception/PerceptionEngine';
import { gestureEngine } from './gestures/GestureEngine';
import { voiceEngine } from './voice/VoiceEngine';
import { multimodalEngine } from './interaction/MultimodalEngine';
import { CameraPreviewOverlay } from './interface/CameraPreviewOverlay';
import { ConfirmationModal } from './interface/ConfirmationModal';
import { GhostOperatorView } from './interface/views/GhostOperatorView';
import { PhoneControllerView } from './interface/views/PhoneControllerView';
import { SettingsView } from './interface/views/SettingsView';

const NAV_ITEMS: Array<{ id: AppSection; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'ghost', label: 'Modular Robotics', icon: Bot },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const App: React.FC = () => {
  const phoneRoomId =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('phone') : null;
  if (phoneRoomId) {
    return <PhoneControllerView roomId={phoneRoomId} />;
  }

  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);

  const activeSection = useAppStore((s) => s.activeSection);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const handsDetected = useAppStore((s) => s.handsDetected);
  const feedbackLog = useAppStore((s) => s.feedbackLog);

  const latestFeedback = feedbackLog[0];

  useEffect(() => {
    multimodalEngine.start();
    void voiceEngine.checkBackendCapabilities();
    return () => {
      multimodalEngine.stop();
    };
  }, []);

  useEffect(() => {
    perceptionEngine.setFpsCallback((fps) => {
      const st = useAppStore.getState();
      st.setTrackingTelemetry({
        faceDetected: st.faceDetected,
        handsDetected: st.handsDetected,
        fps,
      });
    });

    return perceptionEngine.subscribe((frame) => {
      const state = useAppStore.getState();
      if (state.settings.gestureEnabled) {
        const gResult = gestureEngine.processHands(
          frame.handLandmarks,
          frame.handWorldLandmarks,
          frame.handedness,
          state.settings,
          frame.timestamp,
        );
        if (gResult.event) {
          state.setGestureEvent(gResult.event);
          eventBus.emit('gesture', gResult.event);
        }
        state.setTrackingTelemetry({
          faceDetected: Boolean(frame.faceLandmarks),
          handsDetected: gResult.hands.length,
          fps: perceptionEngine.getFps(),
          trackedHands: gResult.hands,
        });
      }
    });
  }, []);

  const handleInitCamera = useCallback(async () => {
    const store = useAppStore.getState();
    store.setCameraStatus('initializing', null);
    try {
      await perceptionEngine.loadModels();
      store.setModelsLoaded(true);

      if (!hiddenVideoRef.current) {
        throw new Error('Video capture element not ready');
      }
      await perceptionEngine.startCamera(
        hiddenVideoRef.current,
        store.settings.selectedCameraId || undefined,
      );
      perceptionEngine.startLoop();
      store.setCameraStatus('active', null);
      store.pushFeedback('Camera & hand tracking active', 'system', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize webcam';
      const isDenied = msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed');
      store.setCameraStatus(isDenied ? 'denied' : 'error', msg);
      store.pushFeedback(msg, 'system', 'error');
    }
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-black text-zinc-100">
      <video ref={hiddenVideoRef} className="hidden" playsInline muted autoPlay />

      {/* Clean, Minimal Human Header */}
      <header className="h-14 shrink-0 px-5 border-b border-white/10 bg-[#0a0a0c]/95 backdrop-blur-xl flex items-center justify-between gap-4 z-30">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-white flex items-center justify-center text-black font-semibold text-xs">
            MR
          </div>
          <span className="font-semibold text-[15px] tracking-tight text-white">
            Modular Robotics
          </span>
        </div>

        <nav className="flex items-center gap-1 bg-white/[0.06] p-1 rounded-full">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeSection === id || (id === 'ghost' && activeSection !== 'settings');
            return (
              <button
                key={id}
                onClick={() => setActiveSection(id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 transition ${
                  active ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <button
          onClick={() => void handleInitCamera()}
          className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 transition ${
            cameraStatus === 'active'
              ? 'bg-white/15 text-white'
              : 'bg-white text-black hover:bg-zinc-200'
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          <span>
            {cameraStatus === 'active'
              ? handsDetected > 0
                ? 'Hand Tracked'
                : 'Camera On'
              : 'Connect Camera'}
          </span>
        </button>
      </header>

      <main className="relative flex-1 min-h-0 overflow-hidden">
        {activeSection === 'settings' ? (
          <SettingsView onInitCamera={handleInitCamera} />
        ) : (
          <GhostOperatorView onInitCamera={handleInitCamera} />
        )}

        {latestFeedback && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-30 pointer-events-none">
            <div className="glass-pill rounded-full px-4 py-1.5 flex items-center gap-2 text-xs shadow-lg">
              <Sparkles className="w-3.5 h-3.5 text-white" />
              <span className="text-zinc-100">{latestFeedback.message}</span>
            </div>
          </div>
        )}
      </main>

      <CameraPreviewOverlay />
      <ConfirmationModal />
    </div>
  );
};

export default App;
