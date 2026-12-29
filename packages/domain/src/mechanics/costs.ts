import { DomainError } from '../errors';
import type { Ctx } from '../util';
import { instance } from '../util';
import type { Draft } from 'immer';
import type { AdditionalCost } from './types';
import type { MatchState, PlayerId } from '../types';
import type { TargetChoice } from './types';

function leadingCardCount(providedTargets?: TargetChoice[]): number {
  if (!providedTargets) return 0;
  let n = 0;
  for (const t of providedTargets) {
    if (t.kind === 'card') n += 1;
    else break;
  }
  return n;
}

/** Number of player picks the additional cost requires (before declared targets). */
export function costPicksCount(cost: AdditionalCost | undefined, providedTargets?: TargetChoice[]): number {
  if (!cost) return 0;
  let orCount = 0;
  if (cost.discardFromHandOrName) {
    // Allow either `nameCount` matching-name cards OR `count` any hand cards (count leading card picks only).
    const cardCount = leadingCardCount(providedTargets);
    orCount =
      providedTargets && cardCount >= cost.discardFromHandOrName.nameCount && cardCount < cost.discardFromHandOrName.count
        ? cost.discardFromHandOrName.nameCount
        : cost.discardFromHandOrName.count;
  }
  return (cost.discardFromHand ?? 0) + (cost.destroyOwnCreature ?? 0) + (cost.destroyOwnBuilding ?? 0) + (cost.floopOwnCreature ?? 0) + (cost.discardFromHandName ? 1 : 0) + orCount;
}

/** Number of hand-card discard picks in additionalCost (`discardFromHand` + optional `discardFromHandName` + `discardFromHandOrName`). */
export function handCostPicksCount(cost: AdditionalCost | undefined, providedTargets?: TargetChoice[]): number {
  if (!cost) return 0;
  let orCount = 0;
  if (cost.discardFromHandOrName) {
    const cardCount = leadingCardCount(providedTargets);
    orCount =
      providedTargets && cardCount >= cost.discardFromHandOrName.nameCount && cardCount < cost.discardFromHandOrName.count
        ? cost.discardFromHandOrName.nameCount
        : cost.discardFromHandOrName.count;
  }
  return (cost.discardFromHand ?? 0) + (cost.discardFromHandName ? 1 : 0) + orCount;
}

/** Validate and collect the discard part of the additional cost (no duplicates). */
export function costPicks(
  targets: TargetChoice[],
  pickCount: number,
  playerId: PlayerId,
  draft: MatchState,
  ctx?: Pick<Ctx, 'catalog'>,
  cost?: AdditionalCost,
): string[] {
  const picks: string[] = [];
  const seen = new Set<string>();
  const nameFilter = cost?.discardFromHandName;
  const orSpec = cost?.discardFromHandOrName;
  const orMatchesNameOnly = Boolean(orSpec && pickCount === orSpec.nameCount && pickCount < orSpec.count);
  for (const pick of targets.slice(0, pickCount)) {
    if (pick.kind !== 'card') {
      throw new DomainError('invalid_choice', 'additional cost needs a card from your hand');
    }
    if (seen.has(pick.instanceId)) {
      throw new DomainError('invalid_choice', 'additional cost cannot pick the same card twice');
    }
    const inst = instance(draft, pick.instanceId);
    if (inst.location !== 'hand' || inst.controller !== playerId) {
      throw new DomainError('invalid_choice', 'additional cost needs a card from your hand');
    }
    if (cost?.landType && ctx) {
      const cardLand = ctx.catalog.getCard(inst.cardId)?.landType;
      if (cardLand !== cost.landType) {
        throw new DomainError('invalid_choice', `additional cost needs a ${cost.landType} card from your hand`);
      }
    }
    if (nameFilter && ctx) {
      const name = (ctx.catalog.getCard(inst.cardId)?.name ?? '').toLowerCase();
      const patterns = nameFilter.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!patterns.some((pat) => name.includes(pat))) {
        throw new DomainError('invalid_choice', `additional cost needs a card with «${nameFilter}» in the name`);
      }
    }
    if (orMatchesNameOnly && orSpec && ctx) {
      const name = (ctx.catalog.getCard(inst.cardId)?.name ?? '').toLowerCase();
      const patterns = orSpec.name.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!patterns.some((pat) => name.includes(pat))) {
        throw new DomainError('invalid_choice', `additional cost needs ${orSpec.count} cards or ${orSpec.nameCount} card with «${orSpec.name}»`);
      }
    }
    seen.add(pick.instanceId);
    picks.push(pick.instanceId);
  }
  return picks;
}

/** Validate the «примени существо» picks: own READY field creatures (no duplicates, cannot pick self). */
export function floopCostPicks(
  targets: TargetChoice[],
  discardCount: number,
  cost: AdditionalCost | undefined,
  draft: MatchState,
  playerId: PlayerId,
  excludeInstanceId?: string,
): string[] {
  const count = cost?.floopOwnCreature ?? 0;
  if (count === 0) return [];
  const start = discardCount + (cost?.destroyOwnCreature ?? 0) + (cost?.destroyOwnBuilding ?? 0);
  const picks: string[] = [];
  const seen = new Set<string>();
  for (const pick of targets.slice(start, start + count)) {
    if (pick.kind !== 'creature') {
      throw new DomainError('invalid_choice', 'floop cost needs an own ready creature');
    }
    if (excludeInstanceId && pick.instanceId === excludeInstanceId) {
      throw new DomainError('invalid_choice', 'floop cost cannot pick the activating card itself');
    }
    if (seen.has(pick.instanceId)) {
      throw new DomainError('invalid_choice', 'floop cost cannot pick the same creature twice');
    }
    const inst = instance(draft, pick.instanceId);
    if (inst.location !== 'field' || inst.controller !== playerId || inst.slot !== 'creature' || inst.flipped) {
      throw new DomainError('invalid_choice', 'floop cost needs an own ready creature');
    }
    seen.add(pick.instanceId);
    picks.push(pick.instanceId);
  }
  return picks;
}

/**
 * Validate and apply the sacrifice part of the additional cost: own creatures
 * first, then own buildings ( Док Смерть, Стрелец Дэника). Returns killed ids.
 */
export function sacrificePicks(
  targets: TargetChoice[],
  discardCount: number,
  cost: AdditionalCost | undefined,
  draft: Draft<MatchState>,
  _ctx: Ctx,
  playerId: PlayerId,
): string[] {
  if (!cost) return [];
  const creatureCount = cost.destroyOwnCreature ?? 0;
  const buildingCount = cost.destroyOwnBuilding ?? 0;
  const total = creatureCount + buildingCount;
  if (total === 0) return [];

  const killed: string[] = [];
  const seen = new Set<string>();
  const pool = targets.slice(discardCount, discardCount + total);
  pool.forEach((pick, i) => {
    if (pick.kind !== 'creature') {
      throw new DomainError('invalid_choice', 'sacrifice cost needs an own field card');
    }
    if (seen.has(pick.instanceId)) {
      throw new DomainError('invalid_choice', 'sacrifice cost cannot pick the same card twice');
    }
    const inst = instance(draft, pick.instanceId);
    const wantBuilding = i >= creatureCount;
    const isBuilding = inst.slot === 'building';
    if (inst.location !== 'field' || inst.controller !== playerId || isBuilding !== wantBuilding) {
      throw new DomainError('invalid_choice', 'sacrifice cost needs an own field card of the right slot');
    }
    seen.add(pick.instanceId);
    killed.push(pick.instanceId);
  });
  return killed;
}
