import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../damage';
import { destroyInstanceWithTriggers } from '../deaths';
import { DomainError } from '../errors';
import { drawCards, discardTopDeck } from '../draw';
import { computeEff } from '../stats';
import { emit, instance, moveZoneCreature, player, addBuildingToZone, addCreatureToZone, clearZoneSlot, swapZoneCreatures, zoneBuildings } from '../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor, teammatesOf } from '../zones';
import type { Ctx } from '../util';
import type { MatchState, PlayerId } from '../types';
import type { EffectSource, MechanicHandler } from './registry';
import type { TargetChoice, TriggerPayload } from './types';
import { enqueueTrigger } from './dispatch';
import { bumpCounter, noteDiscard } from './effects';
import { landFlipProtected } from './modifiers';
import { bounceToHand, burnCreature, burnPlayer, freezeLand, healCreature, removeIceToken } from './primitives';

function sourceZone(draft: Draft<MatchState>, source: EffectSource): number | null {
  return source.instanceId ? (draft.instances[source.instanceId]?.zone ?? null) : null;
}

function healUnit(draft: Draft<MatchState>, ctx: Ctx, instId: string, amount: number): void {
  healCreature(draft, ctx, instId, amount);
}

function maybeOfferPassToPartner(
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  title: string,
): void {
  if (draft.mode !== 'teams' || !source.instanceId) return;
  const mate = teammatesOf(draft, source.player)[0];
  if (!mate || draft.players[mate]?.eliminated) return;
  if (draft.instances[source.instanceId]) {
    _ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: draft.instances[source.instanceId]!.cardId,
      abilityIndex: 0,
      syntheticTitle: title,
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        mechanic: 'pass_spell_to_partner_step',
        params: { spellId: source.instanceId, mateId: mate },
        text: 'Положить это заклинание на руку напарника?',
      },
    });
  }
}

export const passSpellToPartnerStep: MechanicHandler = (draft, _ctx, source, params) => {
  const spellId = params?.spellId as string | undefined;
  const mateId = params?.mateId as PlayerId | undefined;
  if (!spellId || !mateId) return;
  const mate = draft.players[mateId];
  const inst = draft.instances[spellId];
  if (!mate || mate.eliminated || !inst) return;
  draft.castSpells = draft.castSpells.filter((id) => id !== spellId);
  const ownerP = draft.players[source.player];
  if (ownerP) ownerP.discard = ownerP.discard.filter((id) => id !== spellId);
  inst.location = 'hand';
  inst.controller = mateId;
  mate.hand.push(spellId);
};

function moveCreatureToZone(
  draft: Draft<MatchState>,
  ctx: Ctx,
  instId: string,
  destZone: number,
): void {
  const inst = draft.instances[instId];
  if (!inst || inst.location !== 'field' || inst.zone === null) return;
  const ctrlP = draft.players[inst.controller];
  if (!ctrlP || ctrlP.eliminated || destZone < 0 || destZone >= ctrlP.zones.length) return;
  if (ctrlP.zones[destZone]!.creature) return;
  const fromZ = inst.zone;
  moveZoneCreature(ctrlP.zones[fromZ]!, ctrlP.zones[destZone]!, inst.id);
  inst.zone = destZone;
  inst.movedThisTurn = true;
  emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: fromZ, toZone: destZone });
  bumpCounter(draft, 'line_change', inst.controller);
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: inst.id, player: inst.controller, zone: destZone });
}

function queueShiftCreatureAdjacent(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  creatureId: string,
  title: string,
): boolean {
  const inst = draft.instances[creatureId];
  if (!inst || inst.location !== 'field' || inst.zone === null) return false;
  const ctrlP = draft.players[inst.controller];
  if (!ctrlP || ctrlP.eliminated) return false;
  const emptyAdj = [inst.zone - 1, inst.zone + 1].filter(
    (z) => z >= 0 && z < ctrlP.zones.length && !ctrlP.zones[z]!.creature,
  );
  if (emptyAdj.length === 0) return false;
  if (emptyAdj.length === 1) {
    moveCreatureToZone(draft, ctx, creatureId, emptyAdj[0]!);
    return true;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: title,
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: emptyAdj.map((z) => String(z + 1)),
          label: 'На какую соседнюю пустую землю переместить существо?',
        },
      ],
      mechanic: 'shift_creature_to_adjacent_step',
      params: { creatureId },
      text: 'Выбери соседнюю пустую землю.',
    },
  });
  return true;
}

export const shiftCreatureToAdjacentStep: MechanicHandler = (draft, ctx, _source, params, choices) => {
  const creatureId = params?.creatureId as string | undefined;
  const opt = choices?.[0];
  if (!creatureId || !opt || opt.kind !== 'option') return;
  const destZone = Number(opt.option) - 1;
  moveCreatureToZone(draft, ctx, creatureId, destZone);
};

/** Заморозить обе земли на линии (Пурга, Сэндвич с мороженым) */
export const freezeLaneBothLands: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const sZone = sourceZone(draft, source);
  let basePlayer = source.player;
  let baseZone: number | null = sZone;
  if (pick && pick.kind === 'landscape') {
    basePlayer = pick.player;
    baseZone = pick.zone;
  }
  if (baseZone === null) {
    throw new DomainError('invalid_choice', 'freeze_lane_both_lands needs a landscape choice or source lane');
  }
  freezeLand(draft, ctx, basePlayer, baseZone);
  const opp = opponentZoneFor(draft, basePlayer, baseZone);
  if (opp && !draft.players[opp.player]?.eliminated) {
    freezeLand(draft, ctx, opp.player, opp.zone);
  }
};

/** Вулкан (Вулкан lsp_card_39) */
export const volcanoDestroyAndErupt: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') {
    throw new DomainError('invalid_choice', 'volcano needs a building choice');
  }
  const inst = instance(draft, pick.instanceId);
  if (inst.slot !== 'building' || inst.zone === null) {
    throw new DomainError('invalid_choice', 'volcano target must be a building on field');
  }
  const laneZone = inst.zone;
  const buildingCtrl = inst.controller;
  destroyInstanceWithTriggers(draft, ctx, pick.instanceId);

  const ownLane =
    buildingCtrl === source.player
      ? laneZone
      : opponentZoneFor(draft, buildingCtrl, laneZone)?.player === source.player
        ? opponentZoneFor(draft, buildingCtrl, laneZone)!.zone
        : null;

  const laneCreatures: Array<{ key: 'own' | 'opponent'; id: string }> = [];
  if (ownLane !== null) {
    const ownC = draft.players[source.player]?.zones[ownLane]?.creature;
    if (ownC) laneCreatures.push({ key: 'own', id: ownC });
    const opp = opponentZoneFor(draft, source.player, ownLane);
    const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
    if (oppC) laneCreatures.push({ key: 'opponent', id: oppC });
  } else {
    const ctrlC = draft.players[buildingCtrl]?.zones[laneZone]?.creature;
    if (ctrlC) laneCreatures.push({ key: 'opponent', id: ctrlC });
  }

  if (laneCreatures.length === 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Вулкан',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        mechanic: 'volcano_damage_step',
        params: { targetId: laneCreatures[0]!.id },
        text: 'Нанести 3 урона существу в этой зоне?',
      },
    });
  } else if (laneCreatures.length > 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Вулкан',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          {
            kind: 'choose_option',
            options: laneCreatures.map((c) => c.key),
            label: 'Какому существу в зоне нанести 3 урона?',
          },
        ],
        mechanic: 'volcano_damage_step',
        params: {
          ownId: laneCreatures.find((c) => c.key === 'own')?.id,
          oppId: laneCreatures.find((c) => c.key === 'opponent')?.id,
        },
        text: 'Выбери существо для 3 урона.',
      },
    });
  }

  if (ownLane !== null) {
    const ownLand = draft.players[source.player]?.lands[ownLane];
    if (ownLand && !ownLand.flipped && !landFlipProtected(draft, ctx, source.player, ownLane, source.player)) {
      ownLand.flipped = true;
      emit(ctx, { type: 'land_changed', player: source.player, zone: ownLane, change: 'flipped' });
      enqueueTrigger(draft, ctx, 'on_flip', { player: source.player, zone: ownLane });
    }
  }
};

export const volcanoDamageStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const directId = params?.targetId as string | undefined;
  if (directId) {
    dealToCreature(draft, ctx, directId, 3, source.instanceId);
    return;
  }
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option') return;
  const targetId = opt.option === 'own' ? (params?.ownId as string | undefined) : (params?.oppId as string | undefined);
  if (targetId) dealToCreature(draft, ctx, targetId, 3, source.instanceId);
};

/** Самоподрыв Громкого Буха (tree_trunks_card_10) */
export const armDelayedExplosion: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  const damage = (params?.damage as number | undefined) ?? 6;
  const instId = source.instanceId;
  if (!instId) return;
  const sZone = sourceZone(draft, source);
  if (sZone !== null) {
    const opp = opponentZoneFor(draft, source.player, sZone);
    if (opp) {
      const oppCreature = draft.players[opp.player]?.zones[opp.zone]?.creature;
      if (oppCreature) {
        dealToCreature(draft, ctx, oppCreature, damage, source.instanceId);
      } else {
        dealToPlayer(draft, ctx, opp.player, damage, source.instanceId);
      }
    }
  }
  destroyInstanceWithTriggers(draft, ctx, instId);
};

/** Велик на двоих (charlie_card_3) */
export const charlieBikeForTwo: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const ownPick = choices?.[0];
  if (!ownPick || ownPick.kind !== 'creature') {
    throw new DomainError('invalid_choice', 'bike_for_two needs an own creature');
  }
  bounceToHand(draft, ctx, ownPick.instanceId);

  const otherPick = choices?.[1];
  if (otherPick) {
    if (otherPick.kind === 'creature') {
      bounceToHand(draft, ctx, otherPick.instanceId);
    } else if (otherPick.kind === 'player') {
      const p = draft.players[otherPick.playerId];
      const targetCreature = p?.zones.find(z => z.creature)?.creature;
      if (targetCreature) bounceToHand(draft, ctx, targetCreature);
    }
  }
};

/** Жнец: сброс карты и перемещение существа (jake_card_6) */
export const reaperDiscardAndMoveLaneCreature: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const cardPick = choices?.find((c) => c.kind === 'card');
  if (cardPick && cardPick.kind === 'card') {
    const p = player(draft, source.player);
    const inst = instance(draft, cardPick.instanceId);
    if (inst.location === 'hand' && inst.controller === source.player) {
      inst.location = 'discard';
      p.hand.splice(p.hand.indexOf(cardPick.instanceId), 1);
      p.discard.push(cardPick.instanceId);
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: inst.id, cardId: inst.cardId, from: 'hand' });
      noteDiscard(draft, ctx, source.player, { instanceId: inst.id, cardId: inst.cardId, from: 'hand' });
    }
  }
  const creaturePick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (creaturePick) {
    queueShiftCreatureAdjacent(draft, ctx, source, creaturePick.instanceId, 'Жнец');
    return;
  }
  const sZone = sourceZone(draft, source);
  if (sZone !== null) {
    const opp = opponentZoneFor(draft, source.player, sZone);
    if (opp) {
      const oppP = draft.players[opp.player];
      const oppCreature = oppP?.zones[opp.zone]?.creature;
      if (oppP && !oppP.eliminated && oppCreature) {
        for (const destZ of [opp.zone - 1, opp.zone + 1]) {
          if (destZ >= 0 && destZ < oppP.zones.length && !oppP.zones[destZ]!.creature) {
            const fromZ = opp.zone;
            const inst = instance(draft, oppCreature);
            moveZoneCreature(oppP.zones[fromZ]!, oppP.zones[destZ]!, inst.id);
            inst.zone = destZ;
            inst.movedThisTurn = true;
            emit(ctx, { type: 'card_moved', player: opp.player, instanceId: inst.id, fromZone: fromZ, toZone: destZ });
            bumpCounter(draft, 'line_change', opp.player);
            enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: inst.id, player: opp.player, zone: destZ });
            break;
          }
        }
      }
    }
  }
};

/** Взрывной мужик: урон существу напротив и по бокам от него (tree_trunks_card_12) */
export const explosiveDudeCleave: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const oppZone = opponentZoneFor(draft, source.player, sZone);
  if (!oppZone) return;
  const oppP = draft.players[oppZone.player];
  if (!oppP) return;
  const centerZone = oppZone.zone;
  for (const z of [centerZone - 1, centerZone, centerZone + 1]) {
    if (z >= 0 && z < oppP.zones.length) {
      const cId = oppP.zones[z]?.creature;
      if (cId) dealToCreature(draft, ctx, cId, 1, source.instanceId);
    }
  }
};

/** Док Кукольштейн (marceline_card_20) */
export const drKukolsteinHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 2;
  const threshold = (params?.threshold as number | undefined) ?? 5;
  const sourceInst = source.instanceId ? instance(draft, source.instanceId) : null;
  const hasFiveDamage = sourceInst ? sourceInst.damage >= threshold : false;
  if (hasFiveDamage) {
    for (const zone of draft.players[source.player]!.zones) {
      if (zone.creature) healUnit(draft, ctx, zone.creature, amount);
    }
    return;
  }
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    healUnit(draft, ctx, pick.instanceId, amount);
    return;
  }
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const adjIds: string[] = [];
  for (const z of [sZone - 1, sZone + 1]) {
    if (z < 0 || z >= draft.players[source.player]!.zones.length) continue;
    const ownC = draft.players[source.player]?.zones[z]?.creature;
    if (ownC) adjIds.push(ownC);
    const opp = opponentZoneFor(draft, source.player, z);
    const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
    if (oppC) adjIds.push(oppC);
  }
  if (adjIds.length === 1) {
    healUnit(draft, ctx, adjIds[0]!, amount);
  } else if (adjIds.length > 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Доктор Мягкенштейн',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'adjacent_any_creature', label: 'Выбери существо на соседней земле' }],
        mechanic: 'dr_kukolstein_pick_step',
        params: { amount },
        text: `Сними ${amount} урона с выбранного существа на соседней земле.`,
      },
    });
  }
};

export const drKukolsteinPickStep: MechanicHandler = (draft, ctx, _source, params, choices) => {
  const pick = choices?.[0];
  const amount = Number(params?.amount ?? 2);
  if (pick && pick.kind === 'creature') healUnit(draft, ctx, pick.instanceId, amount);
};

/** Пентапластырь: восстановить ровно 5 урона (marceline_card_27) */
export const pentaplasterHealFiveExact: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  if (inst.damage >= 5) healUnit(draft, ctx, pick.instanceId, 5);
};

/** Сено на выброс / Слинять (jake_2v2_card_28): если существо должно быть уничтожено в этот ход в фазе сражения, верни его в руку вместо этого. */
export const baleOutRetreat: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  (draft.armedCombatSaves ??= []).push({ instanceId: pick.instanceId, expiresTurn: draft.turn });
};

/** Митик: урон каждому противнику без карт в руке (bmo_card_17) */
export const damageOpponentsWithEmptyHand: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 3;
  for (const pid of opponentsOf(draft, source.player)) {
    if (draft.players[pid]!.hand.length === 0) {
      dealToPlayer(draft, ctx, pid, amount, source.instanceId);
    }
  }
};

/** Яблочный пироклоп: для каждого своего существа выбрать лечить / урон / пропустить (bubblegum_card_28) */
export const perCreatureHealOrDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 1;
  // Support legacy direct choice in tests if provided
  const modeChoice = choices?.find((c) => c.kind === 'mode' || c.kind === 'option');
  if (modeChoice) {
    const isDamage =
      (modeChoice.kind === 'mode' && modeChoice.mode === 'damage') ||
      (modeChoice.kind === 'option' && modeChoice.option === 'damage');
    for (const z of draft.players[source.player]!.zones) {
      if (!z.creature) continue;
      if (isDamage) dealToCreature(draft, ctx, z.creature, amount, source.instanceId);
      else healUnit(draft, ctx, z.creature, amount);
    }
    return;
  }
  const ownCreatures = draft.players[source.player]!.zones
    .map((z) => z.creature)
    .filter((id): id is string => Boolean(id));
  for (const cid of ownCreatures) {
    const cName = ctx.catalog.getCard(draft.instances[cid]!.cardId)?.name ?? 'существо';
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Яблочный пироклоп',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: ['heal', 'damage', 'skip'],
            label: `«${cName}»: вылечить ${amount}, нанести ${amount} урона или пропустить?`,
          },
        ],
        mechanic: 'apple_pieclops_step',
        params: { targetId: cid, amount },
        text: 'Выбери действие для существа.',
      },
    });
  }
};

export const applePieclopsStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const targetId = params?.targetId as string | undefined;
  const amount = Number(params?.amount ?? 1);
  const opt = choices?.[0];
  if (!targetId || !opt || opt.kind !== 'option') return;
  if (opt.option === 'heal') healUnit(draft, ctx, targetId, amount);
  else if (opt.option === 'damage') dealToCreature(draft, ctx, targetId, amount, source.instanceId);
};

/** Дай пять! (grand_prix_card_2) */
export const highFiveHealOrDamageAndPass: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const targetPick = choices?.[0];
  const modePick = choices?.[1];
  if (targetPick && targetPick.kind === 'creature') {
    if (modePick && ((modePick.kind === 'mode' && modePick.mode === 'damage') || (modePick.kind === 'option' && modePick.option === 'damage'))) {
      dealToCreature(draft, ctx, targetPick.instanceId, 1, source.instanceId);
    } else {
      healUnit(draft, ctx, targetPick.instanceId, 1);
    }
  }
  maybeOfferPassToPartner(draft, ctx, source, 'Экстремальная пятюня');
};

/** Дуэт: восстановить 1 урон своему и 1 чужому существу (grand_prix_card_3) */
export const duetHealOwnAndOther: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  for (const pick of choices ?? []) {
    if (pick.kind === 'creature') healUnit(draft, ctx, pick.instanceId, 1);
  }
};

/** Пляжная вечеринка (grand_prix_card_4) */
export const beachPartyRevealPickAndPass: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
};

/** Близняшки (grand_prix_card_5) */
export const twinsCompareTopDeck: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const me = player(draft, source.player);
  let myCost: number | null = null;
  if (me.deck.length > 0) {
    const myTopId = me.deck.shift()!;
    const myInst = instance(draft, myTopId);
    myInst.location = 'hand';
    me.hand.push(myTopId);
    myCost = ctx.catalog.getCard(myInst.cardId)?.cost ?? 0;
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [myInst.cardId] });
  }
  const targetPick = choices?.[0];
  if (!targetPick || targetPick.kind !== 'player' || targetPick.playerId === source.player) return;
  const other = draft.players[targetPick.playerId];
  if (!other || other.eliminated || other.deck.length === 0) return;
  const otherTopId = other.deck[0]!;
  const otherInst = instance(draft, otherTopId);
  const otherCost = ctx.catalog.getCard(otherInst.cardId)?.cost ?? 0;
  emit(ctx, { type: 'cards_revealed', player: targetPick.playerId, cardIds: [otherInst.cardId] });
  if (myCost !== null && otherCost === myCost) {
    other.deck.shift();
    otherInst.location = 'hand';
    other.hand.push(otherTopId);
    emit(ctx, { type: 'card_drawn', player: targetPick.playerId, count: 1 });
  }
};

/** Леденящее пение (grand_prix_card_10) */
export const freezeOneLandEachPlayerAndDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    const p = draft.players[pid]!;
    const unfrozen = p.lands.map((l, i) => (!l.frozen ? i : -1)).filter((i) => i >= 0);
    if (unfrozen.length === 1) {
      freezeLand(draft, ctx, pid, unfrozen[0]!);
    } else if (unfrozen.length > 1) {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Леденящее пение',
        syntheticAbility: {
          kind: 'passive',
          targets: [
            {
              kind: 'choose_option',
              options: unfrozen.map((z) => String(z + 1)),
              label: `Какую землю игрока «${p.nickname}» заморозить?`,
            },
          ],
          mechanic: 'freeze_player_land_step',
          params: { targetPlayer: pid },
          text: 'Выбери землю для заморозки.',
        },
      });
    }
  }
  drawCards(draft, ctx, source.player, 1);
};

export const freezePlayerLandStep: MechanicHandler = (draft, ctx, _source, params, choices) => {
  const targetPlayer = params?.targetPlayer as PlayerId | undefined;
  const opt = choices?.[0];
  if (!targetPlayer || !opt || opt.kind !== 'option') return;
  const zone = Number(opt.option) - 1;
  freezeLand(draft, ctx, targetPlayer, zone);
};

/** Ледяной лимонад (grand_prix_card_11) */
export const healPerIceLandFriendlyCreatures: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  let count = 0;
  for (const pid of alivePlayerIds(draft)) {
    count += draft.players[pid]!.lands.filter((l) => l.iceTokens > 0).length;
  }
  if (count <= 0) return;
  const damaged = draft.players[source.player]!.zones
    .map((z) => z.creature)
    .filter((id): id is string => Boolean(id && draft.instances[id]!.damage > 0));
  if (damaged.length <= count) {
    for (const id of damaged) healUnit(draft, ctx, id, 1);
    return;
  }
  queueNextLimonadeHeal(draft, ctx, source, count, []);
};

function queueNextLimonadeHeal(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  remaining: number,
  healedIds: string[],
): void {
  if (remaining <= 0) return;
  const candidates = draft.players[source.player]!.zones
    .map((z) => z.creature)
    .filter((id): id is string => Boolean(id && draft.instances[id]!.damage > 0 && !healedIds.includes(id)));
  if (candidates.length === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Скоро-мороженный лимонад',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'own_creature',
          filter: healedIds.length > 0 ? { excludeIds: healedIds } : undefined,
          label: `Снять 1 урон (осталось: ${remaining})`,
        },
      ],
      mechanic: 'heal_distinct_own_creatures_step',
      params: { remaining, healedIds },
      text: 'Сними 1 урон с дружественного существа.',
    },
  });
}

export const healDistinctOwnCreaturesStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  healUnit(draft, ctx, pick.instanceId, 1);
  const remaining = Math.max(0, Number(params?.remaining ?? 1) - 1);
  const healedIds = [...((params?.healedIds as string[] | undefined) ?? []), pick.instanceId];
  queueNextLimonadeHeal(draft, ctx, source, remaining, healedIds);
};

/** Вафля в шоколаде (grand_prix_card_13) */
export const damageEachCreatureOfPlayer: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const targetPick = choices?.[0];
  if (!targetPick || targetPick.kind !== 'player') return;
  const p = draft.players[targetPick.playerId];
  if (!p) return;
  for (const z of p.zones) {
    if (z.creature) dealToCreature(draft, ctx, z.creature, 1, source.instanceId);
  }
};

/** Спасайся кто может! (grand_prix_card_29) */
export const bounceAndReplayFree: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  const z = inst.zone;
  bounceToHand(draft, ctx, pick.instanceId);
  if (z !== null && !draft.players[source.player]!.zones[z]!.creature) {
    addCreatureToZone(draft.players[source.player]!.zones[z]!, inst.id);
    draft.players[source.player]!.hand.splice(draft.players[source.player]!.hand.indexOf(inst.id), 1);
    inst.location = 'field';
    inst.zone = z;
    inst.slot = 'creature';
    emit(ctx, { type: 'card_played', player: source.player, instanceId: inst.id, cardId: inst.cardId, zone: z, slot: 'creature', replacedInstanceId: null });
  }
};

/** Ледяная леди (ice_king_card_29) */
export const iceLadyDiscardPerIceLand: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'player') return;
  const p = draft.players[pick.playerId];
  if (!p) return;
  const count = p.lands.filter(l => l.iceTokens > 0).length;
  for (let i = 0; i < count && p.hand.length > 0; i++) {
    const id = p.hand.pop()!;
    p.discard.push(id);
    const inst = instance(draft, id);
    inst.location = 'discard';
    emit(ctx, { type: 'card_discarded', player: pick.playerId, instanceId: id, cardId: inst.cardId, from: 'hand' });
    noteDiscard(draft, ctx, pick.playerId, { instanceId: id, cardId: inst.cardId, from: 'hand' });
  }
};

/** Шипастый зебрарог (jake_2v2_card_22) */
export const damageAllCreaturesOnAdjacentLanes: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 1;
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const me = draft.players[source.player]!;
  for (const z of [sZone - 1, sZone + 1]) {
    if (z < 0 || z >= me.zones.length) continue;
    const opp = opponentZoneFor(draft, source.player, z);
    if (opp && !draft.players[opp.player]?.eliminated) {
      const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
      if (oppC) dealToCreature(draft, ctx, oppC, amount, source.instanceId);
    }
  }
};

/** Перераспределение урона между двумя (lich_card_36) */
export const redistributeDamageBetweenTwo: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pickA = choices?.[0];
  const pickB = choices?.[1];
  if (!pickA || !pickB || pickA.kind !== 'creature' || pickB.kind !== 'creature') return;
  const instA = instance(draft, pickA.instanceId);
  const instB = instance(draft, pickB.instanceId);
  const total = instA.damage + instB.damage;
  instA.damage = Math.floor(total / 2);
  instB.damage = total - instA.damage;
};

/** Неразборчивый гладиатор: урон союзнику цели (lich_card_43) */
export const splashChosenTargetAlly: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 2;
  const targetId = payload?.instanceId;
  if (!targetId) return;
  const inst = instance(draft, targetId);
  if (inst.zone === null) return;
  const p = draft.players[inst.controller]!;
  for (const z of [inst.zone - 1, inst.zone + 1]) {
    if (z >= 0 && z < p.zones.length && p.zones[z]!.creature) {
      dealToCreature(draft, ctx, p.zones[z]!.creature!, amount, source.instanceId);
      break;
    }
  }
};

/** Унициклоп (marceline_card_7) */
export const eachPlayerDrawThenDiscardChoice: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    drawCards(draft, ctx, pid, 1);
    if (draft.players[pid]!.hand.length > 0) {
      ctx.frame.queue.push({
        player: pid,
        beneficiary: pid,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Моноциклоп',
        syntheticAbility: {
          kind: 'passive',
          targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту' }],
          effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
          text: 'Каждый игрок сбрасывает 1 карту.',
        },
      });
    }
  }
};

/** Один в один / Точь-в-Точь (matchy-matchy-66b1019) */
export const drawTwoAndDealIfMatchAndPassSelf: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const p = player(draft, source.player);
  const prevLen = p.discard.length;
  discardTopDeck(draft, ctx, source.player, 2);
  const milled = p.discard.slice(prevLen);
  if (milled.length === 2) {
    const c0 = ctx.catalog.getCard(draft.instances[milled[0]!]!.cardId)?.cost ?? 0;
    const c1 = ctx.catalog.getCard(draft.instances[milled[1]!]!.cardId)?.cost ?? 0;
    const targetPick = choices?.[0];
    if (c0 === c1 && c0 + c1 > 0 && targetPick && targetPick.kind === 'player') {
      dealToPlayer(draft, ctx, targetPick.playerId, c0 + c1, source.instanceId);
    }
  }
  maybeOfferPassToPartner(draft, ctx, source, 'Точь-в-Точь');
};

/** Невероятное яйцо (ftg_card_69) */
export const revealTopTwoTakeCorn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = draft.players[source.player]!;
  const revealed = p.deck.splice(0, Math.min(2, p.deck.length));
  for (const id of revealed) {
    const inst = instance(draft, id);
    const card = ctx.catalog.getCard(inst.cardId);
    if (card && card.landType === 'corn') {
      p.hand.push(id);
      inst.location = 'hand';
      emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    } else {
      p.discard.push(id);
      inst.location = 'discard';
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: id, cardId: inst.cardId, from: 'deck' });
    }
  }
};

/** Призрачный мимик (ftg_card_102) */
export const drawBottomCard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = draft.players[source.player]!;
  if (p.deck.length === 0) return;
  const id = p.deck.pop()!;
  p.hand.push(id);
  const inst = instance(draft, id);
  inst.location = 'hand';
  emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
};

/** Теневая пирамида (ftg_card_116) */
export const drawAndDiscardIfCreatureOnLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
  const sZone = sourceZone(draft, source);
  if (sZone !== null && draft.players[source.player]?.zones[sZone]?.creature && draft.players[source.player]!.hand.length > 0) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Теневая пирамида',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (в зоне есть твоё существо)' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Сбрось 1 карту.',
      },
    });
  }
};

/** Заморозка и перенос жетонов (sherbet-blast-5e13af1) */
export const freezeAndOptionalRedistributeTokens: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  }
  queueSherbetBlastMove(draft, ctx, source, []);
};

function queueSherbetBlastMove(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  movedToKeys: string[],
): void {
  const hasToken = alivePlayerIds(draft).some((pid) =>
    draft.players[pid]!.lands.some((l) => l.iceTokens > 0),
  );
  const hasFreeLand = alivePlayerIds(draft).some((pid) =>
    draft.players[pid]!.lands.some((l, z) => l.iceTokens === 0 && !movedToKeys.includes(`${pid}:${z}`)),
  );
  if (!hasToken || !hasFreeLand) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Шербетный залп',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'token_removal',
          tokenRemoval: { mode: 'exact_k', tokenTypes: ['ice'], min: 1, max: 1 },
          label: 'Выбери жетон мороза для переноса',
        },
        {
          kind: 'landscape',
          filter: { frozen: false },
          label: 'На какую незамороженную землю перенести?',
        },
      ],
      mechanic: 'sherbet_blast_move_step',
      params: { movedToKeys },
      text: 'Можешь переместить жетон мороза на новую землю.',
    },
  });
}

export const sherbetBlastMoveStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const tokenPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  const destPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!tokenPick || tokenPick.removals.length === 0 || !destPick) return;
  const r = tokenPick.removals[0]!;
  let removed = false;
  if (r.kind === 'land' && r.playerId && r.zone !== undefined) {
    removed = removeIceToken(draft, ctx, r.playerId, r.zone, 1) > 0;
  } else if (r.kind === 'player' && r.playerId) {
    const tp = draft.players[r.playerId];
    if (tp && (tp.heroIceTokens ?? 0) > 0) {
      tp.heroIceTokens = (tp.heroIceTokens ?? 0) - 1;
      removed = true;
    }
  }
  if (!removed) return;
  freezeLand(draft, ctx, destPick.player, destPick.zone);
  const movedToKeys = [...((params?.movedToKeys as string[] | undefined) ?? []), `${destPick.player}:${destPick.zone}`];
  queueSherbetBlastMove(draft, ctx, source, movedToKeys);
};

/** Крепость из подушек (jake_2v2_card_8) */
export const pillowFortTwinHealOrDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const list = choices ?? [];
  for (let i = 0; i < list.length; i++) {
    const pick = list[i];
    if (pick?.kind !== 'creature') continue;
    const next = list[i + 1];
    const isDamage = next?.kind === 'mode' ? next.mode === 'damage' : next?.kind === 'option' && next.option === 'damage';
    if (isDamage) dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
    else healUnit(draft, ctx, pick.instanceId, 2);
  }
};

/** Авто-ощипыватель: лечить или нанести урон своему существу на линии (marceline_card_26) */
export const healOrDamageLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  const amount = (params?.amount as number | undefined) ?? 1;
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const cId = draft.players[source.player]?.zones[sZone]?.creature;
  if (!cId) return;
  const inst = instance(draft, cId);
  if (inst.damage > 0) {
    healUnit(draft, ctx, cId, amount);
  } else {
    dealToCreature(draft, ctx, cId, amount, source.instanceId);
  }
};

/** Шаровая бобовая бомба (charlie_card_39) */
export const bombHealOrDamageIfFourDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
): void => {
  const targetDmg = (params?.amount as number | undefined) ?? 4;
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const cId = draft.players[source.player]?.zones[sZone]?.creature;
  if (!cId) return;
  const inst = instance(draft, cId);
  if (inst.damage < targetDmg) {
    dealToCreature(draft, ctx, cId, targetDmg - inst.damage, source.instanceId);
  } else if (inst.damage > targetDmg) {
    healUnit(draft, ctx, cId, inst.damage - targetDmg);
  }
};

/** Браслет дружбы (fiona_card_7) */
export const swapDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pickA = choices?.[0];
  const pickB = choices?.[1];
  if (!pickA || !pickB || pickA.kind !== 'creature' || pickB.kind !== 'creature') return;
  if (pickA.instanceId === pickB.instanceId) return;
  const instA = instance(draft, pickA.instanceId);
  const instB = instance(draft, pickB.instanceId);
  const total = instA.damage + instB.damage;
  if (total === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
    abilityIndex: 0,
    syntheticTitle: 'Браслет дружбы',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'damage_distribution',
          mode: 'reassign',
          label: `Распредели ${total} урона между выбранными существами`,
        },
      ],
      mechanic: 'swap_damage_apply_step',
      params: { a: pickA.instanceId, b: pickB.instanceId },
      text: 'Поменяй любое количество урона между двумя существами под твоим контролем.',
    },
  });
};

export const swapDamageApplyStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const aId = params?.a as string | undefined;
  const bId = params?.b as string | undefined;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'amounts' }> => c.kind === 'amounts');
  if (!aId || !bId || !pick || pick.values.length !== 2) return;
  const instA = draft.instances[aId];
  const instB = draft.instances[bId];
  if (!instA || !instB || instA.location !== 'field' || instB.location !== 'field') return;
  const total = instA.damage + instB.damage;
  const va = pick.values[0]!;
  const vb = pick.values[1]!;
  if (va < 0 || vb < 0 || !Number.isInteger(va) || !Number.isInteger(vb) || va + vb !== total) return;
  const prevA = instA.damage;
  const prevB = instB.damage;
  instA.damage = va;
  instB.damage = vb;
  if (va < prevA) {
    emit(ctx, { type: 'creature_healed', instanceId: aId, amount: prevA - va });
    enqueueTrigger(draft, ctx, 'on_heal', { player: instA.controller, instanceId: aId, amount: prevA - va });
  }
  if (vb < prevB) {
    emit(ctx, { type: 'creature_healed', instanceId: bId, amount: prevB - vb });
    enqueueTrigger(draft, ctx, 'on_heal', { player: instB.controller, instanceId: bId, amount: prevB - vb });
  }
};

/** Хлопковый король: пассивная аура защиты хлопковым (tree_trunks_card_4) */
export const cottonKingDefAura: MechanicHandler = (): void => {};

/** Хлопковый форт: пассивный бафф линии (tree_trunks_card_35) */
export const cottonFortLaneBuff: MechanicHandler = (): void => {};

/** Мятная мороженка: иммунитет (grand_prix_card_16) */
export const mintIceCreamSpellAndAbilityImmunity: MechanicHandler = (): void => {};

/** Крепкий лесоруб: дополнительное строение (cake_card_18) */
export const allowExtraBuildingOnLane: MechanicHandler = (): void => {};

/** Пирог Дудец / Крысолов: замена атакующего (cake_card_33 / pie-dude-c12cd3e) */
export const replaceAttackerWithFlooped: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  if (!source.instanceId) return;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!pick) return;
  draft.armedReplacements.push({ attackerId: source.instanceId, substituteId: pick.instanceId, expiresTurn: draft.turn });
};

/** Торжество чар / Зачарованный праздник (enchanted-party-079ba56) */
export const moveCreatureAndPassCard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    queueShiftCreatureAdjacent(draft, ctx, source, pick.instanceId, 'Зачарованный праздник');
  }
  maybeOfferPassToPartner(draft, ctx, source, 'Зачарованный праздник');
};

/** Королевская пирушка (royal-party-7b72757): вооружить эхо урона на выбранном существе + передача напарнику. */
export const royalPartyArmEcho: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    draft.armedDamageEcho.push({ creatureId: pick.instanceId, playerId: source.player, expiresTurn: draft.turn });
  }
  maybeOfferPassToPartner(draft, ctx, source, 'Королевская пирушка');
};

/** Братство (brotherhood-d81170b): во время фазы атаки, при первом уроне сопернику, напарник может нанести 1 урон существу. */
export const revenuePartnerDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
    return;
  }
  if (draft.phase !== 'combat' || draft.mode !== 'teams') return;
  if (!payload?.targetPlayer || (payload.amount ?? 0) <= 0) return;
  if (!opponentsOf(draft, source.player).includes(payload.targetPlayer)) return;
  const key = `brotherhood:${source.instanceId ?? source.player}`;
  if ((draft.turnCounters[key] ?? 0) > 0) return;
  draft.turnCounters[key] = 1;
  const mate = teammatesOf(draft, source.player)[0];
  if (!mate || draft.players[mate]?.eliminated) return;
  ctx.frame.queue.push({
    player: mate,
    beneficiary: mate,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Братство',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'any_creature', label: 'Нанести 1 урон выбранному существу?' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 1 },
      text: 'Твой напарник может нанести 1 урон выбранному существу.',
    },
  });
};

/** Шалаш Вайда: переместить на соседнюю (finn_card_23) */
export const moveLaneCreatureToAdjacent: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = draft.players[source.player]!;
  const cId = p.zones[sZone]?.creature;
  if (!cId) return;
  for (const destZ of [sZone - 1, sZone + 1]) {
    if (destZ >= 0 && destZ < p.zones.length && !p.zones[destZ]!.creature) {
      moveZoneCreature(p.zones[sZone]!, p.zones[destZ]!, cId);
      const inst = instance(draft, cId);
      inst.zone = destZ;
      inst.movedThisTurn = true;
      emit(ctx, { type: 'card_moved', player: source.player, instanceId: cId, fromZone: sZone, toZone: destZ });
      break;
    }
  }
};

/** Чудик Вайда: карта становится радужной (fiona_card_28) */
export const revealHandCardBecomesRainbow: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  if (!pick) return;
  const list = (draft.rainbowHandCardIds ??= []);
  if (!list.some((r) => r.instanceId === pick.instanceId && r.expiresTurn >= draft.turn)) {
    list.push({ instanceId: pick.instanceId, expiresTurn: draft.turn });
  }
  const inst = draft.instances[pick.instanceId];
  if (inst) emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [inst.cardId] });
};

/** Волшебник-гастролер: обмен с противником на линии (ftg_card_10) */
export const swapWithOpponentOnLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const oppZone = opponentZoneFor(draft, source.player, sZone);
  if (!oppZone || !source.instanceId) return;
  const oppP = draft.players[oppZone.player];
  const ownP = draft.players[source.player];
  if (!oppP || !ownP) return;
  const oppCId = oppP.zones[oppZone.zone]?.creature;
  if (!oppCId) return;
  const ownCId = source.instanceId;

  swapZoneCreatures(ownP.zones[sZone]!, ownCId, oppP.zones[oppZone.zone]!, oppCId);
  const ownInst = instance(draft, ownCId);
  const oppInst = instance(draft, oppCId);
  ownInst.zone = oppZone.zone;
  ownInst.controller = oppZone.player;
  oppInst.zone = sZone;
  oppInst.controller = source.player;
  emit(ctx, { type: 'card_moved', player: oppZone.player, instanceId: ownCId, fromZone: sZone, toZone: oppZone.zone });
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: oppCId, fromZone: oppZone.zone, toZone: sZone });
};

/** Хижина эльфа: добор за существ на линии (ftg_card_20) */
export const drawPerCreatureOnLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  let count = 0;
  if (draft.players[source.player]?.zones[sZone]?.creature) count += 1;
  const opp = opponentZoneFor(draft, source.player, sZone);
  if (opp && !draft.players[opp.player]?.eliminated && draft.players[opp.player]?.zones[opp.zone]?.creature) {
    count += 1;
  }
  if (count > 0) drawCards(draft, ctx, source.player, count);
};

/** Башня правосудия: урон существу и владельцу (ftg_card_25) */
export const towerOfJusticeDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  dealToPlayer(draft, ctx, inst.controller, 1, source.instanceId);
};

/** Мисс Муми: возврат и бафф песчаного (ftg_card_63) */
export const bounceSelfAndBuffSandCreature: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  if (source.instanceId) bounceToHand(draft, ctx, source.instanceId);
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const inst = instance(draft, pick.instanceId);
    inst.bonusDefense += 1; emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
  }
};

/** Жучья госпожа / Леди Жук (lady-bug-a591110) */
export const bounceOwnCreatureWithLowDef: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  if (computeEff(draft, ctx, pick.instanceId).defense > 2) return;
  bounceToHand(draft, ctx, pick.instanceId);
};

/** Портал в никуда (portal-to-nowhere-11020a4) */
export const portalNowhereShiftOpponent: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  queueShiftCreatureAdjacent(draft, ctx, source, pick.instanceId, 'Портал в никуда');
};

/** Семена Зазо: +2 АТК в этот ход за каждое существо, вошедшее в соседнюю зону в этом ходу (zazo-s-magic-seeds-b33fe9a) */
export const zazoSeedsBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const targetInst = instance(draft, pick.instanceId);
  if (targetInst.zone === null) return;
  const ownP = draft.players[source.player]!;
  let entered = 0;
  for (const adj of [targetInst.zone - 1, targetInst.zone + 1]) {
    if (adj < 0 || adj >= ownP.zones.length) continue;
    entered += draft.zoneEntersThisTurn[`${source.player}:${adj}`] ?? 0;
    const opp = opponentZoneFor(draft, source.player, adj);
    if (opp) entered += draft.zoneEntersThisTurn[`${opp.player}:${opp.zone}`] ?? 0;
  }
  if (entered > 0) {
    draft.turnBuffs.push({
      instanceId: pick.instanceId,
      stat: 'attack',
      amount: entered * 2,
      grantedOnTurn: draft.turn,
    });
  }
};

/** Камнекраб навигатор: сдвиг атакующего (sand-crab-navigator-6f20734) */
export const shiftAttackerToAdjacentEmpty: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const attackerId = payload?.instanceId;
  if (!attackerId) return;
  const inst = draft.instances[attackerId];
  if (!inst || inst.location !== 'field' || inst.slot !== 'creature') return;
  queueShiftCreatureAdjacent(draft, ctx, source, attackerId, 'Камнекраб навигатор');
};

/** Партнерское бесплатное существо (cooperation-f937956) */
export const partnerFreePlayCreature: MechanicHandler = (draft, ctx, source, params) => {
  if (draft.mode !== 'teams') return;
  const mate = teammatesOf(draft, source.player)[0];
  if (!mate || draft.players[mate]?.eliminated) return;
  const maxCost = Number(params?.maxCost ?? 1);
  const hasMatch = draft.players[mate]!.hand.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return Boolean(c && c.type === 'creature' && c.cost <= maxCost);
  });
  if (!hasMatch) return;
  ctx.frame.queue.push({
    player: mate,
    beneficiary: mate,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Взаимодействие',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'own_hand_card',
          filter: { cardType: 'creature', maxCost },
          label: `Разыграть бесплатно существо (≤${maxCost} ОД)?`,
        },
      ],
      mechanic: 'play_hand_card_free_step',
      params: { title: 'Взаимодействие' },
      text: 'Напарник может бесплатно разыграть существо.',
    },
  });
};

/** Партнерское бесплатное заклинание (synchronization-c05bef2) */
export const partnerFreePlaySpell: MechanicHandler = (draft, ctx, source, params) => {
  if (draft.mode !== 'teams') return;
  const mate = teammatesOf(draft, source.player)[0];
  if (!mate || draft.players[mate]?.eliminated) return;
  const maxCost = Number(params?.maxCost ?? 1);
  const hasMatch = draft.players[mate]!.hand.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return Boolean(c && c.type === 'spell' && c.cost <= maxCost);
  });
  if (!hasMatch) return;
  ctx.frame.queue.push({
    player: mate,
    beneficiary: mate,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Синхронизация',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [
        {
          kind: 'own_hand_card',
          filter: { cardType: 'spell', maxCost },
          label: `Разыграть бесплатно заклинание (≤${maxCost} ОД)?`,
        },
      ],
      mechanic: 'play_hand_card_free_step',
      params: { title: 'Синхронизация' },
      text: 'Напарник может бесплатно разыграть заклинание.',
    },
  });
};

/** Мастер-Кузнец (blacksmith-7fbf96a): +⚔ по стоимости сброшенной карты */
export const blacksmithDiscardBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const p = draft.players[source.player];
  const lastDiscardId = p?.discard[p.discard.length - 1];
  const discardedCost = lastDiscardId
    ? (ctx.catalog.getCard(draft.instances[lastDiscardId]?.cardId ?? '')?.cost ?? 0)
    : 0;
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature' || discardedCost <= 0) return;
  const inst = instance(draft, pick.instanceId);
  inst.bonusAttack += discardedCost;
  emit(ctx, {
    type: 'bonus_changed',
    instanceId: inst.id,
    cardId: inst.cardId,
    bonusAttack: inst.bonusAttack,
    bonusDefense: inst.bonusDefense,
  });
};

/** Домашняя Школа (homeschooling-2ad57d7): в начале хода добор 1, если у существа в зоне >= 3 урона */
export const homeschoolingDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const cId = draft.players[source.player]?.zones[sZone]?.creature;
  if (!cId) return;
  if ((draft.instances[cId]?.damage ?? 0) >= 3) {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Пухлый пингвин (pukhlyy-pingvin-acc7a53): при лечении пингвина +1 АТК каждому своему существу */
export const plumpPenguinOnHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const healedId = payload?.targetInstanceId ?? payload?.instanceId;
  if (!source.instanceId || healedId !== source.instanceId) return;
  const p = draft.players[source.player];
  if (!p) return;
  for (const z of p.zones) {
    if (!z.creature) continue;
    const inst = instance(draft, z.creature);
    inst.bonusAttack += 1;
    emit(ctx, {
      type: 'bonus_changed',
      instanceId: inst.id,
      cardId: inst.cardId,
      bonusAttack: inst.bonusAttack,
      bonusDefense: inst.bonusDefense,
    });
  }
};

/** Огнеминго призрачный ткач (ognemingo-prizrachnyy-tkach-132bee3): жетон ожога существу + если лава, жетон ожога сопернику */
export const burnCreatureAndLavaOpponent: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  let targetId: string | null = pick?.instanceId ?? null;
  if (!targetId) {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) targetId = draft.players[opp.player]?.zones[opp.zone]?.creature ?? null;
    }
  }
  if (!targetId) return;
  const targetInst = instance(draft, targetId);
  burnCreature(draft, ctx, targetId, 1, source.player);
  const srcInst = source.instanceId ? draft.instances[source.instanceId] : null;
  const onLava =
    (srcInst?.zone !== null && srcInst?.zone !== undefined && !draft.players[source.player]?.lands[srcInst.zone]?.flipped && draft.players[source.player]?.lands[srcInst.zone]?.type === 'lava') ||
    (targetInst.zone !== null && !draft.players[targetInst.controller]?.lands[targetInst.zone]?.flipped && draft.players[targetInst.controller]?.lands[targetInst.zone]?.type === 'lava');
  if (onLava && targetInst.controller !== source.player) {
    burnPlayer(draft, ctx, targetInst.controller, 1, source.player);
  }
};

/** Ходули убийцы (assassin-stilts-73ace10): существа стоимостью 1 получают +1 АТК в этот ход; если >= 3 таких существ — +1 действие */
export const assassinStiltsBuffAction: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  let cost1Count = 0;
  for (const z of p.zones) {
    if (!z.creature) continue;
    const inst = instance(draft, z.creature);
    const card = ctx.catalog.getCard(inst.cardId);
    if (card?.cost === 1) {
      cost1Count += 1;
      draft.turnBuffs.push({
        instanceId: z.creature,
        stat: 'attack',
        amount: 1,
        grantedOnTurn: draft.turn,
      });
    }
  }
  if (cost1Count >= 3) {
    p.actions += 1;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  }
};

export const absorbNoop: MechanicHandler = (): void => {};

/** Поднятие целины (break-new-ground-3ab3b06): опциональный переворот своей перевёрнутой земли вверх и/или перемещение своего строения в свою зону без строений. */
export const breakNewGround: MechanicHandler = (draft, ctx, source): void => {
  const p = player(draft, source.player);
  const canFlip = p.lands.some((l) => l.flipped);
  const canMoveBuilding =
    p.zones.some((z) => zoneBuildings(z).length > 0) &&
    p.zones.some((z) => zoneBuildings(z).length === 0);

  if (canFlip) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
      abilityIndex: 0,
      syntheticTitle: 'Поднятие целины',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          {
            kind: 'own_landscape',
            filter: { flipped: true },
            label: 'Выбери перевёрнутую землю',
          },
        ],
        mechanic: 'break_new_ground_flip_step',
        text: 'Перевернуть лицевой стороной вверх одну из твоих перевёрнутых земель?',
      },
    });
  }

  if (canMoveBuilding) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: source.instanceId ? (draft.instances[source.instanceId]?.cardId ?? null) : null,
      abilityIndex: 0,
      syntheticTitle: 'Поднятие целины',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          {
            kind: 'own_building',
            label: 'Выбери своё строение',
          },
          {
            kind: 'own_landscape',
            filter: { noBuilding: true },
            label: 'Выбери свою зону без строений',
          },
        ],
        mechanic: 'break_new_ground_move_step',
        text: 'Переместить одно из твоих строений в одну из зон на твоей стороне, где нет строений?',
      },
    });
  }
};

export const breakNewGroundFlipStep: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!pick || pick.player !== source.player) return;
  const land = draft.players[pick.player]?.lands[pick.zone];
  if (!land || !land.flipped) return;
  land.flipped = false;
  emit(ctx, { type: 'land_changed', player: pick.player, zone: pick.zone, change: 'unflipped' });
  enqueueTrigger(draft, ctx, 'on_flip', { player: pick.player, zone: pick.zone });
};

export const breakNewGroundMoveStep: MechanicHandler = (draft, ctx, source, _params, choices): void => {
  const bPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  const dPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (!bPick || !dPick || dPick.player !== source.player) return;
  const inst = instance(draft, bPick.instanceId);
  if (
    inst.location !== 'field' ||
    inst.slot !== 'building' ||
    inst.controller !== source.player ||
    inst.zone === null
  ) {
    return;
  }
  const destZoneObj = draft.players[source.player]?.zones[dPick.zone];
  if (!destZoneObj || zoneBuildings(destZoneObj).length > 0) return;
  const fromZone = inst.zone;
  if (fromZone === dPick.zone) return;
  clearZoneSlot(draft.players[source.player]!.zones[fromZone]!, 'building', bPick.instanceId);
  inst.zone = dPick.zone;
  inst.movedThisTurn = true;
  addBuildingToZone(destZoneObj, bPick.instanceId);
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: bPick.instanceId, fromZone, toZone: dPick.zone });
};
