import { clamp, lerp } from '../shared/math';
import type {
  AppSettings,
  GestureEvent,
  GestureType,
  HandOrientation,
  NormalizedLandmark,
  TrackedHand,
  Vec3,
} from '../shared/types';

// MediaPipe Hand Landmark indices
const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const INDEX_PIP = 6;
const INDEX_TIP = 8;
const MIDDLE_MCP = 9;
const MIDDLE_PIP = 10;
const MIDDLE_TIP = 12;
const RING_MCP = 13;
const RING_PIP = 14;
const RING_TIP = 16;
const PINKY_MCP = 17;
const PINKY_PIP = 18;
const PINKY_TIP = 20;

function dist2DLM(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function analyzeHand(
  landmarks: NormalizedLandmark[],
  worldLandmarks: NormalizedLandmark[],
  handedness: 'Left' | 'Right',
): TrackedHand {
  const wrist = landmarks[WRIST];
  const indexMcp = landmarks[INDEX_MCP];
  const middleMcp = landmarks[MIDDLE_MCP];
  const pinkyMcp = landmarks[PINKY_MCP];
  const thumbTip = landmarks[THUMB_TIP];
  const indexTip = landmarks[INDEX_TIP];

  // Mirror X so moving user's hand right moves cursor/object right
  const palmCenter = {
    x: 1 - (wrist.x + indexMcp.x + middleMcp.x + pinkyMcp.x) / 4,
    y: (wrist.y + indexMcp.y + middleMcp.y + pinkyMcp.y) / 4,
    z: (wrist.z + indexMcp.z + middleMcp.z + pinkyMcp.z) / 4,
  };

  // Pure 2D pinch ratio (ignores noisy MediaPipe Z depth on fingertips)
  const palmScale2D = Math.max(dist2DLM(wrist, middleMcp), 0.04);
  const pinchDistance = dist2DLM(thumbTip, indexTip) / palmScale2D;

  // Wrist orientation
  const dx = pinkyMcp.x - indexMcp.x;
  const dy = pinkyMcp.y - indexMcp.y;
  const roll = Math.atan2(dy, dx);
  const pitch = Math.atan2(middleMcp.y - wrist.y, Math.abs(middleMcp.z - wrist.z) + 0.1);
  const yaw = Math.atan2(pinkyMcp.z - indexMcp.z, Math.abs(dx) + 0.05);

  const orientation: HandOrientation = { roll, pitch, yaw };

  return {
    handedness,
    landmarks,
    worldLandmarks,
    palmCenter,
    indexTip: { x: 1 - indexTip.x, y: indexTip.y, z: indexTip.z },
    thumbTip: { x: 1 - thumbTip.x, y: thumbTip.y, z: thumbTip.z },
    pinchDistance,
    orientation,
    confidence: clamp(palmScale2D * 6.5, 0.6, 0.99),
  };
}

function isFingerExtended(
  landmarks: NormalizedLandmark[],
  mcpIdx: number,
  pipIdx: number,
  tipIdx: number,
): boolean {
  const wrist = landmarks[WRIST];
  const pipDist = dist2DLM(wrist, landmarks[pipIdx]);
  const tipDist = dist2DLM(wrist, landmarks[tipIdx]);
  const mcpDist = dist2DLM(wrist, landmarks[mcpIdx]);
  return tipDist > pipDist * 1.08 && tipDist > mcpDist * 1.18;
}

export function classifySingleHandGesture(
  hand: TrackedHand,
  pinchThreshold: number,
  wasPinching: boolean,
): { gesture: GestureType; confidence: number } {
  const lm = hand.landmarks;
  if (lm.length < 21) return { gesture: 'none', confidence: 0 };

  const wrist = lm[WRIST];
  const middleMcp = lm[MIDDLE_MCP];
  const palmScale = Math.max(dist2DLM(wrist, middleMcp), 0.04);

  // Generous 2D pinch ratio with strong hysteresis so raising/twisting hand never drops the object
  const scaleFactor = clamp(pinchThreshold / 0.085, 0.5, 1.6);
  const enterRatio = 0.56 * scaleFactor;
  const holdRatio = 0.82 * scaleFactor;
  const activeThreshold = wasPinching ? holdRatio : enterRatio;

  if (hand.pinchDistance < activeThreshold) {
    const conf = clamp(1 - hand.pinchDistance / (activeThreshold * 1.6), 0.72, 0.99);
    return { gesture: 'pinch', confidence: conf };
  }

  const indexExt = isFingerExtended(lm, INDEX_MCP, INDEX_PIP, INDEX_TIP);
  const middleExt = isFingerExtended(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP);
  const ringExt = isFingerExtended(lm, RING_MCP, RING_PIP, RING_TIP);
  const pinkyExt = isFingerExtended(lm, PINKY_MCP, PINKY_PIP, PINKY_TIP);
  const thumbExt = dist2DLM(lm[THUMB_TIP], lm[INDEX_MCP]) > palmScale * 0.48;

  if (indexExt && !middleExt && !ringExt && !pinkyExt) {
    return { gesture: 'point', confidence: 0.9 };
  }

  if (indexExt && middleExt && ringExt && pinkyExt && thumbExt) {
    return { gesture: 'open_palm', confidence: 0.92 };
  }

  if (!indexExt && !middleExt && !ringExt && !pinkyExt) {
    return { gesture: 'fist', confidence: 0.88 };
  }

  return { gesture: 'none', confidence: 0.5 };
}

export class GestureEngine {
  private stableGesture: GestureType = 'none';
  private candidateGesture: GestureType = 'none';
  private candidateSinceMs = 0;

  private smoothedHandPos: Vec3 | null = null;
  private smoothedRoll = 0;
  private smoothedSpan: number | null = null;
  private smoothedSpanX: number | null = null;
  private smoothedSpanY: number | null = null;
  private smoothedMidpoint: Vec3 | null = null;

  public reset(): void {
    this.stableGesture = 'none';
    this.candidateGesture = 'none';
    this.candidateSinceMs = 0;
    this.smoothedHandPos = null;
    this.smoothedSpan = null;
    this.smoothedSpanX = null;
    this.smoothedSpanY = null;
    this.smoothedMidpoint = null;
  }

  public processHands(
    handLandmarks: NormalizedLandmark[][],
    handWorldLandmarks: NormalizedLandmark[][],
    handedness: Array<'Left' | 'Right'>,
    settings: AppSettings,
    timestamp: number,
  ): { event: GestureEvent | null; hands: TrackedHand[] } {
    if (handLandmarks.length === 0) {
      this.smoothedHandPos = null;
      this.smoothedSpan = null;
      this.smoothedSpanX = null;
      this.smoothedSpanY = null;
      this.smoothedMidpoint = null;
      if (this.stableGesture !== 'none') {
        const prev = this.stableGesture;
        this.stableGesture = 'none';
        return {
          hands: [],
          event: {
            gestureType: 'none',
            previousGesture: prev,
            handPosition: { x: 0.5, y: 0.5, z: 0 },
            indexTipPosition: { x: 0.5, y: 0.5, z: 0 },
            handOrientation: { roll: 0, pitch: 0, yaw: 0 },
            pinchDistance: 1,
            twoHandSpan: null,
            twoHandSpanX: null,
            twoHandSpanY: null,
            twoHandDelta: 0,
            twoHandDeltaX: 0,
            twoHandDeltaY: 0,
            twoHandMidpoint: null,
            handCount: 0,
            confidence: 0,
            timestamp,
          },
        };
      }
      return { event: null, hands: [] };
    }

    const hands = handLandmarks.map((lm, i) =>
      analyzeHand(lm, handWorldLandmarks[i] ?? lm, handedness[i] ?? 'Right'),
    );

    const primary = hands[0];
    if (!this.smoothedHandPos) {
      this.smoothedHandPos = { ...primary.palmCenter };
      this.smoothedRoll = primary.orientation.roll;
    } else {
      const alpha = 0.42;
      this.smoothedHandPos = {
        x: lerp(this.smoothedHandPos.x, primary.palmCenter.x, alpha),
        y: lerp(this.smoothedHandPos.y, primary.palmCenter.y, alpha),
        z: lerp(this.smoothedHandPos.z, primary.palmCenter.z, alpha),
      };
      this.smoothedRoll = lerp(this.smoothedRoll, primary.orientation.roll, 0.35);
    }

    let rawGesture: GestureType = 'none';
    let confidence = 0;
    let twoHandSpan: number | null = null;
    let twoHandSpanX: number | null = null;
    let twoHandSpanY: number | null = null;
    let twoHandDelta = 0;
    let twoHandDeltaX = 0;
    let twoHandDeltaY = 0;
    let twoHandMidpoint: Vec3 | null = null;

    if (hands.length >= 2) {
      const h1 = hands[0];
      const h2 = hands[1];
      const rawSpanX = Math.max(Math.abs(h1.palmCenter.x - h2.palmCenter.x), 0.02);
      const rawSpanY = Math.max(Math.abs(h1.palmCenter.y - h2.palmCenter.y), 0.02);
      const rawSpan = Math.hypot(rawSpanX, rawSpanY);
      const rawMid: Vec3 = {
        x: (h1.palmCenter.x + h2.palmCenter.x) * 0.5,
        y: (h1.palmCenter.y + h2.palmCenter.y) * 0.5,
        z: (h1.palmCenter.z + h2.palmCenter.z) * 0.5,
      };

      if (this.smoothedSpan === null || this.smoothedSpanX === null || this.smoothedSpanY === null || !this.smoothedMidpoint) {
        this.smoothedSpan = rawSpan;
        this.smoothedSpanX = rawSpanX;
        this.smoothedSpanY = rawSpanY;
        this.smoothedMidpoint = rawMid;
      } else {
        const prevS = this.smoothedSpan;
        const prevX = this.smoothedSpanX;
        const prevY = this.smoothedSpanY;
        this.smoothedSpan = lerp(this.smoothedSpan, rawSpan, 0.35);
        this.smoothedSpanX = lerp(this.smoothedSpanX, rawSpanX, 0.35);
        this.smoothedSpanY = lerp(this.smoothedSpanY, rawSpanY, 0.35);
        this.smoothedMidpoint = {
          x: lerp(this.smoothedMidpoint.x, rawMid.x, 0.35),
          y: lerp(this.smoothedMidpoint.y, rawMid.y, 0.35),
          z: lerp(this.smoothedMidpoint.z, rawMid.z, 0.35),
        };
        twoHandDelta = this.smoothedSpan - prevS;
        twoHandDeltaX = this.smoothedSpanX - prevX;
        twoHandDeltaY = this.smoothedSpanY - prevY;
      }

      twoHandSpan = this.smoothedSpan;
      twoHandSpanX = this.smoothedSpanX;
      twoHandSpanY = this.smoothedSpanY;
      twoHandMidpoint = { ...this.smoothedMidpoint };

      rawGesture = 'two_hand_scale';
      confidence = Math.min(h1.confidence, h2.confidence);
    } else {
      this.smoothedSpan = null;
      this.smoothedSpanX = null;
      this.smoothedSpanY = null;
      this.smoothedMidpoint = null;
      const single = classifySingleHandGesture(
        primary,
        settings.pinchThreshold,
        this.stableGesture === 'pinch',
      );
      rawGesture = single.gesture;
      confidence = single.confidence;
    }

    if (confidence < settings.gestureConfidenceThreshold) {
      rawGesture = 'none';
    }

    const previousGesture = this.stableGesture;
    if (rawGesture !== this.stableGesture) {
      if (rawGesture !== this.candidateGesture) {
        this.candidateGesture = rawGesture;
        this.candidateSinceMs = timestamp;
      } else if (timestamp - this.candidateSinceMs >= settings.gestureDebounceMs) {
        this.stableGesture = rawGesture;
      }
    } else {
      this.candidateGesture = rawGesture;
      this.candidateSinceMs = timestamp;
    }

    const event: GestureEvent = {
      gestureType: this.stableGesture,
      previousGesture,
      handPosition: { ...this.smoothedHandPos },
      indexTipPosition: primary.indexTip,
      handOrientation: {
        ...primary.orientation,
        roll: this.smoothedRoll,
      },
      pinchDistance: primary.pinchDistance,
      twoHandSpan,
      twoHandSpanX,
      twoHandSpanY,
      twoHandDelta,
      twoHandDeltaX,
      twoHandDeltaY,
      twoHandMidpoint,
      handCount: hands.length,
      confidence,
      timestamp,
    };

    return { event, hands };
  }
}

export const gestureEngine = new GestureEngine();
