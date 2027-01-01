import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  type FaceLandmarkerResult,
  type HandLandmarkerResult,
} from '@mediapipe/tasks-vision';
import type { NormalizedLandmark } from '../shared/types';

export interface PerceptionFrame {
  timestamp: number;
  videoWidth: number;
  videoHeight: number;
  faceLandmarks: NormalizedLandmark[] | null;
  handLandmarks: NormalizedLandmark[][];
  handWorldLandmarks: NormalizedLandmark[][];
  handedness: Array<'Left' | 'Right'>;
}

export type PerceptionFrameCallback = (frame: PerceptionFrame) => void;

const WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export class PerceptionEngine {
  private faceLandmarker: FaceLandmarker | null = null;
  private handLandmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private rafId: number | null = null;
  private lastVideoTime = -1;
  private running = false;
  private listeners = new Set<PerceptionFrameCallback>();
  private frameCounter = 0;
  private fpsTimestamp = 0;
  private currentFps = 0;
  private onFpsUpdate?: (fps: number) => void;

  public async loadModels(): Promise<void> {
    if (this.faceLandmarker && this.handLandmarker) return;

    const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);

    const [face, hand] = await Promise.all([
      FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: FACE_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      }).catch(() =>
        // Fallback to CPU if GPU delegate fails on older laptops
        FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: FACE_MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        }),
      ),
      HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      }).catch(() =>
        HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: HAND_MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.55,
        }),
      ),
    ]);

    this.faceLandmarker = face;
    this.handLandmarker = hand;
  }

  public async startCamera(videoEl: HTMLVideoElement, deviceId?: string): Promise<void> {
    this.stopCamera();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Webcam API (getUserMedia) is not supported in this browser.');
    }

    const constraints: MediaStreamConstraints = {
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30, max: 30 },
        facingMode: 'user',
      },
      audio: false,
    };

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    this.videoElement = videoEl;
    videoEl.srcObject = this.stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    await videoEl.play();
  }

  public attachVideoElement(videoEl: HTMLVideoElement): void {
    if (this.stream && videoEl.srcObject !== this.stream) {
      videoEl.srcObject = this.stream;
      videoEl.muted = true;
      videoEl.playsInline = true;
      void videoEl.play().catch(() => {});
    }
    this.videoElement = videoEl;
  }

  public getStream(): MediaStream | null {
    return this.stream;
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  public setFpsCallback(cb: (fps: number) => void): void {
    this.onFpsUpdate = cb;
  }

  public getFps(): number {
    return this.currentFps;
  }

  public subscribe(callback: PerceptionFrameCallback): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  public startLoop(): void {
    if (this.running) return;
    this.running = true;
    this.fpsTimestamp = performance.now();
    this.frameCounter = 0;

    const tick = () => {
      if (!this.running) return;
      this.processFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public stopLoop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public stopCamera(): void {
    this.stopLoop();
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  public areModelsLoaded(): boolean {
    return Boolean(this.faceLandmarker && this.handLandmarker);
  }

  private processFrame(): void {
    const video = this.videoElement;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;

    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;

    const now = performance.now();
    let faceResult: FaceLandmarkerResult | null = null;
    let handResult: HandLandmarkerResult | null = null;

    try {
      if (this.faceLandmarker) {
        faceResult = this.faceLandmarker.detectForVideo(video, now);
      }
      if (this.handLandmarker) {
        handResult = this.handLandmarker.detectForVideo(video, now);
      }
    } catch {
      return;
    }

    const faceLandmarks =
      faceResult?.faceLandmarks && faceResult.faceLandmarks.length > 0
        ? faceResult.faceLandmarks[0]
        : null;

    const handLandmarks = handResult?.landmarks ?? [];
    const handWorldLandmarks = handResult?.worldLandmarks ?? [];
    const handedness: Array<'Left' | 'Right'> = (handResult?.handednesses ?? []).map((h) => {
      const name = h[0]?.categoryName;
      return name === 'Left' ? 'Left' : 'Right';
    });

    const frame: PerceptionFrame = {
      timestamp: now,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      faceLandmarks,
      handLandmarks,
      handWorldLandmarks,
      handedness,
    };

    for (const listener of this.listeners) {
      listener(frame);
    }

    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
      this.onFpsUpdate?.(this.currentFps);
    }
  }
}

export const perceptionEngine = new PerceptionEngine();

export const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export function drawLandmarksOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: PerceptionFrame,
): void {
  ctx.clearRect(0, 0, width, height);

  // Draw iris + eye contour landmarks
  if (frame.faceLandmarks && frame.faceLandmarks.length >= 478) {
    const eyeIndices = [33, 133, 159, 145, 362, 263, 386, 374];
    const irisIndices = [468, 469, 470, 471, 472, 473, 474, 475, 476, 477];

    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    for (const idx of eyeIndices) {
      const lm = frame.faceLandmarks[idx];
      ctx.beginPath();
      ctx.arc((1 - lm.x) * width, lm.y * height, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#ffffff';
    for (const idx of irisIndices) {
      const lm = frame.faceLandmarks[idx];
      ctx.beginPath();
      ctx.arc((1 - lm.x) * width, lm.y * height, idx === 468 || idx === 473 ? 3.2 : 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Draw hand skeletons in crisp monochrome white/silver
  frame.handLandmarks.forEach((landmarks, handIdx) => {
    const color = handIdx === 0 ? 'rgba(255, 255, 255, 0.9)' : 'rgba(212, 212, 216, 0.75)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;

    for (const [a, b] of HAND_CONNECTIONS) {
      const lmA = landmarks[a];
      const lmB = landmarks[b];
      if (!lmA || !lmB) continue;
      ctx.beginPath();
      ctx.moveTo((1 - lmA.x) * width, lmA.y * height);
      ctx.lineTo((1 - lmB.x) * width, lmB.y * height);
      ctx.stroke();
    }

    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      ctx.fillStyle = isTip ? '#f8fafc' : color;
      ctx.beginPath();
      ctx.arc((1 - lm.x) * width, lm.y * height, isTip ? 3.8 : 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

