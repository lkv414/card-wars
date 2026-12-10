import { useMemo } from 'react';
import * as THREE from 'three';
import { catalog } from '@card-wars/content';
import type { LandType } from '@card-wars/content';
import type { LandView, PlayerView } from '@card-wars/protocol';
import type { ThreeEvent } from '@react-three/fiber';
import { CARD_H, CARD_W, HALF_H, HALF_W, LAND_H, LAND_W, NO_RAYCAST, slotLocalZ } from './layout';
import { MESH_RAYCAST } from './sharedResources';
import { landTexture, zoneActionBadgeTexture } from './textures';
import { HAND_EFFECT_PALETTE, resolveDragHoverVisual } from '../handEffects';
import { markCardPointerDown, sendCommand, setUi, useGame } from '../../store';
import { pick, selectActiveAsk, startForPending, validTargets } from '../targeting';

/** Земля: тайл 133×192, разделён ровно пополам — 133×96 под существо (фронт) и строение (docs/UI-3D.md «Размеры»). */
export function Land({
  land,
  zone,
  isMe,
  pid,
  view,
}: {
  land: LandView;
  zone: number;
  isMe: boolean;
  pid: string;
  view: PlayerView;
}) {
  const texture = useMemo(
    () => landTexture(land.type as LandType, land.frozen, land.flipped, land.artId),
    [land.type, land.frozen, land.flipped, land.artId],
  );
  const dragging = useGame((s) => s.ui.dragging);
  const draggingFrom = useGame((s) => s.ui.draggingFrom);
  const hovered = useGame((s) => s.ui.draggingOverZone);
  const unfreezeMode = useGame((s) => s.ui.unfreezeMode);
  const placeMode = dragging !== null && isMe;

  // Слот перетаскиваемой карты: подсвечивается соответствующая половина тайла.
  const draggedHandCard = useMemo(
    () => (dragging && draggingFrom === 'hand' ? view.myHand.find((c) => c.instanceId === dragging) : undefined),
    [dragging, draggingFrom, view.myHand],
  );
  const draggedCardMeta = useMemo(
    () => (draggedHandCard ? catalog.getCard(draggedHandCard.cardId) : undefined),
    [draggedHandCard],
  );
  const draggedSlot = useMemo<'creature' | 'building' | null>(() => {
    if (draggedCardMeta?.type === 'creature') return 'creature';
    if (draggedCardMeta?.type === 'building') return 'building';
    return null;
  }, [draggedCardMeta]);

  // Выбор земли как цели (docs/MECHANICS-V2.md §5) + подсветка размещения.
  const targeting = useGame((st) => st.ui.targeting);
  const laneCloseUp = useGame((st) => st.ui.laneCloseUp);
  const isLaneFocused = laneCloseUp?.playerId === pid && laneCloseUp?.zone === zone;
  const currentAsk = selectActiveAsk(view, targeting);
  const isLandTarget = currentAsk && currentAsk.kind.includes('landscape')
    ? validTargets(
        view,
        currentAsk,
        targeting?.sourceInstanceId ?? view.pending?.instanceId ?? null,
        targeting?.collected ?? [],
      ).some((c) => c.kind === 'landscape' && c.player === pid && c.zone === zone)
    : false;

  const isUnfreezeTargetZone = isMe && unfreezeMode?.zone === zone && land.frozen;
  const zoneHovered = placeMode && hovered === zone;
  const dragHover = useMemo(
    () =>
      zoneHovered && draggingFrom === 'hand'
        ? resolveDragHoverVisual(draggedHandCard, draggedCardMeta?.cost, zone, land.frozen)
        : null,
    [zoneHovered, draggingFrom, draggedHandCard, draggedCardMeta?.cost, zone, land.frozen],
  );
  const zoneBadgeTex = useMemo(
    () =>
      dragHover?.zoneLabel && dragHover.zoneLabelKind
        ? zoneActionBadgeTexture(dragHover.zoneLabel, dragHover.zoneLabelKind)
        : null,
    [dragHover?.zoneLabel, dragHover?.zoneLabelKind],
  );
  const slotHighlightColor = dragHover?.zoneLabelKind
    ? HAND_EFFECT_PALETTE[dragHover.zoneLabelKind].border
    : '#48bb78';
  const highlightSlot = (slot: 'creature' | 'building'): boolean =>
    !unfreezeMode && zoneHovered && (draggedSlot === null || draggedSlot === slot);

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.nativeEvent.button !== 0) return;
    if (currentAsk && isLandTarget) {
      markCardPointerDown();
      event.stopPropagation();
      const ui = useGame.getState().ui;
      const activeTargeting = ui.targeting ?? (view.pending ? startForPending(view, view.pending) : null);
      if (!activeTargeting) return;
      const result = pick(view, activeTargeting, { kind: 'landscape', player: pid, zone });
      if (!result.accepted) return;
      if (result.command) {
        sendCommand(result.command);
        setUi({ targeting: result.nextState ?? null });
      } else if (result.nextState) {
        setUi({ targeting: result.nextState });
      }
    }
  };

  return (
    <group>
      <mesh
        position={[0, 0.6, 0]}
        onPointerDown={(e) => {
          if (isLandTarget && e.nativeEvent.button === 0) {
            markCardPointerDown();
            e.stopPropagation();
          }
        }}
        onClick={handleClick}
        raycast={isLandTarget ? MESH_RAYCAST : NO_RAYCAST}
      >
        <boxGeometry args={[LAND_W, 1.2, LAND_H]} />
        <meshLambertMaterial map={texture} />
      </mesh>
      {isLandTarget && (
        <group position={[0, 1.8, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[LAND_W + 10, LAND_H + 10]} />
            <meshBasicMaterial color="#fde047" transparent opacity={0.42} />
          </mesh>
          <mesh position={[0, 0.2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[LAND_W + 2, LAND_H + 2]} />
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.32} />
          </mesh>
        </group>
      )}
      {isLaneFocused && !isLandTarget && (
        <mesh position={[0, 1.35, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[LAND_W + 8, LAND_H + 8]} />
          <meshBasicMaterial color="#facc15" transparent opacity={0.28} />
        </mesh>
      )}
      {isUnfreezeTargetZone && (
        <mesh position={[0, 1.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[LAND_W + 8, LAND_H + 8]} />
          <meshBasicMaterial color="#22d3ee" transparent opacity={zoneHovered ? 0.48 : 0.26} />
        </mesh>
      )}
      {/* Подсветка половин при драге: только слот под тип карты (или обе, если тип не зональный) */}
      {highlightSlot('creature') && (
        <mesh position={[0, 1.5, -HALF_H / 2]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[HALF_W + 6, HALF_H + 4]} />
          <meshBasicMaterial color={slotHighlightColor} transparent opacity={dragHover?.zoneLabelKind ? 0.44 : 0.35} />
        </mesh>
      )}
      {highlightSlot('building') && (
        <mesh position={[0, 1.5, HALF_H / 2]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[HALF_W + 6, HALF_H + 4]} />
          <meshBasicMaterial color={slotHighlightColor} transparent opacity={dragHover?.zoneLabelKind ? 0.44 : 0.35} />
        </mesh>
      )}
      {zoneBadgeTex && (
        <mesh
          position={[0, 14, draggedSlot === 'building' ? HALF_H / 2 : -HALF_H / 2]}
          rotation={[-Math.PI / 2 + 0.28, 0, 0]}
          raycast={NO_RAYCAST}
        >
          <planeGeometry args={[76, 21]} />
          <meshBasicMaterial map={zoneBadgeTex} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
      {/* slot guides: карточное место в каждой половине (существо ближе к фронту) */}
      <SlotGuide z={slotLocalZ('creature')} />
      <SlotGuide z={slotLocalZ('building')} />
    </group>
  );
}

function SlotGuide({ z }: { z: number }) {
  return (
    <mesh position={[0, 0.7, z]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
      <planeGeometry args={[CARD_W + 6, CARD_H + 6]} />
      <meshBasicMaterial color="#ffe9a8" transparent opacity={0.1} side={THREE.DoubleSide} />
    </mesh>
  );
}
