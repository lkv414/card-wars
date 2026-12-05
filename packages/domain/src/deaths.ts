import type { Draft } from 'immer';
import { killInstance } from './damage';
import { finishMatch } from './finish';
import { emit, inPlayInstanceIds, instance, player } from './util';
import type { Ctx } from './util';
import { computeEff } from './stats';
import { drainTriggers, enqueueLeavePlay, enqueueTrigger } from './mechanics/dispatch';
import { bumpCounter } from './mechanics/effects';
import { mutedInstanceIds } from './mechanics/modifiers';
import type { CardData, MatchState, PlayerId } from './types';

/** Creatures on the field with damage >= effective defense. */
function findDestroyed(draft: Draft<MatchState>, ctx: Ctx): string[] {
  const dead: string[] = [];
  for (const id of inPlayInstanceIds(draft)) {
    const inst = instance(draft, id);
    if (inst.location !== 'field') continue;
    const card: CardData | undefined = ctx.catalog.getCard(inst.cardId);
    if (!card || card.type !== 'creature') continue;
    const eff = computeEff(draft, ctx, id);
    if (inst.damage >= eff.defense) dead.push(id);
  }
  return dead;
}

/**
 * Resolve destruction to a fixpoint (on-death mechanics return with mechanics v2,
 * docs/TECH.md #2; the loop stays for that future).
 */
export function processDeaths(draft: Draft<MatchState>, ctx: Ctx): void {
  for (let guard = 0; guard < 200; guard++) {
    const dead = findDestroyed(draft, ctx);
    if (dead.length === 0) return;
    const muted = mutedInstanceIds(draft, ctx);
    for (const id of dead) {
      const pre = instance(draft, id);
      const prevZone = pre.zone;
      const prevController = pre.controller;
      const prevBurns = pre.burnTokens ?? 0;
      const wasFlipped = pre.flipped;
      const wasMuted = muted.has(id);
      const inst = killInstance(draft, ctx, id);
      emit(ctx, { type: 'creature_destroyed', instanceId: id, cardId: inst.cardId });
      bumpCounter(draft, 'creature_died', prevController);
      enqueueLeavePlay(draft, ctx, id, inst.cardId, prevController, prevZone, wasMuted, prevBurns, wasFlipped);
      // on_death enqueued directly: the source is already in the discard, so
      // the live-source scan cannot see it (docs/MECHANICS-V2.md §2B).
      const card = ctx.catalog.getCard(inst.cardId);
      const abilityIndex = !wasMuted
        ? (card?.abilities?.findIndex((a) => a.kind === 'passive' && a.trigger === 'on_death') ?? -1)
        : -1;
      const deathPayload = {
        instanceId: id,
        cardId: inst.cardId,
        player: prevController,
        killerInstanceId: draft.lastHits[id] ?? undefined,
        cost: ctx.catalog.getCard(inst.cardId)?.cost ?? 0,
        zone: prevZone,
        burnTokens: prevBurns,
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
      // Live sources reacting to another card's death (docs §H10): their
      // conditions (if_payload_*) gate execution.
      enqueueTrigger(draft, ctx, 'on_death', deathPayload);
    }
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

/** Remove a player's field cards and companion from the game (docs/RULES.md). */
export function eliminatePlayer(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  const p = player(draft, playerId);
  p.eliminated = true;
  for (const zone of p.zones) {
    for (const slot of ['creature', 'building'] as const) {
      const id = zone[slot];
      if (id) {
        dropAttached(draft, id);
        instance(draft, id).location = 'removed';
        zone[slot] = null;
      }
    }
  }
  if (p.companion) {
    dropAttached(draft, p.companion);
    instance(draft, p.companion).location = 'removed';
    p.companion = null;
  }
  emit(ctx, { type: 'player_eliminated', player: playerId });
}

/** Attached cards are already out of the game; detach the list from the host. */
function dropAttached(draft: Draft<MatchState>, hostId: string): void {
  delete draft.instances[hostId]?.attached;
}

/** Standard post-effect batch: deaths, elimination/win check, trigger drain (fixpoint). */
export function afterEffects(draft: Draft<MatchState>, ctx: Ctx): void {
  for (let pass = 0; pass < 8; pass++) {
    processDeaths(draft, ctx);
    if (draft.status === 'finished') return;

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
}
