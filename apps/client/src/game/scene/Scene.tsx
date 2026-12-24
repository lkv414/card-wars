import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useQuality } from '../../quality';
import {
  cycleCameraPlayer,
  isRecentCardPointerDown,
  setCameraMode,
  setUi,
  showError,
  showHint,
  snapCameraCombat,
  snapCameraPlayer,
  snapCameraTop,
  toggleHandCollapsed,
  toggleWatchMode,
  useGame,
} from '../../store';
import { cameraTurnEase, playmatSizeFor } from './layout';
import { PlayerBoard } from './PlayerBoard';
import { Hand } from './Hand';
import { AnimDriver, AnimLayer, hasActiveAnims } from './AnimLayer';
import { CombatForecastLayer } from './CombatForecast';
import { disposeTableTextures, TableMesh } from './TableMesh';
import { disposeRibbonTextures } from './StatusRibbon';
import { BackdropManager } from './BackdropManager';
import { disposeAllTextures, subscribeImageLoads } from './textures';
import { SourceAnchorBridge } from './SourceAnchorBridge';
import {
  calculateCameraAnchor,
  calculateLaneCloseUpPose,
  classifySwipe,
  easeInOutCubic,
  interpolateCameraPose,
  isCombatSnap,
  isTopSnap,
  resolveTargetPlayer,
} from './cameraSnap';
import { getCameraTrauma, stepCameraTrauma } from './cameraTrauma';

const CAMERA_TRANSITION_MS = 680;
const LANE_CLOSEUP_MS = 420;
const FFA_REANCHOR_MS = 580;
const MIN_ZOOM_SCALE = 0.55; // zoom in up to ~1.8x closer
const MAX_ZOOM_SCALE = 1.65; // zoom out up to 1.65x further

/**
 * 3D-сцена — декларативная функция снапшота (docs/UI-3D.md): сцена строится из
 * view, анимации-призраки проигрываются поверх. Рендер по требованию:
 * когда ничего не происходит, кадры не рисуются.
 */
export function Scene() {
  const view = useGame((s) => s.view);
  const quality = useQuality((s) => s.quality);
  if (!view) return null;

  return (
    <Canvas
      shadows={quality === 'high' ? 'percentage' : false}
      dpr={quality === 'high' ? [1, 1.5] : 1}
      frameloop="demand"
      camera={{ position: [0, 540, 620], fov: 43, near: 20, far: 4500 }}
      gl={{
        antialias: quality === 'high',
        powerPreference: 'high-performance',
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.06,
      }}
      onCreated={({ gl, invalidate }) => {
        const canvas = gl.domElement;
        canvas.addEventListener('webglcontextlost', (e) => {
          e.preventDefault();
          showError('Потерян контекст WebGL, восстанавливаем сцену...');
        });
        canvas.addEventListener('webglcontextrestored', () => {
          invalidate();
        });
      }}
      onPointerMissed={() => {
        const ui = useGame.getState().ui;
        if (ui.selectedHand || ui.hoveredHand) {
          setUi({ selectedHand: null, hoveredHand: null });
        }
      }}
    >
      {quality === 'high' ? <BackdropManager /> : <color attach="background" args={['#050706']} />}
      <CameraRig />
      <SceneContent />
      <LoopController />
      <ImageLoadTicker />
    </Canvas>
  );
}

/** Догрузка сканов карт асинхронна — каждый завершившийся груз перерисовывает кадр. */
function ImageLoadTicker() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => subscribeImageLoads(() => invalidate()), [invalidate]);
  return null;
}

function SceneContent() {
  const view = useGame((s) => s.view);
  const quality = useQuality((s) => s.quality);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const spotRef = useRef<THREE.SpotLight>(null);
  const ambientRef = useRef<THREE.AmbientLight>(null);

  // Dev-помощник для настройки света прямо из консоли Chrome DevTools
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const win = window as unknown as Record<string, unknown>;
    win.__cwScene = scene;
    win.__cwCam = camera;
    win.__cwGl = gl;
    win.__cwSpot = spotRef.current;
    win.__cwAmbient = ambientRef.current;
    win.__cwSetLight = (opts: {
      intensity?: number;
      ambient?: number;
      angle?: number;
      penumbra?: number;
      decay?: number;
      y?: number;
    }) => {
      if (spotRef.current) {
        if (opts.intensity !== undefined) spotRef.current.intensity = opts.intensity;
        if (opts.angle !== undefined) spotRef.current.angle = opts.angle;
        if (opts.penumbra !== undefined) spotRef.current.penumbra = opts.penumbra;
        if (opts.decay !== undefined) spotRef.current.decay = opts.decay;
        if (opts.y !== undefined) spotRef.current.position.y = opts.y;
      }
      if (ambientRef.current && opts.ambient !== undefined) {
        ambientRef.current.intensity = opts.ambient;
      }
      invalidate();
      return {
        intensity: spotRef.current?.intensity,
        ambient: ambientRef.current?.intensity,
        angle: spotRef.current?.angle,
        penumbra: spotRef.current?.penumbra,
        decay: spotRef.current?.decay,
        y: spotRef.current?.position.y,
      };
    };
    return () => {
      delete win.__cwScene;
      delete win.__cwCam;
      delete win.__cwGl;
      delete win.__cwSpot;
      delete win.__cwAmbient;
      delete win.__cwSetLight;
    };
  }, [scene, camera, gl, invalidate]);

  // Очистка всех текстур WebGL при выходе из матча (docs/UI-3D.md, threejs-textures)
  useEffect(() => {
    return () => {
      disposeAllTextures();
      disposeTableTextures();
      disposeRibbonTextures();
    };
  }, []);

  if (!view) return null;
  // Мой ряд рисуется последним, чтобы быть поверх соседних досок.
  const order = [...view.order].sort((a, b) => (a === view.me ? 1 : b === view.me ? -1 : 0));
  const matSize = playmatSizeFor(view);
  const spotAngle = Math.atan2(matSize * 0.58, 1150);

  return (
    <>
      <fog attach="fog" args={['#050706', 1750, 3100]} />
      <ambientLight ref={ambientRef} intensity={0.7} />
      <directionalLight position={[-650, 520, -480]} intensity={0.45} color="#dbeafe" />
      {/* Единственный яркий прожектор строго по центру ковра; всё за ковром уходит в темноту */}
      <spotLight
        ref={spotRef}
        position={[0, 1150, 0]}
        intensity={4.5}
        distance={0}
        decay={0}
        angle={spotAngle}
        penumbra={0.55}
        color="#fff8e8"
        castShadow={quality === 'high'}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-near={400}
        shadow-camera-far={1800}
        shadow-bias={-0.0005}
      />
      <TableMesh />

      {order.map((pid) => (
        <PlayerBoard key={pid} view={view} pid={pid} isMe={pid === view.me} />
      ))}

      <Hand view={view} />
      <CombatForecastLayer view={view} />
      <AnimDriver />
      <AnimLayer />
      <SourceAnchorBridge />
    </>
  );
}

/**
 * Smart Camera Snap Point & Swipe Navigation System:
 * - Snap Points:
 *   * `top`: center of table looking straight down, orientation aligned with active/selected player.
 *   * `player_<pid>`: perspective view from that player's side facing the table center.
 * - Modes:
 *   * `follow`: transitions to active player on turn change (or re-orients top-down).
 *   * `manual`: stays locked to the chosen snap point ('top', specific player, etc.).
 * - Gesture & Swipe Navigation:
 *   * Swipe DOWN: transition to top-down view.
 *   * Swipe UP: transition back to perspective view.
 *   * Swipe LEFT / RIGHT: cycle to next / previous player around table.
 * - Keyboard: Arrow keys, WASD, Space (me), F (toggle follow).
 * - Wheel: zoom in / out with demand invalidation.
 */
function CameraRig() {
  const view = useGame((s) => s.view);
  const cameraMode = useGame((s) => s.ui.cameraMode);
  const cameraSnap = useGame((s) => s.ui.cameraSnap);
  const watchMode = useGame((s) => s.ui.watchMode);
  const laneCloseUp = useGame((s) => s.ui.laneCloseUp);
  const { camera, gl, size, invalidate } = useThree();

  const currentAngleRef = useRef<number | null>(null);
  const currentURef = useRef<number>(0); // 0 = perspective, 1 = top
  const currentCRef = useRef<number>(0); // 0 = normal, 1 = combat-lands focus
  const zoomScaleRef = useRef<number>(1);
  const lastTargetKeyRef = useRef<string | null>(null);
  const prevAliveCountRef = useRef<number | null>(null);
  const prevCloseUpKeyRef = useRef<string | null>(null);
  const gestureRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    pointerId: number;
    triggered: boolean;
  } | null>(null);

  const animRef = useRef<{
    fromAngle: number;
    deltaAngle: number;
    fromU: number;
    deltaU: number;
    fromC: number;
    deltaC: number;
    startAt: number;
    durationMs: number;
  } | null>(null);

  // Pre-allocated scratch vectors for smooth Lane Close-Up & FFA 4->3->2 pose transitions (zero per-frame allocs)
  const poseVecs = useMemo(
    () => ({
      fromPos: new THREE.Vector3(),
      fromLook: new THREE.Vector3(),
      fromUp: new THREE.Vector3(0, 1, 0),
      toPos: new THREE.Vector3(),
      toLook: new THREE.Vector3(),
      toUp: new THREE.Vector3(0, 1, 0),
      curPos: new THREE.Vector3(0, 540, 620),
      curLook: new THREE.Vector3(),
      curUp: new THREE.Vector3(0, 1, 0),
    }),
    [],
  );
  const curFovRef = useRef<number>(43);
  const poseAnimRef = useRef<{
    active: boolean;
    startAt: number;
    durationMs: number;
    fromFov: number;
    toFov: number;
  }>({ active: false, startAt: 0, durationMs: LANE_CLOSEUP_MS, fromFov: 43, toFov: 43 });

  const applyVectorsToCamera = (
    pos: THREE.Vector3,
    lookAt: THREE.Vector3,
    up: THREE.Vector3,
    fov: number,
  ) => {
    const aspect = size.width / Math.max(1, size.height);
    camera.position.copy(pos);
    camera.up.copy(up);
    camera.lookAt(lookAt);
    camera.updateMatrixWorld();

    if (camera instanceof THREE.PerspectiveCamera) {
      if (Math.abs(camera.fov - fov) > 1e-3 || Math.abs(camera.aspect - aspect) > 1e-4) {
        camera.fov = fov;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    }
  };

  const applyCameraPose = (angle: number, u: number, c: number = currentCRef.current) => {
    if (!view) return;
    const aspect = size.width / Math.max(1, size.height);
    const pose = interpolateCameraPose(view, angle, u, aspect, zoomScaleRef.current, c);
    poseVecs.curPos.copy(pose.position);
    poseVecs.curLook.copy(pose.lookAt);
    poseVecs.curUp.copy(pose.up);
    curFovRef.current = pose.fov;
    applyVectorsToCamera(pose.position, pose.lookAt, pose.up, pose.fov);
  };

  const handleSwipeGesture = (direction: 'down' | 'up' | 'left' | 'right') => {
    const v = useGame.getState().view;
    if (!v) return;
    const snap = useGame.getState().ui.cameraSnap;
    const mode = useGame.getState().ui.cameraMode;
    const isTop = isTopSnap(snap, mode);
    const isCombat = isCombatSnap(snap);
    const targetPid = resolveTargetPlayer(v, mode, snap, useGame.getState().ui.watchMode);

    if (direction === 'up') {
      // Жест снизу вверх: спускаемся ближе к землям боя (top -> perspective -> combat)
      if (isTop) {
        snapCameraPlayer(targetPid);
      } else if (!isCombat) {
        snapCameraCombat(targetPid);
      }
    } else if (direction === 'down') {
      // Жест сверху вниз: поднимаемся выше над столом (combat -> perspective -> top)
      if (isCombat) {
        snapCameraPlayer(targetPid);
      } else if (!isTop) {
        snapCameraTop(targetPid);
      }
    } else if (direction === 'right') {
      // Swipe left-to-right (dx > 0): user pulls in the player on the left
      cycleCameraPlayer('next');
    } else if (direction === 'left') {
      // Swipe right-to-left (dx < 0): user pulls in the player on the right
      cycleCameraPlayer('prev');
    }
  };

  // Pointer swipe / drag gestures and mouse wheel zoom
  useEffect(() => {
    const dom = gl.domElement;

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (isRecentCardPointerDown()) return;
      const ui = useGame.getState().ui;
      if (ui.dragging !== null || ui.holdingFloop !== null || ui.laneCloseUp !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;

      const rect = dom.getBoundingClientRect();
      const relativeY = (e.clientY - rect.top) / Math.max(1, rect.height);
      // Мертвая зона: в нижних 30% экрана (рука, колода, сброс, герой) свайпы камеры отключены
      if (relativeY > 0.70) return;

      gestureRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        pointerId: e.pointerId,
        triggered: false,
      };
      try {
        dom.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.triggered) return;
      if (e.pointerId !== gesture.pointerId) return;

      const ui = useGame.getState().ui;
      if (ui.dragging !== null || ui.holdingFloop !== null) {
        gestureRef.current = null;
        return;
      }

      const dx = e.clientX - gesture.startX;
      const dy = e.clientY - gesture.startY;
      const swipe = classifySwipe(dx, dy, 32);
      if (swipe) {
        gesture.triggered = true;
        handleSwipeGesture(swipe);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const gesture = gestureRef.current;
      if (gesture && e.pointerId === gesture.pointerId) {
        try {
          dom.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (!gesture.triggered) {
          const dx = e.clientX - gesture.startX;
          const dy = e.clientY - gesture.startY;
          const dt = performance.now() - gesture.startTime;
          const minDistance = dt < 450 ? 24 : 32;
          const swipe = classifySwipe(dx, dy, minDistance);
          if (swipe) {
            handleSwipeGesture(swipe);
          }
        }
      }
      gestureRef.current = null;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (useGame.getState().ui.laneCloseUp !== null) return;
      zoomScaleRef.current = Math.max(
        MIN_ZOOM_SCALE,
        Math.min(MAX_ZOOM_SCALE, zoomScaleRef.current * Math.exp(e.deltaY * 0.0011)),
      );
      if (currentAngleRef.current !== null && !poseAnimRef.current.active) {
        applyCameraPose(currentAngleRef.current, currentURef.current);
      }
      invalidate();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const targetTag = (document.activeElement?.tagName || '').toUpperCase();
      if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') return;
      if (document.querySelector('dialog[open]')) return;
      if (useGame.getState().ui.laneCloseUp !== null) return;

      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        handleSwipeGesture('down');
      } else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        handleSwipeGesture('up');
      } else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        cycleCameraPlayer('next');
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        cycleCameraPlayer('prev');
      } else if (e.key === 'f' || e.key === 'F') {
        const st = useGame.getState();
        const cur = st.ui.cameraMode;
        if (cur === 'follow') {
          const v = st.view;
          if (v) {
            const targetPid = resolveTargetPlayer(v, cur, st.ui.cameraSnap, st.ui.watchMode);
            if (isTopSnap(st.ui.cameraSnap, cur)) {
              setUi({ cameraMode: 'manual', cameraSnap: `top_${targetPid}`, watchMode: false });
            } else if (isCombatSnap(st.ui.cameraSnap)) {
              setUi({ cameraMode: 'manual', cameraSnap: `combat_${targetPid}`, watchMode: false });
            } else {
              setUi({
                cameraMode: 'manual',
                cameraSnap: targetPid === v.me ? 'self' : `player_${targetPid}`,
                watchMode: false,
              });
            }
          } else {
            setCameraMode('manual');
          }
          showHint('Камера зафиксирована (F — следить за ходом)');
        } else {
          setCameraMode('follow');
          showHint('Камера следует за активным игроком');
        }
      } else if (e.key === 'h' || e.key === 'H') {
        toggleHandCollapsed();
      } else if (e.key === 'v' || e.key === 'V') {
        toggleWatchMode();
      } else if (e.key === ' ') {
        e.preventDefault();
        const v = useGame.getState().view;
        if (v) snapCameraPlayer(v.me);
      }
    };

    dom.addEventListener('contextmenu', onContextMenu);
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      dom.removeEventListener('contextmenu', onContextMenu);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [gl, size.width, size.height, invalidate]);

  // Synchronize target camera anchor (including Lane Close-Up & FFA 4->3->2 smooth re-anchor)
  useEffect(() => {
    if (!view) return;
    const aspect = size.width / Math.max(1, size.height);
    const aliveCount = view.order.filter((id) => !view.players[id]?.eliminated).length;
    const closeUpKey = laneCloseUp ? `${laneCloseUp.playerId}:${laneCloseUp.zone}` : null;

    // 1. Handle Lane Close-Up activation, target change, or restoration
    if (prevCloseUpKeyRef.current !== closeUpKey) {
      prevCloseUpKeyRef.current = closeUpKey;
      animRef.current = null;
      if (currentAngleRef.current === null) {
        const initTarget = resolveTargetPlayer(view, cameraMode, cameraSnap, watchMode);
        const initIsCombat = isCombatSnap(cameraSnap);
        const initIsTop = isTopSnap(cameraSnap, cameraMode) || initIsCombat;
        const initC = initIsCombat ? 1 : 0;
        const initAnchor = calculateCameraAnchor(view, initTarget, initIsTop, aspect, zoomScaleRef.current);
        currentAngleRef.current = initAnchor.angle;
        currentURef.current = initAnchor.u;
        currentCRef.current = initC;
        applyCameraPose(initAnchor.angle, initAnchor.u, initC);
      }

      poseVecs.fromPos.copy(poseVecs.curPos);
      poseVecs.fromLook.copy(poseVecs.curLook);
      poseVecs.fromUp.copy(poseVecs.curUp);
      const fromFov = curFovRef.current;

      if (laneCloseUp) {
        const lanePose = calculateLaneCloseUpPose(view, laneCloseUp.playerId, laneCloseUp.zone, aspect);
        poseVecs.toPos.copy(lanePose.position);
        poseVecs.toLook.copy(lanePose.lookAt);
        poseVecs.toUp.copy(lanePose.up);
        poseAnimRef.current = {
          active: true,
          startAt: performance.now(),
          durationMs: LANE_CLOSEUP_MS,
          fromFov,
          toFov: lanePose.fov,
        };
      } else {
        const targetPid = resolveTargetPlayer(view, cameraMode, cameraSnap, watchMode);
        const isCombat = isCombatSnap(cameraSnap);
        const isTop = isTopSnap(cameraSnap, cameraMode) || isCombat;
        const targetC = isCombat ? 1 : 0;
        const anchor = calculateCameraAnchor(view, targetPid, isTop, aspect, zoomScaleRef.current);
        currentAngleRef.current = anchor.angle;
        currentURef.current = anchor.u;
        currentCRef.current = targetC;
        lastTargetKeyRef.current = `${aliveCount}|${targetPid}|${isCombat ? 'combat' : isTop ? 'top' : 'persp'}|${cameraMode}|${watchMode ? 'watch' : ''}`;
        const normalPose = interpolateCameraPose(view, anchor.angle, anchor.u, aspect, zoomScaleRef.current, targetC);
        poseVecs.toPos.copy(normalPose.position);
        poseVecs.toLook.copy(normalPose.lookAt);
        poseVecs.toUp.copy(normalPose.up);
        poseAnimRef.current = {
          active: true,
          startAt: performance.now(),
          durationMs: LANE_CLOSEUP_MS,
          fromFov,
          toFov: normalPose.fov,
        };
      }
      prevAliveCountRef.current = aliveCount;
      invalidate();
      return;
    }

    // While zoomed into a single lane, keep framing updated on viewport resize without jumping back to table orbit
    if (laneCloseUp) {
      if (!poseAnimRef.current.active) {
        const lanePose = calculateLaneCloseUpPose(view, laneCloseUp.playerId, laneCloseUp.zone, aspect);
        poseVecs.curPos.copy(lanePose.position);
        poseVecs.curLook.copy(lanePose.lookAt);
        poseVecs.curUp.copy(lanePose.up);
        curFovRef.current = lanePose.fov;
        applyVectorsToCamera(lanePose.position, lanePose.lookAt, lanePose.up, lanePose.fov);
        invalidate();
      }
      return;
    }

    const watch = watchMode;
    const targetPid = resolveTargetPlayer(view, cameraMode, cameraSnap, watch);
    const isCombat = isCombatSnap(cameraSnap);
    const isTop = isTopSnap(cameraSnap, cameraMode) || isCombat;
    const targetC = isCombat ? 1 : 0;
    const anchor = calculateCameraAnchor(view, targetPid, isTop, aspect, zoomScaleRef.current);
    const targetKey = `${aliveCount}|${targetPid}|${isCombat ? 'combat' : isTop ? 'top' : 'persp'}|${cameraMode}|${watch ? 'watch' : ''}`;

    if (currentAngleRef.current === null) {
      currentAngleRef.current = anchor.angle;
      currentURef.current = anchor.u;
      currentCRef.current = targetC;
      lastTargetKeyRef.current = targetKey;
      prevAliveCountRef.current = aliveCount;
      applyCameraPose(anchor.angle, anchor.u, targetC);
      invalidate();
      return;
    }

    // 2. Smoothly re-anchor camera when FFA alive player count changes (4->3 or 3->2)
    if (prevAliveCountRef.current !== null && prevAliveCountRef.current !== aliveCount) {
      prevAliveCountRef.current = aliveCount;
      lastTargetKeyRef.current = targetKey;
      animRef.current = null;
      poseVecs.fromPos.copy(poseVecs.curPos);
      poseVecs.fromLook.copy(poseVecs.curLook);
      poseVecs.fromUp.copy(poseVecs.curUp);
      const fromFov = curFovRef.current;

      currentAngleRef.current = anchor.angle;
      currentURef.current = anchor.u;
      currentCRef.current = targetC;
      const nextPose = interpolateCameraPose(view, anchor.angle, anchor.u, aspect, zoomScaleRef.current, targetC);
      poseVecs.toPos.copy(nextPose.position);
      poseVecs.toLook.copy(nextPose.lookAt);
      poseVecs.toUp.copy(nextPose.up);
      poseAnimRef.current = {
        active: true,
        startAt: performance.now(),
        durationMs: FFA_REANCHOR_MS,
        fromFov,
        toFov: nextPose.fov,
      };
      invalidate();
      return;
    }
    prevAliveCountRef.current = aliveCount;

    if (lastTargetKeyRef.current !== targetKey) {
      lastTargetKeyRef.current = targetKey;
      const fromAngle = currentAngleRef.current;
      const fromU = currentURef.current;
      const fromC = currentCRef.current;

      let deltaAngle = Math.atan2(
        Math.sin(anchor.angle - fromAngle),
        Math.cos(anchor.angle - fromAngle),
      );
      if (Math.abs(Math.abs(deltaAngle) - Math.PI) < 0.02) {
        deltaAngle = Math.PI;
      }
      const deltaU = anchor.u - fromU;
      const deltaC = targetC - fromC;

      if (Math.abs(deltaAngle) > 0.015 || Math.abs(deltaU) > 0.015 || Math.abs(deltaC) > 0.015) {
        poseAnimRef.current.active = false;
        animRef.current = {
          fromAngle,
          deltaAngle,
          fromU,
          deltaU,
          fromC,
          deltaC,
          startAt: performance.now(),
          durationMs: CAMERA_TRANSITION_MS,
        };
        invalidate();
        return;
      }

      currentAngleRef.current = anchor.angle;
      currentURef.current = anchor.u;
      currentCRef.current = targetC;
      animRef.current = null;
    }

    if (!animRef.current && !poseAnimRef.current.active) {
      applyCameraPose(currentAngleRef.current, currentURef.current, currentCRef.current);
      invalidate();
    }
  }, [view, cameraMode, cameraSnap, watchMode, laneCloseUp, size.width, size.height, invalidate, poseVecs]);

  const wasShakingRef = useRef(false);

  // Interpolate camera pose frame by frame during transition & apply Camera Trauma
  useFrame((state, delta) => {
    if (!view) return;
    const poseAnim = poseAnimRef.current;
    if (poseAnim.active) {
      const elapsed = performance.now() - poseAnim.startAt;
      const t = Math.min(1, elapsed / poseAnim.durationMs);
      const e = easeInOutCubic(t);
      poseVecs.curPos.lerpVectors(poseVecs.fromPos, poseVecs.toPos, e);
      poseVecs.curLook.lerpVectors(poseVecs.fromLook, poseVecs.toLook, e);
      poseVecs.curUp.lerpVectors(poseVecs.fromUp, poseVecs.toUp, e).normalize();
      const fov = THREE.MathUtils.lerp(poseAnim.fromFov, poseAnim.toFov, e);
      curFovRef.current = fov;
      applyVectorsToCamera(poseVecs.curPos, poseVecs.curLook, poseVecs.curUp, fov);
      if (t >= 1) {
        poseAnim.active = false;
      }
      invalidate();
      return;
    }

    if (laneCloseUp) {
      return;
    }

    const anim = animRef.current;
    if (anim) {
      const elapsed = performance.now() - anim.startAt;
      const t = Math.min(1, elapsed / anim.durationMs);
      const isAngleOnly = Math.abs(anim.deltaU) < 0.02;
      const tAngle = isAngleOnly ? cameraTurnEase(t) : easeInOutCubic(t);
      const tU = easeInOutCubic(t);

      const angle = anim.fromAngle + anim.deltaAngle * tAngle;
      const u = anim.fromU + anim.deltaU * tU;
      const c = anim.fromC + anim.deltaC * tU;
      currentAngleRef.current = angle;
      currentURef.current = u;
      currentCRef.current = c;
      applyCameraPose(angle, u, c);

      if (t >= 1) {
        const aspect = size.width / Math.max(1, size.height);
        const targetPid = resolveTargetPlayer(view, cameraMode, cameraSnap, watchMode);
        const isCombat = isCombatSnap(cameraSnap);
        const isTop = isTopSnap(cameraSnap, cameraMode) || isCombat;
        const targetC = isCombat ? 1 : 0;
        const anchor = calculateCameraAnchor(view, targetPid, isTop, aspect, zoomScaleRef.current);
        currentAngleRef.current = anchor.angle;
        currentURef.current = anchor.u;
        currentCRef.current = targetC;
        animRef.current = null;
        applyCameraPose(anchor.angle, anchor.u, targetC);
      }
      invalidate();
    }

    // Camera Trauma / Screen Shake physics (Stage 2)
    if (getCameraTrauma() > 0) {
      wasShakingRef.current = true;
      if (!anim && currentAngleRef.current !== null) {
        applyCameraPose(currentAngleRef.current, currentURef.current);
      }
      const shake = stepCameraTrauma(delta, state.clock.getElapsedTime());
      camera.position.x += shake.x;
      camera.position.y += shake.y;
      camera.position.z += shake.z;
      camera.rotation.z += shake.roll;
      invalidate();
    } else if (wasShakingRef.current) {
      wasShakingRef.current = false;
      if (!anim && currentAngleRef.current !== null) {
        applyCameraPose(currentAngleRef.current, currentURef.current, currentCRef.current);
      }
      invalidate();
    }
  });

  return null;
}

/** demand-рендер: активен, пока есть активные анимации, зажатие флюпа или сотрясение стола. */
function LoopController() {
  useFrame(({ invalidate }) => {
    const ui = useGame.getState().ui;
    const busy =
      hasActiveAnims() ||
      ui.tomatoFlights.length > 0 ||
      ui.holdingFloop !== null ||
      getCameraTrauma() > 0;
    if (busy) invalidate();
  });
  return null;
}
