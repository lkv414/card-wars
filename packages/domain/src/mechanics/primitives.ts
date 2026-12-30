import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer, healPlayer as damageHealPlayer, resetInstanceState } from '../damage';
import { rngNext } from '../rng';
import type { MatchState, PlayerId } from '../types';
import type { Ctx } from '../util';
import { clearZoneSlot, emit, instance, player, zoneBuildings } from '../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../zones';
import { enqueueLeavePlay, enqueueTrigger } from './dispatch';
import { bumpCounter, noteDiscard } from './effects';
import { isMuted, mutedInstanceIds } from './modifiers';
import type { EffectSource } from './registry';

export function sourceZone(draft: Draft<MatchState>, source: EffectSource): number | null {
  return source.instanceId ? (draft.instances[source.instanceId]?.zone ?? null) : null;
}

export function bounceToHand(draft: Draft<MatchState>, ctx: Ctx, instId: string): void {
  const inst = instance(draft, instId);
  if (inst.location !== 'field' && inst.location !== 'companion') return;
  const prevZone = inst.zone;
  const prevController = inst.controller;
  const prevBurns = inst.burnTokens ?? 0;
  const wasFlipped = inst.flipped;
  const prevLinkedLand = inst.linkedLand ? { ...inst.linkedLand } : undefined;
  const wasMuted = isMuted(draft, ctx, instId);
  const attachedIds = [...(inst.attached ?? [])];
  const absorbedIds = [...(inst.absorbed ?? [])];
  if (inst.zone !== null && inst.slot) {
    const zoneOwner = draft.players[prevController]!;
    clearZoneSlot(zoneOwner.zones[inst.zone]!, inst.slot, instId);
  }
  if (inst.location === 'companion') draft.players[prevController]!.companion = null;
  const ownerId = inst.owner ?? prevController;
  const ownerAlive = !draft.players[ownerId]!.eliminated;
  inst.location = ownerAlive ? 'hand' : 'removed';
  inst.zone = null;
  inst.slot = null;
  resetInstanceState(inst);
  for (const extraId of [...attachedIds, ...absorbedIds]) {
    const extra = draft.instances[extraId];
    if (!extra) continue;
    const extraOwner = extra.owner ?? ownerId;
    const extraAlive = !draft.players[extraOwner]!.eliminated;
    extra.location = extraAlive ? 'discard' : 'removed';
    extra.zone = null;
    extra.slot = null;
    resetInstanceState(extra);
    if (extraAlive) draft.players[extraOwner]!.discard.push(extraId);
  }
  if (ownerAlive) {
    draft.players[ownerId]!.hand.push(instId);
    emit(ctx, { type: 'card_returned', player: ownerId, instanceId: instId, cardId: inst.cardId });
    bumpCounter(draft, 'returned_to_hand', ownerId);
    enqueueTrigger(draft, ctx, 'on_return_to_hand', { instanceId: instId, cardId: inst.cardId, player: ownerId, zone: prevZone });
  } else {
    emit(ctx, { type: 'card_removed', player: ownerId, instanceId: instId, cardId: inst.cardId });
  }
  enqueueLeavePlay(draft, ctx, instId, inst.cardId, prevController, prevZone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
}

export function healPlayer(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, amount: number): number {
  return damageHealPlayer(draft, ctx, playerId, amount);
}

export function freezeLand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number): boolean {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || land.frozen) return false;
  land.frozen = true;
  land.iceTokens = Math.max(1, land.iceTokens ?? 0);
  emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'frozen' });
  enqueueTrigger(draft, ctx, 'on_freeze', { player: playerId, zone });
  // Терпеливая Святая Пим (patient_saint_pimm_ice_win): active owner may redirect freeze token to hero.
  for (const activeId of draft.activePlayers) {
    const ap = draft.players[activeId];
    if (!ap || ap.eliminated) continue;
    const hero = ctx.catalog.getHero(ap.heroId);
    const hasPimm =
      hero?.ability?.mechanic === 'patient_saint_pimm_ice_win' ||
      Boolean(hero?.abilities?.some((a) => a.mechanic === 'patient_saint_pimm_ice_win'));
    if (hasPimm) {
      ctx.frame.queue.push({
        player: activeId,
        beneficiary: activeId,
        instanceId: null,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Терпеливая Святая Пим',
        syntheticAbility: {
          kind: 'passive',
          optional: true,
          mechanic: 'pimm_redirect_freeze_step',
          params: { targetPlayer: playerId, targetZone: zone },
          text: 'Вместо заморозки земли положить жетон мороза на Терпеливую Святую Пим?',
        },
      });
      break;
    }
  }
  return true;
}

export function unfreezeLand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number): boolean {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || (!land.frozen && (land.iceTokens ?? 0) <= 0)) return false;
  const prevIce = land.iceTokens ?? 0;
  land.frozen = false;
  land.iceTokens = 0;
  emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'unfrozen' });
  if (prevIce > 0) {
    enqueueTrigger(draft, ctx, 'on_ice_token_removed', { player: playerId, zone, amount: prevIce });
  }
  return true;
}

export function addIceToken(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number, count = 1): void {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || count <= 0) return;
  const wasFrozen = land.frozen;
  land.iceTokens = (land.iceTokens ?? 0) + count;
  land.frozen = land.iceTokens > 0;
  emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'ice_added' });
  if (!wasFrozen && land.frozen) {
    emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'frozen' });
    enqueueTrigger(draft, ctx, 'on_freeze', { player: playerId, zone });
  }
}

export function removeIceToken(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number, count = 1): number {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || count <= 0) return 0;
  const removed = Math.min(land.iceTokens ?? 0, count);
  if (removed > 0) {
    const wasFrozen = land.frozen;
    land.iceTokens -= removed;
    land.frozen = land.iceTokens > 0;
    emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'ice_removed' });
    if (wasFrozen && !land.frozen) {
      emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'unfrozen' });
    }
    enqueueTrigger(draft, ctx, 'on_ice_token_removed', { player: playerId, zone, amount: removed });
  }
  return removed;
}

/** Fire passive tax reactions on opposing unmuted cards when a player discards to unfreeze a land (ice_box_tax). */
export function triggerIceBoxTax(draft: Draft<MatchState>, ctx: Ctx, unfreezerId: PlayerId): void {
  const muted = mutedInstanceIds(draft, ctx);
  for (const oppId of opponentsOf(draft, unfreezerId)) {
    const opp = draft.players[oppId];
    if (!opp || opp.eliminated) continue;
    for (const z of opp.zones) {
      const ids = [z.creature, ...zoneBuildings(z)].filter((x): x is string => Boolean(x));
      for (const boxId of ids) {
        if (muted.has(boxId)) continue;
        const card = ctx.catalog.getCard(draft.instances[boxId]!.cardId);
        if (card?.abilities?.some((a) => a.mechanic === 'ice_box_tax')) {
          dealToPlayer(draft, ctx, unfreezerId, 1, boxId);
          damageHealPlayer(draft, ctx, oppId, 1);
        }
      }
    }
  }
}

/** Trigger extra discard tax from facing unmuted buildings (cool_cone_cafe) when unfreezing a land. */
export function triggerCoolConeTax(draft: Draft<MatchState>, ctx: Ctx, unfreezerId: PlayerId, zone: number): void {
  const opp = opponentZoneFor(draft, unfreezerId, zone);
  if (!opp) return;
  const oppZone = draft.players[opp.player]?.zones[opp.zone];
  if (!oppZone) return;
  const muted = mutedInstanceIds(draft, ctx);
  for (const bid of zoneBuildings(oppZone)) {
    if (muted.has(bid)) continue;
    const card = ctx.catalog.getCard(draft.instances[bid]!.cardId);
    if (card?.abilities?.some((a) => a.mechanic === 'cool_cone_cafe')) {
      if (draft.players[unfreezerId]!.hand.length > 0) {
        ctx.frame.queue.push({
          player: unfreezerId,
          beneficiary: unfreezerId,
          instanceId: bid,
          cardId: null,
          abilityIndex: 0,
          syntheticTitle: 'Кафе «холодный рожок»',
          syntheticAbility: {
            kind: 'passive',
            targets: [{ kind: 'own_hand_card', label: 'Кафе «холодный рожок»: сбрось дополнительно 1 карту' }],
            effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
            text: 'Чтобы убрать жетон мороза с этой земли, соперник сбрасывает дополнительно 1 карту.',
          },
        });
      }
    }
  }
}

export function addBonus(draft: Draft<MatchState>, ctx: Ctx, instId: string, atk: number, def: number): void {
  const inst = instance(draft, instId);
  inst.bonusAttack += atk;
  inst.bonusDefense += def;
  emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
}

export function addShield(draft: Draft<MatchState>, ctx: Ctx, instId: string, shield: number): void {
  const inst = instance(draft, instId);
  inst.shield += shield;
  emit(ctx, { type: 'shield_changed', instanceId: inst.id, cardId: inst.cardId, shield: inst.shield });
}

export function burnCreature(draft: Draft<MatchState>, ctx: Ctx, instId: string, count = 1, byPlayer?: PlayerId): void {
  const inst = instance(draft, instId);
  if (!inst || count <= 0) return;
  inst.burnTokens = (inst.burnTokens ?? 0) + count;
  emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: inst.burnTokens });
  dealToCreature(draft, ctx, inst.id, count, null);
  enqueueTrigger(draft, ctx, 'on_burn', {
    player: byPlayer ?? inst.controller,
    targetPlayer: inst.controller,
    instanceId: inst.id,
    zone: inst.zone,
    amount: count,
  });
}

export function burnPlayer(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, count = 1, byPlayer?: PlayerId): void {
  const p = draft.players[playerId];
  if (!p || count <= 0) return;
  p.burnTokens = (p.burnTokens ?? 0) + count;
  emit(ctx, { type: 'burn_changed', player: playerId, burnTokens: p.burnTokens });
  dealToPlayer(draft, ctx, playerId, count, null);
  enqueueTrigger(draft, ctx, 'on_burn', {
    player: byPlayer ?? playerId,
    targetPlayer: playerId,
    amount: count,
  });
}

export function totalBurnTokens(draft: Draft<MatchState>): number {
  let count = 0;
  for (const pid of alivePlayerIds(draft)) {
    const p = draft.players[pid]!;
    count += p.burnTokens ?? 0;
    for (const z of p.zones) {
      if (z.creature) {
        count += draft.instances[z.creature]?.burnTokens ?? 0;
      }
    }
  }
  return count;
}

export function discardCardFromHand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, instId: string): void {
  const p = player(draft, playerId);
  const idx = p.hand.indexOf(instId);
  if (idx < 0) return;
  p.hand.splice(idx, 1);
  p.discard.push(instId);
  const inst = instance(draft, instId);
  inst.location = 'discard';
  emit(ctx, { type: 'card_discarded', player: playerId, instanceId: instId, cardId: inst.cardId, from: 'hand' });
  noteDiscard(draft, ctx, playerId, { instanceId: instId, cardId: inst.cardId, from: 'hand' });
}

export function flipCoin(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): 'heads' | 'tails' {
  const result = rngNext(draft.rng) < 0.5 ? 'heads' : 'tails';
  emit(ctx, { type: 'coin_flipped', player: playerId, result });
  enqueueTrigger(draft, ctx, 'on_coin_flip', { player: playerId });
  return result;
}

export function banishInstance(draft: Draft<MatchState>, ctx: Ctx, instId: string): void {
  const inst = draft.instances[instId];
  if (!inst) return;
  const prevZone = inst.zone;
  const ctrl = inst.controller;
  const wasOnField = inst.location === 'field' || inst.location === 'companion';
  const wasMuted = wasOnField ? isMuted(draft, ctx, instId) : false;
  const prevBurns = inst.burnTokens ?? 0;
  const wasFlipped = inst.flipped;
  const prevLinkedLand = inst.linkedLand ? { ...inst.linkedLand } : undefined;
  const attachedIds = [...(inst.attached ?? [])];
  const absorbedIds = [...(inst.absorbed ?? [])];
  if (inst.location === 'field' && inst.zone !== null && inst.slot) {
    clearZoneSlot(player(draft, ctrl).zones[inst.zone]!, inst.slot, instId);
  } else if (inst.location === 'companion') {
    player(draft, ctrl).companion = null;
  } else if (inst.location === 'discard') {
    const p = player(draft, ctrl);
    p.discard = p.discard.filter((id) => id !== instId);
  } else if (inst.location === 'hand') {
    const p = player(draft, ctrl);
    p.hand = p.hand.filter((id) => id !== instId);
  } else if (inst.location === 'deck') {
    const p = player(draft, ctrl);
    p.deck = p.deck.filter((id) => id !== instId);
  }
  inst.location = 'removed';
  inst.zone = null;
  inst.slot = null;
  resetInstanceState(inst);
  for (const extraId of [...attachedIds, ...absorbedIds]) {
    const extra = draft.instances[extraId];
    if (!extra) continue;
    extra.location = 'removed';
    extra.zone = null;
    extra.slot = null;
    resetInstanceState(extra);
    emit(ctx, { type: 'card_removed', player: ctrl, instanceId: extraId, cardId: extra.cardId });
  }
  emit(ctx, { type: 'card_removed', player: ctrl, instanceId: instId, cardId: inst.cardId });
  enqueueTrigger(draft, ctx, 'on_timeout', { player: ctrl, instanceId: instId, cardId: inst.cardId });
  if (wasOnField) {
    enqueueLeavePlay(draft, ctx, instId, inst.cardId, ctrl, prevZone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
  }
}

export function damageAdjacentLanes(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetPlayer: PlayerId,
  centerZone: number,
  amount: number,
  sourceId: string | null,
): void {
  const p = player(draft, targetPlayer);
  for (const dz of [-1, 1]) {
    const z = centerZone + dz;
    if (z < 0 || z >= p.zones.length) continue;
    const cid = p.zones[z]?.creature;
    if (cid) {
      dealToCreature(draft, ctx, cid, amount, sourceId);
    }
  }
}

export function healCreature(draft: Draft<MatchState>, ctx: Ctx, instId: string, amount: number): number {
  const inst = draft.instances[instId];
  if (!inst || inst.damage <= 0 || amount <= 0) return 0;
  const healed = Math.min(amount, inst.damage);
  inst.damage -= healed;
  emit(ctx, { type: 'creature_healed', instanceId: instId, amount: healed });
  enqueueTrigger(draft, ctx, 'on_heal', { player: inst.controller, instanceId: instId, amount: healed });
  return healed;
}

export function dealSplashDamage(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetId: string,
  amount: number,
  sourceId: string | null,
): void {
  const inst = draft.instances[targetId];
  if (!inst || inst.zone === null) return;
  const ctrl = inst.controller;
  const z = inst.zone;
  dealToCreature(draft, ctx, targetId, amount, sourceId);
  damageAdjacentLanes(draft, ctx, ctrl, z, amount, sourceId);
}

export function damageOrHealPlayer(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetPlayer: PlayerId,
  delta: number,
  sourceId: string | null,
): void {
  if (delta > 0) healPlayer(draft, ctx, targetPlayer, delta);
  else if (delta < 0) dealToPlayer(draft, ctx, targetPlayer, -delta, sourceId);
}
