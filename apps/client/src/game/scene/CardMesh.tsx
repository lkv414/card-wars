import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { CardView, PlayerView } from '@card-wars/protocol';
import { catalog } from '@card-wars/content';
import { CARD_H, CARD_T, CARD_W, FROST_D, NO_RAYCAST, TOKEN_D, TOKEN_T, slotLocalZ } from './layout';
import { cardBackTexture, cardTexture, frostTexture, registerTextureDisposer, tokenTexture } from './textures';
import { markCardPointerDown, sendCommand, setUi, showHint, useGame } from '../../store';
import { activeAbilityOf, pick, selectActiveAsk, startForActive, startForPending, validTargets } from '../targeting';
import { DamagePile } from './DamagePile';
import { StatusRibbon } from './StatusRibbon';
import { triggerHapticVibration } from '../hud/useLongPress';

const HOLD_MS = 650; // deliberate floop hold ~650ms so drag-and-drop never triggers floop by accident
const HINT_HOLD_MS = 360; // feedback when holding a card that cannot floop
const FLIP_ANIM_MS = 620; // smooth 3D jump + turn animation when card floops/unfloops
const DRAG_THRESHOLD_PX = 16; // protects against micro-jitter while still entering drag smoothly
const DRAG_LIFT_Y = 34; // card lift height while dragging
const sharedEdgeMat = new THREE.MeshLambertMaterial({ color: '#2a3545' });

function findBoardCardDamage(view: PlayerView, instanceId: string): number {
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (const z of p.zones) {
      if (z.creature?.instanceId === instanceId) return z.creature.damage;
      if (z.building?.instanceId === instanceId) return z.building.damage;
    }
  }
  return 0;
}

/** Field card: 63×89 box with scan and back; floop = 90° counter-clockwise rotation with 3D lift. */
export function CardMesh({
  card,
  view,
  isMe,
  slot,
  zone,
}: {
  card: CardView;
  view: PlayerView;
  isMe: boolean;
  slot: 'creature' | 'building' | 'companion';
  zone?: number;
}) {
  const holder = useRef<THREE.Group>(null); // position: base slot or following drag
  const group = useRef<THREE.Group>(null); // floop rotation & 3D hop
  const ring = useRef<THREE.Mesh>(null);
  const pendingPress = useRef<{ startX: number; startY: number } | null>(null);
  const floopTimer = useRef<number | null>(null);
  const holdActionRef = useRef<() => void>(() => {});
  const prevFlipped = useRef<boolean>(card.flipped);
  const flipAnimStart = useRef<number | null>(null);
  const baseTarget = useMemo(() => new THREE.Vector3(), []);
  const cardMeta = useMemo(() => catalog.getCard(card.cardId), [card.cardId]);
  const texture = useMemo(() => cardTexture(card.cardId), [card.cardId]);
  const back = useMemo(() => cardBackTexture(), []);
  const faceMaterial = useMemo(() => new THREE.MeshLambertMaterial({ map: texture }), [texture]);
  const materials = useMemo(
    () => [
      sharedEdgeMat, // +x
      sharedEdgeMat, // -x
      faceMaterial, // +y
      new THREE.MeshLambertMaterial({ map: back }), // -y (back)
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

  const basePosition = useMemo<[number, number, number]>(
    () => [0, 2.5, slotLocalZ(slot)],
    [slot],
  );
  const me = view.players[view.me]!;
  const myMain =
    view.activePlayers.includes(view.me) &&
    !me.battleReady &&
    view.status === 'running' &&
    view.phase === 'main';

  const activeMeta = useMemo(() => cardMeta?.abilities?.find((a) => a.kind === 'active') ?? null, [cardMeta]);
  const ability = activeAbilityOf(card.cardId);
  const hasAbility = ability !== null;
  const abilityCost = activeMeta?.cost ?? 0;
  const firstRoundForbidden =
    view.round === 1 &&
    (view.mode === 'teams'
      ? view.teamVariant === 'neighbors'
        ? view.order.indexOf(view.me) < 3
        : true
      : view.me === view.order[0]);

  const canDrag = isMe && myMain && Boolean(view.simplifiedDiscard); // drag from field only in simplified discard mode
  const canHold = isMe && myMain && hasAbility && !card.flipped && !firstRoundForbidden && me.actions >= abilityCost;
  const slotZ = slotLocalZ(slot);
  const invalidate = useThree((s) => s.invalidate);

  // Trigger 3D hop + spin animation whenever `card.flipped` changes.
  useEffect(() => {
    if (prevFlipped.current !== card.flipped) {
      prevFlipped.current = card.flipped;
      flipAnimStart.current = performance.now();
      invalidate();
    }
  }, [card.flipped, invalidate]);

  const longPressTimer = useRef<number | null>(null);
  const didLongPressRef = useRef(false);
  const justTriggeredFloopRef = useRef(false);
  const tapStartRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const clearFloopTimer = () => {
    if (floopTimer.current !== null) {
      clearTimeout(floopTimer.current);
      floopTimer.current = null;
    }
  };

  holdActionRef.current = () => {
    clearFloopTimer();
    clearLongPress();
    pendingPress.current = null;
    const holding = useGame.getState().ui.holdingFloop;
    if (holding?.instanceId !== card.instanceId) return;
    setUi({ holdingFloop: null });
    if (canHold) {
      justTriggeredFloopRef.current = true;
      if (ability) {
        const state = startForActive(view, 'floop', card.instanceId, card.cardId);
        if (state) {
          setUi({ targeting: state });
          return;
        }
      }
      sendCommand({ type: 'floop', player: view.me, instanceId: card.instanceId });
      return;
    }
    if (card.flipped) {
      showHint('Эта карта уже флипнута в этом ходу');
    } else if (!hasAbility) {
      showHint(`У карты «${cardMeta?.name ?? card.cardId}» нет активного Флюпа («ПРИЕМ») — её способность пассивная`);
    } else if (firstRoundForbidden) {
      showHint('По правилам первого круга первый игрок не может делать Флюп');
    } else if (me.actions < abilityCost) {
      showHint(`Недостаточно действий для Флюпа (нужно: ${abilityCost})`);
    }
  };

  // Hold -> drag: moving past threshold cancels floop and starts drag;
  // holding still triggers floop reliably via timer + progress ring.
  useEffect(() => {
    if (!canDrag) return;
    const onMove = (e: PointerEvent) => {
      const press = pendingPress.current;
      if (!press) return;
      if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      clearLongPress();
      clearFloopTimer();
      pendingPress.current = null;
      setUi({
        holdingFloop: null,
        dragging: card.instanceId,
        draggingFrom: 'field',
        draggingOverZone: null,
        draggingOverDiscard: false,
        dragPoint: null,
      });
      invalidate();
    };
    const onUp = () => {
      clearLongPress();
      clearFloopTimer();
      pendingPress.current = null;
      const holding = useGame.getState().ui.holdingFloop;
      if (holding?.instanceId === card.instanceId) {
        setUi({ holdingFloop: null });
      }
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      clearLongPress();
      clearFloopTimer();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [canDrag, card.instanceId, invalidate]);

  useFrame((_, delta) => {
    const now = performance.now();
    const ui = useGame.getState();
    const holding = ui.ui.holdingFloop;
    const isHoldingMe = holding?.instanceId === card.instanceId;
    const holdElapsed = isHoldingMe ? now - holding!.startedAt : 0;
    const holdProgress = isHoldingMe ? Math.min(1, holdElapsed / HOLD_MS) : 0;

    // Floop: counter-clockwise 90° rotation + 3D hop animation when flipping/unflipping.
    if (group.current) {
      const targetRot = card.flipped ? Math.PI / 2 : 0;
      const diffRot = targetRot - group.current.rotation.y;

      let hopY = 0;
      let tiltX = 0;
      let tiltZ = 0;
      if (flipAnimStart.current !== null) {
        const ft = Math.min(1, (now - flipAnimStart.current) / FLIP_ANIM_MS);
        hopY = Math.sin(ft * Math.PI) * 32;
        tiltX = -Math.sin(ft * Math.PI) * 0.28;
        tiltZ = Math.sin(ft * Math.PI * 2) * 0.32;
        if (ft >= 1) flipAnimStart.current = null;
        invalidate();
      } else if (isHoldingMe && canHold) {
        // Subtle lift while charging floop
        hopY = holdProgress * 12;
        tiltX = -holdProgress * 0.1;
      }

      group.current.position.y = hopY;
      group.current.rotation.x = tiltX;
      group.current.rotation.z = tiltZ;

      if (Math.abs(diffRot) > 0.004) {
        group.current.rotation.y += diffRot * (1 - Math.exp(-15 * delta));
        invalidate();
      } else {
        group.current.rotation.y = targetRot;
      }
    }

    // Drag from field: card lifts and follows the pointer (world -> local).
    if (holder.current) {
      const draggingMe =
        ui.ui.dragging === card.instanceId && ui.ui.draggingFrom === 'field' && ui.ui.dragPoint;
      if (draggingMe) {
        const target = new THREE.Vector3(ui.ui.dragPoint!.x, DRAG_LIFT_Y, ui.ui.dragPoint!.z);
        holder.current.parent!.worldToLocal(target);
        if (holder.current.position.distanceTo(target) > 0.1) {
          holder.current.position.lerp(target, 1 - Math.exp(-25 * delta));
          invalidate();
        }
      } else {
        baseTarget.set(basePosition[0], basePosition[1], basePosition[2]);
        if (holder.current.position.distanceTo(baseTarget) > 0.1) {
          holder.current.position.lerp(baseTarget, 1 - Math.exp(-21 * delta));
          invalidate();
        } else if (holder.current.position.distanceTo(baseTarget) > 0.001) {
          holder.current.position.copy(baseTarget);
          invalidate();
        }
      }
    }

    // Hold progress ring; at full circle — trigger floop (or explain why floop is unavailable).
    if (ring.current) {
      ring.current.visible = isHoldingMe;
      if (isHoldingMe) {
        const material = ring.current.material as THREE.MeshBasicMaterial;
        if (canHold) {
          material.color.set('#48d9a0');
          const s = 0.4 + holdProgress * 0.9;
          ring.current.scale.set(s, s, s);
          material.opacity = 0.4 + holdProgress * 0.55;
          invalidate();
          if (holdProgress >= 1) {
            holdActionRef.current();
          }
        } else {
          material.color.set('#f6ad55');
          const p = Math.min(1, holdElapsed / HINT_HOLD_MS);
          const s = 0.4 + p * 0.55;
          ring.current.scale.set(s, s, s);
          material.opacity = 0.45 + p * 0.4;
          invalidate();
          if (holdElapsed >= HINT_HOLD_MS) {
            holdActionRef.current();
          }
        }
      }
    }
  });

  // Target selection, Variant-2 unfreeze, and 3D damage_distribution modes.
  const targeting = useGame((st) => st.ui.targeting);
  const unfreezeMode = useGame((st) => st.ui.unfreezeMode);
  const damageDraft = useGame((st) => st.ui.damageDraft);
  const damageInputStep = useGame((st) => st.ui.damageInputStep);

  const currentAsk = selectActiveAsk(view, targeting);
  const isTarget =
    currentAsk &&
    (currentAsk.kind.includes('creature') ||
      currentAsk.kind.includes('building') ||
      currentAsk.kind === 'visible_card')
      ? validTargets(
          view,
          currentAsk,
          targeting?.sourceInstanceId ?? view.pending?.instanceId ?? null,
          targeting?.collected ?? [],
        ).some((c) => (c.kind === 'creature' || c.kind === 'card') && c.instanceId === card.instanceId)
      : false;

  const cardZone =
    zone ??
    (isMe
      ? me.zones.findIndex(
          (z) => z.creature?.instanceId === card.instanceId || z.building?.instanceId === card.instanceId,
        )
      : -1);
  const isUnfreezeFieldTarget =
    Boolean(view.simplifiedDiscard) &&
    Boolean(unfreezeMode) &&
    isMe &&
    myMain &&
    !view.pending &&
    (slot === 'creature' || slot === 'building') &&
    cardZone >= 0 &&
    cardZone !== unfreezeMode!.zone;

  const isDamageDistMode =
    currentAsk?.kind === 'damage_distribution' && (!view.pending || view.pending.player === view.me);
  const ddTargetIds = useMemo(() => {
    if (!isDamageDistMode) return [] as string[];
    if (view.pending?.damageDistribution?.targetIds) {
      return view.pending.damageDistribution.targetIds;
    }
    return me.zones.flatMap((z) => (z.creature ? [z.creature.instanceId] : []));
  }, [isDamageDistMode, view.pending?.damageDistribution?.targetIds, me.zones]);
  const ddTargetIdsKey = ddTargetIds.join('|');
  const ddMode = view.pending?.damageDistribution?.mode ?? currentAsk?.mode ?? 'reassign';
  const ddAllowLethal = view.pending?.damageDistribution?.allowLethal ?? false;
  const ddTotalToAdd = view.pending?.damageDistribution?.totalToAdd;
  const isDamageTarget = isDamageDistMode && ddTargetIds.includes(card.instanceId);

  // Sync/initialize damageDraft when damage_distribution starts, is reset, or ends.
  useEffect(() => {
    if (!isDamageDistMode) {
      if (useGame.getState().ui.damageDraft !== null) {
        setUi({ damageDraft: null });
      }
      return;
    }
    if (!isDamageTarget) return;
    const cur = useGame.getState().ui.damageDraft;
    const isStale =
      !cur ||
      Object.keys(cur).length !== ddTargetIds.length ||
      ddTargetIds.some((id) => cur[id] === undefined);
    if (isStale) {
      const initial: Record<string, number> = {};
      for (const id of ddTargetIds) {
        initial[id] = findBoardCardDamage(view, id);
      }
      setUi({ damageDraft: initial });
    }
  }, [isDamageDistMode, isDamageTarget, ddTargetIdsKey, damageDraft, view]);

  const applyDamageDelta = (delta: number) => {
    if (!isDamageTarget) return;
    const ui = useGame.getState().ui;
    const currentDraft: Record<string, number> = { ...(ui.damageDraft ?? {}) };
    for (const id of ddTargetIds) {
      if (currentDraft[id] === undefined) {
        currentDraft[id] = findBoardCardDamage(view, id);
      }
    }
    const min = ddMode === 'add' ? card.damage : 0;
    const max = ddAllowLethal ? 999 : Math.max(min, card.effDefense - 1);
    const curVal = currentDraft[card.instanceId] ?? card.damage;

    if (delta > 0) {
      const currentSum = ddTargetIds.reduce((sum, id) => sum + (currentDraft[id] ?? 0), 0);
      const baseSum = ddTargetIds.reduce((sum, id) => sum + findBoardCardDamage(view, id), 0);
      const budgetSum =
        ddMode === 'add'
          ? ddTotalToAdd !== undefined
            ? baseSum + ddTotalToAdd
            : Infinity
          : baseSum;
      const remaining = budgetSum - currentSum;
      if (remaining <= 0) {
        showHint(
          ddMode === 'add'
            ? `Весь урон (${ddTotalToAdd ?? 0}) уже распределён`
            : 'Сначала снимите урон с другого существа (ПКМ или −1)',
        );
        return;
      }
      if (curVal >= max) {
        showHint('Нельзя добивать существо этим эффектом');
        return;
      }
      const step = Math.min(delta, remaining, max - curVal);
      if (step <= 0) return;
      currentDraft[card.instanceId] = curVal + step;
    } else if (delta < 0) {
      const nextVal = Math.max(min, curVal + delta);
      if (nextVal === curVal) return;
      currentDraft[card.instanceId] = nextVal;
    }
    setUi({ damageDraft: currentDraft });
    invalidate();
  };

  const draftDamage = isDamageTarget ? (damageDraft?.[card.instanceId] ?? card.damage) : card.damage;
  const draftDelta = isDamageTarget ? draftDamage - card.damage : 0;

  const openZoom = () => {
    setUi({
      zoomedCard: {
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
      },
    });
  };

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (justTriggeredFloopRef.current) {
      justTriggeredFloopRef.current = false;
      tapStartRef.current = null;
      event.stopPropagation();
      return;
    }
    if (didLongPressRef.current) {
      didLongPressRef.current = false;
      tapStartRef.current = null;
      event.stopPropagation();
      return;
    }
    if (event.nativeEvent.button !== 0) return;

    if (isDamageDistMode && isDamageTarget) {
      tapStartRef.current = null;
      event.stopPropagation();
      applyDamageDelta(damageInputStep);
      return;
    }

    if (isUnfreezeFieldTarget && unfreezeMode) {
      tapStartRef.current = null;
      event.stopPropagation();
      if (!unfreezeMode.playInstanceId) {
        sendCommand({
          type: 'discard_from_field',
          player: view.me,
          instanceId: card.instanceId,
          unfreezeZone: unfreezeMode.zone,
        });
        setUi({ unfreezeMode: null, selectedHand: null, hoveredHand: null });
        return;
      }
      const played = view.myHand.find((c) => c.instanceId === unfreezeMode.playInstanceId);
      if (!played) {
        setUi({ unfreezeMode: null });
        return;
      }
      const nextTargeting = startForActive(
        view,
        'play_card',
        unfreezeMode.playInstanceId,
        played.cardId,
        unfreezeMode.zone,
        card.instanceId,
      );
      if (nextTargeting) {
        setUi({ targeting: nextTargeting, unfreezeMode: null, selectedHand: null, hoveredHand: null });
      } else {
        sendCommand({
          type: 'play_card',
          player: view.me,
          instanceId: unfreezeMode.playInstanceId,
          zone: unfreezeMode.zone,
          unfreezeWith: card.instanceId,
        });
        setUi({ unfreezeMode: null, selectedHand: null, hoveredHand: null });
      }
      return;
    }

    if (currentAsk && isTarget) {
      tapStartRef.current = null;
      event.stopPropagation();
      const ui = useGame.getState().ui;
      const activeTargeting = ui.targeting ?? (view.pending ? startForPending(view, view.pending) : null);
      if (!activeTargeting) return;
      const pickKind = currentAsk.kind === 'visible_card' ? 'card' : 'creature';
      const result = pick(view, activeTargeting, { kind: pickKind, instanceId: card.instanceId });
      if (!result.accepted) return;
      if (result.command) {
        sendCommand(result.command);
        setUi({ targeting: result.nextState ?? null });
      } else if (result.nextState) {
        setUi({ targeting: result.nextState });
      }
      return;
    }
    const start = tapStartRef.current;
    tapStartRef.current = null;
    if (
      !targeting &&
      !unfreezeMode &&
      !isDamageDistMode &&
      start &&
      Math.hypot(event.nativeEvent.clientX - start.x, event.nativeEvent.clientY - start.y) <= 10
    ) {
      event.stopPropagation();
      openZoom();
    }
  };

  const startHold = (event: ThreeEvent<PointerEvent>) => {
    if (event.nativeEvent.button !== 0) return;
    markCardPointerDown();
    clearLongPress();
    didLongPressRef.current = false;
    tapStartRef.current = { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY };
    const ui = useGame.getState().ui;
    const inPickMode = Boolean(ui.targeting || ui.unfreezeMode || isDamageDistMode);
    if (!canDrag || inPickMode) {
      // Keep 450ms touch long-press zoom active even during targeting / damage_distribution / unfreeze.
      longPressTimer.current = window.setTimeout(() => {
        didLongPressRef.current = true;
        triggerHapticVibration(30);
        openZoom();
        longPressTimer.current = null;
      }, 450);
      return;
    }

    event.stopPropagation();
    clearFloopTimer();
    pendingPress.current = { startX: event.nativeEvent.clientX, startY: event.nativeEvent.clientY };
    setUi({
      holdingFloop: {
        instanceId: card.instanceId,
        startedAt: performance.now(),
        startX: event.nativeEvent.clientX,
        startY: event.nativeEvent.clientY,
      },
      selectedHand: null,
    });
    floopTimer.current = window.setTimeout(
      () => holdActionRef.current(),
      canHold ? HOLD_MS : HINT_HOLD_MS,
    );
    invalidate();
  };

  const cancelHold = () => {
    clearLongPress();
    clearFloopTimer();
    pendingPress.current = null;
    const holding = useGame.getState().ui.holdingFloop;
    if (holding?.instanceId === card.instanceId) setUi({ holdingFloop: null });
  };

  const isReadyCreature = slot === 'creature' && !card.flipped && (view.phase === 'combat' || (isMe && myMain));

  useEffect(() => {
    return () => {
      clearLongPress();
      if (useGame.getState().ui.hoveredCreatureInstanceId === card.instanceId) {
        setUi({ hoveredCreatureInstanceId: null });
      }
    };
  }, [card.instanceId]);

  return (
    <group ref={holder} position={basePosition}>
      <group
        ref={group}
        onClick={handleClick}
        onPointerDown={startHold}
        onPointerMove={(e) => {
          if (longPressTimer.current !== null && tapStartRef.current) {
            if (Math.hypot(e.nativeEvent.clientX - tapStartRef.current.x, e.nativeEvent.clientY - tapStartRef.current.y) > 10) {
              clearLongPress();
            }
          }
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onPointerOver={() => {
          setUi({
            hoveredCreatureInstanceId: isReadyCreature ? card.instanceId : null,
          });
          invalidate();
        }}
        onPointerOut={() => {
          clearLongPress();
          if (useGame.getState().ui.hoveredCreatureInstanceId === card.instanceId) {
            setUi({ hoveredCreatureInstanceId: null });
            invalidate();
          }
        }}
        onContextMenu={(e) => {
          e.stopPropagation();
          e.nativeEvent.preventDefault();
          if (isDamageDistMode && isDamageTarget) {
            applyDamageDelta(-1);
            return;
          }
          openZoom();
        }}
      >
        <mesh material={materials}>
          <boxGeometry args={[CARD_W, CARD_T, CARD_H]} />
        </mesh>
        {/* Hitbox plane above tokens so holding/clicking the center of a damaged card never misses */}
        <mesh position={[0, CARD_T + TOKEN_T + 1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[CARD_W + 6, CARD_H + 6]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
      {/* 3D Status Ribbons: "ФЛЮП" (green) or "АТАКОВАЛ" (red) above creatures (docs/AUDIT-KIBERBUS-UIUX.md §3.2, §8 Этап 4).
          Mounted on holder (not group) so it remains horizontal and directly readable without inheriting 90deg tap rotation */}
      {slot === 'creature' && card.flipped && (
        <StatusRibbon status={view.phase === 'combat' ? 'attack' : 'floop'} />
      )}
      {canDrag && (
        <mesh ref={ring} position={[0, 18, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false} raycast={NO_RAYCAST} renderOrder={999}>
          <ringGeometry args={[42, 52, 36]} />
          <meshBasicMaterial color="#48d9a0" transparent opacity={0.78} side={THREE.DoubleSide} depthTest={false} />
        </mesh>
      )}
      {/* Аффорданс доступного флюпа (мягкое золотисто-зеленое свечение) */}
      {canHold && !card.flipped && !isTarget && !isUnfreezeFieldTarget && !isDamageTarget && !targeting && !unfreezeMode && !isDamageDistMode && (
        <mesh position={[0, 1.4, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 6, CARD_H + 6]} />
          <meshBasicMaterial color="#48d9a0" transparent opacity={0.22} />
        </mesh>
      )}
      {isTarget && (
        <mesh position={[0, 2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 12, CARD_H + 12]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.45} />
        </mesh>
      )}
      {isUnfreezeFieldTarget && (
        <mesh position={[0, 2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 12, CARD_H + 12]} />
          <meshBasicMaterial color="#22d3ee" transparent opacity={0.45} />
        </mesh>
      )}
      {isDamageTarget && (
        <mesh position={[0, 2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[CARD_W + 12, CARD_H + 12]} />
          <meshBasicMaterial
            color={draftDelta !== 0 ? '#f59e0b' : '#fb923c'}
            transparent
            opacity={draftDelta !== 0 ? 0.55 : 0.35}
          />
        </mesh>
      )}
      {card.damage > 0 && <DamagePile instanceId={card.instanceId} damage={card.damage} slotZ={slotZ} />}
      {card.shield > 0 && <ShieldBadge shield={card.shield} />}
      {((slot === 'creature' &&
        (card.bonusAttack !== 0 || card.bonusDefense !== 0 || card.burnTokens > 0 || card.damage > 0)) ||
        isDamageTarget) && (
        <LiveStatsStrip
          attack={card.effAttack}
          defense={Math.max(0, card.effDefense - draftDamage)}
          burnTokens={card.burnTokens}
          draftDelta={draftDelta}
        />
      )}
    </group>
  );
}

/** "1"/"3" token mesh (also used for hero lives). */
function TokenMesh({ face, y }: { face: 1 | 3; y: number }) {
  return (
    <mesh position={[0, y, 0]} raycast={NO_RAYCAST}>
      <cylinderGeometry args={[TOKEN_D / 2, TOKEN_D / 2, TOKEN_T, 20]} />
      <meshLambertMaterial map={tokenTexture(face)} />
    </mesh>
  );
}
export { TokenMesh };

/** Frost token on a frozen land corner; clickable by owner during main phase to enter unfreezeMode. */
export function FrostToken({
  canUnfreeze = false,
  isSelected = false,
  onSelect,
  onBlockedClick,
}: {
  canUnfreeze?: boolean;
  isSelected?: boolean;
  onSelect?: () => void;
  onBlockedClick?: () => void;
}) {
  const showHighlight = canUnfreeze || isSelected;
  const interactive = Boolean(onSelect || onBlockedClick);
  return (
    <group>
      <mesh position={[0, 0, 0]} raycast={NO_RAYCAST}>
        <cylinderGeometry args={[FROST_D / 2, FROST_D / 2, TOKEN_T, 20]} />
        <meshLambertMaterial
          map={frostTexture()}
          emissive={showHighlight ? '#0891b2' : '#000000'}
          emissiveIntensity={isSelected ? 0.65 : canUnfreeze ? 0.35 : 0}
        />
      </mesh>
      {showHighlight && (
        <mesh position={[0, -2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <ringGeometry args={[FROST_D / 2 + 1.5, FROST_D / 2 + (isSelected ? 7.5 : 5.5), 24]} />
          <meshBasicMaterial
            color={isSelected ? '#67e8f9' : '#22d3ee'}
            transparent
            opacity={isSelected ? 0.95 : 0.72}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}
      {interactive && (
        <mesh
          position={[0, 1, 0]}
          onPointerDown={(e) => {
            if (e.nativeEvent.button !== 0) return;
            markCardPointerDown();
            e.stopPropagation();
          }}
          onClick={(e) => {
            if (e.nativeEvent.button !== 0) return;
            markCardPointerDown();
            e.stopPropagation();
            if (canUnfreeze) onSelect?.();
            else onBlockedClick?.();
          }}
        >
          <cylinderGeometry args={[FROST_D / 2 + 10, FROST_D / 2 + 10, 12, 16]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

const shieldBadgeCache = new Map<number, THREE.CanvasTexture>();
function shieldBadgeTexture(shield: number): THREE.CanvasTexture {
  const existing = shieldBadgeCache.get(shield);
  if (existing) return existing;
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0ea5e9';
  ctx.beginPath();
  ctx.arc(48, 48, 42, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#e0f2fe';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(shield), 48, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  shieldBadgeCache.set(shield, tex);
  return tex;
}

function ShieldBadge({ shield }: { shield: number }) {
  const tex = useMemo(() => shieldBadgeTexture(shield), [shield]);
  return (
    <mesh position={[-CARD_W / 2 + 10, 7, -CARD_H / 2 + 14]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
      <circleGeometry args={[12, 20]} />
      <meshBasicMaterial map={tex} transparent />
    </mesh>
  );
}

const liveStatsCache = new Map<string, THREE.CanvasTexture>();

registerTextureDisposer(() => {
  for (const tex of shieldBadgeCache.values()) tex.dispose();
  shieldBadgeCache.clear();
  for (const tex of liveStatsCache.values()) tex.dispose();
  liveStatsCache.clear();
});

function liveStatsTexture(
  attack: number,
  defense: number,
  burnTokens: number,
  draftDelta: number = 0,
): THREE.CanvasTexture {
  const hasDelta = draftDelta !== 0;
  const key = hasDelta ? `${attack}/${defense}/${burnTokens}/d${draftDelta}` : `${attack}/${defense}/${burnTokens}`;
  const existing = liveStatsCache.get(key);
  if (existing) return existing;
  const W = hasDelta ? 236 : 192;
  const H = 56;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = hasDelta ? 'rgba(15, 23, 42, 0.94)' : 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, 48, 12);
  ctx.fill();
  ctx.lineWidth = hasDelta ? 4 : 3;
  ctx.strokeStyle = hasDelta
    ? draftDelta > 0
      ? '#facc15'
      : '#4ade80'
    : 'rgba(248, 250, 252, 0.25)';
  ctx.stroke();
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#f87171';
  ctx.fillText(`⚔${attack}`, 16, 29);
  ctx.fillStyle = '#60a5fa';
  ctx.fillText(`♥${defense}`, hasDelta ? 78 : 86, 29);
  if (burnTokens > 0) {
    ctx.fillStyle = '#fb923c';
    ctx.fillText(`🔥${burnTokens}`, hasDelta ? 134 : 144, 29);
  }
  if (hasDelta) {
    const deltaLabel = draftDelta > 0 ? `+${draftDelta}` : String(draftDelta);
    ctx.textAlign = 'right';
    ctx.font = '900 28px system-ui, sans-serif';
    ctx.fillStyle = draftDelta > 0 ? '#fde047' : '#4ade80';
    ctx.fillText(deltaLabel, W - 14, 29);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  liveStatsCache.set(key, tex);
  return tex;
}

function LiveStatsStrip({
  attack,
  defense,
  burnTokens,
  draftDelta = 0,
}: {
  attack: number;
  defense: number;
  burnTokens: number;
  draftDelta?: number;
}) {
  const tex = useMemo(
    () => liveStatsTexture(attack, defense, burnTokens, draftDelta),
    [attack, defense, burnTokens, draftDelta],
  );
  const planeW = draftDelta !== 0 ? 62 : 52;
  return (
    <mesh position={[0, 7.2, CARD_H / 2 - 11]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
      <planeGeometry args={[planeW, 15]} />
      <meshBasicMaterial map={tex} transparent />
    </mesh>
  );
}
