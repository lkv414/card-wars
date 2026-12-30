import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { catalog } from '@card-wars/content';
import type { CardView, PlayerView, TargetChoice, TokenKindView } from '@card-wars/protocol';
import {
  CARD_H,
  CARD_T,
  CARD_W,
  NO_RAYCAST,
  discardWorldTransform,
  overMyDiscard,
} from '../../../../game/scene/layout';
import {
  burnTokenTexture,
  cardBackTexture,
  cardTexture,
  modifierTokenTexture,
  registerTextureDisposer,
} from '../../../../game/scene/textures';
import { StatusRibbon } from '../../../../game/scene/StatusRibbon';
import {
  FIELD_HORIZONTAL_RATIO,
  FIELD_SWIPE_MIN_DIST,
  classifyFieldPointerUp,
  resolveFieldDragPreview,
} from '../fieldGestures';
import { boardRaycastRef } from '../boardRaycastRef';
import { DamagePileV4 } from './DamagePileV4';
import { useMatchUiStore, type ZoomedCardState } from '../../../stores';

function isOverDiscardForField(view: PlayerView, worldX: number, worldZ: number): boolean {
  if (overMyDiscard(view, worldX, worldZ)) return true;
  const t = discardWorldTransform(view, view.me);
  if (!t) return false;
  const dx = worldX - t.x;
  const dz = worldZ - t.z;
  const sin = Math.sin(t.rotation);
  const cos = Math.cos(t.rotation);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  return Math.abs(lx) <= CARD_W * 0.95 && Math.abs(lz) <= CARD_H * 0.95;
}

const CARD_GEO = new THREE.BoxGeometry(CARD_W, CARD_T, CARD_H);
const HALO_GEO = new THREE.PlaneGeometry(CARD_W + 12, CARD_H + 12);
const TOKEN_DISC_GEO = new THREE.CylinderGeometry(11, 11, 3, 18);

const statsBadgeCache = new Map<string, THREE.CanvasTexture>();
registerTextureDisposer(() => {
  for (const tex of statsBadgeCache.values()) tex.dispose();
  statsBadgeCache.clear();
});

const MAX_STATS_BADGE_CACHE = 128;

function getStatsBadgeTexture(
  atk: number,
  def: number,
  shield: number,
  draftDmg?: number,
): THREE.CanvasTexture {
  const key = `${atk}:${def}:${shield}:${draftDmg ?? ''}`;
  const cached = statsBadgeCache.get(key);
  if (cached) {
    statsBadgeCache.delete(key);
    statsBadgeCache.set(key, cached);
    return cached;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 72);

  // ATK badge (left)
  ctx.beginPath();
  ctx.roundRect(6, 10, 84, 52, 16);
  ctx.fillStyle = '#991b1b';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#fecaca';
  ctx.stroke();
  ctx.fillStyle = '#fffdf9';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(atk), 48, 37);

  // DEF badge (right)
  ctx.beginPath();
  ctx.roundRect(166, 10, 84, 52, 16);
  ctx.fillStyle = '#14532d';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#bbf7d0';
  ctx.stroke();
  ctx.fillStyle = '#fffdf9';
  ctx.fillText(String(def), 208, 37);

  // Shield or draft damage pill (center)
  if (draftDmg !== undefined) {
    ctx.beginPath();
    ctx.arc(128, 36, 26, 0, Math.PI * 2);
    ctx.fillStyle = '#c64d22';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#fde68a';
    ctx.stroke();
    ctx.fillStyle = '#fffdf9';
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.fillText(String(draftDmg), 128, 37);
  } else if (shield > 0) {
    ctx.beginPath();
    ctx.arc(128, 36, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#1e3a8a';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#93c5fd';
    ctx.stroke();
    ctx.fillStyle = '#fffdf9';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.fillText(String(shield), 128, 37);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  statsBadgeCache.set(key, tex);
  while (statsBadgeCache.size > MAX_STATS_BADGE_CACHE) {
    const oldestKey = statsBadgeCache.keys().next().value;
    if (oldestKey === undefined) break;
    statsBadgeCache.get(oldestKey)?.dispose();
    statsBadgeCache.delete(oldestKey);
  }
  return tex;
}

export interface CardMeshV4Props {
  view: PlayerView;
  card: CardView;
  slotZ: number;
  isOwn: boolean;
  isTargetable: boolean;
  canFloop: boolean;
  canDiscard: boolean;
  isCreature: boolean;
  removableTokens: TokenKindView[];
  draftRemovedByToken: Partial<Record<TokenKindView, number>>;
  draftDamage?: number;
  onInspect: (info: ZoomedCardState) => void;
  onFloop: (instanceId: string, cardId: string) => void;
  onDiscard: (instanceId: string) => void;
  onDiscardBlocked?: () => void;
  onPickTarget: (choice: TargetChoice) => void;
  onPickUnderlyingLand?: () => void;
  onToggleToken: (entry: { kind: 'creature'; instanceId: string; token: TokenKindView }) => void;
  onHoverCreature: (instanceId: string | null) => void;
  onPointerInteract: () => void;
  onPointerActiveChange?: (active: boolean) => void;
}

/**
 * 3D Field Card with Scheme-1 physical gestures (tap=inspect, horizontal swipe=floop,
 * drag to discard=discard, right-click=inspect). Zero popup menus, zero legacy store imports.
 */
export function CardMeshV4({
  view,
  card,
  slotZ,
  isOwn,
  isTargetable,
  canFloop,
  canDiscard,
  isCreature,
  removableTokens,
  draftRemovedByToken,
  draftDamage,
  onInspect,
  onFloop,
  onDiscard,
  onDiscardBlocked,
  onPickTarget,
  onPickUnderlyingLand,
  onToggleToken,
  onHoverCreature,
  onPointerInteract,
  onPointerActiveChange,
}: CardMeshV4Props) {
  const invalidate = useThree((s) => s.invalidate);
  const groupRef = useRef<THREE.Group>(null);
  const [dragPreview, setDragPreview] = useState<'floop' | 'discard' | null>(null);
  const [hovered, setHovered] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  const meta = useMemo(() => catalog.getCard(card.cardId), [card.cardId]);
  const frontTex = useMemo(() => cardTexture(card.cardId), [card.cardId]);
  const backTex = useMemo(() => cardBackTexture(), []);

  const showStats = isCreature && meta?.type === 'creature';
  const statsTex = useMemo(() => {
    if (!showStats && draftDamage === undefined) return null;
    return getStatsBadgeTexture(card.effAttack, card.effDefense, card.shield, draftDamage);
  }, [card.effAttack, card.effDefense, card.shield, draftDamage, showStats]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const baseY = isTargetable ? 12 : hovered ? 5.5 : 3;
  const floopRotY = card.flipped ? -Math.PI / 2 : 0;

  const openInspect = () => {
    onInspect({
      cardId: card.cardId,
      instanceId: card.instanceId,
      damage: card.damage,
      shield: card.shield,
      bonusAttack: card.bonusAttack,
      bonusDefense: card.bonusDefense,
      effAttack: card.effAttack,
      effDefense: card.effDefense,
      burnTokens: card.burnTokens,
      flipped: card.flipped,
      absorbed: card.absorbed,
      muted: card.muted,
    });
  };

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    onPointerInteract();
    e.stopPropagation();

    if (e.nativeEvent.button === 2) {
      openInspect();
      return;
    }
    if (e.nativeEvent.button !== 0) return;

    if (isTargetable) {
      onPickTarget({ kind: 'creature', instanceId: card.instanceId });
      return;
    }
    if (onPickUnderlyingLand) {
      onPickUnderlyingLand();
      return;
    }

    onPointerInteract();
    onPointerActiveChange?.(true);
    const startX = e.nativeEvent.clientX;
    const startY = e.nativeEvent.clientY;
    const startTime = performance.now();

    const resetDragVisual = () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      onPointerInteract();
      onPointerActiveChange?.(false);
      setDragPreview(null);
      useMatchUiStore.getState().patch({ unoOverDiscard: false, fieldDragGhost: null });
      if (groupRef.current) {
        groupRef.current.position.y = baseY;
        groupRef.current.rotation.y = floopRotY;
      }
      invalidate();
    };

    const onMove = (ev: PointerEvent) => {
      onPointerInteract();
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);
      const worldPt = boardRaycastRef.projectScreenToTable(ev.clientX, ev.clientY);
      const overDiscard = worldPt ? isOverDiscardForField(view, worldPt.x, worldPt.z) : false;
      const preview = isOwn
        ? resolveFieldDragPreview(dx, dy, canFloop, canDiscard, overDiscard)
        : null;
      const horizontalFloopIntent =
        canFloop && Math.abs(dx) > Math.abs(dy) * FIELD_HORIZONTAL_RATIO && dist < 85;
      const showGhost =
        isOwn && dist >= 20 && (overDiscard || (canDiscard && !horizontalFloopIntent));

      useMatchUiStore.getState().patch({
        unoOverDiscard: isOwn && overDiscard && canDiscard,
        fieldDragGhost: showGhost
          ? {
              cardId: card.cardId,
              x: ev.clientX,
              y: ev.clientY,
              overDiscard,
              allowed: canDiscard,
            }
          : null,
      });

      setDragPreview((prev) => (prev === preview ? prev : preview));
      if (groupRef.current) {
        if (preview === 'floop') {
          groupRef.current.rotation.y = floopRotY - Math.sign(dx) * 0.45;
          groupRef.current.position.y = 14;
        } else if (preview === 'discard' || (overDiscard && isOwn && dist >= FIELD_SWIPE_MIN_DIST)) {
          groupRef.current.position.y = 18;
          groupRef.current.rotation.y = floopRotY;
        } else {
          groupRef.current.position.y = baseY;
          groupRef.current.rotation.y = floopRotY;
        }
      }
      invalidate();
    };

    const onCancel = () => {
      resetDragVisual();
    };

    const onUp = (ev: PointerEvent) => {
      resetDragVisual();

      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);
      const durationMs = performance.now() - startTime;
      const worldPt = boardRaycastRef.projectScreenToTable(ev.clientX, ev.clientY);
      const overDiscard = worldPt ? isOverDiscardForField(view, worldPt.x, worldPt.z) : false;

      if (isOwn && overDiscard && dist >= FIELD_SWIPE_MIN_DIST) {
        if (canDiscard) onDiscard(card.instanceId);
        else onDiscardBlocked?.();
        return;
      }

      const action = classifyFieldPointerUp({
        dx,
        dy,
        durationMs,
        button: ev.button,
        canFloop: isOwn && canFloop,
        canDiscard: isOwn && canDiscard,
        overDiscard,
      });

      if (action === 'inspect') openInspect();
      else if (action === 'floop') onFloop(card.instanceId, card.cardId);
      else if (action === 'discard') onDiscard(card.instanceId);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('pointercancel', onCancel, { once: true });
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  };

  const haloColor =
    dragPreview === 'discard'
      ? '#ef4444'
      : dragPreview === 'floop'
        ? '#4ade80'
        : isTargetable
          ? '#EE8B5E'
          : canFloop && isOwn && hovered
            ? '#4ade80'
            : null;

  const damageRemovable = removableTokens.includes('damage');
  const burnRemovable = removableTokens.includes('burn');
  const atkRemovable = removableTokens.includes('attack_token');
  const defRemovable = removableTokens.includes('defense_token');

  const visibleBurn = Math.max(0, (card.burnTokens ?? 0) - (draftRemovedByToken.burn ?? 0));
  const visibleAtkMod = Math.max(0, card.bonusAttack - (draftRemovedByToken.attack_token ?? 0));
  const visibleDefMod = Math.max(0, card.bonusDefense - (draftRemovedByToken.defense_token ?? 0));

  const burnTex = useMemo(() => (visibleBurn > 0 ? burnTokenTexture(visibleBurn) : null), [visibleBurn]);
  const atkModTex = useMemo(
    () => (visibleAtkMod > 0 ? modifierTokenTexture('attack_token', visibleAtkMod) : null),
    [visibleAtkMod],
  );
  const defModTex = useMemo(
    () => (visibleDefMod > 0 ? modifierTokenTexture('defense_token', visibleDefMod) : null),
    [visibleDefMod],
  );

  useEffect(() => {
    invalidate();
  }, [statsTex, card.flipped, card.damage, card.shield, visibleBurn, visibleAtkMod, visibleDefMod, invalidate]);

  return (
    <group
      ref={groupRef}
      position={[0, baseY, slotZ]}
      rotation={[0, floopRotY, 0]}
    >
      {/* Halo border */}
      {haloColor && (
        <mesh
          position={[0, -0.8, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          geometry={HALO_GEO}
          raycast={NO_RAYCAST}
        >
          <meshBasicMaterial color={haloColor} transparent opacity={0.62} depthWrite={false} />
        </mesh>
      )}

      {/* Physical card box */}
      <mesh
        geometry={CARD_GEO}
        onPointerDown={handlePointerDown}
        onClick={(e) => {
          e.stopPropagation();
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          if (isOwn && isCreature) onHoverCreature(card.instanceId);
          document.body.style.cursor = isTargetable || onPickUnderlyingLand || canFloop ? 'pointer' : 'grab';
          invalidate();
        }}
        onPointerOut={(e) => {
          e.stopPropagation();
          setHovered(false);
          if (isOwn && isCreature) onHoverCreature(null);
          document.body.style.cursor = 'auto';
          invalidate();
        }}
      >
        <meshLambertMaterial attach="material-0" color="#1e1c1a" />
        <meshLambertMaterial attach="material-1" color="#1e1c1a" />
        <meshLambertMaterial attach="material-2" map={frontTex} />
        <meshLambertMaterial attach="material-3" map={backTex} />
        <meshLambertMaterial attach="material-4" color="#1e1c1a" />
        <meshLambertMaterial attach="material-5" color="#1e1c1a" />
      </mesh>

      {/* Floop status ribbon */}
      {card.flipped && <StatusRibbon status="floop" />}

      {/* Stats / draft damage badge */}
      {statsTex && (
        <sprite position={[0, 14, CARD_H / 2 - 6]} scale={[62, 18, 1]} raycast={NO_RAYCAST}>
          <spriteMaterial key={statsTex.uuid} map={statsTex} transparent depthWrite={false} />
        </sprite>
      )}

      {/* Damage pile */}
      {card.damage > 0 && (
        <DamagePileV4
          instanceId={card.instanceId}
          damage={card.damage}
          slotZ={slotZ}
          removable={damageRemovable}
          draftRemoved={draftRemovedByToken.damage ?? 0}
          onRemoveToken={() => onToggleToken({ kind: 'creature', instanceId: card.instanceId, token: 'damage' })}
          onPointerInteract={onPointerInteract}
        />
      )}

      {/* Burn token */}
      {burnTex && (
        <mesh
          position={[-CARD_W / 2 + 12, 3, -CARD_H / 2 + 14]}
          geometry={TOKEN_DISC_GEO}
          onPointerDown={(e) => {
            if (!burnRemovable || e.nativeEvent.button !== 0) return;
            onPointerInteract();
            e.stopPropagation();
          }}
          onClick={(e) => {
            if (!burnRemovable || e.nativeEvent.button !== 0) return;
            e.stopPropagation();
            onToggleToken({ kind: 'creature', instanceId: card.instanceId, token: 'burn' });
          }}
        >
          <meshLambertMaterial
            key={burnTex.uuid}
            map={burnTex}
            emissive={burnRemovable ? '#fbbf24' : '#000000'}
            emissiveIntensity={burnRemovable ? 0.48 : 0}
          />
        </mesh>
      )}

      {/* Bonus ATK modifier token */}
      {atkModTex && (
        <mesh
          position={[-CARD_W / 2 + 12, 3, 0]}
          geometry={TOKEN_DISC_GEO}
          onClick={(e) => {
            if (!atkRemovable || e.nativeEvent.button !== 0) return;
            e.stopPropagation();
            onToggleToken({ kind: 'creature', instanceId: card.instanceId, token: 'attack_token' });
          }}
        >
          <meshLambertMaterial
            key={atkModTex.uuid}
            map={atkModTex}
            emissive={atkRemovable ? '#fbbf24' : '#000000'}
            emissiveIntensity={atkRemovable ? 0.48 : 0}
          />
        </mesh>
      )}

      {/* Bonus DEF modifier token */}
      {defModTex && (
        <mesh
          position={[CARD_W / 2 - 12, 3, 0]}
          geometry={TOKEN_DISC_GEO}
          onClick={(e) => {
            if (!defRemovable || e.nativeEvent.button !== 0) return;
            e.stopPropagation();
            onToggleToken({ kind: 'creature', instanceId: card.instanceId, token: 'defense_token' });
          }}
        >
          <meshLambertMaterial
            key={defModTex.uuid}
            map={defModTex}
            emissive={defRemovable ? '#fbbf24' : '#000000'}
            emissiveIntensity={defRemovable ? 0.48 : 0}
          />
        </mesh>
      )}
    </group>
  );
}
