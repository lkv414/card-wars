import type { Draft } from 'immer';
import { afterEffects } from '../deaths';
import { killInstance, resetInstanceState } from '../damage';
import { DomainError } from '../errors';
import type { Ctx } from '../util';
import { cardOf, clearZoneSlot, emit, instance, moveId, player } from '../util';
import type { CardData, MatchState, PlayerId } from '../types';
import { isActive } from '../zones';
import { enqueueLeavePlay, enqueueTrigger } from '../mechanics/dispatch';
import { bumpCounter, noteDiscard } from '../mechanics/effects';
import { analyzePlayedCardCostModifier, conditionsHold, consumeDiscount, frozenPlayPermitted, landCountModifier, playRestricted, playedCardCostModifier } from '../mechanics/modifiers';
import { unfreezeLand } from '../mechanics/primitives';
import { costPicks, costPicksCount, floopCostPicks, handCostPicksCount, sacrificePicks } from '../mechanics/costs';
import { validateChoices } from '../mechanics/resolve';
import type { TargetChoice } from '../mechanics/types';

function requireActiveMain(draft: Draft<MatchState>, playerId: PlayerId): void {
  if (draft.status === 'finished') throw new DomainError('match_finished', 'match is finished');
  if (draft.status !== 'running') throw new DomainError('match_not_running', 'match is not running');
  if (draft.players[playerId]?.eliminated) throw new DomainError('not_your_turn', 'player is eliminated');
  if (!isActive(draft, playerId)) throw new DomainError('not_your_turn', `not ${playerId}'s turn`);
  if (draft.players[playerId]!.battleReady) {
    throw new DomainError('wrong_phase', 'player is ready for battle');
  }
  if (draft.phase !== 'main') throw new DomainError('wrong_phase', `phase is ${draft.phase}`);
}

/** Lands matching a card's land type, including «считается за землю» modifiers (docs/RULES.md «Розыгрыш карт»). */
export function matchingLandCount(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId, landType: string): number {
  const p = player(draft, playerId);
  let count = 0;
  for (const land of p.lands) {
    if (land.flipped) continue; // face-down land counts as no type
    if (landType === 'rainbow' || land.type === 'rainbow' || land.type === landType) count++;
  }
  return count + landCountModifier(draft, ctx, playerId, landType);
}

export type HandCardEffectKind = 'free' | 'discount' | 'increase' | 'rumble' | 'frozen_bypass';

export interface HandCardHints {
  baseCost: number;
  effectiveCost: number;
  rumbleZones: Array<{ zone: number; cost: number }>;
  frozenBypassZones: number[];
  effectReasons: Array<{ kind: HandCardEffectKind; label: string }>;
}

function findMatchingArmedFreePlayIndex(
  state: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  card: CardData,
): number {
  return state.armedFreePlays.findIndex((a) => {
    if (a.player !== playerId || a.expiresTurn < state.turn) return false;
    if (a.landType !== undefined && a.landType !== card.landType) return false;
    if (a.maxCost !== undefined && card.cost > a.maxCost) return false;
    if (a.name === undefined) return true;
    return state.order.some((pid) =>
      state.players[pid]!.zones.some((z) => {
        const bid = z.building;
        const cid = z.creature;
        return [bid, cid].some(
          (id) => id && ctx.catalog.getCard(state.instances[id]!.cardId)?.name === a.name,
        );
      }),
    );
  });
}

function hasIceLandPlayBypass(card: CardData): boolean {
  return Boolean(
    card.abilities?.some(
      (a) =>
        a.mechanic === 'frozen_dead_ite_ice_land' ||
        (a.kind === 'passive' && a.effect === undefined && a.conditions?.some((c) => c.kind === 'while_zone_ice_token')),
    ),
  );
}

function canPlayBypassingFrozenLand(
  state: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  card: CardData,
  zone: number,
): boolean {
  const land = state.players[playerId]?.lands[zone];
  if (!land?.frozen) return true;
  const selfIcePermitted = hasIceLandPlayBypass(card) && (land.iceTokens ?? 0) > 0;
  return selfIcePermitted || frozenPlayPermitted(state, ctx, playerId, zone);
}

/**
 * Pure computation of live hand-card cost and special-play hints for `playerId`'s own hand card
 * (docs/UI.md, docs/UI-3D.md). Never inspects opponent hands or leaks hidden information.
 */
export function handCardHints(
  state: MatchState,
  deps: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  instanceId: string,
): HandCardHints {
  const inst = state.instances[instanceId];
  const card = inst ? deps.catalog.getCard(inst.cardId) : undefined;
  const p = state.players[playerId];
  if (!inst || !card || !p) {
    return { baseCost: 0, effectiveCost: 0, rumbleZones: [], frozenBypassZones: [], effectReasons: [] };
  }

  const baseCost = card.cost ?? 0;
  const mod = analyzePlayedCardCostModifier(state, deps, playerId, card, instanceId);
  let effectiveCost = Math.max(0, baseCost + mod.total);
  const armIdx = findMatchingArmedFreePlayIndex(state, deps, playerId, card);
  const effectReasons: Array<{ kind: HandCardEffectKind; label: string }> = [];

  if (armIdx >= 0) {
    const armed = state.armedFreePlays[armIdx]!;
    effectiveCost = 0;
    const sourceNote = armed.name ? ` («${armed.name}»)` : '';
    effectReasons.push({ kind: 'free', label: `Бесплатный розыгрыш${sourceNote}` });
  } else if (mod.total !== 0) {
    const isFreeNow = baseCost > 0 && effectiveCost === 0;
    const netKind: HandCardEffectKind = isFreeNow
      ? 'free'
      : effectiveCost < baseCost
        ? 'discount'
        : 'increase';
    for (const r of mod.reasons) {
      effectReasons.push({
        kind: r.delta < 0 ? (isFreeNow ? 'free' : 'discount') : 'increase',
        label: r.label,
      });
    }
    if (effectReasons.length === 0 && effectiveCost !== baseCost) {
      effectReasons.push({
        kind: netKind,
        label: isFreeNow ? 'Бесплатный розыгрыш' : `Изменение стоимости (${baseCost} → ${effectiveCost})`,
      });
    }
  }

  const rumbleZones: Array<{ zone: number; cost: number }> = [];
  if (card.type === 'creature' && card.rumble) {
    for (let z = 0; z < p.zones.length; z++) {
      const existingId = p.zones[z]?.creature;
      const existingInst = existingId ? state.instances[existingId] : undefined;
      if (!existingInst || existingInst.flipped) continue;
      const replacedCost = deps.catalog.getCard(existingInst.cardId)?.cost ?? 0;
      const zoneCost = armIdx >= 0 ? 0 : Math.max(0, effectiveCost - replacedCost);
      rumbleZones.push({ zone: z, cost: zoneCost });
    }
    if (rumbleZones.some((rz) => rz.cost < effectiveCost)) {
      const minCost = Math.min(...rumbleZones.map((rz) => rz.cost));
      effectReasons.push({
        kind: 'rumble',
        label:
          minCost === 0
            ? 'Грохот: замена своего существа снижает цену до 0 д.'
            : `Грохот: замена своего существа снижает цену (от ${minCost} д.)`,
      });
    }
  }

  const frozenBypassZones: number[] = [];
  if (card.type === 'creature') {
    for (let z = 0; z < p.lands.length; z++) {
      if (p.lands[z]?.frozen && canPlayBypassingFrozenLand(state, deps, playerId, card, z)) {
        frozenBypassZones.push(z);
      }
    }
    if (frozenBypassZones.length > 0) {
      const selfIce = hasIceLandPlayBypass(card);
      effectReasons.push({
        kind: 'frozen_bypass',
        label: selfIce
          ? 'Можно сыграть на замороженную землю с жетоном мороза без сброса'
          : 'Можно сыграть на замороженную землю без сброса карты',
      });
    }
  }

  return {
    baseCost,
    effectiveCost,
    rumbleZones,
    frozenBypassZones,
    effectReasons,
  };
}

/**
 * Play a card: creature/building into a zone slot (with frozen-land handling and
 * replacement), or a spell with on_cast abilities (docs/RULES.md «Розыгрыш карт»,
 * docs/MECHANICS-V2.md §2Б). Targets arrive with the command.
 */
export function handlePlayCard(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  instanceId: string,
  zone: number | undefined,
  unfreezeWith: string | undefined,
  targets: TargetChoice[] | undefined,
): void {
  requireActiveMain(draft, playerId);
  const p = player(draft, playerId);
  const inst = instance(draft, instanceId);
  if (inst.location !== 'hand' || inst.controller !== playerId) {
    throw new DomainError('card_not_in_hand', `instance ${instanceId} is not in ${playerId}'s hand`);
  }
  const card = cardOf(ctx, inst);

  // Cost modifiers are scanned live (Остролист, Домик из разного дерева — docs/MECHANICS-V2.md §3).
  let effectiveCost = Math.max(0, card.cost + playedCardCostModifier(draft, ctx, playerId, card, instanceId));

  // Rumble / Slam discount: if creature has 'rumble' property, discount replacement cost by the replaced creature's cost.
  const hasRumble = Boolean(card.rumble);
  if (card.type === 'creature' && zone !== undefined && hasRumble) {
    const existingCreatureId = p.zones[zone]?.creature;
    if (existingCreatureId) {
      const replacedInst = draft.instances[existingCreatureId];
      if (replacedInst) {
        const replacedCard = ctx.catalog.getCard(replacedInst.cardId);
        const replacedCost = replacedCard?.cost ?? 0;
        effectiveCost = Math.max(0, effectiveCost - replacedCost);
      }
    }
  }
  // Вооружённый бесплатный розыгрыш (docs §H16): jake_2v2_card_34 / grand_prix_card_6.
  const armIdx = findMatchingArmedFreePlayIndex(draft, ctx, playerId, card);
  if (armIdx >= 0) {
    draft.armedFreePlays.splice(armIdx, 1);
    effectiveCost = 0;
  }
  // Помеченное действие (lsp_card_17, docs §H16): существо именно в эту зону.
  if (card.type === 'creature' && (p.earmarkedActions ?? []).some((e) => e.zone === zone) && p.actions < effectiveCost) {
    p.earmarkedActions = (p.earmarkedActions ?? []).filter((e) => e.zone !== zone);
    p.actions += 1;
  }
  if (p.actions < effectiveCost) {
    throw new DomainError('insufficient_actions', `need ${effectiveCost} actions, have ${p.actions}`);
  }

  const requiredLands =
    card.landType === 'rainbow'
      ? effectiveCost
      : Math.max(ctx.config.landRequirementPerCard, effectiveCost);
  if (!draft.anyLand && matchingLandCount(draft, ctx, playerId, card.landType) < requiredLands) {
    throw new DomainError(
      'land_requirement_not_met',
      `need ${requiredLands} land(s) of type ${card.landType}`,
    );
  }

  for (const ab of card.abilities ?? []) {
    if (ab.kind === 'passive' && !ab.trigger && ab.mechanic === 'play_restriction' && ab.conditions) {
      if (!conditionsHold(draft, ctx, { player: playerId, instanceId }, ab.conditions, undefined)) {
        throw new DomainError('wrong_phase', 'play conditions not met');
      }
    }
  }

  if (card.type === 'companion') {
    // Companions exist only in 2v2 (docs/RULES.md «Розыгрыш карт»).
    if (draft.mode !== 'teams') {
      throw new DomainError('invalid_card_type', 'companion cards are not playable in this mode');
    }
    const replaced = p.companion;
    if (replaced) {
      const oldInst = instance(draft, replaced);
      const prevBurns = oldInst.burnTokens ?? 0;
      const wasFlipped = oldInst.flipped;
      const oldCardId = oldInst.cardId;
      oldInst.location = 'discard';
      oldInst.zone = null;
      oldInst.slot = null;
      const ownerId = oldInst.owner ?? oldInst.controller;
      resetInstanceState(oldInst);
      draft.players[ownerId]!.discard.push(replaced);
      p.companion = null;
      emit(ctx, {
        type: 'card_discarded',
        player: playerId,
        instanceId: replaced,
        cardId: oldCardId,
        from: 'companion',
      });
      enqueueLeavePlay(draft, ctx, replaced, oldCardId, playerId, null, false, prevBurns, wasFlipped);
    }
    p.actions -= effectiveCost;
    inst.location = 'companion';
    inst.zone = null;
    inst.slot = null;
    inst.playedTurn = draft.turn;
    p.hand.splice(p.hand.indexOf(instanceId), 1);
    p.companion = instanceId;
    draft.turnPlayedCardIds.push(card.id);
    emit(ctx, {
      type: 'companion_played',
      player: playerId,
      instanceId,
      cardId: card.id,
      replacedInstanceId: replaced ?? null,
    });
    enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId, cardId: card.id, player: playerId, replaced: Boolean(replaced) });
    afterEffects(draft, ctx);
    return;
  }

  if (card.type === 'spell') {
    // Запрет заклинаний (Дух ниндзя, docs/MECHANICS-V2.md §3 A10).
    if (draft.spellBansActive.some((b) => b.player === playerId && b.turn === draft.turn)) {
      throw new DomainError('spells_banned', 'spells cannot be played this turn');
    }
    // Spell's own on_cast abilities: validate non-interactive targets atomically.
    const casts = (card.abilities ?? []).filter((a) => a.trigger === 'on_cast');
    // Additional cost picks come BEFORE declared asks (docs/MECHANICS-V2.md §5).
    const costAbility = casts.find((a) => a.additionalCost);
    const costSpec = costAbility?.additionalCost;
    const costCount = costPicksCount(costSpec);
    const declared = targets ?? [];
    for (const ability of casts) {
      if (Array.isArray(ability.effect) || ability.optional) continue;
      validateChoices(draft, ctx, { player: playerId, instanceId }, ability.targets, declared.slice(costCount));
    }
    const handPicks = costPicks(declared, handCostPicksCount(costSpec), playerId, draft, ctx, costSpec);
    const floopPicks = floopCostPicks(declared, handCostPicksCount(costSpec), costSpec, draft, playerId);
    const killPicks = sacrificePicks(declared, handCostPicksCount(costSpec), costSpec, draft, ctx, playerId);
    p.actions -= effectiveCost;
    for (const pickId of handPicks) {
      const pickInst = instance(draft, pickId);
      pickInst.location = 'discard';
      moveId(p.hand, p.discard, pickId);
      emit(ctx, { type: 'card_discarded', player: playerId, instanceId: pickId, cardId: pickInst.cardId, from: 'hand' });
      noteDiscard(draft, ctx, playerId, { instanceId: pickId, cardId: pickInst.cardId, from: 'hand' });
    }
    for (const pickId of floopPicks) {
      instance(draft, pickId).flipped = true;
      emit(ctx, { type: 'floop_used', player: playerId, instanceId: pickId, cardId: instance(draft, pickId).cardId, paidActions: 0 });
    }
    for (const pickId of killPicks) {
      killInstance(draft, ctx, pickId);
    }
    consumeDiscount(draft, playerId, 'spell');
    emit(ctx, { type: 'spell_cast', player: playerId, instanceId, cardId: card.id });
    p.hand.splice(p.hand.indexOf(instanceId), 1);
    inst.location = 'cast';
    draft.castSpells.push(instanceId);
    bumpCounter(draft, 'spell_cast', playerId);
    const spellTarget = targets?.find((t) => t.kind === 'creature');
    for (const ability of casts) {
      const abilityIndex = (card.abilities ?? []).indexOf(ability);
      const hasPrecollected = !Array.isArray(ability.effect) && !ability.optional;
      ctx.frame.queue.push({
        player: playerId,
        instanceId,
        cardId: card.id,
        abilityIndex: Math.max(0, abilityIndex),
        trigger: 'on_cast',
        choices: hasPrecollected ? targets : undefined,
        payload: {
          instanceId,
          cardId: card.id,
          player: playerId,
          targetInstanceId: spellTarget?.instanceId,
        },
      });
    }
    enqueueTrigger(draft, ctx, 'on_spell_cast', {
      instanceId,
      cardId: card.id,
      player: playerId,
      targetInstanceId: spellTarget?.instanceId,
      cost: card.cost, // printed cost (Связь: «заклинание стоимостью 0»)
    });
    afterEffects(draft, ctx);
    if (!draft.pending && inst.location === 'cast') {
      inst.location = 'discard';
      p.discard.push(instanceId);
    }
    return;
  }

  // Creature or building: a concrete zone is required.
  if (zone === undefined) throw new DomainError('zone_out_of_range', 'zone is required');
  if (zone < 0 || zone >= p.zones.length) {
    throw new DomainError('zone_out_of_range', `zone ${zone} out of range`);
  }
  const slot = card.type === 'creature' ? 'creature' : 'building';

  // Frozen land: blocks creatures only (PDF); discard a hand card (or field card when simplifiedDiscard) to remove frost.
  if (
    slot === 'creature' &&
    p.lands[zone]!.frozen &&
    !canPlayBypassingFrozenLand(draft, ctx, playerId, card, zone)
  ) {
    if (!unfreezeWith) {
      throw new DomainError('land_frozen', `zone ${zone} is frozen; unfreezeWith required`);
    }
    const unfreezeInst = instance(draft, unfreezeWith);
    const validHandUnfreeze =
      unfreezeInst.location === 'hand' && unfreezeInst.controller === playerId && unfreezeWith !== instanceId;
    const validFieldUnfreeze =
      Boolean(draft.simplifiedDiscard) &&
      unfreezeInst.location === 'field' &&
      unfreezeInst.controller === playerId &&
      unfreezeInst.zone !== null &&
      unfreezeInst.zone !== zone &&
      (unfreezeInst.slot === 'creature' || unfreezeInst.slot === 'building');
    if (!validHandUnfreeze && !validFieldUnfreeze) {
      throw new DomainError(
        'unfreeze_card_invalid',
        draft.simplifiedDiscard
          ? 'unfreezeWith must be another card in own hand or an own field card in another zone'
          : 'unfreezeWith must be another card in own hand',
      );
    }
    unfreezeLand(draft, ctx, playerId, zone);
    if (validHandUnfreeze) {
      unfreezeInst.location = 'discard';
      moveId(p.hand, p.discard, unfreezeWith);
      emit(ctx, { type: 'card_discarded', player: playerId, instanceId: unfreezeWith, cardId: unfreezeInst.cardId, from: 'hand' });
      noteDiscard(draft, ctx, playerId, { instanceId: unfreezeWith, cardId: unfreezeInst.cardId, from: 'hand' });
    } else {
      const prevZone = unfreezeInst.zone!;
      const prevBurns = unfreezeInst.burnTokens ?? 0;
      const wasFlipped = unfreezeInst.flipped;
      clearZoneSlot(p.zones[prevZone]!, unfreezeInst.slot!, unfreezeWith);
      unfreezeInst.location = 'discard';
      unfreezeInst.zone = null;
      unfreezeInst.slot = null;
      const uOwner = unfreezeInst.owner ?? unfreezeInst.controller;
      resetInstanceState(unfreezeInst);
      draft.players[uOwner]!.discard.push(unfreezeWith);
      emit(ctx, { type: 'card_discarded', player: playerId, instanceId: unfreezeWith, cardId: unfreezeInst.cardId, from: 'field' });
      noteDiscard(draft, ctx, uOwner, { instanceId: unfreezeWith, cardId: unfreezeInst.cardId, from: 'field' });
      enqueueLeavePlay(draft, ctx, unfreezeWith, unfreezeInst.cardId, playerId, prevZone, false, prevBurns, wasFlipped);
    }
  }

  // Play-gate (docs/MECHANICS-V2.md §3): a conditions-only passive restricts
  // where/how the card may be played — «вступает в игру только на земле с
  // ледяным жетоном» (Ледяной душегуб), «играй только если …» (Пламенная мышь,
  // Костяная палочка). Zone conditions read the chosen zone.
  for (const ability of card.abilities ?? []) {
    if (ability.kind !== 'passive' || ability.effect !== undefined || ability.mechanic !== undefined) continue;
    for (const cond of ability.conditions ?? []) {
      if (cond.kind === 'while_zone_ice_token') {
        if (p.lands[zone]!.iceTokens <= 0) {
          throw new DomainError('condition_not_met', 'this card enters play only on a land with an ice token');
        }
        continue;
      }
      if (!conditionsHold(draft, ctx, { player: playerId, instanceId: null }, [cond], undefined)) {
        throw new DomainError('condition_not_met', `play condition not met: ${cond.kind}`);
      }
    }
  }

  // Ограничения чужих полей (Няш-мяш, docs §H15): «противники не могут играть
  // карты стоимостью ≤ N».
  if (playRestricted(draft, ctx, playerId, card.cost ?? 0)) {
    throw new DomainError('condition_not_met', 'play is restricted by an opposing card');
  }

  // Replacement: the old card goes to the discard pile; its own bonuses/tokens are cleared.
  const zoneState = p.zones[zone]!;
  const replaced = zoneState[slot];
  let replacedCardId: string | null = null;
  let replacedBurns = 0;
  let replacedWasFlipped = false;
  if (replaced) {
    const oldInst = instance(draft, replaced);
    if (slot === 'creature' && oldInst.flipped) {
      throw new DomainError('invalid_target', 'cannot replace flooped creature');
    }
    replacedCardId = oldInst.cardId;
    replacedBurns = oldInst.burnTokens ?? 0;
    replacedWasFlipped = oldInst.flipped;
    oldInst.location = 'discard';
    oldInst.zone = null;
    oldInst.slot = null;
    const oldOwner = oldInst.owner ?? oldInst.controller;
    resetInstanceState(oldInst);
    draft.players[oldOwner]!.discard.push(replaced);
    for (const attachedId of oldInst.attached ?? []) {
      const attached = draft.instances[attachedId];
      if (attached) {
        attached.location = 'discard';
        const attOwner = attached.owner ?? attached.controller;
        resetInstanceState(attached);
        draft.players[attOwner]!.discard.push(attachedId);
      }
    }
    delete oldInst.attached;
    zoneState[slot] = null;
    emit(ctx, { type: 'card_discarded', player: playerId, instanceId: replaced, cardId: replacedCardId, from: 'field' });
    noteDiscard(draft, ctx, oldOwner, { instanceId: replaced, cardId: replacedCardId, from: 'field' });
  }

  p.actions -= effectiveCost;
  consumeDiscount(draft, playerId, card.type === 'creature' ? 'creature' : 'building');
  draft.turnPlayedCardIds.push(card.id);
  inst.location = 'field';
  inst.zone = zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  p.hand.splice(p.hand.indexOf(instanceId), 1);
  zoneState[slot] = instanceId;
  emit(ctx, {
    type: 'card_played',
    player: playerId,
    instanceId,
    cardId: card.id,
    zone,
    slot,
    replacedInstanceId: replaced ?? null,
  });

  bumpCounter(draft, 'creature_entered', playerId);
  const enterKey = `${playerId}:${zone}`;
  draft.zoneEntersThisTurn[enterKey] = (draft.zoneEntersThisTurn[enterKey] ?? 0) + 1;
  if (card.type === 'creature' && card.cost >= 2) bumpCounter(draft, 'creature_cost_2_plus_played', playerId);
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId, cardId: card.id, player: playerId, zone, replaced: Boolean(replaced) });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId, cardId: card.id, player: playerId, cost: effectiveCost, zone });
  if (replaced) {
    enqueueLeavePlay(draft, ctx, replaced, replacedCardId ?? '', playerId, zone, false, replacedBurns, replacedWasFlipped);
  }
  afterEffects(draft, ctx);
}
