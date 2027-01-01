import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, Hand, Loader2, Sparkles, Square, Video, Wifi, WifiOff } from 'lucide-react';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { analyzeHand, classifySingleHandGesture } from '../../gestures/GestureEngine';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const HAND_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export const PhoneControllerView: React.FC<{ roomId: string }> = ({ roomId }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const landmarkerRef = useRef<HandLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastSentRef = useRef(0);
  const wasPinchingRef = useRef(false);
  const facingRef = useRef<'user' | 'environment'>('environment');

  const [connected, setConnected] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('environment');
  const [statusText, setStatusText] = useState('Choose Front or Rear camera, then tap Start');
  const [handState, setHandState] = useState<'none' | 'open' | 'pinch'>('none');
  const [snapshotSent, setSnapshotSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isRecordingDemo, setIsRecordingDemo] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [uploadingDemo, setUploadingDemo] = useState(false);
  const [demoResult, setDemoResult] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const isRecordingVideoRef = useRef(false);

  // Auto-reconnecting lightweight 120-byte pose WebSocket
  useEffect(() => {
    let alive = true;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (!alive) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/phone-controller/${encodeURIComponent(roomId)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!alive) return;
        setConnected(true);
      };
      ws.onclose = () => {
        if (!alive) return;
        setConnected(false);
        reconnectTimer = window.setTimeout(connect, 1500);
      };
      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    pingTimer = window.setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' }));
      }
    }, 4000);

    return () => {
      alive = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [roomId]);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const video = videoRef.current;
    if (video && video.srcObject) {
      (video.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    }
  }, []);

  const startPhoneTracking = useCallback(
    async (mode: 'user' | 'environment') => {
      facingRef.current = mode;
      setFacingMode(mode);
      setLoading(true);
      setStatusText('Starting HD camera & MediaPipe...');
      stopCamera();

      try {
        if (!landmarkerRef.current) {
          const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
          landmarkerRef.current = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' },
            runningMode: 'VIDEO',
            numHands: 1,
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        }

        // Request 1080p HD on rear camera for crisp landmark precision; 720p on front camera
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: mode === 'environment' ? 1920 : 1280 },
            height: { ideal: mode === 'environment' ? 1080 : 720 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        setCameraReady(true);
        setStatusText('Streaming hand pose');

        const loop = () => {
          const vid = videoRef.current;
          const lm = landmarkerRef.current;
          // Pause MediaPipe while recording demo video so mobile GPU/RAM never freezes or crashes
          if (!isRecordingVideoRef.current && vid && lm && vid.readyState >= 2) {
            const now = performance.now();
            const res = lm.detectForVideo(vid, now);
            if (res.landmarks && res.landmarks.length > 0) {
              const hand = analyzeHand(
                res.landmarks[0],
                res.worldLandmarks?.[0] ?? res.landmarks[0],
                (res.handedness?.[0]?.[0]?.categoryName as 'Left' | 'Right') ?? 'Right',
              );
              const { gesture } = classifySingleHandGesture(hand, 0.085, wasPinchingRef.current);
              const pinchClosed = gesture === 'pinch' || gesture === 'fist';
              wasPinchingRef.current = pinchClosed;
              setHandState(pinchClosed ? 'pinch' : 'open');

              // Rear camera is not mirrored, so keep natural X; front camera is mirrored
              const handX = facingRef.current === 'environment' ? 1 - hand.palmCenter.x : hand.palmCenter.x;
              const wristLm = hand.landmarks[0];
              const midMcp = hand.landmarks[9];
              const palmScale = wristLm && midMcp ? Math.hypot(wristLm.x - midMcp.x, wristLm.y - midMcp.y) : 0.16;

              if (now - lastSentRef.current >= 30 && wsRef.current?.readyState === WebSocket.OPEN) {
                lastSentRef.current = now;
                wsRef.current.send(
                  JSON.stringify({
                    type: 'mirror',
                    hand_x: handX,
                    hand_y: hand.palmCenter.y,
                    hand_z: hand.palmCenter.z,
                    palm_scale: palmScale,
                    wrist_roll: hand.orientation.roll,
                    pinch_closed: pinchClosed,
                  }),
                );
              }
            } else {
              setHandState('none');
            }
          }
          rafRef.current = requestAnimationFrame(loop);
        };
        rafRef.current = requestAnimationFrame(loop);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Camera permission denied (HTTPS required)';
        setStatusText(msg);
      } finally {
        setLoading(false);
      }
    },
    [stopCamera],
  );

  useEffect(() => stopCamera, [stopCamera]);

  const sendSnapshotForGemini = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || wsRef.current?.readyState !== WebSocket.OPEN) return;
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = Math.round((video.videoHeight / video.videoWidth) * 960) || 540;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image_b64 = canvas.toDataURL('image/jpeg', 0.85);
    wsRef.current.send(JSON.stringify({ type: 'snapshot', image_b64 }));
    setSnapshotSent(true);
    window.setTimeout(() => setSnapshotSent(false), 1800);
  };

  const stopAndUploadDemoVideo = useCallback(() => {
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    isRecordingVideoRef.current = false;
    const mr = mediaRecorderRef.current;
    if (mr && mr.state !== 'inactive') {
      mr.stop();
    }
    setIsRecordingDemo(false);
  }, []);

  const toggleDemoVideoRecord = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isRecordingDemo) {
      stopAndUploadDemoVideo();
      return;
    }
    const video = videoRef.current;
    const stream = video?.srcObject as MediaStream | null;
    if (!stream || typeof MediaRecorder === 'undefined') {
      setDemoResult('Video recording unsupported in this browser');
      return;
    }

    const mimeCandidates = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    recordedChunksRef.current = [];
    setDemoResult(null);

    try {
      // 450 kbps keeps a full 60-second video around ~3.3 MB (fast upload, never OOMs mobile)
      const mr = new MediaRecorder(
        stream,
        chosenMime ? { mimeType: chosenMime, videoBitsPerSecond: 450_000 } : { videoBitsPerSecond: 450_000 },
      );
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      mr.onstop = () => {
        isRecordingVideoRef.current = false;
        const mime = (chosenMime || mr.mimeType || 'video/webm').split(';')[0];
        const blob = new Blob(recordedChunksRef.current, { type: mime });
        if (blob.size < 1000) {
          setDemoResult('Recording was empty — try again');
          return;
        }

        const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
        setUploadingDemo(true);
        setDemoResult(`Uploading ${sizeMb}MB → Building MuJoCo scene...`);
        void fetch('/api/ghost/video-imitate?auto_run_gemma=false', {
          method: 'POST',
          headers: { 'Content-Type': mime },
          body: blob,
        })
          .then(async (res) => {
            if (!res.ok) {
              const err = (await res.json().catch(() => ({}))) as { detail?: string };
              throw new Error(err.detail || `HTTP ${res.status}`);
            }
            const data = (await res.json()) as {
              skill?: { name?: string };
            };
            setDemoResult(`Scene built & Gemini replicating: ${data.skill?.name ?? 'Task'}`);
          })
          .catch((err) => {
            setDemoResult(err instanceof Error ? err.message : 'Video upload failed');
          })
          .finally(() => {
            setUploadingDemo(false);
          });
      };

      isRecordingVideoRef.current = true;
      mr.start(500);
      setIsRecordingDemo(true);
      setRecSeconds(0);
      let secs = 0;
      recTimerRef.current = window.setInterval(() => {
        secs += 1;
        setRecSeconds(secs);
      }, 1000);
    } catch (err) {
      isRecordingVideoRef.current = false;
      setDemoResult(err instanceof Error ? err.message : 'Could not start video recording');
    }
  };

  return (
    <div className="relative h-[100dvh] w-screen bg-black text-white overflow-hidden select-none">
      {/* Full-Screen Edge-to-Edge Phone Camera Feed */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 w-full h-full object-cover ${facingMode === 'user' ? '-scale-x-100' : ''} ${
          cameraReady ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Minimal Floating Top Controls (Maximizes Camera Screen) */}
      <div className="absolute top-3 inset-x-3 z-20 flex items-center justify-between gap-2">
        <div
          className={`px-3 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 backdrop-blur-xl border ${
            connected
              ? 'bg-black/65 text-white border-white/20'
              : 'bg-black/75 text-zinc-400 border-white/10'
          }`}
        >
          {connected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
          <span>{connected ? 'Paired' : 'Reconnecting'}</span>
        </div>

        {/* Explicit Rear HD / Front Camera Switcher */}
        <div className="flex items-center bg-black/70 backdrop-blur-xl rounded-full p-1 border border-white/15">
          <button
            onClick={() => {
              if (cameraReady) {
                void startPhoneTracking('environment');
              } else {
                setFacingMode('environment');
                facingRef.current = 'environment';
              }
            }}
            className={`px-3 py-1 rounded-full text-xs font-medium transition ${
              facingMode === 'environment' ? 'bg-white text-black' : 'text-zinc-300'
            }`}
          >
            Rear HD
          </button>
          <button
            onClick={() => {
              if (cameraReady) {
                void startPhoneTracking('user');
              } else {
                setFacingMode('user');
                facingRef.current = 'user';
              }
            }}
            className={`px-3 py-1 rounded-full text-xs font-medium transition ${
              facingMode === 'user' ? 'bg-white text-black' : 'text-zinc-300'
            }`}
          >
            Front
          </button>
        </div>
      </div>

      {/* Start Overlay (before camera starts) */}
      {!cameraReady && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 text-center gap-4 bg-black">
          <div className="w-16 h-16 rounded-full bg-white/10 flex items-center justify-center">
            <Camera className="w-7 h-7 text-white" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight">Modular Robotics Mirror</h1>
            <p className="text-xs text-zinc-400 max-w-xs">{statusText}</p>
          </div>
          <button
            onClick={() => void startPhoneTracking(facingMode)}
            disabled={loading}
            className="px-6 py-3 rounded-full bg-white text-black text-sm font-semibold flex items-center gap-2 shadow-lg"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
            <span>
              {loading ? 'Starting...' : `Start ${facingMode === 'environment' ? 'Rear HD' : 'Front'} Camera`}
            </span>
          </button>
        </div>
      )}

      {/* Live Video-to-Robot Status Banner */}
      {demoResult && (
        <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 max-w-[90vw] px-4 py-2 rounded-full bg-black/80 backdrop-blur-xl border border-white/20 text-xs text-white text-center truncate">
          {demoResult}
        </div>
      )}

      {/* Minimal Floating Bottom Pill (Hand Status + Real-World Video Imitation + Gemini Snap) */}
      {cameraReady && (
        <div className="absolute bottom-5 inset-x-3 z-20 flex items-center justify-between gap-2">
          <div className="px-3 py-2 rounded-full bg-black/70 backdrop-blur-xl border border-white/15 text-xs font-medium flex items-center gap-1.5">
            <Hand className="w-3.5 h-3.5 shrink-0" />
            <span>
              {handState === 'pinch'
                ? 'Grasping'
                : handState === 'open'
                  ? 'Open'
                  : 'Hand'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleDemoVideoRecord}
              disabled={uploadingDemo}
              className={`px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 shadow-lg transition ${
                isRecordingDemo
                  ? 'bg-white text-black animate-pulse'
                  : 'bg-black/75 text-white border border-white/25'
              }`}
            >
              {uploadingDemo ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : isRecordingDemo ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Video className="w-3.5 h-3.5" />
              )}
              <span>
                {uploadingDemo ? 'Imitating...' : isRecordingDemo ? `Stop (${recSeconds}s)` : 'Imitate Video'}
              </span>
            </button>

            <button
              onClick={sendSnapshotForGemini}
              className="px-3.5 py-2 rounded-full bg-white text-black text-xs font-semibold flex items-center gap-1.5 shadow-lg"
            >
              {snapshotSent ? <Check className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>{snapshotSent ? 'Sent' : 'Snap'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
