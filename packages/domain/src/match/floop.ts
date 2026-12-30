import type { Draft } from 'immer';
import { afterEffects, destroyInstanceWithTriggers } from '../deaths';
import { DomainError } from '../errors';
import type { Ctx } from '../util';
import { currentLives, setLives } from '../damage';
import { emit, instance, moveId, player } from '../util';
import { costPicks, costPicksCount, floopCostPicks, handCostPicksCount, sacrificePicks } from '../mechanics/costs';
import type { MatchState, PlayerId } from '../types';
import { isActive } from '../zones';
import { isFirstRoundRestricted } from './turn';
import { enqueueTrigger, runAbilityDirect } from '../mechanics/dispatch';
import { noteDiscard } from '../mechanics/effects';
import { activeSuppressionDetails, collectGrantedActives, conditionsHold } from '../mechanics/modifiers';
import { hasLegalChoice, validateChoices } from '../mechanics/resolve';
import type { DomainDeps } from '../commands';
import type { TargetChoice } from '../mechanics/types';

export type FloopBlockReason =
  | 'flipped'
  | 'first_round'
  | 'no_actions'
  | 'suppressed'
  | 'condition'
  | 'used'
  | 'no_ability'
  | 'not_main';

/** Pure read-only check whether `playerId` can legally floop `instanceId` right now. */
export function evaluateFloop(
  state: MatchState,
  deps: Pick<DomainDeps, 'config' | 'catalog'>,
  playerId: PlayerId,
  instanceId: string,
): { ok: true; cost: number } | { ok: false; reason: FloopBlockReason } {
  const p = state.players[playerId];
  if (
    state.status !== 'running' ||
    !p ||
    p.eliminated ||
    !isActive(state, playerId) ||
    p.battleReady ||
    state.phase !== 'main'
  ) {
    return { ok: false, reason: 'not_main' };
  }
  const inst = state.instances[instanceId];
  if (!inst || (inst.location !== 'field' && inst.location !== 'companion')) {
    return { ok: false, reason: 'not_main' };
  }
  const card = deps.catalog.getCard(inst.cardId);
  const isCompanion = card?.type === 'companion' || inst.location === 'companion';
  const isTeammateCompanion =
    isCompanion &&
    state.mode === 'teams' &&
    state.players[inst.controller]?.teamId !== null &&
    state.players[inst.controller]?.teamId === p.teamId;
  if (inst.controller !== playerId && !isTeammateCompanion) {
    return { ok: false, reason: 'not_main' };
  }
  if (inst.flipped) return { ok: false, reason: 'flipped' };

  const actives = (card?.abilities ?? []).filter((a) => a.kind === 'active');
  const granted = collectGrantedActives(state, deps, instanceId);
  const { suppressedActives, suppressedAll } = activeSuppressionDetails(state, deps, instanceId);
  const ability = suppressedAll ? granted[0] : (actives[0] ?? granted[0]);
  if (!ability?.noFlip && isFirstRoundRestricted(state, playerId)) {
    return { ok: false, reason: 'first_round' };
  }
  if (suppressedActives || (actives.length > 0 && suppressedAll && granted.length === 0)) {
    return { ok: false, reason: 'suppressed' };
  }
  if (!ability) {
    return { ok: false, reason: 'no_ability' };
  }
  if (
    ability.conditions &&
    ability.conditions.length > 0 &&
    !conditionsHold(state, deps, { player: playerId, instanceId }, ability.conditions, undefined)
  ) {
    return { ok: false, reason: 'condition' };
  }
  const useKey = `${playerId}:${instanceId}:0`;
  if (ability.oncePerTurn && state.abilityUses[useKey] === state.turn) {
    return { ok: false, reason: 'used' };
  }
  if (ability.maxUsesPerTurn !== undefined && (state.abilityUseCounts[useKey] ?? 0) >= ability.maxUsesPerTurn) {
    return { ok: false, reason: 'used' };
  }
  const cost = ability.cost ?? 0;
  if (p.actions < cost) return { ok: false, reason: 'no_actions' };
  if (ability.additionalCost?.payLife && currentLives(state, playerId) < ability.additionalCost.payLife) {
    return { ok: false, reason: 'condition' };
  }
  if (ability.additionalCost?.discardFromHand && p.hand.length < ability.additionalCost.discardFromHand) {
    return { ok: false, reason: 'condition' };
  }
  if (ability.additionalCost?.discardFromHandName) {
    const patterns = ability.additionalCost.discardFromHandName.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const hasMatch = p.hand.some((id) => {
      const name = (deps.catalog.getCard(state.instances[id]!.cardId)?.name ?? '').toLowerCase();
      return patterns.some((pat) => name.includes(pat));
    });
    if (!hasMatch) return { ok: false, reason: 'condition' };
  }
  if (ability.additionalCost?.discardFromHandOrName) {
    const orSpec = ability.additionalCost.discardFromHandOrName;
    const patterns = orSpec.name.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const matchCount = p.hand.filter((id) => {
      const name = (deps.catalog.getCard(state.instances[id]!.cardId)?.name ?? '').toLowerCase();
      return patterns.some((pat) => name.includes(pat));
    }).length;
    if (p.hand.length < orSpec.count && matchCount < orSpec.nameCount) {
      return { ok: false, reason: 'condition' };
    }
  }
  return { ok: true, cost };
}

/**
 * Floop: turn (tap) a card and run its active ability (docs/RULES.md «Ход игрока»,
 * docs/MECHANICS-V2.md §5). A floop can be used the same turn the card entered
 * play; the first player cannot floop during the very first turn. Targets and
 * additional-cost picks arrive with the command and are validated atomically
 * before anything is paid.
 */
export function handleFloop(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  instanceId: string,
  targets: TargetChoice[] | undefined,
): void {
  if (draft.status === 'finished') throw new DomainError('match_finished', 'match is finished');
  if (draft.status !== 'running') throw new DomainError('match_not_running', 'match is not running');
  if (draft.players[playerId]?.eliminated) throw new DomainError('not_your_turn', 'player is eliminated');
  if (!isActive(draft, playerId)) throw new DomainError('not_your_turn', `not ${playerId}'s turn`);
  if (draft.players[playerId]!.battleReady) {
    throw new DomainError('wrong_phase', 'player is ready for battle');
  }
  if (draft.phase !== 'main') throw new DomainError('wrong_phase', `phase is ${draft.phase}`);

  const inst = instance(draft, instanceId);
  const card = ctx.catalog.getCard(inst.cardId);
  const isCompanion = card?.type === 'companion' || inst.location === 'companion';
  const isTeammateCompanion =
    isCompanion &&
    draft.mode === 'teams' &&
    draft.players[inst.controller]?.teamId !== null &&
    draft.players[inst.controller]?.teamId === draft.players[playerId]?.teamId;

  if (inst.controller !== playerId && !isTeammateCompanion) {
    throw new DomainError('card_not_in_play', 'not your card');
  }
  if (inst.location !== 'field' && inst.location !== 'companion') {
    throw new DomainError('card_not_in_play', 'card is not in play');
  }
  if (inst.flipped) throw new DomainError('already_flipped', 'card is already flipped');

  const actives = (card?.abilities ?? []).filter((a) => a.kind === 'active');
  // Granted actives (Финн / Школа / Дон Джон) come from live grant_ability auras/turnModifiers.
  const granted = collectGrantedActives(draft, ctx, instanceId);
  const { suppressedActives, suppressedAll } = activeSuppressionDetails(draft, ctx, instanceId);
  // «Школа» sets suppress.all + grant_ability; a card with no printed active uses granted[0].
  const ability = suppressedAll ? granted[0] : (actives[0] ?? granted[0]);

  // FFA: all non-last alive players cannot floop in round 1; last alive player CAN (TZ §2.1).
  // 2v2 wall: no floops in round 1; 2v2 neighbors: first 3 players cannot floop in round 1.
  // Non-FLOOP activated abilities (`noFlip: true`, e.g. «Сбрось карту >>>») bypass the floop restriction.
  if (!ability?.noFlip && isFirstRoundRestricted(draft, playerId)) {
    throw new DomainError('floop_forbidden_first_turn', 'floop is forbidden in the first round');
  }
  if (suppressedActives) {
    throw new DomainError('ability_suppressed', 'abilities of this card are suppressed');
  }
  if (actives.length > 0 && suppressedAll && granted.length === 0) {
    throw new DomainError('ability_suppressed', 'abilities of this card are suppressed');
  }
  if (!ability) {
    throw new DomainError('card_has_no_floop', `card ${card?.id ?? inst.cardId} has no active ability`);
  }

  // Условие проверяется ДО оплаты: мёртвая способность не сжигает флюп и действия.
  if (ability.conditions && ability.conditions.length > 0 && !conditionsHold(draft, ctx, { player: playerId, instanceId }, ability.conditions, undefined)) {
    throw new DomainError('condition_not_met', 'ability conditions are not met');
  }

  // Once-per-turn tracking (docs/MECHANICS-V2.md §6).
  const useKey = `${playerId}:${instanceId}:0`;
  if (ability.oncePerTurn && draft.abilityUses[useKey] === draft.turn) {
    throw new DomainError('ability_already_used', 'hero ability is once per turn');
  }
  // «Используй до N раз за ход» (docs §H15).
  if (ability.maxUsesPerTurn !== undefined && (draft.abilityUseCounts[useKey] ?? 0) >= ability.maxUsesPerTurn) {
    throw new DomainError('ability_already_used', `ability is limited to ${ability.maxUsesPerTurn} uses per turn`);
  }

  const p = player(draft, playerId);
  const cost = ability.cost ?? 0;
  if (p.actions < cost) {
    throw new DomainError('insufficient_actions', `floop costs ${cost} actions`);
  }

  // Atomic validation: additional-cost picks first.
  // For Array.isArray(ability.effect): allow either pre-collected targets OR lazy effect_step collection.
  const allTargets = targets ?? [];
  const interactiveArray = Array.isArray(ability.effect);
  const discardCount = handCostPicksCount(ability.additionalCost, allTargets);
  const costCount = costPicksCount(ability.additionalCost, allTargets);
  const declaredAsks = ability.targets ?? [];
  const hasPrecollectedTargets = interactiveArray && declaredAsks.length > 0 && allTargets.length === costCount + declaredAsks.length;
  const expectedTargets =
    interactiveArray && !hasPrecollectedTargets ? costCount : costCount + declaredAsks.length;
  if (allTargets.length !== expectedTargets) {
    throw new DomainError(
      'target_required',
      interactiveArray ? 'ability takes its choices during resolution' : `ability needs ${expectedTargets} targets`,
    );
  }
  const handPicks = costPicks(allTargets, discardCount, playerId, draft, ctx, ability.additionalCost);
  const floopPicks = floopCostPicks(allTargets, discardCount, ability.additionalCost, draft, playerId, instanceId);
  const sacPicks = sacrificePicks(allTargets, discardCount, ability.additionalCost, draft, ctx, playerId);
  if (ability.additionalCost?.payLife && currentLives(draft, playerId) < ability.additionalCost.payLife) {
    throw new DomainError('condition_not_met', 'not enough lives for additional cost');
  }
  if ((!interactiveArray || hasPrecollectedTargets) && declaredAsks.length > 0) {
    validateChoices(draft, ctx, { player: playerId, instanceId }, declaredAsks, allTargets.slice(costCount));
  }
  if (interactiveArray && !hasPrecollectedTargets && declaredAsks.length > 0) {
    if (!hasLegalChoice(draft, ctx, { player: playerId, instanceId }, declaredAsks, [])) {
      throw new DomainError('invalid_target', 'no legal target available for ability');
    }
  }

  // Apply: pay actions, pay additional cost, flip before running (so self-removing effects don't throw), run, self-sacrifice.
  p.actions -= cost;
  if (ability.additionalCost?.payLife) {
    const nextLives = currentLives(draft, playerId) - ability.additionalCost.payLife;
    setLives(draft, playerId, nextLives);
    emit(ctx, { type: 'lives_changed', player: playerId, delta: -ability.additionalCost.payLife, lives: nextLives });
    enqueueTrigger(draft, ctx, 'on_lives_changed', { player: playerId, amount: -ability.additionalCost.payLife });
  }
  for (const pickId of handPicks) {
    const pickInst = instance(draft, pickId);
    pickInst.location = 'discard';
    moveId(p.hand, p.discard, pickId);
    emit(ctx, {
      type: 'card_discarded',
      player: playerId,
      instanceId: pickId,
      cardId: pickInst.cardId,
      from: 'hand',
    });
    noteDiscard(draft, ctx, playerId, { instanceId: pickId, cardId: pickInst.cardId, from: 'hand' });
  }
  for (const pickId of floopPicks) {
    instance(draft, pickId).flipped = true;
    emit(ctx, { type: 'floop_used', player: playerId, instanceId: pickId, cardId: instance(draft, pickId).cardId, paidActions: 0 });
  }
  for (const pickId of sacPicks) {
    destroyInstanceWithTriggers(draft, ctx, pickId);
  }
  if (ability.oncePerTurn) draft.abilityUses[useKey] = draft.turn;
  if (ability.maxUsesPerTurn !== undefined) {
    draft.abilityUseCounts[useKey] = (draft.abilityUseCounts[useKey] ?? 0) + 1;
  }
  // «До N раз за ход» (docs §H15) или не-ФЛЮП активка (`noFlip`): карта остаётся готовой.
  if (ability.maxUsesPerTurn === undefined && !ability.noFlip) inst.flipped = true;

  const abilityIndex = (card?.abilities ?? []).indexOf(ability);
  runAbilityDirect(
    draft,
    ctx,
    { player: playerId, instanceId },
    ability,
    !interactiveArray || hasPrecollectedTargets ? allTargets.slice(costCount) : [],
    { player: playerId, instanceId, cardId: card!.id, abilityIndex: Math.max(0, abilityIndex) },
  );

  // «Уничтожь [эту карту] >>> …» — самопожертвование после эффекта (with on_death / on_leave_play triggers).
  if (ability.additionalCost?.destroySelf && (inst.location === 'field' || inst.location === 'companion')) {
    destroyInstanceWithTriggers(draft, ctx, instanceId);
  }
  emit(ctx, { type: 'floop_used', player: playerId, instanceId, cardId: card!.id, paidActions: cost });
  afterEffects(draft, ctx);
}
