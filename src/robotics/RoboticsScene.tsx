import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { dist3D, lerp } from '../shared/math';
import { useAppStore } from '../shared/store';
import type { PrimitiveType, RecordedTrajectory, Vec3 } from '../shared/types';
import {
  clampToRobotWorkspace,
  computeForwardKinematics,
  generatePickAndPlacePlan,
  type PickPlaceStep,
  ROBOT_WORKSPACE_BOUNDS,
  solveArmIK,
} from './InverseKinematics';
import { humanToRobotMapper, trajectoryRecorder } from '../simulation/HumanToRobotMapper';
import { multimodalEngine } from '../interaction/MultimodalEngine';

function createObjectGeometry(type: PrimitiveType): THREE.BufferGeometry {
  switch (type) {
    case 'sphere':
      return new THREE.SphereGeometry(0.28, 28, 20);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.22, 0.22, 0.45, 28);
    case 'cone':
      return new THREE.ConeGeometry(0.26, 0.5, 28);
    case 'prism':
      return new THREE.CylinderGeometry(0.28, 0.28, 0.45, 3);
    case 'plane':
      return new THREE.BoxGeometry(0.6, 0.06, 0.6);
    case 'cube':
    default:
      return new THREE.BoxGeometry(0.45, 0.45, 0.45);
  }
}

export interface RoboticsSceneProps {
  replayTrajectory: RecordedTrajectory | null;
  onReplayComplete: () => void;
}

export const RoboticsScene: React.FC<RoboticsSceneProps> = ({
  replayTrajectory,
  onReplayComplete,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const objects = useAppStore((s) => s.objects);
  const selectedObjectId = useAppStore((s) => s.selectedObjectId);

  const meshMapRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const velocitiesRef = useRef<Map<string, Vec3>>(new Map());
  const activePlanRef = useRef<{ objectId: string; steps: PickPlaceStep[]; stepIdx: number } | null>(null);
  const replayStateRef = useRef<{ traj: RecordedTrajectory; startTime: number } | null>(null);
  const orbitRef = useRef({ theta: 0.62, phi: 1.05, radius: 5.8, isDragging: false, lastX: 0, lastY: 0 });
  const sceneRef = useRef<THREE.Scene | null>(null);
  const trajectoryLineRef = useRef<THREE.Line | null>(null);

  // Start trajectory replay when requested
  useEffect(() => {
    if (replayTrajectory && replayTrajectory.frames.length > 0) {
      replayStateRef.current = { traj: replayTrajectory, startTime: performance.now() };
      useAppStore.getState().setIsReplayingTrajectory(true);
      useAppStore.getState().updateRobot({
        activePlanDescription: `Replaying "${replayTrajectory.name}"`,
        trajectoryPreview: replayTrajectory.frames.map((f) => f.robotTarget),
      });
    } else {
      replayStateRef.current = null;
    }
  }, [replayTrajectory]);

  // Register robot command handler with MultimodalEngine
  useEffect(() => {
    multimodalEngine.registerRobotHandler({
      planPickAndPlace: (objectId, destination) => {
        const state = useAppStore.getState();
        const obj = state.objects.find((o) => o.id === objectId);
        if (!obj) return;
        const clampedObjPos = clampToRobotWorkspace({
          x: obj.position.x * 0.55,
          y: 0.25,
          z: Math.max(0.35, obj.position.z * 0.55 + 0.75),
        });
        // Place object inside robot table reach if it was far out in SpatialOS
        useAppStore.getState().updateObject(obj.id, { position: clampedObjPos });

        const dest = destination ?? {
          x: clampedObjPos.x >= 0 ? -0.95 : 0.95,
          y: 0.26,
          z: 0.85,
        };
        const plan = generatePickAndPlacePlan(clampedObjPos, dest, obj.id);
        activePlanRef.current = { objectId: plan.objectId, steps: plan.steps, stepIdx: 0 };
        useAppStore.getState().updateRobot({
          activePlanDescription: plan.steps[0].label,
          trajectoryPreview: plan.previewPoints,
        });
      },
      releaseGrasp: () => {
        activePlanRef.current = null;
        const held = useAppStore.getState().robot.heldObjectId;
        if (held) {
          useAppStore.getState().updateObject(held, { isHeldByRobot: false });
        }
        useAppStore.getState().updateRobot({
          isGrasping: false,
          heldObjectId: null,
          joints: { ...useAppStore.getState().robot.joints, gripperOpen: 1 },
          activePlanDescription: null,
        });
      },
      moveRobotDirection: (direction, explicitPos) => {
        activePlanRef.current = null;
        const cur = useAppStore.getState().robot.targetPosition;
        let next = explicitPos ?? { ...cur };
        if (!explicitPos) {
          const step = 0.55;
          if (direction === 'left') next.x -= step;
          if (direction === 'right') next.x += step;
          if (direction === 'up') next.y += step;
          if (direction === 'down') next.y -= step;
          if (direction === 'forward') next.z += step;
          if (direction === 'back') next.z -= step;
          if (direction === 'home') next = { x: 0, y: 1.25, z: 0.75 };
        }
        useAppStore.getState().updateRobot({
          targetPosition: clampToRobotWorkspace(next),
          activePlanDescription: `Moving ${direction}`,
        });
      },
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x06080d, 0.055);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      46,
      container.clientWidth / Math.max(container.clientHeight, 1),
      0.1,
      80,
    );

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Lighting
    scene.add(new THREE.AmbientLight(0x94a3b8, 0.75));
    const dirLight = new THREE.DirectionalLight(0xf0f9ff, 1.8);
    dirLight.position.set(4, 8, 5);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(1024, 1024);
    scene.add(dirLight);

    const accentLight = new THREE.PointLight(0x22d3ee, 1.3, 15);
    accentLight.position.set(-3, 3, 2);
    scene.add(accentLight);

    // Ground plane
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshStandardMaterial({ color: 0x070b14, roughness: 0.92 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.8;
    ground.receiveShadow = true;
    scene.add(ground);

    // Workspace table
    const tableTop = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 0.12, 3.4),
      new THREE.MeshStandardMaterial({ color: 0x111a2c, roughness: 0.65, metalness: 0.25 }),
    );
    tableTop.position.set(0, -0.06, 0.45);
    tableTop.receiveShadow = true;
    tableTop.castShadow = true;
    scene.add(tableTop);

    const tableGrid = new THREE.GridHelper(4.0, 16, 0x1e3a5f, 0x132035);
    tableGrid.position.set(0, 0.005, 0.45);
    scene.add(tableGrid);

    // Workspace safety bounds wireframe
    const bw = ROBOT_WORKSPACE_BOUNDS.maxX - ROBOT_WORKSPACE_BOUNDS.minX;
    const bh = ROBOT_WORKSPACE_BOUNDS.maxY - ROBOT_WORKSPACE_BOUNDS.minY;
    const bd = ROBOT_WORKSPACE_BOUNDS.maxZ - ROBOT_WORKSPACE_BOUNDS.minZ;
    const boundsBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(bw, bh, bd)),
      new THREE.LineBasicMaterial({ color: 0x0e7490, transparent: true, opacity: 0.22 }),
    );
    boundsBox.position.set(
      (ROBOT_WORKSPACE_BOUNDS.minX + ROBOT_WORKSPACE_BOUNDS.maxX) / 2,
      (ROBOT_WORKSPACE_BOUNDS.minY + ROBOT_WORKSPACE_BOUNDS.maxY) / 2,
      (ROBOT_WORKSPACE_BOUNDS.minZ + ROBOT_WORKSPACE_BOUNDS.maxZ) / 2,
    );
    scene.add(boundsBox);

    // --- Build Articulated 5-DOF Robotic Arm ---
    const armMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.65, roughness: 0.3 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.45 });
    const jointMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x0891b2,
      emissiveIntensity: 0.6,
      metalness: 0.4,
      roughness: 0.25,
    });

    const basePedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.48, 24), darkMat);
    basePedestal.position.set(0, 0.24, 0);
    basePedestal.castShadow = true;
    scene.add(basePedestal);

    const shoulderJoint = new THREE.Mesh(new THREE.SphereGeometry(0.14, 20, 20), jointMat);
    const elbowJoint = new THREE.Mesh(new THREE.SphereGeometry(0.12, 20, 20), jointMat);
    const wristJoint = new THREE.Mesh(new THREE.SphereGeometry(0.095, 20, 20), jointMat);
    scene.add(shoulderJoint, elbowJoint, wristJoint);

    const upperArmMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 1, 16), armMat);
    const forearmMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.075, 1, 16), armMat);
    const wristLinkMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 1, 16), darkMat);
    upperArmMesh.castShadow = true;
    forearmMesh.castShadow = true;
    wristLinkMesh.castShadow = true;
    scene.add(upperArmMesh, forearmMesh, wristLinkMesh);

    // Parallel gripper group
    const gripperGroup = new THREE.Group();
    const gripperBar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.05, 0.07), darkMat);
    const leftFinger = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.16, 0.05), jointMat);
    const rightFinger = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.16, 0.05), jointMat);
    leftFinger.position.set(-0.1, -0.09, 0);
    rightFinger.position.set(0.1, -0.09, 0);
    gripperGroup.add(gripperBar, leftFinger, rightFinger);
    scene.add(gripperGroup);

    // Target reticle indicator
    const targetMarker = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true }),
    );
    scene.add(targetMarker);

    // Trajectory preview line
    const trajGeo = new THREE.BufferGeometry();
    const trajMat = new THREE.LineBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.75 });
    const trajLine = new THREE.Line(trajGeo, trajMat);
    scene.add(trajLine);
    trajectoryLineRef.current = trajLine;

    const orientLink = (mesh: THREE.Mesh, from: Vec3, to: Vec3) => {
      const start = new THREE.Vector3(from.x, from.y, from.z);
      const end = new THREE.Vector3(to.x, to.y, to.z);
      const dir = end.clone().sub(start);
      const len = dir.length();
      mesh.position.copy(start).addScaledVector(dir, 0.5);
      mesh.scale.set(1, Math.max(len, 0.01), 1);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    };

    // Orbit controls
    const dom = renderer.domElement;
    const onDown = (e: PointerEvent) => {
      orbitRef.current.isDragging = true;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!orbitRef.current.isDragging) return;
      const dx = e.clientX - orbitRef.current.lastX;
      const dy = e.clientY - orbitRef.current.lastY;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
      orbitRef.current.theta -= dx * 0.006;
      orbitRef.current.phi = Math.max(0.3, Math.min(1.45, orbitRef.current.phi - dy * 0.006));
    };
    const onUp = () => {
      orbitRef.current.isDragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitRef.current.radius = Math.max(3, Math.min(12, orbitRef.current.radius + e.deltaY * 0.004));
    };

    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const resizeObs = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObs.observe(container);

    let animId = 0;
    let lastTime = performance.now();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const now = performance.now();
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const store = useAppStore.getState();
      const robot = store.robot;
      const speedFactor = store.settings.robotMaxSpeed;

      // 1. Update robot target from Replay, Active Plan, or Live Hand Mapping
      let desiredTarget = { ...robot.targetPosition };
      let desiredRoll = robot.targetWristRoll;
      let desiredGripper = robot.joints.gripperOpen;

      if (!robot.emergencyStopped) {
        if (replayStateRef.current) {
          const elapsed = now - replayStateRef.current.startTime;
          const frames = replayStateRef.current.traj.frames;
          const frame = frames.find((f) => f.timestamp >= elapsed) ?? frames[frames.length - 1];
          desiredTarget = { ...frame.robotTarget };
          desiredRoll = frame.handOrientation.roll;
          desiredGripper = frame.gripperOpen;
          if (elapsed > replayStateRef.current.traj.durationMs + 200) {
            replayStateRef.current = null;
            store.setIsReplayingTrajectory(false);
            store.updateRobot({ activePlanDescription: null });
            onReplayComplete();
          }
        } else if (activePlanRef.current) {
          const plan = activePlanRef.current;
          const step = plan.steps[plan.stepIdx];
          if (step) {
            desiredTarget = step.position;
            desiredGripper = step.gripperOpen;
            if (dist3D(robot.endEffectorPosition, step.position) < 0.08) {
              if (step.action === 'grasp') {
                store.updateRobot({ isGrasping: true, heldObjectId: plan.objectId });
                store.updateObject(plan.objectId, { isHeldByRobot: true });
              } else if (step.action === 'release') {
                store.updateObject(plan.objectId, { isHeldByRobot: false });
                store.updateRobot({ isGrasping: false, heldObjectId: null });
              }
              plan.stepIdx++;
              if (plan.stepIdx >= plan.steps.length) {
                activePlanRef.current = null;
                store.updateRobot({ activePlanDescription: null });
                store.pushFeedback('Robot completed pick-and-place task', 'robotics', 'success');
              } else {
                store.updateRobot({ activePlanDescription: plan.steps[plan.stepIdx].label });
              }
            }
          }
        } else if (robot.handControlEnabled && store.gestureEvent && store.gestureEvent.handCount > 0) {
          const g = store.gestureEvent;
          if (g.gestureType !== 'open_palm') {
            const mapped = humanToRobotMapper.mapHandToRobot(g.handPosition, g.handOrientation.roll, 0.22);
            desiredTarget = mapped.target;
            desiredRoll = mapped.wristRoll;

            if (g.gestureType === 'pinch') {
              desiredGripper = 0;
              if (!robot.heldObjectId) {
                // Find closest graspable object within 0.42m of end effector
                let closestId: string | null = null;
                let closestDist = 0.42;
                for (const obj of store.objects) {
                  if (!obj.graspable) continue;
                  const d = dist3D(robot.endEffectorPosition, obj.position);
                  if (d < closestDist) {
                    closestDist = d;
                    closestId = obj.id;
                  }
                }
                if (closestId) {
                  store.updateRobot({ isGrasping: true, heldObjectId: closestId });
                  store.updateObject(closestId, { isHeldByRobot: true });
                  store.pushFeedback('Robot grasped object via hand pinch', 'robotics', 'success');
                }
              }
            } else {
              desiredGripper = 1;
              if (robot.heldObjectId) {
                store.updateObject(robot.heldObjectId, { isHeldByRobot: false });
                store.updateRobot({ isGrasping: false, heldObjectId: null });
              }
            }

            // Record demonstration frame if active
            if (trajectoryRecorder.isRecording()) {
              trajectoryRecorder.recordFrame(
                g,
                desiredTarget,
                desiredGripper,
                store.selectedObjectId,
                store.robot.heldObjectId,
                store.objects,
              );
            }
          }
        }
      }

      // 2. Smoothly interpolate end-effector position & solve IK
      const stepAlpha = Math.min(1, dt * 6.5 * speedFactor);
      const nextEE: Vec3 = robot.emergencyStopped
        ? robot.endEffectorPosition
        : {
            x: lerp(robot.endEffectorPosition.x, desiredTarget.x, stepAlpha),
            y: lerp(robot.endEffectorPosition.y, desiredTarget.y, stepAlpha),
            z: lerp(robot.endEffectorPosition.z, desiredTarget.z, stepAlpha),
          };

      const ik = solveArmIK(nextEE, desiredRoll, lerp(robot.joints.gripperOpen, desiredGripper, 0.25));
      const fk = computeForwardKinematics(ik.joints);

      // Update store robot telemetry without thrashing if stationary
      if (
        !robot.emergencyStopped &&
        (dist3D(fk.endEffector, robot.endEffectorPosition) > 0.002 ||
          Math.abs(ik.joints.gripperOpen - robot.joints.gripperOpen) > 0.01)
      ) {
        store.updateRobot({
          joints: ik.joints,
          endEffectorPosition: fk.endEffector,
          targetPosition: desiredTarget,
          targetWristRoll: desiredRoll,
        });
      }

      // 3. Position 3D robotic arm meshes
      shoulderJoint.position.set(fk.shoulder.x, fk.shoulder.y, fk.shoulder.z);
      elbowJoint.position.set(fk.elbow.x, fk.elbow.y, fk.elbow.z);
      wristJoint.position.set(fk.wrist.x, fk.wrist.y, fk.wrist.z);

      orientLink(upperArmMesh, fk.shoulder, fk.elbow);
      orientLink(forearmMesh, fk.elbow, fk.wrist);
      orientLink(wristLinkMesh, fk.wrist, fk.endEffector);

      gripperGroup.position.set(fk.endEffector.x, fk.endEffector.y, fk.endEffector.z);
      gripperGroup.rotation.set(0, ik.joints.baseYaw + ik.joints.wristRoll, 0);
      const fingerOffset = lerp(0.055, 0.135, ik.joints.gripperOpen);
      leftFinger.position.x = -fingerOffset;
      rightFinger.position.x = fingerOffset;

      targetMarker.position.set(desiredTarget.x, desiredTarget.y, desiredTarget.z);

      // 4. Lightweight rigid-body physics for graspable tabletop objects
      for (const obj of store.objects) {
        if (obj.id === store.robot.heldObjectId) {
          store.updateObject(obj.id, {
            position: {
              x: fk.endEffector.x,
              y: Math.max(0.22, fk.endEffector.y - 0.16),
              z: fk.endEffector.z,
            },
          });
          velocitiesRef.current.set(obj.id, { x: 0, y: 0, z: 0 });
        } else {
          const vel = velocitiesRef.current.get(obj.id) ?? { x: 0, y: 0, z: 0 };
          const halfH = 0.225;
          if (obj.position.y > halfH + 0.005) {
            vel.y -= 9.8 * dt;
            const ny = Math.max(halfH, obj.position.y + vel.y * dt);
            if (ny <= halfH) vel.y = 0;
            store.updateObject(obj.id, {
              position: { x: obj.position.x, y: ny, z: obj.position.z },
            });
            velocitiesRef.current.set(obj.id, vel);
          }
        }
      }

      // 5. Update trajectory line
      if (trajectoryLineRef.current) {
        const pts = store.robot.trajectoryPreview.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        trajectoryLineRef.current.geometry.dispose();
        trajectoryLineRef.current.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      }

      // 6. Camera orbit & render
      const { theta, phi, radius } = orbitRef.current;
      camera.position.set(
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi) + 0.5,
        radius * Math.sin(phi) * Math.cos(theta),
      );
      camera.lookAt(0, 0.55, 0.45);

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObs.disconnect();
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      for (const m of meshMapRef.current.values()) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
      meshMapRef.current.clear();
      renderer.dispose();
      if (dom.parentElement === container) {
        container.removeChild(dom);
      }
    };
  }, [onReplayComplete]);

  // Sync scene objects into robotics table
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const map = meshMapRef.current;
    const activeIds = new Set(objects.map((o) => o.id));

    for (const [id, mesh] of map.entries()) {
      if (!activeIds.has(id)) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        map.delete(id);
      }
    }

    for (const obj of objects) {
      let mesh = map.get(obj.id);
      if (!mesh) {
        const geo = createObjectGeometry(obj.type);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(obj.color),
          metalness: 0.25,
          roughness: 0.35,
        });
        mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        scene.add(mesh);
        map.set(obj.id, mesh);
      }

      // Clamp tabletop display coordinates inside table area
      const px = Math.max(-1.8, Math.min(1.8, obj.position.x));
      const pz = Math.max(-0.9, Math.min(1.8, obj.position.z));
      const py = Math.max(0.225, obj.position.y);
      mesh.position.set(px, py, pz);
      mesh.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.color.set(obj.color);
      mat.emissive.set(obj.id === selectedObjectId ? 0x0e7490 : 0x000000);
      mat.emissiveIntensity = obj.id === selectedObjectId ? 0.5 : 0;
    }
  }, [objects, selectedObjectId]);

  return <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />;
};

