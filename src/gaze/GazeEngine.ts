import { clamp, fitRidgeRegression } from '../shared/math';
import type {
  AppSettings,
  EyeFeatures,
  GazeCalibrationModel,
  GazeCalibrationPoint,
  GazeEvent,
  NormalizedLandmark,
} from '../shared/types';

// MediaPipe Face Landmarker indices (with refine_landmarks / iris enabled: 478 landmarks)
const LEFT_EYE_OUTER = 33;
const LEFT_EYE_INNER = 133;
const LEFT_EYE_TOP = 159;
const LEFT_EYE_BOTTOM = 145;
const LEFT_IRIS_CENTER = 468;

const RIGHT_EYE_INNER = 362;
const RIGHT_EYE_OUTER = 263;
const RIGHT_EYE_TOP = 386;
const RIGHT_EYE_BOTTOM = 374;
const RIGHT_IRIS_CENTER = 473;

const NOSE_TIP = 1;
const LEFT_FACE_EDGE = 234;
const RIGHT_FACE_EDGE = 454;
const FOREHEAD = 10;
const CHIN = 152;

export const CALIBRATION_TARGETS: Array<{ id: number; x: number; y: number }> = [
  { id: 0, x: 0.12, y: 0.14 },
  { id: 1, x: 0.5, y: 0.14 },
  { id: 2, x: 0.88, y: 0.14 },
  { id: 3, x: 0.12, y: 0.5 },
  { id: 4, x: 0.5, y: 0.5 },
  { id: 5, x: 0.88, y: 0.5 },
  { id: 6, x: 0.12, y: 0.86 },
  { id: 7, x: 0.5, y: 0.86 },
  { id: 8, x: 0.88, y: 0.86 },
];

export function extractEyeFeatures(landmarks: NormalizedLandmark[]): EyeFeatures | null {
  if (landmarks.length < 478) return null;

  const lOuter = landmarks[LEFT_EYE_OUTER];
  const lInner = landmarks[LEFT_EYE_INNER];
  const lTop = landmarks[LEFT_EYE_TOP];
  const lBottom = landmarks[LEFT_EYE_BOTTOM];
  const lIris = landmarks[LEFT_IRIS_CENTER];

  const rInner = landmarks[RIGHT_EYE_INNER];
  const rOuter = landmarks[RIGHT_EYE_OUTER];
  const rTop = landmarks[RIGHT_EYE_TOP];
  const rBottom = landmarks[RIGHT_EYE_BOTTOM];
  const rIris = landmarks[RIGHT_IRIS_CENTER];

  const leftWidth = Math.hypot(lInner.x - lOuter.x, lInner.y - lOuter.y) || 1e-5;
  const leftHeight = Math.hypot(lBottom.x - lTop.x, lBottom.y - lTop.y) || 1e-5;
  const rightWidth = Math.hypot(rOuter.x - rInner.x, rOuter.y - rInner.y) || 1e-5;
  const rightHeight = Math.hypot(rBottom.x - rTop.x, rBottom.y - rTop.y) || 1e-5;

  // Normalized iris position inside each eye socket (mirrored horizontally for natural screen mapping)
  const leftIrisRatioX = clamp((lInner.x - lIris.x) / leftWidth, 0, 1);
  const leftIrisRatioY = clamp((lIris.y - lTop.y) / Math.max(leftHeight, 0.008), 0, 1);
  const rightIrisRatioX = clamp((rOuter.x - rIris.x) / rightWidth, 0, 1);
  const rightIrisRatioY = clamp((rIris.y - rTop.y) / Math.max(rightHeight, 0.008), 0, 1);

  const avgIrisX = (leftIrisRatioX + rightIrisRatioX) * 0.5;
  const avgIrisY = (leftIrisRatioY + rightIrisRatioY) * 0.5;

  // Head pose geometric proxies
  const nose = landmarks[NOSE_TIP];
  const leftEdge = landmarks[LEFT_FACE_EDGE];
  const rightEdge = landmarks[RIGHT_FACE_EDGE];
  const forehead = landmarks[FOREHEAD];
  const chin = landmarks[CHIN];

  const faceWidth = Math.max(Math.abs(rightEdge.x - leftEdge.x), 0.05);
  const faceHeight = Math.max(Math.abs(chin.y - forehead.y), 0.05);
  const faceCenterX = (leftEdge.x + rightEdge.x) * 0.5;
  const faceCenterY = (forehead.y + chin.y) * 0.5;

  // Mirrored yaw so turning head right shifts gaze right
  const headYaw = -((nose.x - faceCenterX) / faceWidth);
  const headPitch = (nose.y - faceCenterY) / faceHeight;
  const headRoll = Math.atan2(rOuter.y - lOuter.y, rOuter.x - lOuter.x);

  const leftEAR = leftHeight / leftWidth;
  const rightEAR = rightHeight / rightWidth;
  const avgEAR = (leftEAR + rightEAR) * 0.5;

  return {
    leftIrisRatioX,
    leftIrisRatioY,
    rightIrisRatioX,
    rightIrisRatioY,
    avgIrisX,
    avgIrisY,
    headYaw,
    headPitch,
    headRoll,
    leftEAR,
    rightEAR,
    avgEAR,
    faceConfidence: clamp(Math.min(faceWidth * 4, 1), 0.2, 1),
  };
}

export function buildFeatureVector(f: EyeFeatures): number[] {
  return [
    1,
    f.avgIrisX,
    f.avgIrisY,
    f.avgIrisX * f.avgIrisX,
    f.avgIrisY * f.avgIrisY,
    f.avgIrisX * f.avgIrisY,
    f.headYaw,
    f.headPitch,
  ];
}

export function trainGazeCalibration(
  points: GazeCalibrationPoint[],
  viewportWidth = 1280,
  viewportHeight = 720,
): GazeCalibrationModel | null {
  const X: number[][] = [];
  const yX: number[] = [];
  const yY: number[] = [];

  for (const pt of points) {
    for (const sample of pt.samples) {
      X.push(buildFeatureVector(sample));
      yX.push(pt.targetX);
      yY.push(pt.targetY);
    }
  }

  if (X.length < 9) return null;

  const weightsX = fitRidgeRegression(X, yX, 1.5e-3);
  const weightsY = fitRidgeRegression(X, yY, 1.5e-3);

  // Compute mean Euclidean error in pixels
  let totalErr = 0;
  for (let i = 0; i < X.length; i++) {
    const predX = dot(weightsX, X[i]);
    const predY = dot(weightsY, X[i]);
    const dx = (predX - yX[i]) * viewportWidth;
    const dy = (predY - yY[i]) * viewportHeight;
    totalErr += Math.hypot(dx, dy);
  }

  return {
    weightsX,
    weightsY,
    calibratedAt: Date.now(),
    errorPx: Math.round(totalErr / X.length),
    pointCount: points.filter((p) => p.samples.length > 0).length,
  };
}

function dot(a: number[], b: number[]): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export class GazeEngine {
  private smoothedX = 0.5;
  private smoothedY = 0.5;
  private initialized = false;

  // Dwell state
  private dwellTargetId: string | null = null;
  private dwellStartMs = 0;
  private dwellFiredForTarget = false;

  // Blink state
  private blinkStartMs: number | null = null;
  private lastBlinkConfirmMs = 0;

  public reset(): void {
    this.initialized = false;
    this.dwellTargetId = null;
    this.dwellStartMs = 0;
    this.dwellFiredForTarget = false;
    this.blinkStartMs = null;
  }

  public predictNormalized(
    features: EyeFeatures,
    calibration: GazeCalibrationModel | null,
    sensitivity: number,
  ): { x: number; y: number } {
    let rawX: number;
    let rawY: number;

    if (calibration && calibration.weightsX.length === 8 && calibration.weightsY.length === 8) {
      const vec = buildFeatureVector(features);
      rawX = dot(calibration.weightsX, vec);
      rawY = dot(calibration.weightsY, vec);
    } else {
      // Pure geometric uncalibrated fallback (iris ratio + head pose)
      rawX = 0.5 + (features.avgIrisX - 0.5) * 2.4 * sensitivity + features.headYaw * 1.15 * sensitivity;
      rawY = 0.5 + (features.avgIrisY - 0.45) * 2.2 * sensitivity + features.headPitch * 1.25 * sensitivity;
    }

    return {
      x: clamp(rawX, 0.01, 0.99),
      y: clamp(rawY, 0.01, 0.99),
    };
  }

  public processLandmarks(
    landmarks: NormalizedLandmark[],
    calibration: GazeCalibrationModel | null,
    settings: AppSettings,
    viewportWidth: number,
    viewportHeight: number,
    timestamp: number,
    focusedObjectId: string | null = null,
  ): { event: GazeEvent; features: EyeFeatures } | null {
    const features = extractEyeFeatures(landmarks);
    if (!features) return null;

    // Blink detection via Eye Aspect Ratio (EAR)
    const isBlinking = features.avgEAR < settings.blinkThresholdEAR;
    let blinkConfirmed = false;

    if (isBlinking) {
      if (this.blinkStartMs === null) {
        this.blinkStartMs = timestamp;
      }
    } else if (this.blinkStartMs !== null) {
      const blinkDuration = timestamp - this.blinkStartMs;
      this.blinkStartMs = null;
      // Deliberate blink confirmation window: 140ms .. 550ms, with 700ms cooldown
      if (
        settings.blinkClickEnabled &&
        blinkDuration >= 140 &&
        blinkDuration <= 550 &&
        timestamp - this.lastBlinkConfirmMs > 700
      ) {
        blinkConfirmed = true;
        this.lastBlinkConfirmMs = timestamp;
      }
    }

    // Freeze gaze coordinates during an active blink so eyelid closure doesn't jerk cursor down
    if (!isBlinking) {
      const pred = this.predictNormalized(features, calibration, settings.gazeSensitivity);
      if (!this.initialized) {
        this.smoothedX = pred.x;
        this.smoothedY = pred.y;
        this.initialized = true;
      } else {
        // Adaptive smoothing: faster response on large saccades, heavier smoothing during fixation
        const delta = Math.hypot(pred.x - this.smoothedX, pred.y - this.smoothedY);
        const alpha = clamp(settings.gazeSmoothing + delta * 0.9, 0.05, 0.65);
        this.smoothedX += (pred.x - this.smoothedX) * alpha;
        this.smoothedY += (pred.y - this.smoothedY) * alpha;
      }
    }

    const screenX = this.smoothedX * viewportWidth;
    const screenY = this.smoothedY * viewportHeight;

    // Resolve DOM element tagged with data-gaze-id
    let focusedElement: string | null = null;
    if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
      const elements = document.elementsFromPoint(screenX, screenY);
      for (const el of elements) {
        const gazeEl = el.closest?.('[data-gaze-id]') as HTMLElement | null;
        if (gazeEl) {
          focusedElement = gazeEl.dataset.gazeId ?? null;
          break;
        }
      }
    }

    // Dwell tracking on either DOM element or 3D scene object
    const activeTarget = focusedElement ?? (focusedObjectId ? `3d:${focusedObjectId}` : null);
    let dwellProgress = 0;
    let dwellTriggered = false;

    if (activeTarget) {
      if (activeTarget !== this.dwellTargetId) {
        this.dwellTargetId = activeTarget;
        this.dwellStartMs = timestamp;
        this.dwellFiredForTarget = false;
      } else {
        const elapsed = timestamp - this.dwellStartMs;
        dwellProgress = clamp(elapsed / Math.max(settings.dwellDurationMs, 250), 0, 1);
        if (dwellProgress >= 1 && !this.dwellFiredForTarget) {
          dwellTriggered = true;
          this.dwellFiredForTarget = true;
        }
      }
    } else {
      this.dwellTargetId = null;
      this.dwellStartMs = 0;
      this.dwellFiredForTarget = false;
    }

    const event: GazeEvent = {
      targetPosition: { x: screenX, y: screenY },
      normalizedPosition: { x: this.smoothedX, y: this.smoothedY },
      focusedElement,
      focusedObjectId,
      confidence: calibration ? Math.min(1, features.faceConfidence + 0.15) : features.faceConfidence * 0.85,
      timestamp,
      isBlinking,
      blinkConfirmed,
      dwellProgress,
      dwellTriggered,
    };

    return { event, features };
  }
}

export const gazeEngine = new GazeEngine();

