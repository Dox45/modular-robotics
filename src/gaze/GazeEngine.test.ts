import { describe, expect, it } from 'vitest';
import { CALIBRATION_TARGETS, GazeEngine, trainGazeCalibration } from './GazeEngine';
import type { EyeFeatures, GazeCalibrationPoint } from '../shared/types';

function makeFeatures(irisX: number, irisY: number, ear = 0.28): EyeFeatures {
  return {
    leftIrisRatioX: irisX,
    leftIrisRatioY: irisY,
    rightIrisRatioX: irisX,
    rightIrisRatioY: irisY,
    avgIrisX: irisX,
    avgIrisY: irisY,
    headYaw: (irisX - 0.5) * 0.2,
    headPitch: (irisY - 0.5) * 0.2,
    headRoll: 0,
    leftEAR: ear,
    rightEAR: ear,
    avgEAR: ear,
    faceConfidence: 0.95,
  };
}

describe('GazeOS Calibration & Prediction', () => {
  it('fits a 9-point ridge regression model with low pixel error', () => {
    const points: GazeCalibrationPoint[] = CALIBRATION_TARGETS.map((t) => ({
      id: t.id,
      targetX: t.x,
      targetY: t.y,
      samples: Array.from({ length: 8 }, (_, k) =>
        makeFeatures(
          0.2 + t.x * 0.6 + (k % 2 === 0 ? 0.002 : -0.002),
          0.25 + t.y * 0.5 + (k % 2 === 0 ? 0.002 : -0.002),
        ),
      ),
    }));

    const model = trainGazeCalibration(points, 1280, 720);
    expect(model).not.toBeNull();
    expect(model!.pointCount).toBe(9);
    expect(model!.errorPx).toBeLessThan(25);

    const engine = new GazeEngine();
    const predCenter = engine.predictNormalized(makeFeatures(0.5, 0.5), model, 1.0);
    expect(predCenter.x).toBeCloseTo(0.5, 1);
    expect(predCenter.y).toBeCloseTo(0.5, 1);
  });
});

