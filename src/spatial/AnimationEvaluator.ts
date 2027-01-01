import { clamp, lerp } from '../shared/math';
import type { ObjectAnimation, SceneObject, Vec3 } from '../shared/types';

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

export interface EvaluatedTransform {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  finished: boolean;
}

export function evaluateObjectAnimation(
  obj: SceneObject,
  anim: ObjectAnimation,
  nowMs: number,
): EvaluatedTransform {
  const basePos = obj.position;
  const baseRot = obj.rotation;
  const baseScale = obj.scale;

  if (anim.preset === 'none') {
    return { position: { ...basePos }, rotation: { ...baseRot }, scale: { ...baseScale }, finished: true };
  }

  const duration = Math.max(anim.durationSec || 4.0, 0.25);
  const rawElapsed = Math.max(0, (nowMs - anim.startedAt) / 1000);
  const finished = !anim.loop && rawElapsed >= duration;
  const elapsed = anim.loop ? rawElapsed % duration : Math.min(rawElapsed, duration);
  const u = clamp(elapsed / duration, 0, 1);

  switch (anim.preset) {
    case 'fly_and_land': {
      const peakH = anim.height ?? 4.5;
      const arcR = anim.radius ?? 2.0;

      // Phase 1 (0..0.28): Smooth liftoff
      // Phase 2 (0.28..0.74): Aerial flight loop with banking
      // Phase 3 (0.74..1.0): Smooth descent & soft touchdown
      let yOffset = 0;
      let xOffset = 0;
      let zOffset = 0;
      let pitch = 0;
      let yaw = 0;
      let roll = 0;

      if (u < 0.28) {
        const p = smoothstep(u / 0.28);
        yOffset = peakH * p;
        pitch = -0.18 * Math.sin(p * Math.PI);
      } else if (u < 0.74) {
        const p = (u - 0.28) / 0.46;
        const angle = p * Math.PI * 2;
        const envelope = Math.sin(p * Math.PI);
        xOffset = Math.sin(angle) * arcR * envelope;
        zOffset = (1 - Math.cos(angle)) * (arcR * 0.65) * envelope;
        yOffset = peakH + Math.sin(p * Math.PI) * 0.65;
        yaw = angle;
        roll = -0.28 * envelope;
        pitch = 0.12 * envelope;
      } else {
        const p = smoothstep((u - 0.74) / 0.26);
        yOffset = peakH * (1 - p);
        pitch = 0.14 * Math.sin(p * Math.PI);
      }

      return {
        position: { x: basePos.x + xOffset, y: basePos.y + yOffset, z: basePos.z + zOffset },
        rotation: { x: baseRot.x + pitch, y: baseRot.y + yaw, z: baseRot.z + roll },
        scale: { ...baseScale },
        finished,
      };
    }

    case 'hover': {
      const h = anim.height ?? 1.0;
      const wave = Math.sin(u * Math.PI * 2);
      return {
        position: { x: basePos.x, y: basePos.y + h + wave * 0.28, z: basePos.z },
        rotation: { x: baseRot.x + wave * 0.06, y: baseRot.y + u * Math.PI * 0.5, z: baseRot.z + Math.cos(u * Math.PI * 2) * 0.06 },
        scale: { ...baseScale },
        finished,
      };
    }

    case 'spin': {
      const speed = anim.speed ?? 1.0;
      const angle = rawElapsed * Math.PI * 1.2 * speed;
      const axis = anim.axis ?? 'y';
      return {
        position: { ...basePos },
        rotation: {
          x: baseRot.x + (axis === 'x' ? angle : 0),
          y: baseRot.y + (axis === 'y' ? angle : 0),
          z: baseRot.z + (axis === 'z' ? angle : 0),
        },
        scale: { ...baseScale },
        finished,
      };
    }

    case 'orbit': {
      const radius = anim.radius ?? Math.max(Math.hypot(basePos.x, basePos.z), 2.5);
      const startAngle = Math.atan2(basePos.z, basePos.x);
      const angle = startAngle + u * Math.PI * 2;
      return {
        position: {
          x: Math.cos(angle) * radius,
          y: basePos.y + Math.sin(u * Math.PI * 4) * 0.15,
          z: Math.sin(angle) * radius,
        },
        rotation: { x: baseRot.x, y: -angle, z: baseRot.z },
        scale: { ...baseScale },
        finished,
      };
    }

    case 'bounce': {
      const peak = anim.height ?? 2.0;
      const s = Math.abs(Math.sin(u * Math.PI));
      const squash = s < 0.12 ? 1 - (0.12 - s) * 1.4 : 1;
      const stretch = s < 0.12 ? 1 + (0.12 - s) * 0.8 : 1;
      return {
        position: { x: basePos.x, y: basePos.y + s * peak, z: basePos.z },
        rotation: { ...baseRot },
        scale: { x: baseScale.x * stretch, y: baseScale.y * squash, z: baseScale.z * stretch },
        finished,
      };
    }

    case 'pulse': {
      const mult = 1 + Math.sin(u * Math.PI * 2) * 0.18;
      return {
        position: { ...basePos },
        rotation: { ...baseRot },
        scale: { x: baseScale.x * mult, y: baseScale.y * mult, z: baseScale.z * mult },
        finished,
      };
    }

    case 'keyframes': {
      const kfs = anim.keyframes;
      if (!kfs || kfs.length === 0) {
        return { position: { ...basePos }, rotation: { ...baseRot }, scale: { ...baseScale }, finished: true };
      }
      const sorted = [...kfs].sort((a, b) => a.t - b.t);
      const totalT = Math.max(sorted[sorted.length - 1].t, 0.1);
      const tCur = anim.loop ? rawElapsed % totalT : Math.min(rawElapsed, totalT);
      const kfFinished = !anim.loop && rawElapsed >= totalT;

      let prev = sorted[0];
      let next = sorted[sorted.length - 1];
      for (let i = 0; i < sorted.length - 1; i++) {
        if (tCur >= sorted[i].t && tCur <= sorted[i + 1].t) {
          prev = sorted[i];
          next = sorted[i + 1];
          break;
        }
      }

      const span = Math.max(next.t - prev.t, 1e-4);
      const alpha = smoothstep((tCur - prev.t) / span);

      const p0 = prev.position ?? basePos;
      const p1 = next.position ?? p0;
      const r0 = prev.rotation ?? baseRot;
      const r1 = next.rotation ?? r0;
      const s0 = prev.scale ?? baseScale;
      const s1 = next.scale ?? s0;

      return {
        position: { x: lerp(p0.x, p1.x, alpha), y: lerp(p0.y, p1.y, alpha), z: lerp(p0.z, p1.z, alpha) },
        rotation: { x: lerp(r0.x, r1.x, alpha), y: lerp(r0.y, r1.y, alpha), z: lerp(r0.z, r1.z, alpha) },
        scale: { x: lerp(s0.x, s1.x, alpha), y: lerp(s0.y, s1.y, alpha), z: lerp(s0.z, s1.z, alpha) },
        finished: kfFinished,
      };
    }
  }
}

