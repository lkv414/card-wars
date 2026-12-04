import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useGame } from '../../store';
import { worldOfHero, worldOfInstance } from './layout';
import { sourceAnchorSlot } from './sourceAnchorRef';

interface AnchorPoint {
  hasWorld: boolean;
  x: number;
  y: number;
  z: number;
}

const NO_WORLD: AnchorPoint = { hasWorld: false, x: 0, y: 0, z: 0 };

/**
 * Projects the active prompt's 3D source card or hero stand into viewport CSS
 * pixels and updates `sourceAnchorSlot.el` directly via DOM ref transform.
 * Zero React state updates and zero object allocations inside `useFrame`.
 */
export function SourceAnchorBridge() {
  const view = useGame((s) => s.view);
  const targeting = useGame((s) => s.ui.targeting);
  const unfreezeMode = useGame((s) => s.ui.unfreezeMode);
  const handCollapsed = useGame((s) => s.ui.handCollapsed);
  const cameraMode = useGame((s) => s.ui.cameraMode);
  const cameraSnap = useGame((s) => s.ui.cameraSnap);
  const watchMode = useGame((s) => s.ui.watchMode);

  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);

  const scratchVec = useMemo(() => new THREE.Vector3(), []);
  const lastElRef = useRef<HTMLDivElement | null>(null);
  const lastPosRef = useRef<{ tx: number; ty: number; mode: string }>({
    tx: Number.NaN,
    ty: Number.NaN,
    mode: '',
  });

  const anchorPoint = useMemo<AnchorPoint>(() => {
    if (!view) return NO_WORLD;

    if (view.pending) {
      if (view.pending.player !== view.me) return NO_WORLD;
      if (view.pending.instanceId) {
        const pos = worldOfInstance(view, view.pending.instanceId);
        return pos ? { hasWorld: true, x: pos[0], y: pos[1], z: pos[2] } : NO_WORLD;
      }
      if (!view.pending.cardId) {
        const heroPos = worldOfHero(view, view.me);
        return heroPos ? { hasWorld: true, x: heroPos[0], y: 108, z: heroPos[2] } : NO_WORLD;
      }
      return NO_WORLD;
    }

    if (targeting && targeting.mode === 'active') {
      if (targeting.sourceInstanceId) {
        const pos = worldOfInstance(view, targeting.sourceInstanceId);
        return pos ? { hasWorld: true, x: pos[0], y: pos[1], z: pos[2] } : NO_WORLD;
      }
      if (targeting.base?.type === 'hero_ability') {
        const heroPos = worldOfHero(view, view.me);
        return heroPos ? { hasWorld: true, x: heroPos[0], y: 108, z: heroPos[2] } : NO_WORLD;
      }
      return NO_WORLD;
    }

    if (unfreezeMode) {
      return NO_WORLD;
    }

    return NO_WORLD;
  }, [view, targeting, unfreezeMode]);

  const anchorPointRef = useRef<AnchorPoint>(anchorPoint);
  anchorPointRef.current = anchorPoint;

  const stateRef = useRef({
    vw: size.width,
    vh: size.height,
    handVisible: false,
  });
  stateRef.current.vw = size.width;
  stateRef.current.vh = size.height;
  stateRef.current.handVisible = Boolean(
    view && view.status === 'running' && view.myHand.length > 0 && !handCollapsed,
  );

  const updatePositionRef = useRef<() => void>(() => {});
  updatePositionRef.current = () => {
    const el = sourceAnchorSlot.el;
    if (!el) return;

    if (lastElRef.current !== el) {
      lastElRef.current = el;
      lastPosRef.current.tx = Number.NaN;
      lastPosRef.current.ty = Number.NaN;
      lastPosRef.current.mode = '';
    }

    const { vw: rawVw, vh: rawVh, handVisible } = stateRef.current;
    const vw = Math.max(1, rawVw);
    const vh = Math.max(1, rawVh);
    const w = el.offsetWidth || 280;
    const h = el.offsetHeight || 88;

    const isMobile = vw <= 768;
    const bottomClearance = isMobile ? (handVisible ? 120 : 72) : (handVisible ? 112 : 52);
    const marginX = 12;
    const marginTop = 12;
    const maxTx = Math.max(marginX, vw - w - marginX);
    const fallbackTx = Math.round(Math.min(maxTx, Math.max(marginX, (vw - w) / 2)));
    const fallbackTy = Math.round(Math.max(marginTop, vh - bottomClearance - h));

    let tx = fallbackTx;
    let ty = fallbackTy;
    let mode: 'source' | 'fallback' = 'fallback';

    const target = anchorPointRef.current;
    if (target.hasWorld) {
      scratchVec.set(target.x, target.y, target.z);
      scratchVec.project(camera);
      if (
        scratchVec.z >= -1 &&
        scratchVec.z <= 1 &&
        Number.isFinite(scratchVec.x) &&
        Number.isFinite(scratchVec.y)
      ) {
        const px = (scratchVec.x * 0.5 + 0.5) * vw;
        const py = (-scratchVec.y * 0.5 + 0.5) * vh;

        if (px >= marginX && px <= vw - marginX && py >= marginTop && py <= vh - bottomClearance) {
          tx = Math.round(Math.min(maxTx, Math.max(marginX, px - w / 2)));
          ty = py - 18 - h >= marginTop ? Math.round(py - 18 - h) : Math.round(py + 20);
          if (ty > fallbackTy) ty = fallbackTy;
          if (ty < marginTop) ty = marginTop;
          mode = 'source';
        }
      }
    }

    const last = lastPosRef.current;
    if (last.tx !== tx || last.ty !== ty) {
      last.tx = tx;
      last.ty = ty;
      el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    }
    if (last.mode !== mode) {
      last.mode = mode;
      el.dataset.anchorMode = mode;
    }
  };

  useLayoutEffect(() => {
    updatePositionRef.current();
    invalidate();
  }, [
    view,
    targeting,
    unfreezeMode,
    handCollapsed,
    cameraMode,
    cameraSnap,
    watchMode,
    size.width,
    size.height,
    invalidate,
  ]);

  useEffect(() => {
    const onAnchorUpdate = () => updatePositionRef.current();
    window.addEventListener('cw-anchor-update', onAnchorUpdate);
    return () => window.removeEventListener('cw-anchor-update', onAnchorUpdate);
  }, []);

  useFrame(() => {
    updatePositionRef.current();
  });

  return null;
}
