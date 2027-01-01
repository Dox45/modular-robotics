import { clamp } from '../shared/math';
import type { RobotJointAngles, RobotWorkspaceBounds, Vec3 } from '../shared/types';

export const ROBOT_DIMENSIONS = {
  baseHeight: 0.48,
  upperArm: 1.15,
  forearm: 1.05,
  wristLength: 0.32,
  tableTopY: 0.0,
};

export const ROBOT_WORKSPACE_BOUNDS: RobotWorkspaceBounds = {
  minX: -1.8,
  maxX: 1.8,
  minY: 0.18,
  maxY: 2.1,
  minZ: -1.6,
  maxZ: 1.8,
};

export const JOINT_LIMITS = {
  baseYaw: [-Math.PI, Math.PI] as const,
  shoulderPitch: [-0.8, 2.35] as const,
  elbowPitch: [-2.6, 2.6] as const,
  wristPitch: [-Math.PI, Math.PI] as const,
  wristRoll: [-Math.PI, Math.PI] as const,
};

export function clampToRobotWorkspace(pos: Vec3): Vec3 {
  return {
    x: clamp(pos.x, ROBOT_WORKSPACE_BOUNDS.minX, ROBOT_WORKSPACE_BOUNDS.maxX),
    y: clamp(pos.y, ROBOT_WORKSPACE_BOUNDS.minY, ROBOT_WORKSPACE_BOUNDS.maxY),
    z: clamp(pos.z, ROBOT_WORKSPACE_BOUNDS.minZ, ROBOT_WORKSPACE_BOUNDS.maxZ),
  };
}

/**
 * Analytical 5-DOF articulated manipulator inverse kinematics.
 * Keeps the wrist pointing downward for reliable tabletop grasping.
 */
export function solveArmIK(
  target: Vec3,
  wristRoll = 0,
  gripperOpen = 1,
): { joints: RobotJointAngles; reachable: boolean; clampedTarget: Vec3 } {
  const clampedTarget = clampToRobotWorkspace(target);
  const { baseHeight, upperArm, forearm, wristLength } = ROBOT_DIMENSIONS;

  // J1: Base yaw rotates arm plane toward (x, z)
  const baseYaw = clamp(
    Math.atan2(clampedTarget.x, clampedTarget.z),
    JOINT_LIMITS.baseYaw[0],
    JOINT_LIMITS.baseYaw[1],
  );

  // Wrist center sits directly above the end-effector tip by wristLength
  const planarR = Math.hypot(clampedTarget.x, clampedTarget.z);
  const wristY = clampedTarget.y + wristLength - baseHeight;

  const maxReach = (upperArm + forearm) * 0.97;
  const minReach = Math.abs(upperArm - forearm) + 0.08;
  let dist = Math.hypot(planarR, wristY);
  let reachable = true;

  let r = planarR;
  let y = wristY;
  if (dist > maxReach) {
    const scale = maxReach / dist;
    r *= scale;
    y *= scale;
    dist = maxReach;
    reachable = false;
  } else if (dist < minReach) {
    const scale = minReach / Math.max(dist, 1e-4);
    r *= scale;
    y *= scale;
    dist = minReach;
    reachable = false;
  }

  // Law of cosines for shoulder & elbow angles (elbow-up configuration)
  const cosElbow = clamp(
    (upperArm * upperArm + forearm * forearm - dist * dist) / (2 * upperArm * forearm),
    -1,
    1,
  );
  const interiorElbow = Math.acos(cosElbow);
  const elbowPitch = clamp(interiorElbow - Math.PI, JOINT_LIMITS.elbowPitch[0], JOINT_LIMITS.elbowPitch[1]);

  const alpha = Math.atan2(y, r);
  const cosBeta = clamp(
    (upperArm * upperArm + dist * dist - forearm * forearm) / (2 * upperArm * dist),
    -1,
    1,
  );
  const beta = Math.acos(cosBeta);
  const shoulderPitch = clamp(alpha + beta, JOINT_LIMITS.shoulderPitch[0], JOINT_LIMITS.shoulderPitch[1]);

  // Keep end effector vertical (pointing down)
  const wristPitch = clamp(
    -(shoulderPitch + elbowPitch) - Math.PI / 2,
    JOINT_LIMITS.wristPitch[0],
    JOINT_LIMITS.wristPitch[1],
  );

  return {
    joints: {
      baseYaw,
      shoulderPitch,
      elbowPitch,
      wristPitch,
      wristRoll: clamp(wristRoll, JOINT_LIMITS.wristRoll[0], JOINT_LIMITS.wristRoll[1]),
      gripperOpen: clamp(gripperOpen, 0, 1),
    },
    reachable,
    clampedTarget,
  };
}

export interface ArmJointPositions {
  base: Vec3;
  shoulder: Vec3;
  elbow: Vec3;
  wrist: Vec3;
  endEffector: Vec3;
}

export function computeForwardKinematics(joints: RobotJointAngles): ArmJointPositions {
  const { baseHeight, upperArm, forearm, wristLength } = ROBOT_DIMENSIONS;
  const sinYaw = Math.sin(joints.baseYaw);
  const cosYaw = Math.cos(joints.baseYaw);

  const base: Vec3 = { x: 0, y: 0, z: 0 };
  const shoulder: Vec3 = { x: 0, y: baseHeight, z: 0 };

  const elbowR = Math.cos(joints.shoulderPitch) * upperArm;
  const elbowY = baseHeight + Math.sin(joints.shoulderPitch) * upperArm;
  const elbow: Vec3 = { x: elbowR * sinYaw, y: elbowY, z: elbowR * cosYaw };

  const forearmAngle = joints.shoulderPitch + joints.elbowPitch;
  const wristR = elbowR + Math.cos(forearmAngle) * forearm;
  const wristY = elbowY + Math.sin(forearmAngle) * forearm;
  const wrist: Vec3 = { x: wristR * sinYaw, y: wristY, z: wristR * cosYaw };

  const eeAngle = forearmAngle + joints.wristPitch;
  const eeR = wristR + Math.cos(eeAngle) * wristLength;
  const eeY = wristY + Math.sin(eeAngle) * wristLength;
  const endEffector: Vec3 = { x: eeR * sinYaw, y: eeY, z: eeR * cosYaw };

  return { base, shoulder, elbow, wrist, endEffector };
}

export interface PickPlaceStep {
  position: Vec3;
  gripperOpen: number;
  action?: 'grasp' | 'release';
  label: string;
}

export function generatePickAndPlacePlan(
  objectPos: Vec3,
  destination: Vec3,
  objectId: string,
): { steps: PickPlaceStep[]; objectId: string; previewPoints: Vec3[] } {
  const safePick = clampToRobotWorkspace({ x: objectPos.x, y: Math.max(0.28, objectPos.y + 0.12), z: objectPos.z });
  const hoverPick = clampToRobotWorkspace({ x: safePick.x, y: safePick.y + 0.65, z: safePick.z });
  const safePlace = clampToRobotWorkspace({ x: destination.x, y: Math.max(0.32, destination.y + 0.12), z: destination.z });
  const hoverPlace = clampToRobotWorkspace({ x: safePlace.x, y: safePlace.y + 0.65, z: safePlace.z });

  const steps: PickPlaceStep[] = [
    { position: hoverPick, gripperOpen: 1, label: 'Approaching object' },
    { position: safePick, gripperOpen: 1, label: 'Descending to grasp' },
    { position: safePick, gripperOpen: 0, action: 'grasp', label: 'Grasping object' },
    { position: hoverPick, gripperOpen: 0, label: 'Lifting object' },
    { position: hoverPlace, gripperOpen: 0, label: 'Moving to target zone' },
    { position: safePlace, gripperOpen: 0, label: 'Lowering object' },
    { position: safePlace, gripperOpen: 1, action: 'release', label: 'Releasing object' },
    { position: hoverPlace, gripperOpen: 1, label: 'Retracting arm' },
  ];

  return {
    objectId,
    steps,
    previewPoints: steps.map((s) => s.position),
  };
}
