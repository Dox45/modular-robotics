import { clamp, lerp } from '../shared/math';
import { clampToRobotWorkspace, ROBOT_WORKSPACE_BOUNDS } from '../robotics/InverseKinematics';
import type {
  GestureEvent,
  RecordedTrajectory,
  SceneObject,
  TrajectoryFrame,
  Vec3,
} from '../shared/types';

/**
 * Coordinate transformation layer mapping normalized camera-space hand coordinates [0..1]
 * into calibrated robot workspace coordinates with smoothing and safety clamping.
 */
export class HumanToRobotMapper {
  private smoothedTarget: Vec3 = { x: 0, y: 1.15, z: 0.85 };
  private smoothedRoll = 0;
  private initialized = false;

  public reset(): void {
    this.initialized = false;
  }

  public mapHandToRobot(
    handPos: Vec3,
    wristRoll: number,
    smoothing = 0.2,
  ): { target: Vec3; wristRoll: number } {
    // Map normalized [0.15..0.85] camera range across calibrated robot workspace
    const nx = clamp((handPos.x - 0.15) / 0.7, 0, 1);
    const ny = clamp((handPos.y - 0.15) / 0.7, 0, 1);
    // MediaPipe z is negative closer to camera -> push forward maps to +Z
    const nz = clamp((-handPos.z + 0.08) / 0.24, 0, 1);

    const rawTarget = clampToRobotWorkspace({
      x: lerp(ROBOT_WORKSPACE_BOUNDS.minX * 0.8, ROBOT_WORKSPACE_BOUNDS.maxX * 0.8, nx),
      y: lerp(ROBOT_WORKSPACE_BOUNDS.maxY * 0.85, ROBOT_WORKSPACE_BOUNDS.minY + 0.12, ny),
      z: lerp(0.25, ROBOT_WORKSPACE_BOUNDS.maxZ * 0.88, nz),
    });

    if (!this.initialized) {
      this.smoothedTarget = rawTarget;
      this.smoothedRoll = wristRoll;
      this.initialized = true;
    } else {
      this.smoothedTarget = {
        x: lerp(this.smoothedTarget.x, rawTarget.x, smoothing),
        y: lerp(this.smoothedTarget.y, rawTarget.y, smoothing),
        z: lerp(this.smoothedTarget.z, rawTarget.z, smoothing),
      };
      this.smoothedRoll = lerp(this.smoothedRoll, wristRoll, smoothing);
    }

    return {
      target: { ...this.smoothedTarget },
      wristRoll: this.smoothedRoll,
    };
  }
}

/**
 * Records human hand demonstrations as structured trajectories suitable for replay
 * and future imitation learning / visuomotor policy training.
 */
export class TrajectoryRecorder {
  private frames: TrajectoryFrame[] = [];
  private startTime = 0;
  private recording = false;

  public start(): void {
    this.frames = [];
    this.startTime = performance.now();
    this.recording = true;
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public recordFrame(
    gesture: GestureEvent,
    robotTarget: Vec3,
    gripperOpen: number,
    selectedObjectId: string | null,
    heldObjectId: string | null,
    objects: SceneObject[],
  ): void {
    if (!this.recording) return;
    const timestamp = Math.round(performance.now() - this.startTime);
    // Cap recording sample rate to ~25Hz
    const prev = this.frames[this.frames.length - 1];
    if (prev && timestamp - prev.timestamp < 40) return;

    this.frames.push({
      timestamp,
      handPosition: { ...gesture.handPosition },
      handOrientation: { ...gesture.handOrientation },
      gestureState: gesture.gestureType,
      robotTarget: { ...robotTarget },
      gripperOpen,
      selectedObjectId,
      heldObjectId,
      sceneSnapshot: objects.map((o) => ({
        id: o.id,
        position: { ...o.position },
        rotation: { ...o.rotation },
      })),
    });
  }

  public stop(name?: string): RecordedTrajectory | null {
    this.recording = false;
    if (this.frames.length < 2) return null;
    const durationMs = this.frames[this.frames.length - 1].timestamp;
    const traj: RecordedTrajectory = {
      id: `traj-${Date.now().toString(36)}`,
      name: name ?? `Demo ${new Date().toLocaleTimeString()}`,
      createdAt: Date.now(),
      durationMs,
      frameCount: this.frames.length,
      frames: [...this.frames],
    };
    this.frames = [];
    return traj;
  }
}

export function exportTrajectoryToJsonl(traj: RecordedTrajectory): string {
  return traj.frames
    .map((frame, step) =>
      JSON.stringify({
        episode_id: traj.id,
        episode_name: traj.name,
        step,
        timestamp_ms: frame.timestamp,
        observation: {
          hand_position: frame.handPosition,
          hand_orientation: frame.handOrientation,
          gesture_state: frame.gestureState,
          selected_object_id: frame.selectedObjectId,
          scene_objects: frame.sceneSnapshot,
        },
        action: {
          end_effector_target: frame.robotTarget,
          gripper_open: frame.gripperOpen,
        },
      }),
    )
    .join('\n');
}

export const humanToRobotMapper = new HumanToRobotMapper();
export const trajectoryRecorder = new TrajectoryRecorder();

