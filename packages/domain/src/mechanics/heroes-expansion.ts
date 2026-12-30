import type { Draft } from 'immer';
import { currentLives, dealToCreature, dealToPlayer } from '../damage';
import { destroyInstanceWithTriggers } from '../deaths';
import { drawCards } from '../draw';
import { rngNext, shuffle } from '../rng';
import { computeEff } from '../stats';
import type { MatchState } from '../types';
import { addCreatureToZone, emit, instance, moveZoneCreature, player } from '../util';
import type { Ctx } from '../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../zones';
import { enqueueTrigger } from './dispatch';
import { bumpCounter, noteDiscard } from './effects';
import { landFlipProtected } from './modifiers';
import type { TargetChoice } from './types';
import {
  addBonus,
  banishInstance,
  burnCreature,
  burnPlayer,
  discardCardFromHand,
  freezeLand,
  healCreature,
  healPlayer,
} from './primitives';
import { queuePhoenixFormStep } from './expansion/wave2f';
import type { MechanicHandler } from './registry';

function oncePerTurn(draft: Draft<MatchState>, key: string): boolean {
  const used = draft.turnCounters[key] ?? 0;
  if (used > 0) return false;
  draft.turnCounters[key] = 1;
  return true;
}

const noopPassive: MechanicHandler = () => {};

/** === 12 INCOMPLETE CARD PASSIVES === */

export const demonolopendaraBurn: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  if (!oncePerTurn(draft, `demonolopendara:${source.instanceId ?? source.player}`)) return;
  const opps = opponentsOf(draft, source.player);
  for (const opp of opps) {
    burnPlayer(draft, ctx, opp, 2, source.player);
  }
};

export const prizrachnayaPechnayaBurn: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (!payload?.instanceId || payload.player === source.player) return;
  const inst = draft.instances[payload.instanceId];
  const srcInst = source.instanceId ? draft.instances[source.instanceId] : null;
  if (!inst || !srcInst || srcInst.zone === null) return;
  const opp = opponentZoneFor(draft, source.player, srcInst.zone);
  if (!opp || payload.player !== opp.player || payload.zone !== opp.zone) return;
  if ((inst.burnTokens ?? 0) <= 0) return;
  burnPlayer(draft, ctx, inst.controller, 1, source.player);
  const myLand = draft.players[source.player]?.lands[srcInst.zone];
  if (myLand && !myLand.flipped && myLand.type === 'lava') {
    burnPlayer(draft, ctx, inst.controller, 1, source.player);
  }
};

export const friendlyShotActions: MechanicHandler = (draft, _ctx, source, _p, _c, payload) => {
  if (!payload?.player) return;
  const me = draft.players[source.player]!;
  const isMeOrAlly =
    payload.player === source.player ||
    (me.teamId !== null && draft.players[payload.player]?.teamId === me.teamId);
  if (!isMeOrAlly || payload.zone == null) return;
  const owner = draft.players[payload.player];
  const land = owner?.lands[payload.zone];
  if (!land || land.iceTokens <= 0) return;
  if (!oncePerTurn(draft, `friendly_shot:${source.player}`)) return;
  me.nextTurnActionDelta = (me.nextTurnActionDelta ?? 0) + 1;
  if (me.teamId) {
    for (const pid of alivePlayerIds(draft)) {
      if (pid !== source.player && draft.players[pid]?.teamId === me.teamId) {
        draft.players[pid]!.nextTurnActionDelta = (draft.players[pid]!.nextTurnActionDelta ?? 0) + 1;
      }
    }
  }
};

export const feelingFlameBurn: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const host = draft.instances[pick.instanceId];
  if (!host || host.location !== 'field') return;
  burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  const flameId = source.instanceId;
  if (flameId) {
    const flameInst = draft.instances[flameId];
    if (flameInst) {
      const p = player(draft, source.player);
      p.discard = p.discard.filter((id) => id !== flameId);
      flameInst.location = 'field';
      flameInst.zone = host.zone;
      flameInst.slot = null;
      host.attached = [...(host.attached ?? []), flameId];
    }
  }
};

export const lavaAntsBuff: MechanicHandler = (draft, ctx, source) => {
  if (!source.instanceId) return;
  const nonLava = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'lava').length;
  if (nonLava >= 2 && oncePerTurn(draft, `lava_ants:${source.instanceId}`)) {
    addBonus(draft, ctx, source.instanceId, 1, 1);
  }
};

export const phoenixFireStormBurn: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.hand.length > 1) return;
  for (const opp of opponentsOf(draft, source.player)) {
    for (const z of draft.players[opp]!.zones) {
      if (z.creature) burnCreature(draft, ctx, z.creature, 1, source.player);
    }
  }
};

export const phoenixFormResurrect: MechanicHandler = (draft, ctx, source) => {
  queuePhoenixFormStep(draft, ctx, source, 1);
};

/** === 49 HERO MECHANICS === */

export const adultFinnTurnToken: MechanicHandler = (draft, _ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  const p = player(draft, source.player);
  p.heroCounters = (p.heroCounters ?? 0) + 1;
};

export const adultFinnUnleash: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const p = player(draft, source.player);
  const tokens = p.heroCounters ?? 0;
  if (tokens <= 0) return;
  p.heroCounters = 0;
  const pick = choices?.[0];
  if (pick?.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, tokens, null);
  } else if (pick?.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, tokens, null);
  } else {
    const opp = opponentsOf(draft, source.player)[0];
    if (opp) dealToPlayer(draft, ctx, opp, tokens, null);
  }
};

export const babyFinnAndJakeBuff: MechanicHandler = (draft, _ctx, source, _p, choices, payload) => {
  if (payload?.player && payload.player !== source.player) return;
  const pick = choices?.[0];
  const targetId =
    pick?.kind === 'creature'
      ? pick.instanceId
      : player(draft, source.player).zones.find((z) => z.creature !== null)?.creature;
  if (targetId) {
    draft.turnBuffs.push({ instanceId: targetId, stat: 'attack', amount: 3, grantedOnTurn: draft.turn });
  }
};

export const bananaManBottomPeek: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const bottomId = p.deck[p.deck.length - 1]!;
  draft.peeks[source.player] = [bottomId];
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Бананочел',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'choose_option', options: ['deck_top', 'discard'], label: 'Нижняя карта колоды: наверх или в сброс?' }],
      mechanic: 'banana_man_resolve_step',
      params: { bottomId },
      text: 'Сбрось нижнюю карту или положи наверх колоды.',
    },
  });
};

export const bananaManResolveStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const bottomId = params?.bottomId as string | undefined;
  delete draft.peeks[source.player];
  if (!bottomId) return;
  const p = player(draft, source.player);
  if (!p.deck.includes(bottomId)) return;
  p.deck = p.deck.filter((id) => id !== bottomId);
  const inst = instance(draft, bottomId);
  const opt = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option');
  if (opt?.option === 'discard') {
    inst.location = 'discard';
    p.discard.push(bottomId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: bottomId, cardId: inst.cardId, from: 'deck' });
    noteDiscard(draft, ctx, source.player, { instanceId: bottomId, cardId: inst.cardId, from: 'deck' });
  } else {
    p.deck.unshift(bottomId);
  }
};

export const charlieMoveAdjacent: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  if (inst.controller !== source.player || inst.location !== 'field' || inst.zone === null) return;
  const p = player(draft, source.player);
  const emptyAdj = [inst.zone - 1, inst.zone + 1].filter((z) => z >= 0 && z < p.zones.length && !p.zones[z]!.creature);
  if (emptyAdj.length === 0) return;
  if (emptyAdj.length === 1) {
    const dest = emptyAdj[0]!;
    const from = inst.zone;
    moveZoneCreature(p.zones[from]!, p.zones[dest]!, inst.id);
    inst.zone = dest;
    inst.movedThisTurn = true;
    emit(ctx, { type: 'card_moved', player: source.player, instanceId: inst.id, fromZone: from, toZone: dest });
    bumpCounter(draft, 'line_change', source.player);
    enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: inst.id, player: source.player, zone: dest });
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Чарли',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'choose_option', options: emptyAdj.map((z) => String(z + 1)), label: 'На какую соседнюю пустую землю переместить?' }],
      mechanic: 'shift_creature_to_adjacent_step',
      params: { creatureId: inst.id },
      text: 'Выбери соседнюю пустую землю.',
    },
  });
};

export const cosmicOwlReorder: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  const count = Math.min(4, p.deck.length);
  if (count === 0) return;
  const peeked = p.deck.splice(0, count);
  draft.peeks[source.player] = [...peeked];
  queueNextCosmicOwlPick(draft, ctx, source.player, []);
};

function queueNextCosmicOwlPick(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: string,
  ordered: string[],
): void {
  const rem = draft.peeks[playerId] ?? [];
  if (rem.length === 0) {
    delete draft.peeks[playerId];
    draft.players[playerId]!.deck.unshift(...ordered);
    return;
  }
  if (rem.length === 1) {
    delete draft.peeks[playerId];
    draft.players[playerId]!.deck.unshift(...ordered, rem[0]!);
    return;
  }
  ctx.frame.queue.push({
    player: playerId,
    beneficiary: playerId,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Космическая сова',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'peek_card', label: `Выбери карту #${ordered.length + 1} сверху колоды` }],
      mechanic: 'cosmic_owl_place_step',
      params: { ordered },
      text: 'Разложи верхние карты колоды по порядку.',
    },
  });
}

export const cosmicOwlPlaceStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const rem = draft.peeks[source.player] ?? [];
  if (!rem.includes(pick.instanceId)) return;
  draft.peeks[source.player] = rem.filter((id) => id !== pick.instanceId);
  const ordered = [...((params?.ordered as string[] | undefined) ?? []), pick.instanceId];
  queueNextCosmicOwlPick(draft, ctx, source.player, ordered);
};

export const pimmRedirectFreezeStep: MechanicHandler = (draft, ctx, source, params) => {
  const targetPlayer = params?.targetPlayer as string | undefined;
  const targetZone = params?.targetZone as number | undefined;
  if (!targetPlayer || targetZone === undefined) return;
  const land = draft.players[targetPlayer]?.lands[targetZone];
  if (!land || land.iceTokens <= 0) return;
  land.iceTokens -= 1;
  if (land.iceTokens <= 0) {
    land.iceTokens = 0;
    land.frozen = false;
    emit(ctx, { type: 'land_changed', player: targetPlayer, zone: targetZone, change: 'unfrozen' });
  }
  const p = player(draft, source.player);
  p.heroIceTokens = (p.heroIceTokens ?? 0) + 1;
};

export const bettyNotesPlay: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (!p.researchNotes) {
    // Fallback for synthetic unit tests created without hero deckRules
    const seen = new Set<string>();
    const notes: string[] = [];
    for (const id of [...p.deck]) {
      const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
      if (c?.type === 'spell' && c.cost === 1 && !seen.has(c.id)) {
        seen.add(c.id);
        notes.push(id);
        p.deck = p.deck.filter((x) => x !== id);
        instance(draft, id).location = 'removed';
        if (notes.length >= 5) break;
      }
    }
    p.researchNotes = notes;
  }
  if (p.researchNotes.length === 0) return;
  const idx = Math.floor(rngNext(draft.rng) * p.researchNotes.length);
  const chosenId = p.researchNotes.splice(idx, 1)[0]!;
  const inst = instance(draft, chosenId);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [inst.cardId] });
  inst.location = 'hand';
  p.hand.push(chosenId);
  // Arm free play specifically for this revealed Research Note card.
  draft.armedFreePlays.push({ player: source.player, instanceId: chosenId, expiresTurn: draft.turn });
  emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
};

export const cmrMillPieCreature: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const topId = p.deck.shift()!;
  const inst = instance(draft, topId);
  const c = ctx.catalog.getCard(inst.cardId);
  if (c && (c.type === 'creature' || /пирог/i.test(`${c.name} ${c.description ?? ''}`))) {
    inst.location = 'hand';
    p.hand.push(topId);
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  } else {
    inst.location = 'discard';
    p.discard.push(topId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: topId, cardId: inst.cardId, from: 'deck' });
  }
};

export const cinnamonBunSwapHeal: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  const targetId = pick?.kind === 'creature' ? pick.instanceId : player(draft, source.player).zones.find((z) => z.creature)?.creature;
  if (!targetId) return;
  dealToCreature(draft, ctx, targetId, 2, null);
  healPlayer(draft, ctx, source.player, 2);
};

export const clarenceGhostDraw: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player || !payload.cardId) return;
  const c = ctx.catalog.getCard(payload.cardId);
  if (!c || !/призрак/i.test(`${c.name} ${c.description ?? ''}`)) return;
  if (!oncePerTurn(draft, `clarence:${source.player}`)) return;
  drawCards(draft, ctx, source.player, 1);
};

export const darrenFlipLand: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const landPick = choices?.find((c) => c.kind === 'landscape');
  if (landPick?.kind === 'landscape') {
    const land = draft.players[landPick.player]?.lands[landPick.zone];
    if (land && !land.flipped && !landFlipProtected(draft, ctx, landPick.player, landPick.zone, source.player)) {
      land.flipped = true;
      draft.landFlipEffects.push({
        owner: landPick.player,
        zone: landPick.zone,
        down: true,
        grantedOnTurn: draft.turn,
        untilPlayer: source.player,
      });
      emit(ctx, { type: 'land_changed', player: landPick.player, zone: landPick.zone, change: 'flipped' });
      enqueueTrigger(draft, ctx, 'on_flip', { player: landPick.player, zone: landPick.zone });
    }
    return;
  }
  const opp = opponentsOf(draft, source.player)[0];
  if (!opp) return;
  const idx = draft.players[opp]!.lands.findIndex(
    (l, z) => !l.flipped && !landFlipProtected(draft, ctx, opp, z, source.player),
  );
  if (idx >= 0) {
    draft.players[opp]!.lands[idx]!.flipped = true;
    draft.landFlipEffects.push({
      owner: opp,
      zone: idx,
      down: true,
      grantedOnTurn: draft.turn,
      untilPlayer: source.player,
    });
    emit(ctx, { type: 'land_changed', player: opp, zone: idx, change: 'flipped' });
    enqueueTrigger(draft, ctx, 'on_flip', { player: opp, zone: idx });
  }
};

export const deathFlipLandBurn: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const landPick = choices?.find((c) => c.kind === 'landscape');
  if (landPick?.kind !== 'landscape' || landPick.player !== source.player) return;
  const land = draft.players[landPick.player]?.lands[landPick.zone];
  if (!land || land.flipped) return;
  if (landFlipProtected(draft, ctx, landPick.player, landPick.zone, source.player)) return;
  land.flipped = true;
  emit(ctx, { type: 'land_changed', player: landPick.player, zone: landPick.zone, change: 'flipped' });
  enqueueTrigger(draft, ctx, 'on_flip', { player: landPick.player, zone: landPick.zone });
  const oppPick = choices?.find((c) => c.kind === 'player');
  const opp = oppPick?.kind === 'player' ? oppPick.playerId : opponentsOf(draft, source.player)[0];
  if (opp) dealToPlayer(draft, ctx, opp, 4, null);
};

export const deerBanishHigherDef: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind !== 'creature') return;
  const targetInst = draft.instances[pick.instanceId];
  if (!targetInst || targetInst.zone === null) return;
  const me = player(draft, source.player);
  let ownId: string | null = null;
  for (let z = 0; z < me.zones.length; z += 1) {
    const opp = opponentZoneFor(draft, source.player, z);
    if (opp && opp.player === targetInst.controller && opp.zone === targetInst.zone) {
      ownId = me.zones[z]?.creature ?? null;
      break;
    }
  }
  if (!ownId) return;
  if (computeEff(draft, ctx, ownId).defense > computeEff(draft, ctx, targetInst.id).defense) {
    banishInstance(draft, ctx, targetInst.id);
  }
};

export const donJohnGrantBurnFloop: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  const creatureId = p.zones.find((z) => z.creature && !draft.instances[z.creature]!.flipped && draft.instances[z.creature]!.bonusAttack > 0)?.creature;
  if (!creatureId) return;
  const inst = instance(draft, creatureId);
  inst.flipped = true;
  inst.bonusAttack = Math.max(0, inst.bonusAttack - 1);
  if (inst.zone !== null) {
    const oppZ = opponentZoneFor(draft, source.player, inst.zone);
    const oppCid = oppZ ? draft.players[oppZ.player]?.zones[oppZ.zone]?.creature : null;
    if (oppCid) burnCreature(draft, ctx, oppCid, 1, source.player);
  }
};

export const donJohnBurnFacing: MechanicHandler = (draft, ctx, source) => {
  if (!source.instanceId) return;
  const inst = instance(draft, source.instanceId);
  if (inst.location !== 'field' || inst.zone === null) return;
  if (inst.bonusAttack <= 0) return;
  inst.bonusAttack -= 1;
  emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
  const oppZ = opponentZoneFor(draft, inst.controller, inst.zone);
  const oppCid = oppZ ? draft.players[oppZ.player]?.zones[oppZ.zone]?.creature : null;
  if (oppCid) burnCreature(draft, ctx, oppCid, 1, source.player);
};

export const fernReplaceDiscount: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player || !payload.replaced) return;
  if (payload.cardId && ctx.catalog.getCard(payload.cardId)?.type !== 'creature') return;
  if (!oncePerTurn(draft, `fern:${source.player}`)) return;
  draft.armedFreePlays.push({ player: source.player, cardType: 'creature', exactCost: 1, expiresTurn: draft.turn });
};

export const flameKingBurnToTimeout: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (!oncePerTurn(draft, `flame_king:${source.player}`)) return;
  for (const opp of opponentsOf(draft, source.player)) {
    const oppP = draft.players[opp]!;
    if (oppP.deck.length > 0) {
      const bottomId = oppP.deck.pop()!;
      banishInstance(draft, ctx, bottomId);
      enqueueTrigger(draft, ctx, 'on_timeout', { player: source.player, targetPlayer: opp, instanceId: bottomId });
      break;
    }
  }
  void p;
};

export const flamePrincessMassBurn: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.heroOncePerGameUsed) return;
  p.heroOncePerGameUsed = true;
  for (const opp of opponentsOf(draft, source.player)) {
    for (const z of draft.players[opp]!.zones) {
      if (z.creature) burnCreature(draft, ctx, z.creature, 1, source.player);
    }
  }
};

export const footballDrawHeal: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (payload?.player !== source.player || !draft.activePlayers.includes(source.player)) return;
  const totalDrawn = draft.turnCounters[`cards_drawn:${source.player}`] ?? 0;
  if (totalDrawn < 2) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') {
    healCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const damaged = player(draft, source.player).zones.map((z) => z.creature).find((id) => id && draft.instances[id]!.damage > 0);
    if (damaged) healCreature(draft, ctx, damaged, 1);
  }
  const extraHeals = Math.min(payload?.count ?? 1, Math.max(0, totalDrawn - 1)) - 1;
  for (let i = 0; i < extraHeals; i += 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: null,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Футбол',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'any_creature' }],
        effect: { op: 'heal', target: { kind: 'choice', index: 0 }, amount: 1 },
        text: 'Снять 1 урон у выбранного существа?',
      },
    });
  }
};

export const ghostPrincessResurrectShuffle: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.heroOncePerGameUsed) return;
  p.heroOncePerGameUsed = true;
  const alive = alivePlayerIds(draft);
  if (alive.length === 0) return;
  queueGhostPrincessSelect(draft, ctx, source.player, alive, []);
};

function queueGhostPrincessSelect(
  draft: Draft<MatchState>,
  ctx: Ctx,
  casterId: string,
  remaining: string[],
  selected: string[],
): void {
  if (remaining.length === 0) {
    for (const pid of selected) {
      const pl = draft.players[pid];
      if (!pl || pl.eliminated) continue;
      const revivable = pl.discard.filter((id) => !draft.instances[id]?.cannotReturnFromDiscard);
      let creatures = 0;
      const revealedCreatures: string[] = [];
      for (let i = 0; i < 3 && revivable.length > 0; i++) {
        const rIdx = Math.floor(rngNext(draft.rng) * revivable.length);
        const id = revivable.splice(rIdx, 1)[0]!;
        pl.discard = pl.discard.filter((x) => x !== id);
        const inst = instance(draft, id);
        inst.location = 'hand';
        pl.hand.push(id);
        if (ctx.catalog.getCard(inst.cardId)?.type === 'creature') {
          creatures++;
          revealedCreatures.push(inst.cardId);
        }
        emit(ctx, { type: 'card_drawn', player: pid, count: 1 });
      }
      if (revealedCreatures.length > 0) {
        emit(ctx, { type: 'cards_revealed', player: pid, cardIds: revealedCreatures });
      }
      if (creatures > 0) healPlayer(draft, ctx, pid, creatures * 2);
      for (const id of pl.discard.splice(0)) {
        instance(draft, id).location = 'deck';
        pl.deck.push(id);
      }
      pl.deck = shuffle(draft.rng, pl.deck);
    }
    return;
  }
  const [cur, ...rest] = remaining;
  const nick = draft.players[cur!]?.nickname ?? cur!;
  ctx.frame.queue.push({
    player: casterId,
    beneficiary: casterId,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Принцесса Призрак',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'choose_option', options: ['include', 'skip'], label: `Включить игрока «${nick}» в воскрешение сброса?` }],
      mechanic: 'ghost_princess_select_step',
      params: { cur, rest, selected },
      text: 'Выбери, каких игроков включить.',
    },
  });
}

export const ghostPrincessSelectStep: MechanicHandler = (draft, ctx, source, params, choices) => {
  const cur = params?.cur as string | undefined;
  const rest = (params?.rest as string[] | undefined) ?? [];
  const selected = [...((params?.selected as string[] | undefined) ?? [])];
  const opt = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option');
  if (cur && opt?.option === 'include') selected.push(cur);
  queueGhostPrincessSelect(draft, ctx, source.player, rest, selected);
};

export const golbBurnImmunityAndCoin: MechanicHandler = (draft, ctx, source, _p, choices) => {
  if (!oncePerTurn(draft, `golb:${source.player}`)) return;
  const opt = choices?.find((c): c is Extract<TargetChoice, { kind: 'option' }> => c.kind === 'option');
  const creaturePick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  const landPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (opt?.option === 'Заморозь землю' || (!opt && landPick)) {
    if (landPick) freezeLand(draft, ctx, landPick.player, landPick.zone);
    return;
  }
  if (creaturePick) {
    burnCreature(draft, ctx, creaturePick.instanceId, 1, source.player);
    return;
  }
  const ownCid = player(draft, source.player).zones.find((z) => z.creature)?.creature;
  if (ownCid) burnCreature(draft, ctx, ownCid, 1, source.player);
};

export const hotDogPrincessTurnBuff: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  for (const z of player(draft, source.player).zones) {
    if (z.creature && draft.instances[z.creature]!.damage >= 5) {
      addBonus(draft, ctx, z.creature, 1, 0);
    }
  }
};

export const hunsonLifeChangeFreeze: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (payload?.player !== source.player) return;
  if (!oncePerTurn(draft, `hunson_freeze:${source.player}`)) return;
  const landPick = choices?.find((c) => c.kind === 'landscape');
  if (landPick?.kind === 'landscape') {
    freezeLand(draft, ctx, landPick.player, landPick.zone);
    return;
  }
  for (const pid of alivePlayerIds(draft)) {
    const idx = draft.players[pid]!.lands.findIndex((l) => !l.frozen);
    if (idx >= 0) {
      freezeLand(draft, ctx, pid, idx);
      break;
    }
  }
};

export const hunsonSacrificeBurn: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const creaturePick = choices?.find((c) => c.kind === 'creature');
  if (creaturePick?.kind === 'creature') destroyInstanceWithTriggers(draft, ctx, creaturePick.instanceId);
  const oppPick = choices?.find((c) => c.kind === 'player');
  const opp = oppPick?.kind === 'player' ? oppPick.playerId : opponentsOf(draft, source.player)[0];
  if (opp) burnPlayer(draft, ctx, opp, 1, source.player);
};

export const jamesBaxterMutualDraw: MechanicHandler = (draft, ctx, source, _p, choices) => {
  drawCards(draft, ctx, source.player, 1);
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  const targets = pick ? [pick.playerId] : opponentsOf(draft, source.player).slice(0, 1);
  for (const opp of targets) {
    if (!draft.players[opp] || draft.players[opp]!.eliminated) continue;
    ctx.frame.queue.push({
      player: opp,
      beneficiary: opp,
      instanceId: null,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Джеймс Бакстер',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        effect: { op: 'draw_cards', count: 1 },
        text: 'Джеймс Бакстер: взять 1 карту?',
      },
    });
  }
};

export const magicManSpellDraw: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const handPick = choices?.find((c) => c.kind === 'card');
  if (handPick?.kind === 'card') discardCardFromHand(draft, ctx, source.player, handPick.instanceId);
  drawCards(draft, ctx, source.player, 1);
};

export const marshallLeeDeathPing: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (payload?.player !== source.player || !draft.activePlayers.includes(source.player)) return;
  const pick = choices?.[0];
  if (pick?.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, null);
    return;
  }
  if (pick?.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, null);
    return;
  }
  const opp = opponentsOf(draft, source.player)[0];
  if (opp) dealToPlayer(draft, ctx, opp, 1, null);
};

export const meMowMillTimeout: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (!draft.activePlayers.includes(source.player) || !payload?.targetInstanceId) return;
  if (payload.amount !== 1) return;
  const targetInst = draft.instances[payload.targetInstanceId];
  if (!targetInst || targetInst.controller === source.player) return;
  const targetKey = `memow:${payload.targetInstanceId}`;
  if (!oncePerTurn(draft, targetKey)) return;
  const pick = choices?.find((c) => c.kind === 'player');
  if (pick?.kind === 'player') {
    const opp = draft.players[pick.playerId];
    if (opp && opp.deck.length > 0) {
      const bottomId = opp.deck.pop()!;
      banishInstance(draft, ctx, bottomId);
      enqueueTrigger(draft, ctx, 'on_timeout', { player: source.player, targetPlayer: opp.id, instanceId: bottomId });
    }
    return;
  }
  const opps = opponentsOf(draft, source.player).filter((pid) => !draft.players[pid]!.eliminated);
  if (opps.length === 1) {
    const opp = draft.players[opps[0]!]!;
    if (opp.deck.length > 0) {
      const bottomId = opp.deck.pop()!;
      banishInstance(draft, ctx, bottomId);
      enqueueTrigger(draft, ctx, 'on_timeout', { player: source.player, targetPlayer: opp.id, instanceId: bottomId });
    }
    return;
  }
  if (opps.length > 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: null,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Ми-Мяу',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'opponent_player', label: 'Выбери соперника, чтобы удалить нижнюю карту его колоды' }],
        mechanic: 'me_mow_mill_step',
        text: 'Удали из игры нижнюю карту колоды выбранного соперника.',
      },
    });
  }
};

export const meMowMillStep: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.find((c) => c.kind === 'player');
  if (pick?.kind !== 'player') return;
  const opp = draft.players[pick.playerId];
  if (opp && !opp.eliminated && opp.deck.length > 0) {
    const bottomId = opp.deck.pop()!;
    banishInstance(draft, ctx, bottomId);
    enqueueTrigger(draft, ctx, 'on_timeout', { player: source.player, targetPlayer: opp.id, instanceId: bottomId });
  }
};

export const mrFoxRevealZero: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const topId = p.deck[0]!;
  const inst = instance(draft, topId);
  const c = ctx.catalog.getCard(inst.cardId);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [inst.cardId] });
  if (c && c.cost === 0) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: null,
      cardId: inst.cardId,
      abilityIndex: 0,
      syntheticTitle: 'Мистер Лис',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        mechanic: 'mr_fox_take_step',
        params: { topId },
        text: `Взять «${c.name}» (стоимость 0) на руку?`,
      },
    });
  }
};

export const mrFoxTakeStep: MechanicHandler = (draft, ctx, source, params) => {
  const topId = params?.topId as string | undefined;
  const p = player(draft, source.player);
  if (!topId || p.deck[0] !== topId) return;
  p.deck.shift();
  const inst = instance(draft, topId);
  inst.location = 'hand';
  p.hand.push(topId);
  emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
};

export const musclePrincessBuffOrMove: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.zones.some((z) => Boolean(z.creature))) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: null,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Принцесса Мускул',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'own_creature', label: 'Положить ⚔ на дружественное существо?' }],
        effect: { op: 'stat_buff', target: { kind: 'choice', index: 0 }, stat: 'attack', amount: 1, duration: 'permanent' },
        text: 'Положи ⚔ на дружественное существо.',
      },
    });
  }
  const hasMovableOpp = opponentsOf(draft, source.player).some((oid) => {
    const op = draft.players[oid]!;
    return op.zones.some((z) => Boolean(z.creature)) && op.zones.some((z) => !z.creature);
  });
  if (hasMovableOpp) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: null,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Принцесса Мускул',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'opponent_creature', label: 'Переместить существо соперника на пустую землю?' }],
        mechanic: 'muscle_princess_move_step',
        text: 'Перемести существо соперника на пустую землю под его контролем.',
      },
    });
  }
};

export const musclePrincessMoveStep: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  if (inst.location !== 'field' || inst.zone === null) return;
  const opp = draft.players[inst.controller];
  if (!opp || opp.eliminated) return;
  const emptyZones = opp.zones.map((z, i) => (!z.creature ? i : -1)).filter((i) => i >= 0);
  if (emptyZones.length === 0) return;
  if (emptyZones.length === 1) {
    const dest = emptyZones[0]!;
    const from = inst.zone;
    moveZoneCreature(opp.zones[from]!, opp.zones[dest]!, inst.id);
    inst.zone = dest;
    inst.movedThisTurn = true;
    emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: from, toZone: dest });
    bumpCounter(draft, 'line_change', inst.controller);
    enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: inst.id, player: inst.controller, zone: dest });
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Принцесса Мускул',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'choose_option', options: emptyZones.map((z) => String(z + 1)), label: 'На какую пустую землю соперника переместить существо?' }],
      mechanic: 'shift_creature_to_adjacent_step',
      params: { creatureId: inst.id },
      text: 'Выбери пустую землю.',
    },
  });
};

export const orgalorgSacrificeDig: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const p = player(draft, source.player);
  const sacPick = choices?.find((c) => c.kind === 'creature');
  const sacId = sacPick?.kind === 'creature' ? sacPick.instanceId : p.zones.find((z) => z.creature)?.creature;
  if (!sacId) return;
  const sacAtk = computeEff(draft, ctx, sacId).attack;
  destroyInstanceWithTriggers(draft, ctx, sacId);
  while (p.deck.length > 0) {
    const topId = p.deck.shift()!;
    const inst = instance(draft, topId);
    const c = ctx.catalog.getCard(inst.cardId);
    if (c?.type === 'creature' && (c.attack ?? 0) > sacAtk) {
      const emptyZones = p.zones.map((z, i) => (z.creature === null ? i : -1)).filter((i) => i >= 0);
      if (emptyZones.length === 1) {
        const ez = emptyZones[0]!;
        inst.location = 'field';
        inst.zone = ez;
        inst.slot = 'creature';
        inst.playedTurn = draft.turn;
        inst.enteredThisTurn = true;
        addCreatureToZone(p.zones[ez]!, topId);
        emit(ctx, { type: 'card_played', player: source.player, instanceId: topId, cardId: inst.cardId, zone: ez, slot: 'creature', replacedInstanceId: null });
        bumpCounter(draft, 'creature_entered', source.player);
        enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: topId, cardId: inst.cardId, player: source.player, zone: ez });
        enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: topId, cardId: inst.cardId, player: source.player, cost: 0, zone: ez });
        break;
      }
      if (emptyZones.length > 1) {
        ctx.frame.queue.push({
          player: source.player,
          beneficiary: source.player,
          instanceId: topId,
          cardId: inst.cardId,
          abilityIndex: 0,
          syntheticTitle: 'Оргалог',
          syntheticAbility: {
            kind: 'passive',
            targets: [{ kind: 'own_landscape', filter: { empty: true }, label: `Выбери свободную землю для «${c.name}»` }],
            mechanic: 'play_free_card_to_land_step',
            params: { targetInstId: topId },
            text: 'Положи найденное существо на свободную землю под твоим контролем.',
          },
        });
        break;
      }
    }
    inst.location = 'discard';
    p.discard.push(topId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: topId, cardId: inst.cardId, from: 'deck' });
    noteDiscard(draft, ctx, source.player, { instanceId: topId, cardId: inst.cardId, from: 'deck' });
  }
};

export const partyGodMoveBuff: MechanicHandler = (draft, _ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player || !payload.instanceId) return;
  draft.turnBuffs.push({ instanceId: payload.instanceId, stat: 'attack', amount: 1, grantedOnTurn: draft.turn });
};

export const peppermintButlerLeavePing: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (payload?.player !== source.player) return;
  if (!oncePerTurn(draft, `peppermint_leave:${source.player}`)) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, null);
    return;
  }
  for (const opp of opponentsOf(draft, source.player)) {
    const target = draft.players[opp]!.zones.find((z) => z.creature)?.creature;
    if (target) {
      dealToCreature(draft, ctx, target, 2, null);
      break;
    }
  }
};

export const peppermintButlerLowHandPing: MechanicHandler = (draft, ctx, source, _p, choices) => {
  if (player(draft, source.player).hand.length > 1) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') dealToCreature(draft, ctx, pick.instanceId, 2, null);
};

export const princeGumballTimeoutDraw: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  if (!oncePerTurn(draft, `gumball_timeout:${source.player}`)) return;
  drawCards(draft, ctx, source.player, 1);
};

export const prismoLandVarietyBuff: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const types = new Set(draft.turnPlayedCardIds.map((cid) => ctx.catalog.getCard(cid)?.landType).filter(Boolean));
  if (types.size < 2) return;
  if (!oncePerTurn(draft, `prismo:${source.player}`)) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  const ownCid = pick?.kind === 'creature' ? pick.instanceId : player(draft, source.player).zones.find((z) => z.creature)?.creature;
  if (ownCid) addBonus(draft, ctx, ownCid, 1, 0);
};

export const simonPetrikovIceDraw: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player && !draft.activePlayers.includes(payload.player)) return;
  if (!oncePerTurn(draft, `simon:${source.player}`)) return;
  drawCards(draft, ctx, source.player, 1);
};

export const snailLowLifeDraw: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  const lives = currentLives(draft, source.player);
  if (lives <= 5) drawCards(draft, ctx, source.player, 2);
  else if (lives <= 15) drawCards(draft, ctx, source.player, 1);
};

export const starchyBanishDraw: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.find((c) => c.kind === 'card');
  if (pick?.kind === 'card') {
    banishInstance(draft, ctx, pick.instanceId);
    drawCards(draft, ctx, source.player, 1);
  }
};

export const theLichHandAdvantage: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  const eligible = opponentsOf(draft, source.player).filter((oid) => p.hand.length > draft.players[oid]!.hand.length);
  if (eligible.length === 0) return;
  if (eligible.length === 1) {
    dealToPlayer(draft, ctx, eligible[0]!, 1, null);
    healPlayer(draft, ctx, source.player, 1);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Лич',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'opponent_player', label: 'Выбери соперника с меньшим числом карт на руке' }],
      mechanic: 'the_lich_hit_step',
      text: 'Нанеси ему 1 урон и восстанови 1 жизнь.',
    },
  });
};

export const theLichHitStep: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'player') return;
  if (player(draft, source.player).hand.length <= (draft.players[pick.playerId]?.hand.length ?? 99)) return;
  dealToPlayer(draft, ctx, pick.playerId, 1, null);
  healPlayer(draft, ctx, source.player, 1);
};

export const theLichSacrificeAction: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.find((c) => c.kind === 'creature');
  const sacId = pick?.kind === 'creature' ? pick.instanceId : player(draft, source.player).zones.find((z) => z.creature)?.creature;
  if (!sacId) return;
  destroyInstanceWithTriggers(draft, ctx, sacId);
  const p = player(draft, source.player);
  p.actions += 1;
  emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
};

export const turtlePrincessPreventDamage: MechanicHandler = (draft, ctx, _source, _p, choices) => {
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') {
    const inst = instance(draft, pick.instanceId);
    if (inst.bonusAttack > 0) {
      inst.bonusAttack -= 1;
      inst.shield += 1;
      emit(ctx, { type: 'bonus_changed', instanceId: inst.id, cardId: inst.cardId, bonusAttack: inst.bonusAttack, bonusDefense: inst.bonusDefense });
      emit(ctx, { type: 'shield_changed', instanceId: inst.id, cardId: inst.cardId, shield: inst.shield });
    }
  }
};

export const vampireKingHealRedirect: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player || !payload.instanceId || !payload.amount || payload.amount <= 0) return;
  const healedInst = draft.instances[payload.instanceId];
  if (!healedInst || healedInst.location !== 'field') return;
  const hasOther = alivePlayerIds(draft).some((pid) =>
    draft.players[pid]!.zones.some((z) => z.creature && z.creature !== payload.instanceId),
  );
  if (!hasOther) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: null,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Король Вампиров',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'any_creature', filter: { excludeIds: [payload.instanceId] }, label: `Вместо лечения нанести ${payload.amount} урона другому существу?` }],
      mechanic: 'vampire_king_redirect_step',
      params: { healedId: payload.instanceId, amount: payload.amount },
      text: 'Можешь вместо восстановления здоровья нанести столько же урона другому существу.',
    },
  });
};

export const vampireKingRedirectStep: MechanicHandler = (draft, ctx, _source, params, choices) => {
  const healedId = params?.healedId as string | undefined;
  const amount = Number(params?.amount ?? 0);
  const pick = choices?.[0];
  if (!healedId || amount <= 0 || !pick || pick.kind !== 'creature') return;
  const healedInst = draft.instances[healedId];
  if (healedInst && healedInst.location === 'field') healedInst.damage += amount;
  dealToCreature(draft, ctx, pick.instanceId, amount, null);
};

export const vampireKingSelfDamagePing: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const key = `vk_ping:${source.player}`;
  const used = draft.turnCounters[key] ?? 0;
  if (used >= 3) return;
  draft.turnCounters[key] = used + 1;
  const ownPick = choices?.find((c) => c.kind === 'creature');
  const oppPick = choices?.filter((c) => c.kind === 'creature')[1];
  if (ownPick?.kind === 'creature') dealToCreature(draft, ctx, ownPick.instanceId, 2, null);
  if (oppPick?.kind === 'creature') dealToCreature(draft, ctx, oppPick.instanceId, 2, null);
};

export const HERO_AND_PASSIVE_EXPANSION_MECHANICS: Record<string, MechanicHandler> = {
  // 12 passives
  play_restriction: noopPassive,
  frozen_dead_ite_ice_land: noopPassive,
  demonolopendara_burn: demonolopendaraBurn,
  prizrachnaya_pechnaya_burn: prizrachnayaPechnayaBurn,
  friendly_shot_actions: friendlyShotActions,
  feeling_flame_burn: feelingFlameBurn,
  lava_ants_buff: lavaAntsBuff,
  phoenix_fire_storm_burn: phoenixFireStormBurn,
  phoenix_form_resurrect: phoenixFormResurrect,

  // 49 heroes
  adult_finn_turn_token: adultFinnTurnToken,
  adult_finn_unleash: adultFinnUnleash,
  baby_finn_and_jake_buff: babyFinnAndJakeBuff,
  banana_guard_aura: noopPassive,
  banana_man_bottom_peek: bananaManBottomPeek,
  banana_man_resolve_step: bananaManResolveStep,
  betty_notes_play: bettyNotesPlay,
  charlie_move_adjacent: charlieMoveAdjacent,
  cmr_mill_pie_creature: cmrMillPieCreature,
  cinnamon_bun_swap_heal: cinnamonBunSwapHeal,
  clarence_ghost_draw: clarenceGhostDraw,
  cosmic_owl_place_step: cosmicOwlPlaceStep,
  cosmic_owl_reorder: cosmicOwlReorder,
  darren_flip_land: darrenFlipLand,
  death_flip_land_burn: deathFlipLandBurn,
  deer_banish_higher_def: deerBanishHigherDef,
  don_john_grant_burn_floop: donJohnGrantBurnFloop,
  don_john_burn_facing: donJohnBurnFacing,
  fern_replace_discount: fernReplaceDiscount,
  flame_king_burn_to_timeout: flameKingBurnToTimeout,
  flame_princess_mass_burn: flamePrincessMassBurn,
  football_draw_heal: footballDrawHeal,
  ghost_princess_resurrect_shuffle: ghostPrincessResurrectShuffle,
  ghost_princess_select_step: ghostPrincessSelectStep,
  golb_burn_immunity: noopPassive,
  golb_burn_immunity_and_coin: golbBurnImmunityAndCoin,
  goose_goose_letter_discount: noopPassive,
  grob_gob_glob_grod_aura: noopPassive,
  hot_dog_princess_turn_buff: hotDogPrincessTurnBuff,
  hunson_life_change_freeze: hunsonLifeChangeFreeze,
  hunson_sacrifice_burn: hunsonSacrificeBurn,
  ice_queen_aura: noopPassive,
  james_baxter_mutual_draw: jamesBaxterMutualDraw,
  king_of_mars_coin_save: noopPassive,
  king_of_ooo_non_hand_discount: noopPassive,
  magic_man_spell_draw: magicManSpellDraw,
  marshall_lee_death_ping: marshallLeeDeathPing,
  me_mow_mill_timeout: meMowMillTimeout,
  me_mow_mill_step: meMowMillStep,
  mr_fox_reveal_zero: mrFoxRevealZero,
  mr_fox_take_step: mrFoxTakeStep,
  muscle_princess_buff_or_move: musclePrincessBuffOrMove,
  muscle_princess_move_step: musclePrincessMoveStep,
  orgalorg_sacrifice_dig: orgalorgSacrificeDig,
  party_god_move_buff: partyGodMoveBuff,
  patient_saint_pimm_ice_win: noopPassive,
  pimm_redirect_freeze_step: pimmRedirectFreezeStep,
  peppermint_butler_leave_ping: peppermintButlerLeavePing,
  peppermint_butler_low_hand_ping: peppermintButlerLowHandPing,
  prince_gumball_timeout_draw: princeGumballTimeoutDraw,
  prismo_land_variety_buff: prismoLandVarietyBuff,
  ricardio_lethal_save: noopPassive,
  simon_petrikov_ice_draw: simonPetrikovIceDraw,
  snail_low_life_draw: snailLowLifeDraw,
  starchy_banish_draw: starchyBanishDraw,
  the_lich_hand_advantage: theLichHandAdvantage,
  the_lich_hit_step: theLichHitStep,
  the_lich_sacrifice_action: theLichSacrificeAction,
  turtle_princess_prevent_damage: turtlePrincessPreventDamage,
  vampire_king_heal_redirect: vampireKingHealRedirect,
  vampire_king_redirect_step: vampireKingRedirectStep,
  vampire_king_self_damage_ping: vampireKingSelfDamagePing,
};
