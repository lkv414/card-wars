import type { Draft } from 'immer';
import { DomainError } from '../errors';
import { afterEffects } from '../deaths';
import { emit, instance } from '../util';
import type { Ctx } from '../util';
import type { MatchState } from '../types';
import { teammatesOf } from '../zones';
import { conditionsHold, forEachInheritedBuildingAbility, forSource, isTriggerSuppressed, resolveStatAmount } from './modifiers';
import { clearRevealedToDeck, findRevealedMatch, hasPlayableDestination, runEffect } from './effects';
import { runMechanic } from './registry';
import { hasLegalChoice, resolveTarget, resolveTokenRemovalTargets, validateChoices, type ResolvedTarget } from './resolve';
import type { EffectSource } from './source';
import type { AbilitySpec, PlayerId, QueuedAbility, TargetChoice, TokenKind, Trigger, TriggerPayload, EffectSpec } from './types';

/**
 * Trigger queue (docs/MECHANICS-V2.md §2Б/§6): hooks enqueue, `drainTriggers`
 * runs until empty. An ability that needs the player's input pauses the drain
 * into `MatchState.pending`; `resolvePending` continues it. Re-entrant hooks
 * (an ability drawing cards fires on_draw) only append to the running queue.
 */

/**
 * Enqueue on_leave_play for a card that is ALREADY out of play (the live-source
 * scan cannot see it). Finds the ability index in the card data directly.
 */
export function enqueueLeavePlay(
  draft: Draft<MatchState>,
  ctx: Ctx,
  instanceId: string,
  cardId: string,
  playerId: PlayerId,
  zone: number | null,
  wasMuted = false,
  burnTokens = 0,
  wasFlipped = false,
  linkedLand?: { player: PlayerId; zone: number },
  replacedByInstanceId?: string,
): void {
  const card = ctx.catalog.getCard(cardId);
  const abilityIndex = !wasMuted
    ? (card?.abilities?.findIndex((a) => a.kind === 'passive' && a.trigger === 'on_leave_play') ?? -1)
    : -1;
  if (card && abilityIndex >= 0) {
    ctx.frame.queue.push({
      player: playerId,
      instanceId,
      cardId,
      abilityIndex,
      trigger: 'on_leave_play',
      beneficiary: playerId,
      payload: { instanceId, cardId, player: playerId, zone, burnTokens, wasFlipped, linkedLand, replacedByInstanceId },
    });
  }
  // Реакции ДРУГИХ источников (docs §H10): уходящая карта уже вне игры, живой
  // скан её не видит — собственной способности дубля нет.
  enqueueTrigger(draft, ctx, 'on_leave_play', { instanceId, cardId, player: playerId, zone, burnTokens, wasFlipped, linkedLand, replacedByInstanceId });
}

/** Which player answers a volunteered ability (default: the source controller). */
function beneficiaryOf(
  draft: MatchState,
  ability: AbilitySpec,
  payload: TriggerPayload | undefined,
  fallback: PlayerId,
): PlayerId {
  if (ability.pendingFor !== 'payload_partner') return fallback;
  const actor = payload?.player;
  if (!actor) return fallback;
  return teammatesOf(draft, actor)[0] ?? fallback;
}

/** Collect matching abilities of all live sources into the frame queue. */
export function enqueueTrigger(
  draft: Draft<MatchState>,
  ctx: Ctx,
  trigger: Trigger,
  payload: TriggerPayload = {},
): void {
  forSource(draft, ctx, (source, ability, abilityIndex) => {
    if (ability.kind !== 'passive' || ability.trigger !== trigger) return;
    // Turn-scoped triggers (start_of_turn, on_draw, …) normally fire only for the
    // scoped player; reactions opt into foreign events via if_payload_* conditions
    // (ally / other / «когда ВРАГ сбрасывает» — if_payload_player_opponent).
    if (
      payload.player &&
      source.player !== payload.player &&
      !ability.conditions?.some((c) =>
        c.kind === 'if_payload_ally' ||
        c.kind === 'if_payload_other' ||
        c.kind === 'if_payload_player_opponent' ||
        c.kind === 'if_payload_killer_self' ||
        c.kind === 'if_payload_zone_matches_self')
    ) {
      return;
    }
    // «Когда эта карта вступает в игру / уходит / умирает» — только у самой
    // карты; реакции других источников требуют явных if_payload_* условий
    // (Персиковая Джинни, Обжор, Берсеркорова).
    if (
      (trigger === 'on_enters_play' || trigger === 'on_leave_play' || trigger === 'on_death') &&
      payload.instanceId &&
      source.instanceId &&
      source.instanceId !== payload.instanceId &&
      !ability.conditions?.some(
        (c) =>
          c.kind === 'if_payload_other' ||
          c.kind === 'if_payload_player_self' ||
          c.kind === 'if_payload_killer_self' ||
          c.kind === 'if_payload_zone_matches_self',
      )
    ) {
      return;
    }
    if (trigger === 'start_of_next_turn' && source.instanceId) {
      const srcInst = instance(draft, source.instanceId);
      if ((srcInst.playedTurn ?? 0) >= draft.turn) return;
    }
    // Боевые триггеры и триггеры движения — по умолчанию только у источника
    // события; реакции чужих источников — при явных if_payload_*-условиях
    // (Косячья Девятка: урон, пришедший именно по ней).
    if (
      (trigger === 'on_creature_attacks' ||
        trigger === 'on_damage_dealt' ||
        trigger === 'on_line_change' ||
        trigger === 'on_flip') &&
      payload.instanceId &&
      source.instanceId &&
      source.instanceId !== payload.instanceId &&
      !ability.conditions?.some((c) =>
        c.kind === 'if_payload_other' ||
        c.kind === 'if_payload_player_self' ||
        c.kind === 'if_payload_targeted_self' ||
        (trigger === 'on_creature_attacks' && c.kind === 'if_payload_player_opponent'))
    ) {
      return;
    }
    // Подавление (Дворец Костей).
    if (isTriggerSuppressed(draft, ctx, source, trigger)) return;
    const beneficiary = beneficiaryOf(draft, ability, payload, source.player);
    ctx.frame.queue.push({
      player: source.player,
      beneficiary,
      instanceId: source.instanceId,
      cardId: source.instanceId ? instance(draft, source.instanceId).cardId : null,
      abilityIndex,
      trigger,
      payload,
    });
  });
  // Inherited building triggers (Исследовательский центр / Кисонька-Вязанька).
  forEachInheritedBuildingAbility(draft, ctx, (carrierSource, donorSource, ability, inheritedAbilityIndex, carrierIsCreature) => {
    if (ability.kind !== 'passive' || ability.trigger !== trigger) return;
    if (carrierIsCreature) return;
    if (
      payload.player &&
      carrierSource.player !== payload.player &&
      !ability.conditions?.some((c) =>
        c.kind === 'if_payload_ally' ||
        c.kind === 'if_payload_other' ||
        c.kind === 'if_payload_player_opponent' ||
        c.kind === 'if_payload_zone_matches_self')
    ) {
      return;
    }
    if (
      (trigger === 'on_enters_play' || trigger === 'on_leave_play' || trigger === 'on_death') &&
      payload.instanceId &&
      carrierSource.instanceId &&
      carrierSource.instanceId !== payload.instanceId &&
      !ability.conditions?.some(
        (c) =>
          c.kind === 'if_payload_other' ||
          c.kind === 'if_payload_player_self' ||
          c.kind === 'if_payload_zone_matches_self',
      )
    ) {
      return;
    }
    if (isTriggerSuppressed(draft, ctx, carrierSource, trigger)) return;
    const donorCardId = donorSource.instanceId ? instance(draft, donorSource.instanceId).cardId : undefined;
    if (!donorCardId) return;
    const beneficiary = beneficiaryOf(draft, ability, payload, carrierSource.player);
    ctx.frame.queue.push({
      player: carrierSource.player,
      beneficiary,
      instanceId: carrierSource.instanceId,
      cardId: carrierSource.instanceId ? instance(draft, carrierSource.instanceId).cardId : null,
      abilityIndex: 0,
      inheritedCardId: donorCardId,
      inheritedAbilityIndex,
      trigger,
      payload,
    });
  });
  // Spell linger triggers (e.g. Talisman of Phoenix): passive abilities on spells cast this turn.
  if (trigger !== 'on_cast' && trigger !== 'on_enters_play' && trigger !== 'on_leave_play') {
    for (const spellId of draft.castSpells) {
      const spellInst = draft.instances[spellId];
      if (!spellInst || draft.players[spellInst.controller]?.eliminated) continue;
      const spellCard = ctx.catalog.getCard(spellInst.cardId);
      const abilities = spellCard?.abilities ?? [];
      for (let abilityIndex = 0; abilityIndex < abilities.length; abilityIndex += 1) {
        const ability = abilities[abilityIndex]!;
        if (ability.kind !== 'passive' || ability.trigger !== trigger) continue;
        if (
          payload.player &&
          spellInst.controller !== payload.player &&
          !ability.conditions?.some((c) =>
            c.kind === 'if_payload_ally' ||
            c.kind === 'if_payload_other' ||
            c.kind === 'if_payload_player_opponent' ||
            c.kind === 'if_payload_killer_self' ||
            c.kind === 'if_payload_zone_matches_self')
        ) {
          continue;
        }
        const spellSource: EffectSource = { player: spellInst.controller, instanceId: spellId };
        const beneficiary = beneficiaryOf(draft, ability, payload, spellSource.player);
        ctx.frame.queue.push({
          player: spellSource.player,
          beneficiary,
          instanceId: spellId,
          cardId: spellInst.cardId,
          abilityIndex,
          trigger,
          payload,
        });
      }
    }
  }
  // Компаньоны 2v2 (docs §H16): события игрока волонтёрятся тиммейту через
  // on_companion_event с обёрнутым payload.
  if (payload.player && trigger !== 'on_companion_event') {
    for (const mate of teammatesOf(draft, payload.player)) {
      forSource(draft, ctx, (source, ability, abilityIndex) => {
        if (ability.kind !== 'passive' || ability.trigger !== 'on_companion_event') return;
        if (source.player !== mate) return;
        ctx.frame.queue.push({
          player: source.player,
          beneficiary: source.player,
          instanceId: source.instanceId,
          cardId: source.instanceId ? instance(draft, source.instanceId).cardId : null,
          abilityIndex,
          trigger: 'on_companion_event',
          payload: { ...payload, companionEvent: trigger },
        });
      });
    }
  }
}

function abilityOf(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  qa: QueuedAbility,
): AbilitySpec | null {
  if (qa.syntheticAbility) return qa.syntheticAbility;
  if (qa.inheritedCardId !== undefined && qa.inheritedAbilityIndex !== undefined) {
    if (qa.instanceId) {
      const inst = draft.instances[qa.instanceId];
      if (
        !inst ||
        (inst.location !== 'field' && inst.location !== 'companion' && !draft.castSpells.includes(qa.instanceId))
      ) return null;
    }
    return ctx.catalog.getCard(qa.inheritedCardId)?.abilities?.[qa.inheritedAbilityIndex] ?? null;
  }
  if (qa.instanceId) {
    const inst = draft.instances[qa.instanceId];
    const cardId = inst?.cardId ?? qa.cardId;
    if (!cardId) return null;
    // on_death / on_leave_play / on_cast / on_card_discarded sources may be out of play already.
    if (
      qa.trigger !== 'on_death' &&
      qa.trigger !== 'on_leave_play' &&
      qa.trigger !== 'on_cast' &&
      qa.trigger !== 'on_card_discarded'
    ) {
      if (
        !inst ||
        (inst.location !== 'field' && inst.location !== 'companion' && !draft.castSpells.includes(qa.instanceId))
      ) return null;
    }
    return ctx.catalog.getCard(cardId)?.abilities?.[qa.abilityIndex] ?? null;
  }
  const hero = ctx.catalog.getHero(draft.players[qa.player]!.heroId);
  if (qa.abilityIndex === 0) return hero?.ability ?? null;
  return hero?.abilities?.[qa.abilityIndex - 1] ?? null;
}

/** Run one queued ability: conditions checked now, effect or named mechanic. */
export function runQueuedAbility(
  draft: Draft<MatchState>,
  ctx: Ctx,
  qa: QueuedAbility,
  choices: TargetChoice[] | undefined,
): void {
  const ability = abilityOf(draft, ctx, qa);
  if (!ability) return; // source left play while queued
  const source: EffectSource = { player: qa.player, instanceId: qa.instanceId };
  if (!conditionsHold(draft, ctx, source, ability.conditions, undefined, qa.payload)) return;
  runAbilityEffect(draft, ctx, ability, source, choices, qa.payload, qa);
}

/** Run an ability's effect(s) — a single spec or a sequential array with lazy choices. */
export function runAbilityEffect(
  draft: Draft<MatchState>,
  ctx: Ctx,
  ability: AbilitySpec,
  source: EffectSource,
  choices: TargetChoice[] | undefined,
  payload?: TriggerPayload,
  origin?: QueuedAbility,
): void {
  const steps = Array.isArray(ability.effect) ? ability.effect : ability.effect ? [ability.effect] : [];
  if (steps.length > 0) {
    runSteps(draft, ctx, ability, source, steps, choices ?? [], payload, origin);
    return;
  }
  if (ability.mechanic) {
    runMechanic(draft, ctx, ability.mechanic, source, ability.params, choices, payload, origin?.beneficiary ?? source.player);
  }
}

/**
 * Sequential steps with LAZY choice collection (docs/MECHANICS-V2.md §6):
 * each step runs when its choices are satisfied; otherwise the transition
 * pauses with `effect_step` and the remaining tail (pure data) resumes on
 * resolve_choice.
 */
function findPrevRevealUntil(
  ability: AbilitySpec,
  step: EffectSpec,
): Extract<EffectSpec, { op: 'reveal_until' }> | undefined {
  if (!Array.isArray(ability.effect)) return undefined;
  const idx = ability.effect.indexOf(step);
  const limit = idx >= 0 ? idx : ability.effect.length;
  for (let j = limit - 1; j >= 0; j -= 1) {
    const s = ability.effect[j];
    if (s?.op === 'reveal_until') return s;
  }
  return undefined;
}

/**
 * Check whether an array step can run immediately without asking for a land,
 * or must be skipped cleanly because no valid match / destination exists.
 */
function checkStepPrecondition(
  draft: Draft<MatchState>,
  ctx: Ctx,
  ability: AbilitySpec,
  source: EffectSource,
  step: EffectSpec,
  collected: TargetChoice[],
  payload: TriggerPayload | undefined,
): 'proceed' | 'run_now' | 'skip' {
  const asks = ability.targets ?? [];

  if (step.op === 'play_revealed') {
    const prevReveal = findPrevRevealUntil(ability, step);
    const window = draft.revealed[source.player] ?? [];
    const matchedId = prevReveal?.match
      ? findRevealedMatch(draft, ctx, source.player, prevReveal.match)
      : (window[window.length - 1] ?? null);
    if (!matchedId) {
      clearRevealedToDeck(draft, source.player, { shuffleAll: (prevReveal?.max ?? 99) > 1 });
      return 'skip';
    }
    const card = ctx.catalog.getCard(instance(draft, matchedId).cardId);
    if (card && (card.type === 'spell' || card.type === 'companion')) {
      return 'run_now';
    }
    if (step.destination?.kind === 'choice') {
      const destAsk = asks[step.destination.index];
      if (destAsk && !collected[step.destination.index]) {
        if (!hasPlayableDestination(draft, source.player, card, destAsk.kind)) {
          clearRevealedToDeck(draft, source.player, { shuffleAll: (prevReveal?.max ?? 99) > 1 });
          return 'skip';
        }
      }
    } else if (step.destination && card) {
      const lands = resolveTarget(draft, ctx, step.destination, source, collected, payload).filter(
        (t): t is Extract<ResolvedTarget, { kind: 'land' }> => t.kind === 'land',
      );
      const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
      const hasFree = lands.some((l) => !draft.players[l.playerId]?.zones[l.zone]?.[slot]);
      if (!hasFree) {
        clearRevealedToDeck(draft, source.player, { shuffleAll: (prevReveal?.max ?? 99) > 1 });
        return 'skip';
      }
    }
    return 'proceed';
  }

  if (step.op === 'resolve_revealed') {
    const prevReveal = findPrevRevealUntil(ability, step);
    const window = draft.revealed[source.player] ?? [];
    if (window.length === 0 || (prevReveal?.match && !findRevealedMatch(draft, ctx, source.player, prevReveal.match))) {
      clearRevealedToDeck(draft, source.player, { shuffleAll: (prevReveal?.max ?? 99) > 1 });
      return 'skip';
    }
    return 'proceed';
  }

  if (step.op === 'play_from_hand' || step.op === 'play_from_discard') {
    const picked = collected.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
    if (picked) {
      const card = ctx.catalog.getCard(instance(draft, picked.instanceId).cardId);
      if (card && (card.type === 'spell' || card.type === 'companion')) {
        return 'run_now';
      }
      if (step.destination?.kind === 'choice' && !collected[step.destination.index]) {
        const destAsk = asks[step.destination.index];
        if (destAsk && !hasPlayableDestination(draft, source.player, card, destAsk.kind)) {
          return 'skip';
        }
      }
    }
    return 'proceed';
  }

  if (step.op === 'discard_from_hand' && (draft.players[source.player]?.hand.length ?? 0) === 0) {
    return 'skip';
  }

  if (step.op === 'resolve_peek_discard_draw' && (draft.peeks[source.player]?.length ?? 0) === 0) {
    return 'skip';
  }

  return 'proceed';
}

function stepChoiceIndices(effect: EffectSpec): number[] {
  const indices = new Set<number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (
      (record.kind === 'choice' || record.kind === 'choice_zone_creature' || record.kind === 'chosen_amount') &&
      typeof record.index === 'number'
    ) {
      indices.add(record.index);
    }
    for (const item of Object.values(record)) visit(item);
  };
  visit(effect);
  if (effect.op === 'discard_from_hand') {
    for (let k = 0; k < effect.count; k += 1) indices.add(k);
  }
  if (
    effect.op === 'play_from_hand' ||
    effect.op === 'play_from_discard' ||
    effect.op === 'redistribute_damage' ||
    (effect.op === 'set_land_type' && effect.landType === 'chosen') ||
    effect.op === 'discard_chosen' ||
    effect.op === 'resolve_peek'
  ) {
    indices.add(0);
  }
  return [...indices].sort((a, b) => a - b);
}

function nextStepAskIndex(step: EffectSpec, collected: TargetChoice[]): number | null {
  const gateIndices = (step.conditions ?? [])
    .filter((c): c is Extract<typeof c, { kind: 'if_option' }> => c.kind === 'if_option')
    .map((c) => c.index)
    .sort((a, b) => a - b);
  for (const idx of gateIndices) {
    const answer = collected[idx];
    if (!answer || answer.kind !== 'option') return idx;
  }
  if (step.op === 'distribute_damage') {
    const need = effectChoiceNeed(step);
    if (collected.length < need) return collected.length;
    return null;
  }
  if (step.op === 'repeat_effect') {
    const need = effectChoiceNeed(step);
    if (collected.length < need) return collected.length;
    return null;
  }
  for (const idx of stepChoiceIndices(step)) {
    const answer = collected[idx];
    if (!answer || (answer.kind === 'option' && answer.option === '__skip__')) return idx;
  }
  return null;
}

function padCollectedTo(collected: TargetChoice[], targetLen: number): TargetChoice[] {
  if (collected.length >= targetLen) return collected.slice(0, targetLen);
  const out = [...collected];
  while (out.length < targetLen) out.push({ kind: 'option', option: '__skip__' });
  return out;
}

function canExecuteStepChoice(
  draft: MatchState,
  ctx: Ctx,
  ability: AbilitySpec,
  source: EffectSource,
  step: EffectSpec,
  collected: TargetChoice[],
  payload: TriggerPayload | undefined,
  askIndex: number,
): boolean {
  const asks = ability.targets ?? [];
  const askCollected = padCollectedTo(collected, askIndex);
  if (!hasLegalChoice(draft, ctx, source, asks, askCollected)) return false;
  const nextAsk = asks[askIndex];
  if (nextAsk?.kind === 'damage_distribution' && (step.op === 'distribute_damage' || step.op === 'redistribute_damage')) {
    const targets = resolveTarget(draft, ctx, step.among, source, collected, payload).filter(
      (t) => t.kind === 'creature' || t.kind === 'building',
    );
    if (targets.length === 0) {
      if (step.op === 'redistribute_damage') return false;
      const total = resolveStatAmount(draft, ctx, source, step.amount, payload, collected);
      if (total > 0) return false;
    }
  }
  return true;
}

function runSteps(
  draft: Draft<MatchState>,
  ctx: Ctx,
  ability: AbilitySpec,
  source: EffectSource,
  steps: EffectSpec[],
  collected: TargetChoice[],
  payload: TriggerPayload | undefined,
  origin: QueuedAbility | undefined,
): void {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    // Branch gate (docs §6 «Ветвление»): a step with `if_option` conditions may
    // not run before its `choose_option` answer is collected (pause and ask),
    // and is skipped entirely when the collected answer routes elsewhere —
    // together with its choices, so unchosen branches are never asked.
    const gate = (step.conditions ?? []).filter((c) => c.kind === 'if_option');
    const gateNeedsAnswer = gate.some((c) => {
      const answer = collected[c.index];
      return !answer || answer.kind !== 'option';
    });
    // Routed out by an already-collected answer: skip before the need check so
    // the unchosen branch's targets are never asked («skip»-style options).
    if (gate.length > 0 && !gateNeedsAnswer && !ifOptionHolds(step.conditions, collected)) continue;

    const pre = checkStepPrecondition(draft, ctx, ability, source, step, collected, payload);
    if (pre === 'skip') continue;
    if (pre === 'run_now') {
      runEffect(draft, ctx, step, source, collected, payload);
      continue;
    }

    const nextAskIndex = nextStepAskIndex(step, collected);
    if (gateNeedsAnswer || nextAskIndex !== null) {
      const askIndex = nextAskIndex ?? collected.length;
      const asks = ability.targets ?? [];
      if (!asks[askIndex]) {
        throw new DomainError('target_required', `step ${i + 1} needs more target(s)`);
      }
      if (origin) {
        if (!canExecuteStepChoice(draft, ctx, ability, source, step, collected, payload, askIndex)) {
          delete draft.revealed[source.player];
          delete draft.peeks[source.player];
          return;
        }
        draft.pending = {
          player: origin.beneficiary ?? source.player,
          ask: { kind: 'effect_step', askIndex, collected: padCollectedTo(collected, askIndex) },
          current: origin,
          queue: ctx.frame.queue,
          resumeEffects: steps.slice(i),
        };
        ctx.frame.queue = [];
        emit(ctx, {
          type: 'choice_required',
          player: origin.beneficiary ?? source.player,
          kind: 'target',
          askIndex,
          askCount: asks.length,
        });
        return;
      }
      // Command-driven ability without pre-collected choices: reject.
      throw new DomainError('target_required', `step ${i + 1} needs more target(s)`);
    }
    runEffect(draft, ctx, step, source, collected, payload);
  }
}

/**
 * Number of choices an effect consumes. Explicit `choice` TargetRefs and the
 * implicit hand picks of `discard_from_hand` both consume declared asks.
 */
function effectChoiceNeed(effect: EffectSpec): number {
  let max = -1;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (
      (record.kind === 'choice' || record.kind === 'choice_zone_creature') &&
      typeof record.index === 'number'
    ) {
      max = Math.max(max, record.index);
    }
    if (record.kind === 'chosen_amount' && typeof record.index === 'number') {
      max = Math.max(max, record.index);
    }
    for (const item of Object.values(record)) visit(item);
  };
  visit(effect);
  if (effect.op === 'discard_from_hand') {
    return Math.max(max + 1, effect.count);
  }
  if (effect.op === 'play_from_hand') {
    // implicit hand-card pick (ask own_hand_card) + declared destination choice
    return Math.max(max + 1, 1);
  }
  if (effect.op === 'play_from_discard') {
    // discard-card pick (ask own_discard_card / any_discard_card) + destination
    return Math.max(max + 1, 1);
  }
  if (effect.op === 'redistribute_damage') return Math.max(max + 1, 1);
  // distribute_damage consumes the amounts answer IN ADDITION to any
  // chosen_amount refs inside (Абрака-тилиус: heal step asks the amount first).
  if (effect.op === 'distribute_damage') return Math.max(max + 1, 0) + 1;
  if (effect.op === 'repeat_effect') {
    const times = typeof effect.times === 'number' ? effect.times : 1;
    return Math.max(max + 1, times * countChoiceRefs(effect.effect));
  }
  if (effect.op === 'set_land_type' && effect.landType === 'chosen') return Math.max(max + 1, 1);
  if (effect.op === 'discard_chosen') return Math.max(max + 1, 1);
  if (effect.op === 'resolve_peek') return Math.max(max + 1, 1);
  return max + 1;
}

/**
 * Do the step's `if_option` conditions rule the step out? An answer that is
 * not collected YET does not rule it out — the need-check below will pause and
 * ask for it; only a collected, mismatching answer skips the branch.
 */
function ifOptionHolds(conditions: EffectSpec['conditions'], collected: TargetChoice[]): boolean {
  for (const cond of conditions ?? []) {
    if (cond.kind !== 'if_option') continue;
    const answer = collected[cond.index];
    if (!answer || answer.kind !== 'option') return true;
    const allowed = cond.options ?? (cond.option !== undefined ? [cond.option] : []);
    if (!allowed.includes(answer.option)) return false;
  }
  return true;
}

/** Distinct `choice` indices consumed by one effect (docs §H2 repeat_effect). */
export function countChoiceRefs(effect: EffectSpec): number {
  let max = -1;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (record.kind === 'choice' && typeof record.index === 'number') max = Math.max(max, record.index);
    for (const item of Object.values(record)) visit(item);
  };
  visit(effect);
  return max + 1;
}

/** Direct execution for player-initiated abilities (floop / hero_ability / on_cast). */
export function runAbilityDirect(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  ability: AbilitySpec,
  choices: TargetChoice[] | undefined,
  origin?: QueuedAbility,
): void {
  if (!conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
  runAbilityEffect(draft, ctx, ability, source, choices, undefined, origin);
}

/** Mark a triggered once-per-turn ability as used, before any optional pause. */
function markOncePerTurn(draft: Draft<MatchState>, qa: QueuedAbility): boolean {
  const sourceKey = qa.instanceId ?? 'hero';
  const key = `${qa.player}:${sourceKey}:${qa.abilityIndex}`;
  if (draft.abilityUses[key] === draft.turn) return false;
  draft.abilityUses[key] = draft.turn;
  return true;
}

/** «В первый раз …»: a once-per-game ability is used only once per match. */
function markOncePerGame(draft: Draft<MatchState>, qa: QueuedAbility): boolean {
  const sourceKey = qa.instanceId ?? 'hero';
  const key = `${qa.player}:${sourceKey}:${qa.abilityIndex}`;
  if (draft.abilityUses[key] !== undefined) return false;
  draft.abilityUses[key] = draft.turn;
  return true;
}

/** Process the queue; pauses into MatchState.pending when input is required. */
export function drainTriggers(draft: Draft<MatchState>, ctx: Ctx): void {
  while (ctx.frame.queue.length > 0) {
    if (draft.pending) return; // already paused; resumed by resolve_choice
    if (draft.status === 'finished') {
      ctx.frame.queue = [];
      return;
    }
    ctx.frame.steps += 1;
    if (ctx.frame.steps > 500) throw new DomainError('trigger_storm', 'trigger queue exceeded 500 steps');
    const qa = ctx.frame.queue.shift()!;
    const ability = abilityOf(draft, ctx, qa);
    if (!ability) continue;
    // Условия проверяются ДО паузы: мёртвая реакция не должна останавливать
    // матч вопросом (Привлекательный слон, Квадурай, Жучья госпожа).
    if (
      ability.conditions &&
      !conditionsHold(draft, ctx, { player: qa.player, instanceId: qa.instanceId }, ability.conditions, undefined, qa.payload)
    ) {
      continue;
    }
    if (ability.oncePerTurn && !markOncePerTurn(draft, qa)) continue;
    if (ability.oncePerGame && !markOncePerGame(draft, qa)) continue;
    // Pre-collected command targets: apply directly (validated atomically at
    // command validation); interactive arrays always pause inside the steps.
    if (qa.choices && !ability.optional && !Array.isArray(ability.effect)) {
      validateChoices(
        draft,
        ctx,
        { player: qa.player, instanceId: qa.instanceId },
        ability.targets,
        qa.choices,
      );
      runQueuedAbility(draft, ctx, qa, qa.choices);
      continue;
    }
    if (ability.optional) {
      if (
        !Array.isArray(ability.effect) &&
        (ability.targets?.length ?? 0) > 0 &&
        !hasLegalChoice(draft, ctx, { player: qa.player, instanceId: qa.instanceId }, ability.targets!, [])
      ) {
        continue;
      }
      pause(draft, ctx, qa, { kind: 'optional' });
      return;
    }
    // Interactive arrays collect their choices through effect_step where each
    // effect needs them; declared targets are not pre-asked up front.
    if (Array.isArray(ability.effect)) {
      runQueuedAbility(draft, ctx, qa, undefined);
      continue;
    }
    if ((ability.targets?.length ?? 0) > 0) {
      if (!hasLegalChoice(draft, ctx, { player: qa.player, instanceId: qa.instanceId }, ability.targets!, [])) {
        continue;
      }
      pause(draft, ctx, qa, { kind: 'target', askIndex: 0, collected: [] });
      return;
    }
    runQueuedAbility(draft, ctx, qa, undefined);
  }
}

/** The source that owns the ability, independent of who answers its pendingChoice. */
function effectSourceOf(qa: QueuedAbility): EffectSource {
  return { player: qa.player, instanceId: qa.instanceId };
}

function pause(
  draft: Draft<MatchState>,
  ctx: Ctx,
  qa: QueuedAbility,
  ask:
    | { kind: 'optional' }
    | { kind: 'target'; askIndex: number; collected: TargetChoice[] },
): void {
  const ability = abilityOf(draft, ctx, qa)!;
  const pendingPlayer = qa.beneficiary ?? qa.player;
  draft.pending = { player: pendingPlayer, ask, current: qa, queue: [...ctx.frame.queue] };
  ctx.frame.queue = [];
  if (ask.kind === 'optional') {
    emit(ctx, { type: 'choice_required', player: pendingPlayer, kind: 'optional' });
  } else {
    emit(ctx, {
      type: 'choice_required',
      player: pendingPlayer,
      kind: 'target',
      askIndex: ask.askIndex,
      askCount: ability.targets?.length ?? 0,
    });
  }
}

/**
 * Apply a `resolve_choice` answer and continue the paused transition.
 * Targets arrive one ask per command; «optional» takes proceed yes/no.
 */
export function resolvePending(
  draft: Draft<MatchState>,
  ctx: Ctx,
  answer: { proceed?: boolean; targets?: TargetChoice[] },
): void {
  const pending = draft.pending;
  if (!pending) throw new DomainError('no_pending_choice', 'nothing is awaited');
  const ability = abilityOf(draft, ctx, pending.current);
  if (!ability) {
    // Source vanished while paused; skip the ability and continue the queue.
    delete draft.revealed[pending.current.player];
    delete draft.peeks[pending.current.player];
    draft.pending = null;
    ctx.frame.queue = pending.queue;
    drainTriggers(draft, ctx);
    if (!draft.pending) afterEffects(draft, ctx);
    return;
  }

  if (pending.ask.kind === 'effect_step') {
    const asks = ability.targets ?? [];
    const ask = asks[pending.ask.askIndex];
    if (!ask) throw new DomainError('no_pending_choice', 'ask index out of range');
    const choice = answer.targets?.[0];
    if (!choice) throw new DomainError('target_required', `ask ${pending.ask.askIndex + 1} needs one choice`);
    const source = effectSourceOf(pending.current);
    validateChoices(draft, ctx, source, [ask], [choice]);
    const collected = padCollectedTo(pending.ask.collected, pending.ask.askIndex);
    collected.push(choice);
    emit(ctx, {
      type: 'choice_resolved',
      player: pending.player,
      kind: 'target',
      askIndex: pending.ask.askIndex,
    });
    const resumeEffects = pending.resumeEffects ?? [];
    finishPending(draft, ctx, pending);
    runSteps(draft, ctx, ability, source, resumeEffects, collected, undefined, pending.current);
    drainTriggers(draft, ctx);
    if (!draft.pending) afterEffects(draft, ctx);
    return;
  }

  let choices: TargetChoice[] | undefined;
  if (pending.ask.kind === 'optional') {
    if (answer.proceed !== true) {
      finishPending(draft, ctx, pending);
      drainTriggers(draft, ctx);
      if (!draft.pending) afterEffects(draft, ctx);
      return;
    }
    if (Array.isArray(ability.effect)) {
      finishPending(draft, ctx, pending);
      runQueuedAbility(draft, ctx, pending.current, undefined);
      drainTriggers(draft, ctx);
      if (!draft.pending) afterEffects(draft, ctx);
      return;
    }
    if ((ability.targets?.length ?? 0) > 0) {
      if (!hasLegalChoice(draft, ctx, effectSourceOf(pending.current), ability.targets!, [])) {
        finishPending(draft, ctx, pending);
        drainTriggers(draft, ctx);
        if (!draft.pending) afterEffects(draft, ctx);
        return;
      }
      pending.ask = { kind: 'target', askIndex: 0, collected: [] };
      emit(ctx, { type: 'choice_required', player: pending.player, kind: 'target', askIndex: 0, askCount: ability.targets!.length });
      return;
    }
    choices = undefined;
  } else {
    const asks = ability.targets ?? [];
    const ask = asks[pending.ask.askIndex];
    if (!ask) throw new DomainError('no_pending_choice', 'ask index out of range');
    const choice = answer.targets?.[0];
    if (!choice) throw new DomainError('target_required', `ask ${pending.ask.askIndex + 1} needs one choice`);
    // Валидируем собранную ПРЕФИКС-часть набора: ответы приходят по одному
    // (docs/MECHANICS-V2.md §6), поэтому сверяем ask[0..askIndex] с собранными.
    const source = effectSourceOf(pending.current);
    validateChoices(
      draft,
      ctx,
      source,
      asks.slice(0, pending.ask.askIndex + 1),
      [...pending.ask.collected, choice],
    );
    pending.ask.collected.push(choice);
    emit(ctx, {
      type: 'choice_resolved',
      player: pending.player,
      kind: 'target',
      askIndex: pending.ask.askIndex,
    });
    if (pending.ask.askIndex + 1 < asks.length) {
      if (!hasLegalChoice(draft, ctx, source, asks, pending.ask.collected)) {
        delete draft.revealed[source.player];
        delete draft.peeks[source.player];
        finishPending(draft, ctx, pending);
        drainTriggers(draft, ctx);
        if (!draft.pending) afterEffects(draft, ctx);
        return;
      }
      pending.ask.askIndex += 1;
      emit(ctx, {
        type: 'choice_required',
        player: pending.player,
        kind: 'target',
        askIndex: pending.ask.askIndex,
        askCount: asks.length,
      });
      return;
    }
    choices = pending.ask.collected;
  }

  finishPending(draft, ctx, pending);
  runQueuedAbility(draft, ctx, pending.current, choices);
  drainTriggers(draft, ctx);
  if (!draft.pending) afterEffects(draft, ctx);
}

function finishPending(draft: Draft<MatchState>, ctx: Ctx, pending: NonNullable<MatchState['pending']>): void {
  if (pending.ask.kind === 'optional') {
    emit(ctx, { type: 'choice_resolved', player: pending.player, kind: 'optional' });
  }
  draft.pending = null;
  ctx.frame.queue = pending.queue;
  // Finalize a spell whose `on_cast` resolution paused on pending: discard after resolving.
  if (pending.current.instanceId) {
    const inst = draft.instances[pending.current.instanceId];
    if (inst && inst.location === 'cast' && draft.castSpells.includes(inst.id)) {
      inst.location = 'discard';
      draft.players[inst.owner ?? inst.controller]!.discard.push(inst.id);
    }
  }
}

/**
 * Timer default (docs/MECHANICS-V2.md §6): the awaiting player did not answer
 * in time — optional abilities are skipped, targeted ones are cancelled; the
 * rest of the queue drains so the turn never stalls.
 */
export function skipPending(draft: Draft<MatchState>, ctx: Ctx): void {
  if (!draft.pending) return;
  const pending = draft.pending;
  if (pending.ask.kind === 'optional') {
    finishPending(draft, ctx, pending);
  } else {
    emit(ctx, {
      type: 'choice_resolved',
      player: pending.player,
      kind: 'target',
      askIndex: pending.ask.askIndex,
    });
    // The cards stay in the deck in their original order; clear the public window
    // and any private peek opened before the pause (docs §H8). Both keys: the
    // window owner may be the ability source or the answering beneficiary.
    delete draft.revealed[pending.current.player];
    delete draft.revealed[pending.player];
    delete draft.peeks[pending.current.player];
    delete draft.peeks[pending.player];
    draft.pending = null;
    ctx.frame.queue = pending.queue;
    if (pending.current.instanceId) {
      const inst = draft.instances[pending.current.instanceId];
      if (inst && inst.location === 'cast' && draft.castSpells.includes(inst.id)) {
        inst.location = 'discard';
        draft.players[inst.owner ?? inst.controller]!.discard.push(inst.id);
      }
    }
  }
  drainTriggers(draft, ctx);
  if (!draft.pending) afterEffects(draft, ctx);
}

export interface PendingDamageDistribution {
  mode: 'reassign' | 'add';
  targetIds: string[];
  totalToAdd?: number;
  allowLethal: boolean;
}

/**
 * Pure domain view helper for `damage_distribution` asks: computes concrete
 * targetIds via `resolveTarget`, `totalToAdd` via `resolveStatAmount`, and
 * `allowLethal` via `cap === 'none'`.
 */
export function pendingDamageDistribution(
  state: MatchState,
  deps: Pick<Ctx, 'config' | 'catalog'>,
): PendingDamageDistribution | undefined {
  const pending = state.pending;
  if (!pending || pending.ask.kind === 'optional') return undefined;
  const ability = abilityOf(state, deps, pending.current);
  if (!ability) return undefined;
  const ask = ability.targets?.[pending.ask.askIndex];
  if (!ask || ask.kind !== 'damage_distribution') return undefined;

  const steps = pending.resumeEffects ?? (Array.isArray(ability.effect) ? ability.effect : ability.effect ? [ability.effect] : []);
  const firstStep = steps[0];
  const effect =
    firstStep && (firstStep.op === 'distribute_damage' || firstStep.op === 'redistribute_damage')
      ? firstStep
      : steps.find(
          (e): e is Extract<EffectSpec, { op: 'distribute_damage' | 'redistribute_damage' }> =>
            e.op === 'distribute_damage' || e.op === 'redistribute_damage',
        );
  if (!effect) {
    const pairTargets =
      typeof ability.params?.a === 'string' && typeof ability.params?.b === 'string'
        ? [ability.params.a, ability.params.b].filter((id) => state.instances[id]?.location === 'field')
        : null;
    const ownCreatures = pairTargets ?? (state.players[pending.player]?.zones
      .map((z) => z.creature)
      .filter((id): id is string => id !== null) ?? []);
    return {
      mode: ask.mode ?? 'reassign',
      targetIds: ownCreatures,
      allowLethal: false,
    };
  }

  const source = effectSourceOf(pending.current);
  const choices = pending.ask.collected;
  const payload = pending.current.payload;
  const targetIds = resolveTarget(state, deps, effect.among, source, choices, payload)
    .filter((t): t is Extract<ResolvedTarget, { kind: 'creature' | 'building' }> => t.kind === 'creature' || t.kind === 'building')
    .map((t) => t.instanceId);
  const allowLethal = effect.cap === 'none';

  if (effect.op === 'distribute_damage') {
    const totalToAdd = resolveStatAmount(state, deps, source, effect.amount, payload, choices);
    return { mode: 'add', targetIds, totalToAdd, allowLethal };
  }
  return { mode: 'reassign', targetIds, allowLethal };
}

export interface PendingTokenRemovalTarget {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId: PlayerId;
  zone?: number;
  available: Record<string, number>;
}

export interface PendingTokenRemoval {
  mode: 'up_to_n' | 'exact_k';
  tokenTypes: TokenKind[];
  min: number;
  max: number;
  label?: string;
  targets: PendingTokenRemovalTarget[];
}

export function pendingTokenRemoval(
  state: MatchState,
  deps: Pick<Ctx, 'config' | 'catalog'>,
): PendingTokenRemoval | undefined {
  const pending = state.pending;
  if (!pending || pending.ask.kind === 'optional') return undefined;
  const ability = abilityOf(state, deps, pending.current);
  if (!ability) return undefined;
  const ask = ability.targets?.[pending.ask.askIndex];
  if (!ask || ask.kind !== 'token_removal' || !ask.tokenRemoval) return undefined;
  const spec = ask.tokenRemoval;
  const source = effectSourceOf(pending.current);
  const raw = resolveTokenRemovalTargets(state, deps, source, spec);
  const grouped = new Map<string, PendingTokenRemovalTarget>();
  for (const t of raw) {
    const key = t.kind === 'creature' ? `c:${t.instanceId}` : t.kind === 'land' ? `l:${t.playerId}:${t.zone}` : `p:${t.playerId}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        kind: t.kind,
        instanceId: t.instanceId,
        playerId: t.playerId,
        zone: t.zone,
        available: {},
      };
      grouped.set(key, entry);
    }
    entry.available[t.token] = t.available;
  }
  const min = spec.min ?? (spec.mode === 'exact_k' ? 1 : 0);
  const max = spec.max ?? (spec.mode === 'exact_k' ? min : 99);
  return {
    mode: spec.mode,
    tokenTypes: spec.tokenTypes,
    min,
    max,
    label: ask.label,
    targets: [...grouped.values()],
  };
}
