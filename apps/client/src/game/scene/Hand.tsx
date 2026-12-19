import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { HandCardView, PlayerView } from '@card-wars/protocol';
import { catalog } from '@card-wars/content';
import { getDragPoint, setDragPoint } from './dragPointRef';
import { CARD_H, CARD_T, CARD_W, HAND, NO_RAYCAST, overMyDiscardRay, zoneFromWorld } from './layout';
import { cardBackTexture, cardTexture, handEffectBadgeTexture, handEffectFrameTexture } from './textures';
import { resolveDragHoverVisual, resolveHandCardVisual } from '../handEffects';
import { isPossumDiscardPending, markCardPointerDown, sendCommand, setUi, showHint, useGame } from '../../store';
import { pick, selectActiveAsk, startForActive, startForPending, validTargets } from '../targeting';
import { soundEngine } from '../../sound/SoundEngine';

const DRAG_THRESHOLD_PX = 10;
const DOUBLE_TAP_MS = 380;
const sharedEdgeMat = new THREE.MeshBasicMaterial({ color: '#2a3545', fog: false });
const HAND_BOX_GEO = new THREE.BoxGeometry(CARD_W, CARD_T, CARD_H);
const HAND_HITBOX_GEO = new THREE.PlaneGeometry(CARD_W, CARD_H);
const HAND_HITBOX_MAT = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });

function pickHandCardForUnfreeze(view: PlayerView, chosenId: string): void {
  const um = useGame.getState().ui.unfreezeMode;
  if (!um || chosenId === um.playInstanceId) return;
  if (!um.playInstanceId) {
    soundEngine.playCardSelect();
    sendCommand({ type: 'discard_from_hand', player: view.me, instanceId: chosenId, unfreezeZone: um.zone });
    setUi({ unfreezeMode: null, selectedHand: null, hoveredHand: null });
    return;
  }
  const played = view.myHand.find((c) => c.instanceId === um.playInstanceId);
  if (!played) {
    setUi({ unfreezeMode: null });
    return;
  }
  soundEngine.playCardSelect();
  const targetingState = startForActive(view, 'play_card', um.playInstanceId, played.cardId, um.zone, chosenId);
  if (targetingState) {
    setUi({ targeting: targetingState, unfreezeMode: null, selectedHand: null, hoveredHand: null });
  } else {
    sendCommand({
      type: 'play_card',
      player: view.me,
      instanceId: um.playInstanceId,
      zone: um.zone,
      unfreezeWith: chosenId,
    });
    setUi({ unfreezeMode: null, selectedHand: null, hoveredHand: null });
  }
}

/**
 * Hand — 3D fan attached to the camera at the bottom of the screen (docs/UI-3D.md «Рука»).
 * Follows the camera when it orbits around the table, stays above the table,
 * and lifts/scales cards on hover or selection for easy text reading.
 */
export function Hand({ view }: { view: PlayerView }) {
  const me = view.players[view.me]!;
  const possumPending = isPossumDiscardPending(view);
  const freeIds = useMemo(() => new Set(view.playableFreeIds ?? []), [view.playableFreeIds]);
  const myMain =
    view.activePlayers.includes(view.me) &&
    !me.battleReady &&
    view.status === 'running' &&
    view.phase === 'main';
  const selected = useGame((s) => s.ui.selectedHand);
  const hovered = useGame((s) => s.ui.hoveredHand);
  const handCollapsed = useGame((s) => s.ui.handCollapsed);
  const dragging = useGame((s) => s.ui.dragging);
  const draggingFrom = useGame((s) => s.ui.draggingFrom);
  const unfreezeMode = useGame((s) => s.ui.unfreezeMode);
  const targeting = useGame((s) => s.ui.targeting);
  const damageDraft = useGame((s) => s.ui.damageDraft);
  const group = useRef<THREE.Group>(null);
  const pendingDrag = useRef<{ id: string; x: number; y: number } | null>(null);
  const { camera, gl, size, invalidate } = useThree();
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);

  const items = view.myHand.filter((c) => c.instanceId !== dragging);
  // Compute exact frustum size at the hand plane so cards always sit just above
  // the bottom edge and fit within the left/right edges at any window aspect ratio.
  const aspect = size.width / Math.max(1, size.height);
  const fovDeg = camera instanceof THREE.PerspectiveCamera ? camera.fov : 43;
  const halfH = Math.abs(HAND.camZ) * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const halfW = halfH * aspect;
  const elevZ = HAND.camZ + 38;
  const elevDist = Math.max(10, Math.abs(elevZ));
  const elevHalfH = elevDist * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const isCompactLandscape = size.height <= 540 && aspect >= 1.45;
  const baseScale = isCompactLandscape
    ? Math.min(1.06, Math.max(0.88, aspect * 0.5))
    : Math.min(0.95, Math.max(0.72, aspect * 0.8));
  const maxSpan = Math.max(60, 2 * halfW - CARD_W * baseScale - (isCompactLandscape ? 48 : 40));
  // UNO-style overlapping fan: tighter horizontal spacing + radial fan tilt.
  const step =
    items.length > 1
      ? Math.min((isCompactLandscape ? 44 : 38) * baseScale, maxSpan / (items.length - 1))
      : 0;
  const fanStepRad =
    items.length > 1 ? Math.min(isCompactLandscape ? 0.065 : 0.085, 0.52 / Math.max(1, items.length - 1)) : 0;
  // At rest, tuck the fan low near the bottom edge so the player's lands & hero are visible.
  const baseY = -halfH + (CARD_H * baseScale) * (isCompactLandscape ? 0.22 : 0.24);

  // Sync hand group with camera transform before paint and on every frame.
  useLayoutEffect(() => {
    if (!group.current) return;
    group.current.position.copy(camera.position);
    group.current.quaternion.copy(camera.quaternion);
  });

  useFrame(() => {
    if (!group.current) return;
    group.current.position.copy(camera.position);
    group.current.quaternion.copy(camera.quaternion);
  });

  // Global drag tracking & drop resolution using pure mathematical plane intersection
  // (zero scene mesh raycasting during drag -> smooth 60fps in Chrome & Edge).
  useEffect(() => {
    const updateDragRay = (clientX: number, clientY: number) => {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const ray = raycaster.ray;
      const tableY = 1.6;
      const tTable = Math.abs(ray.direction.y) > 1e-6 ? (tableY - ray.origin.y) / ray.direction.y : 0;
      const px = ray.origin.x + ray.direction.x * tTable;
      const pz = ray.origin.z + ray.direction.z * tTable;
      const zone = isPossumDiscardPending(view) ? null : zoneFromWorld(view, px, pz);
      const overDiscard = overMyDiscardRay(
        view,
        ray.origin.x,
        ray.origin.y,
        ray.origin.z,
        ray.direction.x,
        ray.direction.y,
        ray.direction.z,
      );
      const ui = useGame.getState().ui;
      setDragPoint({ x: px, z: pz });
      if (ui.draggingOverZone !== zone || ui.draggingOverDiscard !== overDiscard) {
        useGame.setState((s) => ({
          ui: {
            ...s.ui,
            draggingOverZone: zone,
            draggingOverDiscard: overDiscard,
          },
        }));
      }
      invalidate();
    };

    const onMove = (event: PointerEvent) => {
      const pending = pendingDrag.current;
      if (pending) {
        if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) <= DRAG_THRESHOLD_PX) return;
        pendingDrag.current = null;
        setDragPoint(null);
        setUi({
          selectedHand: null,
          hoveredHand: null,
          dragging: pending.id,
          draggingFrom: 'hand',
          draggingOverZone: null,
          draggingOverDiscard: false,
        });
        updateDragRay(event.clientX, event.clientY);
        return;
      }
      if (useGame.getState().ui.dragging) {
        updateDragRay(event.clientX, event.clientY);
      }
    };

    const onUp = (event: PointerEvent) => {
      pendingDrag.current = null;
      const ui = useGame.getState().ui;
      if (!ui.dragging) return;
      const overDiscard = ui.draggingOverDiscard;
      const rect = gl.domElement.getBoundingClientRect();
      const zone = ui.draggingOverZone;
      const source = ui.draggingFrom;
      const instanceId = ui.dragging;
      setDragPoint(null);
      setUi({ dragging: null, draggingOverZone: null, draggingOverDiscard: false });
      if (ui.unfreezeMode && source === 'hand') {
        if (overDiscard || zone === ui.unfreezeMode.zone) {
          pickHandCardForUnfreeze(view, instanceId);
        } else {
          setUi({ selectedHand: null, hoveredHand: null });
        }
        invalidate();
        return;
      }

      if (overDiscard) {
        if (isPossumDiscardPending(view) && source === 'hand') {
          soundEngine.playCardDiscard();
          sendCommand({
            type: 'resolve_choice',
            player: view.me,
            answer: { targets: [{ kind: 'card', instanceId }] },
          });
          setUi({ selectedHand: null, hoveredHand: null });
          invalidate();
          return;
        }
        if (!view.simplifiedDiscard) {
          showHint(
            source === 'field'
              ? 'В режиме «Сброс по правилам» нельзя сбрасывать карты со стола без замены'
              : 'В режиме «Сброс по правилам» сброс карты с руки возможен только для снятия мороза',
          );
          setUi({ selectedHand: null, hoveredHand: null });
          invalidate();
          return;
        }
        if (source === 'field') {
          sendCommand({ type: 'discard_from_field', player: view.me, instanceId });
        } else {
          sendCommand({ type: 'discard_from_hand', player: view.me, instanceId });
          setUi({ selectedHand: null });
        }
      } else if (source === 'hand') {
        if (isPossumDiscardPending(view)) {
          setUi({ selectedHand: null, hoveredHand: null });
          invalidate();
          return;
        }
        const playerState = view.players[view.me];
        const playedCard = view.myHand.find((c) => c.instanceId === instanceId);
        const cardMeta = playedCard ? catalog.getCard(playedCard.cardId) : undefined;
        const isDirectCard = cardMeta?.type === 'spell' || cardMeta?.type === 'companion';
        const handDropClearance = Math.min(140, rect.height * 0.24);
        const droppedOnTable = event.clientY < rect.bottom - handDropClearance;

        if (zone !== null) {
          const targetLand = playerState?.lands[zone];
          const isCreatureCard = cardMeta?.type === 'creature';
          const otherHandCards = view.myHand.filter((c) => c.instanceId !== instanceId);
          const hasOtherZoneFieldCard = (playerState?.zones ?? []).some(
            (z, zIdx) => zIdx !== zone && (z.creature !== null || z.building !== null),
          );
          const canFieldUnfreeze = Boolean(view.simplifiedDiscard) && hasOtherZoneFieldCard;

          const bypassesFrozen = Boolean(playedCard?.frozenBypassZones?.includes(zone));
          if (targetLand?.frozen && isCreatureCard && !bypassesFrozen) {
            if (otherHandCards.length > 0 || canFieldUnfreeze) {
              setDragPoint(null);
              setUi({
                unfreezeMode: { zone, playInstanceId: instanceId },
                handCollapsed: false,
                selectedHand: null,
                hoveredHand: null,
                dragging: null,
                draggingOverZone: null,
                draggingOverDiscard: false,
                holdingFloop: null,
                targeting: null,
              });
              invalidate();
              return;
            } else {
              showHint(
                view.simplifiedDiscard
                  ? 'Земля заморожена: нужна другая карта в руке или существо/строение в другой зоне для сброса'
                  : 'Земля заморожена: нужна другая карта в руке для снятия мороза',
              );
              setUi({ selectedHand: null });
              invalidate();
              return;
            }
          }

          const targetingState = startForActive(view, 'play_card', instanceId, playedCard!.cardId, zone);
          if (targetingState) {
            setUi({ targeting: targetingState, selectedHand: null });
          } else {
            sendCommand({ type: 'play_card', player: view.me, instanceId, zone });
            setUi({ selectedHand: null });
          }
        } else if (isDirectCard && droppedOnTable) {
          const targetingState = playedCard ? startForActive(view, 'play_card', instanceId, playedCard.cardId) : null;
          if (targetingState) {
            setUi({ targeting: targetingState, selectedHand: null });
          } else {
            sendCommand({ type: 'play_card', player: view.me, instanceId });
            setUi({ selectedHand: null });
          }
        } else {
          setUi({ selectedHand: null, hoveredHand: null });
        }
      } else {
        setUi({ selectedHand: null, hoveredHand: null });
      }
      invalidate();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const ui = useGame.getState().ui;
        if (ui.selectedHand || ui.hoveredHand || ui.unfreezeMode) {
          setUi({ selectedHand: null, hoveredHand: null, unfreezeMode: null });
          invalidate();
        }
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [view, camera, gl, invalidate, raycaster, ndc]);

  // Selected card left the hand (played/discarded) — clear selection.
  useEffect(() => {
    if (selected && !view.myHand.some((card) => card.instanceId === selected)) {
      setUi({ selectedHand: null });
    }
    if (hovered && !view.myHand.some((card) => card.instanceId === hovered)) {
      setUi({ hoveredHand: null });
    }
  }, [selected, hovered, view.myHand]);

  // Clear hover/selection/unfreeze when a pending choice appears so it never blocks board picks.
  useEffect(() => {
    if (view.pending) {
      setUi({ selectedHand: null, hoveredHand: null, unfreezeMode: null });
    }
  }, [view.pending]);

  // Outside own main phase (unless Possum discard is pending), dragging/flooping/unfreeze is inactive.
  useEffect(() => {
    if (myMain || possumPending) return;
    const ui = useGame.getState().ui;
    if (ui.dragging || ui.holdingFloop || ui.unfreezeMode) {
      setDragPoint(null);
      setUi({
        dragging: null,
        draggingOverZone: null,
        draggingOverDiscard: false,
        holdingFloop: null,
        unfreezeMode: null,
      });
    }
  }, [myMain, possumPending]);

  // Auto-exit unfreezeMode when target land becomes unfrozen or played card leaves hand.
  useEffect(() => {
    if (!unfreezeMode) return;
    const landFrozen = me.lands[unfreezeMode.zone]?.frozen ?? false;
    const playCardStillInHand =
      !unfreezeMode.playInstanceId || view.myHand.some((c) => c.instanceId === unfreezeMode.playInstanceId);
    if (!landFrozen || !playCardStillInHand) {
      setUi({ unfreezeMode: null });
    }
  }, [unfreezeMode, me.lands, view.myHand]);

  const activeAsk = selectActiveAsk(view, targeting);
  const handTargetIds = useMemo(() => {
    if (activeAsk?.kind !== 'own_hand_card') return new Set<string>();
    const ids = validTargets(
      view,
      activeAsk,
      targeting?.sourceInstanceId ?? view.pending?.instanceId ?? null,
      targeting?.collected ?? [],
    )
      .filter((c): c is Extract<typeof c, { kind: 'card' }> => c.kind === 'card')
      .map((c) => c.instanceId);
    return new Set(ids);
  }, [activeAsk, view, targeting]);

  const hoveredIndex = items.findIndex((c) => c.instanceId === hovered);

  return (
    <>
      <group ref={group}>
        {items.map((card, index) => {
          const offset = index - (items.length - 1) / 2;
          const isHovered = hovered === card.instanceId;
          const unfreezeState: 'candidate' | 'play_source' | null =
            unfreezeMode && myMain
              ? unfreezeMode.playInstanceId === card.instanceId
                ? 'play_source'
                : 'candidate'
              : null;
          const canDragCard =
            possumPending ||
            (myMain &&
              !targeting &&
              !view.pending &&
              !damageDraft &&
              unfreezeState !== 'play_source');
          const isPlayableFree = myMain && !view.pending && freeIds.has(card.instanceId);
          return (
            <HandCard
              key={card.instanceId}
              instanceId={card.instanceId}
              cardId={card.cardId}
              handCard={card}
              index={index}
              offset={offset}
              step={step}
              fanStepRad={fanStepRad}
              baseY={baseY}
              baseScale={baseScale}
              halfH={halfH}
              halfW={halfW}
              elevHalfH={elevHalfH}
              hovered={isHovered}
              hoveredIndex={hoveredIndex}
              handCollapsed={handCollapsed}
              playable={canDragCard}
              unfreezeState={unfreezeState}
              isHandTarget={handTargetIds.has(card.instanceId)}
              isPlayableFree={isPlayableFree}
              view={view}
              pendingDrag={pendingDrag}
            />
          );
        })}
      </group>
      {dragging && draggingFrom === 'hand' && (
        <DragGhost
          view={view}
          instanceId={dragging}
          isPlayableFree={myMain && !view.pending && freeIds.has(dragging)}
        />
      )}
    </>
  );
}

/** Ghost of a hand card following the pointer while dragging (docs/UI-3D.md). */
function DragGhost({
  view,
  instanceId,
  isPlayableFree = false,
}: {
  view: PlayerView;
  instanceId: string;
  isPlayableFree?: boolean;
}) {
  const ref = useRef<THREE.Group>(null);
  const initialized = useRef(false);
  const invalidate = useThree((s) => s.invalidate);
  const draggingOverZone = useGame((s) => s.ui.draggingOverZone);
  const handCard = view.myHand.find((c) => c.instanceId === instanceId);
  const cardId = handCard?.cardId ?? '';
  const cardMeta = cardId ? catalog.getCard(cardId) : undefined;
  const texture = useMemo(() => cardTexture(cardId), [cardId]);
  const landFrozen =
    draggingOverZone !== null ? view.players[view.me]?.lands[draggingOverZone]?.frozen : undefined;
  const dragVisual = useMemo(
    () => resolveDragHoverVisual(handCard, cardMeta?.cost, draggingOverZone, landFrozen, isPlayableFree),
    [handCard, cardMeta?.cost, draggingOverZone, landFrozen, isPlayableFree],
  );
  const frameTex = useMemo(
    () => (dragVisual.borderKind ? handEffectFrameTexture(dragVisual.borderKind, true) : null),
    [dragVisual.borderKind],
  );
  const badgeTex = useMemo(
    () =>
      dragVisual.badgeText && dragVisual.badgeKind
        ? handEffectBadgeTexture(dragVisual.badgeText, dragVisual.badgeKind)
        : null,
    [dragVisual.badgeText, dragVisual.badgeKind],
  );
  const frozenBadgeTex = useMemo(
    () => (dragVisual.frozenBadgeText ? handEffectBadgeTexture(dragVisual.frozenBadgeText, 'frozen_bypass') : null),
    [dragVisual.frozenBadgeText],
  );

  const ghostW = CARD_W * 1.08;
  const ghostH = CARD_H * 1.08;
  const badgeW = dragVisual.badgeText && dragVisual.badgeText.length > 3 ? 29 : 21;
  const badgeH = 13;

  useFrame((_, delta) => {
    const g = ref.current;
    if (!g) return;
    const dragPoint = getDragPoint();
    if (!dragPoint) {
      g.visible = false;
      initialized.current = false;
      return;
    }
    if (!initialized.current) {
      g.position.set(dragPoint.x, 42, dragPoint.z);
      g.visible = true;
      initialized.current = true;
      invalidate();
      return;
    }
    const t = 1 - Math.exp(-30 * delta);
    g.position.x += (dragPoint.x - g.position.x) * t;
    g.position.z += (dragPoint.z - g.position.z) * t;
    if (Math.hypot(dragPoint.x - g.position.x, dragPoint.z - g.position.z) > 0.2) {
      invalidate();
    }
  });

  return (
    <group ref={ref} visible={false} position={[0, 42, 0]} rotation={[-Math.PI / 2 + 0.35, 0, 0]}>
      {frameTex && (
        <mesh position={[0, 0, -0.4]} raycast={NO_RAYCAST}>
          <planeGeometry args={[(CARD_W + 10) * 1.08, (CARD_H + 10) * 1.08]} />
          <meshBasicMaterial map={frameTex} transparent opacity={0.95} depthWrite={false} fog={false} />
        </mesh>
      )}
      <mesh raycast={NO_RAYCAST}>
        <planeGeometry args={[ghostW, ghostH]} />
        <meshBasicMaterial map={texture} transparent opacity={0.92} />
      </mesh>
      {badgeTex && (
        <mesh
          position={[-ghostW / 2 + badgeW / 2 + 2, ghostH / 2 - badgeH / 2 - 2, 0.5]}
          raycast={NO_RAYCAST}
        >
          <planeGeometry args={[badgeW, badgeH]} />
          <meshBasicMaterial map={badgeTex} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      {frozenBadgeTex && (
        <mesh position={[-ghostW / 2 + 11, ghostH / 2 - 22, 0.5]} raycast={NO_RAYCAST}>
          <planeGeometry args={[18, 11]} />
          <meshBasicMaterial map={frozenBadgeTex} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
    </group>
  );
}

function HandCard({
  instanceId,
  cardId,
  handCard,
  index,
  offset,
  step,
  fanStepRad,
  baseY,
  baseScale,
  halfH,
  halfW,
  elevHalfH,
  hovered,
  hoveredIndex,
  handCollapsed,
  playable,
  unfreezeState,
  isHandTarget,
  isPlayableFree,
  view,
  pendingDrag,
}: {
  instanceId: string;
  cardId: string;
  handCard: HandCardView;
  index: number;
  offset: number;
  step: number;
  fanStepRad: number;
  baseY: number;
  baseScale: number;
  halfH: number;
  halfW: number;
  elevHalfH: number;
  hovered: boolean;
  hoveredIndex: number;
  handCollapsed: boolean;
  playable: boolean;
  unfreezeState: 'candidate' | 'play_source' | null;
  isHandTarget: boolean;
  isPlayableFree: boolean;
  view: PlayerView;
  pendingDrag: MutableRefObject<{ id: string; x: number; y: number } | null>;
}) {
  const texture = useMemo(() => cardTexture(cardId), [cardId]);
  const back = useMemo(() => cardBackTexture(), []);
  const faceMaterial = useMemo(() => new THREE.MeshBasicMaterial({ map: texture, fog: false }), [texture]);
  const materials = useMemo(
    () => [
      sharedEdgeMat, // +x
      sharedEdgeMat, // -x
      faceMaterial, // +y (unlit + fog-free so hand cards stay evenly bright)
      new THREE.MeshBasicMaterial({ map: back, fog: false }), // -y (back)
      sharedEdgeMat, // +z
      sharedEdgeMat, // -z
    ],
    [faceMaterial, back],
  );

  useEffect(() => {
    return () => {
      materials[2]?.dispose();
      materials[3]?.dispose();
    };
  }, [materials]);

  const mesh = useRef<THREE.Group>(null);
  const invalidate = useThree((s) => s.invalidate);
  const elevated = hovered;
  const cardMeta = useMemo(() => catalog.getCard(cardId), [cardId]);
  const visual = useMemo(
    () => resolveHandCardVisual(handCard, cardMeta?.cost, isPlayableFree),
    [handCard, cardMeta?.cost, isPlayableFree],
  );
  const effectFrameTex = useMemo(
    () => (visual.primaryKind ? handEffectFrameTexture(visual.primaryKind, elevated) : null),
    [visual.primaryKind, elevated],
  );
  const costBadgeTex = useMemo(
    () =>
      visual.costBadgeText && visual.costBadgeKind
        ? handEffectBadgeTexture(visual.costBadgeText, visual.costBadgeKind)
        : null,
    [visual.costBadgeText, visual.costBadgeKind],
  );
  const frozenBadgeTex = useMemo(
    () => (visual.frozenBadgeText ? handEffectBadgeTexture(visual.frozenBadgeText, 'frozen_bypass') : null),
    [visual.frozenBadgeText],
  );
  const costBadgeW = visual.costBadgeText && visual.costBadgeText.length > 3 ? 27 : 20;
  const costBadgeH = 12;

  const target = useMemo(() => {
    let rawX = offset * step;
    // Uno-style neighbor parting: nudge cards left/right when a card is hovered
    if (hoveredIndex !== -1 && !elevated) {
      const nudge = Math.min(22, 28 * baseScale);
      if (index < hoveredIndex) {
        rawX -= nudge;
      } else if (index > hoveredIndex) {
        rawX += nudge;
      }
    }

    const elevScale = Math.min(baseScale * 1.5, (elevHalfH * 1.45) / CARD_H); // Crystal-clear prominent zoom bounded to viewport height
    const maxX = Math.max(0, halfW - (CARD_W * elevScale) / 2 - 8);
    const clampedX = elevated ? Math.max(-maxX, Math.min(maxX, rawX)) : rawX;
    const arcDrop = Math.abs(offset) * Math.abs(offset) * 1.9 + Math.abs(offset) * 2.4;

    // Zero-gap bottom alignment: card grows directly from the bottom edge of the screen upwards
    const elevatedY = -elevHalfH + (CARD_H * elevScale) / 2;
    const collapsedY = baseY - (CARD_H * baseScale) * 0.78;
    const liftOffset = unfreezeState === 'candidate' || isHandTarget ? 26 * baseScale : 0;
    const restY = (handCollapsed ? collapsedY : baseY - arcDrop) + liftOffset;

    return {
      x: clampedX,
      y: elevated ? elevatedY : restY,
      z: elevated ? HAND.camZ + 38 : HAND.camZ + index * 1.4,
      rotX: elevated ? Math.PI / 2 : Math.PI / 2 - 0.1,
      rotY: 0,
      rotZ: elevated ? 0 : -offset * fanStepRad, // un-tilt on hover so card text is horizontal
      scale: elevated ? elevScale : baseScale,
    };
  }, [
    offset,
    step,
    fanStepRad,
    index,
    elevated,
    hoveredIndex,
    handCollapsed,
    unfreezeState,
    isHandTarget,
    baseY,
    baseScale,
    halfH,
    halfW,
    elevHalfH,
  ]);

  useLayoutEffect(() => {
    const g = mesh.current;
    if (!g) return;
    g.position.set(target.x, target.y, target.z);
    g.rotation.set(target.rotX, target.rotY, target.rotZ);
    g.scale.set(target.scale, target.scale, target.scale);
    // Initial transform applied once on mount; useFrame handles subsequent transitions.
  }, []);

  useFrame((_, delta) => {
    const g = mesh.current;
    if (!g) return;
    const dx = target.x - g.position.x;
    const dy = target.y - g.position.y;
    const dz = target.z - g.position.z;
    const drx = target.rotX - g.rotation.x;
    const dry = target.rotY - g.rotation.y;
    const drz = target.rotZ - g.rotation.z;
    const ds = target.scale - g.scale.x;
    const moving =
      Math.abs(dx) > 0.1 ||
      Math.abs(dy) > 0.1 ||
      Math.abs(dz) > 0.1 ||
      Math.abs(drx) > 0.004 ||
      Math.abs(dry) > 0.004 ||
      Math.abs(drz) > 0.004 ||
      Math.abs(ds) > 0.004;

    if (moving) {
      const t = 1 - Math.exp(-16 * delta);
      g.position.x += dx * t;
      g.position.y += dy * t;
      g.position.z += dz * t;
      g.rotation.x += drx * t;
      g.rotation.y += dry * t;
      g.rotation.z += drz * t;
      const s = g.scale.x + ds * t;
      g.scale.set(s, s, s);
      invalidate();
    } else {
      g.position.set(target.x, target.y, target.z);
      g.rotation.set(target.rotX, target.rotY, target.rotZ);
      g.scale.set(target.scale, target.scale, target.scale);
    }
  });

  const tapStartRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; at: number } | null>(null);

  const handleDown = (event: ThreeEvent<PointerEvent>) => {
    if (event.nativeEvent.button !== 0) return;
    markCardPointerDown();
    tapStartRef.current = { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, at: performance.now() };

    if (!playable) return;
    event.stopPropagation();
    pendingDrag.current = { id: instanceId, x: event.nativeEvent.clientX, y: event.nativeEvent.clientY };
  };

  const handleOver = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    if (useGame.getState().ui.dragging) return;
    if (useGame.getState().ui.hoveredHand !== instanceId) {
      soundEngine.playCardHover();
      setUi({ hoveredHand: instanceId });
      invalidate();
    }
  };

  const handleOut = () => {
    tapStartRef.current = null;
    if (useGame.getState().ui.hoveredHand === instanceId) {
      setUi({ hoveredHand: null });
      invalidate();
    }
  };

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    const tapStart = tapStartRef.current;
    tapStartRef.current = null;
    if (event.nativeEvent.button !== 0) return;

    if (unfreezeState === 'play_source') {
      event.stopPropagation();
      showHint('Выберите другую карту для сброса, чтобы снять мороз');
      return;
    }
    if (unfreezeState === 'candidate') {
      event.stopPropagation();
      pickHandCardForUnfreeze(view, instanceId);
      return;
    }

    // Target selection mode: hand card is passed as own_hand_card.
    const ui = useGame.getState().ui;
    const activeAsk = selectActiveAsk(view, ui.targeting);
    if (activeAsk?.kind === 'own_hand_card') {
      const activeTargeting = ui.targeting ?? (view.pending ? startForPending(view, view.pending) : null);
      if (activeTargeting) {
        event.stopPropagation();
        const result = pick(view, activeTargeting, { kind: 'card', instanceId });
        if (result.accepted && result.command) {
          soundEngine.playCardSelect();
          sendCommand(result.command);
          setUi({ targeting: result.nextState ?? null });
        } else if (result.accepted && result.nextState) {
          soundEngine.playCardSelect();
          setUi({ targeting: result.nextState });
        }
      }
      return;
    }
    // Hand cards open CardZoomModal on double-tap (or right-click), leaving single click/hold conflict-free for drag.
    const now = performance.now();
    if (
      tapStart &&
      now - tapStart.at <= 300 &&
      Math.hypot(event.nativeEvent.clientX - tapStart.x, event.nativeEvent.clientY - tapStart.y) <= 18
    ) {
      const prev = lastTapRef.current;
      if (
        prev &&
        now - prev.at <= DOUBLE_TAP_MS &&
        Math.hypot(event.nativeEvent.clientX - prev.x, event.nativeEvent.clientY - prev.y) <= 28
      ) {
        lastTapRef.current = null;
        event.stopPropagation();
        setUi({ zoomedCard: { cardId, instanceId } });
      } else {
        lastTapRef.current = { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, at: now };
      }
    } else {
      lastTapRef.current = null;
    }
  };

  return (
    <group
      ref={mesh}
      renderOrder={elevated ? 999 : index}
      onPointerDown={handleDown}
      onPointerOver={handleOver}
      onPointerOut={handleOut}
      onClick={handleClick}
      onContextMenu={(e) => {
        e.stopPropagation();
        e.nativeEvent.preventDefault();
        setUi({ zoomedCard: { cardId, instanceId } });
      }}
    >
      <mesh material={materials} geometry={HAND_BOX_GEO} />
      {effectFrameTex && unfreezeState !== 'candidate' && !isHandTarget && (
        <mesh position={[0, -0.35, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 10, CARD_H + 10]} />
          <meshBasicMaterial
            map={effectFrameTex}
            transparent
            opacity={elevated ? 0.96 : 0.82}
            depthWrite={false}
            fog={false}
          />
        </mesh>
      )}
      {isPlayableFree && visual.primaryKind === 'free' && unfreezeState !== 'candidate' && !isHandTarget && (
        <mesh position={[0, -0.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 16, CARD_H + 16]} />
          <meshBasicMaterial
            color="#4ade80"
            transparent
            opacity={elevated ? 0.36 : 0.22}
            depthWrite={false}
            fog={false}
          />
        </mesh>
      )}
      {costBadgeTex && (
        <mesh
          position={[-CARD_W / 2 + costBadgeW / 2 + 2, CARD_T / 2 + 0.35, -CARD_H / 2 + costBadgeH / 2 + 2]}
          rotation={[-Math.PI / 2, 0, 0]}
          raycast={NO_RAYCAST}
        >
          <planeGeometry args={[costBadgeW, costBadgeH]} />
          <meshBasicMaterial map={costBadgeTex} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      {frozenBadgeTex && (
        <mesh
          position={[
            -CARD_W / 2 + 11,
            CARD_T / 2 + 0.35,
            costBadgeTex ? -CARD_H / 2 + 21 : -CARD_H / 2 + 8,
          ]}
          rotation={[-Math.PI / 2, 0, 0]}
          raycast={NO_RAYCAST}
        >
          <planeGeometry args={[18, 11]} />
          <meshBasicMaterial map={frozenBadgeTex} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      {(unfreezeState === 'candidate' || isHandTarget) && (
        <mesh position={[0, -0.4, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 8, CARD_H + 8]} />
          <meshBasicMaterial color="#22d3ee" transparent opacity={elevated ? 0.85 : 0.48} />
        </mesh>
      )}
      {unfreezeState === 'play_source' && (
        <mesh position={[0, CARD_T + 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W, CARD_H]} />
          <meshBasicMaterial color="#0f172a" transparent opacity={0.45} />
        </mesh>
      )}
      {/* Transparent hitbox plane matching the exact card face for reliable UNO-fan hover */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, CARD_T + 0.2, 0]} geometry={HAND_HITBOX_GEO} material={HAND_HITBOX_MAT} />
    </group>
  );
}
