import { DomainError } from '../errors';
import { instance, player, zoneBuildings, zoneCreatures } from '../util';
import type { Ctx } from '../util';
import type { MatchState, PlayerId } from '../types';
import { alivePlayerIds, opponentsOf, opponentZoneFor, teammatesOf } from '../zones';
import type { EffectSource } from './source';
import { countsAsTypes, targetingSuppressed } from './modifiers';
import { computeEff } from '../stats';
import type {
  TargetAsk,
  TargetChoice,
  TargetFilter,
  TargetRef,
  TokenKind,
  TokenRemovalAskSpec,
} from './types';
export type { TargetRef };

/** Concrete target after resolution. */
export type ResolvedTarget =
  | { kind: 'creature'; instanceId: string }
  | { kind: 'building'; instanceId: string }
  /** A card outside the board (hand / discard / deck top) — discard- and attach-style ops. */
  | { kind: 'card'; instanceId: string }
  | { kind: 'player'; playerId: PlayerId }
  | { kind: 'land'; playerId: PlayerId; zone: number };

function isOpponent(draft: MatchState, sourcePlayer: PlayerId, other: PlayerId): boolean {
  return opponentsOf(draft, sourcePlayer).includes(other);
}

/**
 * Validate the player's choices against the ability's declared asks, in order.
 * Atomic: throws before anything is applied (docs/MECHANICS-V2.md §5).
 */
/** What kind of ability is resolving: suppress.spells/creatureAbilities care (docs §H11). */
function abilityKindOf(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
): 'spell' | 'creature' | 'building' | 'hero' {
  if (!source.instanceId) return 'hero';
  const card = ctx.catalog.getCard(draft.instances[source.instanceId]?.cardId ?? '');
  if (card?.type === 'spell') return 'spell';
  if (card?.type === 'building') return 'building';
  return 'creature';
}

function validateSingleChoice(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  ask: TargetAsk,
  choice: TargetChoice,
  choices: TargetChoice[],
  labelIndex: number,
): void {
  if (!choiceMatchesAsk(draft, ctx, source, ask, choice, choices)) {
    throw new DomainError('invalid_choice', `target ${labelIndex} does not match ask ${ask.kind}`);
  }
  // Защищённое существо нельзя выбрать врагом (Пещера одиночества).
  if (choice.kind === 'creature') {
    const inst = instance(draft, choice.instanceId);
    if (draft.protections.some((pr) => pr.instanceId === choice.instanceId) && inst.controller !== source.player) {
      throw new DomainError('invalid_choice', 'target is protected');
    }
    // «Не может стать целью заклинаний/способностей существ противника»
    // (Облачная башня, docs §H11).
    if (targetingSuppressed(draft, ctx, choice.instanceId, source.player, abilityKindOf(draft, ctx, source))) {
      throw new DomainError('invalid_choice', 'target is shielded from spells and abilities');
    }
  }
  if (ask.filter && !askFilterPasses(draft, ctx, source, choice, ask.filter)) {
    throw new DomainError('invalid_choice', `target ${labelIndex} violates the ask filter`);
  }
}

export function validateChoices(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  asks: TargetAsk[] | undefined,
  choices: TargetChoice[] | undefined,
): void {  const need = asks?.length ?? 0;
  const have = choices?.length ?? 0;
  if (need !== have) {
    throw new DomainError('target_required', `ability needs ${need} targets, got ${have}`);
  }
  if (!asks) return;
  asks.forEach((ask, i) => {
    validateSingleChoice(draft, ctx, source, ask, choices![i]!, choices!, i + 1);
  });
}

function canValidateCandidate(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  ask: TargetAsk,
  collected: TargetChoice[],
  candidate: TargetChoice,
): boolean {
  try {
    // Only validate the candidate against the current `ask` (earlier choices in
    // `collected` may have already been consumed by previous array steps).
    validateSingleChoice(draft, ctx, source, ask, candidate, [...collected, candidate], collected.length + 1);
    return true;
  } catch {
    return false;
  }
}

const MAX_ENUMERATED_AMOUNT = 50;

/**
 * Enumerate legal choices for `ask` given `collected` picks so far.
 * For `amount` with a span > 50, `damage_distribution`, and `token_removal`,
 * returns `[]` (clients render numeric input / dedicated interactive drafts).
 */
export function legalChoicesForAsk(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  ask: TargetAsk,
  collected: TargetChoice[],
): TargetChoice[] {
  const candidates: TargetChoice[] = [];

  switch (ask.kind) {
    case 'heal_or_damage':
      return [
        { kind: 'mode', mode: 'heal' },
        { kind: 'mode', mode: 'damage' },
      ];
    case 'amount': {
      const min = ask.min ?? 0;
      const max = ask.max ?? 99;
      if (max < min || max - min > MAX_ENUMERATED_AMOUNT) return [];
      return Array.from({ length: max - min + 1 }, (_unused, i) => ({
        kind: 'amount' as const,
        value: min + i,
      }));
    }
    case 'choose_option':
      return (ask.options ?? []).map((option) => ({ kind: 'option' as const, option }));
    case 'damage_distribution':
    case 'token_removal':
      return [];
    case 'opponent_player':
    case 'any_player':
      for (const pid of alivePlayerIds(draft)) {
        candidates.push({ kind: 'player', playerId: pid });
      }
      break;
    case 'landscape':
      for (const pid of draft.order) {
        const p = draft.players[pid];
        if (!p || p.eliminated) continue;
        for (let z = 0; z < p.lands.length; z += 1) {
          candidates.push({ kind: 'landscape', player: pid, zone: z });
        }
      }
      break;
    case 'own_landscape': {
      const p = draft.players[source.player];
      if (p && !p.eliminated) {
        for (let z = 0; z < p.lands.length; z += 1) {
          candidates.push({ kind: 'landscape', player: source.player, zone: z });
        }
      }
      break;
    }
    case 'opponent_landscape': {
      for (const pid of opponentsOf(draft, source.player)) {
        const p = draft.players[pid];
        if (p && !p.eliminated) {
          for (let z = 0; z < p.lands.length; z += 1) {
            candidates.push({ kind: 'landscape', player: pid, zone: z });
          }
        }
      }
      break;
    }
    case 'lane_landscape': {
      const lane = laneZone(draft, source, collected);
      if (lane) {
        candidates.push({ kind: 'landscape', player: lane.player, zone: lane.zone });
        const opp = opponentZoneFor(draft, lane.player, lane.zone);
        if (opp) candidates.push({ kind: 'landscape', player: opp.player, zone: opp.zone });
      }
      break;
    }
    case 'creature_or_player':
      for (const pid of alivePlayerIds(draft)) {
        candidates.push({ kind: 'player', playerId: pid });
        const p = draft.players[pid];
        if (!p) continue;
        for (const z of p.zones) {
          for (const cid of zoneCreatures(z)) candidates.push({ kind: 'creature', instanceId: cid });
        }
      }
      break;
    case 'own_creature':
    case 'opponent_creature':
    case 'any_creature':
    case 'lane_creature':
    case 'lane_opponent_creature':
    case 'adjacent_creature':
    case 'adjacent_any_creature':
    case 'own_building':
    case 'opponent_building':
    case 'any_building':
    case 'lane_building':
    case 'lane_opponent_building':
      for (const pid of draft.order) {
        const p = draft.players[pid];
        if (!p || p.eliminated) continue;
        for (const z of p.zones) {
          for (const cid of zoneCreatures(z)) candidates.push({ kind: 'creature', instanceId: cid });
          for (const bid of zoneBuildings(z)) {
            candidates.push({ kind: 'creature', instanceId: bid });
          }
        }
      }
      break;
    case 'own_hand_card': {
      const picked = new Set(
        collected
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      for (const id of draft.players[source.player]?.hand ?? []) {
        if (!picked.has(id)) candidates.push({ kind: 'card', instanceId: id });
      }
      break;
    }
    case 'own_discard_card':
      for (const id of draft.players[source.player]?.discard ?? []) {
        candidates.push({ kind: 'card', instanceId: id });
      }
      break;
    case 'any_discard_card':
      for (const pid of alivePlayerIds(draft)) {
        for (const id of draft.players[pid]?.discard ?? []) {
          candidates.push({ kind: 'card', instanceId: id });
        }
      }
      break;
    case 'visible_card':
      for (const pid of draft.order) {
        const p = draft.players[pid];
        if (!p || p.eliminated) continue;
        for (const z of p.zones) {
          for (const cid of zoneCreatures(z)) candidates.push({ kind: 'card', instanceId: cid });
          for (const bid of zoneBuildings(z)) {
            candidates.push({ kind: 'card', instanceId: bid });
          }
        }
        if (p.companion) candidates.push({ kind: 'card', instanceId: p.companion });
        for (const id of p.discard) {
          candidates.push({ kind: 'card', instanceId: id });
        }
      }
      break;
    case 'revealed_card':
      for (const id of draft.revealed[source.player] ?? []) {
        candidates.push({ kind: 'card', instanceId: id });
      }
      break;
    case 'peek_card':
      for (const id of draft.peeks[source.player] ?? []) {
        candidates.push({ kind: 'card', instanceId: id });
      }
      break;
  }

  return candidates.filter((c) => canValidateCandidate(draft, ctx, source, ask, collected, c));
}

/**
 * Pure check whether AT LEAST ONE legal choice exists for `asks[collected.length]`
 * before pausing the transition into `MatchState.pending`. Prevents impossible
 * pending soft-locks (e.g. empty discard/hand/lane/revealed pool).
 */
export function hasLegalChoice(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  asks: TargetAsk[],
  collected: TargetChoice[],
): boolean {
  const ask = asks[collected.length];
  if (!ask) return false;
  if (ask.kind === 'amount') return (ask.min ?? 0) <= (ask.max ?? 99);
  if (ask.kind === 'damage_distribution') return true;
  if (ask.kind === 'token_removal') {
    if (!ask.tokenRemoval) return false;
    const targets = resolveTokenRemovalTargets(draft, ctx, source, ask.tokenRemoval, collected);
    const totalAvailable = targets.reduce((sum, t) => sum + t.available, 0);
    const minNeed =
      ask.tokenRemoval.mode === 'exact_k'
        ? (ask.tokenRemoval.min ?? 1)
        : Math.max(1, ask.tokenRemoval.min ?? 0);
    return totalAvailable >= minNeed;
  }
  return legalChoicesForAsk(draft, ctx, source, ask, collected).length > 0;
}

/** Ask-level filter (docs/MECHANICS-V2.md §5): ready / landType on the chosen card. */
function askFilterPasses(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  choice: TargetChoice,
  filter: TargetFilter,
): boolean {
  if (choice.kind === 'landscape') {
    const land = draft.players[choice.player]?.lands[choice.zone];
    if (!land) return false;
    if (filter.ready && land.flipped) return false;
    if (filter.flipped !== undefined && Boolean(land.flipped) !== filter.flipped) return false;
    if (filter.frozen !== undefined && Boolean(land.frozen) !== filter.frozen) return false;
    if (filter.empty && draft.players[choice.player]?.zones[choice.zone]?.creature) return false;
    if (filter.noBuilding && zoneBuildings(draft.players[choice.player]!.zones[choice.zone]!).length > 0) return false;
    if (filter.landType && (land.flipped || land.type !== filter.landType)) return false;
    if (filter.zoneToken && land.iceTokens <= 0) return false;
    return true;
  }
  if (choice.kind === 'player') {
    if (filter.excludeSelf && choice.playerId === source.player) return false;
    return true;
  }
  if (choice.kind !== 'creature' && choice.kind !== 'card') return true;
  if (filter.excludeSelf && source.instanceId && choice.instanceId === source.instanceId) return false;
  if (filter.excludeIds && filter.excludeIds.includes(choice.instanceId)) return false;
  const inst = instance(draft, choice.instanceId);
  if (choice.kind === 'creature') {
    if (filter.controller === 'own' && inst.controller !== source.player) return false;
    if (filter.controller === 'opponent' && !isOpponent(draft, source.player, inst.controller)) return false;
    if (filter.controller === 'not_own' && inst.controller === source.player) return false;
    if (filter.maxDefense !== undefined && computeEff(draft, ctx, choice.instanceId).defense > filter.maxDefense) return false;
  }
  if (filter.enteredThisTurn && !inst.enteredThisTurn) return false;
  if (filter.movedThisTurn && !inst.movedThisTurn) return false;
  if (filter.ready && inst.flipped) return false;
  if (filter.flipped === true && !inst.flipped) return false;
  if (filter.flipped === false && inst.flipped) return false;
  if (filter.undamaged === true && inst.damage > 0) return false;
  if (filter.landType && !landTypeMatches(draft, ctx, choice.instanceId, filter.landType)) return false;
  if (filter.zoneToken) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || owner.lands[inst.zone]!.iceTokens <= 0) return false;
  }
  // Тип и стоимость карты (выбор из сброса: «строение», «существо стоимостью 2 или менее»).
  if (
    filter.cardType ||
    filter.minCost !== undefined ||
    filter.maxCost !== undefined ||
    filter.exactCost !== undefined ||
    filter.cardIds ||
    filter.nameContains
  ) {
    const card = ctx.catalog.getCard(inst.cardId);
    if (!card) return false;
    if (filter.cardType && card.type !== filter.cardType) return false;
    if (filter.minCost !== undefined && card.cost < filter.minCost) return false;
    if (filter.maxCost !== undefined && card.cost > filter.maxCost) return false;
    if (filter.exactCost !== undefined && card.cost !== filter.exactCost) return false;
    if (filter.cardIds && !filter.cardIds.includes(card.id)) return false;
    if (filter.nameContains) {
      const lower = card.name.toLowerCase();
      const pats = filter.nameContains.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (pats.length > 0 && !pats.some((pat) => lower.includes(pat))) return false;
    }
  }
  return true;
}

/** Card land type plus «считается …» overrides (Кроха слон, город). */
function landTypeMatches(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
  landType: string,
): boolean {
  const inst = instance(draft, instanceId);
  const card = ctx.catalog.getCard(inst.cardId);
  if (card && card.landType === landType) return true;
  return countsAsTypes(draft, ctx, instanceId).includes(landType);
}

export interface TokenRemovalTargetInfo {
  kind: 'creature' | 'land' | 'player';
  playerId: PlayerId;
  zone?: number;
  instanceId?: string;
  token: TokenKind;
  available: number;
}

function tokenRemovalPickKey(p: {
  kind: 'creature' | 'land' | 'player';
  playerId?: PlayerId;
  zone?: number;
  instanceId?: string;
  token: TokenKind;
}): string {
  if (p.kind === 'creature') return `creature:${p.instanceId ?? ''}:${p.token}`;
  if (p.kind === 'land') return `land:${p.playerId ?? ''}:${p.zone ?? ''}:${p.token}`;
  return `player:${p.playerId ?? ''}:${p.token}`;
}

function collectInstanceTokens(
  inst: ReturnType<typeof instance>,
  tokenTypes: TokenKind[],
  out: TokenRemovalTargetInfo[],
): void {
  const push = (token: TokenKind, available: number): void => {
    if (available > 0 && tokenTypes.includes(token)) {
      out.push({
        kind: 'creature',
        playerId: inst.controller,
        zone: inst.zone ?? undefined,
        instanceId: inst.id,
        token,
        available,
      });
    }
  };
  push('damage', inst.damage);
  push('burn', inst.burnTokens ?? 0);
  push('shield', inst.shield);
  push('attack_token', inst.bonusAttack);
  push('defense_token', inst.bonusDefense);
}

export function resolveTokenRemovalTargets(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  spec: TokenRemovalAskSpec,
  choices?: TargetChoice[],
): TokenRemovalTargetInfo[] {
  const out: TokenRemovalTargetInfo[] = [];
  const allowIce = spec.tokenTypes.includes('ice');
  const allowBurn = spec.tokenTypes.includes('burn');
  const allowPlayer = !spec.targetRef || spec.targetRef.kind === 'each_own_land_and_hero';

  if (spec.targetRef) {
    const targets = resolveTarget(draft, ctx, spec.targetRef, source, choices);
    for (const t of targets) {
      if (t.kind === 'creature') {
        const inst = draft.instances[t.instanceId];
        if (inst) collectInstanceTokens(inst, spec.tokenTypes, out);
      } else if (t.kind === 'land' && allowIce) {
        const land = draft.players[t.playerId]?.lands[t.zone];
        if (land && land.iceTokens > 0) {
          out.push({
            kind: 'land',
            playerId: t.playerId,
            zone: t.zone,
            token: 'ice',
            available: land.iceTokens,
          });
        }
      } else if (t.kind === 'player') {
        const p = draft.players[t.playerId];
        if (p && !p.eliminated) {
          if (allowIce && (p.heroIceTokens ?? 0) > 0) {
            out.push({ kind: 'player', playerId: t.playerId, token: 'ice', available: p.heroIceTokens ?? 0 });
          }
          if (allowBurn && (p.burnTokens ?? 0) > 0) {
            out.push({ kind: 'player', playerId: t.playerId, token: 'burn', available: p.burnTokens ?? 0 });
          }
        }
      }
    }
    if (allowPlayer && allowIce && spec.targetRef.kind === 'each_own_land_and_hero') {
      const p = draft.players[source.player];
      if (p && !p.eliminated && (p.heroIceTokens ?? 0) > 0) {
        out.push({
          kind: 'player',
          playerId: source.player,
          token: 'ice',
          available: p.heroIceTokens ?? 0,
        });
      }
    }
    return out;
  }

  for (const pid of alivePlayerIds(draft)) {
    const p = draft.players[pid]!;
    for (let z = 0; z < p.zones.length; z += 1) {
      const cid = p.zones[z]?.creature;
      if (cid) {
        const inst = draft.instances[cid];
        if (inst) collectInstanceTokens(inst, spec.tokenTypes, out);
      }
      const land = p.lands[z];
      if (land && allowIce && land.iceTokens > 0) {
        out.push({
          kind: 'land',
          playerId: pid,
          zone: z,
          token: 'ice',
          available: land.iceTokens,
        });
      }
    }
    if (allowIce && (p.heroIceTokens ?? 0) > 0) {
      out.push({
        kind: 'player',
        playerId: pid,
        token: 'ice',
        available: p.heroIceTokens ?? 0,
      });
    }
    if (allowBurn && (p.burnTokens ?? 0) > 0) {
      out.push({
        kind: 'player',
        playerId: pid,
        token: 'burn',
        available: p.burnTokens ?? 0,
      });
    }
  }
  return out;
}

export function isValidTokenRemovalChoice(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  spec: TokenRemovalAskSpec,
  choice: TargetChoice,
  choices?: TargetChoice[],
): boolean {
  if (choice.kind !== 'token_removal') return false;
  const targets = resolveTokenRemovalTargets(draft, ctx, source, spec, choices);
  const availMap = new Map<string, number>();
  for (const t of targets) {
    availMap.set(tokenRemovalPickKey(t), t.available);
  }
  const usedMap = new Map<string, number>();
  let total = 0;
  for (const pick of choice.removals) {
    if (!Number.isInteger(pick.count) || pick.count <= 0) return false;
    if (!spec.tokenTypes.includes(pick.token)) return false;
    const key = tokenRemovalPickKey(pick);
    const avail = availMap.get(key) ?? 0;
    const nextUsed = (usedMap.get(key) ?? 0) + pick.count;
    if (nextUsed > avail) return false;
    usedMap.set(key, nextUsed);
    total += pick.count;
  }
  const min = spec.min ?? (spec.mode === 'exact_k' ? 1 : 0);
  const max = spec.max ?? (spec.mode === 'exact_k' ? min : 99);
  return total >= min && total <= max;
}

function isInSameLane(
  draft: MatchState,
  lane: { player: PlayerId; zone: number },
  targetPlayer: PlayerId,
  targetZone: number | null,
): boolean {
  if (targetZone === null) return false;
  if (targetPlayer === lane.player && targetZone === lane.zone) return true;
  const opp = opponentZoneFor(draft, lane.player, lane.zone);
  return Boolean(opp && opp.player === targetPlayer && opp.zone === targetZone);
}

function choiceMatchesAsk(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  ask: TargetAsk,
  choice: TargetChoice,
  choices: TargetChoice[],
): boolean {
  switch (ask.kind) {
    case 'own_creature':
      return (
        choice.kind === 'creature' &&
        isFieldCreature(draft, choice.instanceId) &&
        instance(draft, choice.instanceId).controller === source.player
      );
    case 'opponent_creature':
      return (
        choice.kind === 'creature' &&
        isFieldCreature(draft, choice.instanceId) &&
        isOpponent(draft, source.player, instance(draft, choice.instanceId).controller)
      );
    case 'any_creature':
      return choice.kind === 'creature' && isFieldCreature(draft, choice.instanceId);
    case 'lane_creature': {
      if (choice.kind !== 'creature' || !isFieldCreature(draft, choice.instanceId)) return false;
      const inst = instance(draft, choice.instanceId);
      const lane = laneZone(draft, source, choices);
      return lane !== null && isInSameLane(draft, lane, inst.controller, inst.zone);
    }
    case 'lane_opponent_creature': {
      if (choice.kind !== 'creature' || !isFieldCreature(draft, choice.instanceId)) return false;
      const inst = instance(draft, choice.instanceId);
      const lane = laneZone(draft, source, choices);
      return (
        lane !== null &&
        isInSameLane(draft, lane, inst.controller, inst.zone) &&
        isOpponent(draft, source.player, inst.controller)
      );
    }
    case 'opponent_player':
      return choice.kind === 'player' && isOpponent(draft, source.player, choice.playerId);
    case 'any_player':
      return choice.kind === 'player' && alivePlayerIds(draft).includes(choice.playerId);
    case 'creature_or_player':
      if (choice.kind === 'player') return alivePlayerIds(draft).includes(choice.playerId);
      if (choice.kind === 'creature') return isFieldCreature(draft, choice.instanceId);
      return false;
    case 'landscape': {
      if (choice.kind !== 'landscape') return false;
      const p = draft.players[choice.player];
      return Boolean(p && !p.eliminated && choice.zone >= 0 && choice.zone < p.lands.length);
    }
    case 'own_landscape': {
      if (choice.kind !== 'landscape') return false;
      const p = draft.players[choice.player];
      return Boolean(p && !p.eliminated && choice.player === source.player && choice.zone >= 0 && choice.zone < p.lands.length);
    }
    case 'opponent_landscape': {
      if (choice.kind !== 'landscape') return false;
      const p = draft.players[choice.player];
      return Boolean(p && !p.eliminated && isOpponent(draft, source.player, choice.player) && choice.zone >= 0 && choice.zone < p.lands.length);
    }
    case 'lane_landscape': {
      if (choice.kind !== 'landscape') return false;
      const lane = laneZone(draft, source, choices);
      return lane !== null && isInSameLane(draft, lane, choice.player, choice.zone);
    }
    case 'token_removal':
      return Boolean(ask.tokenRemoval && isValidTokenRemovalChoice(draft, ctx, source, ask.tokenRemoval, choice, choices));
    case 'adjacent_any_creature': {
      if (choice.kind !== 'creature' || !isFieldCreature(draft, choice.instanceId)) return false;
      const inst = instance(draft, choice.instanceId);
      const src = source.instanceId ? instance(draft, source.instanceId) : null;
      if (!src || src.zone === null || inst.zone === null) return false;
      if (inst.controller === src.controller && Math.abs(inst.zone - src.zone) === 1) return true;
      for (const nz of [src.zone - 1, src.zone + 1]) {
        const opp = opponentZoneFor(draft, src.controller, nz);
        if (opp && opp.player === inst.controller && opp.zone === inst.zone) return true;
      }
      return false;
    }
    case 'adjacent_creature': {
      if (choice.kind !== 'creature' || !isFieldCreature(draft, choice.instanceId)) return false;
      const inst = instance(draft, choice.instanceId);
      const src = source.instanceId ? instance(draft, source.instanceId) : null;
      if (!src || src.zone === null || inst.controller !== source.player) return false;
      if (inst.zone === null) return false;
      return Math.abs(inst.zone - src.zone) === 1;
    }
    case 'opponent_building': {
      if (choice.kind !== 'creature') return false;
      const inst = instance(draft, choice.instanceId);
      return inst.location === 'field' && inst.slot === 'building' && isOpponent(draft, source.player, inst.controller);
    }
    case 'own_building':
      return choice.kind === 'creature' && isOwnFieldCard(draft, choice.instanceId, source.player, 'building');
    case 'lane_building': {
      if (choice.kind !== 'creature') return false;
      const inst = instance(draft, choice.instanceId);
      const lane = laneZone(draft, source, choices);
      return (
        lane !== null &&
        inst.location === 'field' &&
        inst.slot === 'building' &&
        !draft.players[inst.controller]?.eliminated &&
        isInSameLane(draft, lane, inst.controller, inst.zone)
      );
    }
    case 'lane_opponent_building': {
      if (choice.kind !== 'creature') return false;
      const inst = instance(draft, choice.instanceId);
      const lane = laneZone(draft, source, choices);
      return (
        lane !== null &&
        inst.location === 'field' &&
        inst.slot === 'building' &&
        !draft.players[inst.controller]?.eliminated &&
        isOpponent(draft, source.player, inst.controller) &&
        isInSameLane(draft, lane, inst.controller, inst.zone)
      );
    }
    case 'revealed_card': {
      if (choice.kind !== 'card') return false;
      const window = draft.revealed[source.player] ?? [];
      return window.includes(choice.instanceId);
    }
    case 'own_hand_card': {
      if (choice.kind !== 'card') return false;
      const inst = instance(draft, choice.instanceId);
      return inst.location === 'hand' && inst.controller === source.player;
    }
    case 'own_discard_card': {
      if (choice.kind !== 'card') return false;
      const inst = instance(draft, choice.instanceId);
      return inst.location === 'discard' && inst.controller === source.player;
    }
    case 'any_discard_card': {
      if (choice.kind !== 'card') return false;
      const inst = instance(draft, choice.instanceId);
      return inst.location === 'discard';
    }
    case 'visible_card': {
      // Публичная карта: в игре или в любой стопке сброса (Громила).
      if (choice.kind !== 'card') return false;
      const inst = instance(draft, choice.instanceId);
      return inst.location === 'field' || inst.location === 'companion' || inst.location === 'discard';
    }
    case 'heal_or_damage':
      return choice.kind === 'mode';
    case 'amount':
      return (
        choice.kind === 'amount' &&
        Number.isInteger(choice.value) &&
        choice.value >= (ask.min ?? 0) &&
        choice.value <= (ask.max ?? 99)
      );
    case 'choose_option':
      return choice.kind === 'option' && (ask.options ?? []).includes(choice.option);
    case 'damage_distribution':
      return (
        choice.kind === 'amounts' &&
        Array.isArray(choice.values) &&
        choice.values.every((v) => Number.isInteger(v) && v >= 0)
      );
    case 'any_building': {
      if (choice.kind !== 'creature') return false;
      const inst = instance(draft, choice.instanceId);
      return (
        inst.location === 'field' &&
        inst.slot === 'building' &&
        !draft.players[inst.controller]?.eliminated
      );
    }
    case 'peek_card': {
      if (choice.kind !== 'card') return false;
      return (draft.peeks[source.player] ?? []).includes(choice.instanceId);
    }
  }
  return false;
}

/**
 * Lane reference for lane-asks: the source's zone; spells (in hand, zone null)
 * fall back to the first creature or landscape choice (Отрази угроза: «на этой линии»
 * относительно выбранного существа).
 */
function laneZone(
  draft: MatchState,
  source: EffectSource,
  choices: TargetChoice[],
): { player: PlayerId; zone: number } | null {
  const src = source.instanceId ? instance(draft, source.instanceId) : null;
  if (src?.zone != null) return { player: src.controller, zone: src.zone };
  const firstLandscape = choices.find((c) => c.kind === 'landscape');
  if (firstLandscape) return { player: firstLandscape.player, zone: firstLandscape.zone };
  const firstCreature = choices.find((c) => c.kind === 'creature');
  if (firstCreature) {
    const inst = instance(draft, firstCreature.instanceId);
    if (inst.zone !== null) return { player: inst.controller, zone: inst.zone };
  }
  return null;
}

function isOwnFieldCard(draft: MatchState, instanceId: string, playerId: string, slot: 'creature' | 'building'): boolean {
  const inst = instance(draft, instanceId);
  return inst.location === 'field' && inst.slot === slot && inst.controller === playerId && !draft.players[inst.controller]?.eliminated;
}

function isFieldCreature(draft: MatchState, instanceId: string): boolean {
  const inst = instance(draft, instanceId);
  return inst.location === 'field' && inst.slot === 'creature' && !draft.players[inst.controller]?.eliminated;
}

/**
 * Resolve effect target refs to concrete targets. `choice` refs index into the
 * validated choices; static refs are computed from the board. Static resolution
 * returns what exists right now — replacements and deaths apply naturally.
 */
export function resolveTargets(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  refs: TargetRef[],
  source: EffectSource,
  choices: TargetChoice[] | undefined,
): ResolvedTarget[] {
  const out: ResolvedTarget[] = [];
  for (const ref of refs) {
    out.push(...resolveTarget(draft, ctx, ref, source, choices));
  }
  return out;
}

/** Resolve a single ref; convenience wrapper for single-target effects. */
export function resolveTarget(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  ref: TargetRef,
  source: EffectSource,
  choices: TargetChoice[] | undefined,
  payload?: import('./types').TriggerPayload,
): ResolvedTarget[] {
  // A card that just left play has zone null — on_leave_play triggers carry the
  // last zone in the payload (Крушитель земли, Зеленая змейка).
  const src = source.instanceId ? instance(draft, source.instanceId) : null;
  const srcZone = src?.zone ?? (source.instanceId ? payload?.zone ?? null : null);
  const choice = ref.kind === 'choice' ? choices?.[ref.index] : undefined;

  switch (ref.kind) {
    case 'choice': {
      if (ref.index < 0 || ref.index >= (choices?.length ?? 0)) {
        throw new DomainError('target_required', `missing choice #${ref.index}`);
      }
      switch (choice!.kind) {
        case 'creature':
          return [{ kind: 'creature', instanceId: choice!.instanceId }];
        case 'player':
          return [{ kind: 'player', playerId: choice!.playerId }];
        case 'landscape':
          return [{ kind: 'land', playerId: choice!.player, zone: choice!.zone }];
        case 'card':
          // Non-board card (hand / discard / deck top) — for ops that consume
          // card picks (discard_chosen, banish_card, …). Board-only effects
          // filter it out by kind downstream.
          return [{ kind: 'card', instanceId: choice!.instanceId }];
        case 'token_removal':
          return [];
      }
      return [];
    }
    case 'this_creature':
      return src && src.location === 'field' && src.slot === 'creature'
        ? [{ kind: 'creature', instanceId: source.instanceId! }]
        : [];
    case 'this_card':
      if (!src || (src.location !== 'field' && src.location !== 'companion')) return [];
      return src.slot === 'building'
        ? [{ kind: 'building', instanceId: source.instanceId! }]
        : [{ kind: 'creature', instanceId: source.instanceId! }];
    case 'this_lane_creature':
    case 'this_lane_own_creature': {
      if (srcZone === null) return [];
      return zoneCreatures(player(draft, source.player).zones[srcZone]!).map((id) => ({
        kind: 'creature' as const,
        instanceId: id,
      }));
    }
    case 'this_lane_creatures': {
      if (srcZone === null) return [];
      const out: ResolvedTarget[] = [];
      for (const ownId of zoneCreatures(player(draft, source.player).zones[srcZone]!)) {
        out.push({ kind: 'creature', instanceId: ownId });
      }
      const opp = opponentZoneFor(draft, source.player, srcZone);
      if (opp) {
        for (const oppId of zoneCreatures(player(draft, opp.player).zones[opp.zone]!)) {
          out.push({ kind: 'creature', instanceId: oppId });
        }
      }
      return out;
    }
    case 'linked_land': {
      const link = src?.linkedLand ?? payload?.linkedLand;
      if (!link) return [];
      const p = draft.players[link.player];
      if (!p || p.eliminated) return [];
      return [{ kind: 'land', playerId: link.player, zone: link.zone }];
    }
    case 'each_own_creature_and_land': {
      const p = player(draft, source.player);
      return [
        ...creaturesOf(draft, source.player),
        ...p.lands.map((_, zone) => ({ kind: 'land' as const, playerId: source.player, zone })),
      ];
    }
    case 'each_own_land_and_hero':
      return player(draft, source.player).lands.map((_, zone) => ({
        kind: 'land' as const,
        playerId: source.player,
        zone,
      }));
    case 'each_creature_of_choice_player': {
      const picked = choices?.find((c) => c.kind === 'player');
      if (!picked) return [];
      const out: ResolvedTarget[] = [];
      for (const zone of draft.players[picked.playerId]!.zones) {
        for (const cid of zoneCreatures(zone)) out.push({ kind: 'creature', instanceId: cid });
      }
      return out;
    }
    case 'each_land_of_choice_player': {
      const picked = choices?.find((c) => c.kind === 'player');
      if (!picked) return [];
      const p = draft.players[picked.playerId];
      if (!p || p.eliminated) return [];
      return p.lands.map((_, zone) => ({ kind: 'land' as const, playerId: picked.playerId, zone }));
    }
    case 'each_opponent_land': {
      const out: ResolvedTarget[] = [];
      for (const pid of opponentsOf(draft, source.player)) {
        draft.players[pid]!.lands.forEach((_, zone) => out.push({ kind: 'land', playerId: pid, zone }));
      }
      return out;
    }
    case 'payload_zone_land': {
      if (!payload?.player || payload.zone === undefined || payload.zone === null) return [];
      return [{ kind: 'land', playerId: payload.player, zone: payload.zone }];
    }
    case 'payload_zone_own_creatures': {
      if (!payload?.player || payload.zone === undefined || payload.zone === null) return [];
      return zoneCreatures(draft.players[payload.player]!.zones[payload.zone]!).map((id) => ({
        kind: 'creature' as const,
        instanceId: id,
      }));
    }
    case 'payload_killer': {
      if (!payload?.killerInstanceId) return [];
      return [{ kind: 'creature', instanceId: payload.killerInstanceId }];
    }
    case 'payload_player': {
      if (!payload?.player) return [];
      return [{ kind: 'player', playerId: payload.player }];
    }
    case 'min_attack_own': {
      let best: string | null = null;
      let bestAtk = Infinity;
      for (const zone of draft.players[source.player]!.zones) {
        for (const id of zoneCreatures(zone)) {
          const atk = computeEff(draft, ctx, id).attack;
          if (atk < bestAtk) {
            bestAtk = atk;
            best = id;
          }
        }
      }
      return best ? [{ kind: 'creature', instanceId: best }] : [];
    }
    case 'adjacent_own_land': {
      if (srcZone === null) return [];
      const zones = player(draft, source.player).zones;
      const out: ResolvedTarget[] = [];
      for (const z of [srcZone - 1, srcZone + 1]) {
        if (z < 0 || z >= zones.length) continue;
        out.push({ kind: 'land', playerId: source.player, zone: z });
      }
      return out;
    }
    case 'this_lane_opponent_creature': {
      if (srcZone === null) return [];
      const target = opponentZoneFor(draft, source.player, srcZone);
      if (!target) return [];
      return zoneCreatures(player(draft, target.player).zones[target.zone]!).map((id) => ({
        kind: 'creature' as const,
        instanceId: id,
      }));
    }
    case 'this_lane_opponent_building': {
      if (srcZone === null) return [];
      const target = opponentZoneFor(draft, source.player, srcZone);
      if (!target) return [];
      return zoneBuildings(player(draft, target.player).zones[target.zone]!).map((id) => ({
        kind: 'building' as const,
        instanceId: id,
      }));
    }
    case 'this_lane_opponent_land': {
      // Встречная земля линии источника (Крок-зачинщик).
      if (srcZone === null) return [];
      const target = opponentZoneFor(draft, source.player, srcZone);
      if (!target) return [];
      return [{ kind: 'land', playerId: target.player, zone: target.zone }];
    }
    case 'adjacent_creatures': {
      if (srcZone === null) return [];
      const zones = player(draft, source.player).zones;
      const out: ResolvedTarget[] = [];
      for (const z of [srcZone - 1, srcZone + 1]) {
        if (z < 0 || z >= zones.length) continue;
        for (const id of zoneCreatures(zones[z]!)) {
          out.push({ kind: 'creature', instanceId: id });
        }
      }
      return out;
    }
    case 'this_lane_land': {
      if (srcZone === null) return [];
      return [{ kind: 'land', playerId: source.player, zone: srcZone }];
    }
    case 'this_lane_lands': {
      if (srcZone === null) return [];
      const out: ResolvedTarget[] = [{ kind: 'land', playerId: source.player, zone: srcZone }];
      const opposite = opponentZoneFor(draft, source.player, srcZone);
      if (opposite) out.push({ kind: 'land', playerId: opposite.player, zone: opposite.zone });
      return out;
    }
    case 'active_opponent_players': {
      const opponents = opponentsOf(draft, source.player);
      return draft.activePlayers
        .filter((pid) => opponents.includes(pid))
        .map((pid) => ({ kind: 'player' as const, playerId: pid }));
    }
    case 'each_creature_yours':
      return creaturesOf(draft, source.player);
    case 'each_creature_opponent':
      return opponentsOf(draft, source.player).flatMap((pid) => creaturesOf(draft, pid));
    case 'each_creature':
      return alivePlayerIds(draft).flatMap((pid) => creaturesOf(draft, pid));
    case 'teammate_player':
      return teammatesOf(draft, source.player).map((playerId) => ({ kind: 'player' as const, playerId }));
    case 'opponent_team': {
      const teamId = draft.players[source.player]?.teamId;
      if (!teamId) return [];
      const enemy = draft.order.find(
        (pid) => pid !== source.player && draft.players[pid]?.teamId !== teamId && !draft.players[pid]!.eliminated,
      );
      return enemy ? [{ kind: 'player' as const, playerId: enemy }] : [];
    }
    case 'triggering_instance':
      return payload?.instanceId && draft.instances[payload.instanceId]
        ? [{ kind: 'creature' as const, instanceId: payload.instanceId }]
        : [];
    case 'payload_partner': {
      if (!payload?.player) return [];
      const partners = teammatesOf(draft, payload.player);
      return partners.map((playerId) => ({ kind: 'player' as const, playerId }));
    }
    case 'each_player':
      return alivePlayerIds(draft).map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'each_opponent_player':
      return opponentsOf(draft, source.player).map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'each_building_yours':
      return buildingsOf(draft, source.player);
    case 'self_player':
      return [{ kind: 'player', playerId: source.player }];
    case 'each_own_creature_damaged':
      return creaturesOf(draft, source.player).filter(
        (t) => t.kind === 'creature' && draft.instances[t.instanceId]!.damage > 0,
      );
    case 'each_creature_moved_this_turn':
      return alivePlayerIds(draft).flatMap((pid) => creaturesOf(draft, pid)).filter(
        (t) => t.kind === 'creature' && draft.instances[t.instanceId]!.movedThisTurn === true,
      );
    case 'each_own_creature_moved_this_turn':
      return creaturesOf(draft, source.player).filter(
        (t) => t.kind === 'creature' && draft.instances[t.instanceId]!.movedThisTurn === true,
      );
    case 'each_building':
      return alivePlayerIds(draft).flatMap((pid) => buildingsOf(draft, pid));
    case 'each_land':
      return alivePlayerIds(draft).flatMap((pid) =>
        draft.players[pid]!.lands.map((_land, zone) => ({ kind: 'land' as const, playerId: pid, zone })),
      );
    case 'attached_cards': {
      const host = source.instanceId ? draft.instances[source.instanceId] : null;
      return (host?.attached ?? []).map((id) => {
        // Real card type, not a hardcoded kind — attached cards may be creatures.
        const card = draft.instances[id] ? ctx.catalog.getCard(draft.instances[id]!.cardId) : undefined;
        return { kind: (card?.type === 'creature' ? 'creature' : 'building') as 'creature' | 'building', instanceId: id };
      });
    }
    case 'opponent_discard_top': {
      // Top card of each opponent's discard pile (kind 'card' — any zone).
      return opponentsOf(draft, source.player).flatMap((pid) => {
        const top = draft.players[pid]!.discard[draft.players[pid]!.discard.length - 1];
        return top ? [{ kind: 'card' as const, instanceId: top }] : [];
      });
    }
    case 'choice_zone_creature': {
      const answer = choices?.[ref.index];
      if (!answer || answer.kind !== 'landscape') return [];
      const id = draft.players[answer.player]!.zones[answer.zone]?.creature;
      return id ? [{ kind: 'creature' as const, instanceId: id }] : [];
    }
    case 'choice_zone_land': {
      const answer = choices?.[ref.index];
      if (!answer || answer.kind !== 'landscape') return [];
      return [{ kind: 'land', playerId: answer.player, zone: answer.zone }];
    }
    case 'choice_zone_opponent_creature': {
      const answer = choices?.[ref.index];
      if (!answer || answer.kind !== 'landscape') return [];
      const opp = opponentZoneFor(draft, source.player, answer.zone);
      if (!opp) return [];
      const id = draft.players[opp.player]!.zones[opp.zone]?.creature;
      return id ? [{ kind: 'creature' as const, instanceId: id }] : [];
    }
    case 'peeked_cards': {
      return (draft.peeks[source.player] ?? []).map((id) => ({ kind: 'card' as const, instanceId: id }));
    }
  }
  return [];
}

function creaturesOf(draft: MatchState, playerId: PlayerId): ResolvedTarget[] {
  return player(draft, playerId)
    .zones.flatMap((z) => zoneCreatures(z))
    .map((id) => ({ kind: 'creature' as const, instanceId: id }));
}

function buildingsOf(draft: MatchState, playerId: PlayerId): ResolvedTarget[] {
  const p = player(draft, playerId);
  if (p.eliminated) return [];
  return p.zones.flatMap((z) =>
    zoneBuildings(z).map((id) => ({ kind: 'building' as const, instanceId: id })),
  );
}
