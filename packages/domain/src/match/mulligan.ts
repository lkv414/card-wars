import type { Draft } from 'immer';
import { DomainError } from '../errors';
import { shuffle } from '../rng';
import type { Ctx } from '../util';
import { emit, instance, player } from '../util';
import type { MatchState, PlayerId } from '../types';
import { teamOf } from '../zones';
import { startTurn } from './turn';

/** Mulligan: shuffle the whole hand back and draw a fresh starting hand (docs/RULES.md). */
export function handleMulligan(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  if (draft.status !== 'mulligan') throw new DomainError('mulligan_unavailable', 'not in mulligan phase');
  const p = player(draft, playerId);
  if (p.eliminated) throw new DomainError('mulligan_unavailable', 'player is eliminated');
  if (draft.mulliganDecisions[playerId] !== undefined) {
    throw new DomainError('mulligan_unavailable', 'decision already made');
  }
  if (p.mulligansUsed >= ctx.config.mulliganCount) {
    throw new DomainError('mulligan_unavailable', 'mulligans used up');
  }
  const merged = shuffle(draft.rng, [...p.hand, ...p.deck]);
  const newHand = merged.splice(0, ctx.config.startingHandSize);
  for (const id of p.hand) instance(draft, id).location = 'deck';
  for (const id of newHand) instance(draft, id).location = 'hand';
  p.deck = merged;
  p.hand = newHand;
  p.mulligansUsed += 1;
  draft.mulliganDecisions[playerId] = 'mulligan';
  emit(ctx, { type: 'mulligan_made', player: playerId });
  maybeStartMatch(draft, ctx);
}

export function handleKeepHand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  if (draft.status !== 'mulligan') throw new DomainError('mulligan_unavailable', 'not in mulligan phase');
  const p = player(draft, playerId);
  if (p.eliminated) throw new DomainError('mulligan_unavailable', 'player is eliminated');
  if (draft.mulliganDecisions[playerId] !== undefined) {
    throw new DomainError('mulligan_unavailable', 'decision already made');
  }
  draft.mulliganDecisions[playerId] = 'keep';
  emit(ctx, { type: 'mulligan_kept', player: playerId });
  maybeStartMatch(draft, ctx);
}

export function maybeStartMatch(draft: Draft<MatchState>, ctx: Ctx): void {
  const alive = draft.order.filter((pid) => !draft.players[pid]!.eliminated);
  if (alive.length <= 1) return;
  const allDecided = alive.every((pid) => draft.mulliganDecisions[pid] !== undefined);
  if (!allDecided) return;
  draft.status = 'running';
  const firstAlive = alive[0]!;
  const isWall = draft.mode === 'teams' && draft.teamVariant === 'wall';
  const firstTeam = isWall ? teamOf(draft, firstAlive) : null;
  draft.activePlayers = firstTeam
    ? firstTeam.playerIds.filter((pid) => !draft.players[pid]!.eliminated)
    : [firstAlive];
  draft.activePlayer = draft.activePlayers[0]!;
  startTurn(draft, ctx);
}
