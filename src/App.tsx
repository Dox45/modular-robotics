import React, { useCallback, useEffect, useRef } from 'react';
import { Bot, Camera, Eye, EyeOff, Settings, Sparkles } from 'lucide-react';
import { eventBus } from './shared/eventBus';
import { useAppStore } from './shared/store';
import type { AppSection } from './shared/types';
import { perceptionEngine } from './perception/PerceptionEngine';
import { gazeEngine } from './gaze/GazeEngine';
import { gestureEngine } from './gestures/GestureEngine';
import { voiceEngine } from './voice/VoiceEngine';
import { multimodalEngine } from './interaction/MultimodalEngine';
import { GazeCursorOverlay } from './interface/GazeCursorOverlay';
import { CameraPreviewOverlay } from './interface/CameraPreviewOverlay';
import { VoiceCommandBar } from './interface/VoiceCommandBar';
import { ConfirmationModal } from './interface/ConfirmationModal';
import { GhostOperatorView } from './interface/views/GhostOperatorView';
import { PhoneControllerView } from './interface/views/PhoneControllerView';
import { GazeOSView } from './interface/views/GazeOSView';
import { SettingsView } from './interface/views/SettingsView';

const NAV_ITEMS: Array<{ id: AppSection; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'ghost', label: 'Modular Robotics', icon: Bot },
  { id: 'gaze', label: 'Eye Calibration', icon: Eye },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const App: React.FC = () => {
  const phoneRoomId =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('phone') : null;
  if (phoneRoomId) {
    return <PhoneControllerView roomId={phoneRoomId} />;
  }

  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);
  const gazeRaycastObjRef = useRef<string | null>(null);

  const activeSection = useAppStore((s) => s.activeSection);
  const setActiveSection = useAppStore((s) => s.setActiveSection);
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const faceDetected = useAppStore((s) => s.faceDetected);
  const gazeEnabled = useAppStore((s) => s.settings.gazeEnabled);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setGazeEvent = useAppStore((s) => s.setGazeEvent);
  const feedbackLog = useAppStore((s) => s.feedbackLog);
  const selectedObjectId = useAppStore((s) => s.selectedObjectId);
  const objects = useAppStore((s) => s.objects);

  const selectedObj = objects.find((o) => o.id === selectedObjectId);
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

      if (state.settings.gazeEnabled && frame.faceLandmarks) {
        const result = gazeEngine.processLandmarks(
          frame.faceLandmarks,
          state.gazeCalibration,
          state.settings,
          window.innerWidth,
          window.innerHeight,
          frame.timestamp,
          gazeRaycastObjRef.current,
        );
        if (result) {
          state.setGazeEvent(result.event);
          eventBus.emit('gaze', result.event);
        }
      }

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
      } else {
        state.setTrackingTelemetry({
          faceDetected: Boolean(frame.faceLandmarks),
          handsDetected: 0,
          fps: perceptionEngine.getFps(),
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
      store.pushFeedback('Eye & vision tracking active', 'system', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize webcam';
      const isDenied = msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed');
      store.setCameraStatus(isDenied ? 'denied' : 'error', msg);
      store.pushFeedback(msg, 'system', 'error');
    }
  }, []);

  const handleGazeRaycastObject = useCallback((id: string | null) => {
    gazeRaycastObjRef.current = id;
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
            const active = activeSection === id;
            return (
              <button
                key={id}
                data-gaze-id={`nav-${id}`}
                onClick={() => setActiveSection(id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 transition ${
                  active
                    ? 'bg-white text-black shadow-sm'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <button
            data-gaze-id="topbar-toggle-gaze"
            onClick={() => {
              const next = !gazeEnabled;
              updateSettings({ gazeEnabled: next });
              if (!next) setGazeEvent(null);
            }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 transition border ${
              gazeEnabled
                ? 'bg-white/15 text-white border-white/25 hover:bg-white/25'
                : 'bg-transparent text-zinc-400 border-white/10 hover:text-white hover:border-white/25'
            }`}
            title={gazeEnabled ? 'Stop eye tracking cursor' : 'Enable eye tracking cursor'}
          >
            {gazeEnabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{gazeEnabled ? 'Stop Eye Tracking' : 'Eye Tracking Off'}</span>
          </button>

          <button
            data-gaze-id="topbar-start-vision"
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
                ? faceDetected
                  ? 'Camera Active'
                  : 'Camera On'
                : 'Connect Camera'}
            </span>
          </button>
        </div>
      </header>

      <main className="relative flex-1 min-h-0 overflow-hidden">
        {activeSection === 'ghost' && <GhostOperatorView onInitCamera={handleInitCamera} />}
        {activeSection === 'gaze' && <GazeOSView onInitCamera={handleInitCamera} />}
        {activeSection === 'settings' && <SettingsView onInitCamera={handleInitCamera} />}

        {latestFeedback && (
          <div className="fixed top-15 left-1/2 -translate-x-1/2 z-30 pointer-events-none">
            <div className="glass-pill rounded-full px-4 py-1.5 flex items-center gap-2 text-xs shadow-lg">
              <Sparkles className="w-3.5 h-3.5 text-white" />
              <span className="text-zinc-100">{latestFeedback.message}</span>
              {selectedObj && activeSection === 'spatial' && (
                <span className="pl-2 border-l border-white/15 text-zinc-400 font-mono text-[11px]">
                  {selectedObj.name}
                </span>
              )}
            </div>
          </div>
        )}
      </main>

      {activeSection !== 'ghost' && <VoiceCommandBar />}
      <CameraPreviewOverlay />
      <GazeCursorOverlay />
      <ConfirmationModal />
    </div>
  );
};

export default App;
