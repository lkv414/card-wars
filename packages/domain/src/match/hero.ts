import type { Draft } from 'immer';
import { afterEffects, destroyInstanceWithTriggers } from '../deaths';
import { DomainError } from '../errors';
import type { Ctx } from '../util';
import { currentLives, setLives } from '../damage';
import { emit, instance, moveId, player } from '../util';
import { costPicks, costPicksCount, floopCostPicks, handCostPicksCount, sacrificePicks } from '../mechanics/costs';
import { noteDiscard } from '../mechanics/effects';
import type { MatchState, PlayerId } from '../types';
import { isActive } from '../zones';
import { isFirstRoundRestricted } from './turn';
import { runAbilityDirect } from '../mechanics/dispatch';
import { conditionsHold } from '../mechanics/modifiers';
import { hasLegalChoice, validateChoices } from '../mechanics/resolve';
import { enqueueTrigger } from '../mechanics/dispatch';
import type { TargetChoice } from '../mechanics/types';

/**
 * Activate the hero's active ability (docs/MECHANICS-V2.md §1, docs/COMMANDS.md
 * «Активация способности героя»). Same contract as floop: action cost, optional
 * additional cost with hand-card picks, declared targets, once-per-turn limit.
 */
export function handleHeroAbility(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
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

  // Round 1 restriction is unified across hero abilities, floop, and combat (docs/RULES.md).
  if (isFirstRoundRestricted(draft, playerId)) {
    throw new DomainError('floop_forbidden_first_turn', 'hero ability is forbidden in the first round');
  }

  const hero = ctx.catalog.getHero(player(draft, playerId).heroId);
  const allHeroAbilities = [
    ...(hero?.ability ? [hero.ability] : []),
    ...(hero?.abilities ?? []),
  ];
  const abilityIndex = allHeroAbilities.findIndex((a) => a.kind === 'active');
  const ability = abilityIndex >= 0 ? allHeroAbilities[abilityIndex] : undefined;
  if (!hero || !ability || ability.kind !== 'active') {
    throw new DomainError('hero_has_no_ability', `hero ${hero?.id ?? playerId} has no active ability`);
  }

  const useKey = `${playerId}:hero:${abilityIndex}`;
  const legacyKey = `${playerId}:hero:0`;
  const p = player(draft, playerId);
  if (ability.oncePerGame && (p.heroOncePerGameUsed || draft.abilityUses[useKey] !== undefined)) {
    throw new DomainError('ability_already_used', 'hero ability is once per game');
  }
  if (ability.oncePerTurn && (draft.abilityUses[useKey] === draft.turn || draft.abilityUses[legacyKey] === draft.turn)) {
    throw new DomainError('ability_already_used', 'hero ability is once per turn');
  }
  if (ability.maxUsesPerTurn !== undefined && (draft.abilityUseCounts[useKey] ?? 0) >= ability.maxUsesPerTurn) {
    throw new DomainError('ability_already_used', `ability is limited to ${ability.maxUsesPerTurn} uses per turn`);
  }

  const cost = ability.cost ?? 0;
  if (p.actions < cost) {
    throw new DomainError('insufficient_actions', `hero ability costs ${cost} actions`);
  }

  const allTargets = targets ?? [];
  const interactiveArray = Array.isArray(ability.effect);
  const discardCount = handCostPicksCount(ability.additionalCost, allTargets);
  const costCount = costPicksCount(ability.additionalCost, allTargets);
  const declaredAsks = ability.targets ?? [];
  const hasPrecollectedTargets = interactiveArray && declaredAsks.length > 0 && allTargets.length === costCount + declaredAsks.length;
  const expectedTargets =
    interactiveArray && !hasPrecollectedTargets ? costCount : costCount + declaredAsks.length;
  if (allTargets.length !== expectedTargets) {
    throw new DomainError('target_required', interactiveArray ? 'ability takes its choices during resolution' : `hero ability needs ${expectedTargets} targets`);
  }
  const handPicks = costPicks(allTargets, discardCount, playerId, draft, ctx, ability.additionalCost);
  const floopPicks = floopCostPicks(allTargets, discardCount, ability.additionalCost, draft, playerId);
  const sacPicks = sacrificePicks(allTargets, discardCount, ability.additionalCost, draft, ctx, playerId);
  if (ability.additionalCost?.payLife && currentLives(draft, playerId) < ability.additionalCost.payLife) {
    throw new DomainError('condition_not_met', 'not enough lives for additional cost');
  }
  if ((!interactiveArray || hasPrecollectedTargets) && declaredAsks.length > 0) {
    validateChoices(draft, ctx, { player: playerId, instanceId: null }, declaredAsks, allTargets.slice(costCount));
  }
  if (
    interactiveArray &&
    !hasPrecollectedTargets &&
    declaredAsks.length > 0 &&
    !['revealed_card', 'peek_card', 'choose_option'].includes(declaredAsks[0]!.kind)
  ) {
    if (!hasLegalChoice(draft, ctx, { player: playerId, instanceId: null }, declaredAsks, [])) {
      throw new DomainError('invalid_target', 'no legal target available for hero ability');
    }
  }
  // Условие до оплаты (docs/MECHANICS-V2.md §6).
  if (ability.conditions && ability.conditions.length > 0 && !conditionsHold(draft, ctx, { player: playerId, instanceId: null }, ability.conditions, undefined)) {
    throw new DomainError('condition_not_met', 'ability conditions are not met');
  }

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

  runAbilityDirect(draft, ctx, { player: playerId, instanceId: null }, ability, !interactiveArray || hasPrecollectedTargets ? allTargets.slice(costCount) : [], {
    player: playerId,
    instanceId: null,
    cardId: null,
    abilityIndex,
  });
  if (ability.oncePerGame) {
    p.heroOncePerGameUsed = true;
    draft.abilityUses[useKey] = draft.turn;
  }
  if (ability.oncePerTurn) {
    draft.abilityUses[useKey] = draft.turn;
    draft.abilityUses[legacyKey] = draft.turn;
  }
  if (ability.maxUsesPerTurn !== undefined) {
    draft.abilityUseCounts[useKey] = (draft.abilityUseCounts[useKey] ?? 0) + 1;
  }

  emit(ctx, { type: 'hero_ability_used', player: playerId, paidActions: cost });
  afterEffects(draft, ctx);
}
