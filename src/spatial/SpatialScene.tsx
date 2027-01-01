import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useAppStore } from '../shared/store';
import type { PrimitiveType, SceneObject } from '../shared/types';
import { evaluateObjectAnimation } from './AnimationEvaluator';

function createBeveledCubeGeometry(): THREE.BufferGeometry {
  const s = 0.44;
  const r = 0.06;
  const shape = new THREE.Shape();
  shape.moveTo(-s + r, -s);
  shape.lineTo(s - r, -s);
  shape.quadraticCurveTo(s, -s, s, -s + r);
  shape.lineTo(s, s - r);
  shape.quadraticCurveTo(s, s, s - r, s);
  shape.lineTo(-s + r, s);
  shape.quadraticCurveTo(-s, s, -s, s - r);
  shape.lineTo(-s, -s + r);
  shape.quadraticCurveTo(-s, -s, -s + r, -s);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.88,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.06,
    bevelThickness: 0.06,
  });
  geo.center();
  return geo;
}

function createGeometryForType(type: PrimitiveType | string): THREE.BufferGeometry {
  switch (type) {
    case 'sphere':
      return new THREE.SphereGeometry(0.55, 42, 32);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.45, 0.45, 1, 40);
    case 'cone':
      return new THREE.ConeGeometry(0.55, 1.1, 40);
    case 'pyramid':
      return new THREE.ConeGeometry(0.65, 1.0, 4);
    case 'plane':
      return new THREE.BoxGeometry(1.5, 0.08, 1.5);
    case 'prism':
      return new THREE.CylinderGeometry(0.58, 0.58, 0.9, 3);
    case 'torus':
      return new THREE.TorusGeometry(0.48, 0.18, 28, 56);
    case 'arch':
      return new THREE.TorusGeometry(0.5, 0.12, 20, 40, Math.PI);
    case 'octahedron':
      return new THREE.OctahedronGeometry(0.6, 0);
    case 'dodecahedron':
      return new THREE.DodecahedronGeometry(0.55, 0);
    case 'capsule':
      return new THREE.CapsuleGeometry(0.32, 0.55, 16, 28);
    case 'cube':
    default:
      return createBeveledCubeGeometry();
  }
}

function computeObjectSignature(obj: SceneObject): string {
  if (!obj.parts || obj.parts.length === 0) {
    return `single:${obj.type}`;
  }
  return `parts:${JSON.stringify(
    obj.parts.map((p) => [
      p.name,
      p.shape,
      p.position,
      p.rotation,
      p.scale,
      p.color,
      p.metalness,
      p.roughness,
      p.emissive,
      p.emissiveIntensity,
      p.opacity,
    ]),
  )}`;
}

function buildObject3D(obj: SceneObject): THREE.Group {
  const group = new THREE.Group();
  group.userData.objectId = obj.id;
  group.userData.signature = computeObjectSignature(obj);

  if (obj.parts && obj.parts.length > 0) {
    obj.parts.forEach((part, idx) => {
      const geo = createGeometryForType(part.shape);
      const opacity = part.opacity ?? 1;
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(part.color || obj.color || '#f4f4f5'),
        metalness: part.metalness ?? obj.metalness ?? 0.3,
        roughness: part.roughness ?? obj.roughness ?? 0.28,
        emissive: part.emissive ? new THREE.Color(part.emissive) : new THREE.Color(0x000000),
        emissiveIntensity: part.emissiveIntensity ?? 0,
        transparent: opacity < 1,
        opacity,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(part.position.x, part.position.y, part.position.z);
      if (part.rotation) {
        mesh.rotation.set(part.rotation.x, part.rotation.y, part.rotation.z);
      }
      mesh.scale.set(part.scale.x, part.scale.y, part.scale.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.objectId = obj.id;
      mesh.userData.partIndex = idx;
      mesh.userData.baseEmissive = part.emissive ?? null;
      mesh.userData.baseEmissiveIntensity = part.emissiveIntensity ?? 0;
      group.add(mesh);
    });
  } else {
    const geo = createGeometryForType(obj.type);
    const opacity = obj.opacity ?? 1;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(obj.color || '#f4f4f5'),
      metalness: obj.metalness ?? 0.3,
      roughness: obj.roughness ?? 0.28,
      emissive: obj.emissive ? new THREE.Color(obj.emissive) : new THREE.Color(0x000000),
      emissiveIntensity: obj.emissiveIntensity ?? 0,
      transparent: opacity < 1,
      opacity,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.objectId = obj.id;
    mesh.userData.baseEmissive = obj.emissive ?? null;
    mesh.userData.baseEmissiveIntensity = obj.emissiveIntensity ?? 0;
    group.add(mesh);
  }

  return group;
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material.dispose();
      }
    }
  });
}

export interface SpatialSceneProps {
  onGazeRaycastObject?: (objectId: string | null) => void;
}

export const SpatialScene: React.FC<SpatialSceneProps> = ({ onGazeRaycastObject }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const world = useAppStore((s) => s.world);
  const objects = useAppStore((s) => s.objects);
  const selectedObjectId = useAppStore((s) => s.selectedObjectId);
  const selectedPartIndex = useAppStore((s) => s.selectedPartIndex);
  const transformMode = useAppStore((s) => s.transformMode);
  const hoveredObjectId = useAppStore((s) => s.hoveredObjectId);
  const activeManipulation = useAppStore((s) => s.activeManipulation);
  const gazeEvent = useAppStore((s) => s.gazeEvent);

  const groupMapRef = useRef<Map<string, THREE.Group>>(new Map());
  const targetsRef = useRef<Map<string, SceneObject>>(new Map());
  const sceneRef = useRef<THREE.Scene | null>(null);
  const floorMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const starsRef = useRef<THREE.Points | null>(null);
  const skyDomeRef = useRef<THREE.Mesh | null>(null);
  const skyUniformsRef = useRef<{ topColor: { value: THREE.Color }; bottomColor: { value: THREE.Color } } | null>(null);
  const cloudsGroupRef = useRef<THREE.Group | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const transformControlsRef = useRef<TransformControls | null>(null);
  const gizmoDraggingRef = useRef(false);
  const selectionRingRef = useRef<THREE.Mesh | null>(null);
  const groundPlaneRef = useRef(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0));

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    scene.fog = new THREE.FogExp2(0x000000, 0.032);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      46,
      container.clientWidth / Math.max(container.clientHeight, 1),
      0.1,
      140,
    );
    camera.position.set(3.8, 3.2, 6.2);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Realistic studio reflections (makes metallic/gold/glass models look 10x better!)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    // Official Three.js OrbitControls (smooth damping, pan, zoom)
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    orbit.target.set(0, 0.8, 0);
    orbit.maxPolarAngle = Math.PI * 0.495;
    orbit.minDistance = 2.0;
    orbit.maxDistance = 24;

    // Official Blender-style TransformControls Gizmo (Move / Rotate / Scale)
    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setSize(0.85);
    scene.add(transformControls.getHelper());
    transformControlsRef.current = transformControls;

    transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      gizmoDraggingRef.current = dragging;
      orbit.enabled = !dragging;
      if (dragging) {
        useAppStore.getState().pushUndoSnapshot();
      } else {
        // Commit final gizmo transform back into Zustand store
        const attached = transformControls.object;
        const st = useAppStore.getState();
        if (!attached || !st.selectedObjectId) return;

        if (st.selectedPartIndex !== null && typeof attached.userData.partIndex === 'number') {
          st.updatePart(st.selectedObjectId, st.selectedPartIndex, {
            position: { x: attached.position.x, y: attached.position.y, z: attached.position.z },
            rotation: { x: attached.rotation.x, y: attached.rotation.y, z: attached.rotation.z },
            scale: { x: attached.scale.x, y: attached.scale.y, z: attached.scale.z },
          });
        } else {
          st.updateObject(st.selectedObjectId, {
            position: { x: attached.position.x, y: attached.position.y, z: attached.position.z },
            rotation: { x: attached.rotation.x, y: attached.rotation.y, z: attached.rotation.z },
            scale: { x: attached.scale.x, y: attached.scale.y, z: attached.scale.z },
          });
        }
      }
    });

    // Studio Lights
    const ambient = new THREE.AmbientLight(0xffffff, 0.75);
    scene.add(ambient);
    ambientLightRef.current = ambient;

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(6, 11, 7);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);
    keyLightRef.current = keyLight;

    const rimLight = new THREE.PointLight(0xffffff, 0.9, 26);
    rimLight.position.set(-6, 5, -6);
    scene.add(rimLight);

    // Monochrome obsidian floor & subtle grid
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x050505,
      roughness: 0.85,
      metalness: 0.15,
    });
    floorMatRef.current = floorMat;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(42, 42), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(28, 28, 0x2e2e2e, 0x141414);
    grid.position.y = 0.005;
    scene.add(grid);

    // Minimal white floor selection ring
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.75, 0.83, 48),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    ring.visible = false;
    scene.add(ring);
    selectionRingRef.current = ring;

    // 600-star night sky
    const starPositions = new Float32Array(600 * 3);
    for (let i = 0; i < 600; i++) {
      const r = 26 + Math.random() * 28;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.45;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = Math.abs(r * Math.cos(phi)) + 2;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xffffff, size: 0.14, transparent: true, opacity: 0.85 }),
    );
    stars.visible = false;
    scene.add(stars);
    starsRef.current = stars;

    // Procedural Gradient Sky Dome
    const skyUniforms = {
      topColor: { value: new THREE.Color('#1d4ed8') },
      bottomColor: { value: new THREE.Color('#bae6fd') },
    };
    skyUniformsRef.current = skyUniforms;
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(70, 32, 20),
      new THREE.ShaderMaterial({
        uniforms: skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `
          varying vec3 vWorldPosition;
          void main() {
            vec4 worldPosition = modelMatrix * vec4(position, 1.0);
            vWorldPosition = worldPosition.xyz;
            gl_Position = projectionMatrix * viewMatrix * worldPosition;
          }
        `,
        fragmentShader: `
          uniform vec3 topColor;
          uniform vec3 bottomColor;
          varying vec3 vWorldPosition;
          void main() {
            float h = normalize(vWorldPosition).y;
            float t = clamp(pow(max(h, 0.0), 0.65), 0.0, 1.0);
            gl_FragColor = vec4(mix(bottomColor, topColor, t), 1.0);
          }
        `,
      }),
    );
    skyDome.visible = false;
    scene.add(skyDome);
    skyDomeRef.current = skyDome;

    // Drifting 3D Low-Poly Clouds
    const cloudsGroup = new THREE.Group();
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      transparent: true,
      opacity: 0.88,
    });
    for (const c of [
      { x: -12, y: 11, z: -14, s: 1.5 },
      { x: 4, y: 13, z: -18, s: 1.9 },
      { x: 16, y: 10.5, z: -10, s: 1.4 },
      { x: -6, y: 12.5, z: 12, s: 1.6 },
    ]) {
      const puff = new THREE.Group();
      for (const [ox, oy, oz, r] of [
        [0, 0, 0, 1.1],
        [-1.0, -0.15, 0.2, 0.8],
        [1.0, -0.1, -0.15, 0.85],
        [0.3, 0.45, 0.1, 0.75],
      ]) {
        const m = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), cloudMat);
        m.position.set(ox, oy, oz);
        puff.add(m);
      }
      puff.position.set(c.x, c.y, c.z);
      puff.scale.setScalar(c.s);
      cloudsGroup.add(puff);
    }
    cloudsGroup.visible = false;
    scene.add(cloudsGroup);
    cloudsGroupRef.current = cloudsGroup;

    // Real-time Flight Exhaust / Luminous Trail Particles (90 particles)
    const PARTICLE_COUNT = 90;
    const pPositions = new Float32Array(PARTICLE_COUNT * 3);
    const pLife = new Float32Array(PARTICLE_COUNT);
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    const pMat = new THREE.PointsMaterial({
      color: 0xfde047,
      size: 0.22,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flightParticles = new THREE.Points(pGeo, pMat);
    flightParticles.visible = false;
    scene.add(flightParticles);
    let particleCursor = 0;

    // Click & Double-Click Selection (Single click = Figure, Double click = Individual Sub-Part!)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const dom = renderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };
    const onPointerUp = (e: PointerEvent) => {
      if (gizmoDraggingRef.current) return;
      if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 4) return;
      const rect = dom.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(Array.from(groupMapRef.current.values()), true);
      if (hits.length > 0) {
        const hitObj = hits[0].object;
        const hitId = hitObj.userData.objectId as string | undefined;
        if (hitId) {
          useAppStore.getState().selectObject(hitId);
        }
      }
    };
    const onDoubleClick = (e: MouseEvent) => {
      const rect = dom.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(Array.from(groupMapRef.current.values()), true);
      if (hits.length > 0) {
        const hitObj = hits[0].object;
        const hitId = hitObj.userData.objectId as string | undefined;
        const partIdx = hitObj.userData.partIndex as number | undefined;
        if (hitId) {
          useAppStore.getState().selectObject(hitId);
          if (typeof partIdx === 'number') {
            useAppStore.getState().selectPart(partIdx);
          }
        }
      }
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('dblclick', onDoubleClick);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let animId = 0;
    const tmpPos = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      orbit.update();

      if (cloudsGroupRef.current?.visible) {
        for (const cloud of cloudsGroupRef.current.children) {
          cloud.position.x += 0.008;
          if (cloud.position.x > 26) cloud.position.x = -26;
        }
      }

      const nowMs = performance.now();
      let anyFlying = false;
      let flyPos: THREE.Vector3 | null = null;

      for (const [id, group] of groupMapRef.current.entries()) {
        const target = targetsRef.current.get(id);
        if (!target) continue;

        if (target.animation && target.animation.preset !== 'none') {
          const evalResult = evaluateObjectAnimation(target, target.animation, nowMs);
          group.position.set(evalResult.position.x, evalResult.position.y, evalResult.position.z);
          group.rotation.set(evalResult.rotation.x, evalResult.rotation.y, evalResult.rotation.z);
          group.scale.set(evalResult.scale.x, evalResult.scale.y, evalResult.scale.z);

          if (target.animation.preset === 'fly_and_land' || target.animation.preset === 'hover') {
            anyFlying = true;
            flyPos = group.position;
          }

          if (evalResult.finished) {
            useAppStore.getState().updateObject(id, { animation: null });
          }
        } else if (!gizmoDraggingRef.current) {
          tmpPos.set(target.position.x, target.position.y, target.position.z);
          tmpScale.set(target.scale.x, target.scale.y, target.scale.z);
          group.position.lerp(tmpPos, 0.28);
          group.scale.lerp(tmpScale, 0.28);
          group.rotation.x += (target.rotation.x - group.rotation.x) * 0.25;
          group.rotation.y += (target.rotation.y - group.rotation.y) * 0.25;
          group.rotation.z += (target.rotation.z - group.rotation.z) * 0.25;
        }
      }

      // Emit glowing flight trail particles underneath flying object
      if (anyFlying && flyPos) {
        flightParticles.visible = true;
        for (let k = 0; k < 3; k++) {
          const idx = particleCursor % PARTICLE_COUNT;
          particleCursor++;
          pPositions[idx * 3] = flyPos.x + (Math.random() - 0.5) * 0.28;
          pPositions[idx * 3 + 1] = Math.max(0.05, flyPos.y - 0.1 + (Math.random() - 0.5) * 0.15);
          pPositions[idx * 3 + 2] = flyPos.z + (Math.random() - 0.5) * 0.28;
          pLife[idx] = 1.0;
        }
        for (let i = 0; i < PARTICLE_COUNT; i++) {
          if (pLife[i] > 0) {
            pPositions[i * 3 + 1] = Math.max(0.02, pPositions[i * 3 + 1] - 0.055);
            pLife[i] -= 0.03;
          } else {
            pPositions[i * 3 + 1] = -50;
          }
        }
        pGeo.attributes.position.needsUpdate = true;
      } else {
        flightParticles.visible = false;
      }

      const st = useAppStore.getState();
      const selGroup = st.selectedObjectId ? groupMapRef.current.get(st.selectedObjectId) : null;
      if (selectionRingRef.current) {
        if (selGroup) {
          selectionRingRef.current.visible = true;
          selectionRingRef.current.position.set(selGroup.position.x, 0.02, selGroup.position.z);
          const rs = Math.max(selGroup.scale.x, selGroup.scale.z, 0.65);
          selectionRingRef.current.scale.set(rs, rs, 1);
          selectionRingRef.current.rotation.z += 0.012;
        } else {
          selectionRingRef.current.visible = false;
        }
      }

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObserver.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('dblclick', onDoubleClick);
      transformControls.dispose();
      orbit.dispose();
      pmrem.dispose();
      envTex.dispose();
      for (const grp of groupMapRef.current.values()) {
        disposeGroup(grp);
      }
      groupMapRef.current.clear();
      renderer.dispose();
      if (dom.parentElement === container) {
        container.removeChild(dom);
      }
    };
  }, []);

  // Sync TransformControls gizmo attachment (whole figure OR individual sub-part!) & mode
  useEffect(() => {
    const tc = transformControlsRef.current;
    if (!tc) return;
    tc.setMode(transformMode);

    if (!selectedObjectId) {
      tc.detach();
      return;
    }

    const obj = objects.find((o) => o.id === selectedObjectId);
    const grp = groupMapRef.current.get(selectedObjectId);
    if (!grp || !obj || (obj.animation && obj.animation.preset !== 'none')) {
      tc.detach();
      return;
    }

    if (selectedPartIndex !== null) {
      const partMesh = grp.children.find((c) => c.userData.partIndex === selectedPartIndex);
      if (partMesh) {
        tc.attach(partMesh);
        return;
      }
    }
    tc.attach(grp);
  }, [selectedObjectId, selectedPartIndex, transformMode, objects]);

  // Sync World atmosphere, sky dome, clouds, and starfield
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(world.backgroundColor || '#000000');
      sceneRef.current.fog = new THREE.FogExp2(
        world.fogColor || world.backgroundColor || '#000000',
        world.fogDensity ?? 0.032,
      );
    }
    if (floorMatRef.current) {
      floorMatRef.current.color.set(world.groundColor || '#050505');
    }
    if (ambientLightRef.current) {
      ambientLightRef.current.intensity = world.ambientIntensity ?? 0.75;
    }
    if (keyLightRef.current) {
      keyLightRef.current.color.set(world.sunColor || '#ffffff');
      keyLightRef.current.intensity = world.sunIntensity ?? 1.85;
    }
    if (starsRef.current) {
      starsRef.current.visible = Boolean(world.stars);
    }
    if (skyDomeRef.current && skyUniformsRef.current) {
      skyDomeRef.current.visible = Boolean(world.skyEnabled);
      skyUniformsRef.current.topColor.value.set(world.skyTopColor || '#1d4ed8');
      skyUniformsRef.current.bottomColor.value.set(world.skyBottomColor || '#bae6fd');
    }
    if (cloudsGroupRef.current) {
      cloudsGroupRef.current.visible = Boolean(world.cloudsEnabled);
    }
  }, [world]);

  // Sync SceneObjects into Three.js groups
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const map = groupMapRef.current;
    const activeIds = new Set(objects.map((o) => o.id));

    targetsRef.current.clear();
    for (const obj of objects) {
      targetsRef.current.set(obj.id, obj);
    }

    for (const [id, grp] of map.entries()) {
      if (!activeIds.has(id)) {
        if (transformControlsRef.current?.object === grp) {
          transformControlsRef.current.detach();
        }
        scene.remove(grp);
        disposeGroup(grp);
        map.delete(id);
      }
    }

    for (const obj of objects) {
      const expectedSig = computeObjectSignature(obj);
      let grp = map.get(obj.id);
      const isRebuild = Boolean(grp && grp.userData.signature !== expectedSig);

      if (grp && isRebuild) {
        const prevPos = grp.position.clone();
        const prevRot = grp.rotation.clone();
        const prevScale = grp.scale.clone();
        if (transformControlsRef.current?.object === grp) {
          transformControlsRef.current.detach();
        }
        scene.remove(grp);
        disposeGroup(grp);
        grp = buildObject3D(obj);
        grp.position.copy(prevPos);
        grp.rotation.copy(prevRot);
        grp.scale.copy(prevScale);
        scene.add(grp);
        map.set(obj.id, grp);
      } else if (!grp) {
        grp = buildObject3D(obj);
        grp.position.set(obj.position.x, obj.position.y, obj.position.z);
        grp.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
        grp.scale.set(0.05, 0.05, 0.05);
        scene.add(grp);
        map.set(obj.id, grp);
      }

      grp.visible = obj.visible;
      const isSelected = obj.id === selectedObjectId;
      const isHovered = obj.id === hoveredObjectId;
      const isManipulating = isSelected && Boolean(activeManipulation);
      const hasParts = Boolean(obj.parts && obj.parts.length > 0);

      grp.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
          const isThisPartSelected =
            isSelected && selectedPartIndex !== null && child.userData.partIndex === selectedPartIndex;

          if (!hasParts) {
            child.material.color.set(obj.color || '#f4f4f5');
            child.material.metalness = obj.metalness ?? 0.3;
            child.material.roughness = obj.roughness ?? 0.28;
            const opacity = obj.opacity ?? 1;
            child.material.transparent = opacity < 1;
            child.material.opacity = opacity;
          }

          const baseEmissive = hasParts
            ? (child.userData.baseEmissive as string | null)
            : (obj.emissive ?? (child.userData.baseEmissive as string | null));
          const baseIntensity = hasParts
            ? ((child.userData.baseEmissiveIntensity as number) ?? 0)
            : (obj.emissiveIntensity ?? ((child.userData.baseEmissiveIntensity as number) ?? 0));

          if (baseEmissive && baseIntensity > 0) {
            child.material.emissive.set(baseEmissive);
            child.material.emissiveIntensity = baseIntensity + (isThisPartSelected ? 0.45 : 0);
          } else if (isThisPartSelected) {
            child.material.emissive.set(0xffffff);
            child.material.emissiveIntensity = 0.28;
          } else if (isManipulating) {
            child.material.emissive.set(0xffffff);
            child.material.emissiveIntensity = 0.18;
          } else if (isHovered && !isSelected) {
            child.material.emissive.set(0xffffff);
            child.material.emissiveIntensity = 0.12;
          } else {
            child.material.emissive.set(0x000000);
            child.material.emissiveIntensity = 0;
          }
        }
      });
    }
  }, [objects, selectedObjectId, selectedPartIndex, hoveredObjectId, activeManipulation]);

  // Real-time Gaze Raycasting into 3D scene
  useEffect(() => {
    if (!gazeEvent || !cameraRef.current || !rendererRef.current) return;
    const rect = rendererRef.current.domElement.getBoundingClientRect();
    const { x, y } = gazeEvent.targetPosition;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      onGazeRaycastObject?.(null);
      return;
    }

    const ndc = new THREE.Vector2(
      ((x - rect.left) / rect.width) * 2 - 1,
      -((y - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cameraRef.current);

    const hits = raycaster.intersectObjects(Array.from(groupMapRef.current.values()), true);
    if (hits.length > 0) {
      const hitId = (hits[0].object.userData.objectId as string) ?? null;
      onGazeRaycastObject?.(hitId);
    } else {
      onGazeRaycastObject?.(null);
    }

    const groundHit = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(groundPlaneRef.current, groundHit)) {
      useAppStore.getState().setGazeTargetPosition3D({
        x: groundHit.x,
        y: 0.75,
        z: groundHit.z,
      });
    }
  }, [gazeEvent, onGazeRaycastObject]);

  return <div ref={containerRef} className="relative w-full h-full select-none" />;
};
