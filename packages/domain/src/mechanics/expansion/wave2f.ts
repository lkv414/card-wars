import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer, resetInstanceState } from '../../damage';
import { destroyInstanceWithTriggers } from '../../deaths';
import { drawCards } from '../../draw';
import { rngNext } from '../../rng';
import { computeEff } from '../../stats';
import type { LandType, MatchState, PlayerId } from '../../types';
import { addBuildingToZone, clearZoneSlot, emit, instance, player, zoneBuildings } from '../../util';
import type { Ctx } from '../../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor, teammatesOf } from '../../zones';
import { enqueueTrigger } from '../dispatch';
import { bumpCounter, noteDiscard } from '../effects';
import {
  addBonus,
  bounceToHand,
  burnCreature,
  burnPlayer,
  discardCardFromHand,
  freezeLand,
  healCreature,
  removeIceToken,
} from '../primitives';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice } from '../types';

function sourceZone(draft: Draft<MatchState>, source: EffectSource): number | null {
  return source.instanceId ? (draft.instances[source.instanceId]?.zone ?? null) : null;
}

/** Living Sands redirect step (called from combat.ts when defender opts to redirect attack). */
export const livingSandsRedirectStep: MechanicHandler = (draft, _ctx, _source, params): void => {
  const attackerId = params?.attackerId as string | undefined;
  const tauntId = params?.tauntId as string | undefined;
  if (!attackerId || !tauntId) return;
  const tauntInst = draft.instances[tauntId];
  if (!tauntInst || tauntInst.location !== 'field') return;
  draft.combatTargetOverride = {
    ...(draft.combatTargetOverride ?? {}),
    [attackerId]: { kind: 'creature', instanceId: tauntId },
  };
};

/** Ancient Comet: flip a coin; heads = 2 dmg to all own creatures; tails = +2 ATK this turn to all own creatures. */
export const ancientCometCoinflip: MechanicHandler = (draft, ctx, source): void => {
  const heads = rngNext(draft.rng) < 0.5;
  emit(ctx, { type: 'coin_flipped', player: source.player, result: heads ? 'heads' : 'tails' });
  enqueueTrigger(draft, ctx, 'on_coin_flip', { player: source.player });
  const p = player(draft, source.player);
  const ownCreatures = p.zones.map((z) => z.creature).filter((id): id is string => Boolean(id));
  if (heads) {
    for (const cid of ownCreatures) {
      dealToCreature(draft, ctx, cid, 2, source.instanceId);
    }
  } else {
    for (const cid of ownCreatures) {
      draft.turnBuffs.push({
        instanceId: cid,
        stat: 'attack',
        amount: 2,
        grantedOnTurn: draft.turn,
      });
    }
  }
};

/** Azure Weeglas: each alive player draws 1 per creature they control with «шееглаз» in name. */
export const azureWeeglasDraw: MechanicHandler = (draft, ctx): void => {
  for (const pid of alivePlayerIds(draft)) {
    let count = 0;
    for (const z of draft.players[pid]!.zones) {
      if (!z.creature) continue;
      const name = ctx.catalog.getCard(draft.instances[z.creature]!.cardId)?.name ?? '';
      if (/шееглаз/i.test(name)) count += 1;
    }
    if (count > 0) drawCards(draft, ctx, pid, count);
  }
};

/** Banshee Princess / Queen: optionally remove 1 ice token from an adjacent own land. */
export const bansheeRemoveAdjacentToken: MechanicHandler = (draft, ctx, source): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = player(draft, source.player);
  const adjWithTokens = [sZone - 1, sZone + 1].filter(
    (z) => z >= 0 && z < p.lands.length && (p.lands[z]?.iceTokens ?? 0) > 0,
  );
  if (adjWithTokens.length === 0) return;
  if (adjWithTokens.length === 1) {
    removeIceToken(draft, ctx, source.player, adjWithTokens[0]!, 1);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
    abilityIndex: 0,
    syntheticTitle: 'Банши',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'own_landscape',
          filter: { zoneToken: true },
          label: 'Выбери соседнюю землю с жетоном мороза',
        },
      ],
      mechanic: 'banshee_remove_token_step',
      params: { allowedZones: adjWithTokens },
      text: 'Сбросить 1 жетон мороза с соседней земли?',
    },
  });
};

export const bansheeRemoveTokenStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!pick || pick.player !== source.player) return;
  const allowed = (params?.allowedZones as number[] | undefined) ?? [];
  if (allowed.length > 0 && !allowed.includes(pick.zone)) return;
  removeIceToken(draft, ctx, source.player, pick.zone, 1);
};

/** Blizzard Leopard: owner draws 2 unless another player freezes one of their own lands. */
export const blizzardLeopardTax: MechanicHandler = (draft, ctx, source): void => {
  const opps = opponentsOf(draft, source.player);
  const canPay = opps.filter((pid) => draft.players[pid]!.lands.some((l) => !l.frozen));
  if (canPay.length === 0) {
    drawCards(draft, ctx, source.player, 2);
    return;
  }
  const responder = canPay[0]!;
  ctx.frame.queue.push({
    player: responder,
    beneficiary: responder,
    instanceId: source.instanceId,
    cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
    abilityIndex: 0,
    syntheticTitle: 'Лавинопард метели',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: ['freeze', 'skip'],
          label: 'Заморозить свою землю, чтобы соперник не взял 2 карты?',
        },
      ],
      mechanic: 'blizzard_leopard_step',
      params: { ownerId: source.player, remaining: canPay.slice(1) },
      text: 'Заморозь одну свою землю, иначе соперник возьмёт 2 карты.',
    },
  });
};

export const blizzardLeopardStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const ownerId = (params?.ownerId as PlayerId | undefined) ?? source.player;
  const remaining = (params?.remaining as PlayerId[] | undefined) ?? [];
  const opt = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option')?.option;
  if (opt === 'freeze') {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Лавинопард метели',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_landscape', filter: { frozen: false }, label: 'Выбери землю для заморозки' }],
        mechanic: 'blizzard_leopard_step',
        params: { ownerId, remaining },
        text: 'Выбери свою незамороженную землю.',
      },
    });
    return;
  }
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (pick) {
    freezeLand(draft, ctx, pick.player, pick.zone);
    return;
  }
  const next = remaining.find((pid) => !draft.players[pid]?.eliminated && draft.players[pid]!.lands.some((l) => !l.frozen));
  if (next) {
    ctx.frame.queue.push({
      player: next,
      beneficiary: next,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Лавинопард метели',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'choose_option', options: ['freeze', 'skip'], label: 'Заморозить свою землю?' }],
        mechanic: 'blizzard_leopard_step',
        params: { ownerId, remaining: remaining.filter((x) => x !== next) },
        text: 'Заморозь одну свою землю, иначе соперник возьмёт 2 карты.',
      },
    });
    return;
  }
  drawCards(draft, ctx, ownerId, 2);
};

/** Butcher Steak upkeep: discard 2 chosen cards or destroy self (auto-destroys when hand < 2). */
export const butcherSteakUpkeep: MechanicHandler = (draft, ctx, source): void => {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst || inst.location !== 'field') return;
  const p = player(draft, source.player);
  if (p.hand.length < 2) {
    destroyInstanceWithTriggers(draft, ctx, source.instanceId);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: inst.cardId,
    abilityIndex: 0,
    syntheticTitle: 'Антрекот-мясник',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: ['discard', 'destroy'],
          label: 'Сбросить 2 карты или уничтожить существо?',
        },
      ],
      mechanic: 'butcher_steak_branch_step',
      text: 'Сбрось 2 карты или уничтожь это существо.',
    },
  });
};

export const butcherSteakBranchStep: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  if (!source.instanceId) return;
  const opt = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option')?.option;
  const p = player(draft, source.player);
  if (opt !== 'discard' || p.hand.length < 2) {
    destroyInstanceWithTriggers(draft, ctx, source.instanceId);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: draft.instances[source.instanceId]?.cardId ?? null,
    abilityIndex: 0,
    syntheticTitle: 'Антрекот-мясник',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        { kind: 'own_hand_card', label: 'Сбрось первую карту' },
        { kind: 'own_hand_card', label: 'Сбрось вторую карту' },
      ],
      mechanic: 'butcher_steak_discard_step',
      text: 'Выбери 2 карты для сброса.',
    },
  });
};

export const butcherSteakDiscardStep: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const picks = (choices ?? []).filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  const uniqueIds = [...new Set(picks.map((c) => c.instanceId))];
  if (uniqueIds.length < 2) {
    if (source.instanceId) destroyInstanceWithTriggers(draft, ctx, source.instanceId);
    return;
  }
  for (const id of uniqueIds.slice(0, 2)) {
    discardCardFromHand(draft, ctx, source.player, id);
  }
};

/** Champion's Emblem: heal 3 damage on chosen creature; if still damaged, gain +1 action. */
export const championsEmblemHeal: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!pick) return;
  healCreature(draft, ctx, pick.instanceId, 3);
  const inst = draft.instances[pick.instanceId];
  if (inst && inst.location === 'field' && inst.damage > 0) {
    const p = player(draft, source.player);
    p.actions += 1;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  }
};

/** Cozy Kiln: when a burning opponent creature in this lane leaves play, burn its owner 1. */
export const cozyKilnBurnOwner: MechanicHandler = (draft, ctx, _source, _params, _choices, payload): void => {
  if (!payload?.player || !payload.burnTokens || payload.burnTokens <= 0) return;
  if (!opponentsOf(draft, _source.player).includes(payload.player)) return;
  burnPlayer(draft, ctx, payload.player, 1);
};

/** Dark Deal: destroy own creature, reveal top card of another player's deck, make it rainbow, optionally play free. */
export const darkDealSteal: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const ownC = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  const targetP = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  if (!ownC || !targetP) return;
  destroyInstanceWithTriggers(draft, ctx, ownC.instanceId);
  const victim = draft.players[targetP.playerId];
  if (!victim || victim.eliminated || victim.deck.length === 0) return;
  const topId = victim.deck[0]!;
  const inst = instance(draft, topId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;
  emit(ctx, { type: 'cards_revealed', player: targetP.playerId, cardIds: [inst.cardId] });
  draft.rainbowHandCardIds = [
    ...(draft.rainbowHandCardIds ?? []),
    { instanceId: topId, expiresTurn: draft.turn },
  ];
  const me = player(draft, source.player);
  const isField = card.type === 'creature' || card.type === 'building';
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  if (isField && !me.zones.some((z) => (slot === 'building' ? zoneBuildings(z).length === 0 : !z.creature))) {
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: card.id,
    abilityIndex: 0,
    syntheticTitle: 'Мрачная сделка',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: isField
        ? [{ kind: 'own_landscape', filter: slot === 'creature' ? { empty: true } : { noBuilding: true }, label: `Куда разыграть «${card.name}»?` }]
        : undefined,
      mechanic: 'dark_deal_play_step',
      params: { victimId: targetP.playerId, topId },
      text: `Разыграть «${card.name}» бесплатно (радужная)?`,
    },
  });
};

export const darkDealPlayStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const victimId = params?.victimId as PlayerId | undefined;
  const topId = params?.topId as string | undefined;
  if (!victimId || !topId) return;
  const victim = draft.players[victimId];
  if (!victim || victim.deck[0] !== topId) return;
  const inst = instance(draft, topId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;
  victim.deck.shift();
  inst.controller = source.player;
  const me = player(draft, source.player);
  bumpCounter(draft, 'non_hand_play', source.player);

  if (card.type === 'spell') {
    inst.location = 'discard';
    me.discard.push(topId);
    emit(ctx, { type: 'spell_cast', player: source.player, instanceId: topId, cardId: card.id });
    draft.castSpells.push(topId);
    draft.turnPlayedCardIds.push(card.id);
    bumpCounter(draft, 'spell_cast', source.player);
    enqueueTrigger(draft, ctx, 'on_spell_cast', { instanceId: topId, cardId: card.id, player: source.player, fromNonHand: true });
    enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: topId, cardId: card.id, player: source.player, cost: 0 });
    for (const ab of card.abilities ?? []) {
      if (ab.kind === 'passive' && ab.trigger === 'on_cast') {
        ctx.frame.queue.push({
          player: source.player,
          instanceId: topId,
          cardId: card.id,
          abilityIndex: (card.abilities ?? []).indexOf(ab),
          trigger: 'on_cast',
          payload: { instanceId: topId, cardId: card.id, player: source.player },
        });
      }
    }
    return;
  }

  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  const zone = pick && pick.player === source.player
    ? pick.zone
    : me.zones.findIndex((z) => (slot === 'building' ? zoneBuildings(z).length === 0 : !z.creature));
  if (zone < 0) {
    victim.deck.unshift(topId);
    inst.controller = victimId;
    return;
  }
  if (slot === 'building') addBuildingToZone(me.zones[zone]!, topId);
  else me.zones[zone]!.creature = topId;
  inst.location = 'field';
  inst.zone = zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  draft.turnPlayedCardIds.push(card.id);
  emit(ctx, { type: 'card_played', player: source.player, instanceId: topId, cardId: card.id, zone, slot, replacedInstanceId: null });
  if (card.type === 'creature') bumpCounter(draft, 'creature_entered', source.player);
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: topId, cardId: card.id, player: source.player, zone });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: topId, cardId: card.id, player: source.player, cost: 0, zone });
};

/** Energy Potion: gain +2 actions on next turn. */
export const energyPotionNextTurn: MechanicHandler = (draft, _ctx, source): void => {
  const p = player(draft, source.player);
  p.nextTurnActionDelta = (p.nextTurnActionDelta ?? 0) + 2;
};

/** Eye Guy: peek top card of own deck; optionally move it to the bottom. */
export const eyeGuyScry: MechanicHandler = (draft, ctx, source): void => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const topId = p.deck[0]!;
  const card = ctx.catalog.getCard(instance(draft, topId).cardId);
  draft.peeks[source.player] = [topId];
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
    abilityIndex: 0,
    syntheticTitle: 'Глазастый тип',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      mechanic: 'eye_guy_scry_step',
      params: { topId },
      text: `Положить «${card?.name ?? 'верхнюю карту'}» под низ колоды?`,
    },
  });
};

export const eyeGuyScryStep: MechanicHandler = (draft, _ctx, source, params): void => {
  delete draft.peeks[source.player];
  const topId = params?.topId as string | undefined;
  const p = player(draft, source.player);
  if (!topId || p.deck[0] !== topId) return;
  p.deck.shift();
  p.deck.push(topId);
};

/** Family Feast: pick another player and own face-up land; draw 1 per their creature matching that land's type. */
export const familyFeastDraw: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  const lPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!pPick || !lPick) return;
  const land = draft.players[lPick.player]?.lands[lPick.zone];
  if (!land || land.flipped) return;
  const landType = land.type;
  let count = 0;
  for (const z of draft.players[pPick.playerId]?.zones ?? []) {
    if (!z.creature) continue;
    const card = ctx.catalog.getCard(draft.instances[z.creature]!.cardId);
    if (card?.landType === landType) count += 1;
  }
  if (count > 0) drawCards(draft, ctx, source.player, count);
};

/** Fiddle Ferret discard step: discard chosen card; +1 action if rainbow. */
export const fiddleFerretDiscardStep: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  if (!pick) return;
  const cardId = draft.instances[pick.instanceId]?.cardId;
  discardCardFromHand(draft, ctx, source.player, pick.instanceId);
  if (cardId && ctx.catalog.getCard(cardId)?.landType === 'rainbow') {
    const p = player(draft, source.player);
    p.actions += 1;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  }
};

/** Hugs: destroy chosen own creature and chosen lane opponent creature. */
export const hugsMutualDestroy: MechanicHandler = (draft, ctx, _source, _params, choices): void => {
  const picks = (choices ?? []).filter((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  for (const pick of picks) {
    destroyInstanceWithTriggers(draft, ctx, pick.instanceId);
  }
};

/** Iron Nanny: when another creature with effective ATK <= 3 enters play, +2 permanent ATK on self. */
export const ironNannyBuff: MechanicHandler = (draft, ctx, source, _params, _choices, payload): void => {
  if (!source.instanceId || !payload?.instanceId || payload.instanceId === source.instanceId) return;
  const entering = draft.instances[payload.instanceId];
  if (!entering || entering.location !== 'field') return;
  const card = ctx.catalog.getCard(entering.cardId);
  if (card?.type !== 'creature') return;
  if (computeEff(draft, ctx, payload.instanceId).attack <= 3) {
    addBonus(draft, ctx, source.instanceId, 2, 0);
  }
};

/** Neuromancer: play a 0-cost card from own discard free; banish it at end of turn. */
export const neuromancerPlayAndBanish: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  if (!pick) return;
  const p = player(draft, source.player);
  const dIdx = p.discard.indexOf(pick.instanceId);
  if (dIdx < 0) return;
  const inst = instance(draft, pick.instanceId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card || card.cost !== 0) return;
  if (card.type === 'spell') {
    p.discard.splice(dIdx, 1);
    inst.location = 'discard';
    inst.controller = source.player;
    p.discard.push(pick.instanceId);
    emit(ctx, { type: 'spell_cast', player: source.player, instanceId: pick.instanceId, cardId: card.id });
    draft.castSpells.push(pick.instanceId);
    draft.turnPlayedCardIds.push(card.id);
    bumpCounter(draft, 'non_hand_play', source.player);
    bumpCounter(draft, 'spell_cast', source.player);
    enqueueTrigger(draft, ctx, 'on_spell_cast', { instanceId: pick.instanceId, cardId: card.id, player: source.player, fromNonHand: true });
    enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: pick.instanceId, cardId: card.id, player: source.player, cost: 0 });
    for (const ab of card.abilities ?? []) {
      if (ab.kind === 'passive' && ab.trigger === 'on_cast') {
        ctx.frame.queue.push({
          player: source.player,
          instanceId: pick.instanceId,
          cardId: card.id,
          abilityIndex: (card.abilities ?? []).indexOf(ab),
          trigger: 'on_cast',
          payload: { instanceId: pick.instanceId, cardId: card.id, player: source.player },
        });
      }
    }
    return;
  }
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  const hasSlot = p.zones.some((z) => (slot === 'building' ? zoneBuildings(z).length === 0 : !z.creature));
  if (!hasSlot) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: card.id,
    abilityIndex: 0,
    syntheticTitle: 'Нейромант',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'own_landscape',
          filter: slot === 'creature' ? { empty: true } : { noBuilding: true },
          label: `Куда разыграть «${card.name}» из сброса?`,
        },
      ],
      mechanic: 'neuromancer_place_step',
      params: { cardInstanceId: pick.instanceId },
      text: 'Выбери зону для карты из сброса (будет удалена в конце хода).',
    },
  });
};

export const neuromancerPlaceStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const cardInstId = params?.cardInstanceId as string | undefined;
  const landPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!cardInstId || !landPick || landPick.player !== source.player) return;
  const p = player(draft, source.player);
  const dIdx = p.discard.indexOf(cardInstId);
  if (dIdx < 0) return;
  const inst = instance(draft, cardInstId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  if (slot === 'creature' && p.zones[landPick.zone]!.creature) return;
  if (slot === 'building' && zoneBuildings(p.zones[landPick.zone]!).length > 0) return;
  p.discard.splice(dIdx, 1);
  resetInstanceState(inst);
  inst.location = 'field';
  inst.controller = source.player;
  inst.zone = landPick.zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  inst.banishAtEndOfTurn = draft.turn;
  if (slot === 'building') addBuildingToZone(p.zones[landPick.zone]!, cardInstId);
  else p.zones[landPick.zone]!.creature = cardInstId;
  bumpCounter(draft, 'non_hand_play', source.player);
  if (slot === 'creature') bumpCounter(draft, 'creature_entered', source.player);
  emit(ctx, { type: 'card_played', player: source.player, instanceId: cardInstId, cardId: card.id, zone: landPick.zone, slot, replacedInstanceId: null });
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: cardInstId, cardId: card.id, player: source.player, zone: landPick.zone });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: cardInstId, cardId: card.id, player: source.player, cost: 0, zone: landPick.zone });
};

/** Overboard: bounce an own-owned creature and arm a free play for that exact card this turn. */
export const overboardBounceFreePlay: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!pick) return;
  const inst = instance(draft, pick.instanceId);
  if ((inst.owner ?? inst.controller) !== source.player) return;
  bounceToHand(draft, ctx, pick.instanceId);
  draft.armedFreePlays.push({
    player: source.player,
    instanceId: pick.instanceId,
    expiresTurn: draft.turn,
  });
};

/** Plains Drifter: swap zones with another own creature; both gain +1 ATK this turn. */
export const plainsDrifterSwap: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  if (!source.instanceId) return;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!pick || pick.instanceId === source.instanceId) return;
  const instA = instance(draft, source.instanceId);
  const instB = instance(draft, pick.instanceId);
  if (instA.location !== 'field' || instB.location !== 'field') return;
  if (instA.controller !== source.player || instB.controller !== source.player) return;
  if (instA.zone === null || instB.zone === null) return;
  const zones = player(draft, source.player).zones;
  const za = instA.zone;
  const zb = instB.zone;
  zones[za]!.creature = instB.id;
  zones[zb]!.creature = instA.id;
  instA.zone = zb;
  instB.zone = za;
  instA.movedThisTurn = true;
  instB.movedThisTurn = true;
  bumpCounter(draft, 'line_change', source.player);
  bumpCounter(draft, 'line_change', source.player);
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: instA.id, fromZone: za, toZone: zb });
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: instB.id, fromZone: zb, toZone: za });
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: instA.id, player: source.player, zone: zb });
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: instB.id, player: source.player, zone: za });
  draft.turnBuffs.push({ instanceId: instA.id, stat: 'attack', amount: 1, grantedOnTurn: draft.turn });
  draft.turnBuffs.push({ instanceId: instB.id, stat: 'attack', amount: 1, grantedOnTurn: draft.turn });
};

/** Quadronin: deal 2 damage to each opponent with 4 or more cards in hand. */
export const quadroninDamage: MechanicHandler = (draft, ctx, source): void => {
  for (const oppId of opponentsOf(draft, source.player)) {
    if (draft.players[oppId]!.hand.length >= 4) {
      dealToPlayer(draft, ctx, oppId, 2, source.instanceId);
    }
  }
};

/** Sand Castle: bounce own creature in this lane to hand and replay it free onto this lane. */
export const sandCastleBounceReplay: MechanicHandler = (draft, ctx, source, _params, _choices, payload): void => {
  const z = payload?.zone ?? sourceZone(draft, source);
  if (z === null) return;
  const p = player(draft, source.player);
  const cId = p.zones[z]?.creature;
  if (!cId) return;
  bounceToHand(draft, ctx, cId);
  const inst = instance(draft, cId);
  if (inst.location !== 'hand' || inst.controller !== source.player) return;
  if (p.zones[z]!.creature) return;
  p.hand = p.hand.filter((id) => id !== cId);
  inst.location = 'field';
  inst.zone = z;
  inst.slot = 'creature';
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  p.zones[z]!.creature = cId;
  bumpCounter(draft, 'creature_entered', source.player);
  emit(ctx, { type: 'card_played', player: source.player, instanceId: cId, cardId: inst.cardId, zone: z, slot: 'creature', replacedInstanceId: null });
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: cId, cardId: inst.cardId, player: source.player, zone: z });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: cId, cardId: inst.cardId, player: source.player, cost: 0, zone: z });
};

/** Sand Crab Cutter: deal 2 damage to opposing creature in this lane per creature entered in adjacent zones this turn. */
export const sandCrabCutterDamage: MechanicHandler = (draft, ctx, source, _params, _choices, payload): void => {
  if (!source.instanceId) return;
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const opp = opponentZoneFor(draft, source.player, sZone);
  if (!opp) return;
  const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
  if (!oppC) return;
  if (payload?.instanceId && payload.instanceId !== source.instanceId) {
    dealToCreature(draft, ctx, oppC, 2, source.instanceId);
    return;
  }
  let enteredAdj = 0;
  for (const adj of [sZone - 1, sZone + 1]) {
    if (adj < 0 || adj >= draft.players[source.player]!.zones.length) continue;
    enteredAdj += draft.zoneEntersThisTurn[`${source.player}:${adj}`] ?? 0;
    const adjOpp = opponentZoneFor(draft, source.player, adj);
    if (adjOpp) enteredAdj += draft.zoneEntersThisTurn[`${adjOpp.player}:${adjOpp.zone}`] ?? 0;
  }
  if (enteredAdj > 0) dealToCreature(draft, ctx, oppC, enteredAdj * 2, source.instanceId);
};

/** Sandbox Play: draw 1 card per unique creature landType currently in play. */
export const sandboxPlayDraw: MechanicHandler = (draft, ctx, source): void => {
  const types = new Set<string>();
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      if (!z.creature) continue;
      const card = ctx.catalog.getCard(draft.instances[z.creature]!.cardId);
      if (card) types.add(card.landType);
    }
  }
  if (types.size > 0) drawCards(draft, ctx, source.player, types.size);
};

/** Shared Contribution: at start of your or partner's battle phase, if either drew >= 3 cards this turn, partner may draw 1. */
export const sharedContributionDraw: MechanicHandler = (draft, ctx, source, _params, _choices, payload): void => {
  if (draft.mode !== 'teams') return;
  const actor = payload?.player ?? source.player;
  const mate = teammatesOf(draft, actor)[0];
  if (!mate || draft.players[mate]?.eliminated) return;
  if (actor !== source.player && mate !== source.player) return;
  const actorDrawn = draft.turnCounters[`cards_drawn:${actor}`] ?? 0;
  const mateDrawn = draft.turnCounters[`cards_drawn:${mate}`] ?? 0;
  if (actorDrawn < 3 && mateDrawn < 3) return;
  ctx.frame.queue.push({
    player: mate,
    beneficiary: mate,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Общий вклад',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      effect: { op: 'draw_cards', count: 1 },
      text: 'Взять 1 карту?',
    },
  });
};

/** Tax Reduction: optionally move each own building to an own zone and/or each opponent building to an opponent zone. */
export const taxReductionMoveBuildings: MechanicHandler = (draft, ctx, source): void => {
  const p = player(draft, source.player);
  const hasOwnBuilding = p.zones.some((z) => zoneBuildings(z).length > 0);
  const opps = opponentsOf(draft, source.player);
  const hasOppBuilding = opps.some((pid) => draft.players[pid]!.zones.some((z) => zoneBuildings(z).length > 0));
  if (hasOwnBuilding) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Документ купли-продажи',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          { kind: 'own_building', label: 'Выбери своё строение для перемещения' },
          { kind: 'own_landscape', filter: { noBuilding: true }, label: 'На какую свою зону перенести?' },
        ],
        mechanic: 'tax_reduction_move_step',
        params: { side: 'own' },
        text: 'Переместить своё строение в другую свою зону?',
      },
    });
  }
  if (hasOppBuilding) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Документ купли-продажи',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          { kind: 'opponent_building', label: 'Выбери строение соперника для перемещения' },
          { kind: 'opponent_landscape', filter: { noBuilding: true }, label: 'На какую зону соперника перенести?' },
        ],
        mechanic: 'tax_reduction_move_step',
        params: { side: 'opponent' },
        text: 'Переместить строение соперника в другую его зону?',
      },
    });
  }
};

export const taxReductionMoveStep: MechanicHandler = (draft, ctx, _source, _params, choices): void => {
  const bPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  const dPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!bPick || !dPick) return;
  const inst = instance(draft, bPick.instanceId);
  if (inst.location !== 'field' || inst.slot !== 'building' || inst.zone === null) return;
  if (inst.controller !== dPick.player) return;
  const destZoneObj = draft.players[dPick.player]?.zones[dPick.zone];
  if (!destZoneObj || zoneBuildings(destZoneObj).length > 0 || inst.zone === dPick.zone) return;
  const fromZone = inst.zone;
  clearZoneSlot(draft.players[inst.controller]!.zones[fromZone]!, 'building', inst.id);
  inst.zone = dPick.zone;
  inst.movedThisTurn = true;
  addBuildingToZone(destZoneObj, inst.id);
  emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone, toZone: dPick.zone });
};

/** Feeling Flame follow-up step: optionally move under an adjacent creature and burn it. */
export const feelingFlameShiftStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const hostId = params?.hostId as string | undefined;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!hostId || !pick) return;
  const flameId = source.instanceId;
  if (!flameId) return;
  const oldHost = draft.instances[hostId];
  const newHost = draft.instances[pick.instanceId];
  if (!newHost || newHost.location !== 'field') return;
  if (oldHost?.attached) oldHost.attached = oldHost.attached.filter((x) => x !== flameId);
  newHost.attached = [...(newHost.attached ?? []), flameId];
  burnCreature(draft, ctx, newHost.id, 1, source.player);
};

/** Dynamic land reserve swap step for Musical Chairs. */
export const musicalChairsPickStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const landPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  const typePick = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option');
  const left = Number(params?.left ?? 0);
  if (landPick && typePick && landPick.player === source.player) {
    const present = new Set<string>();
    for (const pid of alivePlayerIds(draft)) {
      for (const l of draft.players[pid]!.lands) present.add(l.type);
    }
    if (!present.has(typePick.option)) {
      const land = draft.players[source.player]?.lands[landPick.zone];
      if (land) {
        land.type = typePick.option as LandType;
        land.flipped = false;
        land.frozen = false;
        land.iceTokens = 0;
        emit(ctx, { type: 'land_changed', player: source.player, zone: landPick.zone, change: 'type_changed' });
      }
    }
  }
  if (left > 0) queueMusicalChairsStep(draft, ctx, source, left - 1);
};

export function queueMusicalChairsStep(draft: Draft<MatchState>, ctx: Ctx, source: EffectSource, left: number): void {
  const present = new Set<string>();
  for (const pid of alivePlayerIds(draft)) {
    for (const l of draft.players[pid]!.lands) present.add(l.type);
  }
  const available = (['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'] as LandType[]).filter((t) => !present.has(t));
  if (available.length === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Музыкальный стул',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        { kind: 'own_landscape', label: 'Выбери свою землю для замены' },
        { kind: 'choose_option', options: available, label: 'Новый тип земли (отсутствующий в игре)' },
      ],
      mechanic: 'musical_chairs_pick_step',
      params: { left },
      text: 'Заменить свою землю на тип, отсутствующий в игре?',
    },
  });
}

/** Enter-move-to-empty step (4 parachutists). */
export const enterMoveToEmptyStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const id = source.instanceId;
  if (!id) return;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!pick) return;
  const inst = instance(draft, id);
  if (inst.location !== 'field' || inst.slot !== 'creature' || inst.zone === null) return;
  const destOwner = draft.players[pick.player];
  if (!destOwner || destOwner.eliminated || destOwner.zones[pick.zone]?.creature) return;
  const fromZone = inst.zone;
  const fromCtrl = inst.controller;
  draft.players[fromCtrl]!.zones[fromZone]!.creature = null;
  inst.controller = pick.player;
  inst.zone = pick.zone;
  inst.movedThisTurn = true;
  destOwner.zones[pick.zone]!.creature = id;
  emit(ctx, { type: 'card_moved', player: pick.player, instanceId: id, fromZone, toZone: pick.zone });
  bumpCounter(draft, 'line_change', pick.player);
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: id, player: pick.player, zone: pick.zone });
  if (params?.flipLand === true) {
    const land = destOwner.lands[pick.zone]!;
    land.flipped = true;
    inst.linkedLand = { player: pick.player, zone: pick.zone };
    emit(ctx, { type: 'land_changed', player: pick.player, zone: pick.zone, change: 'flipped' });
    enqueueTrigger(draft, ctx, 'on_flip', { player: pick.player, zone: pick.zone });
  }
};

/** Truth Silo free placement step for stolen creature/building. */
export const truthSiloPlaceStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const stolenId = params?.stolenId as string | undefined;
  const victimId = params?.victimId as PlayerId | undefined;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!stolenId || !victimId) return;
  const me = player(draft, source.player);
  const inst = instance(draft, stolenId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  const zone = pick && pick.player === source.player
    ? pick.zone
    : me.zones.findIndex((z) => (slot === 'building' ? zoneBuildings(z).length === 0 : !z.creature));
  if (zone < 0) {
    inst.location = 'discard';
    inst.zone = null;
    inst.slot = null;
    me.discard.push(stolenId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: stolenId, cardId: inst.cardId, from: 'hand' });
    noteDiscard(draft, ctx, source.player, { instanceId: stolenId, cardId: inst.cardId, from: 'hand' });
    return;
  }
  inst.location = 'field';
  inst.controller = source.player;
  inst.zone = zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  if (slot === 'building') addBuildingToZone(me.zones[zone]!, stolenId);
  else me.zones[zone]!.creature = stolenId;
  bumpCounter(draft, 'non_hand_play', source.player);
  if (slot === 'creature') bumpCounter(draft, 'creature_entered', source.player);
  emit(ctx, { type: 'card_played', player: source.player, instanceId: stolenId, cardId: card.id, zone, slot, replacedInstanceId: null });
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: stolenId, cardId: card.id, player: source.player, zone });
  enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: stolenId, cardId: card.id, player: source.player, cost: 0, zone });
};

/** Phoenix Form interactive resurrect step (pick up to N creatures from own discard + empty own zones). */
export const phoenixFormPickStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const remaining = Number(params?.remaining ?? 0);
  const cardPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  const landPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!cardPick || !landPick || landPick.player !== source.player) return;
  const p = player(draft, source.player);
  const dIdx = p.discard.indexOf(cardPick.instanceId);
  if (dIdx < 0 || p.zones[landPick.zone]?.creature) return;
  const inst = instance(draft, cardPick.instanceId);
  p.discard.splice(dIdx, 1);
  resetInstanceState(inst);
  inst.location = 'field';
  inst.controller = source.player;
  inst.zone = landPick.zone;
  inst.slot = 'creature';
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  inst.destroyAtEndOfTurn = draft.turn;
  p.zones[landPick.zone]!.creature = cardPick.instanceId;
  bumpCounter(draft, 'creature_entered', source.player);
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: cardPick.instanceId, fromZone: -1, toZone: landPick.zone });
  enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: cardPick.instanceId, cardId: inst.cardId, player: source.player, zone: landPick.zone });
  if (remaining > 0) queuePhoenixFormStep(draft, ctx, source, remaining - 1);
};

export function queuePhoenixFormStep(draft: Draft<MatchState>, ctx: Ctx, source: EffectSource, remaining: number): void {
  const p = player(draft, source.player);
  const hasCreatureInDiscard = p.discard.some(
    (id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'creature' && !draft.instances[id]!.cannotReturnFromDiscard,
  );
  const hasEmptyZone = p.zones.some((z) => !z.creature);
  if (!hasCreatureInDiscard || !hasEmptyZone) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Форма феникса',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        { kind: 'own_discard_card', filter: { cardType: 'creature' }, label: 'Выбери существо из сброса' },
        { kind: 'own_landscape', filter: { empty: true }, label: 'На какую пустую зону положить?' },
      ],
      mechanic: 'phoenix_form_pick_step',
      params: { remaining },
      text: 'Поднять существо из сброса (уничтожится в конце хода)?',
    },
  });
}

/** Passing Wisdom reorder step: put peeked cards back on top of target player's deck in chosen order. */
export const peekReorderPlaceStep: MechanicHandler = (draft, ctx, source, params, choices): void => {
  const targetPlayer = (params?.targetPlayer as PlayerId | undefined) ?? source.player;
  const remaining = [...((params?.remaining as string[] | undefined) ?? [])];
  const placed = [...((params?.placed as string[] | undefined) ?? [])];
  const drawCount = Number(params?.drawCount ?? 0);
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  if (pick && remaining.includes(pick.instanceId)) {
    remaining.splice(remaining.indexOf(pick.instanceId), 1);
    placed.push(pick.instanceId);
  }
  if (remaining.length > 1) {
    draft.peeks[source.player] = [...remaining];
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Передача мудрости',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'peek_card', label: `Выбери карту №${placed.length + 1} сверху` }],
        mechanic: 'peek_reorder_place_step',
        params: { targetPlayer, remaining, placed, drawCount },
        text: 'Разложи карты на верху колоды в нужном порядке.',
      },
    });
    return;
  }
  delete draft.peeks[source.player];
  const finalOrder = [...placed, ...remaining];
  const tp = draft.players[targetPlayer];
  if (tp) {
    tp.deck = [...finalOrder, ...tp.deck.filter((id) => !finalOrder.includes(id))];
  }
  if (drawCount > 0) drawCards(draft, ctx, source.player, drawCount);
};

export const WAVE2F_MECHANICS: Record<string, MechanicHandler> = {
  living_sands_redirect_step: livingSandsRedirectStep,
  ancient_comet_coinflip: ancientCometCoinflip,
  azure_weeglas_draw: azureWeeglasDraw,
  banshee_remove_adjacent_token: bansheeRemoveAdjacentToken,
  banshee_remove_token_step: bansheeRemoveTokenStep,
  blizzard_leopard_tax: blizzardLeopardTax,
  blizzard_leopard_step: blizzardLeopardStep,
  butcher_steak_upkeep: butcherSteakUpkeep,
  butcher_steak_branch_step: butcherSteakBranchStep,
  butcher_steak_discard_step: butcherSteakDiscardStep,
  champions_emblem_heal: championsEmblemHeal,
  cozy_kiln_burn_owner: cozyKilnBurnOwner,
  dark_deal_steal: darkDealSteal,
  dark_deal_play_step: darkDealPlayStep,
  energy_potion_next_turn: energyPotionNextTurn,
  eye_guy_scry: eyeGuyScry,
  eye_guy_scry_step: eyeGuyScryStep,
  family_feast_draw: familyFeastDraw,
  fiddle_ferret_discard_step: fiddleFerretDiscardStep,
  hugs_mutual_destroy: hugsMutualDestroy,
  iron_nanny_buff: ironNannyBuff,
  neuromancer_play_and_banish: neuromancerPlayAndBanish,
  neuromancer_place_step: neuromancerPlaceStep,
  overboard_bounce_free_play: overboardBounceFreePlay,
  plains_drifter_swap: plainsDrifterSwap,
  quadronin_damage: quadroninDamage,
  sand_castle_bounce_replay: sandCastleBounceReplay,
  sand_crab_cutter_damage: sandCrabCutterDamage,
  sandbox_play_draw: sandboxPlayDraw,
  shared_contribution_draw: sharedContributionDraw,
  tax_reduction_move_buildings: taxReductionMoveBuildings,
  tax_reduction_move_step: taxReductionMoveStep,
  feeling_flame_shift_step: feelingFlameShiftStep,
  musical_chairs_pick_step: musicalChairsPickStep,
  enter_move_to_empty_step: enterMoveToEmptyStep,
  truth_silo_place_step: truthSiloPlaceStep,
  phoenix_form_pick_step: phoenixFormPickStep,
  peek_reorder_place_step: peekReorderPlaceStep,
};
