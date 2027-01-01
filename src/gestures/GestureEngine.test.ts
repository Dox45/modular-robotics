import { describe, expect, it } from 'vitest';
import { GestureEngine } from './GestureEngine';
import { DEFAULT_SETTINGS } from '../shared/store';
import type { NormalizedLandmark } from '../shared/types';

function createHandLandmarks(pose: 'pinch' | 'open_palm' | 'point'): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.6, z: 0 }));
  lm[0] = { x: 0.5, y: 0.8, z: 0 }; // wrist
  lm[5] = { x: 0.44, y: 0.62, z: 0 }; // index mcp
  lm[9] = { x: 0.5, y: 0.6, z: 0 }; // middle mcp
  lm[13] = { x: 0.55, y: 0.62, z: 0 }; // ring mcp
  lm[17] = { x: 0.6, y: 0.65, z: 0 }; // pinky mcp

  if (pose === 'pinch') {
    lm[4] = { x: 0.45, y: 0.5, z: 0 }; // thumb tip
    lm[8] = { x: 0.455, y: 0.505, z: 0 }; // index tip close to thumb
  } else if (pose === 'open_palm') {
    lm[2] = { x: 0.38, y: 0.68, z: 0 };
    lm[4] = { x: 0.28, y: 0.58, z: 0 };
    lm[6] = { x: 0.44, y: 0.52, z: 0 };
    lm[8] = { x: 0.44, y: 0.35, z: 0 };
    lm[10] = { x: 0.5, y: 0.5, z: 0 };
    lm[12] = { x: 0.5, y: 0.32, z: 0 };
    lm[14] = { x: 0.55, y: 0.52, z: 0 };
    lm[16] = { x: 0.55, y: 0.35, z: 0 };
    lm[18] = { x: 0.6, y: 0.56, z: 0 };
    lm[20] = { x: 0.6, y: 0.42, z: 0 };
  } else if (pose === 'point') {
    lm[4] = { x: 0.48, y: 0.64, z: 0 };
    lm[6] = { x: 0.44, y: 0.52, z: 0 };
    lm[8] = { x: 0.44, y: 0.34, z: 0 }; // index extended
    // other fingers curled near palm
    lm[10] = { x: 0.5, y: 0.62, z: 0 };
    lm[12] = { x: 0.5, y: 0.68, z: 0 };
    lm[14] = { x: 0.55, y: 0.64, z: 0 };
    lm[16] = { x: 0.55, y: 0.7, z: 0 };
    lm[18] = { x: 0.6, y: 0.67, z: 0 };
    lm[20] = { x: 0.6, y: 0.72, z: 0 };
  }

  return lm;
}

describe('GestureOS Classifier & Debouncer', () => {
  it('detects pinch, open_palm, and point after debounce interval', () => {
    const engine = new GestureEngine();
    const settings = { ...DEFAULT_SETTINGS, gestureDebounceMs: 80 };

    const pinchLm = createHandLandmarks('pinch');
    engine.processHands([pinchLm], [pinchLm], ['Right'], settings, 100);
    const resPinch = engine.processHands([pinchLm], [pinchLm], ['Right'], settings, 200);
    expect(resPinch.event?.gestureType).toBe('pinch');

    const palmLm = createHandLandmarks('open_palm');
    engine.processHands([palmLm], [palmLm], ['Right'], settings, 300);
    const resPalm = engine.processHands([palmLm], [palmLm], ['Right'], settings, 420);
    expect(resPalm.event?.gestureType).toBe('open_palm');

    const pointLm = createHandLandmarks('point');
    engine.processHands([pointLm], [pointLm], ['Right'], settings, 500);
    const resPoint = engine.processHands([pointLm], [pointLm], ['Right'], settings, 620);
    expect(resPoint.event?.gestureType).toBe('point');
  });
});

