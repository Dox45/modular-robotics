import type { OSBridgeStatus, PaperOutputEvent, PaperScanResult } from './paperTypes';

class OSControlClient {
  private ws: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private lastMoveSentMs = 0;

  public async checkStatus(): Promise<OSBridgeStatus> {
    try {
      const res = await fetch('/api/os-control/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as OSBridgeStatus;
    } catch {
      return {
        available: false,
        driver: 'virtual-only',
        sessionType: 'unknown',
        installHint: 'Start FastAPI backend (backend/.venv/bin/uvicorn main:app --reload --port 8000)',
      };
    }
  }

  public async scanPaper(imageBase64: string, instruction?: string): Promise<PaperScanResult> {
    const res = await fetch('/api/scan-paper', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_base64: imageBase64, instruction }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { detail?: string };
      throw new Error(errBody.detail || `Paper scan failed (HTTP ${res.status})`);
    }
    return (await res.json()) as PaperScanResult;
  }

  public connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/os-control`);
    this.ws = ws;
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
    };
  }

  public disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  public sendEvent(ev: PaperOutputEvent): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (ev.type === 'move_rel' || ev.type === 'move_abs') {
      const now = performance.now();
      if (now - this.lastMoveSentMs < 22) return; // cap at ~45Hz
      this.lastMoveSentMs = now;
    }
    this.ws.send(JSON.stringify(ev));
  }

  public playTactileTone(freq = 680, durationSec = 0.06): void {
    try {
      if (!this.audioCtx) {
        this.audioCtx = new window.AudioContext();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + durationSec);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + durationSec);
    } catch {
      // AudioContext unavailable
    }
  }
}

export const osControlClient = new OSControlClient();

