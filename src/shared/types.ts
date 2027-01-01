export type AppSection = 'ghost' | 'paper' | 'spatial' | 'gaze' | 'settings';

export type TransformGizmoMode = 'translate' | 'rotate' | 'scale';

export type InteractionMode = 'gaze' | 'gesture' | 'fusion';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

// --- GazeOS Types ---
export interface EyeFeatures {
  leftIrisRatioX: number;
  leftIrisRatioY: number;
  rightIrisRatioX: number;
  rightIrisRatioY: number;
  avgIrisX: number;
  avgIrisY: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  leftEAR: number;
  rightEAR: number;
  avgEAR: number;
  faceConfidence: number;
}

export interface GazeCalibrationPoint {
  id: number;
  targetX: number; // normalized 0..1 screen coords
  targetY: number;
  samples: EyeFeatures[];
}

export interface GazeCalibrationModel {
  weightsX: number[];
  weightsY: number[];
  calibratedAt: number;
  errorPx: number;
  pointCount: number;
}

export interface GazeEvent {
  targetPosition: Vec2; // screen pixels
  normalizedPosition: Vec2; // 0..1
  focusedElement: string | null; // DOM data-gaze-id or 3D object id
  focusedObjectId: string | null;
  confidence: number;
  timestamp: number;
  isBlinking: boolean;
  blinkConfirmed: boolean;
  dwellProgress: number; // 0..1
  dwellTriggered: boolean;
}

// --- GestureOS Types ---
export type GestureType =
  | 'none'
  | 'open_palm'
  | 'pinch'
  | 'point'
  | 'fist'
  | 'two_hand_scale';

export interface HandOrientation {
  roll: number; // radians, wrist rotation
  pitch: number;
  yaw: number;
}

export interface TrackedHand {
  handedness: 'Left' | 'Right';
  landmarks: NormalizedLandmark[];
  worldLandmarks: NormalizedLandmark[];
  palmCenter: Vec3;
  indexTip: Vec3;
  thumbTip: Vec3;
  pinchDistance: number;
  orientation: HandOrientation;
  confidence: number;
}

export interface GestureEvent {
  gestureType: GestureType;
  previousGesture: GestureType;
  handPosition: Vec3; // normalized 0..1 camera space (x mirrored for natural control)
  indexTipPosition: Vec3;
  handOrientation: HandOrientation;
  pinchDistance: number;
  twoHandSpan: number | null;
  twoHandSpanX: number | null;
  twoHandSpanY: number | null;
  twoHandDelta: number;
  twoHandDeltaX: number;
  twoHandDeltaY: number;
  twoHandMidpoint: Vec3 | null;
  handCount: number;
  confidence: number;
  timestamp: number;
}

// --- IntentOS / Voice Types ---
export type ActionName =
  | 'create_object'
  | 'modify_object'
  | 'animate_object'
  | 'create_world'
  | 'modify_world'
  | 'delete_object'
  | 'select_object'
  | 'move_object'
  | 'rotate_object'
  | 'scale_object'
  | 'duplicate_object'
  | 'draw_shape'
  | 'create_robot'
  | 'move_robot'
  | 'grasp_object'
  | 'release_object'
  | 'switch_environment'
  | 'change_workspace';

export interface VoiceCommand {
  intent: ActionName;
  arguments: Record<string, unknown>;
  targetReference?: string | null;
  confidence: number;
  transcript: string;
  explanation?: string;
  source: 'gemini-live' | 'gemini-api' | 'local-fallback';
  timestamp: number;
}

// --- SpatialOS Types ---
export type PartShape =
  | 'cube'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'plane'
  | 'prism'
  | 'pyramid'
  | 'torus'
  | 'octahedron'
  | 'dodecahedron'
  | 'capsule'
  | 'arch';

export type PrimitiveType = PartShape | 'custom';

export interface BlueprintPart {
  name?: string;
  shape: PartShape;
  position: Vec3;
  rotation?: Vec3;
  scale: Vec3;
  color: string;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
}

export type AnimationPreset =
  | 'fly_and_land'
  | 'hover'
  | 'spin'
  | 'orbit'
  | 'bounce'
  | 'pulse'
  | 'keyframes'
  | 'none';

export interface AnimationKeyframe {
  t: number; // seconds from start
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
}

export interface ObjectAnimation {
  preset: AnimationPreset;
  startedAt: number; // performance.now() or Date.now()
  durationSec: number;
  height?: number;
  radius?: number;
  speed?: number;
  axis?: 'x' | 'y' | 'z';
  loop: boolean;
  keyframes?: AnimationKeyframe[];
}

export interface WorldEnvironment {
  name: string;
  backgroundColor: string;
  fogColor: string;
  fogDensity: number;
  groundColor: string;
  gridColor: string;
  ambientIntensity: number;
  sunColor: string;
  sunIntensity: number;
  stars: boolean;
  skyEnabled: boolean;
  skyTopColor: string;
  skyBottomColor: string;
  cloudsEnabled: boolean;
  timeOfDay?: 'void' | 'day' | 'sunset' | 'night' | 'cyberpunk';
}

export interface SceneObject {
  id: string;
  name: string;
  type: PrimitiveType;
  position: Vec3;
  rotation: Vec3; // radians
  scale: Vec3;
  color: string;
  metalness: number;
  roughness: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  parts?: BlueprintPart[];
  animation?: ObjectAnimation | null;
  parentId: string | null;
  graspable: boolean;
  visible: boolean;
  isHeldByRobot?: boolean;
  createdAt: number;
}

export interface AirPoint {
  x: number; // normalized 0..1
  y: number;
  t: number;
}

export interface AirStroke {
  id: string;
  points: AirPoint[];
  color: string;
}

export interface RecognizedDrawing {
  kind: 'shape' | 'number' | 'unknown';
  label: string;
  suggestedPrimitive: PrimitiveType | null;
  confidence: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

// --- RoboOS & Simulation Types ---
export interface RobotJointAngles {
  baseYaw: number; // J1: -PI..PI
  shoulderPitch: number; // J2: -1.2..1.4
  elbowPitch: number; // J3: -2.2..2.2
  wristPitch: number; // J4: -1.8..1.8
  wristRoll: number; // J5: -PI..PI
  gripperOpen: number; // 0 (closed) .. 1 (open)
}

export interface RobotWorkspaceBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface RobotState {
  joints: RobotJointAngles;
  endEffectorPosition: Vec3;
  targetPosition: Vec3;
  targetWristRoll: number;
  isGrasping: boolean;
  heldObjectId: string | null;
  emergencyStopped: boolean;
  handControlEnabled: boolean;
  activePlanDescription: string | null;
  trajectoryPreview: Vec3[];
}

export interface TrajectoryFrame {
  timestamp: number; // relative ms
  handPosition: Vec3;
  handOrientation: HandOrientation;
  gestureState: GestureType;
  robotTarget: Vec3;
  gripperOpen: number;
  selectedObjectId: string | null;
  heldObjectId: string | null;
  sceneSnapshot: Array<{ id: string; position: Vec3; rotation: Vec3 }>;
}

export interface RecordedTrajectory {
  id: string;
  name: string;
  createdAt: number;
  durationMs: number;
  frameCount: number;
  frames: TrajectoryFrame[];
}

// --- UI / Safety / Settings Types ---
export interface ActionFeedback {
  id: string;
  message: string;
  source: 'gaze' | 'gesture' | 'voice' | 'robotics' | 'system';
  severity: 'info' | 'success' | 'warning' | 'error';
  timestamp: number;
}

export interface PendingConfirmation {
  id: string;
  title: string;
  description: string;
  command: VoiceCommand;
  createdAt: number;
}

export interface AppSettings {
  gazeEnabled: boolean;
  gestureEnabled: boolean;
  voiceEnabled: boolean;
  airWritingEnabled: boolean;
  showCameraPreview: boolean;
  cameraPreviewMinimized: boolean;
  showLandmarks: boolean;
  gazeSensitivity: number; // 0.5..2.0
  gazeSmoothing: number; // 0.05..0.5
  dwellDurationMs: number; // 400..2000
  blinkClickEnabled: boolean;
  blinkThresholdEAR: number; // 0.14..0.24
  gestureConfidenceThreshold: number; // 0.5..0.95
  gestureDebounceMs: number; // 40..300
  pinchThreshold: number; // 0.03..0.09
  confirmDestructiveActions: boolean;
  robotMaxSpeed: number; // 0.2..2.0
  selectedCameraId: string;
  selectedMicId: string;
}

