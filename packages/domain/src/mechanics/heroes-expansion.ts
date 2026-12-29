import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../damage';
import { destroyInstanceWithTriggers } from '../deaths';
import { drawCards } from '../draw';
import { rngNext } from '../rng';
import { computeEff } from '../stats';
import type { MatchState } from '../types';
import { emit, instance, player } from '../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../zones';
import { enqueueTrigger } from './dispatch';
import { bumpCounter } from './effects';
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

export const friendlyShotActions: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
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
  me.actions += 1;
  emit(ctx, { type: 'actions_changed', player: source.player, actions: me.actions });
};

export const feelingFlameBurn: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const pick = choices?.[0];
  if (pick?.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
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
  const p = player(draft, source.player);
  const deadCreatures = p.discard.filter((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'creature');
  let placed = 0;
  for (const id of deadCreatures.slice(-2)) {
    const emptyZone = p.zones.findIndex((z) => z.creature === null);
    if (emptyZone < 0) break;
    p.discard = p.discard.filter((x) => x !== id);
    const inst = instance(draft, id);
    inst.location = 'field';
    inst.zone = emptyZone;
    inst.slot = 'creature';
    inst.damage = 0;
    inst.flipped = false;
    p.zones[emptyZone]!.creature = id;
    emit(ctx, { type: 'card_moved', player: source.player, instanceId: id, fromZone: -1, toZone: emptyZone });
    bumpCounter(draft, 'creature_entered', source.player);
    enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: id, cardId: inst.cardId, player: source.player, zone: emptyZone });
    placed++;
  }
  void placed;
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

export const bananaManBottomPeek: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const p = player(draft, source.player);
  if (p.deck.length === 0) return;
  const bottomId = p.deck.pop()!;
  const opt = choices?.find((c) => c.kind === 'option');
  if (opt?.kind === 'option' && opt.option === 'discard') {
    const inst = instance(draft, bottomId);
    inst.location = 'discard';
    p.discard.push(bottomId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: bottomId, cardId: inst.cardId, from: 'deck' });
  } else {
    p.deck.unshift(bottomId);
  }
};

export const bettyNotesPlay: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (!p.researchNotes) {
    // Initialize up to 5 distinct spells from deck on first activation
    const seen = new Set<string>();
    const notes: string[] = [];
    for (const id of [...p.deck]) {
      const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
      if (c?.type === 'spell' && !seen.has(c.id)) {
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
  inst.location = 'hand';
  p.hand.push(chosenId);
  draft.armedFreePlays.push({ player: source.player, maxCost: 99, expiresTurn: draft.turn });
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
    if (land && !land.flipped) {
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
  const idx = draft.players[opp]!.lands.findIndex((l) => !l.flipped);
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
  land.flipped = true;
  emit(ctx, { type: 'land_changed', player: landPick.player, zone: landPick.zone, change: 'flipped' });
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
  const draws = draft.turnCounters[`draws:${source.player}`] ?? 0;
  draft.turnCounters[`draws:${source.player}`] = draws + 1;
  if (draws < 1) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') {
    healCreature(draft, ctx, pick.instanceId, 1);
    return;
  }
  const damaged = player(draft, source.player).zones.map((z) => z.creature).find((id) => id && draft.instances[id]!.damage > 0);
  if (damaged) healCreature(draft, ctx, damaged, 1);
};

export const ghostPrincessResurrectShuffle: MechanicHandler = (draft, ctx, source) => {
  const p = player(draft, source.player);
  if (p.heroOncePerGameUsed) return;
  p.heroOncePerGameUsed = true;
  for (const pid of draft.order) {
    const pl = draft.players[pid]!;
    if (pl.eliminated) continue;
    let creatures = 0;
    for (let i = 0; i < 3 && pl.discard.length > 0; i++) {
      const idx = Math.floor(rngNext(draft.rng) * pl.discard.length);
      const id = pl.discard.splice(idx, 1)[0]!;
      const inst = instance(draft, id);
      inst.location = 'hand';
      pl.hand.push(id);
      if (ctx.catalog.getCard(inst.cardId)?.type === 'creature') creatures++;
      emit(ctx, { type: 'card_drawn', player: pid, count: 1 });
    }
    if (creatures > 0) healPlayer(draft, ctx, pid, creatures * 2);
    for (const id of pl.discard.splice(0)) {
      instance(draft, id).location = 'deck';
      pl.deck.push(id);
    }
  }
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

export const jamesBaxterMutualDraw: MechanicHandler = (draft, ctx, source) => {
  drawCards(draft, ctx, source.player, 1);
  const opp = opponentsOf(draft, source.player)[0];
  if (opp) drawCards(draft, ctx, opp, 1);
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
  const opp = draft.players[pick?.kind === 'player' ? pick.playerId : targetInst.controller];
  if (opp && opp.deck.length > 0) {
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
  if (c && c.cost === 0) {
    p.deck.shift();
    inst.location = 'hand';
    p.hand.push(topId);
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  }
};

export const musclePrincessBuffOrMove: MechanicHandler = (draft, ctx, source, _p, choices) => {
  const ownCreature = choices?.find((c) => c.kind === 'creature');
  if (ownCreature?.kind === 'creature') {
    const inst = instance(draft, ownCreature.instanceId);
    if (inst.controller === source.player) {
      addBonus(draft, ctx, ownCreature.instanceId, 1, 1);
      return;
    }
    const opp = draft.players[inst.controller]!;
    const emptyZone = opp.zones.findIndex((z) => z.creature === null);
    if (emptyZone >= 0 && inst.zone !== null) {
      const prevZone = inst.zone;
      opp.zones[prevZone]!.creature = null;
      opp.zones[emptyZone]!.creature = inst.id;
      inst.zone = emptyZone;
      inst.movedThisTurn = true;
      emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: prevZone, toZone: emptyZone });
    }
  }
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
      const emptyZone = p.zones.findIndex((z) => z.creature === null);
      if (emptyZone >= 0) {
        inst.location = 'field';
        inst.zone = emptyZone;
        inst.slot = 'creature';
        p.zones[emptyZone]!.creature = topId;
        emit(ctx, { type: 'card_moved', player: source.player, instanceId: topId, fromZone: -1, toZone: emptyZone });
        bumpCounter(draft, 'creature_entered', source.player);
        enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: topId, cardId: inst.cardId, player: source.player, zone: emptyZone });
        break;
      }
    }
    inst.location = 'discard';
    p.discard.push(topId);
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: topId, cardId: inst.cardId, from: 'deck' });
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

export const simonPetrikovIceDraw: MechanicHandler = (draft, ctx, source) => {
  if (!oncePerTurn(draft, `simon:${source.player}`)) return;
  drawCards(draft, ctx, source.player, 1);
};

export const snailLowLifeDraw: MechanicHandler = (draft, ctx, source, _p, _c, payload) => {
  if (payload?.player !== source.player) return;
  const p = player(draft, source.player);
  if (p.lives <= 5) drawCards(draft, ctx, source.player, 2);
  else if (p.lives <= 15) drawCards(draft, ctx, source.player, 1);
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
  const opp = opponentsOf(draft, source.player).find((oid) => p.hand.length > draft.players[oid]!.hand.length);
  if (!opp) return;
  dealToPlayer(draft, ctx, opp, 1, null);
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

export const vampireKingHealRedirect: MechanicHandler = (draft, ctx, source, _p, choices, payload) => {
  if (payload?.player !== source.player || !payload.amount) return;
  const pick = choices?.find((c) => c.kind === 'creature');
  if (pick?.kind === 'creature') dealToCreature(draft, ctx, pick.instanceId, payload.amount, null);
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
  betty_notes_play: bettyNotesPlay,
  cmr_mill_pie_creature: cmrMillPieCreature,
  cinnamon_bun_swap_heal: cinnamonBunSwapHeal,
  clarence_ghost_draw: clarenceGhostDraw,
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
  mr_fox_reveal_zero: mrFoxRevealZero,
  muscle_princess_buff_or_move: musclePrincessBuffOrMove,
  orgalorg_sacrifice_dig: orgalorgSacrificeDig,
  party_god_move_buff: partyGodMoveBuff,
  patient_saint_pimm_ice_win: noopPassive,
  peppermint_butler_leave_ping: peppermintButlerLeavePing,
  peppermint_butler_low_hand_ping: peppermintButlerLowHandPing,
  prince_gumball_timeout_draw: princeGumballTimeoutDraw,
  prismo_land_variety_buff: prismoLandVarietyBuff,
  ricardio_lethal_save: noopPassive,
  simon_petrikov_ice_draw: simonPetrikovIceDraw,
  snail_low_life_draw: snailLowLifeDraw,
  starchy_banish_draw: starchyBanishDraw,
  the_lich_hand_advantage: theLichHandAdvantage,
  the_lich_sacrifice_action: theLichSacrificeAction,
  turtle_princess_prevent_damage: turtlePrincessPreventDamage,
  vampire_king_heal_redirect: vampireKingHealRedirect,
  vampire_king_self_damage_ping: vampireKingSelfDamagePing,
};
