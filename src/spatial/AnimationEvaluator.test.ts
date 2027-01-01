import { describe, expect, it } from 'vitest';
import { evaluateObjectAnimation } from './AnimationEvaluator';
import type { SceneObject } from '../shared/types';

const BASE_OBJ: SceneObject = {
  id: 'rocket-1',
  name: 'Rocket',
  type: 'custom',
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  color: '#ffffff',
  metalness: 0.5,
  roughness: 0.3,
  parentId: null,
  graspable: true,
  visible: true,
  createdAt: 0,
};

describe('SpatialOS AnimationEvaluator', () => {
  it('flies upward and lands cleanly back at ground on fly_and_land', () => {
    const anim = {
      preset: 'fly_and_land' as const,
      startedAt: 1000,
      durationSec: 5.0,
      height: 4.5,
      loop: false,
    };

    const start = evaluateObjectAnimation(BASE_OBJ, anim, 1000);
    expect(start.position.y).toBeCloseTo(0, 2);
    expect(start.finished).toBe(false);

    const mid = evaluateObjectAnimation(BASE_OBJ, anim, 3500); // 2.5s = midpoint
    expect(mid.position.y).toBeGreaterThan(4.0);
    expect(mid.finished).toBe(false);

    const end = evaluateObjectAnimation(BASE_OBJ, anim, 6000); // 5.0s = touchdown
    expect(end.position.y).toBeCloseTo(0, 2);
    expect(end.finished).toBe(true);
  });

  it('interpolates custom Agentic Blender keyframes smoothly', () => {
    const anim = {
      preset: 'keyframes' as const,
      startedAt: 0,
      durationSec: 2.0,
      loop: false,
      keyframes: [
        { t: 0, position: { x: 0, y: 0, z: 0 } },
        { t: 2, position: { x: 4, y: 2, z: 0 } },
      ],
    };

    const half = evaluateObjectAnimation(BASE_OBJ, anim, 1000);
    expect(half.position.x).toBeCloseTo(2, 1);
    expect(half.position.y).toBeCloseTo(1, 1);
    expect(half.finished).toBe(false);
  });
});

