import { clamp, degToRad } from '../shared/math';
import { eventBus } from '../shared/eventBus';
import { useAppStore } from '../shared/store';
import type {
  AnimationKeyframe,
  AnimationPreset,
  BlueprintPart,
  GazeEvent,
  GestureEvent,
  PartShape,
  PrimitiveType,
  SceneObject,
  Vec3,
  VoiceCommand,
  WorldEnvironment,
} from '../shared/types';
import { DESTRUCTIVE_ACTIONS } from '../intelligence/actionSchemas';

const WORLD_TIME_PRESETS: Record<NonNullable<WorldEnvironment['timeOfDay']>, Partial<WorldEnvironment>> = {
  void: {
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
    cloudsEnabled: false,
    timeOfDay: 'void',
  },
  day: {
    backgroundColor: '#bae6fd',
    fogColor: '#bae6fd',
    fogDensity: 0.015,
    groundColor: '#27272a',
    gridColor: '#52525b',
    ambientIntensity: 1.15,
    sunColor: '#fffbeb',
    sunIntensity: 2.2,
    stars: false,
    skyEnabled: true,
    skyTopColor: '#1d4ed8',
    skyBottomColor: '#bae6fd',
    cloudsEnabled: true,
    timeOfDay: 'day',
  },
  sunset: {
    backgroundColor: '#1f1024',
    fogColor: '#4a1d32',
    fogDensity: 0.022,
    groundColor: '#140c14',
    gridColor: '#3f2035',
    ambientIntensity: 0.6,
    sunColor: '#fb923c',
    sunIntensity: 1.95,
    stars: true,
    skyEnabled: true,
    skyTopColor: '#1e1b4b',
    skyBottomColor: '#f97316',
    cloudsEnabled: true,
    timeOfDay: 'sunset',
  },
  night: {
    backgroundColor: '#02040a',
    fogColor: '#02040a',
    fogDensity: 0.026,
    groundColor: '#05070e',
    gridColor: '#1c2233',
    ambientIntensity: 0.25,
    sunColor: '#93c5fd',
    sunIntensity: 0.55,
    stars: true,
    skyEnabled: true,
    skyTopColor: '#020617',
    skyBottomColor: '#0f172a',
    cloudsEnabled: false,
    timeOfDay: 'night',
  },
  cyberpunk: {
    backgroundColor: '#05020d',
    fogColor: '#0d0420',
    fogDensity: 0.03,
    groundColor: '#07070c',
    gridColor: '#27272a',
    ambientIntensity: 0.4,
    sunColor: '#c084fc',
    sunIntensity: 1.2,
    stars: true,
    skyEnabled: true,
    skyTopColor: '#090218',
    skyBottomColor: '#3b0764',
    cloudsEnabled: false,
    timeOfDay: 'cyberpunk',
  },
};

export type RobotCommandHandler = {
  planPickAndPlace: (objectId: string, destination?: Vec3) => void;
  releaseGrasp: () => void;
  moveRobotDirection: (direction: string, position?: Vec3) => void;
};

export class MultimodalEngine {
  private unsubscribers: Array<() => void> = [];
  private isGrabbingObject = false;
  private grabStartHandPos: Vec3 | null = null;
  private grabStartObjectPos: Vec3 | null = null;
  private grabStartWristRoll = 0;
  private grabStartObjectRotY = 0;

  // Anchor state for smooth, drift-free two-hand scaling & stretching
  private isTwoHandSculpting = false;
  private sculptStartSpan = 0.25;
  private sculptStartSpanX = 0.2;
  private sculptStartSpanY = 0.1;
  private sculptStartScale: Vec3 | null = null;
  private sculptStartMidY = 0.5;
  private sculptStartObjY = 0.75;

  private robotHandler: RobotCommandHandler | null = null;

  public registerRobotHandler(handler: RobotCommandHandler): void {
    this.robotHandler = handler;
  }

  public start(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers.push(
      eventBus.on('gaze', (ev) => this.handleGaze(ev)),
      eventBus.on('gesture', (ev) => this.handleGesture(ev)),
      eventBus.on('voice', (cmd) => this.handleVoiceCommand(cmd)),
    );
  }

  public stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  private handleGaze(ev: GazeEvent): void {
    const store = useAppStore.getState();
    if (!store.settings.gazeEnabled) return;
    if (store.interactionMode === 'gesture') return; // Gaze disabled in pure gesture mode

    // Hover feedback for 3D objects
    if (ev.focusedObjectId !== store.hoveredObjectId) {
      store.setHoveredObject(ev.focusedObjectId);
    }

    // Trigger selection on dwell or deliberate blink confirmation
    if (ev.dwellTriggered || ev.blinkConfirmed) {
      const triggerLabel = ev.dwellTriggered ? 'dwell' : 'blink';

      if (ev.focusedElement) {
        const el = document.querySelector(`[data-gaze-id="${CSS.escape(ev.focusedElement)}"]`) as HTMLElement | null;
        if (el) {
          el.click();
          store.pushFeedback(`Gaze ${triggerLabel} activated "${ev.focusedElement}"`, 'gaze', 'success');
          return;
        }
      }

      if (ev.focusedObjectId) {
        store.selectObject(ev.focusedObjectId);
        const obj = store.objects.find((o) => o.id === ev.focusedObjectId);
        store.pushFeedback(
          `Gaze ${triggerLabel} selected ${obj?.name ?? ev.focusedObjectId}`,
          'gaze',
          'success',
        );
      }
    }
  }

  private handleGesture(ev: GestureEvent): void {
    const store = useAppStore.getState();
    if (!store.settings.gestureEnabled) return;
    if (store.interactionMode === 'gaze') return; // Hand manipulation disabled in pure gaze mode

    // Air writing mode captures index finger drawing instead of object manipulation
    if (store.settings.airWritingEnabled && ev.gestureType === 'point') {
      return;
    }

    // Open palm pauses / releases active manipulation
    if (ev.gestureType === 'open_palm') {
      if (this.isGrabbingObject || this.isTwoHandSculpting || store.activeManipulation) {
        this.isGrabbingObject = false;
        this.isTwoHandSculpting = false;
        this.grabStartHandPos = null;
        this.grabStartObjectPos = null;
        this.sculptStartScale = null;
        store.setActiveManipulation(null);
        store.pushFeedback('Open palm — released object', 'gesture', 'info');
      }
      return;
    }

    // Anchor-based Two-Hand Surreal Sculpting: expand, shrink, horizontal stretch (X), vertical stretch (Y), & levitate
    if (ev.gestureType === 'two_hand_scale' && ev.twoHandSpan !== null && ev.twoHandSpanX !== null && ev.twoHandSpanY !== null) {
      this.isGrabbingObject = false;
      const target = this.resolveActiveTarget(store);
      if (!target) return;

      if (!this.isTwoHandSculpting || !this.sculptStartScale) {
        store.pushUndoSnapshot();
        this.isTwoHandSculpting = true;
        this.sculptStartSpan = Math.max(ev.twoHandSpan, 0.08);
        this.sculptStartSpanX = Math.max(ev.twoHandSpanX, 0.05);
        this.sculptStartSpanY = Math.max(ev.twoHandSpanY, 0.05);
        this.sculptStartScale = { ...target.scale };
        this.sculptStartMidY = ev.twoHandMidpoint?.y ?? 0.5;
        this.sculptStartObjY = target.position.y;
        store.setActiveManipulation('scale');
        return;
      }

      const deltaXFromStart = Math.abs(ev.twoHandSpanX - this.sculptStartSpanX);
      const deltaYFromStart = Math.abs(ev.twoHandSpanY - this.sculptStartSpanY);
      const ratioUniform = clamp(ev.twoHandSpan / this.sculptStartSpan, 0.25, 4.0);
      const ratioX = clamp(ev.twoHandSpanX / this.sculptStartSpanX, 0.25, 4.5);
      const ratioY = clamp(ev.twoHandSpanY / this.sculptStartSpanY, 0.25, 4.5);

      let nextScale: Vec3;
      if (deltaXFromStart > deltaYFromStart * 1.55 && deltaXFromStart > 0.04) {
        nextScale = {
          x: clamp(this.sculptStartScale.x * ratioX, 0.18, 6.0),
          y: this.sculptStartScale.y,
          z: this.sculptStartScale.z,
        };
        store.setActiveManipulation('stretch_x');
      } else if (deltaYFromStart > deltaXFromStart * 1.55 && deltaYFromStart > 0.04) {
        nextScale = {
          x: this.sculptStartScale.x,
          y: clamp(this.sculptStartScale.y * ratioY, 0.18, 6.0),
          z: this.sculptStartScale.z,
        };
        store.setActiveManipulation('stretch_y');
      } else {
        nextScale = {
          x: clamp(this.sculptStartScale.x * ratioUniform, 0.18, 6.0),
          y: clamp(this.sculptStartScale.y * ratioUniform, 0.18, 6.0),
          z: clamp(this.sculptStartScale.z * ratioUniform, 0.18, 6.0),
        };
        store.setActiveManipulation('scale');
      }

      const midY = ev.twoHandMidpoint?.y ?? this.sculptStartMidY;
      const nextY = clamp(this.sculptStartObjY - (midY - this.sculptStartMidY) * 6.0, 0.3, 6.0);

      store.updateObject(target.id, {
        scale: nextScale,
        position: { ...target.position, y: nextY },
      });
      return;
    } else if (this.isTwoHandSculpting) {
      this.isTwoHandSculpting = false;
      this.sculptStartScale = null;
      store.setActiveManipulation(null);
    }

    // Pinch (or closed fist) to magnetically grab, raise, move, and twist-rotate in 3D space
    if (ev.gestureType === 'pinch' || ev.gestureType === 'fist') {
      const target = this.resolveActiveTarget(store);
      if (!target) return;

      if (!this.isGrabbingObject) {
        // Multimodal fusion: if user is gazing at a different object when pinching, select it first
        if (store.interactionMode === 'fusion' && store.gazeEvent?.focusedObjectId) {
          store.selectObject(store.gazeEvent.focusedObjectId);
        }
        store.pushUndoSnapshot();
        this.isGrabbingObject = true;
        this.grabStartHandPos = { ...ev.handPosition };
        this.grabStartObjectPos = { ...target.position };
        this.grabStartWristRoll = ev.handOrientation.roll;
        this.grabStartObjectRotY = target.rotation.y;
        store.setActiveManipulation('grab');
        store.pushFeedback(`Grabbed ${target.name} — move or raise hand`, 'gesture', 'info');
      } else if (this.grabStartHandPos && this.grabStartObjectPos) {
        const dx = (ev.handPosition.x - this.grabStartHandPos.x) * 9.0;
        const dy = -(ev.handPosition.y - this.grabStartHandPos.y) * 7.2;
        const dz = (ev.handPosition.z - this.grabStartHandPos.z) * 8.0;
        const dRoll = ev.handOrientation.roll - this.grabStartWristRoll;

        store.updateObject(target.id, {
          position: {
            x: clamp(this.grabStartObjectPos.x + dx, -6.5, 6.5),
            y: clamp(this.grabStartObjectPos.y + dy, 0.3, 6.0),
            z: clamp(this.grabStartObjectPos.z + dz, -6.5, 6.5),
          },
          rotation: {
            ...target.rotation,
            y: this.grabStartObjectRotY + dRoll * 1.8,
          },
        });
      }
    } else if (this.isGrabbingObject || store.activeManipulation) {
      this.isGrabbingObject = false;
      this.grabStartHandPos = null;
      this.grabStartObjectPos = null;
      store.setActiveManipulation(null);
    }
  }

  public handleVoiceCommand(cmd: VoiceCommand, bypassConfirmation = false): void {
    const store = useAppStore.getState();

    // Safety gate for destructive actions
    if (
      !bypassConfirmation &&
      store.settings.confirmDestructiveActions &&
      DESTRUCTIVE_ACTIONS.has(cmd.intent)
    ) {
      const target = this.resolveTargetByReference(cmd.targetReference ?? (cmd.arguments.target as string | undefined));
      store.setPendingConfirmation({
        id: `confirm-${Date.now()}`,
        title: `Confirm ${cmd.intent.replace('_', ' ')}`,
        description: target
          ? `Are you sure you want to delete "${target.name}"?`
          : `Confirm destructive command: "${cmd.transcript}"`,
        command: cmd,
        createdAt: Date.now(),
      });
      store.pushFeedback('Confirmation required for destructive action', 'voice', 'warning');
      return;
    }

    this.executeValidatedCommand(cmd);
  }

  public confirmPendingAction(): void {
    const store = useAppStore.getState();
    const pending = store.pendingConfirmation;
    if (!pending) return;
    store.setPendingConfirmation(null);
    this.handleVoiceCommand(pending.command, true);
  }

  public cancelPendingAction(): void {
    const store = useAppStore.getState();
    store.setPendingConfirmation(null);
    store.pushFeedback('Destructive action cancelled', 'system', 'info');
  }

  private resolveActiveTarget(store = useAppStore.getState()): SceneObject | null {
    // In Fusion mode, prefer currently gaze-focused object if nothing is actively grabbed
    if (store.interactionMode === 'fusion' && !this.isGrabbingObject && store.gazeEvent?.focusedObjectId) {
      const gazed = store.objects.find((o) => o.id === store.gazeEvent?.focusedObjectId);
      if (gazed) return gazed;
    }
    if (store.selectedObjectId) {
      const selected = store.objects.find((o) => o.id === store.selectedObjectId);
      if (selected) return selected;
    }
    return store.objects[0] ?? null;
  }

  public resolveTargetByReference(reference?: string | null): SceneObject | null {
    const store = useAppStore.getState();
    const ref = reference?.trim().toLowerCase();

    // Pronouns / deictic references resolve via Multimodal Fusion (Gaze -> Selection)
    if (!ref || ref === 'it' || ref === 'this' || ref === 'this one' || ref === 'selected' || ref === 'that') {
      return this.resolveActiveTarget(store);
    }

    // Exact id or name match
    const exact = store.objects.find(
      (o) => o.id.toLowerCase() === ref || o.name.toLowerCase() === ref,
    );
    if (exact) return exact;

    // Partial match by type or name (e.g. "cube", "sphere", "cyan cube")
    const byTypeOrName = store.objects.find(
      (o) => o.type.toLowerCase() === ref || o.name.toLowerCase().includes(ref) || ref.includes(o.type.toLowerCase()),
    );
    if (byTypeOrName) return byTypeOrName;

    return this.resolveActiveTarget(store);
  }

  private executeValidatedCommand(cmd: VoiceCommand): void {
    const store = useAppStore.getState();
    const args = cmd.arguments;

    switch (cmd.intent) {
      case 'create_object': {
        const type = (args.type as PrimitiveType) ?? 'cube';
        const rawScale = args.scale;
        const scaleVec: Vec3 =
          typeof rawScale === 'number'
            ? { x: rawScale, y: rawScale, z: rawScale }
            : rawScale && typeof rawScale === 'object'
              ? (rawScale as Vec3)
              : { x: 1.0, y: 1.0, z: 1.0 };

        const parts = args.parts as BlueprintPart[] | undefined;
        const isMultiPart = Boolean(parts && parts.length > 0);
        const pos =
          (args.position as Vec3 | undefined) ??
          (store.gazeTargetPosition3D
            ? {
                x: clamp(store.gazeTargetPosition3D.x, -4.5, 4.5),
                y: isMultiPart ? 0 : Math.max(0.75, store.gazeTargetPosition3D.y),
                z: clamp(store.gazeTargetPosition3D.z, -4.5, 4.5),
              }
            : {
                x: store.objects.length === 0 ? 0 : (Math.random() - 0.5) * 2.5,
                y: isMultiPart ? 0 : 0.85,
                z: store.objects.length === 0 ? 0 : (Math.random() - 0.5) * 2.0,
              });

        const created = store.addObject({
          name: (args.name as string | undefined) ?? `${type.charAt(0).toUpperCase() + type.slice(1)} ${store.objects.length + 1}`,
          type: isMultiPart ? 'custom' : type,
          position: pos,
          rotation: { x: 0, y: 0, z: 0 },
          scale: scaleVec,
          color: (args.color as string | undefined) ?? '',
          metalness: typeof args.metalness === 'number' ? args.metalness : 0.25,
          roughness: typeof args.roughness === 'number' ? args.roughness : 0.35,
          emissive: args.emissive as string | undefined,
          emissiveIntensity: typeof args.emissiveIntensity === 'number' ? args.emissiveIntensity : 0,
          opacity: typeof args.opacity === 'number' ? args.opacity : 1,
          parts,
          parentId: null,
          graspable: true,
          visible: true,
        });
        if (store.activeSection !== 'spatial') {
          store.setActiveSection('spatial');
        }
        store.pushFeedback(`Conjured ${created.name} (${cmd.source})`, 'voice', 'success');
        break;
      }

      case 'modify_object': {
        const partTarget = typeof args.part_target === 'string' ? args.part_target.trim().toLowerCase() : null;
        let target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));

        // If user asked to edit a named part (e.g. "make the roof gold") and current target lacks it, find the object that owns that part!
        if (partTarget && (!target?.parts || !target.parts.some((p) => (p.name ?? p.shape).toLowerCase().includes(partTarget)))) {
          const owner = store.objects.find((o) =>
            o.parts?.some((p) => (p.name ?? p.shape).toLowerCase().includes(partTarget)),
          );
          if (owner) target = owner;
        }

        if (!target) {
          store.pushFeedback('No object found to modify', 'voice', 'warning');
          return;
        }

        const patch: Partial<SceneObject> = {};
        const addParts = args.add_parts as BlueprintPart[] | undefined;
        const removePart = typeof args.remove_part === 'string' ? args.remove_part.trim().toLowerCase() : null;

        if (partTarget && target.parts && target.parts.length > 0) {
          // Surgical part-level edit (e.g., "make the roof gold")
          let matchedCount = 0;
          patch.parts = target.parts.map((p) => {
            const pName = (p.name ?? p.shape).toLowerCase();
            if (!pName.includes(partTarget)) return p;
            matchedCount++;
            return {
              ...p,
              color: typeof args.color === 'string' ? args.color : p.color,
              metalness: typeof args.metalness === 'number' ? args.metalness : p.metalness,
              roughness: typeof args.roughness === 'number' ? args.roughness : p.roughness,
              emissive: typeof args.emissive === 'string' ? args.emissive : p.emissive,
              emissiveIntensity:
                typeof args.emissiveIntensity === 'number' ? args.emissiveIntensity : p.emissiveIntensity,
              opacity: typeof args.opacity === 'number' ? args.opacity : p.opacity,
            };
          });
          store.updateObject(target.id, patch, true);
          store.pushFeedback(
            `Updated ${matchedCount || 'matching'} "${partTarget}" part(s) on ${target.name}`,
            'voice',
            'success',
          );
          break;
        }

        if (addParts && addParts.length > 0) {
          const existingParts: BlueprintPart[] =
            target.parts && target.parts.length > 0
              ? [...target.parts]
              : [
                  {
                    name: target.name.toLowerCase(),
                    shape: (target.type === 'custom' ? 'cube' : target.type) as PartShape,
                    position: { x: 0, y: 0, z: 0 },
                    scale: { x: 1, y: 1, z: 1 },
                    color: target.color,
                    metalness: target.metalness,
                    roughness: target.roughness,
                    emissive: target.emissive,
                    emissiveIntensity: target.emissiveIntensity,
                    opacity: target.opacity,
                  },
                ];
          patch.type = 'custom';
          patch.parts = [...existingParts, ...addParts];
        }

        if (removePart && target.parts) {
          patch.parts = (patch.parts ?? target.parts).filter(
            (p) => !(p.name ?? p.shape).toLowerCase().includes(removePart),
          );
        }

        if (!addParts && !removePart) {
          if (typeof args.color === 'string') {
            patch.color = args.color;
            if (target.parts && target.parts.length > 0) {
              patch.parts = target.parts.map((p) => ({ ...p, color: args.color as string }));
            }
          }
          if (typeof args.name === 'string') patch.name = args.name;
          if (typeof args.type === 'string') patch.type = args.type as PrimitiveType;
          if (typeof args.metalness === 'number') patch.metalness = args.metalness;
          if (typeof args.roughness === 'number') patch.roughness = args.roughness;
          if (typeof args.emissive === 'string') patch.emissive = args.emissive;
          if (typeof args.emissiveIntensity === 'number') patch.emissiveIntensity = args.emissiveIntensity;
          if (typeof args.opacity === 'number') patch.opacity = args.opacity;
        }

        store.updateObject(target.id, patch, true);
        store.pushFeedback(
          addParts
            ? `Added ${addParts.length} detail part(s) to ${target.name}`
            : `Updated ${target.name} in-place`,
          'voice',
          'success',
        );
        break;
      }

      case 'animate_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to animate', 'voice', 'warning');
          return;
        }
        const preset = (args.preset as AnimationPreset) ?? 'fly_and_land';
        if (preset === 'none') {
          store.updateObject(target.id, { animation: null });
          store.pushFeedback(`Stopped animation on ${target.name}`, 'voice', 'info');
          break;
        }
        const keyframes = args.keyframes as AnimationKeyframe[] | undefined;
        store.updateObject(target.id, {
          animation: {
            preset,
            startedAt: performance.now(),
            durationSec: typeof args.durationSec === 'number' ? args.durationSec : preset === 'fly_and_land' ? 5.5 : 3.5,
            height: typeof args.height === 'number' ? args.height : undefined,
            radius: typeof args.radius === 'number' ? args.radius : undefined,
            speed: typeof args.speed === 'number' ? args.speed : undefined,
            axis: (args.axis as 'x' | 'y' | 'z' | undefined) ?? 'y',
            loop: Boolean(args.loop),
            keyframes,
          },
        });
        store.pushFeedback(`Animating ${target.name}: ${preset.replace(/_/g, ' ')}`, 'voice', 'success');
        break;
      }

      case 'modify_world': {
        const tod = args.timeOfDay as WorldEnvironment['timeOfDay'] | undefined;
        const preset = tod ? WORLD_TIME_PRESETS[tod] : {};
        const patch: Partial<WorldEnvironment> = {
          ...preset,
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.backgroundColor === 'string' ? { backgroundColor: args.backgroundColor } : {}),
          ...(typeof args.fogColor === 'string' ? { fogColor: args.fogColor } : {}),
          ...(typeof args.fogDensity === 'number' ? { fogDensity: args.fogDensity } : {}),
          ...(typeof args.groundColor === 'string' ? { groundColor: args.groundColor } : {}),
          ...(typeof args.gridColor === 'string' ? { gridColor: args.gridColor } : {}),
          ...(typeof args.ambientIntensity === 'number' ? { ambientIntensity: args.ambientIntensity } : {}),
          ...(typeof args.sunColor === 'string' ? { sunColor: args.sunColor } : {}),
          ...(typeof args.sunIntensity === 'number' ? { sunIntensity: args.sunIntensity } : {}),
          ...(typeof args.stars === 'boolean' ? { stars: args.stars } : {}),
          ...(typeof args.skyEnabled === 'boolean' ? { skyEnabled: args.skyEnabled } : {}),
          ...(typeof args.skyTopColor === 'string' ? { skyTopColor: args.skyTopColor } : {}),
          ...(typeof args.skyBottomColor === 'string' ? { skyBottomColor: args.skyBottomColor } : {}),
          ...(typeof args.cloudsEnabled === 'boolean' ? { cloudsEnabled: args.cloudsEnabled } : {}),
        };
        store.setWorld(patch);
        store.pushFeedback(
          args.skyEnabled ? `Updated sky & atmosphere (${tod ?? 'custom'})` : tod ? `Atmosphere shifted to ${tod}` : 'Updated world atmosphere',
          'voice',
          'success',
        );
        break;
      }

      case 'create_world': {
        const worldName = (args.name as string | undefined) ?? 'Custom World';
        if (args.clear_existing !== false) {
          store.resetScene();
        }
        const tod = args.timeOfDay as WorldEnvironment['timeOfDay'] | undefined;
        const preset = tod ? WORLD_TIME_PRESETS[tod] : WORLD_TIME_PRESETS.void;
        store.setWorld({
          ...preset,
          name: worldName,
          ...(typeof args.backgroundColor === 'string' ? { backgroundColor: args.backgroundColor } : {}),
          ...(typeof args.fogColor === 'string'
            ? { fogColor: args.fogColor }
            : typeof args.backgroundColor === 'string'
              ? { fogColor: args.backgroundColor }
              : {}),
          ...(typeof args.fogDensity === 'number' ? { fogDensity: args.fogDensity } : {}),
          ...(typeof args.groundColor === 'string' ? { groundColor: args.groundColor } : {}),
          ...(typeof args.gridColor === 'string' ? { gridColor: args.gridColor } : {}),
          ...(typeof args.ambientIntensity === 'number' ? { ambientIntensity: args.ambientIntensity } : {}),
          ...(typeof args.sunColor === 'string' ? { sunColor: args.sunColor } : {}),
          ...(typeof args.sunIntensity === 'number' ? { sunIntensity: args.sunIntensity } : {}),
          ...(typeof args.stars === 'boolean' ? { stars: args.stars } : {}),
          ...(typeof args.skyEnabled === 'boolean' ? { skyEnabled: args.skyEnabled } : {}),
          ...(typeof args.skyTopColor === 'string' ? { skyTopColor: args.skyTopColor } : {}),
          ...(typeof args.skyBottomColor === 'string' ? { skyBottomColor: args.skyBottomColor } : {}),
          ...(typeof args.cloudsEnabled === 'boolean' ? { cloudsEnabled: args.cloudsEnabled } : {}),
        });

        const worldObjects = (args.objects as Array<Record<string, unknown>> | undefined) ?? [];
        for (const item of worldObjects) {
          const rawScale = item.scale;
          const scaleVec: Vec3 =
            typeof rawScale === 'number'
              ? { x: rawScale, y: rawScale, z: rawScale }
              : rawScale && typeof rawScale === 'object'
                ? (rawScale as Vec3)
                : { x: 1, y: 1, z: 1 };
          const parts = item.parts as BlueprintPart[] | undefined;
          const isMultiPart = Boolean(parts && parts.length > 0);
          store.addObject({
            name: (item.name as string | undefined) ?? 'World Structure',
            type: isMultiPart ? 'custom' : ((item.type as PrimitiveType) ?? 'cube'),
            position: (item.position as Vec3 | undefined) ?? { x: 0, y: isMultiPart ? 0 : 0.75, z: 0 },
            rotation: (item.rotation as Vec3 | undefined) ?? { x: 0, y: 0, z: 0 },
            scale: scaleVec,
            color: (item.color as string | undefined) ?? '#f4f4f5',
            metalness: typeof item.metalness === 'number' ? item.metalness : 0.25,
            roughness: typeof item.roughness === 'number' ? item.roughness : 0.4,
            emissive: item.emissive as string | undefined,
            emissiveIntensity: typeof item.emissiveIntensity === 'number' ? item.emissiveIntensity : 0,
            opacity: typeof item.opacity === 'number' ? item.opacity : 1,
            parts,
            parentId: null,
            graspable: true,
            visible: true,
          });
        }
        if (store.activeSection !== 'spatial') {
          store.setActiveSection('spatial');
        }
        store.pushFeedback(`Created world "${worldName}" (${worldObjects.length} structures)`, 'voice', 'success');
        break;
      }

      case 'draw_shape': {
        let shape = args.shape as PrimitiveType | undefined;
        if (!shape || args.from_air_writing) {
          shape = store.recognizedDrawing?.suggestedPrimitive ?? 'cube';
        }
        const label = store.recognizedDrawing?.label
          ? `3D ${shape} from "${store.recognizedDrawing.label}"`
          : `3D ${shape}`;
        const created = store.addObject({
          name: label,
          type: shape,
          position: store.gazeTargetPosition3D
            ? { x: clamp(store.gazeTargetPosition3D.x, -4, 4), y: 0.65, z: clamp(store.gazeTargetPosition3D.z, -4, 4) }
            : { x: 0, y: 0.65, z: 0.4 },
          rotation: { x: 0, y: 0.25, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
          color: '#22d3ee',
          metalness: 0.3,
          roughness: 0.25,
          parentId: null,
          graspable: true,
          visible: true,
        });
        store.clearAirStrokes();
        store.updateSettings({ airWritingEnabled: false });
        store.pushFeedback(`Transformed drawing into ${created.name}`, 'voice', 'success');
        break;
      }

      case 'delete_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to delete', 'voice', 'warning');
          return;
        }
        store.deleteObject(target.id);
        store.pushFeedback(`Deleted ${target.name}`, 'voice', 'success');
        break;
      }

      case 'select_object': {
        const target = this.resolveTargetByReference((args.target as string) ?? cmd.targetReference);
        if (!target) {
          store.pushFeedback('No matching object found', 'voice', 'warning');
          return;
        }
        store.selectObject(target.id);
        store.pushFeedback(`Selected ${target.name}`, 'voice', 'success');
        break;
      }

      case 'move_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to move', 'voice', 'warning');
          return;
        }

        let nextPos = { ...target.position };
        const relation = args.relation as string | undefined;
        const explicitPos = args.position as Vec3 | undefined;
        const delta = args.delta as Vec3 | undefined;

        if (explicitPos) {
          nextPos = {
            x: clamp(explicitPos.x, -6, 6),
            y: clamp(explicitPos.y, 0.3, 5),
            z: clamp(explicitPos.z, -6, 6),
          };
        } else if (delta) {
          nextPos = {
            x: clamp(target.position.x + delta.x, -6, 6),
            y: clamp(target.position.y + delta.y, 0.3, 5),
            z: clamp(target.position.z + delta.z, -6, 6),
          };
        } else if (relation) {
          const step = 1.25;
          if (relation === 'left') nextPos.x = clamp(nextPos.x - step, -6, 6);
          if (relation === 'right') nextPos.x = clamp(nextPos.x + step, -6, 6);
          if (relation === 'up') nextPos.y = clamp(nextPos.y + step, 0.3, 5);
          if (relation === 'down') nextPos.y = clamp(nextPos.y - step, 0.3, 5);
          if (relation === 'forward') nextPos.z = clamp(nextPos.z + step, -6, 6);
          if (relation === 'back') nextPos.z = clamp(nextPos.z - step, -6, 6);
          if (relation === 'center') nextPos = { x: 0, y: 0.55, z: 0 };
          if (relation === 'beside_robot') {
            nextPos = {
              x: clamp(store.robot.endEffectorPosition.x + 0.65, -2.2, 2.2),
              y: 0.45,
              z: clamp(store.robot.endEffectorPosition.z + 0.2, -1.8, 1.8),
            };
          }
        }

        store.updateObject(target.id, { position: nextPos }, true);
        store.pushFeedback(
          `Moved ${target.name} ${relation ? relation.replace('_', ' ') : 'to new position'}`,
          'voice',
          'success',
        );
        break;
      }

      case 'rotate_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to rotate', 'voice', 'warning');
          return;
        }
        const axis = (args.axis as 'x' | 'y' | 'z') ?? 'y';
        const degrees = typeof args.degrees === 'number' ? args.degrees : 45;
        const nextRot = { ...target.rotation };
        nextRot[axis] += degToRad(degrees);
        store.updateObject(target.id, { rotation: nextRot }, true);
        store.pushFeedback(`Rotated ${target.name} by ${degrees}° around ${axis.toUpperCase()}`, 'voice', 'success');
        break;
      }

      case 'scale_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to scale', 'voice', 'warning');
          return;
        }
        const factor = clamp(typeof args.factor === 'number' ? args.factor : 1.5, 0.2, 4.0);
        const axis = (args.axis as 'all' | 'x' | 'y' | 'z') ?? 'all';
        store.updateObject(
          target.id,
          {
            scale: {
              x: axis === 'all' || axis === 'x' ? clamp(target.scale.x * factor, 0.18, 6.0) : target.scale.x,
              y: axis === 'all' || axis === 'y' ? clamp(target.scale.y * factor, 0.18, 6.0) : target.scale.y,
              z: axis === 'all' || axis === 'z' ? clamp(target.scale.z * factor, 0.18, 6.0) : target.scale.z,
            },
          },
          true,
        );
        store.pushFeedback(
          axis === 'all'
            ? `Scaled ${target.name} by ${factor}×`
            : `Stretched ${target.name} along ${axis.toUpperCase()} by ${factor}×`,
          'voice',
          'success',
        );
        break;
      }

      case 'duplicate_object': {
        const target = this.resolveTargetByReference(cmd.targetReference ?? (args.target as string | undefined));
        if (!target) {
          store.pushFeedback('No object selected to duplicate', 'voice', 'warning');
          return;
        }
        const count = typeof args.count === 'number' ? args.count : 1;
        const copies = store.duplicateObject(target.id, count);
        store.pushFeedback(`Created ${copies.length} copy(ies) of ${target.name}`, 'voice', 'success');
        break;
      }

      case 'create_robot': {
        store.pushFeedback('Robotics lab is disabled in Studio focus mode', 'system', 'info');
        break;
      }

      case 'grasp_object': {
        store.pushFeedback('Robotics lab is disabled in Studio focus mode', 'system', 'info');
        break;
      }

      case 'release_object': {
        this.robotHandler?.releaseGrasp();
        store.pushFeedback('Robot released grasped object', 'robotics', 'info');
        break;
      }

      case 'switch_environment': {
        const rawEnv = args.environment as string;
        const env: 'ghost' | 'gaze' | 'settings' =
          rawEnv === 'gaze' ? 'gaze' : rawEnv === 'settings' ? 'settings' : 'ghost';
        store.setActiveSection(env);
        store.pushFeedback(`Switched view to ${env}`, 'voice', 'success');
        break;
      }

      case 'change_workspace': {
        if (args.mode) {
          store.setInteractionMode(args.mode as 'gaze' | 'gesture' | 'fusion');
        }
        if (typeof args.air_writing === 'boolean') {
          store.updateSettings({ airWritingEnabled: args.air_writing });
        }
        if (args.reset) {
          store.resetScene();
          store.pushFeedback('Reset workspace scene', 'voice', 'info');
        }
        break;
      }
    }
  }
}

export const multimodalEngine = new MultimodalEngine();

