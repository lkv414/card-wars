import type { Draft } from 'immer';
import { currentLives, dealToCreature, dealToPlayer, healPlayer, killInstance, resetInstanceState, setLives } from '../../damage';
import { destroyInstanceWithTriggers } from '../../deaths';
import { drawCards, discardTopDeck } from '../../draw';
import { rngNext } from '../../rng';
import { computeEff } from '../../stats';
import { addBuildingToZone, addCreatureToZone, clearZoneSlot, emit, instance, moveId, moveZoneCreature, player, zoneBuildings } from '../../util';
import type { Ctx } from '../../util';
import type { LandType, MatchState, PlayerId } from '../../types';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../../zones';
import { enqueueLeavePlay, enqueueTrigger } from '../dispatch';
import { bumpCounter, noteDiscard } from '../effects';
import { countsAsTypes, mutedInstanceIds } from '../modifiers';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TokenKind, TriggerPayload } from '../types';
import {
  addBonus,
  addShield,
  banishInstance,
  bounceToHand,
  burnCreature,
  discardCardFromHand,
  flipCoin,
  freezeLand,
  healCreature,
  removeIceToken,
  sourceZone,
} from '../primitives';

function addTurnBuff(
  draft: Draft<MatchState>,
  instanceId: string,
  stat: 'attack' | 'defense',
  amount: number,
): void {
  draft.turnBuffs.push({
    instanceId,
    stat,
    amount,
    grantedOnTurn: draft.turn,
  });
}

function sendCardToOwnerDiscard(draft: Draft<MatchState>, id: string): void {
  const inst = draft.instances[id];
  if (!inst) return;
  const ownerId = inst.owner ?? inst.controller;
  const ownerP = draft.players[ownerId];
  inst.zone = null;
  inst.slot = null;
  resetInstanceState(inst);
  if (ownerP && !ownerP.eliminated) {
    inst.location = 'discard';
    ownerP.discard.push(id);
  } else {
    inst.location = 'removed';
  }
}

/** Place a creature or building instance onto a player's zone for free (handling replacement & triggers). */
function placeInstanceFreeOnZone(
  draft: Draft<MatchState>,
  ctx: Ctx,
  controllerId: PlayerId,
  instId: string,
  zone: number,
): boolean {
  const p = draft.players[controllerId];
  const inst = draft.instances[instId];
  if (!p || p.eliminated || !inst) return false;
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card || (card.type !== 'creature' && card.type !== 'building')) return false;
  const slot: 'creature' | 'building' = card.type === 'creature' ? 'creature' : 'building';
  const zState = p.zones[zone];
  if (!zState) return false;

  // Remove from prior container if still there
  if (inst.location === 'hand') {
    p.hand = p.hand.filter((id) => id !== instId);
  } else if (inst.location === 'discard') {
    const ownerP = draft.players[inst.owner ?? inst.controller];
    if (ownerP) ownerP.discard = ownerP.discard.filter((id) => id !== instId);
    p.discard = p.discard.filter((id) => id !== instId);
  } else if (inst.location === 'deck') {
    p.deck = p.deck.filter((id) => id !== instId);
  } else if (inst.location === 'field' && inst.zone !== null && inst.slot) {
    clearZoneSlot(draft.players[inst.controller]!.zones[inst.zone]!, inst.slot, instId);
  }

  const muted = mutedInstanceIds(draft, ctx);
  const replaced = slot === 'creature' ? zState.creature : (zoneBuildings(zState)[0] ?? null);
  let replacedCardId: string | null = null;
  let replacedBurns = 0;
  let replacedWasFlipped = false;
  let replacedWasMuted = false;
  let replacedLinkedLand: { player: PlayerId; zone: number } | undefined;

  if (replaced && replaced !== instId) {
    const oldInst = draft.instances[replaced]!;
    replacedCardId = oldInst.cardId;
    replacedBurns = oldInst.burnTokens ?? 0;
    replacedWasFlipped = oldInst.flipped;
    replacedWasMuted = muted.has(replaced);
    replacedLinkedLand = oldInst.linkedLand ? { ...oldInst.linkedLand } : undefined;
    const oldCard = ctx.catalog.getCard(oldInst.cardId);
    const oldHasAbsorb =
      slot === 'creature' &&
      (Boolean(oldInst.absorbThisTurn) ||
        (!replacedWasMuted && Boolean(oldCard?.absorb || oldCard?.abilities?.some((a) => a.mechanic === 'absorb'))));

    if (oldHasAbsorb) {
      const absAtk = (oldCard?.attack ?? 0) + oldInst.bonusAttack;
      const absDef = (oldCard?.defense ?? 0) + oldInst.bonusDefense;
      const absDmg = oldInst.damage;
      const absShield = oldInst.shield;
      const absBurns = oldInst.burnTokens ?? 0;
      const absorbedStack = [...(oldInst.absorbed ?? []), replaced];
      for (const attId of oldInst.attached ?? []) sendCardToOwnerDiscard(draft, attId);
      delete oldInst.attached;
      delete oldInst.absorbed;
      resetInstanceState(oldInst);
      oldInst.location = 'removed';
      oldInst.zone = null;
      oldInst.slot = null;
      clearZoneSlot(zState, 'creature', replaced);
      inst.bonusAttack += absAtk;
      inst.bonusDefense += absDef;
      inst.damage += absDmg;
      inst.shield += absShield;
      inst.burnTokens = (inst.burnTokens ?? 0) + absBurns;
      inst.absorbed = absorbedStack;
    } else {
      clearZoneSlot(zState, slot, replaced);
      const oldOwner = oldInst.owner ?? oldInst.controller;
      sendCardToOwnerDiscard(draft, replaced);
      for (const attId of oldInst.attached ?? []) sendCardToOwnerDiscard(draft, attId);
      for (const absId of oldInst.absorbed ?? []) sendCardToOwnerDiscard(draft, absId);
      delete oldInst.attached;
      delete oldInst.absorbed;
      emit(ctx, { type: 'card_discarded', player: controllerId, instanceId: replaced, cardId: replacedCardId, from: 'field' });
      noteDiscard(draft, ctx, oldOwner, { instanceId: replaced, cardId: replacedCardId, from: 'field' });
    }
  }

  inst.controller = controllerId;
  inst.location = 'field';
  inst.zone = zone;
  inst.slot = slot;
  inst.playedTurn = draft.turn;
  inst.enteredThisTurn = true;
  if (slot === 'creature') {
    addCreatureToZone(zState, instId);
  } else {
    addBuildingToZone(zState, instId);
  }
  draft.turnPlayedCardIds.push(card.id);
  emit(ctx, {
    type: 'card_played',
    player: controllerId,
    instanceId: instId,
    cardId: card.id,
    zone,
    slot,
    replacedInstanceId: replaced && replaced !== instId ? replaced : null,
  });
  if (card.landType !== 'blue') bumpCounter(draft, 'card_played_non_blue', controllerId);
  if (card.type === 'creature') {
    bumpCounter(draft, 'creature_entered', controllerId);
    const enterKey = `${controllerId}:${zone}`;
    draft.zoneEntersThisTurn[enterKey] = (draft.zoneEntersThisTurn[enterKey] ?? 0) + 1;
    if (card.cost >= 2) bumpCounter(draft, 'creature_cost_2_plus_played', controllerId);
  }
  enqueueTrigger(draft, ctx, 'on_enters_play', {
    instanceId: instId,
    cardId: card.id,
    player: controllerId,
    zone,
    replaced: Boolean(replaced && replaced !== instId),
  });
  enqueueTrigger(draft, ctx, 'on_card_played', {
    instanceId: instId,
    cardId: card.id,
    player: controllerId,
    cost: 0,
    zone,
    replaced: Boolean(replaced && replaced !== instId),
  });
  if (replaced && replaced !== instId) {
    enqueueLeavePlay(
      draft,
      ctx,
      replaced,
      replacedCardId ?? '',
      controllerId,
      zone,
      replacedWasMuted,
      replacedBurns,
      replacedWasFlipped,
      replacedLinkedLand,
      instId,
    );
  }
  return true;
}

/** Queue a free cast for a spell OR a zone pick for a creature/building (generic reusable helper). */
function queueFreePlayCard(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  instId: string,
  opts?: { title?: string; zone?: number; dealDamageAfter?: number; onlyEmpty?: boolean },
): void {
  const p = draft.players[playerId];
  const inst = draft.instances[instId];
  if (!p || p.eliminated || !inst) return;
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;

  if (card.type === 'spell') {
    if (draft.spellBansActive.some((b) => b.player === playerId && b.turn === draft.turn)) {
      if (inst.location === 'hand') moveId(p.hand, p.discard, instId);
      else if (inst.location === 'deck') moveId(p.deck, p.discard, instId);
      inst.location = 'discard';
      return;
    }
    if (inst.location === 'hand') p.hand = p.hand.filter((id) => id !== instId);
    else if (inst.location === 'deck') p.deck = p.deck.filter((id) => id !== instId);
    else if (inst.location === 'discard') p.discard = p.discard.filter((id) => id !== instId);
    inst.location = 'cast';
    draft.castSpells.push(instId);
    draft.turnPlayedCardIds.push(card.id);
    emit(ctx, { type: 'spell_cast', player: playerId, instanceId: instId, cardId: card.id });
    bumpCounter(draft, 'spell_cast', playerId);
    if (card.landType !== 'blue') bumpCounter(draft, 'card_played_non_blue', playerId);
    const casts = (card.abilities ?? []).filter((a) => a.trigger === 'on_cast');
    for (const ability of casts) {
      const idx = (card.abilities ?? []).indexOf(ability);
      ctx.frame.queue.push({
        player: playerId,
        instanceId: instId,
        cardId: card.id,
        abilityIndex: Math.max(0, idx),
        trigger: 'on_cast',
        payload: { instanceId: instId, cardId: card.id, player: playerId },
      });
    }
    enqueueTrigger(draft, ctx, 'on_spell_cast', {
      instanceId: instId,
      cardId: card.id,
      player: playerId,
      cost: card.cost,
    });
    enqueueTrigger(draft, ctx, 'on_card_played', {
      instanceId: instId,
      cardId: card.id,
      player: playerId,
      cost: 0,
    });
    return;
  }

  if (card.type === 'creature' || card.type === 'building') {
    if (opts?.zone !== undefined) {
      const ok = placeInstanceFreeOnZone(draft, ctx, playerId, instId, opts.zone);
      if (ok && opts.dealDamageAfter && opts.dealDamageAfter > 0) {
        dealToCreature(draft, ctx, instId, opts.dealDamageAfter, null);
      }
      return;
    }
    if (opts?.onlyEmpty && !p.zones.some((z) => (card.type === 'creature' ? !z.creature : zoneBuildings(z).length === 0))) {
      return;
    }
    ctx.frame.queue.push({
      player: playerId,
      beneficiary: playerId,
      instanceId: instId,
      cardId: card.id,
      abilityIndex: 0,
      syntheticTitle: opts?.title ?? card.name,
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'own_landscape',
            ...(opts?.onlyEmpty ? { filter: { empty: true } } : {}),
            label: `Выбери землю для «${card.name}»`,
          },
        ],
        mechanic: 'play_free_card_to_land_step',
        params: { targetInstId: instId, dealDamageAfter: opts?.dealDamageAfter ?? 0 },
        text: `Разыграй «${card.name}» бесплатно на выбранную землю.`,
      },
    });
  }
}

export const playFreeCardToLandStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const landPick = choices?.[0];
  const instId = (params?.targetInstId as string | undefined) ?? source.instanceId;
  if (!landPick || landPick.kind !== 'landscape' || !instId) return;
  const ok = placeInstanceFreeOnZone(draft, ctx, landPick.player, instId, landPick.zone);
  const dmg = Number(params?.dealDamageAfter ?? 0);
  if (ok && dmg > 0) dealToCreature(draft, ctx, instId, dmg, null);
};

export const playHandCardFreeStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  queueFreePlayCard(draft, ctx, source.player, pick.instanceId, {
    title: params?.title as string | undefined,
    onlyEmpty: Boolean(params?.onlyEmpty),
  });
};

function canDerange(
  remainingOrigZones: number[],
  availableZones: number[],
  idx: number,
): boolean {
  if (idx >= remainingOrigZones.length) return true;
  const orig = remainingOrigZones[idx]!;
  for (let i = 0; i < availableZones.length; i++) {
    const z = availableZones[i]!;
    if (z === orig) continue;
    const nextAvail = availableZones.filter((_, j) => j !== i);
    if (canDerange(remainingOrigZones, nextAvail, idx + 1)) return true;
  }
  return false;
}

/** Удивительная непаук-тыква (udivitelnaya-nepauk-tykva-2748377): В начале твоего хода нанеси 1 урон выбранному сопернику за каждые 2 карты с тыквой в сбросе. */
export const amazingNotspiderPumpkin: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const p = player(draft, source.player);
  const pumpkins = p.discard.filter((id) => /тыкв/i.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? '')).length;
  const dmg = Math.floor(pumpkins / 2);
  if (dmg <= 0) return;
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, dmg, source.instanceId);
  } else {
    for (const opp of opponentsOf(draft, source.player)) dealToPlayer(draft, ctx, opp, dmg, source.instanceId);
  }
};

/** Пляжный мячик (beach-ball-a1d5468): Ты восстанавливаешь 4 жизни. Возьми 1 карту. Ты можешь положить эту карту на руку соперника. Если ты это сделаешь возьми дополнительную карту. (Ты можешь разыграть только 1 пляжный мячик за ход.) */
export const beachBallPassTarget: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  const opp = pick?.playerId ?? opponentsOf(draft, source.player)[0];
  if (!opp || !source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  const oppP = draft.players[opp];
  if (!inst || !oppP || oppP.eliminated) return;
  const ownDiscard = draft.players[source.player]!.discard;
  const dIdx = ownDiscard.indexOf(source.instanceId);
  if (dIdx >= 0) ownDiscard.splice(dIdx, 1);
  draft.castSpells = draft.castSpells.filter((id) => id !== source.instanceId);
  inst.location = 'hand';
  inst.controller = opp;
  oppP.hand.push(source.instanceId);
  drawCards(draft, ctx, source.player, 1);
};

export const beachBallPass: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const usedKey = `beach_ball_used:${source.player}`;
  if ((draft.turnCounters[usedKey] ?? 0) > 0) return;
  draft.turnCounters[usedKey] = 1;

  healPlayer(draft, ctx, source.player, 4);
  drawCards(draft, ctx, source.player, 1);

  const shouldPass = choices?.some((c) => c.kind === 'option' && c.option === 'pass') ?? false;
  if (shouldPass && source.instanceId) {
    const opps = opponentsOf(draft, source.player).filter((pid) => !draft.players[pid]?.eliminated);
    if (opps.length === 0) return;
    if (opps.length === 1) {
      beachBallPassTarget(draft, ctx, source, undefined, [{ kind: 'player', playerId: opps[0]! }], undefined, source.player);
    } else {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Пляжный мячик',
        syntheticAbility: {
          kind: 'passive',
          targets: [{ kind: 'opponent_player', label: 'Выбери соперника, которому отдать Пляжный мячик' }],
          mechanic: 'beach_ball_pass_target',
          text: 'Отдай Пляжный мячик выбранному сопернику и возьми 1 карту.',
        },
      });
    }
  }
};

/** Большая свинья (big-pig-32705bb): В начале своего хода можешь положить карту в игру со словом «свинья» в названии из своей руки, или вернуть карту на руку. */
export const bigPigPlayOrBounce: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const hasPigInHand = p.hand.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return Boolean(c && c.name.toLowerCase().includes('свинья'));
  });
  const hasOwnCreature = p.zones.some((z) => Boolean(z.creature));
  const hasOwnBuilding = p.zones.some((z) => zoneBuildings(z).length > 0);
  const canBounce = hasOwnCreature || hasOwnBuilding;

  if (!hasPigInHand && !canBounce) return;
  if (hasPigInHand && canBounce) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Большая свинья',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: ['play_pig', 'bounce'],
            label: 'Сыграть «свинью» с руки или вернуть карту на руку?',
          },
        ],
        mechanic: 'big_pig_choice_step',
        text: 'Выбери действие: сыграть карту «свинья» с руки или вернуть карту на руку.',
      },
    });
    return;
  }
  bigPigChoiceStep(draft, ctx, source, undefined, [
    { kind: 'option', option: hasPigInHand ? 'play_pig' : 'bounce' },
  ], undefined, source.player);
};

export const bigPigChoiceStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option') return;
  if (opt.option === 'play_pig') {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Большая свинья',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'own_hand_card',
            filter: { nameContains: 'свинья' },
            label: 'Выбери карту со словом «свинья»',
          },
        ],
        mechanic: 'big_pig_play_step',
        text: 'Положи карту со словом «свинья» в игру.',
      },
    });
    return;
  }
  if (opt.option === 'bounce') {
    const p = player(draft, source.player);
    const hasOwnCreature = p.zones.some((z) => Boolean(z.creature));
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Большая свинья',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: hasOwnCreature ? 'own_creature' : 'own_building',
            label: 'Выбери свою карту для возврата на руку',
          },
        ],
        mechanic: 'big_pig_bounce_step',
        text: 'Верни выбранную карту на руку.',
      },
    });
  }
};

export const bigPigPlayStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  queueFreePlayCard(draft, ctx, source.player, pick.instanceId, { title: 'Большая свинья' });
};

export const bigPigBounceStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') bounceToHand(draft, ctx, pick.instanceId);
};

/** Хамелеон (chameleon-237b6d3): Когда хамелеон входит в игру, выбери ему тип земли. */
export const chameleonChooseLand: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'option' || !source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (inst) {
    inst.chosenLandType = pick.option as LandType;
  }
};

/** Шпаргалка (cheatsheet-dd11a28): Возьми 1 карту. Следующие 2 карты со словом «зелье» в названии, которые ты разыграешь в этой ход, стоят на 1 действие меньше. */
export const cheatsheetPotionDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
  for (let i = 0; i < 2; i++) {
    draft.discounts.push({
      player: source.player,
      nameContains: 'зелье',
      amount: -1,
      grantedOnTurn: draft.turn,
    });
  }
};

/** Химический стакан (chemical-beaker-7c36730): Когда ты разыгрываешь своё первое заклинание в каждом ходу, ты можешь применить его эффекты второй раз. (Ты можешь выбрать разные цели.) */
export const chemicalBeakerDuplicateSpell: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const spellInstId = payload?.instanceId;
  const spellCardId = payload?.cardId ?? (spellInstId ? draft.instances[spellInstId]?.cardId : undefined);
  if (!spellInstId || !spellCardId) return;
  const spellCard = ctx.catalog.getCard(spellCardId);
  if (!spellCard || spellCard.type !== 'spell') return;
  const abilities = spellCard.abilities ?? [];
  for (let idx = 0; idx < abilities.length; idx++) {
    const ab = abilities[idx]!;
    if (ab.kind === 'passive' && ab.trigger === 'on_cast') {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: spellInstId,
        cardId: spellCard.id,
        abilityIndex: idx,
        trigger: 'on_cast',
        choices: undefined,
        payload: { instanceId: spellInstId, cardId: spellCard.id, player: source.player },
      });
    }
  }
};

/** Когтистый лавинопард (clawed-avalanche-leopard-ebe90c9): Когда когтистый лавинопард входит в игру, заморозь выбранную землю под контролем соперника. Когда с любой земли сбрасывают жетон мороза, сними весь урон с когтистого лавинопарда. */
export const clawedAvalancheLeopard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Разноцветные выдры (raznotsvetnye-vydry-26359d8): Когда разноцветные выдры входят в игру, положи на них 1 за каждое существо под твоим контролем с уникальным типом земли. */
export const colorfulOttersBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const p = player(draft, source.player);
  const seen = new Set<string>();
  for (const z of p.zones) {
    if (!z.creature) continue;
    const cInst = draft.instances[z.creature]!;
    const card = ctx.catalog.getCard(cInst.cardId);
    if (!card) continue;
    seen.add(cInst.chosenLandType ?? card.landType);
  }
  if (seen.size > 0) addBonus(draft, ctx, source.instanceId, seen.size, 0);
};

/** Кафе «холодный рожок» (cool-cone-0d39240): Когда кафе «холодный рожок» входит в игру, заморозь землю под контролем соперника в этой зоне. Чтобы убрать жетон мороза с этой земли, соперник сбрасывает дополнительно 1 карту. */
export const coolConeCafe: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const opp = opponentZoneFor(draft, source.player, sZone);
  if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
};

/** Кукуканцлер (corn-chancellor-22d011b): выбор буквы при входе. */
export const cornChancellorChooseLetter: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'option' || !source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (inst) inst.chosenLetter = pick.option;
};

/** Кукуканцлер (corn-chancellor-22d011b): пассивная аура обрабатывается в modifiers.ts. */
export const cornChancellorBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Тотем ярокорна (corn-fury-totem-7fed8d9): Выбранное дружественное существо получает +2 к атаке в этот ход. Если это существо побеждает другое существо в этот ход, возьми 1 карту. */
export const cornFuryTotemBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  addTurnBuff(draft, pick.instanceId, 'attack', 2);
  if (source.instanceId && draft.instances[source.instanceId]) {
    draft.instances[source.instanceId]!.linkedTargetId = pick.instanceId;
  }
};

export const cornFuryTotemOnKill: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const linked = source.instanceId ? draft.instances[source.instanceId]?.linkedTargetId : undefined;
  if (!linked || payload?.killerInstanceId !== linked) return;
  drawCards(draft, ctx, source.player, 1);
};

/** Король кукугоблин (corn-goblin-king-e62ad68): Когда король кукугоблин заменяется, перемести его на пустую дружественную зону. */
export const cornGoblinKingReplace: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.replacedByInstanceId || !source.instanceId) return;
  const p = player(draft, source.player);
  const hasEmpty = p.zones.some((z) => !z.creature);
  if (!hasEmpty) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Король кукугоблин',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_landscape', filter: { empty: true }, label: 'Перемести Короля кукугоблина на пустую зону' }],
      mechanic: 'corn_goblin_king_move_step',
      params: { instId: source.instanceId },
      text: 'Выбери пустую дружественную зону.',
    },
  });
};

export const cornGoblinKingMoveStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const instId = (params?.instId as string | undefined) ?? source.instanceId;
  if (!pick || pick.kind !== 'landscape' || !instId) return;
  const p = draft.players[pick.player];
  const inst = draft.instances[instId];
  if (!p || !inst || p.zones[pick.zone]?.creature) return;
  const ownerP = draft.players[inst.owner ?? inst.controller];
  if (ownerP) ownerP.discard = ownerP.discard.filter((id) => id !== instId);
  p.discard = p.discard.filter((id) => id !== instId);
  inst.controller = pick.player;
  inst.location = 'field';
  inst.zone = pick.zone;
  inst.slot = 'creature';
  inst.movedThisTurn = true;
  addCreatureToZone(p.zones[pick.zone]!, instId);
  emit(ctx, { type: 'card_moved', player: pick.player, instanceId: instId, fromZone: -1, toZone: pick.zone });
};

/** Ползущий куст (creeping-vine-dccf1b9): В начале твоего хода, ползущий куст получает +3 к атаке в этот ход, если другой игрок не решит сбросить карту. */
export const creepingVineThreat: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const oppsWithCards = opponentsOf(draft, source.player).filter((oid) => draft.players[oid]!.hand.length > 0);
  if (oppsWithCards.length === 0) {
    addTurnBuff(draft, source.instanceId, 'attack', 3);
    return;
  }
  const [first, ...rest] = oppsWithCards;
  ctx.frame.queue.push({
    player: first!,
    beneficiary: first!,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Ползущий куст',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: ['keep', 'discard'],
          label: 'Сбросить карту, чтобы отменить +3 к атаке Ползущего куста?',
        },
      ],
      mechanic: 'creeping_vine_opp_step',
      params: { vineId: source.instanceId, remaining: rest },
      text: 'Соперник может сбросить карту, чтобы Ползущий куст не получил +3 к атаке.',
    },
  });
};

export const creepingVineOppStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const vineId = params?.vineId as string | undefined;
  const remaining = (params?.remaining as PlayerId[] | undefined) ?? [];
  const opt = choices?.[0];
  if (!vineId) return;
  if (opt && opt.kind === 'option' && opt.option === 'discard' && draft.players[source.player]!.hand.length > 0) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: vineId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Ползущий куст',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (отмена +3 АТК Ползущего куста)' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Сбрось 1 карту.',
      },
    });
    return;
  }
  if (remaining.length > 0) {
    const [nextOpp, ...rest] = remaining;
    ctx.frame.queue.push({
      player: nextOpp!,
      beneficiary: nextOpp!,
      instanceId: vineId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Ползущий куст',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: ['keep', 'discard'],
            label: 'Сбросить карту, чтобы отменить +3 к атаке Ползущего куста?',
          },
        ],
        mechanic: 'creeping_vine_opp_step',
        params: { vineId, remaining: rest },
        text: 'Соперник может сбросить карту, чтобы Ползущий куст не получил +3 к атаке.',
      },
    });
    return;
  }
  addTurnBuff(draft, vineId, 'attack', 3);
};

/** Кризисный монарх (crisis-monarch-c52ed43): подсистема барьеров относится к Wave 3. */
export const crisisMonarchBarrier: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const rem = killInstance(draft, ctx, pick.instanceId);
    emit(ctx, { type: 'creature_destroyed', instanceId: pick.instanceId, cardId: rem.cardId });
  }
};

/** Вороний Бар (crow-bar-640bac4): Когда существо входит в эту зону, тот, кто его контролирует, может положить на него до 4(атака). Затем нанеси этому существу урон, равный удвоенному количеству жетонов (кроме урона) на нём. */
export const crowBarBuffPunish: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const enteredId = payload?.instanceId;
  if (!enteredId) return;
  const enteredInst = draft.instances[enteredId];
  if (!enteredInst || enteredInst.location !== 'field') return;
  ctx.frame.queue.push({
    player: enteredInst.controller,
    beneficiary: enteredInst.controller,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Вороний Бар',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'amount', min: 0, max: 4, label: 'Сколько жетонов атаки (0–4) положить на существо?' }],
      mechanic: 'crow_bar_apply_step',
      params: { targetId: enteredId },
      text: 'Выбери, сколько жетонов атаки положить на существо (затем оно получит урон, равный удвоенному числу жетонов кроме урона).',
    },
  });
};

export const crowBarApplyStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const targetId = params?.targetId as string | undefined;
  const amountPick = choices?.[0];
  if (!targetId || !amountPick || amountPick.kind !== 'amount') return;
  const inst = draft.instances[targetId];
  if (!inst || inst.location !== 'field') return;
  const add = Math.max(0, Math.min(4, amountPick.value));
  if (add > 0) addBonus(draft, ctx, targetId, add, 0);
  const nonDamageTokens = inst.bonusAttack + inst.bonusDefense + inst.shield + (inst.burnTokens ?? 0);
  if (nonDamageTokens > 0) {
    dealToCreature(draft, ctx, targetId, nonDamageTokens * 2, source.instanceId);
  }
};

/** Коронованный лавинопард (crowned-avalanche-leopard-9a1a433): заморозка обеих земель в зоне. */
export const crownedAvalancheLeopard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Хрустальный шар (crystal-ball-326d837): Назови карту и раскрой карту твоей колоды. Если это названная карта, разыграй её бесплатно. */
export const crystalBallGuessPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const namedCard = ctx.catalog.getCard(draft.instances[pick.instanceId]?.cardId ?? '');
  const p = player(draft, source.player);
  if (!namedCard || p.deck.length === 0) return;
  const topId = p.deck[0]!;
  const topCard = ctx.catalog.getCard(draft.instances[topId]?.cardId ?? '');
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [draft.instances[topId]!.cardId] });
  if (topCard && topCard.name === namedCard.name) {
    p.deck.shift();
    queueFreePlayCard(draft, ctx, source.player, topId, { title: 'Хрустальный шар' });
  }
};

/** Колюще-режущее торнадо (kolyushche-rezhushchee-tornado-176b385): Убери все жетоны (кроме урона) с существ, земель и игроков. Затем нанеси 2 урона выбранному существу за каждый убранный жетон. */
export const cuttingTornadoTokenWipe: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  let removed = 0;
  for (const pid of alivePlayerIds(draft)) {
    const p = draft.players[pid]!;
    if ((p.burnTokens ?? 0) > 0) {
      removed += p.burnTokens!;
      p.burnTokens = 0;
      emit(ctx, { type: 'burn_changed', player: pid, burnTokens: 0 });
    }
    if ((p.heroIceTokens ?? 0) > 0) {
      removed += p.heroIceTokens!;
      p.heroIceTokens = 0;
    }
    if ((p.heroCounters ?? 0) > 0) {
      removed += p.heroCounters!;
      p.heroCounters = 0;
    }
    for (let z = 0; z < p.lands.length; z++) {
      const ice = p.lands[z]!.iceTokens;
      if (ice > 0) removed += removeIceToken(draft, ctx, pid, z, ice);
    }
    for (const z of p.zones) {
      if (!z.creature) continue;
      const inst = draft.instances[z.creature]!;
      if ((inst.burnTokens ?? 0) > 0) {
        removed += inst.burnTokens!;
        inst.burnTokens = 0;
        emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: 0 });
      }
      if (inst.shield > 0) {
        removed += inst.shield;
        inst.shield = 0;
        emit(ctx, { type: 'shield_changed', instanceId: inst.id, cardId: inst.cardId, shield: 0 });
      }
      if (inst.bonusAttack !== 0 || inst.bonusDefense !== 0) {
        removed += Math.abs(inst.bonusAttack) + Math.abs(inst.bonusDefense);
        inst.bonusAttack = 0;
        inst.bonusDefense = 0;
        emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: 0, bonusDefense: 0 });
      }
    }
  }
  const pick = choices?.[0];
  if (removed > 0 && pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, removed * 2, source.instanceId);
  }
};

/** Циклоп (cyclops-90eb04a): пассивная аура обрабатывается в modifiers.ts. */
export const cyclopsEyeCountDef: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Грязная Игра (dirty-play-5a7a910): Подбрось монету. Орёл, выбранный соперник получает на 1 действие меньше в свой ход. Решка, получи 1 действие. Удали карту из игры. */
export const dirtyPlayCoinflip: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const result = flipCoin(draft, ctx, source.player, 'heads');
  if (result === 'heads') {
    const oppPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
    const oppId = oppPick?.playerId ?? opponentsOf(draft, source.player)[0];
    if (oppId && draft.players[oppId]) {
      draft.players[oppId]!.nextTurnActionDelta = (draft.players[oppId]!.nextTurnActionDelta ?? 0) - 1;
    }
  } else {
    player(draft, source.player).actions += 1;
  }
  if (source.instanceId) {
    draft.castSpells = draft.castSpells.filter((id) => id !== source.instanceId);
    banishInstance(draft, ctx, source.instanceId);
  }
};

/** Ужасающая башня (dreadful-tower-57c60c2): Уничтожь существо под твоим контролем в этой зоне и ФЛЮП >>> Разыграй бесплатно 2 карты с верха твоей колоды. */
export const dreadfulTowerPlayTop2: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  const p = player(draft, source.player);
  if (sZone === null) return;
  const ownCreatureId = p.zones[sZone]?.creature;
  if (!ownCreatureId) return;
  destroyInstanceWithTriggers(draft, ctx, ownCreatureId);
  const count = Math.min(2, p.deck.length);
  if (count === 0) return;
  const popped = p.deck.splice(0, count);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: popped.map((id) => draft.instances[id]!.cardId) });
  for (const id of popped) {
    queueFreePlayCard(draft, ctx, source.player, id, { title: 'Ужасающая башня' });
  }
};

/** Архитектор сновидений (arkhitektor-snovideniy-da704de). */
export const dreamArchitectEnters: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Династический дезертир (dynastic-deserter-c3674b0): Когда династический дезертир выходит из игры, если ты владеешь им, ты можешь разыграть его на пустую землю другого игрока. */
export const dynasticDeserterDefect: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst || inst.owner !== source.player) return;
  const hasEmptyOpp = opponentsOf(draft, source.player).some((oid) => draft.players[oid]!.zones.some((z) => !z.creature));
  if (!hasEmptyOpp) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: inst.cardId,
    abilityIndex: 0,
    syntheticTitle: 'Династический дезертир',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'opponent_landscape',
          filter: { empty: true },
          label: 'Выбери пустую землю соперника для Династического дезертира',
        },
      ],
      mechanic: 'dynastic_deserter_place_step',
      params: { instId: source.instanceId },
      text: 'Разыграй Династического дезертира на пустую землю другого игрока.',
    },
  });
};

export const dynasticDeserterPlaceStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const instId = params?.instId as string | undefined;
  if (!pick || pick.kind !== 'landscape' || !instId) return;
  if (draft.players[pick.player]?.zones[pick.zone]?.creature) return;
  placeInstanceFreeOnZone(draft, ctx, pick.player, instId, pick.zone);
};

/** Урфо-Червь (earthworm-05f4765): Когда Урфо-Червь побеждён, ты можешь немедленно разыграть бесплатно существо за 1 действие с руки на эту землю. */
export const earthwormDeathFreeCreature: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const zone = payload?.zone;
  if (zone === undefined || zone === null) return;
  const p = player(draft, source.player);
  if (p.zones[zone]?.creature) return;
  const hasCost1 = p.hand.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return Boolean(c && c.type === 'creature' && c.cost === 1);
  });
  if (!hasCost1) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Урфо-Червь',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'own_hand_card',
          filter: { cardType: 'creature', exactCost: 1 },
          label: 'Разыграй бесплатно существо за 1 действие на эту землю',
        },
      ],
      mechanic: 'earthworm_play_step',
      params: { zone },
      text: 'Разыграй бесплатно существо за 1 действие с руки на эту землю.',
    },
  });
};

export const earthwormPlayStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const zone = params?.zone as number | undefined;
  if (!pick || pick.kind !== 'card' || zone === undefined) return;
  placeInstanceFreeOnZone(draft, ctx, source.player, pick.instanceId, zone);
};

/** Красноречивый броненосец (eloquent-armadillo-2f5c508). */
export const eloquentArmadilloReplaceBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (source.instanceId) addBonus(draft, ctx, source.instanceId, 1, 0);
};

/** Утончённый броненосец (fancy-armadillo-cbe97b0): пассивный модификатор стоимости в modifiers.ts. */
export const fancyArmadilloCost: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Неистовая пекарня (frenzied-bakery-f9234df): Один раз за ход, сбрось карту чтобы положить жетон урона. ФЛЮП >>> нанеси урон существу соперника в этой зоне за каждый жетон. */
export const frenziedBakeryBake: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst || inst.location !== 'field') return;
  const bakedKey = `frenzied_bakery_baked:${source.instanceId}`;
  const canBake = (draft.turnCounters[bakedKey] ?? 0) === 0 && draft.players[source.player]!.hand.length > 0;
  if (canBake) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: inst.cardId,
      abilityIndex: 0,
      syntheticTitle: 'Неистовая пекарня',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: ['bake', 'floop'],
            label: 'Сбросить карту (+1 жетон) или ФЛЮП (нанести урон)?',
          },
        ],
        mechanic: 'frenzied_bakery_choice_step',
        text: 'Выбери: сбросить карту за жетон урона (без флюпа) или ФЛЮП.',
      },
    });
    return;
  }
  frenziedBakeryDoFloop(draft, ctx, source);
};

function frenziedBakeryDoFloop(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst) return;
  inst.flipped = true;
  const sZone = sourceZone(draft, source);
  if (sZone === null || inst.damage <= 0) return;
  const opp = opponentZoneFor(draft, source.player, sZone);
  const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
  if (oppC) dealToCreature(draft, ctx, oppC, inst.damage, source.instanceId);
}

export const frenziedBakeryChoiceStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option' || !source.instanceId) return;
  if (opt.option === 'bake') {
    const bakedKey = `frenzied_bakery_baked:${source.instanceId}`;
    draft.turnCounters[bakedKey] = 1;
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Неистовая пекарня',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (+1 жетон урона на пекарню)' }],
        mechanic: 'frenzied_bakery_bake_step',
        text: 'Сбрось 1 карту с руки.',
      },
    });
    return;
  }
  frenziedBakeryDoFloop(draft, ctx, source);
};

export const frenziedBakeryBakeStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card' || !source.instanceId) return;
  discardCardFromHand(draft, ctx, source.player, pick.instanceId);
  const inst = draft.instances[source.instanceId];
  if (inst && inst.location === 'field') inst.damage += 1;
};

/** Призрачная лавина (prizrachnaya-lavina-7f71382). */
export const ghostlyAvalancheEffect: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 2, source.instanceId);
  } else {
    for (const opp of opponentsOf(draft, source.player)) dealToPlayer(draft, ctx, opp, 2, source.instanceId);
  }
};

/** Благо призрачное (blago-prizrachnoe-92c8450). */
export const ghostlyBlessingActive: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
};

/** Гран При (grand-prix-9bffff8): Один раз за ход ты можешь вернуть на руку одно из существ, разыгранных тобой в этот ход, затем разыграй его бесплатно и нанеси ему 3 урона. */
export const grandPrixReplay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  if (inst.controller !== source.player || inst.location !== 'field') return;
  if (!inst.enteredThisTurn && inst.playedTurn !== draft.turn) return;
  bounceToHand(draft, ctx, inst.id);
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: inst.id,
    cardId: inst.cardId,
    abilityIndex: 0,
    syntheticTitle: 'Гран При',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_landscape', label: 'Выбери землю для повторного розыгрыша (получит 3 урона)' }],
      mechanic: 'grand_prix_place_step',
      params: { targetInstId: inst.id },
      text: 'Разыграй существо бесплатно и нанеси ему 3 урона.',
    },
  });
};

export const grandPrixPlaceStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const instId = params?.targetInstId as string | undefined;
  if (!pick || pick.kind !== 'landscape' || !instId) return;
  const ok = placeInstanceFreeOnZone(draft, ctx, pick.player, instId, pick.zone);
  if (ok) dealToCreature(draft, ctx, instId, 3, null);
};

/** Домашнее Поле (home-field-24e49f7). */
export const homeFieldCoinflipReroll: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Медоед (megoeg-7cc1628): Когда медоед входит в игру, если ты контролируешь 3 других радужных существа, положи 4 ⚔ на медоеда. +1 к защите за каждый ⚔ на медоеде. */
export const honeyBadgerBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const p = player(draft, source.player);
  let otherRainbows = 0;
  for (const z of p.zones) {
    if (!z.creature || z.creature === source.instanceId) continue;
    const cid = z.creature;
    const card = ctx.catalog.getCard(draft.instances[cid]!.cardId);
    if (card?.landType === 'rainbow' || countsAsTypes(draft, ctx, cid).includes('rainbow')) {
      otherRainbows++;
    }
  }
  if (otherRainbows >= 3) addBonus(draft, ctx, source.instanceId, 4, 0);
};

export const honeyBadgerDefAura: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Жаркоголовый (hot-head-5e9eed4): пассивный модификатор стоимости в modifiers.ts. */
export const hotHeadCostReduction: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Жа роскорп (hot-scorpion-30144ec): ФЛЮП >>> Подожги жа роскорпа. Ты можешь разыграть бесплатно с руки заклинание за 1 действие. */
export const hotScorpionFreeSpell: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (source.instanceId && draft.instances[source.instanceId]?.location === 'field') {
    burnCreature(draft, ctx, source.instanceId, 1, source.player);
  }
  const p = player(draft, source.player);
  const hasCost1Spell = p.hand.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return Boolean(c && c.type === 'spell' && c.cost === 1);
  });
  if (!hasCost1Spell) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Жа роскорп',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'own_hand_card',
          filter: { cardType: 'spell', exactCost: 1 },
          label: 'Разыграть бесплатно заклинание за 1 действие с руки?',
        },
      ],
      mechanic: 'play_hand_card_free_step',
      params: { title: 'Жа роскорп' },
      text: 'Ты можешь разыграть бесплатно с руки заклинание за 1 действие.',
    },
  });
};

/** Вой (voy-0a307f8). */
export const howlSelfBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  }
};

/** Воющий Бродяга (howling-wanderer-1ab2afe): пассивная аура в modifiers.ts. */
export const howlingWandererHeroTokens: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Призрак хижины (prizrak-khizhiny-29b553d): Когда существо входит в эту зону, тот, кто его контролирует, сбрасывает 1 карту. Если он это делает, то берёт 1 карту. */
export const hutGhostEnterCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const targetPid = payload?.player;
  if (!targetPid) return;
  const tp = draft.players[targetPid];
  if (!tp || tp.eliminated || tp.hand.length === 0) return;
  ctx.frame.queue.push({
    player: targetPid,
    beneficiary: targetPid,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Призрак хижины',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (возьмёшь 1)' }],
      effect: [
        { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        { op: 'draw_cards', count: 1 },
      ],
      text: 'Сбрось 1 карту, затем возьми 1 карту.',
    },
  });
};

/** Совместное Решение (sovmestnoe-reshenie-1697cbb): подсистема голосований относится к Wave 3. */
export const jointDecisionVoteTie: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  void draft; void ctx; void source; void choices;
};

/** Защитник королевства (kingdom-defender-b49d559): Уничтожь защитника королевства >>> Отмени действие проклятия. */
export const kingdomDefenderCancelCurse: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const ownCreatureIds = new Set<string>();
  for (const z of p.zones) {
    if (z.creature) {
      ownCreatureIds.add(z.creature);
      const cInst = draft.instances[z.creature]!;
      if (cInst.attached && cInst.attached.length > 0) {
        const keep: string[] = [];
        for (const attId of cInst.attached) {
          const attInst = draft.instances[attId];
          if (attInst && attInst.owner !== source.player) {
            sendCardToOwnerDiscard(draft, attId);
          } else {
            keep.push(attId);
          }
        }
        cInst.attached = keep;
      }
    }
  }
  draft.spellBansActive = draft.spellBansActive.filter((b) => b.player !== source.player);
  draft.spellBansArmed = draft.spellBansArmed.filter((pid) => pid !== source.player);
  if ((p.nextTurnActionDelta ?? 0) < 0) p.nextTurnActionDelta = 0;
  draft.turnBuffs = draft.turnBuffs.filter((b) => !(ownCreatureIds.has(b.instanceId) && b.amount < 0));
  draft.turnModifiers = draft.turnModifiers.filter((m) => {
    const mInst = draft.instances[m.instanceId];
    return !mInst || mInst.controller === source.player;
  });
};

/** Рыцарский броненосец (knightly-armadillo-1b0c2b3): Когда рыцарский броненосец заменяет существо, разыграй верхнюю карту твоей колоды бесплатно. */
export const knightlyArmadilloReplacePlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const topId = p.deck.shift()!;
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [draft.instances[topId]!.cardId] });
  queueFreePlayCard(draft, ctx, source.player, topId, { title: 'Рыцарский броненосец' });
};

/** Крутетская тасовка (krutetskaya-tasovka-1fa3baa): Выбери букву. Раскрой 3 карты твоей колоды. Возьми все карты на руку, имена которых начинаются с выбранной буквы, и сбрось остальные. */
export const krutetskayaTasovkaPick: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const letterPick = choices?.[0];
  const letter = letterPick && letterPick.kind === 'option' ? letterPick.option.trim().toLowerCase() : '';
  const p = player(draft, source.player);
  const count = Math.min(3, p.deck.length);
  if (count === 0) return;
  const revealed = p.deck.splice(0, count);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: revealed.map((id) => draft.instances[id]!.cardId) });
  for (const id of revealed) {
    const inst = draft.instances[id]!;
    const card = ctx.catalog.getCard(inst.cardId);
    if (letter && card && card.name.trim().toLowerCase().startsWith(letter)) {
      inst.location = 'hand';
      p.hand.push(id);
      emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    } else {
      inst.location = 'discard';
      p.discard.push(id);
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: id, cardId: inst.cardId, from: 'deck' });
      noteDiscard(draft, ctx, source.player, { instanceId: id, cardId: inst.cardId, from: 'deck' });
    }
  }
};

/** Лоббист (lobbyist-0c0b9f6): подсистема голосований относится к Wave 3. */
export const lobbyistVoteBoost: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Грязепирожные Зомби (mudcake-zombies-f458783): Когда грязепирожные зомби входят в игру, каждый игрок сбрасывает 1 карту, затем берёт 1 карту. */
export const mudcakeZombiesCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    if (draft.players[pid]!.hand.length > 0) {
      ctx.frame.queue.push({
        player: pid,
        beneficiary: pid,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Грязепирожные Зомби',
        syntheticAbility: {
          kind: 'passive',
          targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (затем возьмёшь 1)' }],
          effect: [
            { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
            { op: 'draw_cards', count: 1 },
          ],
          text: 'Сбрось 1 карту, затем возьми 1 карту.',
        },
      });
    } else {
      drawCards(draft, ctx, pid, 1);
    }
  }
};

/** Энергия тусовки (party-energy-514525a): Перемести всех существ под твоим контролем в другую зону. Каждое существо, которое переместилось в другую зону получает +2 к атаке в этот ход. */
export const partyEnergyMoveBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const entries: Array<{ id: string; origZone: number }> = [];
  for (let z = 0; z < p.zones.length; z++) {
    const cid = p.zones[z]?.creature;
    if (cid) entries.push({ id: cid, origZone: z });
  }
  if (entries.length === 0) return;
  const allZones = p.zones.map((_, i) => i);
  queuePartyEnergyNext(draft, ctx, source.player, entries, allZones, []);
};

function queuePartyEnergyNext(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  remaining: Array<{ id: string; origZone: number }>,
  availZones: number[],
  assignments: Array<{ id: string; origZone: number; toZone: number }>,
): void {
  if (remaining.length === 0) {
    const p = player(draft, playerId);
    for (const a of assignments) {
      clearZoneSlot(p.zones[a.origZone]!, 'creature', a.id);
    }
    for (const a of assignments) {
      const inst = draft.instances[a.id];
      if (!inst) continue;
      addCreatureToZone(p.zones[a.toZone]!, a.id);
      inst.zone = a.toZone;
      inst.movedThisTurn = true;
      emit(ctx, { type: 'card_moved', player: playerId, instanceId: a.id, fromZone: a.origZone, toZone: a.toZone });
      bumpCounter(draft, 'line_change', playerId);
      enqueueTrigger(draft, ctx, 'on_line_change', { player: playerId, instanceId: a.id, zone: a.toZone });
      addTurnBuff(draft, a.id, 'attack', 2);
    }
    return;
  }
  const [cur, ...rest] = remaining;
  const validZones = availZones.filter((z) => {
    if (z === cur!.origZone) return false;
    return canDerange(
      rest.map((r) => r.origZone),
      availZones.filter((az) => az !== z),
      0,
    );
  });
  if (validZones.length === 1) {
    const chosen = validZones[0]!;
    queuePartyEnergyNext(
      draft,
      ctx,
      playerId,
      rest,
      availZones.filter((z) => z !== chosen),
      [...assignments, { id: cur!.id, origZone: cur!.origZone, toZone: chosen }],
    );
    return;
  }
  const card = ctx.catalog.getCard(draft.instances[cur!.id]!.cardId);
  ctx.frame.queue.push({
    player: playerId,
    beneficiary: playerId,
    instanceId: cur!.id,
    cardId: cur!.id,
    abilityIndex: 0,
    syntheticTitle: 'Энергия тусовки',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: validZones.map((z) => String(z + 1)),
          label: `Куда переместить «${card?.name ?? 'существо'}» (из зоны ${cur!.origZone + 1})?`,
        },
      ],
      mechanic: 'party_energy_move_step',
      params: { cur, rest, availZones, assignments },
      text: 'Выбери новую зону для существа.',
    },
  });
}

export const partyEnergyMoveStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option' || !params) return;
  const chosenZone = Number(opt.option) - 1;
  const cur = params.cur as { id: string; origZone: number };
  const rest = params.rest as Array<{ id: string; origZone: number }>;
  const availZones = params.availZones as number[];
  const assignments = params.assignments as Array<{ id: string; origZone: number; toZone: number }>;
  queuePartyEnergyNext(
    draft,
    ctx,
    source.player,
    rest,
    availZones.filter((z) => z !== chosenZone),
    [...assignments, { id: cur.id, origZone: cur.origZone, toZone: chosenZone }],
  );
};

/** Остров тусовок (party-island-0b62456): ФЛЮП >>> Перемести существо с этой зоны в пустую. Ты можешь переместить другое существо под твоим контролем в эту зону. */
export const partyIslandShift: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = player(draft, source.player);
  const creatureId = p.zones[sZone]?.creature;
  if (!creatureId) return;
  const hasEmpty = p.zones.some((z) => !z.creature);
  if (!hasEmpty) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Остров тусовок',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_landscape', filter: { empty: true }, label: 'Выбери пустую зону для существа' }],
      mechanic: 'party_island_move_out_step',
      params: { creatureId, originZone: sZone },
      text: 'Перемести существо из этой зоны в пустую.',
    },
  });
};

export const partyIslandMoveOutStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const creatureId = params?.creatureId as string | undefined;
  const originZone = params?.originZone as number | undefined;
  if (!pick || pick.kind !== 'landscape' || !creatureId || originZone === undefined) return;
  const p = player(draft, source.player);
  const inst = draft.instances[creatureId];
  if (!inst || p.zones[pick.zone]?.creature) return;
  moveZoneCreature(p.zones[originZone]!, p.zones[pick.zone]!, creatureId);
  inst.zone = pick.zone;
  inst.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: creatureId, fromZone: originZone, toZone: pick.zone });
  bumpCounter(draft, 'line_change', source.player);
  enqueueTrigger(draft, ctx, 'on_line_change', { player: source.player, instanceId: creatureId, zone: pick.zone });

  const hasOther = p.zones.some((z) => z.creature && z.creature !== creatureId);
  if (hasOther) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Остров тусовок',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'own_creature', filter: { excludeIds: [creatureId] }, label: 'Переместить другое существо в освободившуюся зону?' }],
        mechanic: 'party_island_move_in_step',
        params: { targetZone: originZone },
        text: 'Можешь переместить другое своё существо в эту зону.',
      },
    });
  }
};

export const partyIslandMoveInStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetZone = params?.targetZone as number | undefined;
  if (!pick || pick.kind !== 'creature' || targetZone === undefined) return;
  const p = player(draft, source.player);
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.zone === null || p.zones[targetZone]?.creature) return;
  const fromZ = inst.zone;
  moveZoneCreature(p.zones[fromZ]!, p.zones[targetZone]!, inst.id);
  inst.zone = targetZone;
  inst.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: inst.id, fromZone: fromZ, toZone: targetZone });
  bumpCounter(draft, 'line_change', source.player);
  enqueueTrigger(draft, ctx, 'on_line_change', { player: source.player, instanceId: inst.id, zone: targetZone });
};

/** Легион фантомов (legion-fantomov-89f5327). */
export const phantomLegionBounce: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') bounceToHand(draft, ctx, pick.instanceId);
};

/** Полированный броненосец (polished-armadillo-d7d9c57): пассивный модификатор стоимости в modifiers.ts. */
export const polishedArmadilloGrokhotDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** ПропаКрок (propagator-067f7ec): Когда ПропаКрок входит в игру, назови карту. Раскрой верхнюю карту твоей колоды. Если это названная карта, сбрось её и получи 2 действия. */
export const propagatorGuessActions: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const namedCard = ctx.catalog.getCard(draft.instances[pick.instanceId]?.cardId ?? '');
  const p = player(draft, source.player);
  if (!namedCard || p.deck.length === 0) return;
  const topId = p.deck[0]!;
  const topCard = ctx.catalog.getCard(draft.instances[topId]?.cardId ?? '');
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [draft.instances[topId]!.cardId] });
  if (topCard && topCard.name === namedCard.name) {
    discardTopDeck(draft, ctx, source.player, 1);
    p.actions += 2;
  }
};

/** Тыкволист хранитель (tykvolist-khranitel-4f96c3a): пассивная аура/скидка в modifiers.ts. */
export const pumpkinLeafGuardian: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Тыкворот (tykvorot-9d152be): пассивная аура в modifiers.ts. */
export const pumpkinMouthDefAura: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Тыквенный скипетр (tykvennyy-skipetr-b2db0f3). */
export const pumpkinScepterDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  for (let i = 0; i < 2; i++) {
    draft.discounts.push({
      player: source.player,
      nameContains: 'тыкв',
      amount: -1,
      grantedOnTurn: draft.turn,
    });
  }
};

/** Узы чистой любви (pure-love-bonds-e4c8c79): Когда ты разыгрываешь заклинание, сними 1 урон с дружественных существ в этой зоне. Если у тебя нет существ в этой зоне, выбранный игрок восстанавливает 1 жизнь. */
export const pureLoveBondsSpellReact: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  const ownCreature = sZone !== null ? draft.players[source.player]?.zones[sZone]?.creature : null;
  if (ownCreature) {
    healCreature(draft, ctx, ownCreature, 1);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Узы чистой любви',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'any_player', label: 'Выбери игрока, который восстановит 1 жизнь' }],
      effect: { op: 'heal', target: { kind: 'choice', index: 0 }, amount: 1 },
      text: 'Выбранный игрок восстанавливает 1 жизнь.',
    },
  });
};

/** Контролёр качества (kontrolyor-kachestva-6d58e86): Когда контролёр качества выходит из игры, замешай его в исследовательские заметки. */
export const qualityControllerShuffle: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst) return;
  const ownerId = inst.owner ?? source.player;
  const ownerP = draft.players[ownerId];
  if (!ownerP) return;
  ownerP.discard = ownerP.discard.filter((id) => id !== source.instanceId);
  if (!ownerP.researchNotes) ownerP.researchNotes = [];
  if (!ownerP.researchNotes.includes(source.instanceId)) {
    ownerP.researchNotes.push(source.instanceId);
  }
  for (let i = ownerP.researchNotes.length - 1; i > 0; i--) {
    const j = Math.floor(rngNext(draft.rng) * (i + 1));
    const tmp = ownerP.researchNotes[i]!;
    ownerP.researchNotes[i] = ownerP.researchNotes[j]!;
    ownerP.researchNotes[j] = tmp;
  }
};

/** Тихий преображенский (quiet-scholar-d26b211): пассивный модификатор стоимости в modifiers.ts. */
export const quietScholarSecondSpellDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Освежающие апартаменты (refreshing-apartments-84c8f09): пассивная аура в modifiers.ts. */
export const refreshingApartmentsBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Знатоки эстафеты (relay-runners-122001a): В конце хода, если ты разыграл 2 или более не равнинных существ в этот ход, возьми 1 карту. */
export const relayRunnersEndTurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const count = draft.turnPlayedCardIds.filter((cid) => {
    const c = ctx.catalog.getCard(cid);
    return c && c.type === 'creature' && c.landType !== 'blue';
  }).length;
  if (count >= 2) drawCards(draft, ctx, source.player, 1);
};

/** Склянка возмездия (retribution-vial-8717ba3): Перемести весь урон с одного существа под твоим контролем на выбранное существо под контролем соперника. Верни существо под твоим контролем на руку. */
export const retributionVialTransfer: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const ownPick = choices?.[0];
  const oppPick = choices?.[1];
  if (!ownPick || ownPick.kind !== 'creature') return;
  const ownInst = draft.instances[ownPick.instanceId];
  if (!ownInst || ownInst.location !== 'field') return;
  const dmg = ownInst.damage;
  ownInst.damage = 0;
  if (dmg > 0 && oppPick && oppPick.kind === 'creature') {
    dealToCreature(draft, ctx, oppPick.instanceId, dmg, source.instanceId);
  }
  bounceToHand(draft, ctx, ownPick.instanceId);
};

/** Почитаемый кукугоблин (revered-corn-goblin-f78ff28): Поглощение. ФЛЮП >>> Убери 1 или 2 жетона (кроме урона) с выбранного существа. Затем положи столько же урона на выбранное существо. */
export const reveredCornGoblinConvert: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const tokenPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  if (!tokenPick || tokenPick.removals.length === 0) return;
  let totalRemoved = 0;
  for (const r of tokenPick.removals) {
    if (r.kind !== 'creature' || !r.instanceId) continue;
    const inst = draft.instances[r.instanceId];
    if (!inst) continue;
    const take = Math.max(0, r.count);
    if (r.token === 'burn') {
      const n = Math.min(inst.burnTokens ?? 0, take);
      inst.burnTokens = (inst.burnTokens ?? 0) - n;
      totalRemoved += n;
      emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: inst.burnTokens });
    } else if (r.token === 'shield') {
      const n = Math.min(inst.shield, take);
      inst.shield -= n;
      totalRemoved += n;
      emit(ctx, { type: 'shield_changed', instanceId: inst.id, cardId: inst.cardId, shield: inst.shield });
    } else if (r.token === 'attack_token') {
      const n = Math.min(Math.max(0, inst.bonusAttack), take);
      inst.bonusAttack -= n;
      totalRemoved += n;
      emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
    } else if (r.token === 'defense_token') {
      const n = Math.min(Math.max(0, inst.bonusDefense), take);
      inst.bonusDefense -= n;
      totalRemoved += n;
      emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
    }
  }
  const creatureChoices = choices?.filter((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature') ?? [];
  const dmgTarget = creatureChoices[1] ?? creatureChoices[0];
  if (totalRemoved > 0 && dmgTarget) {
    dealToCreature(draft, ctx, dmgTarget.instanceId, totalRemoved, source.instanceId);
  }
};

/** Проточные волны (rushing-waves-c19f5fd): Уничтожь всех существ в зоне. Начиная с тебя, каждый игрок может положить существо с руки на свою землю в этой зоне. */
export const rushingWavesWipeAndDrop: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const landPick = choices?.[0];
  if (!landPick || landPick.kind !== 'landscape') return;
  const laneSides: Array<{ player: PlayerId; zone: number }> = [{ player: landPick.player, zone: landPick.zone }];
  const opp = opponentZoneFor(draft, landPick.player, landPick.zone);
  if (opp) laneSides.push(opp);

  for (const side of laneSides) {
    const cid = draft.players[side.player]?.zones[side.zone]?.creature;
    if (cid) destroyInstanceWithTriggers(draft, ctx, cid);
  }

  const ordered = [...laneSides].sort((a, b) => {
    if (a.player === source.player) return -1;
    if (b.player === source.player) return 1;
    return 0;
  });
  for (const side of ordered) {
    const sp = draft.players[side.player];
    if (!sp || sp.eliminated) continue;
    const hasCreature = sp.hand.some((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'creature');
    if (!hasCreature) continue;
    ctx.frame.queue.push({
      player: side.player,
      beneficiary: side.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Проточные волны',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          {
            kind: 'own_hand_card',
            filter: { cardType: 'creature' },
            label: `Положить существо с руки на зону ${side.zone + 1}?`,
          },
        ],
        mechanic: 'rushing_waves_drop_step',
        params: { targetPlayer: side.player, targetZone: side.zone },
        text: 'Можешь положить существо с руки на свою землю в этой зоне.',
      },
    });
  }
};

export const rushingWavesDropStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPlayer = (params?.targetPlayer as PlayerId | undefined) ?? source.player;
  const targetZone = params?.targetZone as number | undefined;
  if (!pick || pick.kind !== 'card' || targetZone === undefined) return;
  if (draft.players[targetPlayer]?.zones[targetZone]?.creature) return;
  placeInstanceFreeOnZone(draft, ctx, targetPlayer, pick.instanceId, targetZone);
};

/** Призмажук воин (sandworm-warrior-0d6a6d3): пассивная аура в modifiers.ts. */
export const sandwormWarriorNonSandBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Острый ум (sharp-mind-f632338): Положи ⚔ на выбранное существо. Положи еще ⚔ за каждую другую карту на твоей руке. */
export const sharpMindBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const otherHandCount = player(draft, source.player).hand.filter((id) => id !== source.instanceId).length;
  addBonus(draft, ctx, pick.instanceId, 1 + otherHandCount, 0);
};

/** Зелье сдвига (shift-potion-fd143cd): Верни в подготовленное положение строение под твоим контролем. Ты можешь переместить его на пустую дружественную землю. */
export const shiftPotionBuilding: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  inst.flipped = false;
  if (inst.slot !== 'building' || inst.zone === null) return;
  const p = draft.players[inst.controller]!;
  const emptyZones = p.zones
    .map((z, i) => (i !== inst.zone && zoneBuildings(z).length === 0 ? i : -1))
    .filter((i) => i >= 0);
  if (emptyZones.length === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: inst.id,
    cardId: inst.cardId,
    abilityIndex: 0,
    syntheticTitle: 'Зелье сдвига',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'choose_option',
          options: emptyZones.map((z) => String(z + 1)),
          label: 'Переместить строение на пустую дружественную землю?',
        },
      ],
      mechanic: 'shift_potion_move_step',
      params: { buildingId: inst.id },
      text: 'Можешь переместить строение на пустую дружественную землю.',
    },
  });
};

export const shiftPotionMoveStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  const buildingId = params?.buildingId as string | undefined;
  if (!opt || opt.kind !== 'option' || !buildingId) return;
  const dest = Number(opt.option) - 1;
  const inst = draft.instances[buildingId];
  if (!inst || inst.slot !== 'building' || inst.zone === null) return;
  const p = draft.players[inst.controller]!;
  if (dest < 0 || dest >= p.zones.length || zoneBuildings(p.zones[dest]!).length > 0) return;
  const fromZ = inst.zone;
  clearZoneSlot(p.zones[fromZ]!, 'building', inst.id);
  addBuildingToZone(p.zones[dest]!, inst.id);
  inst.zone = dest;
  inst.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: fromZ, toZone: dest });
};

/** Башня небесного погребения (sky-burial-tower-0d9104a): ФЛЮП >>> Если у любого соперника не больше 1 карты на руке, получи 1 действие. */
export const skyBurialTowerGainAction: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  if (opponentsOf(draft, source.player).some((oid) => draft.players[oid]!.hand.length <= 1)) {
    player(draft, source.player).actions += 1;
  }
};

/** Грязекагинава свободы (sludge-of-liberty-1ebc4b2): пассивный модификатор стоимости в modifiers.ts. */
export const sludgeOfLibertyDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Скорочтение (speed-reading-3d89687): Возьми 2 карты, затем сбрось 2 карты. Если ты сбросил равнинное заклинание, ты можешь повторить этот эффект 1 раз. */
export const speedReadingRepeat: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  drawCards(draft, ctx, source.player, 2);
  const canRepeat = params?.canRepeat !== false;
  const p = player(draft, source.player);
  const toDiscard = Math.min(2, p.hand.length);
  if (toDiscard === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Скорочтение',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_hand_card', label: `Сбрось карту (1 из ${toDiscard})` }],
      mechanic: 'speed_reading_discard_step',
      params: { remaining: toDiscard, discardedBlueSpell: false, canRepeat },
      text: 'Сбрось 2 карты.',
    },
  });
};

export const speedReadingDiscardStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const card = ctx.catalog.getCard(draft.instances[pick.instanceId]?.cardId ?? '');
  const wasBlueSpell = Boolean(card && card.type === 'spell' && card.landType === 'blue');
  discardCardFromHand(draft, ctx, source.player, pick.instanceId);
  const remaining = Math.max(0, Number(params?.remaining ?? 1) - 1);
  const discardedBlueSpell = Boolean(params?.discardedBlueSpell) || wasBlueSpell;
  const canRepeat = Boolean(params?.canRepeat);
  const p = player(draft, source.player);
  if (remaining > 0 && p.hand.length > 0) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Скорочтение',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось ещё 1 карту' }],
        mechanic: 'speed_reading_discard_step',
        params: { remaining, discardedBlueSpell, canRepeat },
        text: 'Сбрось ещё 1 карту.',
      },
    });
    return;
  }
  if (canRepeat && discardedBlueSpell) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Скорочтение',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'choose_option', options: ['repeat'], label: 'Повторить Скорочтение (взять 2 и сбросить 2)?' }],
        mechanic: 'speed_reading_repeat_step',
        text: 'Сброшено равнинное заклинание: можешь повторить эффект 1 раз.',
      },
    });
  }
};

export const speedReadingRepeatStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  speedReadingRepeat(draft, ctx, source, { canRepeat: false }, undefined, undefined, source.player);
};

/** Жгучий дворец (spicy-palace-07561d0): пассивная аура в modifiers.ts. */
export const spicyPalaceLaneBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Стебельковый шееглаз (stalk-sheeglaz-5db32bd): Когда стебельковый шееглаз входит в игру, каждое существо в игре с «шееглаз» в названии получает +1 к атаке в этот ход за каждое существо с «шееглаз» в названии. */
export const stalkSheeglazBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
): void => {
  const sheeglazIds: string[] = [];
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      if (!z.creature) continue;
      const card = ctx.catalog.getCard(draft.instances[z.creature]!.cardId);
      if (card && card.name.toLowerCase().includes('шееглаз')) {
        sheeglazIds.push(z.creature);
      }
    }
  }
  const bonus = sheeglazIds.length;
  if (bonus <= 0) return;
  for (const id of sheeglazIds) {
    addTurnBuff(draft, id, 'attack', bonus);
  }
};

/** Болотное безумие (swamp-madness-3c599c2): Нанеси 4 урона существу под контролем соперника или игроку. Сними 4 урона с выбранного дружественного существа или выбранный игрок восстанавливает 4 жизни. Выбранный соперник сбрасывает 1 карту. Возьми 1 карту. */
export const swampMadnessAllInOne: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const dmgPick = choices?.[0];
  if (dmgPick?.kind === 'creature') dealToCreature(draft, ctx, dmgPick.instanceId, 4, source.instanceId);
  else if (dmgPick?.kind === 'player') dealToPlayer(draft, ctx, dmgPick.playerId, 4, source.instanceId);

  const healPick = choices?.[1];
  if (healPick?.kind === 'creature') healCreature(draft, ctx, healPick.instanceId, 4);
  else if (healPick?.kind === 'player') healPlayer(draft, ctx, healPick.playerId, 4);

  const oppPick = choices?.[2];
  if (oppPick?.kind === 'player' && draft.players[oppPick.playerId]?.hand.length) {
    ctx.frame.queue.push({
      player: oppPick.playerId,
      beneficiary: oppPick.playerId,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Болотное безумие',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Выбранный соперник сбрасывает 1 карту.',
      },
    });
  }
  drawCards(draft, ctx, source.player, 1);
};

/** Потрёпаный лавинопард (tattered-avalanche-leopard-23ba0c3): ФЛЮП >>> Каждый игрок берёт и сбрасывает карту за каждую землю с жетоном мороза. Заморозь землю под контролем соперника. */
export const tatteredLeopardCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const landPick = choices?.[0];
  let iceLands = 0;
  for (const pid of alivePlayerIds(draft)) {
    for (const l of draft.players[pid]!.lands) {
      if (l.iceTokens > 0) iceLands++;
    }
  }
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  if (iceLands > 0) {
    for (const pid of rotated) {
      drawCards(draft, ctx, pid, iceLands);
      const discCount = Math.min(iceLands, draft.players[pid]!.hand.length);
      for (let i = 0; i < discCount; i++) {
        ctx.frame.queue.push({
          player: pid,
          beneficiary: pid,
          instanceId: source.instanceId,
          cardId: null,
          abilityIndex: 0,
          syntheticTitle: 'Потрёпаный лавинопард',
          syntheticAbility: {
            kind: 'passive',
            targets: [{ kind: 'own_hand_card', label: `Сбрось карту (${i + 1} из ${discCount})` }],
            effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
            text: 'Сбрось карту за каждую землю с жетоном мороза.',
          },
        });
      }
    }
  }
  if (landPick && landPick.kind === 'landscape') {
    freezeLand(draft, ctx, landPick.player, landPick.zone);
  }
};

/** Тектоническая тихоходка (tectonic-tardigrade-9bc4de4): защита от урона существ соперника обрабатывается в damage.ts. */
export const tectonicTardigradeImmunity: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Амулет гибели титанов (amulet-gibeli-titanov-2585a93): Уничтожь выбранное существо и потеряй жизни, равные его атаке. */
export const titanAmuletDestroy: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const atk = Math.max(0, computeEff(draft, ctx, pick.instanceId).attack);
  destroyInstanceWithTriggers(draft, ctx, pick.instanceId);
  if (atk > 0) {
    const nextLives = currentLives(draft, source.player) - atk;
    setLives(draft, source.player, nextLives);
    emit(ctx, { type: 'lives_changed', player: source.player, delta: -atk, lives: nextLives });
    enqueueTrigger(draft, ctx, 'on_lives_changed', { player: source.player, amount: -atk });
  }
};

/** Инструменты торговли (tools-of-the-trade-ec57b30): Каждое существо под твоим контролем получает +1 к атаке в этом ходу. За каждое уничтоженное существо под контролем соперника в этом ходу, ты восстанавливаешь 2 жизни. */
export const toolsOfTheTradeEffect: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  for (const z of p.zones) {
    if (z.creature) addTurnBuff(draft, z.creature, 'attack', 1);
  }
  const deadOpps = opponentsOf(draft, source.player).reduce(
    (sum, oid) => sum + (draft.turnCounters[`creature_died:${oid}`] ?? 0),
    0,
  );
  if (deadOpps > 0) healPlayer(draft, ctx, source.player, deadOpps * 2);
};

export const toolsOfTheTradeOnKill: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  healPlayer(draft, ctx, source.player, 2);
};

/** Остров Черепа Вампира (ostrov-cherepa-vampira-6fb18a6). */
export const vampireSkullIslandSummon: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = player(draft, source.player);
  const existing = p.zones[sZone]?.creature;
  if (!existing) return;
  draft.instances[existing]!.absorbThisTurn = true;
  const revealed: string[] = [];
  let found: string | null = null;
  while (p.deck.length > 0) {
    const topId = p.deck.shift()!;
    revealed.push(topId);
    if (ctx.catalog.getCard(draft.instances[topId]!.cardId)?.type === 'creature') {
      found = topId;
      break;
    }
  }
  if (revealed.length > 0) {
    emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: revealed.map((id) => draft.instances[id]!.cardId) });
  }
  for (const id of revealed) {
    if (id !== found) p.deck.push(id);
  }
  for (let i = p.deck.length - 1; i > 0; i--) {
    const j = Math.floor(rngNext(draft.rng) * (i + 1));
    const tmp = p.deck[i]!;
    p.deck[i] = p.deck[j]!;
    p.deck[j] = tmp;
  }
  if (found) placeInstanceFreeOnZone(draft, ctx, source.player, found, sZone);
};

/** Вампирская жадность (vampirskaya-zhadnost-4bab33d). */
export const vampiricGreedBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const x = Math.max(0, computeEff(draft, ctx, pick.instanceId).attack);
  if (x <= 0) return;
  dealToCreature(draft, ctx, pick.instanceId, x, source.instanceId);
  for (const z of player(draft, source.player).zones) {
    if (z.creature) addTurnBuff(draft, z.creature, 'attack', x);
  }
};

/** Бродячая мастерская (wandering-workshop-0d71757): ФЛЮП >>> Положи ⚔ на существо в этой зоне. Затем перемести бродячую мастерскую в соседнюю пустую зону. */
export const wanderingWorkshopBuffMove: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const sZone = sourceZone(draft, source);
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 1, 0);
  } else if (sZone !== null) {
    const ownC = draft.players[source.player]?.zones[sZone]?.creature;
    const opp = opponentZoneFor(draft, source.player, sZone);
    const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
    if (ownC && !oppC) addBonus(draft, ctx, ownC, 1, 0);
    else if (oppC && !ownC) addBonus(draft, ctx, oppC, 1, 0);
    else if (ownC && oppC) {
      addBonus(draft, ctx, ownC, 1, 0);
    }
  }
  const wsId = source.instanceId;
  if (!wsId || sZone === null) return;
  const ws = draft.instances[wsId];
  if (!ws || ws.slot !== 'building' || ws.zone === null) return;
  const p = draft.players[ws.controller]!;
  const adjEmpty = [ws.zone - 1, ws.zone + 1].filter(
    (dz) => dz >= 0 && dz < p.zones.length && zoneBuildings(p.zones[dz]!).length === 0,
  );
  if (adjEmpty.length === 1) {
    const dz = adjEmpty[0]!;
    const fromZ = ws.zone;
    clearZoneSlot(p.zones[fromZ]!, 'building', ws.id);
    addBuildingToZone(p.zones[dz]!, ws.id);
    ws.zone = dz;
    ws.movedThisTurn = true;
    emit(ctx, { type: 'card_moved', player: ws.controller, instanceId: ws.id, fromZone: fromZ, toZone: dz });
  } else if (adjEmpty.length > 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: ws.id,
      cardId: ws.cardId,
      abilityIndex: 0,
      syntheticTitle: 'Бродячая мастерская',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: adjEmpty.map((z) => String(z + 1)),
            label: 'В какую соседнюю пустую зону переместить Бродячую мастерскую?',
          },
        ],
        mechanic: 'wandering_workshop_move_step',
        text: 'Выбери соседнюю пустую зону.',
      },
    });
  }
};

export const wanderingWorkshopMoveStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option' || !source.instanceId) return;
  const ws = draft.instances[source.instanceId];
  if (!ws || ws.slot !== 'building' || ws.zone === null) return;
  const dz = Number(opt.option) - 1;
  const p = draft.players[ws.controller]!;
  if (dz < 0 || dz >= p.zones.length || zoneBuildings(p.zones[dz]!).length > 0) return;
  const fromZ = ws.zone;
  clearZoneSlot(p.zones[fromZ]!, 'building', ws.id);
  addBuildingToZone(p.zones[dz]!, ws.id);
  ws.zone = dz;
  ws.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: ws.controller, instanceId: ws.id, fromZone: fromZ, toZone: dz });
};

/** Прихоти судьбы (whims-of-fate-069a47a): Подкинь монету. Если тебе выпал орёл, уничтожь выбранное существо под твоим контролем. Если тебе выпала решка, разыграй существо из твоего сброса на пустую землю под твоим контролем. */
export const whimsOfFateCoinflip: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const result = flipCoin(draft, ctx, source.player, 'tails');
  if (result === 'heads') {
    if (p.zones.some((z) => Boolean(z.creature))) {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Прихоти судьбы (орёл)',
        syntheticAbility: {
          kind: 'passive',
          targets: [{ kind: 'own_creature', label: 'Уничтожь выбранное своё существо' }],
          effect: { op: 'destroy', target: { kind: 'choice', index: 0 } },
          text: 'Уничтожь выбранное существо под твоим контролем.',
        },
      });
    }
    return;
  }
  const hasEmpty = p.zones.some((z) => !z.creature);
  const hasRevivable = p.discard.some((id) => {
    const inst = draft.instances[id];
    if (!inst || inst.cannotReturnFromDiscard) return false;
    return ctx.catalog.getCard(inst.cardId)?.type === 'creature';
  });
  if (!hasEmpty || !hasRevivable) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Прихоти судьбы (решка)',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        { kind: 'own_discard_card', filter: { cardType: 'creature' }, label: 'Выбери существо из сброса' },
        { kind: 'own_landscape', filter: { empty: true }, label: 'Выбери пустую свою землю' },
      ],
      mechanic: 'whims_of_fate_revive_step',
      text: 'Разыграй существо из сброса на пустую землю под твоим контролем.',
    },
  });
};

export const whimsOfFateReviveStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const cardPick = choices?.[0];
  const landPick = choices?.[1];
  if (!cardPick || cardPick.kind !== 'card' || !landPick || landPick.kind !== 'landscape') return;
  const inst = draft.instances[cardPick.instanceId];
  if (!inst || inst.cannotReturnFromDiscard) return;
  if (draft.players[landPick.player]?.zones[landPick.zone]?.creature) return;
  placeInstanceFreeOnZone(draft, ctx, source.player, cardPick.instanceId, landPick.zone);
};

/** Завещание (will-83e4409): Положи завещание под существо соперника. Если оно будет уничтожено, нанеси сопернику 4 урона. */
export const willDeathCurse: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature' || !source.instanceId) return;
  const target = draft.instances[pick.instanceId];
  const willInst = draft.instances[source.instanceId];
  if (!target || !willInst || target.location !== 'field') return;
  draft.castSpells = draft.castSpells.filter((id) => id !== source.instanceId);
  willInst.location = 'removed';
  willInst.zone = null;
  willInst.slot = null;
  if (!target.attached) target.attached = [];
  target.attached.push(source.instanceId);
};

/** Ветроклятый скиталец (wind-blown-wanderer-b1695c7): ФЛЮП >>> Перемести один любой жетон (кроме урона) с любого существа или земли на другое существо или землю. */
export const windBlownWandererMoveToken: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const tokenPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  if (!tokenPick || tokenPick.removals.length === 0) return;
  const r = tokenPick.removals[0]!;
  let removed = false;
  const tokenKind: TokenKind = r.token;
  let excludeId: string | undefined;

  if (r.kind === 'creature' && r.instanceId) {
    const srcInst = draft.instances[r.instanceId];
    if (!srcInst) return;
    excludeId = srcInst.id;
    if (r.token === 'burn' && (srcInst.burnTokens ?? 0) > 0) {
      srcInst.burnTokens = (srcInst.burnTokens ?? 0) - 1;
      emit(ctx, { type: 'burn_changed', instanceId: srcInst.id, cardId: srcInst.cardId, burnTokens: srcInst.burnTokens });
      removed = true;
    } else if (r.token === 'shield' && srcInst.shield > 0) {
      srcInst.shield -= 1;
      emit(ctx, { type: 'shield_changed', instanceId: srcInst.id, cardId: srcInst.cardId, shield: srcInst.shield });
      removed = true;
    } else if (r.token === 'attack_token' && srcInst.bonusAttack > 0) {
      srcInst.bonusAttack -= 1;
      emit(ctx, { type: 'bonus_changed', instanceId: srcInst.id, cardId: srcInst.cardId, bonusAttack: srcInst.bonusAttack, bonusDefense: srcInst.bonusDefense });
      removed = true;
    } else if (r.token === 'defense_token' && srcInst.bonusDefense > 0) {
      srcInst.bonusDefense -= 1;
      emit(ctx, { type: 'bonus_changed', instanceId: srcInst.id, cardId: srcInst.cardId, bonusAttack: srcInst.bonusAttack, bonusDefense: srcInst.bonusDefense });
      removed = true;
    }
  } else if (r.kind === 'land' && r.playerId && r.zone !== undefined && r.token === 'ice') {
    removed = removeIceToken(draft, ctx, r.playerId, r.zone, 1) > 0;
  } else if (r.kind === 'player' && r.playerId) {
    const tp = draft.players[r.playerId];
    if (tp && r.token === 'ice' && (tp.heroIceTokens ?? 0) > 0) {
      tp.heroIceTokens = (tp.heroIceTokens ?? 0) - 1;
      removed = true;
    } else if (tp && r.token === 'burn' && (tp.burnTokens ?? 0) > 0) {
      tp.burnTokens = (tp.burnTokens ?? 0) - 1;
      emit(ctx, { type: 'burn_changed', player: r.playerId, burnTokens: tp.burnTokens });
      removed = true;
    }
  }

  if (!removed) return;
  if (tokenKind === 'ice') {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Ветроклятый скиталец',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'landscape', label: 'На какую землю перенести жетон мороза?' }],
        mechanic: 'wind_blown_place_token_step',
        params: { tokenKind: 'ice' },
        text: 'Выбери землю для жетона мороза.',
      },
    });
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Ветроклятый скиталец',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'any_creature',
          ...(excludeId ? { filter: { excludeIds: [excludeId] } } : {}),
          label: 'На какое существо перенести жетон?',
        },
      ],
      mechanic: 'wind_blown_place_token_step',
      params: { tokenKind },
      text: 'Выбери существо для переноса жетона.',
    },
  });
};

export const windBlownPlaceTokenStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const tokenKind = params?.tokenKind as TokenKind | undefined;
  const pick = choices?.[0];
  if (!tokenKind || !pick) return;
  if (tokenKind === 'ice' && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
    return;
  }
  if (pick.kind !== 'creature') return;
  if (tokenKind === 'burn') burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  else if (tokenKind === 'shield') addShield(draft, ctx, pick.instanceId, 1);
  else if (tokenKind === 'attack_token') addBonus(draft, ctx, pick.instanceId, 1, 0);
  else if (tokenKind === 'defense_token') addBonus(draft, ctx, pick.instanceId, 0, 1);
};

/** Зимний ткач (winter-weaver-40310f5): ФЛЮП >>> Возьми 1 карту. Каждый игрок у кого на земле жетон мороза сбрасывает 1 карту. */
export const winterWeaverCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
  const targets = alivePlayerIds(draft).filter(
    (pid) => draft.players[pid]!.lands.some((l) => l.iceTokens > 0) && draft.players[pid]!.hand.length > 0,
  );
  for (const pid of targets) {
    ctx.frame.queue.push({
      player: pid,
      beneficiary: pid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Зимний ткач',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (на твоей земле есть жетон мороза)' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Каждый игрок с жетоном мороза на земле сбрасывает 1 карту.',
      },
    });
  }
};

/** Рентгеновское зрение (x-ray-vision-53a683b): До конца хода раскрой верхнюю карту твоей колоды. Ты можешь разыгрывать раскрытые карты. Карты, разыгранные таким способом, стоят на 1 действие больше в этом ходу. */
export const xRayVisionPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const existing = draft.topDeckPlayPlayers ?? [];
  if (!existing.includes(source.player)) {
    draft.topDeckPlayPlayers = [...existing, source.player];
  }
  const revealed = p.deck.slice(0, 1);
  if (revealed.length > 0) {
    emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: revealed.map((id) => draft.instances[id]?.cardId ?? id) });
  }
};
