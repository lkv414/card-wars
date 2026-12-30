import type { Draft } from 'immer';
import type { GameConfig } from '../config';
import { DomainError } from '../errors';
import { shuffle } from '../rng';
import type { Ctx } from '../util';
import { emit, instance, player } from '../util';
import type { MatchState, PlayerId } from '../types';
import { isActive, teamOf } from '../zones';
import { startTurn } from './turn';

/** Single source of truth for whether a player may currently mulligan their hand. */
export function canPlayerMulligan(
  state: MatchState,
  config: GameConfig,
  playerId: PlayerId,
): boolean {
  const p = state.players[playerId];
  if (!p || p.eliminated || p.mulligansUsed >= config.mulliganCount) return false;
  if (state.status === 'mulligan') {
    return state.mulliganDecisions[playerId] === undefined;
  }
  if (!state.instantStart || state.status !== 'running') return false;
  if (p.mulliganLocked || p.hand.length === 0) return false;
  if (state.round === 1 && !isActive(state, playerId)) return true;
  if (!isActive(state, playerId) || state.phase !== 'main') return false;
  if (state.manualFreeDraw && (p.freeDrawsRemaining ?? 0) <= 0) return false;
  return true;
}

/** Mulligan: shuffle the whole hand back and draw a fresh hand (docs/RULES.md). */
export function handleMulligan(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  const p = player(draft, playerId);
  if (p.eliminated) throw new DomainError('mulligan_unavailable', 'player is eliminated');
  if (p.mulligansUsed >= ctx.config.mulliganCount) {
    throw new DomainError('mulligan_unavailable', 'mulligans used up');
  }
  if (!canPlayerMulligan(draft, ctx.config, playerId)) {
    throw new DomainError(
      'mulligan_unavailable',
      draft.status === 'mulligan' ? 'decision already made' : 'mulligan is unavailable right now',
    );
  }

  const handCountBefore = p.hand.length;
  const merged = shuffle(draft.rng, [...p.hand, ...p.deck]);
  const drawCount =
    draft.status === 'mulligan'
      ? Math.min(ctx.config.startingHandSize, merged.length)
      : Math.min(handCountBefore, merged.length);
  const newHand = merged.splice(0, drawCount);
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
