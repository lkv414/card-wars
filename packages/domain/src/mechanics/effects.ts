import type { Draft } from 'immer';
import { drawCards, discardTopDeck, opponentDiscardsRandom } from '../draw';
import { dealToCreature, dealToPlayer, healPlayer, currentLives, setLives, resetInstanceState } from '../damage';
import { destroyInstanceWithTriggers } from '../deaths';
import { DomainError } from '../errors';
import { finishMatch } from '../finish';
import { pickRandom, rngInt } from '../rng';
import { addBuildingToZone, addCreatureToZone, clearZoneSlot, emit, instance, moveId, moveZoneCreature, player, swapZoneCreatures, zoneBuildings, zoneCreatures } from '../util';
import { laneStrikeAllCore } from './handlers-h16';
import type { Ctx } from '../util';
import type { CardData, CardInstance, CardType, LandType, MatchState, PlayerId } from '../types';
import { opponentsOf, teamOf } from '../zones';
import { enqueueLeavePlay, enqueueTrigger } from './dispatch';
import { burnCreature, freezeLand, removeIceToken, unfreezeLand } from './primitives';
import {
  countsAsTypes,
  conditionsHold,
  frozenPlayPermitted,
  hasLivingSandsRestrict,
  isMuted,
  landFlipProtected,
  playRestricted,
  resolveStatAmount,
  zoneAllowsExtraBuilding,
} from './modifiers';
import { computeEff } from '../stats';
import { countChoiceRefs } from './dispatch';
import { resolveTarget, type ResolvedTarget } from './resolve';
import type { EffectSource } from './source';
import type { EffectSpec, TargetChoice, TargetFilter, TargetRef, TriggerPayload } from './types';

/** The first card of the owner's discard pile matching the effect's filter. */
function firstDiscardMatch(
  draft: Draft<MatchState>,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: string,
  match: { type?: CardType; maxCost?: number; cardIds?: string[] } | undefined,
): CardInstance | null {
  const p = draft.players[playerId]!;
  for (const id of p.discard) {
    const inst = draft.instances[id]!;
    const card = ctx.catalog.getCard(inst.cardId);
    if (!card) continue;
    if (match?.type && card.type !== match.type) continue;
    if (match?.maxCost !== undefined && card.cost > match.maxCost) continue;
    if (match?.cardIds && !match.cardIds.includes(card.id)) continue;
    return inst;
  }
  return null;
}

/**
 * The card instance chosen for a card-play effect (play_from_hand /
 * play_from_discard): the explicit `target` ref (a `choice` index into the
 * collected answers) or, without a ref, the first card answer collected.
 */
function resolveCardChoice(
  target: TargetRef | undefined,
  choices: TargetChoice[] | undefined,
): { instanceId: string } | null {
  if (target) {
    if (target.kind !== 'choice') return null;
    const choice = choices?.[target.index];
    return choice && choice.kind === 'card' ? { instanceId: choice.instanceId } : null;
  }
  const pick = (choices ?? []).find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  return pick ?? null;
}

export type RevealMatch = { type?: CardType; landType?: LandType; cardIds?: string[] };

export function cardMatchesRevealFilter(card: CardData | undefined, match: RevealMatch | undefined): boolean {
  if (!card) return false;
  if (!match) return true;
  if (match.type && card.type !== match.type) return false;
  if (match.landType && card.landType !== match.landType) return false;
  if (match.cardIds && !match.cardIds.includes(card.id)) return false;
  return true;
}

export function findRevealedMatch(
  draft: MatchState,
  ctx: Pick<Ctx, 'catalog'>,
  playerId: PlayerId,
  match: RevealMatch | undefined,
): string | null {
  const window = draft.revealed[playerId] ?? [];
  for (let i = window.length - 1; i >= 0; i -= 1) {
    const id = window[i]!;
    const card = ctx.catalog.getCard(draft.instances[id]?.cardId ?? '');
    if (cardMatchesRevealFilter(card, match)) return id;
  }
  return null;
}

export function hasPlayableDestination(
  draft: MatchState,
  playerId: PlayerId,
  card: CardData | undefined,
  askKind: string | undefined,
): boolean {
  if (!card) return false;
  if (card.type === 'spell' || card.type === 'companion') return true;
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  if (askKind === 'own_landscape') {
    return draft.players[playerId]?.zones.some((z) => !z[slot]) ?? false;
  }
  return draft.order.some((pid) => {
    const pl = draft.players[pid];
    return Boolean(pl && !pl.eliminated && pl.zones.some((z) => !z[slot]));
  });
}

export function clearRevealedToDeck(
  draft: Draft<MatchState>,
  playerId: PlayerId,
  opts: { shuffleAll: boolean },
): void {
  const p = player(draft, playerId);
  const window = draft.revealed[playerId] ?? [];
  delete draft.revealed[playerId];
  if (!opts.shuffleAll || window.length === 0) return;
  const deckRest = window.filter((id) => p.deck.includes(id));
  for (const id of deckRest) {
    const idx = p.deck.indexOf(id);
    if (idx >= 0) p.deck.splice(idx, 1);
  }
  for (const id of deckRest) {
    p.deck.splice(rngInt(draft.rng, p.deck.length + 1), 0, id);
  }
}

/** Shared free-play of a card (play_revealed / play_from_hand): spell → on_cast,
 *  companion → slot, creature/building → destination land. */
function playFreeCard(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  playedId: string,
  card: CardData,
  destination: TargetRef | undefined,
): void {
  const p = player(draft, source.player);
  const inst = instance(draft, playedId);
  const fromNonHand = inst.location !== 'hand';
  if (fromNonHand) {
    bumpCounter(draft, 'non_hand_play', source.player);
  }
  if (card.type === 'creature' && hasLivingSandsRestrict(draft, ctx, source.player)) {
    throw new DomainError('condition_not_met', 'cannot play creatures while Living Sands is in play');
  }
  if (card.type === 'spell' && draft.spellBansActive.some((b) => b.player === source.player && b.turn === draft.turn)) {
    throw new DomainError('spells_banned', 'spells cannot be played this turn');
  }
  if (playRestricted(draft, ctx, source.player, card.cost ?? 0)) {
    throw new DomainError('condition_not_met', 'playing this card is restricted');
  }
  if (card.type === 'spell') {
    inst.location = 'discard';
    inst.controller = source.player;
    p.discard.push(playedId);
    emit(ctx, { type: 'spell_cast', player: source.player, instanceId: playedId, cardId: card.id });
    draft.castSpells.push(playedId);
    draft.turnPlayedCardIds.push(card.id);
    bumpCounter(draft, 'spell_cast', source.player);
    if (card.landType !== 'blue') bumpCounter(draft, 'card_played_non_blue', source.player);
    enqueueTrigger(draft, ctx, 'on_spell_cast', { instanceId: playedId, cardId: card.id, player: source.player, fromNonHand });
    enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: playedId, cardId: card.id, player: source.player, cost: 0 });
    const casts = (card.abilities ?? []).filter((a) => a.kind === 'passive' && a.trigger === 'on_cast');
    for (const ability of casts) {
      const abilityIndex = (card.abilities ?? []).indexOf(ability);
      ctx.frame.queue.push({
        player: source.player,
        instanceId: playedId,
        cardId: card.id,
        abilityIndex: Math.max(0, abilityIndex),
        trigger: 'on_cast',
        payload: { instanceId: playedId, cardId: card.id, player: source.player },
      });
    }
    return;
  }
  if (card.type === 'companion') {
    if (draft.mode !== 'teams') {
      throw new DomainError('invalid_card_type', 'companions only allowed in 2v2');
    }
    const replaced = p.companion;
    if (replaced) {
      const oldInst = instance(draft, replaced);
      const wasMuted = isMuted(draft, ctx, replaced);
      const wasFlipped = oldInst.flipped;
      const prevBurns = oldInst.burnTokens ?? 0;
      const attachedIds = [...(oldInst.attached ?? [])];
      const absorbedIds = [...(oldInst.absorbed ?? [])];
      const oldOwner = oldInst.owner ?? source.player;
      oldInst.location = draft.players[oldOwner]!.eliminated ? 'removed' : 'discard';
      oldInst.zone = null;
      oldInst.slot = null;
      resetInstanceState(oldInst);
      if (oldInst.location === 'discard') draft.players[oldOwner]!.discard.push(replaced);
      for (const extraId of [...attachedIds, ...absorbedIds]) {
        const extra = draft.instances[extraId];
        if (!extra) continue;
        const eo = extra.owner ?? oldOwner;
        extra.location = draft.players[eo]!.eliminated ? 'removed' : 'discard';
        extra.zone = null;
        extra.slot = null;
        resetInstanceState(extra);
        if (extra.location === 'discard') draft.players[eo]!.discard.push(extraId);
      }
      p.companion = null;
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: replaced, cardId: oldInst.cardId, from: 'companion' });
      enqueueLeavePlay(draft, ctx, replaced, oldInst.cardId, source.player, null, wasMuted, prevBurns, wasFlipped);
    }
    inst.location = 'companion';
    inst.controller = source.player;
    inst.zone = null;
    inst.slot = null;
    inst.playedTurn = draft.turn;
    p.companion = playedId;
    draft.turnPlayedCardIds.push(card.id);
    emit(ctx, { type: 'companion_played', player: source.player, instanceId: playedId, cardId: card.id, replacedInstanceId: replaced ?? null });
    enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: playedId, cardId: card.id, player: source.player, replaced: Boolean(replaced) });
    enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: playedId, cardId: card.id, player: source.player, cost: 0 });
    return;
  }
  // Creature or building: destination required.
  const dest = destination
    ? resolveTarget(draft, ctx, destination, source, choices, payload).find((d) => d.kind === 'land')
    : (choices ?? []).map((c) => (c.kind === 'landscape' ? { kind: 'land' as const, playerId: c.player, zone: c.zone } : null)).find((d) => d !== null);
  if (!dest || dest.kind !== 'land') {
    throw new DomainError('target_required', 'play_revealed needs a destination land');
  }
  const owner = draft.players[dest.playerId]!;
  if (owner.eliminated || dest.zone < 0 || dest.zone >= owner.zones.length) {
    throw new DomainError('invalid_choice', 'destination zone out of range');
  }
  const destLand = owner.lands[dest.zone]!;
  if (card.type === 'creature' && (destLand.frozen || destLand.iceTokens > 0)) {
    if (!frozenPlayPermitted(draft, ctx, source.player, dest.zone)) {
      throw new DomainError('land_frozen', 'cannot play onto frozen zone');
    }
  }
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  if (slot === 'building') {
    const existing = zoneBuildings(owner.zones[dest.zone]!);
    if (existing.length > 0 && !zoneAllowsExtraBuilding(draft, ctx, dest.playerId, dest.zone)) {
      throw new DomainError('invalid_choice', `destination zone ${dest.zone} is occupied`);
    }
    addBuildingToZone(owner.zones[dest.zone]!, playedId);
  } else {
    if (zoneCreatures(owner.zones[dest.zone]!).length > 0) {
      throw new DomainError('invalid_choice', `destination zone ${dest.zone} is occupied`);
    }
    addCreatureToZone(owner.zones[dest.zone]!, playedId);
  }
  inst.location = 'field';
  inst.controller = dest.playerId;
  inst.zone = dest.zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  draft.turnPlayedCardIds.push(card.id);
  emit(ctx, { type: 'card_played', player: source.player, instanceId: playedId, cardId: card.id, zone: dest.zone, slot, replacedInstanceId: null });
  if (card.landType !== 'blue') bumpCounter(draft, 'card_played_non_blue', source.player);
  if (card.type === 'creature') {
    bumpCounter(draft, 'creature_entered', source.player);
    if (card.cost >= 2) bumpCounter(draft, 'creature_cost_2_plus_played', source.player);
  }
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: playedId, cardId: card.id, player: dest.playerId, zone: dest.zone });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: playedId, cardId: card.id, player: source.player, cost: 0, zone: dest.zone });
}

/**
 * Execute one declarative effect (docs/MECHANICS-V2.md §3). Aura specs never
 * reach the interpreter — they are scanned by modifiers.ts; the union grows
 * per milestone and unknown ops are rejected explicitly.
 */

export function runEffect(
  draft: Draft<MatchState>,
  ctx: Ctx,
  effect: EffectSpec,
  source: EffectSource,
  choices: TargetChoice[] | undefined,
  payload?: TriggerPayload,
): void {
  // Условия самого эффекта: не выполнены — шаг пропускается (Древний школяр:
  // «Верни случайную Радужную карту… Если на этой линии строение, получи
  // 1 действие» — возврат карты безусловен, действие только при строении).
  if (effect.conditions && !conditionsHold(draft, ctx, source, effect.conditions, undefined, payload)) {
    return;
  }
  switch (effect.op) {
    case 'deal_damage': {
      const targets = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      const amount = resolveStatAmount(draft, ctx, source, effect.amount, payload, choices);
      for (const target of targets) {
        if (effect.excludeSelf && (target.kind === 'creature' || target.kind === 'building') && target.instanceId === source.instanceId) {
          continue;
        }
        if (effect.filter && !targetMatchesFilter(draft, ctx, source, target, effect.filter)) continue;
        if (target.kind === 'creature' || target.kind === 'building') {
          const targetInst = instance(draft, target.instanceId);
          const dmgBefore = targetInst.damage;
          dealToCreature(draft, ctx, target.instanceId, amount, source.instanceId, effect.pierce ?? false);
          const dealt = targetInst.damage - dmgBefore;
          if (dealt > 0 && target.kind === 'creature') {
            enqueueTrigger(draft, ctx, 'on_damage_dealt', {
              instanceId: source.instanceId ?? undefined,
              player: source.player,
              targetInstanceId: target.instanceId,
              zone: targetInst.zone ?? undefined,
              amount: dealt,
            });
          }
        } else if (target.kind === 'player') {
          dealToPlayer(draft, ctx, target.playerId, amount, source.instanceId);
        }
      }
      return;
    }
    case 'heal': {
      const targets = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      const amount = resolveStatAmount(draft, ctx, source, effect.amount, payload, choices);
      for (const target of targets) {
        if (effect.filter && (target.kind === 'creature' || target.kind === 'building')) {
          if (!targetMatchesFilter(draft, ctx, source, target, effect.filter)) continue;
        }
        if (target.kind === 'creature' || target.kind === 'building') {
          const inst = instance(draft, target.instanceId);
          const healed = Math.min(amount, inst.damage);
          inst.damage -= healed;
          if (healed > 0) {
            emit(ctx, { type: 'creature_healed', instanceId: target.instanceId, amount: healed });
            enqueueTrigger(draft, ctx, 'on_heal', {
              player: source.player,
              instanceId: target.instanceId,
              targetInstanceId: target.instanceId,
              amount: healed,
            });
          }
        } else if (target.kind === 'player') {
          healPlayer(draft, ctx, target.playerId, amount);
        }
      }
      return;
    }
    case 'draw_cards': {
      const count = resolveStatAmount(draft, ctx, source, effect.count, payload, choices);
      if (count <= 0) return;
      if (effect.target) {
        for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
          if (target.kind === 'player') drawCards(draft, ctx, target.playerId, count);
        }
        return;
      }
      drawCards(draft, ctx, source.player, count);
      return;
    }
    case 'discard_top_deck': {
      const count = resolveStatAmount(draft, ctx, source, effect.count, undefined, choices);
      discardTopDeck(draft, ctx, source.player, count);
      return;
    }
    case 'opponent_discards': {
      const count = resolveStatAmount(draft, ctx, source, effect.count, undefined, choices);
      if (count <= 0) return;
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind === 'player') opponentDiscardsRandom(draft, ctx, target.playerId, count);
      }
      return;
    }
    case 'stat_buff': {
      if (effect.duration === 'aura') {
        throw new DomainError('aura_not_castable', 'aura effects are scanned, never executed');
      }
      const targets = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      const amount = resolveStatAmount(draft, ctx, source, effect.amount, undefined, choices);
      for (const target of targets) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        if (effect.filter && !targetMatchesFilter(draft, ctx, source, target, effect.filter)) continue;
        // Per-target conditions of the effect (Мисс Пушинка: «пока 7 урона»).
        if (!conditionsHold(draft, ctx, source, effect.conditions, target.instanceId, payload)) continue;
        const inst = instance(draft, target.instanceId);
        if (effect.duration === 'this_turn' || effect.duration === 'next_turn' || effect.duration === 'until_battle_phase') {
          draft.turnBuffs.push({
            instanceId: target.instanceId,
            stat: effect.stat,
            amount,
            grantedOnTurn: draft.turn,
            untilTurn: effect.duration === 'next_turn' ? draft.turn + 1 : undefined,
            untilBattlePhase: effect.duration === 'until_battle_phase' ? true : undefined,
            floorAttack: effect.floorAttack,
            multiplier: effect.multiplier,
          });
        } else {
          if (effect.stat === 'attack') inst.bonusAttack += amount;
          else inst.bonusDefense += amount;
          if (amount !== 0) {
            emit(ctx, {
              type: 'bonus_changed',
              instanceId: target.instanceId,
              cardId: inst.cardId,
              bonusAttack: inst.bonusAttack,
              bonusDefense: inst.bonusDefense,
            });
          }
        }
      }
      return;
    }
    case 'give_card': {
      // Передача карты с руки другому игроку (Дай пять!).
      const cardChoice = resolveCardChoice(effect.card, choices);
      if (!cardChoice) throw new DomainError('invalid_choice', 'give_card needs a hand card');
      const inst = instance(draft, cardChoice.instanceId);
      if (inst.location !== 'hand' || inst.controller !== source.player) {
        throw new DomainError('invalid_choice', 'give_card needs your hand card');
      }
      const receiver = resolveTarget(draft, ctx, effect.to, source, choices, payload).find(
        (t): t is { kind: 'player'; playerId: string } => t.kind === 'player',
      );
      if (!receiver) throw new DomainError('invalid_choice', 'give_card needs a player choice');
      const from = player(draft, source.player);
      const to = player(draft, receiver.playerId);
      from.hand.splice(from.hand.indexOf(inst.id), 1);
      inst.location = 'hand';
      inst.controller = receiver.playerId;
      to.hand.push(inst.id);
      emit(ctx, { type: 'card_returned', player: receiver.playerId, instanceId: inst.id, cardId: inst.cardId });
      return;
    }
    case 'heal_or_damage': {
      // «Восстанови или нанеси N урона» — режим выбирает игрок (ask heal_or_damage).
      if (effect.mode.kind !== 'choice') {
        throw new DomainError('invalid_choice', 'heal_or_damage needs a mode choice');
      }
      const modeChoice = choices?.[effect.mode.index];
      if (!modeChoice || modeChoice.kind !== 'mode') {
        throw new DomainError('invalid_choice', 'heal_or_damage needs a mode choice');
      }
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        if (modeChoice.mode === 'heal') {
          const inst = instance(draft, target.instanceId);
          const healed = Math.min(effect.amount, inst.damage);
          if (healed <= 0) continue;
          inst.damage -= healed;
          emit(ctx, { type: 'creature_healed', instanceId: target.instanceId, amount: healed });
          enqueueTrigger(draft, ctx, 'on_heal', {
            player: source.player,
            instanceId: target.instanceId,
            targetInstanceId: target.instanceId,
            amount: healed,
          });
          continue;
        }
        dealToCreature(draft, ctx, target.instanceId, effect.amount, source.instanceId, false);
      }
      return;
    }
    case 'remove_from_game': {
      // Громила: удалить из игры все карты с выбранным названием из сброса
      // выбранного игрока.
      const owner = resolveTarget(draft, ctx, effect.from, source, choices, payload).find(
        (t): t is { kind: 'player'; playerId: string } => t.kind === 'player',
      );
      if (!owner) throw new DomainError('invalid_choice', 'remove_from_game needs a player choice');
      const nameRef = effect.name;
      if (nameRef.kind !== 'choice') throw new DomainError('invalid_choice', 'remove_from_game needs a card choice');
      const nameChoice = choices?.[nameRef.index];
      if (!nameChoice || nameChoice.kind !== 'card') {
        throw new DomainError('invalid_choice', 'remove_from_game needs a card choice');
      }
      const nameCard = ctx.catalog.getCard(instance(draft, nameChoice.instanceId).cardId);
      if (!nameCard) throw new DomainError('invalid_choice', 'remove_from_game needs a known card');
      const p = draft.players[owner.playerId]!;
      for (const id of [...p.discard]) {
        const inst = instance(draft, id);
        const card = ctx.catalog.getCard(inst.cardId);
        if (!card || card.name !== nameCard.name) continue;
        p.discard.splice(p.discard.indexOf(id), 1);
        inst.location = 'removed';
        inst.zone = null;
        inst.slot = null;
        emit(ctx, { type: 'card_removed', player: owner.playerId, instanceId: id, cardId: card.id });
      }
      return;
    }
    case 'destroy': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        if (effect.filter && !targetMatchesFilter(draft, ctx, source, target, effect.filter)) continue;
        destroyInstanceWithTriggers(draft, ctx, target.instanceId);
      }
      return;
    }
    case 'move_creature': {
      const movers = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      const destinations = resolveTarget(draft, ctx, effect.destination, source, choices, payload);
      const dest = destinations[0];
      if (!dest || dest.kind !== 'land') {
        throw new DomainError('invalid_choice', 'move_creature needs a destination zone');
      }
      for (const mover of movers) {
        if (mover.kind !== 'creature') continue;
        moveCreatureToZone(draft, ctx, mover.instanceId, dest.playerId, dest.zone, effect.side);
      }
      return;
    }
    case 'move_building': {
      const movers = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      const destinations = resolveTarget(draft, ctx, effect.destination, source, choices, payload);
      const dest = destinations[0];
      if (!dest || dest.kind !== 'land') {
        throw new DomainError('invalid_choice', 'move_building needs a destination zone');
      }
      for (const mover of movers) {
        if (mover.kind !== 'creature' && mover.kind !== 'building') continue;
        const inst = instance(draft, mover.instanceId);
        if (inst.location !== 'field' || inst.slot !== 'building' || inst.zone === null) continue;
        const fromZone = inst.zone;
        const destZoneObj = draft.players[dest.playerId]!.zones[dest.zone]!;
        if (dest.playerId === inst.controller && dest.zone === fromZone) continue;
        const existing = zoneBuildings(destZoneObj);
        if (existing.length > 0 && !zoneAllowsExtraBuilding(draft, ctx, dest.playerId, dest.zone)) continue;
        clearZoneSlot(draft.players[inst.controller]!.zones[fromZone]!, 'building', mover.instanceId);
        inst.controller = dest.playerId;
        inst.zone = dest.zone;
        inst.movedThisTurn = true;
        addBuildingToZone(destZoneObj, mover.instanceId);
        emit(ctx, { type: 'card_moved', player: dest.playerId, instanceId: mover.instanceId, fromZone, toZone: dest.zone });
      }
      return;
    }
    case 'freeze_land': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'land') continue;
        if (effect.frozen) {
          freezeLand(draft, ctx, target.playerId, target.zone);
        } else {
          unfreezeLand(draft, ctx, target.playerId, target.zone);
        }
      }
      return;
    }
    case 'grant_protection': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature') continue;
        if (!draft.protections.some((pr) => pr.instanceId === target.instanceId)) {
          draft.protections.push({ instanceId: target.instanceId });
        }
      }
      return;
    }
    case 'unflip': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature') continue;
        const inst = instance(draft, target.instanceId);
        if (!inst.flipped) continue;
        inst.flipped = false;
      }
      return;
    }
    case 'grant_discount': {
      draft.discounts.push({
        player: source.player,
        cardType: effect.cardType,
        amount: effect.amount,
        grantedOnTurn: draft.turn,
      });
      return;
    }
    case 'ban_spells_next_turn': {
      // Дух ниндзя: the damaged player (payload.targetPlayer) is armed; the ban
      // activates at their turn start.
      const victim = payload?.targetPlayer;
      if (!victim) return;
      if (!draft.spellBansArmed.includes(victim)) draft.spellBansArmed.push(victim);
      return;
    }
    case 'remove_token': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'land') continue;
        const land = draft.players[target.playerId]!.lands[target.zone]!;
        if (land.iceTokens <= 0) {
          throw new DomainError('no_ice_token', `land ${target.zone} of ${target.playerId} has no ice token`);
        }
        const wasFrozen = land.frozen;
        land.iceTokens -= 1;
        land.frozen = land.iceTokens > 0;
        emit(ctx, { type: 'token_changed', player: target.playerId, zone: target.zone, iceTokens: land.iceTokens });
        if (wasFrozen && !land.frozen) {
          emit(ctx, { type: 'land_changed', player: target.playerId, zone: target.zone, change: 'unfrozen' });
        }
        enqueueTrigger(draft, ctx, 'on_ice_token_removed', { player: source.player, zone: target.zone, amount: 1 });
      }
      return;
    }
    case 'transfer_token': {
      const from = resolveTarget(draft, ctx, effect.target, source, choices, payload).find((t) => t.kind === 'land');
      const to = resolveTarget(draft, ctx, effect.destination, source, choices, payload).find((t) => t.kind === 'land');
      if (!from || !to) return;
      if (from.playerId === to.playerId && from.zone === to.zone) {
        throw new DomainError('invalid_choice', 'transfer_token needs two different lands');
      }
      const fromLand = draft.players[from.playerId]!.lands[from.zone]!;
      if (fromLand.iceTokens <= 0) {
        throw new DomainError('no_ice_token', `land ${from.zone} of ${from.playerId} has no ice token`);
      }
      const fromWasFrozen = fromLand.frozen;
      fromLand.iceTokens -= 1;
      fromLand.frozen = fromLand.iceTokens > 0;
      const toLand = draft.players[to.playerId]!.lands[to.zone]!;
      const toWasFrozen = toLand.frozen;
      toLand.iceTokens += 1;
      toLand.frozen = toLand.iceTokens > 0;
      emit(ctx, { type: 'token_changed', player: from.playerId, zone: from.zone, iceTokens: fromLand.iceTokens });
      if (fromWasFrozen && !fromLand.frozen) {
        emit(ctx, { type: 'land_changed', player: from.playerId, zone: from.zone, change: 'unfrozen' });
      }
      emit(ctx, { type: 'token_changed', player: to.playerId, zone: to.zone, iceTokens: toLand.iceTokens });
      if (!toWasFrozen && toLand.frozen) {
        emit(ctx, { type: 'land_changed', player: to.playerId, zone: to.zone, change: 'frozen' });
        enqueueTrigger(draft, ctx, 'on_freeze', { player: to.playerId, zone: to.zone });
      }
      return;
    }
    case 'flip_land': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'land') continue;
        const land = draft.players[target.playerId]!.lands[target.zone]!;
        if (land.flipped === effect.down) continue; // already in the wanted state
        // Защита земли (Яблочный страж, docs §H15): чужой флип вниз не проходит.
        if (effect.down && landFlipProtected(draft, ctx, target.playerId, target.zone, source.player)) continue;
        land.flipped = effect.down;
        if (effect.until === 'next_own_turn') {
          draft.landFlipEffects.push({
            owner: target.playerId,
            zone: target.zone,
            down: effect.down,
            grantedOnTurn: draft.turn,
            untilPlayer: source.player,
          });
        }
        if (effect.rememberLinked && source.instanceId) {
          instance(draft, source.instanceId).linkedLand = { player: target.playerId, zone: target.zone };
        }
        emit(ctx, { type: 'land_changed', player: target.playerId, zone: target.zone, change: effect.down ? 'flipped' : 'unflipped' });
        enqueueTrigger(draft, ctx, 'on_flip', { player: target.playerId, zone: target.zone });
      }
      return;
    }
    case 'win_if_opponents_deck_empty': {
      if (draft.status === 'finished') return;
      const opponents = opponentsOf(draft, source.player);
      const allEmpty = opponents.length > 0 && opponents.every((pid) => draft.players[pid]!.deck.length === 0);
      if (allEmpty) {
        const team = teamOf(draft, source.player);
        finishMatch(draft, ctx, team ? [...team.playerIds] : [source.player], 'elimination');
      }
      return;
    }
    case 'gain_shield': {
      const targets = resolveTarget(draft, ctx, effect.target, source, choices, payload);
      for (const target of targets) {
        if (target.kind !== 'creature') continue;
        const inst = instance(draft, target.instanceId);
        inst.shield += effect.amount;
        emit(ctx, { type: 'shield_changed', instanceId: target.instanceId, cardId: inst.cardId, shield: inst.shield });
      }
      return;
    }
    case 'return_from_discard': {
      const count = resolveStatAmount(draft, ctx, source, effect.count, payload, choices);
      returnCards(draft, ctx, source, effect, count);
      return;
    }
    case 'discard_from_hand': {
      const asks = effect.count;
      const picks = (choices ?? []).filter((c) => c.kind === 'card');
      const p = player(draft, source.player);
      for (const pick of picks.slice(0, asks)) {
        const inst = instance(draft, pick.instanceId);
        if (inst.location !== 'hand' || inst.controller !== source.player) {
          throw new DomainError('invalid_choice', 'discard_from_hand needs own hand cards');
        }
      }
      for (const pick of picks.slice(0, asks)) {
        const inst = instance(draft, pick.instanceId);
        inst.location = 'discard';
        moveId(p.hand, p.discard, inst.id);
        emit(ctx, { type: 'card_discarded', player: source.player, instanceId: inst.id, cardId: inst.cardId, from: 'hand' });
        noteDiscard(draft, ctx, source.player, { instanceId: inst.id, cardId: inst.cardId, from: 'hand' });
      }
      return;
    }
    case 'return_to_owner': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        const inst = instance(draft, target.instanceId);
        if (inst.location !== 'field' && inst.location !== 'companion') continue;
        const prevZone = inst.zone;
        const prevController = inst.controller;
        const prevBurns = inst.burnTokens ?? 0;
        const wasFlipped = inst.flipped;
        const wasMuted = isMuted(draft, ctx, target.instanceId);
        const prevLinkedLand = inst.linkedLand ? { ...inst.linkedLand } : undefined;
        const attachedIds = [...(inst.attached ?? [])];
        const absorbedIds = [...(inst.absorbed ?? [])];
        if (inst.zone !== null && inst.slot) {
          const zoneOwner = draft.players[prevController]!;
          clearZoneSlot(zoneOwner.zones[inst.zone]!, inst.slot, target.instanceId);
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
          const eo = extra.owner ?? ownerId;
          const eAlive = !draft.players[eo]!.eliminated;
          extra.location = eAlive ? 'discard' : 'removed';
          extra.zone = null;
          extra.slot = null;
          resetInstanceState(extra);
          if (eAlive) draft.players[eo]!.discard.push(extraId);
        }
        if (ownerAlive) {
          draft.players[ownerId]!.hand.push(target.instanceId);
          emit(ctx, { type: 'card_returned', player: ownerId, instanceId: target.instanceId, cardId: inst.cardId });
          bumpCounter(draft, 'returned_to_hand', ownerId);
          enqueueTrigger(draft, ctx, 'on_return_to_hand', { instanceId: target.instanceId, cardId: inst.cardId, player: ownerId, zone: prevZone });
        } else {
          emit(ctx, { type: 'card_removed', player: ownerId, instanceId: target.instanceId, cardId: inst.cardId });
        }
        enqueueLeavePlay(draft, ctx, target.instanceId, inst.cardId, prevController, prevZone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
      }
      return;
    }
    case 'reveal_deck_top': {
      const p = player(draft, source.player);
      const count = Math.min(effect.count, p.deck.length);
      const window: string[] = [];
      for (let i = 0; i < count; i++) window.push(p.deck[i]!);
      draft.revealed[source.player] = window;
      emit(ctx, {
        type: 'cards_revealed',
        player: source.player,
        cardIds: window.map((id) => draft.instances[id]?.cardId ?? id),
      });
      return;
    }
    case 'reveal_until': {
      const p = player(draft, source.player);
      const window = draft.revealed[source.player] ?? [];
      const match = effect.match;
      const isMatch = (cardId: string): boolean => cardMatchesRevealFilter(ctx.catalog.getCard(cardId), match);
      let cursor = window.length;
      let found = window.some((id) => isMatch(draft.instances[id]!.cardId));
      while (!found && cursor < effect.max && cursor < p.deck.length) {
        const id = p.deck[cursor]!;
        window.push(id);
        cursor += 1;
        found = isMatch(draft.instances[id]!.cardId);
      }
      draft.revealed[source.player] = window;
      if (window.length > 0) {
        emit(ctx, {
          type: 'cards_revealed',
          player: source.player,
          cardIds: window.map((id) => draft.instances[id]?.cardId ?? id),
        });
      }
      return;
    }
    case 'play_from_hand': {
      const pick = resolveCardChoice(effect.target, choices);
      if (!pick) throw new DomainError('invalid_choice', 'play_from_hand needs a hand card');
      const handInst = instance(draft, pick.instanceId);
      const handCard = ctx.catalog.getCard(handInst.cardId);
      if (!handCard || handInst.location !== 'hand' || handInst.controller !== source.player) {
        throw new DomainError('invalid_choice', 'play_from_hand needs your hand card');
      }
      if (effect.maxCost !== undefined && handCard.cost > effect.maxCost) {
        throw new DomainError('invalid_choice', `card costs more than ${effect.maxCost}`);
      }
      if (effect.exactCost !== undefined && handCard.cost !== effect.exactCost) {
        throw new DomainError('invalid_choice', `card must cost exactly ${effect.exactCost}`);
      }
      if (effect.match?.type && handCard.type !== effect.match.type) {
        throw new DomainError('invalid_choice', `card is not a ${effect.match.type}`);
      }
      const hand = player(draft, source.player).hand;
      const handIdx = hand.indexOf(pick.instanceId);
      if (handIdx >= 0) hand.splice(handIdx, 1);
      playFreeCard(draft, ctx, source, choices, payload, pick.instanceId, handCard, effect.destination);
      return;
    }
    case 'play_from_discard': {
      // Карта выбрана из сброса (own_discard_card / any_discard_card) и играется
      // бесплатно: существо/строение → в землю, заклинание → on_cast.
      // Без явной ссылки берётся ПЕРВАЯ подходящая карта своей стопки сброса
      // («сыграй Кормежника из сброса» — Амбар с сеном).
      const picked = resolveCardChoice(effect.target, choices);
      const inst = picked
        ? instance(draft, picked.instanceId)
        : firstDiscardMatch(draft, ctx, source.player, effect.match);
      if (!inst) throw new DomainError('invalid_choice', 'play_from_discard needs a discard card');
      const card = ctx.catalog.getCard(inst.cardId);
      if (!card || inst.location !== 'discard') {
        throw new DomainError('invalid_choice', 'play_from_discard needs a card from a discard pile');
      }
      // Свой сброс или любой (Последний шанс — «твоего сброса или сброса противника»).
      const owner = draft.players[inst.controller]!;
      if (effect.from !== 'any' && inst.controller !== source.player) {
        throw new DomainError('invalid_choice', 'play_from_discard needs your own discard card');
      }
      if (effect.match?.type && card.type !== effect.match.type) {
        throw new DomainError('invalid_choice', `card is not a ${effect.match.type}`);
      }
      if (effect.match?.maxCost !== undefined && card.cost > effect.match.maxCost) {
        throw new DomainError('invalid_choice', `card costs more than ${effect.match.maxCost}`);
      }
      if (effect.match?.exactCost !== undefined && card.cost !== effect.match.exactCost) {
        throw new DomainError('invalid_choice', `card must cost exactly ${effect.match.exactCost}`);
      }
      if (effect.match?.cardIds && !effect.match.cardIds.includes(card.id)) {
        throw new DomainError('invalid_choice', 'card does not match');
      }
      // Из сброса — в игру: карта покидает стопку сброса.
      owner.discard.splice(owner.discard.indexOf(inst.id), 1);
      // Карта из чужого сброса переходит под контроль владельца способности.
      inst.controller = source.player;
      inst.location = 'removed';
      playFreeCard(draft, ctx, source, choices, payload, inst.id, card, effect.destination);
      return;
    }
    case 'play_revealed': {
      const p = player(draft, source.player);
      const window = draft.revealed[source.player] ?? [];
      const playedId = window[window.length - 1];
      const rest = window.slice(0, -1);
      // The rest of the window shuffles back into the deck (RNG, «перемешай»).
      draft.revealed[source.player] = [];
      delete draft.revealed[source.player];
      const deckRest = rest.filter((id) => p.deck.includes(id));
      for (const id of deckRest) {
        const idx = p.deck.indexOf(id);
        if (idx >= 0) p.deck.splice(idx, 1);
      }
      for (const id of deckRest) {
        p.deck.splice(rngInt(draft.rng, p.deck.length + 1), 0, id);
      }
      if (!playedId) return; // nothing matched — window shuffled back
      const inst = instance(draft, playedId);
      const card = ctx.catalog.getCard(inst.cardId);
      if (!card) return;
      const deckIdx = p.deck.indexOf(playedId);
      if (deckIdx >= 0) p.deck.splice(deckIdx, 1);
      playFreeCard(draft, ctx, source, choices, payload, playedId, card, effect.destination);
      return;
    }
    case 'resolve_revealed': {
      const window = draft.revealed[source.player] ?? [];
      // The revealed_card ask validates the pick on resolve_choice; the choice index
      // declared in this effect is how the lazy pipeline knows it is awaited.
      const pick = (choices ?? []).find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
      if (!pick || !window.includes(pick.instanceId)) {
        throw new DomainError('invalid_choice', 'resolve_revealed needs a card of the revealed window');
      }
      const p = player(draft, source.player);
      const handCountBefore = p.hand.length;
      const id = pick.instanceId;
      // Remove the picked card from the window and the deck.
      draft.revealed[source.player] = window.filter((x) => x !== id);
      const deckIndex = p.deck.indexOf(id);
      if (deckIndex >= 0) p.deck.splice(deckIndex, 1);
      const inst = instance(draft, id);
      const remaining = [...(draft.revealed[source.player] ?? [])];
      if (effect.to === 'hand') {
        inst.location = 'hand';
        p.hand.push(id);
        if (effect.freePlay) {
          draft.armedFreePlays.push({ player: source.player, instanceId: id, expiresTurn: draft.turn });
        }
      } else if (effect.to === 'deck_top') {
        if (effect.rest === 'deck' && remaining.length > 0) {
          for (const restId of remaining) {
            const restIndex = p.deck.indexOf(restId);
            if (restIndex >= 0) p.deck.splice(restIndex, 1);
          }
          for (const restId of remaining) {
            p.deck.splice(rngInt(draft.rng, p.deck.length + 1), 0, restId);
          }
        }
        p.deck.unshift(id);
      } else {
        p.deck.push(id); // bottom of deck
      }
      // Rest of the window: discarded (default), kept in hand (hand-size gate), or kept in the deck (reorder).
      for (const restId of remaining) {
        if (effect.to === 'deck_top' && effect.rest === 'deck') continue;
        const restInst = instance(draft, restId);
        const restIndex = p.deck.indexOf(restId);
        if (restIndex >= 0) p.deck.splice(restIndex, 1);
        if (effect.keepRestIfHandAtMost !== undefined && handCountBefore <= effect.keepRestIfHandAtMost) {
          restInst.location = 'hand';
          p.hand.push(restId);
          emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
          continue;
        }
        restInst.location = 'discard';
        p.discard.push(restId);
        emit(ctx, { type: 'card_discarded', player: source.player, instanceId: restId, cardId: restInst.cardId, from: 'deck' });
      }
      delete draft.revealed[source.player];
      return;
    }
    case 'grant_ability': {
      // Aura-grant: read live by the floop gate; nothing to materialise.
      return;
    }
    case 'distribute_damage': {
      const ids = resolveTarget(draft, ctx, effect.among, source, choices, payload)
        .filter((t) => t.kind === 'creature' || t.kind === 'building')
        .map((t) => (t as { instanceId: string }).instanceId);
      const answer = choices?.find((c): c is Extract<TargetChoice, { kind: 'amounts' }> => c.kind === 'amounts');
      const values = answer?.values ?? [];
      const total = resolveStatAmount(draft, ctx, source, effect.amount, payload, choices);
      if (ids.length !== values.length || values.some((v) => !Number.isInteger(v) || v < 0)) {
        throw new DomainError('invalid_choice', 'distribute_damage needs one amount per creature');
      }
      const before = ids.reduce((sum, id) => sum + instance(draft, id).damage, 0);
      if (values.reduce((a, b) => a + b, 0) !== before + total) {
        throw new DomainError('invalid_choice', 'distributed damage must add up to the resolved amount');
      }
      for (let i = 0; i < ids.length; i++) {
        if (values[i]! < instance(draft, ids[i]!).damage) {
          throw new DomainError('invalid_choice', 'distributed damage may not remove damage');
        }
        if (effect.cap !== 'none' && values[i]! >= computeEff(draft, ctx, ids[i]!).defense) {
          throw new DomainError('invalid_choice', 'distributed damage may not kill the creature');
        }
      }
      ids.forEach((id, i) => {
        const inst = instance(draft, id);
        const added = values[i]! - inst.damage;
        if (added === 0) return;
        inst.damage = values[i]!;
        draft.lastHits[id] = source.instanceId;
        emit(ctx, {
          type: 'damage_dealt',
          sourceInstanceId: source.instanceId,
          targetInstanceId: id,
          targetPlayer: null,
          amount: added,
          absorbedByShield: 0,
          toTarget: added,
        });
      });
      return;
    }
    case 'redistribute_damage': {
      const ids = resolveTarget(draft, ctx, effect.among, source, choices, payload)
        .filter((t) => t.kind === 'creature' || t.kind === 'building')
        .map((t) => (t as { instanceId: string }).instanceId);
      const answer = choices?.find((c): c is Extract<TargetChoice, { kind: 'amounts' }> => c.kind === 'amounts');
      const values = answer?.values ?? [];
      if (ids.length !== values.length || values.some((v) => !Number.isInteger(v) || v < 0)) {
        throw new DomainError('invalid_choice', 'redistribute_damage needs one amount per creature');
      }
      const before = ids.reduce((sum, id) => sum + instance(draft, id).damage, 0);
      if (values.reduce((a, b) => a + b, 0) !== before) {
        throw new DomainError('invalid_choice', 'redistributed damage total must be preserved');
      }
      ids.forEach((id, i) => {
        if (effect.cap !== 'none' && values[i]! >= computeEff(draft, ctx, id).defense) {
          throw new DomainError('invalid_choice', 'redistributed damage may not kill the creature');
        }
      });
      ids.forEach((id, i) => {
        const inst = instance(draft, id);
        const delta = values[i]! - inst.damage;
        inst.damage = values[i]!;
        if (delta > 0) {
          // Damage went UP: a dealt-damage fact (journal/animation), not a heal.
          draft.lastHits[id] = source.instanceId;
          emit(ctx, {
            type: 'damage_dealt',
            sourceInstanceId: source.instanceId,
            targetInstanceId: id,
            targetPlayer: null,
            amount: delta,
            absorbedByShield: 0,
            toTarget: delta,
          });
        } else if (delta < 0) {
          emit(ctx, { type: 'creature_healed', instanceId: id, amount: -delta });
        }
      });
      return;
    }
    case 'set_land_type': {
      const lands = resolveTarget(draft, ctx, effect.target, source, choices, payload)
        .filter((t) => t.kind === 'land');
      const chosen = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option')?.option;
      const next = effect.landType === 'chosen' ? chosen : effect.landType;
      if (!next || !['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava'].includes(next)) {
        throw new DomainError('invalid_choice', 'set_land_type needs a valid land type');
      }
      for (const land of lands) {
        if (land.kind !== 'land') continue;
        const state = draft.players[land.playerId]!.lands[land.zone]!;
        if (state.flipped) {
          state.flipped = false;
          emit(ctx, { type: 'land_changed', player: land.playerId, zone: land.zone, change: 'unflipped' });
        }
        if (state.originalType === undefined) state.originalType = state.type;
        state.type = next as import('../types').LandType;
        state.typeChangedOnTurn = draft.turn;
        state.cannotFlipUntilTurn = draft.turn;
        emit(ctx, { type: 'land_changed', player: land.playerId, zone: land.zone, change: 'type_changed' });
      }
      return;
    }
    case 'swap_field_cards': {
      const [a] = resolveTarget(draft, ctx, effect.a, source, choices, payload);
      const [b] = resolveTarget(draft, ctx, effect.b, source, choices, payload);
      if (!a || !b || (a.kind !== 'creature' && a.kind !== 'building') || (b.kind !== 'creature' && b.kind !== 'building')) {
        return;
      }
      const ia = instance(draft, (a as { instanceId: string }).instanceId);
      const ib = instance(draft, (b as { instanceId: string }).instanceId);
      if (ia.location !== 'field' || ib.location !== 'field' || ia.zone === null || ib.zone === null || ia.slot === null || ia.slot !== ib.slot) return;
      if (ia.slot !== 'creature' && ia.slot !== 'building') return;
      const slot: 'creature' | 'building' = ia.slot;
      const fromA = ia.zone;
      const fromB = ib.zone;
      const za = draft.players[ia.controller]!.zones[fromA]!;
      const zb = draft.players[ib.controller]!.zones[fromB]!;
      if (slot === 'building') {
        clearZoneSlot(za, 'building', ia.id);
        clearZoneSlot(zb, 'building', ib.id);
        addBuildingToZone(za, ib.id);
        addBuildingToZone(zb, ia.id);
      } else {
        swapZoneCreatures(za, ia.id, zb, ib.id);
      }
      ia.zone = fromB;
      ib.zone = fromA;
      ia.movedThisTurn = true;
      ib.movedThisTurn = true;
      // Same facts as any lane change: counter, public movement events, triggers.
      bumpCounter(draft, 'line_change', ia.controller);
      bumpCounter(draft, 'line_change', ib.controller);
      const idA = ia.id;
      const idB = ib.id;
      emit(ctx, { type: 'card_moved', player: ia.controller, instanceId: idA, fromZone: fromA, toZone: fromB });
      emit(ctx, { type: 'card_moved', player: ib.controller, instanceId: idB, fromZone: fromB, toZone: fromA });
      enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: idA, player: ia.controller, zone: fromB });
      enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: idB, player: ib.controller, zone: fromA });
      return;
    }
    case 'attach_card': {
      const hostRef = resolveTarget(draft, ctx, effect.to, source, choices, payload)[0];
      const cardRef = resolveTarget(draft, ctx, effect.card, source, choices, payload)[0];
      if (!hostRef || (hostRef.kind !== 'creature' && hostRef.kind !== 'building')) return;
      // Карта может прийти с доски (creature/building) или из стопки/колоды
      // (kind 'card' — верх чужого сброса, ответ карточного ask'а).
      let cardId: string | null = null;
      if (cardRef && (cardRef.kind === 'creature' || cardRef.kind === 'building' || cardRef.kind === 'card')) {
        cardId = cardRef.instanceId;
      }
      if (!cardId) return;
      const host = instance(draft, (hostRef as { instanceId: string }).instanceId);
      const attached = instance(draft, cardId);
      if (attached.location === 'field' || attached.location === 'companion') {
        const prevBurns = attached.burnTokens ?? 0;
        const wasFlipped = attached.flipped;
        const prevLinkedLand = attached.linkedLand ? { ...attached.linkedLand } : undefined;
        const wasMuted = isMuted(draft, ctx, cardId);
        if (attached.zone !== null && attached.slot) {
          const owner = draft.players[attached.controller]!;
          clearZoneSlot(owner.zones[attached.zone]!, attached.slot, cardId);
        }
        if (attached.location === 'companion') draft.players[attached.controller]!.companion = null;
        enqueueLeavePlay(draft, ctx, cardId, attached.cardId, attached.controller, attached.zone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
      }
      // Изъятие из публичных стопок/руки: id не должен оставаться в сбросе или руке.
      if (attached.location === 'discard') {
        const owner = draft.players[attached.controller]!;
        owner.discard = owner.discard.filter((x) => x !== cardId);
      } else if (attached.location === 'hand') {
        const owner = draft.players[attached.controller]!;
        owner.hand = owner.hand.filter((x) => x !== cardId);
      }
      host.attached = [...(host.attached ?? []), cardId];
      attached.location = 'removed';
      attached.zone = null;
      attached.slot = null;
      emit(ctx, { type: 'card_removed', player: source.player, instanceId: cardId, cardId: attached.cardId });
      return;
    }
    case 'repeat_effect': {
      const times = resolveStatAmount(draft, ctx, source, effect.times, payload, choices);
      const perStep = countChoiceRefs(effect.effect);
      for (let i = 0; i < times; i++) {
        const slice = perStep > 0 ? (choices ?? []).slice(i * perStep, (i + 1) * perStep) : choices;
        runEffect(draft, ctx, effect.effect, source, slice, payload);
      }
      return;
    }
    case 'discard_chosen': {
      let id: string | null = null;
      if (effect.card.kind === 'choice') {
        const answer = choices?.[effect.card.index];
        if (!answer || answer.kind !== 'card') {
          throw new DomainError('invalid_choice', 'discard_chosen needs a card answer');
        }
        id = answer.instanceId;
      } else {
        const [target] = resolveTarget(draft, ctx, effect.card, source, choices, payload);
        if (target && (target.kind === 'creature' || target.kind === 'building')) {
          id = target.instanceId;
        }
      }
      if (!id) return;
      const inst = instance(draft, id);
      let from: 'hand' | 'field' | 'companion';
      const prevController = inst.controller;
      const prevZone = inst.zone;
      const prevBurns = inst.burnTokens ?? 0;
      const wasFlipped = inst.flipped;
      const wasMuted = (inst.location === 'field' || inst.location === 'companion') ? isMuted(draft, ctx, id) : false;
      const attachedIds = [...(inst.attached ?? [])];
      const absorbedIds = [...(inst.absorbed ?? [])];
      if (inst.location === 'hand') {
        const p = draft.players[prevController]!;
        p.hand = p.hand.filter((x) => x !== id);
        from = 'hand';
      } else if (inst.location === 'field' || inst.location === 'companion') {
        if (inst.zone !== null && inst.slot) {
          const zoneCtrl = draft.players[prevController]!;
          clearZoneSlot(zoneCtrl.zones[inst.zone]!, inst.slot, id);
        }
        if (inst.location === 'companion') draft.players[prevController]!.companion = null;
        from = inst.location;
        enqueueLeavePlay(draft, ctx, id, inst.cardId, prevController, prevZone, wasMuted, prevBurns, wasFlipped);
      } else {
        return; // deck / discard / removed — nothing to discard
      }
      const ownerId = inst.owner ?? prevController;
      const ownerAlive = !draft.players[ownerId]!.eliminated;
      inst.location = ownerAlive ? 'discard' : 'removed';
      inst.zone = null;
      inst.slot = null;
      resetInstanceState(inst);
      for (const extraId of [...attachedIds, ...absorbedIds]) {
        const extra = draft.instances[extraId];
        if (!extra) continue;
        const eo = extra.owner ?? ownerId;
        const eAlive = !draft.players[eo]!.eliminated;
        extra.location = eAlive ? 'discard' : 'removed';
        extra.zone = null;
        extra.slot = null;
        resetInstanceState(extra);
        if (eAlive) draft.players[eo]!.discard.push(extraId);
      }
      if (ownerAlive) {
        draft.players[ownerId]!.discard.push(id);
        emit(ctx, { type: 'card_discarded', player: ownerId, instanceId: id, cardId: inst.cardId, from });
        noteDiscard(draft, ctx, ownerId, { instanceId: id, cardId: inst.cardId, from });
      }
      return;
    }
    case 'pay_life': {
      const next = currentLives(draft, source.player) - effect.amount;
      setLives(draft, source.player, next);
      emit(ctx, { type: 'lives_changed', player: source.player, delta: -effect.amount, lives: next });
      enqueueTrigger(draft, ctx, 'on_lives_changed', { player: source.player, amount: -effect.amount });
      return;
    }
    case 'banish_card': {
      // Remove ONE specific card from the game (Марселина: из стопки сброса).
      const [target] = resolveTarget(draft, ctx, effect.card, source, choices, payload);
      if (!target) return;
      let id: string | null = null;
      if (target.kind === 'creature' || target.kind === 'building' || target.kind === 'card') {
        id = target.instanceId;
      }
      if (!id) return;
      const inst = instance(draft, id);
      if (inst.location === 'discard') {
        const owner = draft.players[inst.controller]!;
        owner.discard = owner.discard.filter((x) => x !== id);
      } else if (inst.location === 'hand') {
        const owner = draft.players[inst.controller]!;
        owner.hand = owner.hand.filter((x) => x !== id);
      } else if (inst.location !== 'deck') {
        return; // field cards are not banished by this op
      } else {
        draft.players[inst.controller]!.deck = draft.players[inst.controller]!.deck.filter((x) => x !== id);
      }
      inst.location = 'removed';
      inst.zone = null;
      inst.slot = null;
      emit(ctx, { type: 'card_removed', player: inst.controller, instanceId: id, cardId: inst.cardId });
      enqueueTrigger(draft, ctx, 'on_timeout', { player: source.player, instanceId: id, cardId: inst.cardId });
      return;
    }
    case 'peek_deck_top': {
      // PRIVATE window (docs §H8): the cards stay in the deck, no public event.
      const p = player(draft, source.player);
      draft.peeks[source.player] = p.deck.slice(0, Math.max(0, effect.count));
      return;
    }
    case 'resolve_peek': {
      // The `choose_option` answer arrives AFTER the reveal (lazy effect_step,
      // docs §H7): `discard` sends the peeked cards to the discard pile, anything
      // else keeps them in the deck. The window closes in every case.
      const peeked = draft.peeks[source.player] ?? [];
      delete draft.peeks[source.player];
      const answer = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option');
      if (answer?.option !== 'discard' || peeked.length === 0) return;
      const p = player(draft, source.player);
      p.deck = p.deck.filter((id) => !peeked.includes(id));
      for (const id of peeked) {
        const inst = instance(draft, id);
        inst.location = 'discard';
        inst.zone = null;
        inst.slot = null;
        p.discard.push(id);
        emit(ctx, { type: 'card_discarded', player: source.player, instanceId: id, cardId: inst.cardId, from: 'deck' });
        noteDiscard(draft, ctx, source.player, { instanceId: id, cardId: inst.cardId, from: 'deck' });
      }
      return;
    }
    case 'resolve_peek_discard_draw': {
      const peeked = draft.peeks[source.player] ?? [];
      const resolved = resolveTarget(draft, ctx, effect.card, source, choices, payload);
      const picked = resolved.find((t): t is Extract<ResolvedTarget, { kind: 'card' }> => t.kind === 'card');
      const fallback = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
      const pickedId = picked?.instanceId ?? fallback?.instanceId;
      if (!pickedId || !peeked.includes(pickedId)) {
        throw new DomainError('invalid_choice', 'resolve_peek_discard_draw needs a card from peek window');
      }
      delete draft.peeks[source.player];
      const p = player(draft, source.player);
      const peekSet = new Set(peeked);
      p.deck = p.deck.filter((id) => !peekSet.has(id));

      const discardedInst = instance(draft, pickedId);
      discardedInst.location = 'discard';
      discardedInst.zone = null;
      discardedInst.slot = null;
      p.discard.push(pickedId);
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: pickedId, cardId: discardedInst.cardId, from: 'deck' });
      noteDiscard(draft, ctx, source.player, { instanceId: pickedId, cardId: discardedInst.cardId, from: 'deck' });

      const drawnIds = peeked.filter((id) => id !== pickedId);
      for (const id of drawnIds) {
        const inst = instance(draft, id);
        inst.location = 'hand';
        inst.zone = null;
        inst.slot = null;
        p.hand.push(id);
        bumpCounter(draft, 'cards_drawn', source.player);
      }
      if (drawnIds.length > 0) {
        // Hidden info rule: card_drawn never contains drawn card IDs.
        emit(ctx, { type: 'card_drawn', player: source.player, count: drawnIds.length });
        enqueueTrigger(draft, ctx, 'on_draw', { player: source.player, count: drawnIds.length });
      }
      return;
    }
    case 'lane_strike_all': {
      laneStrikeAllCore(draft, ctx, source.player, source, effect.filter);
      return;
    }
    case 'ready_creature': {
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind === 'creature' || target.kind === 'building') {
          instance(draft, (target as { instanceId: string }).instanceId).flipped = false;
        }
      }
      return;
    }
    case 'freeze_creature': {
      // Flip now + skip the next readying (docs §H13). No public event: the
      // flipped state is visible in the snapshot.
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature') continue;
        const inst = instance(draft, target.instanceId);
        inst.flipped = true;
        inst.frozenUntilTurn = draft.turn + 1;
      }
      return;
    }
    case 'set_instance_flag': {
      const flag = effect.flag;
      const value = effect.value ?? true;
      for (const target of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        const inst = instance(draft, (target as { instanceId: string }).instanceId);
        inst[flag] = value;
        if (flag === 'entersTapped' && value) inst.flipped = true;
      }
      return;
    }
    case 'destroy_own_n': {
      const count = Math.max(0, resolveStatAmount(draft, ctx, source, effect.count, payload, choices));
      const own = player(draft, source.player).zones
        .map((z) => z.creature)
        .filter((id): id is string => id !== null)
        .slice(0, count);
      for (const id of own) destroyInstanceWithTriggers(draft, ctx, id);
      if (own.length > 0) drawCards(draft, ctx, source.player, own.length);
      return;
    }
    case 'gain_actions':
      player(draft, source.player).actions += effect.amount;
      return;
    case 'grant_modifier':
      draft.turnModifiers.push({
        instanceId: source.instanceId ?? '',
        effect: effect.modifier,
        grantedOnTurn: draft.turn,
        duration: effect.duration ?? 'this_turn',
      });
      return;
    case 'arm_free_play':
      draft.armedFreePlays.push({
        player: source.player,
        cardType: effect.cardType,
        minCost: effect.minCost,
        exactCost: effect.exactCost,
        expiresTurn: draft.turn,
      });
      return;
    case 'burn_creature': {
      const amount = effect.amount ?? 1;
      for (const t of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
        if (t.kind === 'creature') burnCreature(draft, ctx, t.instanceId, amount, source.player);
      }
      return;
    }
    case 'remove_tokens': {
      let totalRemoved = 0;
      const pickChoice = choices?.find(
        (c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal',
      );
      if (pickChoice) {
        for (const pick of pickChoice.removals) {
          if (pick.kind === 'creature' && pick.instanceId) {
            const inst = instance(draft, pick.instanceId);
            if (pick.token === 'burn') {
              const take = Math.min(inst.burnTokens ?? 0, pick.count);
              inst.burnTokens = (inst.burnTokens ?? 0) - take;
              totalRemoved += take;
              if (take > 0) emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: inst.burnTokens ?? 0 });
            } else if (pick.token === 'damage') {
              const take = Math.min(inst.damage, pick.count);
              inst.damage -= take;
              totalRemoved += take;
              if (take > 0) {
                emit(ctx, { type: 'creature_healed', instanceId: inst.id, amount: take });
                enqueueTrigger(draft, ctx, 'on_heal', {
                  player: source.player,
                  instanceId: inst.id,
                  targetInstanceId: inst.id,
                  amount: take,
                });
              }
            } else if (pick.token === 'shield') {
              const take = Math.min(inst.shield, pick.count);
              inst.shield -= take;
              totalRemoved += take;
              if (take > 0) emit(ctx, { type: 'shield_changed', instanceId: inst.id, cardId: inst.cardId, shield: inst.shield });
            } else if (pick.token === 'attack_token') {
              const take = Math.min(Math.max(0, inst.bonusAttack), pick.count);
              inst.bonusAttack -= take;
              totalRemoved += take;
              if (take > 0) emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
            } else if (pick.token === 'defense_token') {
              const take = Math.min(Math.max(0, inst.bonusDefense), pick.count);
              inst.bonusDefense -= take;
              totalRemoved += take;
              if (take > 0) emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
            }
          } else if (pick.kind === 'land' && pick.playerId && pick.zone !== undefined) {
            if (pick.token === 'ice') totalRemoved += removeIceToken(draft, ctx, pick.playerId, pick.zone, pick.count);
          } else if (pick.kind === 'player' && pick.playerId) {
            const tp = draft.players[pick.playerId];
            if (tp) {
              if (pick.token === 'ice') {
                const take = Math.min(tp.heroIceTokens ?? 0, pick.count);
                tp.heroIceTokens = (tp.heroIceTokens ?? 0) - take;
                totalRemoved += take;
              } else if (pick.token === 'burn') {
                const take = Math.min(tp.burnTokens ?? 0, pick.count);
                tp.burnTokens = (tp.burnTokens ?? 0) - take;
                totalRemoved += take;
                if (take > 0) emit(ctx, { type: 'burn_changed', player: pick.playerId, burnTokens: tp.burnTokens ?? 0 });
              }
            }
          }
        }
        if (totalRemoved > 0 && effect.onRemoved) {
          runEffect(draft, ctx, effect.onRemoved, source, choices, payload);
        }
        return;
      }
      if (effect.target) {
        for (const t of resolveTarget(draft, ctx, effect.target, source, choices, payload)) {
          if (t.kind === 'creature') {
            const inst = instance(draft, t.instanceId);
            if ((inst.burnTokens ?? 0) > 0) {
              inst.burnTokens = (inst.burnTokens ?? 0) - 1;
              totalRemoved += 1;
              emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: inst.burnTokens ?? 0 });
            }
          } else if (t.kind === 'land') {
            totalRemoved += removeIceToken(draft, ctx, t.playerId, t.zone, 1);
          }
        }
      }
      if (totalRemoved > 0 && effect.onRemoved) {
        runEffect(draft, ctx, effect.onRemoved, source, choices, payload);
      }
      return;
    }
  }
}

/** Move one field creature to an empty zone (own or any side) and fire on_line_change. */
function moveCreatureToZone(
  draft: Draft<MatchState>,
  ctx: Ctx,
  instanceId: string,
  destPlayerId: string,
  zone: number,
  side: 'own' | 'any',
): void {
  const inst = instance(draft, instanceId);
  if (inst.location !== 'field' || inst.slot !== 'creature' || inst.zone === null) return;
  const targetPlayerId = side === 'own' ? inst.controller : destPlayerId;
  if (side === 'own' && destPlayerId !== inst.controller) return;
  const fromOwner = draft.players[inst.controller]!;
  const destOwner = draft.players[targetPlayerId];
  if (!destOwner || zone < 0 || zone >= destOwner.zones.length) return;
  if (targetPlayerId === inst.controller && zone === inst.zone) return;
  const target = destOwner.zones[zone]!;
  if (zoneCreatures(target).length > 0) return; // destination must be empty
  const fromZone = inst.zone;
  moveZoneCreature(fromOwner.zones[fromZone]!, destOwner.zones[zone]!, instanceId);
  inst.controller = targetPlayerId;
  inst.zone = zone;
  inst.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: targetPlayerId, instanceId, fromZone, toZone: zone });
  bumpCounter(draft, 'line_change', targetPlayerId);
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId, player: targetPlayerId, zone });
}

/** Return cards from the discard pile (random or first match, filter by data). */
function returnCards(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  effect: Extract<EffectSpec, { op: 'return_from_discard' }>,
  count: number,
): void {
  const p = player(draft, source.player);
  for (let i = 0; i < count; i++) {
    const candidates = p.discard.filter((id) => {
      const inst = instance(draft, id);
      const card = ctx.catalog.getCard(inst.cardId);
      if (!card) return false;
      if (effect.filter?.type && card.type !== effect.filter.type) return false;
      if (effect.filter?.landType && card.landType !== effect.filter.landType) return false;
      if (effect.filter?.cost !== undefined && card.cost !== effect.filter.cost) return false;
      return true;
    });
    const chosen = effect.random ? pickRandom(draft.rng, candidates) : candidates[0];
    if (!chosen) return;
    const inst = instance(draft, chosen);
    p.discard.splice(p.discard.indexOf(chosen), 1);
    resetInstanceState(inst);
    if (effect.to === 'deck_top') {
      inst.location = 'deck';
      p.deck.unshift(chosen);
    } else {
      inst.location = 'hand';
      p.hand.push(chosen);
    }
    emit(ctx, { type: 'card_returned', player: source.player, instanceId: chosen, cardId: inst.cardId });
    if (effect.to !== 'deck_top') {
      bumpCounter(draft, 'returned_to_hand', source.player);
      enqueueTrigger(draft, ctx, 'on_return_to_hand', { instanceId: chosen, cardId: inst.cardId, player: source.player });
    }
  }
}

/** Increment a per-turn event counter (key `kind:player`). */
export function bumpCounter(draft: Draft<MatchState>, kind: string, playerId: string): void {
  const key = `${kind}:${playerId}`;
  draft.turnCounters[key] = (draft.turnCounters[key] ?? 0) + 1;
}

/**
 * A card just hit a discard pile: per-turn counter + on_card_discarded
 * reactions (Марселина, docs §H12). Every discard path goes through here.
 */
export function noteDiscard(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: string,
  card: { instanceId: string; cardId: string; from: 'hand' | 'field' | 'companion' | 'deck' },
): void {
  if (card.from === 'hand') {
    bumpCounter(draft, 'cards_discarded', playerId);
    enqueueTrigger(draft, ctx, 'on_card_discarded', {
      player: playerId,
      instanceId: card.instanceId,
      cardId: card.cardId,
    });
  }
  const discardedCard = ctx.catalog.getCard(card.cardId);
  if (discardedCard?.type === 'creature') {
    bumpCounter(draft, 'creature_discarded', playerId);
  }
  const abilities = discardedCard?.abilities ?? [];
  if (!draft.players[playerId]?.eliminated) {
    for (let abilityIndex = 0; abilityIndex < abilities.length; abilityIndex += 1) {
      const a = abilities[abilityIndex]!;
      if (a.kind !== 'passive' || a.trigger !== 'on_card_discarded') continue;
      if (a.conditions?.some((c) => c.kind === 'if_payload_other' || c.kind === 'if_payload_player_opponent')) continue;
      if (a.mechanic !== 'discard_to_return_self' && card.from !== 'hand' && card.from !== 'deck') continue;
      ctx.frame.queue.push({
        player: playerId,
        beneficiary: playerId,
        instanceId: card.instanceId,
        cardId: card.cardId,
        abilityIndex,
        trigger: 'on_card_discarded',
        payload: {
          player: playerId,
          instanceId: card.instanceId,
          cardId: card.cardId,
        },
      });
    }
  }
}

/** Board filter for damage targets: card or zone-land based, invertible. */
function targetMatchesFilter(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  target: ResolvedTarget,
  filter: TargetFilter,
): boolean {
  if (target.kind !== 'creature' && target.kind !== 'building') return !filter.negate;
  const inst = instance(draft, target.instanceId);
  const card = ctx.catalog.getCard(inst.cardId);
  let match = true;
  if (filter.ready && inst.flipped) match = false;
  if (match && filter.flipped === true && !inst.flipped) match = false;
  if (match && filter.undamaged === true && inst.damage > 0) match = false;
  if (match && filter.landType && (!card || card.landType !== filter.landType)) {
    // «считается …» overrides (Кроха слон — радужным)
    match = countsAsTypes(draft, ctx, target.instanceId).includes(filter.landType);
  }
  if (match && filter.zoneLandType) {
    const owner = draft.players[inst.controller]!;
    const land = inst.zone !== null ? owner.lands[inst.zone] : undefined;
    if (!land || land.flipped || land.type !== filter.zoneLandType) match = false;
  }
  if (match && filter.zoneBuilding) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || !owner.lands[inst.zone] || zoneBuildings(owner.zones[inst.zone]!).length === 0) match = false;
  }
  if (match && filter.zoneFlipped) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || !owner.lands[inst.zone]!.flipped) match = false;
  }
  if (match && filter.zoneToken) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || owner.lands[inst.zone]!.iceTokens <= 0) match = false;
  }
  if (match && filter.sameCard) {
    const ownCardId = source.instanceId ? instance(draft, source.instanceId).cardId : undefined;
    if (!card || card.id !== ownCardId) match = false;
  }
  if (match && filter.cardIds && (!card || !filter.cardIds.includes(card.id))) match = false;
  if (match && filter.cardType && (!card || card.type !== filter.cardType)) match = false;
  if (match && filter.maxCost !== undefined && (!card || card.cost > filter.maxCost)) match = false;
  if (match && filter.exactCost !== undefined && (!card || card.cost !== filter.exactCost)) match = false;
  if (match && filter.movedThisTurn === true && !inst.movedThisTurn) match = false;
  if (match && filter.enteredThisTurn === true && !inst.enteredThisTurn) match = false;
  return filter.negate ? !match : match;
}
