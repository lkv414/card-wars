import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { AbsorbedCardView, CardView, PlayerView } from '@card-wars/protocol';
import { catalog } from '@card-wars/content';
import { CARD_H, CARD_T, CARD_W, FROST_D, NO_RAYCAST, TOKEN_D, TOKEN_T, slotLocalZ } from './layout';
import { MESH_RAYCAST } from './sharedResources';
import {
  burnTokenTexture,
  cardBackTexture,
  cardTexture,
  frostTexture,
  modifierTokenTexture,
  registerTextureDisposer,
  tokenTexture,
} from './textures';
import {
  draftedTokenRemovalCount,
  markCardPointerDown,
  sendCommand,
  setUi,
  showHint,
  stepTokenRemovalDraft,
  useGame,
  type TokenRemovalTargetRef,
} from '../../store';
import { getDragPoint, setDragPoint } from './dragPointRef';
import {
  activeAbilityOf,
  pick,
  resolveTokenRemovalSpec,
  selectActiveAsk,
  startForActive,
  startForPending,
  validTargets,
} from '../targeting';
import { DamagePile } from './DamagePile';
import { StatusRibbon } from './StatusRibbon';

const HOLD_MS = 650; // deliberate floop hold ~650ms so drag-and-drop never triggers floop by accident
const HINT_HOLD_MS = 360; // feedback when holding a card that cannot floop
const DOUBLE_TAP_MS = 380; // double-tap window for card zoom (keeps hold-to-floop conflict-free)
const FLIP_ANIM_MS = 620; // smooth 3D jump + turn animation when card floops/unfloops
const DRAG_THRESHOLD_PX = 16; // protects against micro-jitter while still entering drag smoothly
const DRAG_LIFT_Y = 34; // card lift height while dragging
const sharedEdgeMat = new THREE.MeshLambertMaterial({ color: '#2a3545' });
const FIELD_CARD_BOX_GEO = new THREE.BoxGeometry(CARD_W, CARD_T, CARD_H);
const FIELD_HITBOX_GEO = new THREE.PlaneGeometry(CARD_W + 6, CARD_H + 6);
const FIELD_HITBOX_MAT = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
const TOKEN_SHARED_GEO = new THREE.CylinderGeometry(TOKEN_D / 2, TOKEN_D / 2, TOKEN_T, 20);
const STATUS_DISC_GEO = new THREE.CylinderGeometry(11.5, 11.5, 2.6, 20);
const STATUS_RING_GEO = new THREE.RingGeometry(12.5, 15.8, 24);
const STATUS_HITBOX_GEO = new THREE.CylinderGeometry(15.5, 15.5, 10, 16);

function findBoardCardDamage(view: PlayerView, instanceId: string): number {
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (const z of p.zones) {
      if (z.creature?.instanceId === instanceId) return z.creature.damage;
      if (z.building?.instanceId === instanceId) return z.building.damage;
      const bMatch = z.buildings?.find((b) => b.instanceId === instanceId);
      if (bMatch) return bMatch.damage;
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
  buildingOffset,
}: {
  card: CardView;
  view: PlayerView;
  isMe: boolean;
  slot: 'creature' | 'building' | 'companion';
  zone?: number;
  buildingOffset?: [number, number, number];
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
  const dragTarget = useMemo(() => new THREE.Vector3(), []);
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

  const bx = buildingOffset?.[0] ?? 0;
  const by = buildingOffset?.[1] ?? 0;
  const bz = buildingOffset?.[2] ?? 0;
  const absorbedCount = slot === 'creature' ? (card.absorbed?.length ?? 0) : 0;
  const absorbedLift = absorbedCount > 0 ? Math.min(4, absorbedCount) * 1.2 : 0;

  const basePosition = useMemo<[number, number, number]>(
    () => [bx, 2.5 + by + absorbedLift, slotLocalZ(slot) + bz],
    [bx, by, bz, absorbedLift, slot],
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
  const lastAlive = useMemo(() => {
    for (let i = view.order.length - 1; i >= 0; i--) {
      const pid = view.order[i]!;
      if (!view.players[pid]?.eliminated) return pid;
    }
    return view.order[view.order.length - 1];
  }, [view.order, view.players]);
  const isTeammateCompanion =
    slot === 'companion' &&
    view.mode === 'teams' &&
    me.teamId !== null &&
    view.order.some(
      (pid) =>
        pid !== view.me &&
        view.players[pid]?.teamId === me.teamId &&
        view.players[pid]?.companion?.instanceId === card.instanceId,
    );
  const canControl = isMe || isTeammateCompanion;
  const firstRoundForbidden =
    view.round === 1 &&
    (view.mode === 'teams'
      ? view.teamVariant === 'neighbors'
        ? view.order.indexOf(view.me) < 3
        : true
      : view.me !== lastAlive);

  const canDrag = isMe && myMain && Boolean(view.simplifiedDiscard); // drag from field only in simplified discard mode
  const canHold = canControl && myMain && hasAbility && !card.flipped && !firstRoundForbidden && me.actions >= abilityCost;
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

  const justTriggeredFloopRef = useRef(false);
  const tapStartRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; at: number } | null>(null);

  const clearFloopTimer = () => {
    if (floopTimer.current !== null) {
      clearTimeout(floopTimer.current);
      floopTimer.current = null;
    }
  };

  holdActionRef.current = () => {
    clearFloopTimer();
    tapStartRef.current = null;
    lastTapRef.current = null;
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
    if (!canControl) return;
    const onMove = (e: PointerEvent) => {
      const press = pendingPress.current;
      if (!press) return;
      if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      tapStartRef.current = null;
      lastTapRef.current = null;
      clearFloopTimer();
      pendingPress.current = null;
      if (!canDrag) {
        setUi({ holdingFloop: null });
        if (!view.simplifiedDiscard) {
          showHint('В режиме «Сброс по правилам» карты со стола нельзя сбрасывать без замены');
        }
        invalidate();
        return;
      }
      setDragPoint(null);
      setUi({
        holdingFloop: null,
        dragging: card.instanceId,
        draggingFrom: 'field',
        draggingOverZone: null,
        draggingOverDiscard: false,
      });
      invalidate();
    };
    const onUp = () => {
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
      clearFloopTimer();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [canControl, canDrag, card.instanceId, invalidate, view.simplifiedDiscard]);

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
      const dp = getDragPoint();
      const draggingMe =
        ui.ui.dragging === card.instanceId && ui.ui.draggingFrom === 'field' && dp;
      if (draggingMe) {
        dragTarget.set(dp.x, DRAG_LIFT_Y, dp.z);
        holder.current.parent!.worldToLocal(dragTarget);
        if (holder.current.position.distanceTo(dragTarget) > 0.1) {
          holder.current.position.lerp(dragTarget, 1 - Math.exp(-25 * delta));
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
          if (holdProgress < 1) invalidate();
        } else {
          material.color.set('#f6ad55');
          const p = Math.min(1, holdElapsed / HINT_HOLD_MS);
          const s = 0.4 + p * 0.55;
          ring.current.scale.set(s, s, s);
          material.opacity = 0.45 + p * 0.4;
          if (holdElapsed < HINT_HOLD_MS) invalidate();
        }
      }
    }
  });

  // Target selection, Variant-2 unfreeze, 3D damage_distribution, and interactive token_removal modes.
  const targeting = useGame((st) => st.ui.targeting);
  const unfreezeMode = useGame((st) => st.ui.unfreezeMode);
  const damageDraft = useGame((st) => st.ui.damageDraft);
  const damageInputStep = useGame((st) => st.ui.damageInputStep);
  const tokenRemovalDraft = useGame((st) => st.ui.tokenRemovalDraft);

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
          (z) =>
            z.creature?.instanceId === card.instanceId ||
            z.building?.instanceId === card.instanceId ||
            z.buildings?.some((b) => b.instanceId === card.instanceId),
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

  // Interactive token removal on this creature during `token_removal`
  const tokenRemovalSpec = useMemo(() => {
    if (currentAsk?.kind !== 'token_removal') return null;
    const sourceId =
      view.pending?.player === view.me
        ? (view.pending.instanceId ?? null)
        : (targeting?.sourceInstanceId ?? null);
    const collected = !view.pending && targeting?.mode === 'active' ? targeting.collected : [];
    return resolveTokenRemovalSpec(view, currentAsk, sourceId, collected);
  }, [currentAsk, view, targeting]);

  const removalEntry = useMemo(() => {
    if (slot !== 'creature' || !tokenRemovalSpec) return null;
    return (
      tokenRemovalSpec.targets.find((t) => t.kind === 'creature' && t.instanceId === card.instanceId) ?? null
    );
  }, [slot, tokenRemovalSpec, card.instanceId]);

  const removalTargetRef = useMemo<TokenRemovalTargetRef>(
    () => ({ kind: 'creature', instanceId: card.instanceId }),
    [card.instanceId],
  );
  const draftDamageRemoved = removalEntry ? draftedTokenRemovalCount(tokenRemovalDraft, removalTargetRef, 'damage') : 0;
  const draftBurnRemoved = removalEntry ? draftedTokenRemovalCount(tokenRemovalDraft, removalTargetRef, 'burn') : 0;
  const draftShieldRemoved = removalEntry ? draftedTokenRemovalCount(tokenRemovalDraft, removalTargetRef, 'shield') : 0;
  const draftAtkRemoved = removalEntry ? draftedTokenRemovalCount(tokenRemovalDraft, removalTargetRef, 'attack_token') : 0;
  const draftDefRemoved = removalEntry ? draftedTokenRemovalCount(tokenRemovalDraft, removalTargetRef, 'defense_token') : 0;

  const canRemoveDamage = Boolean(
    removalEntry &&
      (removalEntry.available.damage ?? 0) > 0 &&
      tokenRemovalSpec?.tokenTypes.includes('damage'),
  );
  const canRemoveBurn = Boolean(
    removalEntry &&
      (removalEntry.available.burn ?? 0) > 0 &&
      tokenRemovalSpec?.tokenTypes.includes('burn'),
  );
  const canRemoveShield = Boolean(
    removalEntry &&
      (removalEntry.available.shield ?? 0) > 0 &&
      tokenRemovalSpec?.tokenTypes.includes('shield'),
  );
  const canRemoveAtkToken = Boolean(
    removalEntry &&
      (removalEntry.available.attack_token ?? 0) > 0 &&
      tokenRemovalSpec?.tokenTypes.includes('attack_token'),
  );
  const canRemoveDefToken = Boolean(
    removalEntry &&
      (removalEntry.available.defense_token ?? 0) > 0 &&
      tokenRemovalSpec?.tokenTypes.includes('defense_token'),
  );

  const effectiveBurn = Math.max(0, card.burnTokens - draftBurnRemoved);
  const effectiveShield = Math.max(0, card.shield - draftShieldRemoved);
  const effectiveBonusAtk = card.bonusAttack - draftAtkRemoved;
  const effectiveBonusDef = card.bonusDefense - draftDefRemoved;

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
        absorbed: card.absorbed,
        muted: card.muted,
      },
    });
  };

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (justTriggeredFloopRef.current) {
      justTriggeredFloopRef.current = false;
      tapStartRef.current = null;
      lastTapRef.current = null;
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
    const now = performance.now();
    if (
      !targeting &&
      !unfreezeMode &&
      !isDamageDistMode &&
      start &&
      now - start.at <= 300 &&
      !justTriggeredFloopRef.current &&
      Math.hypot(event.nativeEvent.clientX - start.x, event.nativeEvent.clientY - start.y) <= 18
    ) {
      const prev = lastTapRef.current;
      if (
        prev &&
        now - prev.at <= DOUBLE_TAP_MS &&
        Math.hypot(event.nativeEvent.clientX - prev.x, event.nativeEvent.clientY - prev.y) <= 28
      ) {
        lastTapRef.current = null;
        event.stopPropagation();
        openZoom();
      } else {
        lastTapRef.current = { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, at: now };
      }
    } else {
      lastTapRef.current = null;
    }
  };

  const startHold = (event: ThreeEvent<PointerEvent>) => {
    if (event.nativeEvent.button !== 0) return;
    markCardPointerDown();
    tapStartRef.current = { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, at: performance.now() };
    const ui = useGame.getState().ui;
    const inPickMode = Boolean(ui.targeting || ui.unfreezeMode || isDamageDistMode);
    justTriggeredFloopRef.current = false;
    if (inPickMode || !(canControl && myMain)) {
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
    clearFloopTimer();
    pendingPress.current = null;
    const holding = useGame.getState().ui.holdingFloop;
    if (holding?.instanceId === card.instanceId) setUi({ holdingFloop: null });
  };

  const isReadyCreature = slot === 'creature' && !card.flipped && (view.phase === 'combat' || (isMe && myMain));

  useEffect(() => {
    return () => {
      clearFloopTimer();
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
          if (tapStartRef.current) {
            if (Math.hypot(e.nativeEvent.clientX - tapStartRef.current.x, e.nativeEvent.clientY - tapStartRef.current.y) > 18) {
              tapStartRef.current = null;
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
          tapStartRef.current = null;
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
        <mesh material={materials} geometry={FIELD_CARD_BOX_GEO} />
        {/* Hitbox plane above tokens so holding/clicking the center of a damaged card never misses;
            disabled during interactive token_removal on this card so tokens receive clicks directly. */}
        <mesh
          position={[0, CARD_T + TOKEN_T + 1, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          geometry={FIELD_HITBOX_GEO}
          material={FIELD_HITBOX_MAT}
          raycast={removalEntry ? NO_RAYCAST : MESH_RAYCAST}
        />
      </group>
      {slot === 'creature' && card.absorbed && card.absorbed.length > 0 && (
        <AbsorbedStack absorbed={card.absorbed} />
      )}
      {/* 3D Status Ribbons: "ФЛЮП" (green) or "АТАКОВАЛ" (red) above creatures (docs/AUDIT-KIBERBUS-UIUX.md §3.2, §8 Этап 4).
          Mounted on holder (not group) so it remains horizontal and directly readable without inheriting 90deg tap rotation */}
      {slot === 'creature' && card.flipped && (
        <StatusRibbon status={view.phase === 'combat' ? 'attack' : 'floop'} />
      )}
      {isMe && myMain && (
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
      {card.damage > 0 && (
        <DamagePile
          instanceId={card.instanceId}
          damage={card.damage}
          slotZ={slotZ}
          removable={canRemoveDamage}
          draftRemoved={draftDamageRemoved}
          onRemoveToken={() => stepTokenRemovalDraft(removalTargetRef, 'damage', 1)}
        />
      )}
      {effectiveShield > 0 && (
        <InteractiveTokenBadge
          texture={shieldBadgeTexture(effectiveShield)}
          position={[-CARD_W / 2 + 10, 7, -CARD_H / 2 + 14]}
          removable={canRemoveShield}
          onRemove={() => stepTokenRemovalDraft(removalTargetRef, 'shield', 1)}
          onUndo={() => stepTokenRemovalDraft(removalTargetRef, 'shield', -1)}
        />
      )}
      {effectiveBurn > 0 && (
        <InteractiveTokenBadge
          texture={burnTokenTexture(effectiveBurn)}
          position={[CARD_W / 2 - 10, 7, -CARD_H / 2 + 14]}
          removable={canRemoveBurn}
          onRemove={() => stepTokenRemovalDraft(removalTargetRef, 'burn', 1)}
          onUndo={() => stepTokenRemovalDraft(removalTargetRef, 'burn', -1)}
        />
      )}
      {slot === 'creature' && effectiveBonusAtk > 0 && (
        <InteractiveTokenBadge
          texture={modifierTokenTexture('attack_token', effectiveBonusAtk)}
          position={[-CARD_W / 2 + 10, 7, CARD_H / 2 - 28]}
          removable={canRemoveAtkToken}
          onRemove={() => stepTokenRemovalDraft(removalTargetRef, 'attack_token', 1)}
          onUndo={() => stepTokenRemovalDraft(removalTargetRef, 'attack_token', -1)}
        />
      )}
      {slot === 'creature' && effectiveBonusDef > 0 && (
        <InteractiveTokenBadge
          texture={modifierTokenTexture('defense_token', effectiveBonusDef)}
          position={[CARD_W / 2 - 10, 7, CARD_H / 2 - 28]}
          removable={canRemoveDefToken}
          onRemove={() => stepTokenRemovalDraft(removalTargetRef, 'defense_token', 1)}
          onUndo={() => stepTokenRemovalDraft(removalTargetRef, 'defense_token', -1)}
        />
      )}
    </group>
  );
}

/** "1"/"3" token mesh (also used for hero lives). */
function TokenMesh({ face, y }: { face: 1 | 3; y: number }) {
  return (
    <mesh position={[0, y, 0]} raycast={NO_RAYCAST} geometry={TOKEN_SHARED_GEO}>
      <meshLambertMaterial map={tokenTexture(face)} />
    </mesh>
  );
}
export { TokenMesh };

/** Peeking absorbed creature cards stacked neatly underneath the top creature card (Поглощение). */
function AbsorbedStack({ absorbed }: { absorbed: AbsorbedCardView[] }) {
  const visible = absorbed.slice(-4);
  return (
    <group raycast={NO_RAYCAST}>
      {visible.map((abs, idx) => {
        const depth = visible.length - idx;
        return (
          <AbsorbedCardLayer
            key={abs.instanceId}
            cardId={abs.cardId}
            x={-depth * 8.5}
            y={-depth * 1.15}
            z={depth * 5.5}
            rotY={depth * 0.04}
          />
        );
      })}
    </group>
  );
}

function AbsorbedCardLayer({
  cardId,
  x,
  y,
  z,
  rotY,
}: {
  cardId: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
}) {
  const texture = useMemo(() => cardTexture(cardId), [cardId]);
  const faceMat = useMemo(
    () => new THREE.MeshLambertMaterial({ map: texture, color: '#cbd5e1' }),
    [texture],
  );
  const materials = useMemo(
    () => [sharedEdgeMat, sharedEdgeMat, faceMat, sharedEdgeMat, sharedEdgeMat, sharedEdgeMat],
    [faceMat],
  );

  useEffect(() => {
    return () => {
      faceMat.dispose();
    };
  }, [faceMat]);

  return (
    <mesh
      position={[x, y, z]}
      rotation={[0, rotY, 0]}
      geometry={FIELD_CARD_BOX_GEO}
      material={materials}
      raycast={NO_RAYCAST}
    />
  );
}

/** Shared interactive 3D disc token badge for shield, burn, and attack/defense modifier tokens. */
export function InteractiveTokenBadge({
  texture,
  position,
  removable = false,
  onRemove,
  onUndo,
  scaleFactor = 1,
}: {
  texture: THREE.CanvasTexture;
  position: [number, number, number];
  removable?: boolean;
  onRemove?: () => void;
  onUndo?: () => void;
  scaleFactor?: number;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (!removable) {
      setHovered(false);
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    }
    return () => {
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [removable]);

  const s = (hovered && removable ? 1.18 : 1) * scaleFactor;
  return (
    <group position={position} scale={[s, s, s]}>
      <mesh geometry={STATUS_DISC_GEO} raycast={NO_RAYCAST}>
        <meshLambertMaterial
          map={texture}
          emissive={removable ? '#fbbf24' : '#000000'}
          emissiveIntensity={hovered && removable ? 0.52 : removable ? 0.24 : 0}
        />
      </mesh>
      {removable && (
        <>
          <mesh position={[0, -1.2, 0]} rotation={[-Math.PI / 2, 0, 0]} geometry={STATUS_RING_GEO} raycast={NO_RAYCAST}>
            <meshBasicMaterial
              color={hovered ? '#fef08a' : '#facc15'}
              transparent
              opacity={hovered ? 0.95 : 0.72}
              side={THREE.DoubleSide}
            />
          </mesh>
          <mesh
            position={[0, 2, 0]}
            geometry={STATUS_HITBOX_GEO}
            material={FIELD_HITBOX_MAT}
            onPointerDown={(e) => {
              if (e.nativeEvent.button !== 0) return;
              markCardPointerDown();
              e.stopPropagation();
            }}
            onClick={(e) => {
              if (e.nativeEvent.button !== 0) return;
              markCardPointerDown();
              e.stopPropagation();
              onRemove?.();
            }}
            onContextMenu={(e) => {
              if (!onUndo) return;
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              onUndo();
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHovered(true);
              document.body.style.cursor = 'pointer';
              invalidate();
            }}
            onPointerOut={(e) => {
              e.stopPropagation();
              setHovered(false);
              document.body.style.cursor = 'auto';
              invalidate();
            }}
          />
        </>
      )}
    </group>
  );
}

/** Frost token on a frozen land corner; clickable by owner during main phase to enter unfreezeMode
 *  or during interactive `token_removal` (`'ice'`). */
export function FrostToken({
  canUnfreeze = false,
  isSelected = false,
  iceCount = 1,
  removable = false,
  onSelect,
  onBlockedClick,
  onRemoveIce,
  onUndoIce,
}: {
  canUnfreeze?: boolean;
  isSelected?: boolean;
  iceCount?: number;
  removable?: boolean;
  onSelect?: () => void;
  onBlockedClick?: () => void;
  onRemoveIce?: () => void;
  onUndoIce?: () => void;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (!removable) {
      setHovered(false);
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    }
    return () => {
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [removable]);

  const showHighlight = removable || canUnfreeze || isSelected;
  const interactive = removable || Boolean(onSelect || onBlockedClick);
  const scale = hovered && removable ? 1.16 : 1;
  const ringColor = removable ? (hovered ? '#fef08a' : '#facc15') : isSelected ? '#67e8f9' : '#22d3ee';
  const layers = Math.min(4, Math.max(1, iceCount));
  return (
    <group scale={[scale, scale, scale]}>
      {Array.from({ length: layers }, (_, idx) => (
        <mesh key={idx} position={[0, idx * (TOKEN_T + 0.5), 0]} raycast={NO_RAYCAST}>
          <cylinderGeometry args={[FROST_D / 2, FROST_D / 2, TOKEN_T, 20]} />
          <meshLambertMaterial
            map={frostTexture()}
            emissive={removable ? '#fbbf24' : showHighlight ? '#0891b2' : '#000000'}
            emissiveIntensity={removable ? (hovered ? 0.55 : 0.3) : isSelected ? 0.65 : canUnfreeze ? 0.35 : 0}
          />
        </mesh>
      ))}
      {showHighlight && (
        <mesh position={[0, -2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <ringGeometry args={[FROST_D / 2 + 1.5, FROST_D / 2 + (isSelected || (removable && hovered) ? 7.5 : 5.5), 24]} />
          <meshBasicMaterial
            color={ringColor}
            transparent
            opacity={isSelected || (removable && hovered) ? 0.95 : 0.72}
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
            if (removable) onRemoveIce?.();
            else if (canUnfreeze) onSelect?.();
            else onBlockedClick?.();
          }}
          onContextMenu={(e) => {
            if (!removable || !onUndoIce) return;
            e.stopPropagation();
            e.nativeEvent.preventDefault();
            onUndoIce();
          }}
          onPointerOver={
            removable
              ? (e) => {
                  e.stopPropagation();
                  setHovered(true);
                  document.body.style.cursor = 'pointer';
                  invalidate();
                }
              : undefined
          }
          onPointerOut={
            removable
              ? (e) => {
                  e.stopPropagation();
                  setHovered(false);
                  document.body.style.cursor = 'auto';
                  invalidate();
                }
              : undefined
          }
        >
          <cylinderGeometry args={[FROST_D / 2 + 10, FROST_D / 2 + 10, 14, 16]} />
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

registerTextureDisposer(() => {
  for (const tex of shieldBadgeCache.values()) tex.dispose();
  shieldBadgeCache.clear();
});
