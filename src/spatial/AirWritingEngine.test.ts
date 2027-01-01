import { describe, expect, it } from 'vitest';
import { recognizeAirDrawing } from './AirWritingEngine';
import type { AirStroke } from '../shared/types';

describe('SpatialOS Air Writing Recognizer', () => {
  it('recognizes a drawn circle and maps it to a 3D sphere', () => {
    const points = Array.from({ length: 40 }, (_, i) => {
      const a = (i / 39) * Math.PI * 2;
      return { x: 0.5 + Math.cos(a) * 0.15, y: 0.5 + Math.sin(a) * 0.15, t: i * 16 };
    });
    const stroke: AirStroke = { id: 'circle', points, color: '#22d3ee' };
    const result = recognizeAirDrawing([stroke]);
    expect(result?.kind).toBe('shape');
    expect(result?.label).toBe('Circle');
    expect(result?.suggestedPrimitive).toBe('sphere');
  });

  it('recognizes a drawn square and maps it to a 3D cube', () => {
    const pts: Array<{ x: number; y: number; t: number }> = [];
    const corners = [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.3 },
      { x: 0.7, y: 0.7 },
      { x: 0.3, y: 0.7 },
      { x: 0.3, y: 0.3 },
    ];
    for (let s = 0; s < 4; s++) {
      for (let k = 0; k < 10; k++) {
        const t = k / 10;
        pts.push({
          x: corners[s].x + (corners[s + 1].x - corners[s].x) * t,
          y: corners[s].y + (corners[s + 1].y - corners[s].y) * t,
          t: pts.length * 16,
        });
      }
    }
    const result = recognizeAirDrawing([{ id: 'sq', points: pts, color: '#22d3ee' }]);
    expect(result?.kind).toBe('shape');
    expect(result?.label).toBe('Square');
    expect(result?.suggestedPrimitive).toBe('cube');
  });

  it('recognizes multi-digit handwritten numbers like 45', () => {
    const stroke4: AirStroke = {
      id: 's4',
      color: '#22d3ee',
      points: [
        { x: 0.22, y: 0.2, t: 0 },
        { x: 0.2, y: 0.5, t: 10 },
        { x: 0.38, y: 0.5, t: 20 },
        { x: 0.34, y: 0.2, t: 30 },
        { x: 0.34, y: 0.75, t: 40 },
      ],
    };
    const stroke5: AirStroke = {
      id: 's5',
      color: '#22d3ee',
      points: [
        { x: 0.72, y: 0.2, t: 50 },
        { x: 0.56, y: 0.2, t: 60 },
        { x: 0.56, y: 0.45, t: 70 },
        { x: 0.72, y: 0.48, t: 80 },
        { x: 0.73, y: 0.68, t: 90 },
        { x: 0.64, y: 0.75, t: 100 },
        { x: 0.55, y: 0.7, t: 110 },
      ],
    };

    const result = recognizeAirDrawing([stroke4, stroke5]);
    expect(result?.kind).toBe('number');
    expect(result?.label).toBe('45');
  });
});

