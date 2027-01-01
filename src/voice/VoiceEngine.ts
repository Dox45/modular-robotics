import { eventBus } from '../shared/eventBus';
import { useAppStore } from '../shared/store';
import type { VoiceCommand } from '../shared/types';
import { parseLocalFallbackCommand, validateVoiceCommand } from '../intelligence/actionSchemas';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
  resultIndex: number;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

export class VoiceEngine {
  private recognition: SpeechRecognitionLike | null = null;
  private liveWs: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private listening = false;
  private liveActive = false;

  public async checkBackendCapabilities(): Promise<{ geminiConfigured: boolean; liveAvailable: boolean }> {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { gemini_configured?: boolean; live_available?: boolean };
      const geminiConfigured = Boolean(data.gemini_configured);
      useAppStore.getState().setVoiceState({ geminiConfigured });
      return { geminiConfigured, liveAvailable: Boolean(data.live_available) };
    } catch {
      useAppStore.getState().setVoiceState({ geminiConfigured: false });
      return { geminiConfigured: false, liveAvailable: false };
    }
  }

  public buildMultimodalContext(): Record<string, unknown> {
    const state = useAppStore.getState();
    const selected = state.objects.find((o) => o.id === state.selectedObjectId) ?? null;
    const gazeFocused = state.gazeEvent?.focusedObjectId
      ? state.objects.find((o) => o.id === state.gazeEvent?.focusedObjectId) ?? null
      : null;

    return {
      activeSection: state.activeSection,
      interactionMode: state.interactionMode,
      world: state.world,
      selectedObject: selected
        ? {
            id: selected.id,
            name: selected.name,
            type: selected.type,
            color: selected.color,
            position: selected.position,
            scale: selected.scale,
            parts: selected.parts?.map((p) => ({
              name: p.name ?? p.shape,
              shape: p.shape,
              position: p.position,
              scale: p.scale,
              color: p.color,
            })),
          }
        : null,
      gazeFocusedObject: gazeFocused
        ? { id: gazeFocused.id, name: gazeFocused.name, type: gazeFocused.type }
        : null,
      gazeTargetPosition3D: state.gazeTargetPosition3D,
      activeGesture: state.gestureEvent?.gestureType ?? 'none',
      recognizedDrawing: state.recognizedDrawing,
      sceneObjects: state.objects.map((o) => ({
        id: o.id,
        name: o.name,
        type: o.type,
        color: o.color,
        position: o.position,
        partNames: o.parts?.map((p) => p.name ?? p.shape) ?? [],
      })),
    };
  }

  /**
   * Sends a natural-language transcript to the backend Gemini structured function-calling
   * endpoint (`/api/intent`), falling back transparently to local parser only if backend
   * is unreachable or unconfigured.
   */
  public async interpretTranscript(transcript: string): Promise<VoiceCommand | null> {
    const clean = transcript.trim();
    if (!clean) return null;

    const store = useAppStore.getState();
    store.setVoiceState({ voiceStatus: 'processing', lastTranscript: clean, voiceError: null });

    try {
      const response = await fetch('/api/intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: clean,
          context: this.buildMultimodalContext(),
        }),
      });

      if (response.ok) {
        const payload = (await response.json()) as {
          intent?: string;
          arguments?: Record<string, unknown>;
          target_reference?: string | null;
          confidence?: number;
          explanation?: string;
          source?: 'gemini-api' | 'local-fallback';
        };

        if (payload.intent) {
          const validated = validateVoiceCommand({
            intent: payload.intent,
            arguments: payload.arguments ?? {},
            targetReference: payload.target_reference ?? null,
            confidence: payload.confidence ?? 0.9,
            transcript: clean,
            explanation: payload.explanation,
            source: payload.source ?? 'gemini-api',
          });

          if (validated.valid) {
            store.setVoiceState({
              voiceStatus: this.listening ? 'listening' : this.liveActive ? 'live' : 'idle',
              lastVoiceCommand: validated.command,
            });
            eventBus.emit('voice', validated.command);
            return validated.command;
          } else {
            store.pushFeedback(`Blocked invalid Gemini action: ${validated.error}`, 'voice', 'warning');
          }
        }
      }
    } catch {
      // Backend unreachable -> fall through to local parser
    }

    const fallback = parseLocalFallbackCommand(clean);
    if (fallback) {
      store.setVoiceState({
        voiceStatus: this.listening ? 'listening' : 'idle',
        lastVoiceCommand: fallback,
      });
      eventBus.emit('voice', fallback);
      return fallback;
    }

    store.setVoiceState({
      voiceStatus: this.listening ? 'listening' : 'idle',
      voiceError: `Could not map "${clean}" to a permitted action.`,
    });
    store.pushFeedback(`Unrecognized command: "${clean}"`, 'voice', 'warning');
    return null;
  }

  public startSpeechRecognition(): void {
    const SpeechRec = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!SpeechRec) {
      useAppStore.getState().setVoiceState({
        voiceStatus: 'error',
        voiceError: 'Web Speech API is unavailable in this browser. Use the command input or Gemini Live.',
      });
      return;
    }

    this.stopSpeechRecognition();
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        useAppStore.getState().setVoiceState({ lastTranscript: transcript });
        if (result.isFinal && transcript.trim()) {
          void this.interpretTranscript(transcript);
        }
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'no-speech') return;
      useAppStore.getState().setVoiceState({
        voiceStatus: 'error',
        voiceError: `Microphone / speech error: ${ev.error}`,
      });
    };

    rec.onend = () => {
      if (this.listening) {
        try {
          rec.start();
        } catch {
          this.listening = false;
          useAppStore.getState().setVoiceState({ voiceStatus: 'idle' });
        }
      }
    };

    this.recognition = rec;
    this.listening = true;
    rec.start();
    useAppStore.getState().setVoiceState({ voiceStatus: 'listening', voiceError: null });
    useAppStore.getState().pushFeedback('Voice recognition active', 'voice', 'info');
  }

  public stopSpeechRecognition(): void {
    this.listening = false;
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    if (!this.liveActive) {
      useAppStore.getState().setVoiceState({ voiceStatus: 'idle' });
    }
  }

  /**
   * Connects to the backend Gemini Live WebSocket (`/ws/live`) and streams 16kHz PCM audio.
   */
  public async startGeminiLive(): Promise<void> {
    this.stopGeminiLive();
    const store = useAppStore.getState();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/live`;

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone permission denied';
      store.setVoiceState({ voiceStatus: 'error', voiceError: msg });
      return;
    }

    const ws = new WebSocket(wsUrl);
    this.liveWs = ws;

    ws.onopen = () => {
      this.liveActive = true;
      store.setVoiceState({
        geminiLiveConnected: true,
        voiceStatus: 'live',
        voiceError: null,
      });
      store.pushFeedback('Connected to Gemini Live audio session', 'voice', 'success');

      // Send initial multimodal context
      ws.send(JSON.stringify({ type: 'context', context: this.buildMultimodalContext() }));
      this.startAudioCapture(ws);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          transcript?: string;
          intent?: string;
          arguments?: Record<string, unknown>;
          target_reference?: string | null;
          explanation?: string;
          error?: string;
        };

        if (msg.type === 'transcript' && msg.transcript) {
          store.setVoiceState({ lastTranscript: msg.transcript });
        } else if (msg.type === 'action' && msg.intent) {
          const validated = validateVoiceCommand({
            intent: msg.intent,
            arguments: msg.arguments ?? {},
            targetReference: msg.target_reference ?? null,
            confidence: 0.94,
            transcript: msg.transcript ?? store.lastTranscript,
            explanation: msg.explanation,
            source: 'gemini-live',
          });
          if (validated.valid) {
            store.setVoiceState({ lastVoiceCommand: validated.command });
            eventBus.emit('voice', validated.command);
          }
        } else if (msg.type === 'error' && msg.error) {
          store.setVoiceState({ voiceError: msg.error });
          store.pushFeedback(msg.error, 'voice', 'warning');
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      this.stopGeminiLive();
    };

    ws.onerror = () => {
      store.setVoiceState({
        voiceStatus: 'error',
        geminiLiveConnected: false,
        voiceError: 'Gemini Live WebSocket connection failed. Ensure FastAPI backend is running.',
      });
      this.stopGeminiLive();
    };
  }

  private startAudioCapture(ws: WebSocket): void {
    if (!this.micStream) return;
    const AudioCtx = window.AudioContext;
    const ctx = new AudioCtx({ sampleRate: 16000 });
    this.audioCtx = ctx;

    const source = ctx.createMediaStreamSource(this.micStream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;

    processor.onaudioprocess = (event) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const input = event.inputBuffer.getChannelData(0);
      const pcm16 = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      ws.send(pcm16.buffer);
    };

    source.connect(processor);
    processor.connect(ctx.destination);
  }

  public stopGeminiLive(): void {
    this.liveActive = false;
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    if (this.liveWs) {
      try {
        this.liveWs.close();
      } catch {
        // ignore
      }
      this.liveWs = null;
    }
    useAppStore.getState().setVoiceState({
      geminiLiveConnected: false,
      voiceStatus: this.listening ? 'listening' : 'idle',
    });
  }

  public isListening(): boolean {
    return this.listening;
  }

  public isLiveActive(): boolean {
    return this.liveActive;
  }
}

export const voiceEngine = new VoiceEngine();

