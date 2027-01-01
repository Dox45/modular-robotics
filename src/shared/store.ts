import { create } from 'zustand';
import type {
  ActionFeedback,
  AirStroke,
  AppSection,
  AppSettings,
  GazeCalibrationModel,
  GazeEvent,
  GestureEvent,
  InteractionMode,
  PendingConfirmation,
  PrimitiveType,
  RecognizedDrawing,
  RecordedTrajectory,
  RobotState,
  SceneObject,
  TrackedHand,
  TransformGizmoMode,
  Vec3,
  VoiceCommand,
  WorldEnvironment,
} from './types';

const STORAGE_CALIBRATION_KEY = 'transform-anything:gaze-calibration:v1';
const STORAGE_SETTINGS_KEY = 'transform-anything:settings:v2';

export const DEFAULT_WORLD: WorldEnvironment = {
  name: 'Obsidian Void',
  backgroundColor: '#000000',
  fogColor: '#000000',
  fogDensity: 0.032,
  groundColor: '#050505',
  gridColor: '#262626',
  ambientIntensity: 0.85,
  sunColor: '#ffffff',
  sunIntensity: 1.9,
  stars: false,
  skyEnabled: false,
  skyTopColor: '#0b1d3a',
  skyBottomColor: '#7dd3fc',
  cloudsEnabled: false,
  timeOfDay: 'void',
};

export const DEFAULT_SETTINGS: AppSettings = {
  gazeEnabled: true,
  gestureEnabled: true,
  voiceEnabled: true,
  airWritingEnabled: false,
  showCameraPreview: true,
  cameraPreviewMinimized: false,
  showLandmarks: true,
  gazeSensitivity: 1.0,
  gazeSmoothing: 0.22,
  dwellDurationMs: 900,
  blinkClickEnabled: true,
  blinkThresholdEAR: 0.18,
  gestureConfidenceThreshold: 0.55,
  gestureDebounceMs: 40,
  pinchThreshold: 0.085,
  confirmDestructiveActions: true,
  robotMaxSpeed: 1.0,
  selectedCameraId: '',
  selectedMicId: '',
};

export function createInitialSceneObjects(): SceneObject[] {
  // Start with a clean, empty canvas — Gemini writes objects into existence on demand.
  return [];
}

export function createInitialRobotState(): RobotState {
  return {
    joints: {
      baseYaw: 0,
      shoulderPitch: 0.35,
      elbowPitch: -0.75,
      wristPitch: -0.4,
      wristRoll: 0,
      gripperOpen: 1,
    },
    endEffectorPosition: { x: 0, y: 1.25, z: 0.7 },
    targetPosition: { x: 0, y: 1.25, z: 0.7 },
    targetWristRoll: 0,
    isGrasping: false,
    heldObjectId: null,
    emergencyStopped: false,
    handControlEnabled: true,
    activePlanDescription: null,
    trajectoryPreview: [],
  };
}

function loadSavedCalibration(): GazeCalibrationModel | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_CALIBRATION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as GazeCalibrationModel;
  } catch {
    return null;
  }
}

function loadSavedSettings(): AppSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

interface AppStoreState {
  // Navigation & mode
  activeSection: AppSection;
  interactionMode: InteractionMode;

  // Perception & tracking
  cameraStatus: 'idle' | 'initializing' | 'active' | 'denied' | 'error';
  cameraError: string | null;
  modelsLoaded: boolean;
  faceDetected: boolean;
  faceLostSince: number | null;
  handsDetected: number;
  fps: number;

  // Live telemetry
  gazeEvent: GazeEvent | null;
  gazeCalibration: GazeCalibrationModel | null;
  isCalibratingGaze: boolean;
  gestureEvent: GestureEvent | null;
  trackedHands: TrackedHand[];

  // Voice & Gemini
  voiceStatus: 'idle' | 'listening' | 'processing' | 'live' | 'error';
  voiceError: string | null;
  geminiConfigured: boolean;
  geminiLiveConnected: boolean;
  lastTranscript: string;
  lastVoiceCommand: VoiceCommand | null;

  // SpatialOS
  world: WorldEnvironment;
  objects: SceneObject[];
  selectedObjectId: string | null;
  selectedPartIndex: number | null;
  transformMode: TransformGizmoMode;
  hoveredObjectId: string | null;
  activeManipulation: 'grab' | 'scale' | 'stretch_x' | 'stretch_y' | null;
  gazeTargetPosition3D: Vec3 | null;
  undoStack: SceneObject[][];
  redoStack: SceneObject[][];

  // Air Writing
  airStrokes: AirStroke[];
  recognizedDrawing: RecognizedDrawing | null;
  isAirDrawing: boolean;

  // RoboOS
  robot: RobotState;
  recordedTrajectories: RecordedTrajectory[];
  isRecordingTrajectory: boolean;
  isReplayingTrajectory: boolean;

  // Safety & feedback
  feedbackLog: ActionFeedback[];
  pendingConfirmation: PendingConfirmation | null;
  settings: AppSettings;

  // Actions
  setActiveSection: (section: AppSection) => void;
  setInteractionMode: (mode: InteractionMode) => void;
  setCameraStatus: (status: AppStoreState['cameraStatus'], error?: string | null) => void;
  setModelsLoaded: (loaded: boolean) => void;
  setTrackingTelemetry: (data: {
    faceDetected: boolean;
    handsDetected: number;
    fps: number;
    trackedHands?: TrackedHand[];
  }) => void;
  setGazeEvent: (event: GazeEvent | null) => void;
  setGazeCalibration: (model: GazeCalibrationModel | null) => void;
  setIsCalibratingGaze: (calibrating: boolean) => void;
  setGestureEvent: (event: GestureEvent | null) => void;
  setVoiceState: (partial: Partial<Pick<AppStoreState, 'voiceStatus' | 'voiceError' | 'geminiConfigured' | 'geminiLiveConnected' | 'lastTranscript' | 'lastVoiceCommand'>>) => void;

  // Scene mutations (with undo/redo support)
  pushUndoSnapshot: () => void;
  addObject: (obj: Omit<SceneObject, 'id' | 'createdAt'> & { id?: string }) => SceneObject;
  updateObject: (id: string, patch: Partial<SceneObject>, recordUndo?: boolean) => void;
  deleteObject: (id: string) => void;
  duplicateObject: (id: string, count?: number) => SceneObject[];
  selectObject: (id: string | null) => void;
  selectPart: (partIndex: number | null) => void;
  setTransformMode: (mode: TransformGizmoMode) => void;
  updatePart: (objectId: string, partIndex: number, patch: Partial<import('./types').BlueprintPart>) => void;
  deletePart: (objectId: string, partIndex: number) => void;
  setHoveredObject: (id: string | null) => void;
  setWorld: (world: Partial<WorldEnvironment>) => void;
  setActiveManipulation: (mode: 'grab' | 'scale' | 'stretch_x' | 'stretch_y' | null) => void;
  setGazeTargetPosition3D: (pos: Vec3 | null) => void;
  resetScene: () => void;
  undo: () => void;
  redo: () => void;

  // Air writing
  setAirStrokes: (strokes: AirStroke[]) => void;
  addAirStroke: (stroke: AirStroke) => void;
  undoAirStroke: () => void;
  clearAirStrokes: () => void;
  setRecognizedDrawing: (rec: RecognizedDrawing | null) => void;
  setIsAirDrawing: (drawing: boolean) => void;

  // Robotics
  updateRobot: (patch: Partial<RobotState>) => void;
  setRobotEmergencyStop: (stopped: boolean) => void;
  addRecordedTrajectory: (traj: RecordedTrajectory) => void;
  setIsRecordingTrajectory: (recording: boolean) => void;
  setIsReplayingTrajectory: (replaying: boolean) => void;

  // Feedback, confirmation, settings
  pushFeedback: (
    message: string,
    source: ActionFeedback['source'],
    severity?: ActionFeedback['severity'],
  ) => void;
  setPendingConfirmation: (conf: PendingConfirmation | null) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
}

const MAX_UNDO = 30;
const OBJECT_COLORS: Record<PrimitiveType, string> = {
  cube: '#f4f4f5',
  sphere: '#f4f4f5',
  cylinder: '#f4f4f5',
  cone: '#f4f4f5',
  plane: '#a1a1aa',
  prism: '#f4f4f5',
  pyramid: '#f4f4f5',
  torus: '#f4f4f5',
  octahedron: '#f4f4f5',
  dodecahedron: '#a1a1aa',
  capsule: '#f4f4f5',
  arch: '#f4f4f5',
  custom: '#f4f4f5',
};

let objectCounter = 1;

export const useAppStore = create<AppStoreState>((set, get) => ({
  activeSection: 'ghost',
  interactionMode: 'fusion',

  cameraStatus: 'idle',
  cameraError: null,
  modelsLoaded: false,
  faceDetected: false,
  faceLostSince: null,
  handsDetected: 0,
  fps: 0,

  gazeEvent: null,
  gazeCalibration: loadSavedCalibration(),
  isCalibratingGaze: false,
  gestureEvent: null,
  trackedHands: [],

  voiceStatus: 'idle',
  voiceError: null,
  geminiConfigured: false,
  geminiLiveConnected: false,
  lastTranscript: '',
  lastVoiceCommand: null,

  world: { ...DEFAULT_WORLD },
  objects: createInitialSceneObjects(),
  selectedObjectId: null,
  selectedPartIndex: null,
  transformMode: 'translate',
  hoveredObjectId: null,
  activeManipulation: null,
  gazeTargetPosition3D: null,
  undoStack: [],
  redoStack: [],

  airStrokes: [],
  recognizedDrawing: null,
  isAirDrawing: false,

  robot: createInitialRobotState(),
  recordedTrajectories: [],
  isRecordingTrajectory: false,
  isReplayingTrajectory: false,

  feedbackLog: [],
  pendingConfirmation: null,
  settings: loadSavedSettings(),

  setActiveSection: (activeSection) => set({ activeSection }),
  setInteractionMode: (interactionMode) => {
    set({ interactionMode });
    get().pushFeedback(`Switched to ${interactionMode.toUpperCase()} mode`, 'system', 'info');
  },

  setCameraStatus: (cameraStatus, error = null) => set({ cameraStatus, cameraError: error }),
  setModelsLoaded: (modelsLoaded) => set({ modelsLoaded }),
  setTrackingTelemetry: ({ faceDetected, handsDetected, fps, trackedHands }) =>
    set((state) => ({
      faceDetected,
      faceLostSince: faceDetected ? null : (state.faceLostSince ?? Date.now()),
      handsDetected,
      fps,
      trackedHands: trackedHands ?? state.trackedHands,
    })),

  setGazeEvent: (gazeEvent) => set({ gazeEvent }),
  setGazeCalibration: (gazeCalibration) => {
    if (typeof window !== 'undefined') {
      if (gazeCalibration) {
        window.localStorage.setItem(STORAGE_CALIBRATION_KEY, JSON.stringify(gazeCalibration));
      } else {
        window.localStorage.removeItem(STORAGE_CALIBRATION_KEY);
      }
    }
    set({ gazeCalibration });
  },
  setIsCalibratingGaze: (isCalibratingGaze) => set({ isCalibratingGaze }),
  setGestureEvent: (gestureEvent) => set({ gestureEvent }),
  setVoiceState: (partial) => set(partial),

  pushUndoSnapshot: () =>
    set((state) => ({
      undoStack: [...state.undoStack.slice(-(MAX_UNDO - 1)), state.objects.map((o) => ({ ...o, position: { ...o.position }, rotation: { ...o.rotation }, scale: { ...o.scale } }))],
      redoStack: [],
    })),

  addObject: (objInput) => {
    get().pushUndoSnapshot();
    const id = objInput.id ?? `${objInput.type}-${Date.now().toString(36)}-${objectCounter++}`;
    const newObj: SceneObject = {
      ...objInput,
      id,
      color: objInput.color || OBJECT_COLORS[objInput.type],
      createdAt: Date.now(),
    };
    set((state) => ({
      objects: [...state.objects, newObj],
      selectedObjectId: newObj.id,
    }));
    return newObj;
  },

  updateObject: (id, patch, recordUndo = false) => {
    if (recordUndo) {
      get().pushUndoSnapshot();
    }
    set((state) => ({
      objects: state.objects.map((obj) => (obj.id === id ? { ...obj, ...patch } : obj)),
    }));
  },

  deleteObject: (id) => {
    get().pushUndoSnapshot();
    set((state) => ({
      objects: state.objects.filter((o) => o.id !== id),
      selectedObjectId: state.selectedObjectId === id ? null : state.selectedObjectId,
    }));
  },

  duplicateObject: (id, count = 1) => {
    const source = get().objects.find((o) => o.id === id);
    if (!source) return [];
    get().pushUndoSnapshot();
    const copies: SceneObject[] = [];
    for (let i = 1; i <= count; i++) {
      copies.push({
        ...source,
        id: `${source.type}-${Date.now().toString(36)}-${objectCounter++}`,
        name: `${source.name} Copy ${i}`,
        position: {
          x: source.position.x + i * 1.15,
          y: source.position.y,
          z: source.position.z + (i % 2 === 0 ? 0.35 : -0.35),
        },
        rotation: { ...source.rotation },
        scale: { ...source.scale },
        isHeldByRobot: false,
        createdAt: Date.now() + i,
      });
    }
    set((state) => ({
      objects: [...state.objects, ...copies],
      selectedObjectId: copies[copies.length - 1]?.id ?? state.selectedObjectId,
    }));
    return copies;
  },

  selectObject: (selectedObjectId) => set({ selectedObjectId, selectedPartIndex: null }),
  selectPart: (selectedPartIndex) => set({ selectedPartIndex }),
  setTransformMode: (transformMode) => set({ transformMode }),
  updatePart: (objectId, partIndex, patch) =>
    set((state) => ({
      objects: state.objects.map((obj) => {
        if (obj.id !== objectId || !obj.parts || !obj.parts[partIndex]) return obj;
        const nextParts = obj.parts.map((p, idx) => (idx === partIndex ? { ...p, ...patch } : p));
        return { ...obj, parts: nextParts };
      }),
    })),
  deletePart: (objectId, partIndex) =>
    set((state) => ({
      selectedPartIndex: null,
      objects: state.objects.map((obj) => {
        if (obj.id !== objectId || !obj.parts) return obj;
        const nextParts = obj.parts.filter((_, idx) => idx !== partIndex);
        return { ...obj, parts: nextParts };
      }),
    })),
  setHoveredObject: (hoveredObjectId) => set({ hoveredObjectId }),
  setWorld: (patch) => set((state) => ({ world: { ...state.world, ...patch } })),
  setActiveManipulation: (activeManipulation) => set({ activeManipulation }),
  setGazeTargetPosition3D: (gazeTargetPosition3D) => set({ gazeTargetPosition3D }),

  resetScene: () => {
    get().pushUndoSnapshot();
    set({
      world: { ...DEFAULT_WORLD },
      objects: createInitialSceneObjects(),
      selectedObjectId: null,
      robot: createInitialRobotState(),
    });
  },

  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state;
      const previous = state.undoStack[state.undoStack.length - 1];
      return {
        objects: previous,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, state.objects],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      return {
        objects: next,
        redoStack: state.redoStack.slice(0, -1),
        undoStack: [...state.undoStack, state.objects],
      };
    }),

  setAirStrokes: (airStrokes) => set({ airStrokes }),
  addAirStroke: (stroke) => set((state) => ({ airStrokes: [...state.airStrokes, stroke] })),
  undoAirStroke: () =>
    set((state) => ({
      airStrokes: state.airStrokes.slice(0, -1),
      recognizedDrawing: state.airStrokes.length <= 1 ? null : state.recognizedDrawing,
    })),
  clearAirStrokes: () => set({ airStrokes: [], recognizedDrawing: null }),
  setRecognizedDrawing: (recognizedDrawing) => set({ recognizedDrawing }),
  setIsAirDrawing: (isAirDrawing) => set({ isAirDrawing }),

  updateRobot: (patch) =>
    set((state) => ({
      robot: { ...state.robot, ...patch },
    })),

  setRobotEmergencyStop: (stopped) => {
    set((state) => ({
      robot: {
        ...state.robot,
        emergencyStopped: stopped,
        activePlanDescription: stopped ? 'EMERGENCY STOP ACTIVE' : null,
      },
    }));
    get().pushFeedback(
      stopped ? 'Robot EMERGENCY STOP engaged' : 'Robot emergency stop cleared',
      'robotics',
      stopped ? 'error' : 'success',
    );
  },

  addRecordedTrajectory: (traj) =>
    set((state) => ({
      recordedTrajectories: [traj, ...state.recordedTrajectories],
    })),
  setIsRecordingTrajectory: (isRecordingTrajectory) => set({ isRecordingTrajectory }),
  setIsReplayingTrajectory: (isReplayingTrajectory) => set({ isReplayingTrajectory }),

  pushFeedback: (message, source, severity = 'info') =>
    set((state) => ({
      feedbackLog: [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          message,
          source,
          severity,
          timestamp: Date.now(),
        },
        ...state.feedbackLog,
      ].slice(0, 25),
    })),

  setPendingConfirmation: (pendingConfirmation) => set({ pendingConfirmation }),

  updateSettings: (patch) =>
    set((state) => {
      const next = { ...state.settings, ...patch };
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(next));
      }
      return { settings: next };
    }),
}));

