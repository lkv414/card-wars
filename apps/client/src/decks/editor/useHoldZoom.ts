import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { computeBoundedZoomScale, computeZoomOrigin } from '../cardZoom';
import { HOLD_MOVE_TOLERANCE_PX, HOLD_ZOOM_DELAY_MS } from './types';

/**
 * Hold-zoom & touch-inspect hook:
 * - On fine pointers (desktop mouse): hover/hold smoothly zooms inside `[data-zoom-bounds]`.
 * - On coarse pointers (touch): holding 400ms opens Card Inspect `<CwDialog>` so fingers never cover the zoomed card.
 */
export function useHoldZoom<T extends HTMLElement>(
  targetScale: number,
  isCoarsePointer: boolean,
  onTouchInspect?: () => void,
) {
  const elRef = useRef<T | null>(null);
  const [origin, setOrigin] = useState('50% 50%');
  const [scale, setScale] = useState(targetScale);
  const [holdZoomed, setHoldZoomed] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const didHoldRef = useRef(false);
  const lastGeomAtRef = useRef(0);

  const clearHoldTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearHoldTimer();
  }, [clearHoldTimer]);

  const updateZoomGeometry = useCallback(
    (force = false) => {
      const el = elRef.current;
      if (!el) return;
      const now = performance.now();
      if (!force && now - lastGeomAtRef.current < 120) return;
      lastGeomAtRef.current = now;
      const boundedScale = computeBoundedZoomScale(el, targetScale);
      setScale(boundedScale);
      setOrigin(computeZoomOrigin(el, boundedScale));
    },
    [targetScale],
  );

  const onMouseEnter = useCallback(() => {
    if (!isCoarsePointer) updateZoomGeometry();
  }, [isCoarsePointer, updateZoomGeometry]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      didHoldRef.current = false;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      clearHoldTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        didHoldRef.current = true;
        if ((e.pointerType === 'touch' || isCoarsePointer) && onTouchInspect) {
          onTouchInspect();
          return;
        }
        updateZoomGeometry(true);
        setHoldZoomed(true);
      }, HOLD_ZOOM_DELAY_MS);
    },
    [clearHoldTimer, isCoarsePointer, onTouchInspect, updateZoomGeometry],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (!startPosRef.current || timerRef.current === null) return;
      const dx = e.clientX - startPosRef.current.x;
      const dy = e.clientY - startPosRef.current.y;
      if (Math.hypot(dx, dy) > HOLD_MOVE_TOLERANCE_PX) {
        clearHoldTimer();
        startPosRef.current = null;
      }
    },
    [clearHoldTimer],
  );

  const endHold = useCallback(() => {
    clearHoldTimer();
    startPosRef.current = null;
    setHoldZoomed(false);
  }, [clearHoldTimer]);

  const handleTapClick = useCallback((e: ReactMouseEvent, action: () => void) => {
    if (didHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      didHoldRef.current = false;
      return;
    }
    action();
  }, []);

  return {
    elRef,
    origin,
    scale,
    holdZoomed,
    onMouseEnter,
    onPointerDown,
    onPointerMove,
    onPointerUp: endHold,
    onPointerCancel: endHold,
    onPointerLeave: endHold,
    handleTapClick,
  };
}
