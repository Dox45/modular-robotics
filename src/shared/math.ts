import type { Vec2, Vec3 } from './types';

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

export function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function dist3D(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Solves a small linear system A * x = b using Gaussian elimination with partial pivoting.
 * Used for ridge regression in GazeOS screen calibration.
 */
export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(M[row][col]);
      if (val > maxVal) {
        maxVal = val;
        maxRow = row;
      }
    }

    if (maxVal < 1e-10) {
      continue;
    }

    if (maxRow !== col) {
      [M[col], M[maxRow]] = [M[maxRow], M[col]];
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

/**
 * Ridge regression: (X^T X + lambda * I) w = X^T y
 */
export function fitRidgeRegression(X: number[][], y: number[], lambda = 1e-3): number[] {
  const samples = X.length;
  if (samples === 0) return [];
  const features = X[0].length;

  const XtX: number[][] = Array.from({ length: features }, () => Array(features).fill(0));
  const Xty: number[] = Array(features).fill(0);

  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < features; j++) {
      Xty[j] += X[i][j] * y[i];
      for (let k = 0; k < features; k++) {
        XtX[j][k] += X[i][j] * X[i][k];
      }
    }
  }

  for (let j = 0; j < features; j++) {
    // Do not regularize bias term at index 0
    if (j > 0) {
      XtX[j][j] += lambda;
    }
  }

  return solveLinearSystem(XtX, Xty);
}

