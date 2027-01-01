import { describe, expect, it } from 'vitest';
import {
  clampToRobotWorkspace,
  computeForwardKinematics,
  generatePickAndPlacePlan,
  ROBOT_WORKSPACE_BOUNDS,
  solveArmIK,
} from './InverseKinematics';

describe('RoboOS 5-DOF Inverse & Forward Kinematics', () => {
  it('reaches a valid tabletop target accurately via IK -> FK round trip', () => {
    const target = { x: 0.6, y: 0.85, z: 0.9 };
    const { joints, reachable } = solveArmIK(target, 0.2, 1);
    expect(reachable).toBe(true);

    const fk = computeForwardKinematics(joints);
    expect(fk.endEffector.x).toBeCloseTo(target.x, 1);
    expect(fk.endEffector.y).toBeCloseTo(target.y, 1);
    expect(fk.endEffector.z).toBeCloseTo(target.z, 1);
  });

  it('clamps out-of-bounds targets to safe workspace limits', () => {
    const clamped = clampToRobotWorkspace({ x: 99, y: -5, z: 50 });
    expect(clamped.x).toBe(ROBOT_WORKSPACE_BOUNDS.maxX);
    expect(clamped.y).toBe(ROBOT_WORKSPACE_BOUNDS.minY);
    expect(clamped.z).toBe(ROBOT_WORKSPACE_BOUNDS.maxZ);
  });

  it('generates an 8-stage pick-and-place trajectory with grasp & release steps', () => {
    const plan = generatePickAndPlacePlan(
      { x: 0.5, y: 0.25, z: 0.8 },
      { x: -0.6, y: 0.25, z: 0.8 },
      'cube-alpha',
    );
    expect(plan.steps.length).toBe(8);
    expect(plan.steps.some((s) => s.action === 'grasp')).toBe(true);
    expect(plan.steps.some((s) => s.action === 'release')).toBe(true);
  });
});

