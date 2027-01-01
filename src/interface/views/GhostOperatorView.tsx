import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  CircleDot,
  Copy,
  Cpu,
  Download,
  Hand,
  Loader2,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { useAppStore } from '../../shared/store';
import { perceptionEngine } from '../../perception/PerceptionEngine';

interface MemoryGoal {
  id: string;
  instruction: string;
  skill: string;
  target_object: string;
  destination: string;
  attempts: number;
  max_attempts: number;
  status: 'executing' | 'recovering' | 'succeeded' | 'failed';
  failure_reason?: string | null;
  gemini_diagnosis?: string | null;
  next_step?: string;
}

interface AgenticMemorySnapshot {
  activeGoal: MemoryGoal | null;
  lastCompleted: MemoryGoal | null;
  history: MemoryGoal[];
  lessons: string[];
}

type TaskId = 'cube_sort' | 'cloth_fold' | 'drawer_store' | 'obstacle_clear' | 'tower_build';

const TASK_OPTIONS: Array<{ id: TaskId; label: string }> = [
  { id: 'cube_sort', label: 'Cubes' },
  { id: 'cloth_fold', label: 'Cloth' },
  { id: 'drawer_store', label: 'Drawer' },
  { id: 'obstacle_clear', label: 'Obstacle' },
  { id: 'tower_build', label: 'Tower' },
];

interface PandaTelemetry {
  taskId?: TaskId;
  taskName?: string;
  phoneConnected?: boolean;
  qpos: number[];
  eePos: number[];
  targetEe: number[];
  gripperOpen: boolean;
  contacts: number;
  predictionError: number;
  camera: string;
  mirrorEnabled: boolean;
  autoRecoveryEnabled: boolean;
  maxRecoveryAttempts?: number;
  recoveryInProgress: boolean;
  isRecording: boolean;
  recordedFrames: number;
  isReplaying: boolean;
  memory?: AgenticMemorySnapshot;
  status: string;
}

interface DistilledSkill {
  id: string;
  name: string;
  task_id: string;
  instruction: string;
  description: string;
  target_object: string;
  destination: string;
  relative_phases: Array<{ phase: string; ref: string; offset: number[]; gripper: string; hold: number }>;
  generalization_rule: string;
  teacher_model: string;
  source_episode_id?: string | null;
}

interface BenchmarkSummaryRow {
  condition: string;
  label: string;
  vision_calls: number;
  trials: number;
  successes: number;
  success_rate_pct: number;
  slips_induced: number;
  slips_recovered: number;
  recovery_rate_pct: number | null;
  mean_latency_ms: number;
}

interface BenchmarkState {
  running: boolean;
  progress: { completed: number; total: number; stage: string };
  report: {
    num_trials: number;
    student_model: string;
    skill_name: string;
    summary: BenchmarkSummaryRow[];
  } | null;
}

interface PandaEpisode {
  id: string;
  instruction: string;
  durationSec: number;
  frameCount: number;
  smoothnessScore: number;
}

interface GeminiTrace {
  human_observation: string;
  robot_observation: string;
  reasoning: string;
  skill: string;
  target_object: string;
}

export const GhostOperatorView: React.FC<{ onInitCamera: () => Promise<void> }> = ({ onInitCamera }) => {
  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const lastMirrorSentRef = useRef(0);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);

  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const gestureEvent = useAppStore((s) => s.gestureEvent);
  const trackedHands = useAppStore((s) => s.trackedHands);
  const handsDetected = useAppStore((s) => s.handsDetected);
  const pushFeedback = useAppStore((s) => s.pushFeedback);

  const [hasFrame, setHasFrame] = useState(false);
  const [telemetry, setTelemetry] = useState<PandaTelemetry | null>(null);
  const [connected, setConnected] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);

  const [mirrorEnabled, setMirrorEnabled] = useState(true);
  const [autoRecoveryEnabled, setAutoRecoveryEnabled] = useState(true);
  const [maxRetries, setMaxRetries] = useState(3);
  const [activeTask, setActiveTask] = useState<TaskId>('cube_sort');
  const [cameraView, setCameraView] = useState<'front_cam' | 'overhead_cam' | 'side_cam'>('front_cam');
  const [instruction, setInstruction] = useState('');
  const [isReasoning, setIsReasoning] = useState(false);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [liveVoiceText, setLiveVoiceText] = useState('');
  const [trace, setTrace] = useState<GeminiTrace | null>(null);
  const [episodes, setEpisodes] = useState<PandaEpisode[]>([]);
  const [skills, setSkills] = useState<DistilledSkill[]>([]);
  const [isDistilling, setIsDistilling] = useState(false);
  const [isImitatingVideo, setIsImitatingVideo] = useState(false);
  const [runningGemmaId, setRunningGemmaId] = useState<string | null>(null);
  const videoFileInputRef = useRef<HTMLInputElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'memory' | 'benchmark'>('memory');
  const [benchTrials, setBenchTrials] = useState<number>(5);
  const [benchState, setBenchState] = useState<BenchmarkState | null>(null);
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [phoneRoomId] = useState(() => `gr-${Math.random().toString(36).slice(2, 6)}`);
  const [phoneBaseUrl, setPhoneBaseUrl] = useState(() =>
    typeof window !== 'undefined' ? window.location.origin : 'https://your-app.run.app',
  );
  const [tunnelRunning, setTunnelRunning] = useState(false);
  const [tunnelProvider, setTunnelProvider] = useState<string | null>(null);
  const [tunnelLoading, setTunnelLoading] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [copiedPhoneUrl, setCopiedPhoneUrl] = useState(false);

  // Connect to MuJoCo Franka Emika Panda live WebSocket (low-latency binary JPEG + JSON telemetry + auto-reconnect)
  useEffect(() => {
    let alive = true;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (!alive) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/ghost`);
      ws.binaryType = 'blob';
      wsRef.current = ws;

      ws.onopen = () => {
        if (!alive) return;
        setConnected(true);
        setWsError(null);
      };
      ws.onmessage = (ev) => {
        // Binary JPEG frame -> off-main-thread hardware decode via createImageBitmap (zero base64 overhead)
        if (ev.data instanceof Blob) {
          if (isDrawingRef.current) return; // Drop stale frame on slow links so latency stays real-time
          isDrawingRef.current = true;
          void createImageBitmap(ev.data)
            .then((bitmap) => {
              const canvas = canvasRef.current;
              if (canvas) {
                if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                  canvas.width = bitmap.width;
                  canvas.height = bitmap.height;
                }
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  ctx.drawImage(bitmap, 0, 0);
                  setHasFrame(true);
                }
              }
              bitmap.close();
            })
            .catch(() => {})
            .finally(() => {
              isDrawingRef.current = false;
            });
          return;
        }

        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            image?: string;
            telemetry?: PandaTelemetry;
            diagnosis?: string;
            next_step?: string;
            skill?: string | DistilledSkill;
            gemma?: { student_model?: string; latency_ms?: number; reasoning?: string; waypoints?: unknown[]; error?: string };
            target_object?: string;
            error?: string;
          };
          if ((msg.type === 'telemetry' || msg.type === 'frame') && msg.telemetry) {
            setTelemetry(msg.telemetry);
            if (msg.telemetry.taskId) {
              setActiveTask(msg.telemetry.taskId);
            }
            if (typeof msg.telemetry.maxRecoveryAttempts === 'number') {
              setMaxRetries(msg.telemetry.maxRecoveryAttempts);
            }
          } else if (msg.type === 'video_imitation_event' && msg.skill && typeof msg.skill === 'object') {
            const sk = msg.skill;
            setSkills((prev) => [sk, ...prev.filter((x) => x.id !== sk.id)]);
            setDrawerOpen(true);
            setTrace({
              human_observation: `Real-World Video → Generated MuJoCo Scene (${sk.name})`,
              robot_observation: `Gemini replicating video task — Skill Card ready for Gemma!`,
              reasoning: msg.gemma?.reasoning || sk.description,
              skill: sk.name,
              target_object: sk.target_object,
            });
          } else if (msg.type === 'recovery_event' && msg.diagnosis) {
            setTrace({
              human_observation: 'Automatic Recovery',
              robot_observation: msg.diagnosis,
              reasoning: msg.next_step ?? 'Retrying grasp',
              skill: typeof msg.skill === 'string' ? msg.skill : 'pick_and_place',
              target_object: msg.target_object ?? 'red_cube',
            });
          } else if (msg.type === 'error' && msg.error) {
            setWsError(msg.error);
          }
        } catch {
          // ignore
        }
      };
      ws.onerror = () => {
        if (!alive) return;
        setWsError('Waiting for MuJoCo backend...');
      };
      ws.onclose = () => {
        if (!alive) return;
        setConnected(false);
        reconnectTimer = window.setTimeout(connect, 1500);
      };
    };

    connect();

    void fetch('/api/ghost/episodes')
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => Array.isArray(list) && setEpisodes(list as PandaEpisode[]))
      .catch(() => {});

    void fetch('/api/ghost/skills')
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => Array.isArray(list) && setSkills(list as DistilledSkill[]))
      .catch(() => {});

    return () => {
      alive = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  // Stream live MediaPipe hand pose -> Franka Emika Panda 7-DOF IK
  // Open palm / point moves arm with gripper open; pinch / fist closes gripper
  useEffect(() => {
    if (!mirrorEnabled || !connected || !gestureEvent || gestureEvent.handCount === 0) return;
    const now = performance.now();
    if (now - lastMirrorSentRef.current < 33) return;
    lastMirrorSentRef.current = now;

    const primaryHand = trackedHands[0];
    const wristLm = primaryHand?.landmarks[0];
    const midMcp = primaryHand?.landmarks[9];
    const palmScale = wristLm && midMcp ? Math.hypot(wristLm.x - midMcp.x, wristLm.y - midMcp.y) : undefined;

    sendWs({
      type: 'mirror',
      hand_x: gestureEvent.handPosition.x,
      hand_y: gestureEvent.handPosition.y,
      hand_z: gestureEvent.handPosition.z,
      palm_scale: palmScale,
      wrist_roll: gestureEvent.handOrientation.roll,
      pinch_closed: gestureEvent.gestureType === 'pinch' || gestureEvent.gestureType === 'fist',
    });
  }, [gestureEvent, trackedHands, mirrorEnabled, connected, sendWs]);

  const captureWebcamB64 = (): string | undefined => {
    const video = perceptionEngine.getVideoElement();
    if (!video || video.videoWidth === 0) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.78);
  };

  const runGeminiVisionAct = useCallback(
    async (customPrompt?: string) => {
      setIsReasoning(true);
      try {
        const webcam_b64 = captureWebcamB64();
        const text = (customPrompt ?? instruction).trim();
        const res = await fetch('/api/ghost/vision-act', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webcam_b64,
            instruction: text || undefined,
          }),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(err.detail || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as GeminiTrace & { status: string };
        setTrace(data);
        setInstruction('');
        setLiveVoiceText('');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not reach Gemini';
        pushFeedback(msg, 'system', 'error');
      } finally {
        setIsReasoning(false);
      }
    },
    [instruction, pushFeedback],
  );

  useEffect(() => {
    return () => {
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleVoiceMic = () => {
    if (isListeningVoice) {
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
      setIsListeningVoice(false);
      return;
    }

    const SpeechRec = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!SpeechRec) {
      pushFeedback('Voice input unavailable in this browser — type below.', 'voice', 'warning');
      return;
    }

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript ?? '';
        setLiveVoiceText(text);
        if (res.isFinal && text.trim()) {
          void runGeminiVisionAct(text.trim());
        }
      }
    };
    rec.onerror = (ev) => {
      if (ev.error === 'no-speech') return;
      setIsListeningVoice(false);
    };
    rec.onend = () => setIsListeningVoice(false);

    speechRecRef.current = rec;
    setIsListeningVoice(true);
    rec.start();
  };

  const toggleRecording = async () => {
    if (telemetry?.isRecording) {
      const res = await fetch('/api/ghost/record/stop', { method: 'POST' });
      const data = (await res.json()) as { episode?: PandaEpisode };
      if (data.episode) {
        setEpisodes((prev) => [data.episode!, ...prev]);
        setDrawerOpen(true);
      }
    } else {
      await fetch('/api/ghost/record/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: instruction.trim() || 'Robot demonstration' }),
      });
    }
  };

  const replayEpisode = async (epId: string) => {
    await fetch(`/api/ghost/record/replay/${epId}`, { method: 'POST' });
  };

  const distillWithGemini = async (episodeId?: string, customInstruction?: string) => {
    setIsDistilling(true);
    try {
      const webcam_b64 = captureWebcamB64();
      const res = await fetch('/api/ghost/distill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episode_id: episodeId,
          instruction: customInstruction || instruction.trim() || undefined,
          webcam_b64,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { skill: DistilledSkill };
      setSkills((prev) => [data.skill, ...prev]);
      setDrawerOpen(true);
      setTrace({
        human_observation: 'Gemini Teacher Distilled Skill',
        robot_observation: `Learned "${data.skill.name}" (${data.skill.relative_phases.length} phases) via ${data.skill.teacher_model}`,
        reasoning: data.skill.generalization_rule || data.skill.description,
        skill: 'distill',
        target_object: data.skill.target_object,
      });
    } catch (err) {
      pushFeedback(err instanceof Error ? err.message : 'Distillation failed', 'system', 'error');
    } finally {
      setIsDistilling(false);
    }
  };

  const runWithGemmaStudent = async (skill: DistilledSkill) => {
    setRunningGemmaId(skill.id);
    try {
      const res = await fetch('/api/ghost/gemma-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill_id: skill.id }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        student_model: string;
        latency_ms: number;
        reasoning: string;
        waypoints: unknown[];
      };
      setTrace({
        human_observation: `Gemma Student (${data.student_model} · No Vision · No Retraining)`,
        robot_observation: `Generated ${data.waypoints.length} adapted 3D waypoints in ${data.latency_ms}ms`,
        reasoning: data.reasoning,
        skill: skill.name,
        target_object: skill.target_object,
      });
    } catch (err) {
      pushFeedback(err instanceof Error ? err.message : 'Gemma Student run failed', 'system', 'error');
    } finally {
      setRunningGemmaId(null);
    }
  };

  const deleteSkill = async (skillId: string) => {
    await fetch(`/api/ghost/skills/${skillId}`, { method: 'DELETE' });
    setSkills((prev) => prev.filter((s) => s.id !== skillId));
  };

  const handleUploadDemoVideo = async (file: File) => {
    setIsImitatingVideo(true);
    try {
      const params = new URLSearchParams({ auto_run_gemma: 'false' });
      if (instruction.trim()) params.set('instruction', instruction.trim());
      const res = await fetch(`/api/ghost/video-imitate?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'video/mp4' },
        body: file,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        skill: DistilledSkill;
      };
      setSkills((prev) => [data.skill, ...prev.filter((x) => x.id !== data.skill.id)]);
      setTrace({
        human_observation: `Real-World Video → Programmatic MuJoCo Scene`,
        robot_observation: `Gemini replicating "${data.skill.name}" — click Run with Gemma below to test transfer!`,
        reasoning: data.skill.description,
        skill: data.skill.name,
        target_object: data.skill.target_object,
      });
    } catch (err) {
      pushFeedback(err instanceof Error ? err.message : 'Video imitation failed', 'system', 'error');
    } finally {
      setIsImitatingVideo(false);
    }
  };

  const startHttpsTunnel = useCallback(async () => {
    setTunnelLoading(true);
    setTunnelError(null);
    try {
      const port = Number(window.location.port) || 5173;
      const res = await fetch(`/api/ghost/tunnel/start?port=${port}`, { method: 'POST' });
      const data = (await res.json()) as {
        running: boolean;
        url?: string | null;
        provider?: string | null;
        error?: string | null;
      };
      if (data.running && data.url) {
        setTunnelRunning(true);
        setTunnelProvider(data.provider ?? 'tunnel');
        setPhoneBaseUrl(data.url);
      } else {
        setTunnelError(data.error ?? 'Could not start HTTPS tunnel');
      }
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : 'Tunnel request failed');
    } finally {
      setTunnelLoading(false);
    }
  }, []);

  const stopHttpsTunnel = useCallback(async () => {
    await fetch('/api/ghost/tunnel/stop', { method: 'POST' }).catch(() => {});
    setTunnelRunning(false);
    setTunnelProvider(null);
    setPhoneBaseUrl(window.location.origin);
  }, []);

  useEffect(() => {
    if (!drawerOpen || drawerTab !== 'benchmark') return;
    let active = true;
    const poll = () => {
      void fetch('/api/ghost/benchmark/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: BenchmarkState | null) => {
          if (active && data) setBenchState(data);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 1200);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [drawerOpen, drawerTab]);

  const startBenchmark = async () => {
    try {
      const res = await fetch('/api/ghost/benchmark/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ num_trials: benchTrials, skill_id: skills[0]?.id ?? null }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as BenchmarkState;
      setBenchState(data);
    } catch (err) {
      pushFeedback(err instanceof Error ? err.message : 'Benchmark failed to start', 'system', 'error');
    }
  };

  useEffect(() => {
    if (!phoneModalOpen) return;
    void fetch('/api/ghost/tunnel/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { running?: boolean; url?: string | null; provider?: string | null } | null) => {
        if (data?.running && data.url) {
          setTunnelRunning(true);
          setTunnelProvider(data.provider ?? 'tunnel');
          setPhoneBaseUrl(data.url);
        }
      })
      .catch(() => {});
  }, [phoneModalOpen]);

  const phonePairUrl = `${phoneBaseUrl.replace(/\/$/, '')}/phone.html?room=${phoneRoomId}`;
  const activeGoal = telemetry?.memory?.activeGoal ?? null;
  const memoryCount = (telemetry?.memory?.history?.length ?? 0) + episodes.length + skills.length;

  const quickActions: Array<{ label: string; onClick: () => void }> =
    activeTask === 'cloth_fold'
      ? [
          { label: 'Fold Cloth', onClick: () => sendWs({ type: 'skill', skill: 'fold_cloth', instruction: 'Fold the cloth cleanly in half' }) },
          { label: 'Wave', onClick: () => sendWs({ type: 'skill', skill: 'wave', instruction: 'Wave hello' }) },
        ]
      : activeTask === 'drawer_store'
        ? [
            { label: 'Open Drawer', onClick: () => sendWs({ type: 'skill', skill: 'open_drawer', instruction: 'Open the cabinet drawer' }) },
            { label: 'Store Gold Cube', onClick: () => sendWs({ type: 'skill', skill: 'store_in_drawer', instruction: 'Open drawer, store gold cube, and close it' }) },
            { label: 'Close Drawer', onClick: () => sendWs({ type: 'skill', skill: 'close_drawer', instruction: 'Close the cabinet drawer' }) },
          ]
        : activeTask === 'obstacle_clear'
          ? [
              { label: 'Clear Barrier', onClick: () => sendWs({ type: 'skill', skill: 'clear_obstacle', instruction: 'Move the barrier out of the way' }) },
              { label: 'Clear & Deliver', onClick: () => sendWs({ type: 'skill', skill: 'clear_and_pick', instruction: 'Clear the barrier and deliver the red cube' }) },
            ]
          : activeTask === 'tower_build'
            ? [
                { label: 'Build 3-Block Tower', onClick: () => sendWs({ type: 'skill', skill: 'build_tower', instruction: 'Stack all three cubes into a tower' }) },
                { label: 'Pick Red', onClick: () => sendWs({ type: 'skill', skill: 'pick_and_place', target_object: 'red_cube', instruction: 'Pick up the red cube' }) },
              ]
            : [
                { label: 'Pick Red', onClick: () => sendWs({ type: 'skill', skill: 'pick_and_place', target_object: 'red_cube', instruction: 'Pick up the red cube' }) },
                { label: 'Pick Blue', onClick: () => sendWs({ type: 'skill', skill: 'pick_and_place', target_object: 'blue_cube', instruction: 'Pick up the blue cube' }) },
                { label: 'Clean All', onClick: () => sendWs({ type: 'skill', skill: 'clean_all', instruction: 'Put all cubes in the bin' }) },
                { label: 'Wave', onClick: () => sendWs({ type: 'skill', skill: 'wave', instruction: 'Wave hello' }) },
              ];

  return (
    <div className="relative h-full w-full bg-[#09090b] overflow-hidden select-none">
      {/* Full-Screen Flicker-Free Canvas MuJoCo Franka Emika Panda Viewport */}
      <div className="absolute inset-0 flex items-center justify-center bg-[#09090b]">
        <canvas
          ref={canvasRef}
          className={`w-full h-full object-contain ${hasFrame ? 'opacity-100' : 'opacity-0'}`}
        />
        {!hasFrame && (
          <div className="absolute text-center space-y-3 px-6">
            <Loader2 className="w-7 h-7 animate-spin text-white/80 mx-auto" />
            <p className="text-sm text-zinc-400">
              {wsError ?? 'Connecting to robot simulation...'}
            </p>
          </div>
        )}
      </div>

      {/* Top-Left: Friendly Camera Switcher & Live Human Status */}
      <div className="absolute top-4 left-5 z-20 flex flex-col items-start gap-2">
        <div className="flex items-center bg-[#141417]/90 backdrop-blur-xl rounded-full p-1 border border-white/10 shadow-lg">
          {(
            [
              { id: 'front_cam', label: 'Front' },
              { id: 'overhead_cam', label: 'Top' },
              { id: 'side_cam', label: 'Side' },
            ] as const
          ).map((cam) => (
            <button
              key={cam.id}
              onClick={() => {
                setCameraView(cam.id);
                sendWs({ type: 'camera', camera: cam.id });
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition ${
                cameraView === cam.id ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {cam.label}
            </button>
          ))}
        </div>

        {telemetry && (
          <div className="px-3.5 py-2 rounded-full bg-[#141417]/90 backdrop-blur-xl border border-white/10 text-xs text-zinc-200 flex items-center gap-2 shadow-lg max-w-xs truncate">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                telemetry.recoveryInProgress ? 'bg-white animate-ping' : 'bg-white/80'
              }`}
            />
            <span className="truncate">{telemetry.status}</span>
          </div>
        )}
      </div>

      {/* Top-Center: Clean Mobile-App Task Selector */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 hidden md:flex items-center bg-[#141417]/90 backdrop-blur-xl rounded-full p-1 border border-white/10 shadow-lg">
        {TASK_OPTIONS.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setActiveTask(t.id);
              setTrace(null);
              sendWs({ type: 'switch_task', task_id: t.id });
            }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition ${
              activeTask === t.id ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Top-Right: Clean Mobile-Style Toggles & Memory Sheet Trigger */}
      <div className="absolute top-4 right-5 z-20 flex items-center gap-2">
        <button
          onClick={() => setPhoneModalOpen(true)}
          className={`px-3.5 py-2 rounded-full text-xs font-medium flex items-center gap-1.5 backdrop-blur-xl border shadow-lg transition ${
            telemetry?.phoneConnected
              ? 'bg-white text-black border-white'
              : 'bg-[#141417]/90 text-zinc-200 border-white/10 hover:bg-zinc-800'
          }`}
          title="Use your phone camera for high-res low-latency hand tracking"
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span>{telemetry?.phoneConnected ? 'Phone Connected' : 'Phone Cam'}</span>
        </button>

        <button
          onClick={() => {
            if (cameraStatus !== 'active') {
              void onInitCamera();
            } else {
              const next = !mirrorEnabled;
              setMirrorEnabled(next);
              sendWs({ type: 'mirror_toggle', enabled: next });
            }
          }}
          className={`px-3.5 py-2 rounded-full text-xs font-medium flex items-center gap-1.5 backdrop-blur-xl border shadow-lg transition ${
            cameraStatus === 'active' && mirrorEnabled
              ? 'bg-white text-black border-white'
              : 'bg-[#141417]/90 text-zinc-200 border-white/10 hover:bg-zinc-800'
          }`}
        >
          <Hand className="w-3.5 h-3.5" />
          <span>
            {cameraStatus === 'active'
              ? mirrorEnabled
                ? handsDetected > 0
                  ? 'Mirroring Hand'
                  : 'Mirror On'
                : 'Mirror Off'
              : 'Mirror Hand'}
          </span>
        </button>

        <div
          className={`flex items-center rounded-full backdrop-blur-xl border shadow-lg transition ${
            autoRecoveryEnabled
              ? 'bg-white text-black border-white'
              : 'bg-[#141417]/90 text-zinc-300 border-white/10'
          }`}
        >
          <button
            onClick={() => {
              const next = !autoRecoveryEnabled;
              setAutoRecoveryEnabled(next);
              sendWs({ type: 'auto_recovery_toggle', enabled: next });
            }}
            className="pl-3.5 pr-2 py-2 text-xs font-medium flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Auto-Recover</span>
          </button>
          {autoRecoveryEnabled && (
            <div className="flex items-center gap-0.5 pr-1.5 pl-1 border-l border-black/15">
              <button
                onClick={() => {
                  const next = Math.max(1, maxRetries - 1);
                  setMaxRetries(next);
                  sendWs({ type: 'set_max_retries', value: next });
                }}
                className="w-5 h-5 rounded-full hover:bg-black/10 text-xs font-bold flex items-center justify-center"
                title="Decrease max attempts"
              >
                −
              </button>
              <span className="text-[11px] font-semibold w-5 text-center tabular-nums">{maxRetries}×</span>
              <button
                onClick={() => {
                  const next = Math.min(10, maxRetries + 1);
                  setMaxRetries(next);
                  sendWs({ type: 'set_max_retries', value: next });
                }}
                className="w-5 h-5 rounded-full hover:bg-black/10 text-xs font-bold flex items-center justify-center"
                title="Increase max attempts"
              >
                +
              </button>
            </div>
          )}
        </div>

        <button
          onClick={() => setDrawerOpen((o) => !o)}
          className={`px-3.5 py-2 rounded-full text-xs font-medium flex items-center gap-1.5 backdrop-blur-xl border shadow-lg transition ${
            drawerOpen
              ? 'bg-white text-black border-white'
              : 'bg-[#141417]/90 text-zinc-200 border-white/10 hover:bg-zinc-800'
          }`}
        >
          <Brain className="w-3.5 h-3.5" />
          <span>Memory</span>
          {memoryCount > 0 && (
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                drawerOpen ? 'bg-black/15 text-black' : 'bg-white/15 text-white'
              }`}
            >
              {memoryCount}
            </span>
          )}
        </button>
      </div>

      {/* Floating Human Gemini Thought Bubble (Appears cleanly when Gemini speaks/recovers) */}
      {trace && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 max-w-lg w-[calc(100%-2rem)]">
          <div className="bg-[#141417]/92 backdrop-blur-xl border border-white/15 rounded-2xl px-4 py-3 shadow-2xl flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-full bg-white text-black flex items-center justify-center shrink-0 mt-0.5">
                <Sparkles className="w-3.5 h-3.5" />
              </div>
              <div className="text-xs leading-relaxed min-w-0">
                <div className="text-white font-medium">{trace.robot_observation}</div>
                <div className="text-zinc-400 mt-0.5">{trace.reasoning}</div>
              </div>
            </div>
            <button
              onClick={() => setTrace(null)}
              className="p-1 rounded-full text-zinc-500 hover:text-white hover:bg-white/10 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Bottom Floating Mobile-App Action Dock */}
      <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 w-[min(640px,calc(100vw-2rem))] flex flex-col gap-2.5">
        {/* Friendly Quick Action Chips (Adaptive to Active Task) */}
        <div className="flex items-center justify-center flex-wrap gap-1.5">
          {quickActions.map((btn) => (
            <button
              key={btn.label}
              onClick={btn.onClick}
              className="px-3.5 py-1.5 rounded-full bg-[#141417]/90 hover:bg-white hover:text-black text-zinc-200 border border-white/12 text-xs font-medium backdrop-blur-xl shadow-md transition"
            >
              {btn.label}
            </button>
          ))}

          <span className="w-px h-4 bg-white/15 mx-0.5" />

          <button
            onClick={() => sendWs({ type: 'sabotage', kind: 'slip_grasp' })}
            className="px-3.5 py-1.5 rounded-full bg-[#141417]/90 hover:bg-white hover:text-black text-zinc-200 border border-white/20 text-xs font-medium backdrop-blur-xl shadow-md flex items-center gap-1 transition"
          >
            <Zap className="w-3 h-3" />
            Slip
          </button>
          <button
            onClick={() => sendWs({ type: 'sabotage', kind: 'knock_cube' })}
            className="px-3.5 py-1.5 rounded-full bg-[#141417]/90 hover:bg-white hover:text-black text-zinc-200 border border-white/20 text-xs font-medium backdrop-blur-xl shadow-md transition"
          >
            Knock
          </button>
          <button
            onClick={() => sendWs({ type: 'sabotage', kind: 'reset' })}
            className="p-1.5 rounded-full bg-[#141417]/90 hover:bg-white hover:text-black text-zinc-300 border border-white/15 backdrop-blur-xl shadow-md transition"
            title="Reset scene"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void toggleRecording()}
            className={`px-3 py-1.5 rounded-full text-xs font-medium backdrop-blur-xl shadow-md flex items-center gap-1.5 border transition ${
              telemetry?.isRecording
                ? 'bg-white text-black border-white animate-pulse'
                : 'bg-[#141417]/90 text-zinc-200 border-white/15 hover:bg-white hover:text-black'
            }`}
          >
            {telemetry?.isRecording ? (
              <>
                <Square className="w-3 h-3 fill-current" />
                Stop ({telemetry.recordedFrames})
              </>
            ) : (
              <>
                <CircleDot className="w-3 h-3" />
                Record
              </>
            )}
          </button>
        </div>

        {/* Clean Human Voice + Message Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runGeminiVisionAct();
          }}
          className="bg-[#141417]/92 backdrop-blur-2xl border border-white/15 rounded-full p-1.5 pl-2 flex items-center gap-2 shadow-2xl"
        >
          <button
            type="button"
            onClick={toggleVoiceMic}
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition ${
              isListeningVoice
                ? 'bg-white text-black'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
            title={isListeningVoice ? 'Stop listening' : 'Speak to the robot'}
          >
            {isListeningVoice ? <Mic className="w-4 h-4 animate-pulse" /> : <MicOff className="w-4 h-4" />}
          </button>

          <input
            type="text"
            value={liveVoiceText || instruction}
            onChange={(e) => {
              setLiveVoiceText('');
              setInstruction(e.target.value);
            }}
            placeholder={isListeningVoice ? 'Listening... say a command' : 'Ask the robot to do something...'}
            className="flex-1 bg-transparent px-2 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none"
          />

          <button
            type="submit"
            disabled={isReasoning}
            className="w-10 h-10 rounded-full bg-white hover:bg-zinc-200 disabled:opacity-50 text-black flex items-center justify-center shrink-0 transition"
          >
            {isReasoning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </form>
      </div>

      {/* Phone Camera QR Pairing Modal */}
      {phoneModalOpen && (
        <div className="fixed inset-0 z-40 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[#121215] border border-white/15 rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-white" />
                <h3 className="text-base font-semibold text-white">Pair Phone Camera</h3>
              </div>
              <button
                onClick={() => setPhoneModalOpen(false)}
                className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Scan on your phone to run MediaPipe locally on your phone&apos;s camera and stream ultra-low-latency
              120-byte hand poses directly into MuJoCo.
            </p>

            {/* Built-in 1-Click HTTPS Tunnel for Local Testing */}
            {(phoneBaseUrl.includes('localhost') || phoneBaseUrl.includes('127.0.0.1') || tunnelRunning) && (
              <div className="p-3 rounded-2xl bg-white/[0.05] border border-white/10 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white">
                    {tunnelRunning ? `HTTPS Tunnel Live (${tunnelProvider})` : 'Localhost needs HTTPS for phone camera'}
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate">
                    {tunnelRunning ? phoneBaseUrl : 'Start a free instant tunnel to scan from your phone'}
                  </div>
                </div>
                {tunnelRunning ? (
                  <button
                    onClick={() => void stopHttpsTunnel()}
                    className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-medium shrink-0"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    onClick={() => void startHttpsTunnel()}
                    disabled={tunnelLoading}
                    className="px-3 py-1.5 rounded-full bg-white text-black hover:bg-zinc-200 disabled:opacity-50 text-[11px] font-semibold flex items-center gap-1 shrink-0"
                  >
                    {tunnelLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                    {tunnelLoading ? 'Starting...' : 'Start Tunnel'}
                  </button>
                )}
              </div>
            )}
            {tunnelError && <p className="text-[11px] text-zinc-400">{tunnelError}</p>}

            <div className="bg-white p-3.5 rounded-2xl w-fit mx-auto">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=200x200&bgcolor=ffffff&color=000000&data=${encodeURIComponent(phonePairUrl)}`}
                alt="Scan to open Phone Camera Controller"
                className="w-44 h-44 block"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] text-zinc-400">
                App Host URL (use your deployed HTTPS or tunnel URL for mobile camera access)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={phoneBaseUrl}
                  onChange={(e) => setPhoneBaseUrl(e.target.value)}
                  className="flex-1 bg-white/[0.06] border border-white/12 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-white/40"
                />
                <button
                  onClick={() => {
                    void navigator.clipboard.writeText(phonePairUrl);
                    setCopiedPhoneUrl(true);
                    window.setTimeout(() => setCopiedPhoneUrl(false), 1500);
                  }}
                  className="p-2 rounded-xl bg-white text-black hover:bg-zinc-200 transition"
                  title="Copy pairing link"
                >
                  {copiedPhoneUrl ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1 text-xs">
              <span className={telemetry?.phoneConnected ? 'text-white font-medium' : 'text-zinc-500'}>
                {telemetry?.phoneConnected ? 'Phone paired & streaming live' : 'Waiting for phone to connect...'}
              </span>
              <span className="text-zinc-500 font-mono text-[11px]">{phoneRoomId}</span>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Mobile-Style Slide-Over Sheet for Agentic Memory, Gemini->Gemma Distillation & Benchmark */}
      {drawerOpen && (
        <div className="absolute top-16 right-5 bottom-5 z-30 w-80 bg-[#121215]/95 backdrop-blur-2xl border border-white/15 rounded-3xl p-5 shadow-2xl flex flex-col gap-4 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center bg-white/[0.06] p-1 rounded-full">
              <button
                onClick={() => setDrawerTab('memory')}
                className={`px-3 py-1 rounded-full text-xs font-medium transition ${
                  drawerTab === 'memory' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Memory
              </button>
              <button
                onClick={() => setDrawerTab('benchmark')}
                className={`px-3 py-1 rounded-full text-xs font-medium transition ${
                  drawerTab === 'benchmark' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Benchmark
              </button>
            </div>
            <button
              onClick={() => setDrawerOpen(false)}
              className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {drawerTab === 'benchmark' ? (
            <div className="space-y-4">
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                Paired ablation on unseen randomized cube positions (100% real MuJoCo physics + live Gemma API, 0 vision calls).
              </p>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 bg-white/[0.06] p-1 rounded-full">
                  {[3, 5, 10].map((n) => (
                    <button
                      key={n}
                      onClick={() => setBenchTrials(n)}
                      disabled={benchState?.running}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition ${
                        benchTrials === n ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {n} trials
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => void startBenchmark()}
                  disabled={benchState?.running}
                  className="px-3.5 py-1.5 rounded-full bg-white text-black hover:bg-zinc-200 disabled:opacity-50 text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  {benchState?.running ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                  {benchState?.running ? 'Running' : 'Run'}
                </button>
              </div>

              {benchState?.running && (
                <div className="p-3 rounded-2xl bg-white/[0.05] border border-white/10 space-y-2">
                  <div className="flex items-center justify-between text-xs text-white">
                    <span>Evaluating...</span>
                    <span className="tabular-nums text-zinc-400">
                      {benchState.progress.completed}/{benchState.progress.total}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-white transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          (benchState.progress.completed / Math.max(1, benchState.progress.total)) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-zinc-400 truncate">{benchState.progress.stage}</p>
                </div>
              )}

              {benchState?.report && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>Student: {benchState.report.student_model}</span>
                    <a
                      href="/api/ghost/benchmark/export"
                      download="modular_robotics_benchmark.md"
                      className="text-white hover:underline flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" /> Export MD
                    </a>
                  </div>

                  {benchState.report.summary.map((row) => (
                    <div
                      key={row.condition}
                      className="p-3 rounded-2xl bg-white/[0.05] border border-white/10 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white">{row.label}</span>
                        <span className="text-sm font-semibold text-white tabular-nums">
                          {row.success_rate_pct}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-white" style={{ width: `${row.success_rate_pct}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
                        <span>
                          {row.successes}/{row.trials} passed
                          {row.recovery_rate_pct !== null ? ` · Rec ${row.recovery_rate_pct}%` : ''}
                        </span>
                        <span>{row.mean_latency_ms}ms · {row.vision_calls} img</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>

          {/* Gemini (Teacher) -> Gemma (Student, No Vision, No Retraining) */}
          <div className="space-y-2.5 pb-3 border-b border-white/10">
            <div className="flex items-center justify-between">
              <span className="text-xs text-zinc-400 font-medium flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-white" />
                Gemini → Gemma Policy Transfer
              </span>
              <button
                onClick={() => void distillWithGemini()}
                disabled={isDistilling}
                className="px-2.5 py-1 rounded-full bg-white text-black hover:bg-zinc-200 disabled:opacity-50 text-[11px] font-semibold flex items-center gap-1 transition"
              >
                {isDistilling ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                {isDistilling ? 'Distilling...' : 'Distill Task'}
              </button>
            </div>
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Gemini distills visual demos into symbolic Skill Cards. Gemma executes them with{' '}
              <span className="text-zinc-300">zero vision &amp; zero retraining</span>.
            </p>

            {/* Upload Real-World Human Demo Video (Desktop fallback alongside Phone Imitate Video) */}
            <input
              ref={videoFileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadDemoVideo(f);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => videoFileInputRef.current?.click()}
              disabled={isImitatingVideo}
              className="w-full py-2 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 text-xs font-medium text-white flex items-center justify-center gap-1.5 transition"
            >
              {isImitatingVideo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{isImitatingVideo ? 'Gemini Watching Video...' : 'Imitate Real-World Video (.mp4/.webm)'}</span>
            </button>

            {skills.length === 0 ? (
              <p className="text-xs text-zinc-500">
                Click <span className="text-zinc-300">Distill Task</span> (or distill a recorded demo below) to teach
                Gemma.
              </p>
            ) : (
              <div className="space-y-2">
                {skills.map((sk) => (
                  <div
                    key={sk.id}
                    className="p-3 rounded-2xl bg-white/[0.06] border border-white/12 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{sk.name}</div>
                        <div className="text-[11px] text-zinc-400">
                          {sk.relative_phases.length} phases · {sk.task_id}
                        </div>
                      </div>
                      <button
                        onClick={() => void deleteSkill(sk.id)}
                        className="p-1 rounded-full text-zinc-500 hover:text-white hover:bg-white/10"
                        title="Delete skill"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <button
                      onClick={() => void runWithGemmaStudent(sk)}
                      disabled={runningGemmaId === sk.id}
                      className="w-full py-1.5 rounded-full bg-white text-black hover:bg-zinc-200 disabled:opacity-50 text-xs font-semibold flex items-center justify-center gap-1.5 transition"
                    >
                      {runningGemmaId === sk.id ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Gemma Planning...
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3" />
                          Run with Gemma (No Vision)
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Current Task Memory */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-zinc-400 font-medium">
              <span>Current Task</span>
              <button
                onClick={() => void fetch('/api/ghost/memory/clear', { method: 'POST' })}
                className="text-zinc-500 hover:text-white"
              >
                Clear
              </button>
            </div>
            {activeGoal ? (
              <div className="p-3.5 rounded-2xl bg-white/[0.06] border border-white/10 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-white truncate">{activeGoal.instruction}</span>
                  <span className="px-2 py-0.5 rounded-full bg-white text-black text-[10px] font-semibold capitalize shrink-0">
                    {activeGoal.status}
                  </span>
                </div>
                {activeGoal.failure_reason && (
                  <p className="text-xs text-zinc-400">{activeGoal.failure_reason}</p>
                )}
                {activeGoal.next_step && (
                  <p className="text-xs text-zinc-300">Next: {activeGoal.next_step}</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                No active task yet. Ask the robot to pick up or stack a cube.
              </p>
            )}
          </div>

          {/* Recent Task History */}
          {telemetry?.memory?.history && telemetry.memory.history.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs text-zinc-400 font-medium">Recent Memory</div>
              <div className="space-y-1.5">
                {telemetry.memory.history.slice(0, 5).map((item) => (
                  <div
                    key={item.id}
                    className="px-3.5 py-2.5 rounded-2xl bg-white/[0.04] border border-white/8 flex items-center justify-between gap-2"
                  >
                    <span className="text-xs text-zinc-200 truncate">{item.instruction}</span>
                    <span className="text-[11px] text-zinc-400 capitalize shrink-0">
                      {item.status} ({item.attempts}×)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Learned Lessons */}
          {telemetry?.memory?.lessons && telemetry.memory.lessons.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs text-zinc-400 font-medium">What the Robot Learned</div>
              {telemetry.memory.lessons.slice(0, 3).map((lesson, i) => (
                <p key={i} className="text-xs text-zinc-300 bg-white/[0.04] rounded-xl px-3 py-2">
                  {lesson}
                </p>
              ))}
            </div>
          )}

          {/* Recorded Transferable Episodes */}
          <div className="space-y-2 pt-2 border-t border-white/10">
            <div className="text-xs text-zinc-400 font-medium">
              Saved Robot Datasets ({episodes.length})
            </div>
            {episodes.length === 0 ? (
              <p className="text-xs text-zinc-500">
                Tap Record to capture a transferable 7-DOF demonstration file for real robots.
              </p>
            ) : (
              episodes.map((ep) => (
                <div
                  key={ep.id}
                  className="p-3 rounded-2xl bg-white/[0.05] border border-white/10 space-y-2"
                >
                  <div className="text-xs font-medium text-white truncate">{ep.instruction}</div>
                  <div className="text-[11px] text-zinc-400">
                    {ep.durationSec}s · {ep.frameCount} steps · {ep.smoothnessScore}% smooth
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => void replayEpisode(ep.id)}
                      className="flex-1 py-1.5 rounded-full bg-white text-black text-xs font-medium flex items-center justify-center gap-1 hover:bg-zinc-200 transition"
                    >
                      <Play className="w-3 h-3" /> Replay
                    </button>
                    <button
                      onClick={() => void distillWithGemini(ep.id, ep.instruction)}
                      disabled={isDistilling}
                      className="flex-1 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-medium flex items-center justify-center gap-1 transition"
                    >
                      <Sparkles className="w-3 h-3" /> Distill
                    </button>
                    <a
                      href={`/api/ghost/episodes/${ep.id}/export`}
                      download={`${ep.id}.jsonl`}
                      className="px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-medium flex items-center justify-center transition"
                      title="Export LeRobot JSONL"
                    >
                      <Download className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
