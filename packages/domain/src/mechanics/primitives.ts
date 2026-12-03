import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../damage';
import { rngNext } from '../rng';
import type { MatchState, PlayerId } from '../types';
import type { Ctx } from '../util';
import { clearZoneSlot, emit, instance, player } from '../util';
import { enqueueLeavePlay, enqueueTrigger } from './dispatch';
import { bumpCounter, noteDiscard } from './effects';
import type { EffectSource } from './registry';

export function sourceZone(draft: Draft<MatchState>, source: EffectSource): number | null {
  return source.instanceId ? (draft.instances[source.instanceId]?.zone ?? null) : null;
}

export function bounceToHand(draft: Draft<MatchState>, ctx: Ctx, instId: string): void {
  const inst = instance(draft, instId);
  if (inst.location !== 'field' && inst.location !== 'companion') return;
  const prevZone = inst.zone;
  if (inst.zone !== null && inst.slot) {
    const zoneOwner = draft.players[inst.controller]!;
    clearZoneSlot(zoneOwner.zones[inst.zone]!, inst.slot, instId);
  }
  if (inst.location === 'companion') draft.players[inst.controller]!.companion = null;
  inst.location = 'hand';
  inst.zone = null;
  inst.slot = null;
  inst.flipped = false;
  draft.players[inst.controller]!.hand.push(instId);
  emit(ctx, { type: 'card_returned', player: inst.controller, instanceId: instId, cardId: inst.cardId });
  bumpCounter(draft, 'returned_to_hand', inst.controller);
  enqueueTrigger(draft, ctx, 'on_return_to_hand', { instanceId: instId, cardId: inst.cardId, player: inst.controller, zone: prevZone });
  enqueueLeavePlay(draft, ctx, instId, inst.cardId, inst.controller, prevZone);
}

export function healPlayer(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, amount: number): number {
  const p = player(draft, playerId);
  const healed = Math.min(amount, p.maxLives - p.lives);
  if (healed > 0) {
    p.lives += healed;
    emit(ctx, { type: 'lives_changed', player: playerId, delta: healed, lives: p.lives });
    enqueueTrigger(draft, ctx, 'on_heal', { player: playerId, amount: healed });
  }
  return healed;
}

export function freezeLand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number): boolean {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || land.frozen) return false;
  land.frozen = true;
  emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'frozen' });
  enqueueTrigger(draft, ctx, 'on_freeze', { player: playerId, zone });
  return true;
}

export function addIceToken(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number, count = 1): void {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || count <= 0) return;
  land.iceTokens = (land.iceTokens ?? 0) + count;
  emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'ice_added' });
}

export function removeIceToken(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, zone: number, count = 1): number {
  const land = draft.players[playerId]?.lands[zone];
  if (!land || count <= 0) return 0;
  const removed = Math.min(land.iceTokens ?? 0, count);
  if (removed > 0) {
    land.iceTokens -= removed;
    emit(ctx, { type: 'land_changed', player: playerId, zone, change: 'ice_removed' });
  }
  return removed;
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
  enqueueTrigger(draft, ctx, 'on_burn', {
    player: byPlayer ?? playerId,
    targetPlayer: playerId,
    amount: count,
  });
}

export function totalBurnTokens(draft: Draft<MatchState>): number {
  let count = 0;
  for (const pid of draft.order) {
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
  const wasOnField = inst.location === 'field' || inst.location === 'companion';
  inst.location = 'removed';
  inst.zone = null;
  inst.slot = null;
  emit(ctx, { type: 'card_removed', player: ctrl, instanceId: instId, cardId: inst.cardId });
  if (wasOnField) {
    enqueueLeavePlay(draft, ctx, instId, inst.cardId, ctrl, prevZone);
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
