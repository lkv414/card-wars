import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { PlayerView } from '@card-wars/protocol';
import {
  calculateLaneCloseUpPose,
  classifySwipe,
  easeInOutCubic,
  getNextPlayerId,
  interpolateCameraPose,
  isCombatSnap,
  isTopSnap,
  parseSnapTarget,
  resolveTargetPlayer,
} from '../../../../game/scene/cameraSnap';
import { boardTransform } from '../../../../game/scene/layout';
import { stepCameraTrauma } from '../../../../game/scene/cameraTrauma';
import { useMatchUiStore } from '../../../stores';

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Custom R3F CameraRig (no `@react-three/drei`) synced with `useMatchUiStore`,
 * `cameraSnap.ts`, `cameraTrauma.ts`, and `frameloop="demand"`.
 */
export function CameraRigV4({
  view,
  cardPointerGuardRef,
  onToggleHand,
  bottomInsetPx = 0,
}: {
  view: PlayerView;
  cardPointerGuardRef: React.MutableRefObject<number>;
  onToggleHand: () => void;
  bottomInsetPx?: number;
}) {
  const { camera, gl, size, invalidate } = useThree();
  const cameraMode = useMatchUiStore((s) => s.cameraMode);
  const cameraSnap = useMatchUiStore((s) => s.cameraSnap);
  const laneCloseUp = useMatchUiStore((s) => s.laneCloseUp);
  const setCameraSnap = useMatchUiStore((s) => s.setCameraSnap);

  const curAngleRef = useRef<number>(0);
  const targetAngleRef = useRef<number>(0);
  const curURef = useRef<number>(0);
  const targetURef = useRef<number>(0);
  const curCombatRef = useRef<number>(0);
  const targetCombatRef = useRef<number>(0);
  const zoomRef = useRef<number>(1);
  const curZoomRef = useRef<number>(1);
  const laneBlendRef = useRef<number>(0);
  const curInsetRef = useRef<number>(bottomInsetPx);
  const lastViewOffsetRef = useRef<number>(-1);
  const initializedRef = useRef<boolean>(false);

  useEffect(() => {
    invalidate();
  }, [bottomInsetPx, invalidate]);

  useEffect(() => {
    return () => {
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.clearViewOffset();
        camera.updateProjectionMatrix();
      }
    };
  }, [camera]);

  const viewRef = useRef(view);
  viewRef.current = view;

  const snapRef = useRef(cameraSnap);
  snapRef.current = cameraSnap;

  // Update target pose when snap/mode/active player changes.
  useEffect(() => {
    const targetPid = resolveTargetPlayer(view, cameraMode, cameraSnap, false);
    const t = boardTransform(view, targetPid);
    targetAngleRef.current = t?.rotation ?? 0;
    const isTop = isTopSnap(cameraSnap, cameraMode);
    const isCombat = isCombatSnap(cameraSnap);
    targetURef.current = isTop || isCombat ? 1 : 0;
    targetCombatRef.current = isCombat ? 1 : 0;
    if (!initializedRef.current) {
      curAngleRef.current = targetAngleRef.current;
      curURef.current = targetURef.current;
      curCombatRef.current = targetCombatRef.current;
      initializedRef.current = true;
    }
    invalidate();
  }, [cameraMode, cameraSnap, invalidate, view]);

  // Wheel zoom + background swipe gestures
  useEffect(() => {
    const dom = gl.domElement;
    let startX = 0;
    let startY = 0;
    let dragging = false;

    const onWheel = (e: WheelEvent) => {
      zoomRef.current = Math.max(0.65, Math.min(1.6, zoomRef.current + e.deltaY * 0.0008));
      invalidate();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (performance.now() - cardPointerGuardRef.current < 80) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (performance.now() - cardPointerGuardRef.current < 160) return;
      const dir = classifySwipe(e.clientX - startX, e.clientY - startY, 54);
      if (!dir) return;

      const curView = viewRef.current;
      const parsed = parseSnapTarget(snapRef.current);
      if (dir === 'down') {
        if (parsed.layer === 'player' || parsed.layer === 'follow' || parsed.layer === 'opponents') {
          setCameraSnap('combat');
        } else if (parsed.layer === 'combat') {
          setCameraSnap('top');
        }
      } else if (dir === 'up') {
        if (parsed.layer === 'top') setCameraSnap('combat');
        else if (parsed.layer === 'combat') setCameraSnap('self');
      } else {
        const curPid = resolveTargetPlayer(curView, useMatchUiStore.getState().cameraMode, snapRef.current);
        const nextPid = getNextPlayerId(curView, curPid, dir === 'left' ? 'next' : 'prev');
        setCameraSnap(nextPid === curView.me ? 'self' : `player_${nextPid}`);
      }
    };

    dom.addEventListener('wheel', onWheel, { passive: true });
    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [cardPointerGuardRef, gl.domElement, invalidate, setCameraSnap]);

  // Keyboard shortcuts (WASD, Space home, F follow, H hand toggle)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const key = e.key.toLowerCase();
      const curView = viewRef.current;
      const parsed = parseSnapTarget(snapRef.current);
      if (key === ' ') {
        e.preventDefault();
        zoomRef.current = 1;
        setCameraSnap('self');
      } else if (key === 'f') {
        setCameraSnap('follow');
      } else if (key === 'h') {
        onToggleHand();
      } else if (key === 'w') {
        setCameraSnap(parsed.layer === 'combat' ? 'top' : 'combat');
      } else if (key === 's') {
        setCameraSnap(parsed.layer === 'top' ? 'combat' : 'self');
      } else if (key === 'a' || key === 'd') {
        const curPid = resolveTargetPlayer(curView, useMatchUiStore.getState().cameraMode, snapRef.current);
        const nextPid = getNextPlayerId(curView, curPid, key === 'd' ? 'next' : 'prev');
        setCameraSnap(nextPid === curView.me ? 'self' : `player_${nextPid}`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onToggleHand, setCameraSnap]);

  const _tmpPos = useRef(new THREE.Vector3());
  const _tmpLook = useRef(new THREE.Vector3());
  const _tmpUp = useRef(new THREE.Vector3());

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.08);
    const k = 1 - Math.exp(-8.5 * dt);

    const angDiff = shortestAngleDiff(curAngleRef.current, targetAngleRef.current);
    const uDiff = targetURef.current - curURef.current;
    const cDiff = targetCombatRef.current - curCombatRef.current;
    const zDiff = zoomRef.current - curZoomRef.current;
    const targetLaneBlend = laneCloseUp ? 1 : 0;
    const lDiff = targetLaneBlend - laneBlendRef.current;
    const insetDiff = bottomInsetPx - curInsetRef.current;

    curAngleRef.current += angDiff * k;
    curURef.current += uDiff * k;
    curCombatRef.current += cDiff * k;
    curZoomRef.current += zDiff * k;
    laneBlendRef.current += lDiff * k;
    curInsetRef.current += insetDiff * k;

    const inset = curInsetRef.current;
    const effectiveHeight = Math.max(240, size.height - inset);
    const aspect = size.width / effectiveHeight;
    const fitPullBack = size.height / Math.max(260, size.height - inset * 0.72);
    const pose = interpolateCameraPose(
      viewRef.current,
      curAngleRef.current,
      easeInOutCubic(Math.max(0, Math.min(1, curURef.current))),
      aspect,
      curZoomRef.current * fitPullBack,
      curCombatRef.current,
    );

    _tmpPos.current.copy(pose.position);
    _tmpLook.current.copy(pose.lookAt);
    _tmpUp.current.copy(pose.up);

    if (laneCloseUp && laneBlendRef.current > 0.005) {
      const lp = calculateLaneCloseUpPose(viewRef.current, laneCloseUp.playerId, laneCloseUp.zone, aspect);
      const b = easeInOutCubic(laneBlendRef.current);
      _tmpPos.current.lerp(lp.position, b);
      _tmpLook.current.lerp(lp.lookAt, b);
      _tmpUp.current.lerp(lp.up, b).normalize();
    }

    const shake = stepCameraTrauma(dt, state.clock.elapsedTime);
    const hasShake = Math.abs(shake.x) + Math.abs(shake.y) + Math.abs(shake.z) > 0.01;

    camera.position.set(_tmpPos.current.x + shake.x, _tmpPos.current.y + shake.y, _tmpPos.current.z + shake.z);
    camera.up.copy(_tmpUp.current);
    camera.lookAt(_tmpLook.current);
    if (camera instanceof THREE.PerspectiveCamera) {
      let needsProjUpdate = false;
      if (Math.abs(camera.fov - pose.fov) > 0.05) {
        camera.fov = pose.fov;
        needsProjUpdate = true;
      }
      if (Math.abs(inset - lastViewOffsetRef.current) > 0.25) {
        lastViewOffsetRef.current = inset;
        if (inset >= 0.5 && size.width > 0 && size.height > 0) {
          camera.setViewOffset(size.width, size.height, 0, inset / 2, size.width, size.height);
        } else {
          camera.clearViewOffset();
        }
        needsProjUpdate = true;
      }
      if (needsProjUpdate) camera.updateProjectionMatrix();
    }

    const moving =
      Math.abs(angDiff) > 0.001 ||
      Math.abs(uDiff) > 0.001 ||
      Math.abs(cDiff) > 0.001 ||
      Math.abs(zDiff) > 0.001 ||
      Math.abs(lDiff) > 0.002 ||
      Math.abs(insetDiff) > 0.25 ||
      hasShake;
    if (moving) invalidate();
  });

  return null;
}
