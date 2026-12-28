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
  const p = player(draft, playerId);
  if (p.eliminated) throw new DomainError('mulligan_unavailable', 'player is eliminated');
  if (p.mulligansUsed >= ctx.config.mulliganCount) {
    throw new DomainError('mulligan_unavailable', 'mulligans used up');
  }

  const isOptionalRound1 =
    Boolean(draft.instantStart) &&
    draft.status === 'running' &&
    draft.round === 1 &&
    !p.mulliganLocked;

  if (draft.status !== 'mulligan' && !isOptionalRound1) {
    throw new DomainError('mulligan_unavailable', 'not in mulligan phase');
  }
  if (draft.status === 'mulligan' && draft.mulliganDecisions[playerId] !== undefined) {
    throw new DomainError('mulligan_unavailable', 'decision already made');
  }

  const merged = shuffle(draft.rng, [...p.hand, ...p.deck]);
  const newHand = merged.splice(0, ctx.config.startingHandSize);
  for (const id of p.hand) instance(draft, id).location = 'deck';
  for (const id of newHand) instance(draft, id).location = 'hand';
  p.deck = merged;
  p.hand = newHand;
  p.mulligansUsed += 1;
  p.mulliganLocked = true;
  draft.mulliganDecisions[playerId] = 'mulligan';
  emit(ctx, { type: 'mulligan_made', player: playerId });
  if (draft.status === 'mulligan') {
    maybeStartMatch(draft, ctx);
  }
}

export function handleKeepHand(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  const p = player(draft, playerId);
  if (draft.instantStart && draft.status === 'running') {
    p.mulliganLocked = true;
    return;
  }
  if (draft.status !== 'mulligan') throw new DomainError('mulligan_unavailable', 'not in mulligan phase');
  if (p.eliminated) throw new DomainError('mulligan_unavailable', 'player is eliminated');
  if (draft.mulliganDecisions[playerId] !== undefined) {
    throw new DomainError('mulligan_unavailable', 'decision already made');
  }
  p.mulliganLocked = true;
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
