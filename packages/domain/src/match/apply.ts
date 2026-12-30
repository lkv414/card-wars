import type { Draft } from 'immer';
declare const structuredClone: <T>(value: T) => T;
import type { ApplyResult, Command, DomainDeps } from '../commands';
import { afterEffects, eliminatePlayer, eliminateTeam } from '../deaths';
import { drawCards } from '../draw';
import { DomainError } from '../errors';
import { finishMatch } from '../finish';
import { clearZoneSlot } from '../util';
import { isActive, teamOf } from '../zones';
import { noteDiscard } from '../mechanics/effects';
import { resolveCombat } from './combat';
import { handleFloop } from './floop';
import { handleHeroAbility } from './hero';
import { handleKeepHand, handleMulligan, maybeStartMatch } from './mulligan';
import { handlePlayCard } from './play';
import { endTurn, startTurn } from './turn';
import { drainTriggers, enqueueLeavePlay, resolvePending, skipPending } from '../mechanics/dispatch';
import { isMuted } from '../mechanics/modifiers';
import { resetInstanceState } from '../damage';
import { triggerCoolConeTax, triggerIceBoxTax, unfreezeLand } from '../mechanics/primitives';
import { emit, instance, moveId, player } from '../util';
import type { Ctx } from '../util';
import type { AbilitySpec, QueuedAbility } from '../mechanics/types';
import type { CardInstance, MatchState, PlayerId, PlayerState, TeamState, ZoneState } from '../types';

function cloneZone(z: ZoneState): ZoneState {
  return {
    creature: z.creature,
    building: z.building,
    ...(z.creatures ? { creatures: z.creatures.slice() } : {}),
    ...(z.buildings ? { buildings: z.buildings.slice() } : {}),
  };
}

function clonePlayer(p: PlayerState): PlayerState {
  const out: PlayerState = {
    ...p,
    deck: p.deck.slice(),
    hand: p.hand.slice(),
    discard: p.discard.slice(),
    lands: p.lands.map((l) => ({ ...l })),
    zones: p.zones.map(cloneZone),
  };
  if (p.earmarkedActions) {
    out.earmarkedActions = p.earmarkedActions.map((e) => ({ ...e }));
  }
  if (p.researchNotes) {
    out.researchNotes = p.researchNotes.slice();
  }
  return out;
}

function cloneInstance(inst: CardInstance): CardInstance {
  const out: CardInstance = { ...inst };
  if (inst.attached) out.attached = inst.attached.slice();
  if (inst.absorbed) out.absorbed = inst.absorbed.slice();
  if (inst.linkedLand) out.linkedLand = { ...inst.linkedLand };
  return out;
}

function cloneRecordOfArrays(rec: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const k in rec) {
    out[k] = rec[k]!.slice();
  }
  return out;
}

/**
 * Pure, unfrozen plain-object deep clone of MatchState for atomic transitions.
 * Avoids Immer Proxy read-trap overhead during heavy aura/mute scans while keeping
 * input states (including deep-frozen Immer states in tests) completely untouched.
 */
function cloneMatchState(state: MatchState): MatchState {
  let teams: Record<string, TeamState> | null = null;
  if (state.teams) {
    teams = {};
    for (const k in state.teams) {
      const t = state.teams[k]!;
      teams[k] = { ...t, playerIds: t.playerIds.slice() };
    }
  }

  const players: Record<PlayerId, PlayerState> = {};
  for (const pid in state.players) {
    players[pid] = clonePlayer(state.players[pid]!);
  }

  const instances: Record<string, CardInstance> = {};
  for (const id in state.instances) {
    instances[id] = cloneInstance(state.instances[id]!);
  }

  const out: MatchState = {
    ...state,
    teams,
    players,
    instances,
    order: state.order.slice(),
    activePlayers: state.activePlayers.slice(),
    rng: { ...state.rng },
    castSpells: state.castSpells.slice(),
    pending: state.pending ? structuredClone(state.pending) : null,
    turnBuffs: state.turnBuffs.length > 0 ? state.turnBuffs.map((b) => ({ ...b })) : [],
    turnCounters: { ...state.turnCounters },
    turnModifiers: state.turnModifiers.length > 0 ? structuredClone(state.turnModifiers) : [],
    lastHits: { ...state.lastHits },
    turnPlayedCardIds: state.turnPlayedCardIds.slice(),
    protections: state.protections.length > 0 ? state.protections.map((p) => ({ ...p })) : [],
    discounts: state.discounts.length > 0 ? state.discounts.map((d) => ({ ...d })) : [],
    spellBansArmed: state.spellBansArmed.slice(),
    spellBansActive: state.spellBansActive.length > 0 ? state.spellBansActive.map((b) => ({ ...b })) : [],
    landFlipEffects: state.landFlipEffects.length > 0 ? state.landFlipEffects.map((f) => ({ ...f })) : [],
    revealed: cloneRecordOfArrays(state.revealed),
    peeks: cloneRecordOfArrays(state.peeks),
    ...(state.topDeckPlayPlayers ? { topDeckPlayPlayers: state.topDeckPlayPlayers.slice() } : {}),
    abilityUses: { ...state.abilityUses },
    abilityUseCounts: { ...state.abilityUseCounts },
    chosenWord: { ...state.chosenWord },
    armedFreePlays: state.armedFreePlays.length > 0 ? state.armedFreePlays.map((f) => ({ ...f })) : [],
    armedDamageEcho: state.armedDamageEcho.length > 0 ? state.armedDamageEcho.map((e) => ({ ...e })) : [],
    armedReplacements: state.armedReplacements.length > 0 ? state.armedReplacements.map((r) => ({ ...r })) : [],
    borrowedCreatures: state.borrowedCreatures.length > 0 ? state.borrowedCreatures.map((b) => ({ ...b })) : [],
    zoneEntersThisTurn: { ...state.zoneEntersThisTurn },
    mulliganDecisions: { ...state.mulliganDecisions },
    eliminationOrder: state.eliminationOrder ? state.eliminationOrder.slice() : [],
    winners: state.winners ? state.winners.slice() : null,
  };

  if (state.combatAttackOrder) {
    const cao: Record<PlayerId, number[]> = {};
    for (const pid in state.combatAttackOrder) {
      cao[pid] = state.combatAttackOrder[pid]!.slice();
    }
    out.combatAttackOrder = cao;
  }
  if (state.combatCursor) {
    out.combatCursor = state.combatCursor.zoneOrder
      ? { ...state.combatCursor, zoneOrder: state.combatCursor.zoneOrder.slice() }
      : { ...state.combatCursor };
  }
  if (state.startTurnCursor) {
    out.startTurnCursor = {
      ...state.startTurnCursor,
      remaining: state.startTurnCursor.remaining.slice(),
    };
  }
  if (state.armedCombatSaves) {
    out.armedCombatSaves = state.armedCombatSaves.map((s) => ({ ...s }));
  }
  if (state.rainbowHandCardIds) {
    out.rainbowHandCardIds = state.rainbowHandCardIds.map((r) => ({ ...r }));
  }
  if (state.combatTargetOverride) {
    out.combatTargetOverride = { ...state.combatTargetOverride };
  }
  return out;
}

/**
 * The only way the match state transitions (docs/ARCHITECTURE.md):
 * a command is validated and applied atomically, producing a new immutable
 * state plus the events it caused. Illegal commands leave the state untouched.
 */
export function applyCommand(
  state: MatchState,
  command: Command,
  deps: DomainDeps,
): ApplyResult {
  const events: Ctx['events'] = [];
  const ctx: Ctx = { config: deps.config, catalog: deps.catalog, events, frame: { queue: [], steps: 0 } };
  try {
    const draft = cloneMatchState(state);
    handle(draft, ctx, command);
    if (draft.status === 'running' && !draft.pending) {
      if (draft.startTurnCursor) {
        startTurn(draft, ctx);
      } else if (draft.endingTurn) {
        endTurn(draft, ctx);
      } else if (draft.phase === 'combat') {
        if (draft.combatCursor) {
          resolveCombat(draft, ctx);
        }
        if ((draft as MatchState).status === 'running' && draft.phase === 'combat' && !draft.pending && !draft.combatCursor) {
          endTurn(draft, ctx);
        }
      } else if (
        draft.activePlayers.length > 0 &&
        draft.activePlayers.every((pid) => draft.players[pid]!.eliminated)
      ) {
        // Active player died mid-main (e.g. pay_life / self-damage) in FFA 3-4 -> advance turn cleanly.
        endTurn(draft, ctx);
      }
    }
    return { ok: true, state: draft, events };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, rejected: { code: error.code, message: error.message } };
    }
    throw error;
  }
}

/**
 * Execute an engine-level synthetic ability directly against a running match
 * (used strictly by the local mechanics sandbox — never references a card).
 */
export function runSandboxAbility(
  state: MatchState,
  playerId: PlayerId,
  ability: AbilitySpec,
  deps: DomainDeps,
  options?: { title?: string; sourceInstanceId?: string | null },
): ApplyResult {
  const events: Ctx['events'] = [];
  const ctx: Ctx = { config: deps.config, catalog: deps.catalog, events, frame: { queue: [], steps: 0 } };
  try {
    const draft = cloneMatchState(state);
    requireRunning(draft);
    if (!draft.players[playerId]) {
      throw new DomainError('unknown_player', `unknown player ${playerId}`);
    }
    // Reset prior transient prompts so switching sandbox scenarios never deadlocks.
    draft.pending = null;
    delete draft.peeks[playerId];
    delete draft.revealed[playerId];
    const qa: QueuedAbility = {
      player: playerId,
      beneficiary: playerId,
      instanceId: options?.sourceInstanceId ?? null,
      cardId: null,
      abilityIndex: 0,
      syntheticAbility: ability,
      ...(options?.title ? { syntheticTitle: options.title } : {}),
    };
    ctx.frame.queue.push(qa);
    drainTriggers(draft, ctx);
    if (!draft.pending) afterEffects(draft, ctx);
    return { ok: true, state: draft, events };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, rejected: { code: error.code, message: error.message } };
    }
    throw error;
  }
}

function requireRunning(draft: Draft<MatchState>): void {
  if (draft.status === 'finished') throw new DomainError('match_finished', 'match is finished');
  if (draft.status !== 'running') throw new DomainError('match_not_running', 'match is not running');
}

function requireActiveMain(draft: Draft<MatchState>, playerId: PlayerId): void {
  requireRunning(draft);
  if (draft.players[playerId]?.eliminated) throw new DomainError('not_your_turn', 'player is eliminated');
  if (!isActive(draft, playerId)) throw new DomainError('not_your_turn', `not ${playerId}'s turn`);
  if (draft.players[playerId]!.battleReady) {
    throw new DomainError('wrong_phase', 'player is ready for battle');
  }
  if (draft.phase !== 'main') throw new DomainError('wrong_phase', `phase is ${draft.phase}`);
}

/** FFA surrender eliminates one player and continues; 2v2 loses the team only on the second surrender. */
function handleSurrender(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  requireRunning(draft);
  const p = player(draft, playerId);
  if (p.eliminated) throw new DomainError('match_finished', 'player already out');
  if (p.surrendered) throw new DomainError('already_surrendered', 'player already surrendered');

  p.surrendered = true;
  emit(ctx, { type: 'player_surrendered', player: playerId });

  const team = teamOf(draft, playerId);
  if (team) {
    const allSurrendered = team.playerIds.every(
      (pid) => draft.players[pid]!.surrendered || draft.players[pid]!.eliminated,
    );
    if (!allSurrendered) return; // the team keeps playing until both surrender
    eliminateTeam(draft, ctx, team.id);
    const otherTeam = Object.values(draft.teams ?? {}).find(
      (t) => t.id !== team.id && !t.eliminated,
    );
    finishMatch(draft, ctx, otherTeam ? [...otherTeam.playerIds] : [], 'surrender');
    return;
  }

  const wasActive = isActive(draft, playerId);
  // Clear pending if owned by surrendered or active player before eliminating/ending turn.
  if (draft.pending && (draft.pending.player === playerId || wasActive)) {
    draft.pending = null;
  }
  eliminatePlayer(draft, ctx, playerId);
  const alive = draft.order.filter((pid) => !draft.players[pid]!.eliminated);
  if (alive.length <= 1) {
    finishMatch(draft, ctx, alive, 'surrender');
    return;
  }
  if (wasActive) {
    draft.endingTurn = false;
    draft.combatCursor = null;
    draft.startTurnCursor = null;
    endTurn(draft, ctx);
  }
}

/** Reconnect wait expired: in 2v2 loses the team; in FFA 3–4 eliminates ONLY the disconnected player and continues until 1 remains (TZ §2.5). */
function handleDisconnectLoss(draft: Draft<MatchState>, ctx: Ctx, playerId: PlayerId): void {
  if (draft.status === 'finished') throw new DomainError('match_finished', 'match is finished');
  if (draft.status !== 'running' && draft.status !== 'mulligan') {
    throw new DomainError('match_not_running', 'match is not running');
  }
  const p = player(draft, playerId);
  if (p.eliminated) return;
  emit(ctx, { type: 'player_disconnected', player: playerId });

  const team = teamOf(draft, playerId);
  if (team) {
    eliminateTeam(draft, ctx, team.id);
    const otherTeam = Object.values(draft.teams ?? {}).find(
      (t) => t.id !== team.id && !t.eliminated,
    );
    finishMatch(draft, ctx, otherTeam ? [...otherTeam.playerIds] : [], 'disconnect');
    return;
  }

  const wasActive = draft.status === 'running' && isActive(draft, playerId);
  if (draft.pending && (draft.pending.player === playerId || wasActive)) {
    draft.pending = null;
  }
  eliminatePlayer(draft, ctx, playerId);
  const alive = draft.order.filter((pid) => !draft.players[pid]!.eliminated);
  if (alive.length <= 1) {
    finishMatch(draft, ctx, alive, 'disconnect');
    return;
  }
  if (draft.status === 'mulligan') {
    maybeStartMatch(draft, ctx);
    return;
  }
  if (wasActive) {
    draft.endingTurn = false;
    draft.combatCursor = null;
    draft.startTurnCursor = null;
    endTurn(draft, ctx);
  }
}

/** Go to battle / timer: in 2v2 only marks this ally ready; combat starts when both are ready. */
function markBattleReady(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  timedOut: boolean,
  attackOrder?: number[],
): void {
  requireRunning(draft);
  if (draft.players[playerId]?.eliminated) throw new DomainError('not_your_turn', 'player is eliminated');
  if (!isActive(draft, playerId)) throw new DomainError('not_your_turn', `not ${playerId}'s turn`);
  if (draft.phase !== 'main') throw new DomainError('wrong_phase', `phase is ${draft.phase}`);
  const p = player(draft, playerId);
  if (p.battleReady) return; // stale timer / duplicate press
  p.mulliganLocked = true;
  if (attackOrder && attackOrder.length > 0 && draft.manualAttackOrder) {
    draft.combatAttackOrder = { ...(draft.combatAttackOrder ?? {}), [playerId]: attackOrder };
  }
  if (timedOut) emit(ctx, { type: 'timer_expired', player: playerId });
  if (draft.mode !== 'teams' || draft.activePlayers.length === 1) {
    resolveCombat(draft, ctx);
    return;
  }
  p.battleReady = true;
  emit(ctx, { type: 'battle_ready', player: playerId });
  const allReady = draft.activePlayers.every((pid) => draft.players[pid]!.battleReady);
  if (allReady) resolveCombat(draft, ctx);
}

function handle(draft: Draft<MatchState>, ctx: Ctx, command: Command): void {
  // While a transition is paused for a decision (docs/MECHANICS-V2.md §6),
  // only the answer, its timer default, surrender and disconnect commands pass.
  if (
    draft.pending &&
    command.type !== 'resolve_choice' &&
    command.type !== 'time_expired' &&
    command.type !== 'surrender' &&
    command.type !== 'disconnect_loss'
  ) {
    throw new DomainError('choice_pending', 'a choice is awaited before other commands');
  }
  switch (command.type) {
    case 'mulligan':
      handleMulligan(draft, ctx, command.player);
      return;
    case 'keep_hand':
      handleKeepHand(draft, ctx, command.player);
      return;
    case 'choose_word': {
      // Chosen once at match start; stored per player, never leaves their view.
      // Boundaries come from the hero's own data (wordSetup, docs §H7).
      if (draft.status === 'finished') throw new DomainError('match_finished', 'match is finished');
      if (!draft.players[command.player]) throw new DomainError('unknown_player', 'unknown player');
      const setup = ctx.catalog.getHero(draft.players[command.player]!.heroId)?.wordSetup;
      if (!setup) throw new DomainError('invalid_choice', 'hero has no word setup');
      const word = command.word.trim();
      if (word.length < setup.min || word.length > setup.max) {
        throw new DomainError('invalid_choice', `word must have ${setup.min} to ${setup.max} characters`);
      }
      if (draft.chosenWord[command.player]) throw new DomainError('invalid_choice', 'word already chosen');
      draft.chosenWord[command.player] = word;
      return;
    }
    case 'play_card':
      if (draft.players[command.player]) draft.players[command.player]!.mulliganLocked = true;
      handlePlayCard(draft, ctx, command.player, command.instanceId, command.zone, command.unfreezeWith, command.targets);
      return;
    case 'floop':
      if (draft.players[command.player]) draft.players[command.player]!.mulliganLocked = true;
      handleFloop(draft, ctx, command.player, command.instanceId, command.targets);
      return;
    case 'hero_ability':
      if (draft.players[command.player]) draft.players[command.player]!.mulliganLocked = true;
      handleHeroAbility(draft, ctx, command.player, command.targets);
      return;
    case 'resolve_choice': {
      const pending = draft.pending;
      if (!pending) throw new DomainError('no_pending_choice', 'nothing is awaited');
      if (pending.player !== command.player) {
        throw new DomainError('not_your_choice', `waiting for ${pending.player}`);
      }
      resolvePending(draft, ctx, command.answer);
      return;
    }
    case 'draw_free': {
      requireActiveMain(draft, command.player);
      const p = player(draft, command.player);
      if ((p.freeDrawsRemaining ?? 0) <= 0) {
        throw new DomainError('free_draw_unavailable', 'free draw already used this turn');
      }
      if (p.deck.length === 0) {
        p.freeDrawsRemaining = 0;
        throw new DomainError('deck_empty', 'deck is empty');
      }
      p.mulliganLocked = true;
      p.freeDrawsRemaining = Math.max(0, (p.freeDrawsRemaining ?? 0) - 1);
      drawCards(draft, ctx, command.player, 1);
      return;
    }
    case 'draw_extra': {
      requireActiveMain(draft, command.player);
      const p = player(draft, command.player);
      if (p.deck.length === 0) throw new DomainError('deck_empty', 'deck is empty');
      if (p.actions < ctx.config.extraDrawCost) {
        throw new DomainError('insufficient_actions', 'not enough actions for an extra draw');
      }
      p.mulliganLocked = true;
      p.actions -= ctx.config.extraDrawCost;
      drawCards(draft, ctx, command.player, 1);
      return;
    }
    case 'discard_from_hand': {
      requireActiveMain(draft, command.player);
      const p = player(draft, command.player);
      const inst = instance(draft, command.instanceId);
      if (inst.location !== 'hand' || inst.controller !== command.player) {
        throw new DomainError('card_not_in_hand', 'card is not in your hand');
      }
      if (!draft.simplifiedDiscard && command.unfreezeZone === undefined) {
        throw new DomainError('discard_not_allowed', 'discard from hand requires unfreezeZone under official rules');
      }
      if (command.unfreezeZone !== undefined) {
        if (command.unfreezeZone < 0 || command.unfreezeZone >= p.lands.length) {
          throw new DomainError('zone_out_of_range', 'zone out of range');
        }
        const targetLand = p.lands[command.unfreezeZone]!;
        if (!targetLand.frozen && (targetLand.iceTokens ?? 0) <= 0) {
          throw new DomainError('zone_not_frozen', 'zone is not frozen');
        }
        unfreezeLand(draft, ctx, command.player, command.unfreezeZone);
        triggerIceBoxTax(draft, ctx, command.player);
        triggerCoolConeTax(draft, ctx, command.player, command.unfreezeZone);
      }
      p.mulliganLocked = true;
      inst.location = 'discard';
      moveId(p.hand, p.discard, command.instanceId);
      emit(ctx, { type: 'card_discarded', player: command.player, instanceId: command.instanceId, cardId: inst.cardId, from: 'hand' });
      noteDiscard(draft, ctx, command.player, { instanceId: command.instanceId, cardId: inst.cardId, from: 'hand' });
      // Реакции на сброс (Марселина) разгоняются стандартным батчем.
      afterEffects(draft, ctx);
      return;
    }
    case 'discard_from_field': {
      requireActiveMain(draft, command.player);
      if (!draft.simplifiedDiscard) {
        throw new DomainError('discard_not_allowed', 'discard from field requires simplified discard mode');
      }
      const p = player(draft, command.player);
      p.mulliganLocked = true;
      const inst = instance(draft, command.instanceId);
      if (inst.controller !== command.player || (inst.location !== 'field' && inst.location !== 'companion')) {
        throw new DomainError('card_not_in_play', 'card is not on your field');
      }
      if (command.unfreezeZone !== undefined) {
        if (command.unfreezeZone < 0 || command.unfreezeZone >= p.lands.length) {
          throw new DomainError('zone_out_of_range', 'zone out of range');
        }
        const targetLand = p.lands[command.unfreezeZone]!;
        if (!targetLand.frozen && (targetLand.iceTokens ?? 0) <= 0) {
          throw new DomainError('zone_not_frozen', 'zone is not frozen');
        }
        if (inst.location !== 'field' || inst.zone === null || inst.zone === command.unfreezeZone) {
          throw new DomainError(
            'unfreeze_card_invalid',
            'unfreeze requires an own creature or building from another zone',
          );
        }
        unfreezeLand(draft, ctx, command.player, command.unfreezeZone);
        triggerIceBoxTax(draft, ctx, command.player);
        triggerCoolConeTax(draft, ctx, command.player, command.unfreezeZone);
      }
      const prevZone = inst.zone;
      const prevBurns = inst.burnTokens ?? 0;
      const wasFlipped = inst.flipped;
      const prevLinkedLand = inst.linkedLand ? { ...inst.linkedLand } : undefined;
      const wasMuted = isMuted(draft, ctx, command.instanceId);
      const from = inst.location === 'companion' ? 'companion' : 'field';
      const attachedIds = [...(inst.attached ?? [])];
      const absorbedIds = [...(inst.absorbed ?? [])];
      if (inst.zone !== null && inst.slot) {
        clearZoneSlot(p.zones[inst.zone]!, inst.slot, command.instanceId);
      }
      if (inst.location === 'companion') p.companion = null;
      inst.location = 'discard';
      inst.zone = null;
      inst.slot = null;
      const ownerId = inst.owner ?? command.player;
      resetInstanceState(inst);
      const ownerAlive = !draft.players[ownerId]!.eliminated;
      if (ownerAlive) {
        draft.players[ownerId]!.discard.push(command.instanceId);
      } else {
        inst.location = 'removed';
      }
      for (const extraId of [...attachedIds, ...absorbedIds]) {
        const extra = draft.instances[extraId];
        if (!extra) continue;
        const extraOwner = extra.owner ?? ownerId;
        const extraAlive = !draft.players[extraOwner]!.eliminated;
        extra.location = extraAlive ? 'discard' : 'removed';
        extra.zone = null;
        extra.slot = null;
        resetInstanceState(extra);
        if (extraAlive) draft.players[extraOwner]!.discard.push(extraId);
      }
      emit(ctx, { type: 'card_discarded', player: command.player, instanceId: command.instanceId, cardId: inst.cardId, from });
      noteDiscard(draft, ctx, ownerId, { instanceId: command.instanceId, cardId: inst.cardId, from });
      enqueueLeavePlay(draft, ctx, command.instanceId, inst.cardId, command.player, prevZone, wasMuted, prevBurns, wasFlipped, prevLinkedLand);
      afterEffects(draft, ctx);
      return;
    }
    case 'go_battle':
      markBattleReady(draft, ctx, command.player, false, command.attackOrder);
      return;
    case 'time_expired':
      // Timer default for a paused choice (docs/MECHANICS-V2.md §6): must match pending.player,
      // skip/cancel the awaited ability, and if still in main phase, transition to battle!
      if (draft.pending) {
        if (draft.pending.player !== command.player) {
          throw new DomainError('not_your_choice', `waiting for ${draft.pending.player}`);
        }
        skipPending(draft, ctx);
        if (!draft.pending && draft.status === 'running' && draft.phase === 'main' && isActive(draft, command.player) && !draft.players[command.player]!.eliminated) {
          markBattleReady(draft, ctx, command.player, true);
        }
        return;
      }
      // Automatic transition sent by the adapter's timer state machine (docs/TECH.md).
      markBattleReady(draft, ctx, command.player, true);
      return;
    case 'surrender':
      handleSurrender(draft, ctx, command.player);
      return;
    case 'disconnect_loss':
      // Server-only command: the reconnect wait expired for this player (docs/NETWORK.md).
      handleDisconnectLoss(draft, ctx, command.player);
      return;
    default: {
      // Exhaustiveness guard: unknown command shapes are rejected, not thrown past the API.
      const exhaustive: never = command;
      throw new DomainError('unknown_command', String((exhaustive as { type?: string }).type));
    }
  }
}
