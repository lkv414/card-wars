import type { Draft } from 'immer';
import { dealToPlayer, killInstance, resetInstanceState } from './damage';
import { finishMatch } from './finish';
import { addCreatureToZone, clearZoneSlot, emit, inPlayInstanceIds, instance, player, zoneBuildings, zoneCreatures } from './util';
import type { Ctx } from './util';
import { opponentsOf, teamOf } from './zones';
import { computeEff } from './stats';
import { drainTriggers, enqueueLeavePlay, enqueueTrigger } from './mechanics/dispatch';
import { bumpCounter, noteDiscard } from './mechanics/effects';
import { mutedInstanceIds } from './mechanics/modifiers';
import type { CardData, MatchState, PlayerId } from './types';

/** Whether accumulated damage destroys a unit under the match's lethal-damage rule (`>=` default, `>` when `lethalExceedsDefense`). */
export function isLethalDamage(
  state: Pick<MatchState, 'lethalExceedsDefense'>,
  damage: number,
  defense: number,
): boolean {
  return state.lethalExceedsDefense ? damage > defense : damage >= defense;
}

/** Creatures (and buildings with defense, e.g. Батутный домик) on the field with lethal damage. */
function findDestroyed(draft: Draft<MatchState>, ctx: Ctx): string[] {
  const dead: string[] = [];
  for (const id of inPlayInstanceIds(draft)) {
    const inst = instance(draft, id);
    if (inst.location !== 'field') continue;
    const card: CardData | undefined = ctx.catalog.getCard(inst.cardId);
    if (!card) continue;
    if (card.type !== 'creature' && !(card.type === 'building' && card.defense !== undefined)) continue;
    const eff = computeEff(draft, ctx, id);
    if (isLethalDamage(draft, inst.damage, eff.defense)) dead.push(id);
  }
  return dead;
}

/** Destroy a field card AND enqueue on_leave_play / on_death / creature_died triggers (respecting Сено на выброс in combat). */
export function destroyInstanceWithTriggers(
  draft: Draft<MatchState>,
  ctx: Ctx,
  id: string,
  opts?: { muted?: Set<string> },
): boolean {
  const pre = instance(draft, id);
  if (pre.location !== 'field' && pre.location !== 'companion') return false;
  // Сено на выброс (hay-is-for-horses-2b9c651): during combat phase, heal all damage instead of leaving play.
  if (draft.phase === 'combat' && draft.armedCombatSaves?.some((s) => s.instanceId === id && s.expiresTurn >= draft.turn)) {
    draft.armedCombatSaves = draft.armedCombatSaves.filter((s) => s.instanceId !== id);
    const healed = pre.damage;
    pre.damage = 0;
    if (healed > 0) emit(ctx, { type: 'creature_healed', instanceId: id, amount: healed });
    return false;
  }
  const muted = opts?.muted ?? mutedInstanceIds(draft, ctx);
  const prevZone = pre.zone;
  const prevController = pre.controller;
  const prevBurns = pre.burnTokens ?? 0;
  const wasFlipped = pre.flipped;
  const prevLinkedLand = pre.linkedLand ? { ...pre.linkedLand } : undefined;
  const wasMuted = muted.has(id);
  for (const attId of pre.attached ?? []) {
    const attInst = draft.instances[attId];
    if (!attInst) continue;
    const attCard = ctx.catalog.getCard(attInst.cardId);
    if (attCard?.abilities?.some((a) => a.mechanic === 'will_death_curse')) {
      dealToPlayer(draft, ctx, prevController, 4, attId);
    }
  }
  const inst = killInstance(draft, ctx, id);
  const card = ctx.catalog.getCard(inst.cardId);
  emit(ctx, { type: 'creature_destroyed', instanceId: id, cardId: inst.cardId });
  noteDiscard(draft, ctx, inst.owner ?? prevController, { instanceId: id, cardId: inst.cardId, from: 'field' });
  if (card?.type === 'creature') {
    bumpCounter(draft, 'creature_died', prevController);
  }
  enqueueLeavePlay(draft, ctx, id, inst.cardId, prevController, prevZone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
  const abilityIndex = !wasMuted
    ? (card?.abilities?.findIndex((a) => a.kind === 'passive' && a.trigger === 'on_death') ?? -1)
    : -1;
  const deathPayload = {
    instanceId: id,
    cardId: inst.cardId,
    player: prevController,
    killerInstanceId: draft.lastHits[id] ?? undefined,
    cost: card?.cost ?? 0,
    zone: prevZone,
    burnTokens: prevBurns,
    wasFlipped,
  };
  if (card && abilityIndex >= 0) {
    ctx.frame.queue.push({
      player: prevController,
      instanceId: id,
      cardId: inst.cardId,
      abilityIndex,
      trigger: 'on_death',
      payload: deathPayload,
    });
  }
  if (card?.type === 'creature') {
    enqueueTrigger(draft, ctx, 'on_death', deathPayload);
  }
  return true;
}

/**
 * Resolve destruction to a fixpoint.
 */
export function processDeaths(draft: Draft<MatchState>, ctx: Ctx): void {
  for (let guard = 0; guard < 200; guard++) {
    const dead = findDestroyed(draft, ctx);
    if (dead.length === 0) return;
    const muted = mutedInstanceIds(draft, ctx);
    let anyKilled = false;
    for (const id of dead) {
      if (destroyInstanceWithTriggers(draft, ctx, id, { muted })) anyKilled = true;
    }
    if (!anyKilled) return;
  }
}

/** Remove every member of a team from the game (docs/RULES.md). */
export function eliminateTeam(
  draft: Draft<MatchState>,
  ctx: Ctx,
  teamId: string,
): void {
  const team = draft.teams?.[teamId];
  if (!team || team.eliminated) return;
  team.eliminated = true;
  for (const pid of team.playerIds) {
    if (!draft.players[pid]!.eliminated) eliminatePlayer(draft, ctx, pid);
  }
}

/** Remove an eliminated player's board, hand, deck, and discard from the game; return temporarily borrowed creatures to their alive owners. */
export function eliminatePlayer(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  const p = player(draft, playerId);
  if (p.eliminated) return;
  p.eliminated = true;
  if (!draft.eliminationOrder) draft.eliminationOrder = [];
  if (!draft.eliminationOrder.includes(playerId)) {
    draft.eliminationOrder.push(playerId);
  }

  // Return any creatures temporarily borrowed BY this player back to their original owner (if alive).
  for (const b of [...draft.borrowedCreatures]) {
    const inst = draft.instances[b.instanceId];
    if (!inst) continue;
    if (inst.controller === playerId && b.owner !== playerId) {
      if (inst.location === 'field' && inst.zone !== null && zoneCreatures(p.zones[inst.zone]!).includes(b.instanceId)) {
        clearZoneSlot(p.zones[inst.zone]!, 'creature', b.instanceId);
      }
      const ownerP = draft.players[b.owner];
      if (ownerP && !ownerP.eliminated) {
        const backZone = ownerP.zones[b.zone];
        if (backZone && !backZone.creature) {
          addCreatureToZone(backZone, b.instanceId);
          inst.controller = b.owner;
          inst.zone = b.zone;
        } else {
          const cardOwnerId = inst.owner ?? b.owner;
          const cardOwner = draft.players[cardOwnerId];
          inst.zone = null;
          inst.slot = null;
          resetInstanceState(inst);
          if (cardOwner && !cardOwner.eliminated) {
            inst.location = 'discard';
            cardOwner.discard.push(b.instanceId);
          } else {
            inst.location = 'removed';
          }
        }
      } else {
        dropStack(draft, b.instanceId);
        inst.location = 'removed';
        inst.zone = null;
        inst.slot = null;
      }
      draft.borrowedCreatures = draft.borrowedCreatures.filter((x) => x !== b);
    }
  }

  const revertLinkedLandOnElim = (inst: ReturnType<typeof instance>): void => {
    const link = inst.linkedLand;
    if (!link || link.player === playerId) return;
    const other = draft.players[link.player];
    const land = other?.lands[link.zone];
    if (other && !other.eliminated && land && land.flipped) {
      land.flipped = false;
      emit(ctx, { type: 'land_changed', player: link.player, zone: link.zone, change: 'unflipped' });
    }
    delete inst.linkedLand;
  };

  for (const zone of p.zones) {
    for (const cid of zoneCreatures(zone)) {
      dropStack(draft, cid);
      const inst = instance(draft, cid);
      revertLinkedLandOnElim(inst);
      inst.location = 'removed';
      inst.zone = null;
      inst.slot = null;
    }
    zone.creature = null;
    zone.creatures = [];
    for (const bid of zoneBuildings(zone)) {
      dropStack(draft, bid);
      const inst = instance(draft, bid);
      revertLinkedLandOnElim(inst);
      inst.location = 'removed';
      inst.zone = null;
      inst.slot = null;
    }
    zone.building = null;
    zone.buildings = [];
  }
  if (p.companion) {
    dropStack(draft, p.companion);
    const compInst = instance(draft, p.companion);
    compInst.location = 'removed';
    compInst.zone = null;
    compInst.slot = null;
    p.companion = null;
  }
  for (const id of [...p.hand, ...p.deck, ...p.discard]) {
    const inst = draft.instances[id];
    if (inst) {
      inst.location = 'removed';
      inst.zone = null;
      inst.slot = null;
    }
  }
  p.hand = [];
  p.deck = [];
  p.discard = [];
  p.burnTokens = 0;
  p.actions = 0;
  for (const land of p.lands) {
    land.iceTokens = 0;
    land.frozen = false;
  }
  delete draft.revealed[playerId];
  delete draft.peeks[playerId];
  for (const eff of draft.landFlipEffects) {
    if (eff.untilPlayer === playerId && eff.owner !== playerId) {
      const other = draft.players[eff.owner];
      const land = other?.lands[eff.zone];
      if (other && !other.eliminated && land && land.flipped === eff.down) {
        land.flipped = !eff.down;
        emit(ctx, { type: 'land_changed', player: eff.owner, zone: eff.zone, change: eff.down ? 'unflipped' : 'flipped' });
      }
    }
  }
  draft.landFlipEffects = draft.landFlipEffects.filter((e) => e.owner !== playerId && e.untilPlayer !== playerId);
  if (draft.pending && (draft.pending.player === playerId || draft.pending.current.player === playerId)) {
    draft.pending = null;
  }
  emit(ctx, { type: 'player_eliminated', player: playerId });
}

/** Attached and absorbed cards under an eliminated host leave the game cleanly. */
function dropStack(draft: Draft<MatchState>, hostId: string): void {
  const host = draft.instances[hostId];
  if (!host) return;
  for (const id of [...(host.attached ?? []), ...(host.absorbed ?? [])]) {
    const sub = draft.instances[id];
    if (sub) {
      sub.location = 'removed';
      sub.zone = null;
      sub.slot = null;
    }
  }
  delete host.attached;
  delete host.absorbed;
}

/** Standard post-effect batch: deaths, elimination/win check, trigger drain (fixpoint). */
export function afterEffects(draft: Draft<MatchState>, ctx: Ctx): void {
  for (let pass = 0; pass < 16; pass++) {
    processDeaths(draft, ctx);
    if (draft.status === 'finished') return;

    // Immediate hero win check (e.g. Billy: opponent's deck is empty).
    for (const pid of draft.order) {
      const p = draft.players[pid];
      if (!p || p.eliminated) continue;
      const hero = ctx.catalog.getHero(p.heroId);
      const hAbs = [...(hero?.ability ? [hero.ability] : []), ...(hero?.abilities ?? [])];
      const winsOnEmptyDeck = hAbs.some((a) => {
        const effs = Array.isArray(a.effect) ? a.effect : a.effect ? [a.effect] : [];
        return effs.some((e) => e.op === 'win_if_opponents_deck_empty');
      });
      if (winsOnEmptyDeck) {
        const opps = opponentsOf(draft, pid);
        if (opps.length > 0 && opps.every((oid) => draft.players[oid]!.deck.length === 0)) {
          const winTeam = teamOf(draft, pid);
          finishMatch(draft, ctx, winTeam ? [...winTeam.playerIds] : [pid], 'elimination');
          return;
        }
      }
    }

    if (draft.teams) {
      for (const team of Object.values(draft.teams)) {
        if (!team.eliminated && team.lives <= 0) eliminateTeam(draft, ctx, team.id);
      }
      const aliveTeams = Object.values(draft.teams).filter((team) => !team.eliminated);
      if (aliveTeams.length <= 1) {
        finishMatch(
          draft,
          ctx,
          aliveTeams.flatMap((team) => [...team.playerIds]),
          'elimination',
        );
        drainTriggers(draft, ctx);
        return;
      }
    } else {
      const justEliminated: PlayerId[] = [];
      for (const pid of draft.order) {
        const p = draft.players[pid]!;
        if (!p.eliminated && p.lives <= 0) {
          eliminatePlayer(draft, ctx, pid);
          justEliminated.push(pid);
        }
      }
      if (justEliminated.length > 0) {
        const alive = draft.order.filter((pid) => !draft.players[pid]!.eliminated);
        if (alive.length <= 1) {
          finishMatch(draft, ctx, alive, 'elimination');
          return;
        }
      }
    }

    drainTriggers(draft, ctx);
    if (draft.pending || (draft as MatchState).status === 'finished') return;

    const hasNewDead =
      findDestroyed(draft, ctx).length > 0 ||
      draft.order.some((pid) => {
        const p = draft.players[pid]!;
        return !p.eliminated && p.lives <= 0;
      });
    if (!hasNewDead && ctx.frame.queue.length === 0) return;
  }
  // Final safety pass so no 0-HP unit/player lingers if loop limit is hit.
  processDeaths(draft, ctx);
  if (!draft.teams) {
    for (const pid of draft.order) {
      const p = draft.players[pid]!;
      if (!p.eliminated && p.lives <= 0) eliminatePlayer(draft, ctx, pid);
    }
    const alive = draft.order.filter((pid) => !draft.players[pid]!.eliminated);
    if (alive.length <= 1) finishMatch(draft, ctx, alive, 'elimination');
  }
}
