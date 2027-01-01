import type { AirPoint, AirStroke, PrimitiveType, RecognizedDrawing } from '../shared/types';

export function smoothPoints(points: AirPoint[], windowSize = 3): AirPoint[] {
  if (points.length <= 2) return points;
  const out: AirPoint[] = [points[0]];
  const half = Math.floor(windowSize / 2);

  for (let i = 1; i < points.length - 1; i++) {
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(points.length - 1, i + half); j++) {
      sx += points[j].x;
      sy += points[j].y;
      count++;
    }
    out.push({ x: sx / count, y: sy / count, t: points[i].t });
  }
  out.push(points[points.length - 1]);
  return out;
}

function resamplePoints(points: AirPoint[], n = 32): Array<{ x: number; y: number }> {
  if (points.length === 0) return [];
  if (points.length === 1) return Array.from({ length: n }, () => ({ x: points[0].x, y: points[0].y }));

  let totalLen = 0;
  for (let i = 1; i < points.length; i++) {
    totalLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  if (totalLen < 1e-5) {
    return Array.from({ length: n }, () => ({ x: points[0].x, y: points[0].y }));
  }

  const interval = totalLen / (n - 1);
  const resampled: Array<{ x: number; y: number }> = [{ x: points[0].x, y: points[0].y }];
  let D = 0;
  const pts = points.map((p) => ({ x: p.x, y: p.y }));

  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (D + d >= interval) {
      const t = (interval - D) / (d || 1e-5);
      const q = {
        x: pts[i - 1].x + t * (pts[i].x - pts[i - 1].x),
        y: pts[i - 1].y + t * (pts[i].y - pts[i - 1].y),
      };
      resampled.push(q);
      pts.splice(i, 0, q);
      D = 0;
    } else {
      D += d;
    }
  }

  while (resampled.length < n) {
    const last = pts[pts.length - 1];
    resampled.push({ x: last.x, y: last.y });
  }
  return resampled.slice(0, n);
}

function normalizeUnitSquare(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = Math.max(maxX - minX, 1e-4);
  const h = Math.max(maxY - minY, 1e-4);
  return pts.map((p) => ({ x: (p.x - minX) / w, y: (p.y - minY) / h }));
}

function countSharpCorners(pts: Array<{ x: number; y: number }>, closed = false): number {
  const n = pts.length;
  if (n < 7) return 0;
  let corners = 0;
  let lastCornerIdx = -4;
  const start = closed ? 0 : 3;
  const end = closed ? n - 1 : n - 3;

  for (let i = start; i < end; i++) {
    const prev = pts[(i - 3 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 3) % n];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const mag1 = Math.hypot(v1x, v1y);
    const mag2 = Math.hypot(v2x, v2y);
    if (mag1 < 1e-4 || mag2 < 1e-4) continue;
    const cosAngle = (v1x * v2x + v1y * v2y) / (mag1 * mag2);
    if (cosAngle < 0.45 && i - lastCornerIdx >= 4) {
      corners++;
      lastCornerIdx = i;
    }
  }
  return corners;
}

// Normalized polyline templates for handwritten digits 0-9 (0..1 space)
const DIGIT_TEMPLATES: Record<string, Array<{ x: number; y: number }>> = {
  '0': [
    { x: 0.5, y: 0 }, { x: 0.1, y: 0.25 }, { x: 0.1, y: 0.75 }, { x: 0.5, y: 1 },
    { x: 0.9, y: 0.75 }, { x: 0.9, y: 0.25 }, { x: 0.5, y: 0 },
  ],
  '1': [{ x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 1 }],
  '2': [
    { x: 0.1, y: 0.2 }, { x: 0.5, y: 0 }, { x: 0.9, y: 0.25 }, { x: 0.5, y: 0.6 },
    { x: 0.1, y: 1 }, { x: 0.9, y: 1 },
  ],
  '3': [
    { x: 0.15, y: 0.1 }, { x: 0.85, y: 0.1 }, { x: 0.85, y: 0.45 }, { x: 0.3, y: 0.5 },
    { x: 0.85, y: 0.6 }, { x: 0.85, y: 0.95 }, { x: 0.15, y: 0.95 },
  ],
  '4': [
    { x: 0.2, y: 0 }, { x: 0.1, y: 0.55 }, { x: 0.9, y: 0.55 }, { x: 0.7, y: 0 },
    { x: 0.7, y: 1 },
  ],
  '5': [
    { x: 0.9, y: 0 }, { x: 0.15, y: 0 }, { x: 0.15, y: 0.45 }, { x: 0.85, y: 0.5 },
    { x: 0.9, y: 0.85 }, { x: 0.5, y: 1 }, { x: 0.1, y: 0.9 },
  ],
  '6': [
    { x: 0.8, y: 0.05 }, { x: 0.2, y: 0.35 }, { x: 0.15, y: 0.85 }, { x: 0.5, y: 1 },
    { x: 0.85, y: 0.8 }, { x: 0.8, y: 0.55 }, { x: 0.2, y: 0.55 },
  ],
  '7': [{ x: 0.1, y: 0.05 }, { x: 0.9, y: 0.05 }, { x: 0.55, y: 0.55 }, { x: 0.3, y: 1 }],
  '8': [
    { x: 0.5, y: 0.5 }, { x: 0.15, y: 0.2 }, { x: 0.5, y: 0 }, { x: 0.85, y: 0.2 },
    { x: 0.5, y: 0.5 }, { x: 0.85, y: 0.8 }, { x: 0.5, y: 1 }, { x: 0.15, y: 0.8 }, { x: 0.5, y: 0.5 },
  ],
  '9': [
    { x: 0.85, y: 0.3 }, { x: 0.5, y: 0 }, { x: 0.15, y: 0.25 }, { x: 0.5, y: 0.5 },
    { x: 0.85, y: 0.35 }, { x: 0.8, y: 0.7 }, { x: 0.65, y: 1 },
  ],
};

const RESAMPLED_TEMPLATES: Record<string, Array<{ x: number; y: number }>> = Object.fromEntries(
  Object.entries(DIGIT_TEMPLATES).map(([digit, pts]) => [
    digit,
    normalizeUnitSquare(resamplePoints(pts.map((p, idx) => ({ ...p, t: idx })), 28)),
  ]),
);

function pathDistance(a: Array<{ x: number; y: number }>, b: Array<{ x: number; y: number }>): number {
  let d = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    d += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  }
  return d / Math.max(n, 1);
}

function classifyDigitCluster(strokes: AirStroke[]): { digit: string; score: number } {
  const combined = strokes.flatMap((s) => s.points);
  const resampled = normalizeUnitSquare(resamplePoints(combined, 28));
  const reversed = [...resampled].reverse();

  let bestDigit = '0';
  let bestDist = Infinity;

  for (const [digit, tpl] of Object.entries(RESAMPLED_TEMPLATES)) {
    const d1 = pathDistance(resampled, tpl);
    const d2 = pathDistance(reversed, tpl);
    const d = Math.min(d1, d2);
    if (d < bestDist) {
      bestDist = d;
      bestDigit = digit;
    }
  }

  const score = Math.max(0, Math.min(1, 1 - bestDist / 0.65));
  return { digit: bestDigit, score };
}

function getBounds(points: AirPoint[]) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Recognizes either a geometric shape (circle -> sphere, square -> cube, triangle -> prism)
 * or handwritten numbers (single or multi-digit, e.g. "45").
 */
export function recognizeAirDrawing(strokes: AirStroke[]): RecognizedDrawing | null {
  const validStrokes = strokes.filter((s) => s.points.length >= 4);
  if (validStrokes.length === 0) return null;

  const allPoints = validStrokes.flatMap((s) => s.points);
  const bounds = getBounds(allPoints);
  const width = Math.max(bounds.maxX - bounds.minX, 1e-4);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-4);
  const diag = Math.hypot(width, height);

  // Single closed stroke -> check geometric primitives first
  if (validStrokes.length === 1) {
    const pts = validStrokes[0].points;
    const start = pts[0];
    const end = pts[pts.length - 1];
    const closureRatio = Math.hypot(end.x - start.x, end.y - start.y) / diag;

    if (closureRatio < 0.28) {
      const resampled = resamplePoints(pts, 40);
      const cx = resampled.reduce((s, p) => s + p.x, 0) / resampled.length;
      const cy = resampled.reduce((s, p) => s + p.y, 0) / resampled.length;
      const radii = resampled.map((p) => Math.hypot(p.x - cx, p.y - cy));
      const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
      const variance = radii.reduce((s, r) => s + (r - meanR) ** 2, 0) / radii.length;
      const cv = Math.sqrt(variance) / (meanR || 1e-4);

      const corners = countSharpCorners(resampled, true);

      if (cv < 0.16 && corners <= 2) {
        return {
          kind: 'shape',
          label: 'Circle',
          suggestedPrimitive: 'sphere',
          confidence: Math.min(0.96, 1 - cv * 2),
          bounds,
        };
      }

      if (corners === 3 || corners === 2) {
        return {
          kind: 'shape',
          label: 'Triangle',
          suggestedPrimitive: 'prism',
          confidence: 0.86,
          bounds,
        };
      }

      if (corners >= 4 && corners <= 6) {
        return {
          kind: 'shape',
          label: 'Square',
          suggestedPrimitive: 'cube',
          confidence: 0.89,
          bounds,
        };
      }
    }
  }

  // Otherwise, cluster strokes horizontally into handwritten digits (e.g., "45")
  const strokeMeta = validStrokes
    .map((stroke) => {
      const b = getBounds(stroke.points);
      return { stroke, bounds: b, centerX: (b.minX + b.maxX) * 0.5 };
    })
    .sort((a, b) => a.bounds.minX - b.bounds.minX);

  const clusters: Array<typeof strokeMeta> = [];
  for (const item of strokeMeta) {
    const prevCluster = clusters[clusters.length - 1];
    if (!prevCluster) {
      clusters.push([item]);
      continue;
    }
    const prevMaxX = Math.max(...prevCluster.map((c) => c.bounds.maxX));
    const prevWidth = Math.max(
      prevMaxX - Math.min(...prevCluster.map((c) => c.bounds.minX)),
      0.04,
    );
    // Group overlapping or tightly adjacent strokes into one digit (e.g., the two strokes of "4" or "5")
    if (item.bounds.minX <= prevMaxX + prevWidth * 0.22) {
      prevCluster.push(item);
    } else {
      clusters.push([item]);
    }
  }

  const recognizedDigits = clusters.map((cluster) =>
    classifyDigitCluster(cluster.map((c) => c.stroke)),
  );
  const label = recognizedDigits.map((d) => d.digit).join('');
  const avgScore =
    recognizedDigits.reduce((s, d) => s + d.score, 0) / Math.max(recognizedDigits.length, 1);

  const suggestedPrimitive: PrimitiveType =
    label.length > 0 ? 'cube' : 'sphere';

  return {
    kind: 'number',
    label,
    suggestedPrimitive,
    confidence: Number(avgScore.toFixed(2)),
    bounds,
  };
}
