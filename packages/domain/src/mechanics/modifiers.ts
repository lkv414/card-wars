import { instance, player, zoneBuildings, zoneCreatures } from '../util';
import type { Ctx } from '../util';
import { DomainError } from '../errors';
import type { CardData, MatchState, PlayerId } from '../types';
import { alivePlayerIds, opponentsOf, opponentZoneFor, teamOf, teammatesOf } from '../zones';
import { resolveTarget, type ResolvedTarget, type TargetRef } from './resolve';
import type { EffectSource } from './source';
import type {
  AbilitySpec,
  ConditionSpec,
  EffectSpec,
  StatAmount,
  StatKey,
  TargetFilter,
  Trigger,
  TriggerPayload,
  CounterScope,
} from './types';

export interface AuraContribution {
  stat: StatKey;
  amount: number;
  /** Defense floor applied by this aura (Угнетающая пирамида: DEF не ниже 1). */
  floorDefense?: number;
  /** Attack floor applied by this aura (Аванпост попугаев: АТК не ниже 0). */
  floorAttack?: number;
  /** Multiply the final stat (docs §H2, «АТК удваивается»). */
  multiplier?: number;
}

/**
 * Aura scan (docs/MECHANICS-V2.md §2А): every in-play card + hero whose
 * modifier passive (no trigger, stat_buff aura) currently covers the queried
 * instance. Computed at the point of use — replacements, deaths and condition
 * changes apply immediately, nothing is persisted. Conditions on the aura
 * target (Мельница процветания) are checked per candidate.
 */
export function auraContributions(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  forInstanceId: string,
): AuraContribution[] {
  const out: AuraContribution[] = [];
  forSource(draft, ctx, (source, ability) => {
    if (ability.kind !== 'passive' || ability.trigger !== undefined) return;
    if (ability.mechanic) {
      const targetInst = draft.instances[forInstanceId];
      if (!targetInst || targetInst.location !== 'field') return;
      const srcInst = source.instanceId ? draft.instances[source.instanceId] : null;
      const p = draft.players[source.player]!;
      switch (ability.mechanic) {
        case 'beetroot_attack_and_draw':
          if (source.instanceId === forInstanceId) {
            out.push({ stat: 'attack', amount: p.hand.length });
          }
          break;
        case 'corn_chancellor_buff':
          if (source.instanceId && targetInst.controller === source.player && forInstanceId !== source.instanceId) {
            const letter = srcInst?.chosenLetter?.trim().toLowerCase();
            if (letter) {
              const tName = (ctx.catalog.getCard(targetInst.cardId)?.name ?? '').trim().toLowerCase();
              if (tName.startsWith(letter)) out.push({ stat: 'attack', amount: 3 });
            }
          }
          break;
        case 'honey_badger_def_aura':
          if (source.instanceId === forInstanceId && targetInst.bonusAttack > 0) {
            out.push({ stat: 'defense', amount: targetInst.bonusAttack });
          }
          break;
        case 'cyclops_eye_count_def':
          if (source.instanceId === forInstanceId) {
            let eyes = 0;
            for (const z of p.zones) {
              for (const cid of zoneCreatures(z)) {
                if (cid === forInstanceId) continue;
                const c = ctx.catalog.getCard(draft.instances[cid]!.cardId);
                if (c && /глаз/i.test(`${c.name} ${c.description ?? ''}`)) eyes++;
              }
            }
            if (eyes > 0) out.push({ stat: 'defense', amount: eyes });
          }
          break;
        case 'geyser_cannon_double_attack':
          if (p.hand.length <= 1 && targetInst.controller === source.player && srcInst && targetInst.zone === srcInst.zone) {
            out.push({ stat: 'attack', amount: 0, multiplier: 2 });
          }
          break;
        case 'platypus_attack_aura':
          if (source.instanceId === forInstanceId) {
            const zeros = p.discard.filter((id) => (ctx.catalog.getCard(draft.instances[id]!.cardId)?.cost ?? 1) === 0).length;
            if (zeros > 0) out.push({ stat: 'attack', amount: zeros });
          }
          break;
        case 'mudana_oppressor_low_hand_aura':
          if (source.instanceId === forInstanceId) {
            const lowHandPlayers = alivePlayerIds(draft).filter((pid) => draft.players[pid]!.hand.length <= 1).length;
            if (lowHandPlayers > 0) out.push({ stat: 'attack', amount: lowHandPlayers * 2 });
          }
          break;
        case 'raging_phoenix_burn_attack':
          if (source.instanceId === forInstanceId) {
            let burns = 0;
            for (const pid of alivePlayerIds(draft)) {
              for (const z of draft.players[pid]!.zones) {
                for (const cid of zoneCreatures(z)) {
                  burns += draft.instances[cid]?.burnTokens ?? 0;
                }
              }
            }
            if (burns > 0) out.push({ stat: 'attack', amount: burns });
          }
          break;
        case 'refreshing_apartments_buff':
          if (targetInst.controller === source.player && srcInst && targetInst.zone === srcInst.zone) {
            const nonSand = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'sand').length;
            if (nonSand > 0) out.push({ stat: 'attack', amount: nonSand });
          }
          break;
        case 'sandworm_warrior_non_sand_buff':
          if (source.instanceId === forInstanceId) {
            const nonSand = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'sand').length;
            if (nonSand > 0) out.push({ stat: 'attack', amount: nonSand });
          }
          break;
        case 'smoldering_tyrant_double_attack':
          if (source.instanceId === forInstanceId && p.hand.length <= 1) {
            out.push({ stat: 'attack', amount: 0, multiplier: 2 });
          }
          break;
        case 'spicy_palace_lane_buff':
          if (draft.activePlayers.includes(source.player) && targetInst.controller === source.player && srcInst && targetInst.zone === srcInst.zone) {
            const nonLava = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'lava').length;
            if (nonLava >= 2) out.push({ stat: 'attack', amount: 2 });
          }
          break;
        case 'pumpkin_mouth_def_aura':
          if (source.instanceId === forInstanceId) {
            const pumpkins = p.discard.filter((id) => /тыкв/i.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? '')).length;
            const bonus = Math.floor(pumpkins / 2) * 2;
            if (bonus > 0) out.push({ stat: 'defense', amount: bonus });
          }
          break;
        case 'pumpkin_leaf_guardian':
          if (targetInst.controller === source.player) {
            const c = ctx.catalog.getCard(targetInst.cardId);
            if (c && /тыкв/i.test(c.name)) out.push({ stat: 'attack', amount: 2 });
          }
          break;
        case 'corn_siegezebra_double_damage':
          if (source.instanceId === forInstanceId && draft.activePlayers.includes(source.player)) {
            const nonCorn = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'corn').length;
            if (nonCorn >= 2) out.push({ stat: 'attack', amount: 0, multiplier: 2 });
          }
          break;
        case 'banana_guard_aura':
          if (targetInst.controller === source.player) {
            const targetName = ctx.catalog.getCard(targetInst.cardId)?.name;
            let same = 0;
            if (targetName) {
              for (const pid of alivePlayerIds(draft)) {
                for (const z of draft.players[pid]!.zones) {
                  for (const cid of zoneCreatures(z)) {
                    if (cid !== forInstanceId && ctx.catalog.getCard(draft.instances[cid]!.cardId)?.name === targetName) {
                      same++;
                    }
                  }
                }
              }
            }
            if (same > 0) out.push({ stat: 'attack', amount: 2 });
          }
          break;
        case 'grob_gob_glob_grod_aura':
          if (targetInst.controller === source.player && draft.activePlayers.includes(source.player)) {
            const ownCreatures = p.zones.flatMap((z) => zoneCreatures(z));
            if (ownCreatures.length >= 4) {
              const totalCost = ownCreatures.reduce((s, id) => s + (ctx.catalog.getCard(draft.instances[id]!.cardId)?.cost ?? 0), 0);
              if (totalCost >= 8) out.push({ stat: 'attack', amount: 3 });
            }
          }
          break;
        case 'ice_queen_aura':
          if (
            targetInst.controller === source.player &&
            opponentsOf(draft, source.player).some((pid) => draft.activePlayers.includes(pid)) &&
            targetInst.damage === 0
          ) {
            out.push({ stat: 'attack', amount: 1 });
          }
          break;
        case 'howling_wanderer_hero_tokens':
          if (source.instanceId === forInstanceId) {
            const tokens = (p.heroIceTokens ?? 0) + (p.burnTokens ?? 0) + (p.heroCounters ?? 0);
            if (tokens > 0) out.push({ stat: 'attack', amount: tokens });
          }
          break;
        case 'night_owl_hand_penalty':
          if (source.instanceId === forInstanceId) {
            const cardsInOtherHands = alivePlayerIds(draft)
              .filter((pid) => pid !== source.player)
              .reduce((sum, pid) => sum + draft.players[pid]!.hand.length, 0);
            if (cardsInOtherHands > 0) out.push({ stat: 'attack', amount: -cardsInOtherHands, floorAttack: 0 });
          }
          break;
      }
      return;
    }
    const effect = ability.effect;
    if (!effect || Array.isArray(effect) || effect.op !== 'stat_buff' || effect.duration !== 'aura') return;
    if (!conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
    const targets = resolveTarget(draft, ctx, effect.target, source, undefined);
    for (const target of targets) {
      if (target.kind !== 'creature' || target.instanceId !== forInstanceId) continue;
      if (effect.excludeSelf && target.instanceId === source.instanceId) continue;
      if (effect.filter && !targetMatchesFilter(draft, ctx, source, target.instanceId, effect.filter)) continue;
      if (!conditionsHold(draft, ctx, source, ability.conditions, target.instanceId)) continue;
      // Conditions of the effect itself, per candidate (Мисс Пушинка, Кукурузный чемпион).
      if (!conditionsHold(draft, ctx, source, effect.conditions, target.instanceId)) continue;
      out.push({
        stat: effect.stat,
        amount: resolveStatAmount(draft, ctx, source, effect.amount),
        floorDefense: effect.floorDefense,
        floorAttack: effect.floorAttack,
        multiplier: effect.multiplier,
      });
    }
  });
  // Inherited stat_buff auras from adjacent buildings (Исследовательский центр, Кисонька-Вязанька, FAQ).
  forEachInheritedBuildingAbility(draft, ctx, (carrierSource, donorSource, ability, _idx, carrierIsCreature) => {
    const effect = ability.effect;
    if (!effect || Array.isArray(effect) || effect.op !== 'stat_buff' || effect.duration !== 'aura') return;
    if (carrierIsCreature && carrierSource.instanceId !== forInstanceId) return;
    if (!conditionsHold(draft, ctx, carrierSource, ability.conditions, undefined)) return;
    const targets = resolveTarget(draft, ctx, effect.target, carrierSource, undefined);
    for (const target of targets) {
      if (target.kind !== 'creature' || target.instanceId !== forInstanceId) continue;
      if (effect.filter && !targetMatchesFilter(draft, ctx, carrierSource, target.instanceId, effect.filter)) continue;
      if (!conditionsHold(draft, ctx, carrierSource, ability.conditions, target.instanceId)) continue;
      if (!conditionsHold(draft, ctx, carrierSource, effect.conditions, target.instanceId)) continue;
      out.push({
        stat: effect.stat,
        amount: resolveStatAmount(draft, ctx, donorSource, effect.amount),
        floorDefense: effect.floorDefense,
        floorAttack: effect.floorAttack,
        multiplier: effect.multiplier,
      });
    }
  });
  return out;
}

const FLAG_HAS_ABILITIES = 1;
const FLAG_SUPPRESS_ALL = 2;
const FLAG_INHERIT_ADJACENT = 4;

type CatalogRef = Pick<Ctx, 'catalog'>['catalog'];
const abilityFlagsCache = new WeakMap<CatalogRef, Map<string, number>>();

/**
 * Pure per-catalog 3-bit ability flag cache for O(1) board scans.
 * Avoids repeated `catalog.getCard()` + array scans for the 99%+ of cards
 * that have neither `suppress.all` nor `inherit_adjacent_buildings`.
 */
function cardAbilityFlags(catalog: CatalogRef, cardId: string): number {
  let map = abilityFlagsCache.get(catalog);
  if (!map) {
    map = new Map<string, number>();
    abilityFlagsCache.set(catalog, map);
  }
  const cached = map.get(cardId);
  if (cached !== undefined) return cached;
  let flags = 0;
  const card = catalog.getCard(cardId);
  const abs = card?.abilities;
  if (abs && abs.length > 0) {
    flags |= FLAG_HAS_ABILITIES;
    for (let i = 0; i < abs.length; i++) {
      const a = abs[i]!;
      if (a.kind === 'passive' && a.trigger === undefined && a.effect && !Array.isArray(a.effect)) {
        if (a.effect.op === 'suppress' && a.effect.all) flags |= FLAG_SUPPRESS_ALL;
        else if (a.effect.op === 'inherit_adjacent_buildings') flags |= FLAG_INHERIT_ADJACENT;
      }
    }
  }
  map.set(cardId, flags);
  return flags;
}

export function forEachInheritedBuildingAbility(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  fn: (
    carrierSource: EffectSource,
    donorSource: EffectSource,
    ability: AbilitySpec,
    abilityIndex: number,
    carrierIsCreature: boolean,
  ) => void,
): void {
  const order = draft.order;
  const catalog = ctx.catalog;
  // Fast-path: 99%+ of board states have zero inherit_adjacent_buildings carriers.
  let hasCarrier = false;
  outer: for (let oi = 0; oi < order.length; oi++) {
    const p = draft.players[order[oi]!];
    if (!p || p.eliminated) continue;
    const zones = p.zones;
    for (let z = 0; z < zones.length; z++) {
      const zone = zones[z]!;
      if (zone.creature) {
        const inst = draft.instances[zone.creature];
        if (inst && (cardAbilityFlags(catalog, inst.cardId) & FLAG_INHERIT_ADJACENT) !== 0) {
          hasCarrier = true;
          break outer;
        }
      }
      const bList = zone.buildings;
      if (bList && bList.length > 0) {
        for (let bi = 0; bi < bList.length; bi++) {
          const inst = draft.instances[bList[bi]!];
          if (inst && (cardAbilityFlags(catalog, inst.cardId) & FLAG_INHERIT_ADJACENT) !== 0) {
            hasCarrier = true;
            break outer;
          }
        }
      } else if (zone.building) {
        const inst = draft.instances[zone.building];
        if (inst && (cardAbilityFlags(catalog, inst.cardId) & FLAG_INHERIT_ADJACENT) !== 0) {
          hasCarrier = true;
          break outer;
        }
      }
    }
  }
  if (!hasCarrier) return;

  const muted = computeMutedIds(draft, ctx);
  const checkCarrier = (pid: PlayerId, z: number, hid: string) => {
    if (muted?.has(hid)) return;
    const hInst = draft.instances[hid]!;
    if ((cardAbilityFlags(catalog, hInst.cardId) & FLAG_INHERIT_ADJACENT) === 0) return;
    const p = draft.players[pid]!;
    const carrierSource: EffectSource = { player: pid, instanceId: hid };
    const carrierIsCreature = hInst.slot === 'creature';
    for (let step = -1; step <= 1; step += 2) {
      const nz = z + step;
      if (nz < 0 || nz >= p.zones.length) continue;
      const nZone = p.zones[nz]!;
      const nbList = nZone.buildings;
      const nCount = nbList && nbList.length > 0 ? nbList.length : (nZone.building ? 1 : 0);
      for (let bi = 0; bi < nCount; bi++) {
        const bid = nbList && nbList.length > 0 ? nbList[bi]! : nZone.building!;
        if (muted?.has(bid)) continue;
        const bInst = draft.instances[bid]!;
        const bFlags = cardAbilityFlags(catalog, bInst.cardId);
        if ((bFlags & FLAG_HAS_ABILITIES) === 0 || (bFlags & FLAG_INHERIT_ADJACENT) !== 0) continue;
        const bAbs = catalog.getCard(bInst.cardId)?.abilities;
        if (!bAbs) continue;
        const donorSource: EffectSource = { player: pid, instanceId: bid };
        for (let abilityIndex = 0; abilityIndex < bAbs.length; abilityIndex++) {
          fn(carrierSource, donorSource, bAbs[abilityIndex]!, abilityIndex, carrierIsCreature);
        }
      }
    }
  };

  for (let oi = 0; oi < order.length; oi++) {
    const pid = order[oi]!;
    const p = draft.players[pid];
    if (!p || p.eliminated) continue;
    const zones = p.zones;
    for (let z = 0; z < zones.length; z++) {
      const zone = zones[z]!;
      if (zone.creature) checkCarrier(pid, z, zone.creature);
      const bList = zone.buildings;
      if (bList && bList.length > 0) {
        for (let bi = 0; bi < bList.length; bi++) {
          checkCarrier(pid, z, bList[bi]!);
        }
      } else if (zone.building) {
        checkCarrier(pid, z, zone.building);
      }
    }
  }
}

/**
 * Fast-path scan for suppress-all («без текста») instances. Returns `null` when
 * no active suppress-all source exists anywhere on the board (the common case),
 * avoiding Set/closure allocation on every modifier scan.
 */
function computeMutedIds(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
): Set<string> | null {
  let out: Set<string> | null = null;
  const catalog = ctx.catalog;
  const applySuppress = (source: EffectSource, ability: AbilitySpec) => {
    if (ability.kind !== 'passive' || ability.trigger !== undefined) return;
    const effect = ability.effect;
    if (!effect || Array.isArray(effect) || effect.op !== 'suppress' || !effect.all) return;
    if (!conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
    const targets = resolveTarget(draft, ctx, effect.target, source, undefined);
    for (let ti = 0; ti < targets.length; ti++) {
      const target = targets[ti]!;
      if (target.kind === 'creature' || target.kind === 'building') {
        if (!out) out = new Set<string>();
        out.add(target.instanceId);
      }
    }
  };
  const checkInstance = (pid: PlayerId, id: string) => {
    const inst = draft.instances[id];
    if (!inst) return;
    if ((cardAbilityFlags(catalog, inst.cardId) & FLAG_SUPPRESS_ALL) === 0) return;
    const abs = catalog.getCard(inst.cardId)?.abilities;
    if (!abs) return;
    for (let i = 0; i < abs.length; i++) {
      const ability = abs[i]!;
      if (ability.kind !== 'passive' || ability.trigger !== undefined) continue;
      const effect = ability.effect;
      if (!effect || Array.isArray(effect) || effect.op !== 'suppress' || !effect.all) continue;
      applySuppress({ player: pid, instanceId: id }, ability);
    }
  };

  const order = draft.order;
  for (let oi = 0; oi < order.length; oi++) {
    const pid = order[oi]!;
    const p = draft.players[pid];
    if (!p || p.eliminated) continue;
    const zones = p.zones;
    for (let zi = 0; zi < zones.length; zi++) {
      const zone = zones[zi]!;
      if (zone.creature) checkInstance(pid, zone.creature);
      const bList = zone.buildings;
      if (bList && bList.length > 0) {
        for (let bi = 0; bi < bList.length; bi++) checkInstance(pid, bList[bi]!);
      } else if (zone.building) {
        checkInstance(pid, zone.building);
      }
    }
    if (p.companion) checkInstance(pid, p.companion);
    const hero = catalog.getHero(p.heroId);
    if (hero?.ability) {
      const ab = hero.ability;
      if (ab.kind === 'passive' && ab.trigger === undefined && !Array.isArray(ab.effect) && ab.effect?.op === 'suppress' && ab.effect.all) {
        applySuppress({ player: pid, instanceId: null }, ab);
      }
    }
    const hAbs = hero?.abilities;
    if (hAbs) {
      for (let i = 0; i < hAbs.length; i++) {
        const ab = hAbs[i]!;
        if (ab.kind === 'passive' && ab.trigger === undefined && !Array.isArray(ab.effect) && ab.effect?.op === 'suppress' && ab.effect.all) {
          applySuppress({ player: pid, instanceId: null }, ab);
        }
      }
    }
  }
  const mods = draft.turnModifiers;
  for (let mi = 0; mi < mods.length; mi++) {
    const granted = mods[mi]!;
    const effect = granted.effect;
    if (!effect || Array.isArray(effect) || effect.op !== 'suppress' || !effect.all) continue;
    const inst = draft.instances[granted.instanceId];
    if (!inst || draft.players[inst.controller]?.eliminated) continue;
    if (granted.duration === 'while_flipped' && (!inst.flipped || inst.location !== 'field')) continue;
    applySuppress({ player: inst.controller, instanceId: granted.instanceId }, { kind: 'passive', effect, text: '' });
  }
  return out;
}

/**
 * Instances whose whole text is suppressed («без текста», suppress `all`):
 * actives, triggers and passive modifiers all stop (Пес, Школа). Recomputed
 * live on every forSource pass — coverage follows moves and flips.
 */
export function mutedInstanceIds(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
): Set<string> {
  return computeMutedIds(draft, ctx) ?? new Set<string>();
}

export function isMuted(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
): boolean {
  const muted = computeMutedIds(draft, ctx);
  return muted !== null && muted.has(instanceId);
}

/** Run `fn` for every ability of every live source (field instances + heroes). */
export function forSource(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  fn: (source: EffectSource, ability: AbilitySpec, abilityIndex: number) => void,
): void {
  const muted = computeMutedIds(draft, ctx);
  if (muted === null) {
    forSourceRaw(draft, ctx, fn);
    return;
  }
  forSourceRaw(draft, ctx, (source, ability, abilityIndex) => {
    // «Без текста»: the muted instance contributes nothing (auras, cost mods,
    // triggers, granted modifiers — docs/MECHANICS-V2.md §3, A6).
    if (source.instanceId && muted.has(source.instanceId)) return;
    fn(source, ability, abilityIndex);
  });
}

function visitInstanceAbilities(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  pid: PlayerId,
  id: string,
  fn: (source: EffectSource, ability: AbilitySpec, abilityIndex: number) => void,
): void {
  const inst = instance(draft, id);
  if ((cardAbilityFlags(ctx.catalog, inst.cardId) & FLAG_HAS_ABILITIES) === 0) return;
  const card = ctx.catalog.getCard(inst.cardId);
  const abs = card?.abilities;
  if (!abs || abs.length === 0) return;
  const source: EffectSource = { player: pid, instanceId: id };
  for (let i = 0; i < abs.length; i++) {
    fn(source, abs[i]!, i);
  }
}

function forSourceRaw(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  fn: (source: EffectSource, ability: AbilitySpec, abilityIndex: number) => void,
): void {
  const order = draft.order;
  for (let oi = 0; oi < order.length; oi++) {
    const pid = order[oi]!;
    const p = draft.players[pid];
    if (!p || p.eliminated) continue;
    const zones = p.zones;
    for (let zi = 0; zi < zones.length; zi++) {
      const zone = zones[zi]!;
      const cList = zone.creatures;
      if (cList && cList.length > 0) {
        for (let ci = 0; ci < cList.length; ci++) {
          visitInstanceAbilities(draft, ctx, pid, cList[ci]!, fn);
        }
      } else if (zone.creature) {
        visitInstanceAbilities(draft, ctx, pid, zone.creature, fn);
      }
      const bList = zone.buildings;
      if (bList && bList.length > 0) {
        for (let bi = 0; bi < bList.length; bi++) {
          visitInstanceAbilities(draft, ctx, pid, bList[bi]!, fn);
        }
      } else if (zone.building) {
        visitInstanceAbilities(draft, ctx, pid, zone.building, fn);
      }
    }
    if (p.companion) visitInstanceAbilities(draft, ctx, pid, p.companion, fn);
    const hero = ctx.catalog.getHero(p.heroId);
    if (hero?.ability) {
      fn({ player: pid, instanceId: null }, hero.ability, 0);
    }
    const hAbs = hero?.abilities;
    if (hAbs) {
      for (let idx = 0; idx < hAbs.length; idx++) {
        fn({ player: pid, instanceId: null }, hAbs[idx]!, idx + 1);
      }
    }
  }
  // Modifiers granted mid-turn by abilities act as pseudo-abilities in scans.
  const mods = draft.turnModifiers;
  for (let mi = 0; mi < mods.length; mi++) {
    const granted = mods[mi]!;
    const inst = draft.instances[granted.instanceId];
    if (!inst || draft.players[inst.controller]?.eliminated) continue;
    if (granted.duration === 'while_flipped' && (!inst.flipped || inst.location !== 'field')) continue;
    fn({ player: inst.controller, instanceId: granted.instanceId }, { kind: 'passive', effect: granted.effect, text: '' }, -1);
  }
}

/** Sum turn counters for a scope ('own', 'team', 'teammate', 'all'). */
export function counterValue(
  draft: MatchState,
  counter: string,
  scope: CounterScope | 'all',
  sourcePlayer: string,
): number {
  const players = scope === 'own'
    ? [sourcePlayer]
    : scope === 'team'
      ? [sourcePlayer, ...teammatesOf(draft, sourcePlayer)]
      : scope === 'teammate'
        ? teammatesOf(draft, sourcePlayer)
        : draft.order;
  return players.reduce((sum, pid) => sum + (draft.turnCounters[`${counter}:${pid}`] ?? 0), 0);
}

/** `if_*`/`while_*` conditions; board scopes read the context instance. */
export function conditionsHold(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  conditions: ConditionSpec[] | undefined,
  targetInstanceId: string | undefined,
  payload?: TriggerPayload,
): boolean {
  if (!conditions) return true;
  const p = draft.players[source.player]!;
  for (const cond of conditions) {

    switch (cond.kind) {
      case 'if_payload_replacing':
        if (!payload?.replaced) return false;
        break;
      case 'if_payload_land_type': {
        if (!payload?.cardId) return false;
        const entered = ctx.catalog.getCard(payload.cardId);
        if (!entered || entered.landType !== cond.landType) return false;
        break;
      }
      case 'if_payload_cost': {
        if (!payload?.cardId) return false;
        const cost = ctx.catalog.getCard(payload.cardId)?.cost;
        if (cost === undefined) return false;
        if (cond.min !== undefined && cost < cond.min) return false;
        if (cond.max !== undefined && cost > cond.max) return false;
        break;
      }
      case 'if_payload_player_self':
        if (!payload?.player || payload.player !== source.player) return false;
        break;
      case 'if_payload_other':
        if (payload?.instanceId && payload.instanceId === source.instanceId) return false;
        break;
      case 'if_payload_teammate':
        if (!payload?.player) return false;
        if (!teammatesOf(draft, source.player).includes(payload.player)) return false;
        break;
      case 'if_payload_ally': {
        if (!payload?.player) return false;
        if (!sameTeam(draft, source.player, payload.player)) return false;
        break;
      }
      case 'if_payload_team_target': {
        const targetId = payload?.targetPlayer
          ?? (payload?.targetInstanceId ? instance(draft, payload.targetInstanceId).controller : undefined);
        if (!targetId || !sameTeam(draft, source.player, targetId)) return false;
        break;
      }
      case 'if_payload_opponent_target': {
        const targetId = payload?.targetPlayer
          ?? (payload?.targetInstanceId ? instance(draft, payload.targetInstanceId).controller : undefined);
        if (!targetId) return false;
        const isEnemy = opponentsOf(draft, source.player).includes(targetId);
        if (!isEnemy) return false;
        break;
      }
      case 'if_payload_building': {
        if (!payload?.instanceId) return false;
        const inst = draft.instances[payload.instanceId];
        if (!inst || inst.slot !== 'building') return false;
        break;
      }
      case 'if_payload_creature': {
        if (!payload?.instanceId && !payload?.cardId) return false;
        const inst = payload.instanceId ? draft.instances[payload.instanceId] : undefined;
        if (inst?.slot === 'creature') break;
        const cardId = payload.cardId ?? inst?.cardId;
        if (!cardId || ctx.catalog.getCard(cardId)?.type !== 'creature') return false;
        break;
      }
      case 'if_payload_enemy_creature': {
        if (!payload?.instanceId) return false;
        const inst = draft.instances[payload.instanceId];
        if (!inst || inst.slot !== 'creature') return false;
        if (!opponentsOf(draft, source.player).includes(inst.controller)) return false;
        break;
      }
      case 'if_payload_targets_creature':
        if (!payload?.targetInstanceId) return false;
        if (draft.instances[payload.targetInstanceId]?.slot !== 'creature') return false;
        break;
      case 'while_phase':
        if (draft.phase !== cond.phase) return false;
        break;
      case 'if_payload_to_player':
        if (!payload?.targetPlayer) return false;
        break;
      case 'if_payload_targeted_self':
        if (!payload?.targetInstanceId || payload.targetInstanceId !== source.instanceId) return false;
        break;
      case 'if_payload_player_opponent':
        if (!payload?.player || !opponentsOf(draft, source.player).includes(payload.player)) return false;
        break;
      case 'if_payload_target_self_player':
        if (!payload?.targetPlayer || payload.targetPlayer !== source.player) return false;
        break;
      case 'while_zone_ice_token': {
        // Для аур/триггеров — зона источника; для розыгрыша есть отдельный
        // гейт в playCard (docs §H15). Играть можно только на землю с жетоном.
        if (!source.instanceId) return false;
        const src = instance(draft, source.instanceId);
        if (src.zone === null) return false;
        if (draft.players[source.player]!.lands[src.zone]!.iceTokens <= 0) return false;
        break;
      }
      case 'while_own_creatures_at_most': {
        const count = p.zones.filter((z) => z.creature).length;
        if (count > cond.max) return false;
        break;
      }
      case 'while_team_creature_on_token_land': {
        const owners = [source.player, ...teammatesOf(draft, source.player)];
        const holds = owners.some((pid) =>
          draft.players[pid]!.lands.some((l, z) => l.iceTokens > 0 && draft.players[pid]!.zones[z]!.creature));
        if (!holds) return false;
        break;
      }
      case 'while_adjacent_lanes_empty': {
        if (!source.instanceId) return false;
        const src = instance(draft, source.instanceId);
        if (src.zone === null) return false;
        const me = draft.players[source.player]!;
        for (const nz of [src.zone - 1, src.zone + 1]) {
          if (nz < 0 || nz >= me.zones.length) continue;
          if (me.zones[nz]!.creature) return false;
          const opp = opponentZoneFor(draft, source.player, nz);
          if (opp && draft.players[opp.player]?.zones[opp.zone]?.creature) return false;
        }
        break;
      }
      case 'while_opponent_controls_own_creature': {
        const opps = new Set(opponentsOf(draft, source.player));
        const holds = Object.values(draft.instances).some(
          (i) => i.location === 'field' && i.owner === source.player && opps.has(i.controller),
        );
        if (!holds) return false;
        break;
      }
      case 'if_payload_zone_adjacent': {
        // Событие в соседней зоне того же контроллера (Песочный краб рубака).
        if (!source.instanceId || payload?.zone === undefined || payload.zone === null || !payload.instanceId) return false;
        const src = instance(draft, source.instanceId);
        if (src.zone === null) return false;
        if (Math.abs(payload.zone - src.zone) !== 1) return false;
        if (instance(draft, payload.instanceId).controller !== src.controller) return false;
        break;
      }
      case 'while_counter_at_least': {
        const value = counterValue(draft, cond.counter, cond.scope ?? 'team', source.player);
        if (value < cond.min) return false;
        break;
      }
      case 'while_counter_at_most': {
        const value = counterValue(draft, cond.counter, cond.scope ?? 'team', source.player);
        if (value > cond.max) return false;
        break;
      }
      case 'if_discard_count':
      case 'while_discard_count': {
        const count =
          cond.kind === 'if_discard_count' && cond.cardType
            ? p.discard.filter((id) => ctx.catalog.getCard(draft.instances[id]?.cardId ?? '')?.type === cond.cardType).length
            : p.discard.length;
        if (count < cond.min) return false;
        break;
      }
      case 'while_hand_at_most':
        if (p.hand.length > cond.max) return false;
        break;
      case 'while_hand_at_least':
        if (p.hand.length < cond.min) return false;
        break;
      case 'while_rightmost_zone': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone !== p.lands.length - 1) return false;
        break;
      }
      case 'if_attacking_burning_creature': {
        const tid = payload?.targetInstanceId;
        if (!tid || (draft.instances[tid]?.burnTokens ?? 0) <= 0) return false;
        break;
      }
      case 'while_no_duplicate_land_types': {
        const seen = new Set<string>();
        for (const l of p.lands) {
          if (l.flipped) continue;
          if (seen.has(l.type)) return false;
          seen.add(l.type);
        }
        break;
      }
      case 'while_discard_contains_self_card_id': {
        const selfCardId = source.instanceId ? draft.instances[source.instanceId]?.cardId : undefined;
        if (!selfCardId) return false;
        if (!p.discard.some((id) => draft.instances[id]?.cardId === selfCardId)) return false;
        break;
      }
      case 'while_undamaged': {
        const id = cond.scope === 'self' ? source.instanceId : targetInstanceId;
        // Target-scoped conditions are checked per candidate later; without a
        // candidate (source-level scan) they do not fail the ability.
        if (!id) break;
        if (instance(draft, id).damage !== 0) return false;
        break;
      }
      case 'while_damage_exactly': {
        const id = cond.scope === 'self' ? source.instanceId : targetInstanceId;
        if (!id) break;
        if (instance(draft, id).damage !== cond.amount) return false;
        break;
      }
      case 'while_damage_at_least': {
        const id = cond.scope === 'self' ? source.instanceId : targetInstanceId;
        if (!id) break;
        if (instance(draft, id).damage < cond.amount) return false;
        break;
      }
      case 'while_lane_empty_opponent': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        const opposite = opponentZoneFor(draft, source.player, src.zone);
        if (opposite && draft.players[opposite.player]!.zones[opposite.zone]?.creature) return false;
        break;
      }
      case 'if_payload_non_hand':
        if (!payload?.fromNonHand) return false;
        break;
      case 'while_own_creature_on_land_type': {
        const found = p.zones.some((zone) => {
          const id = zone.creature;
          if (!id) return false;
          const inst = instance(draft, id);
          const card = ctx.catalog.getCard(inst.cardId);
          return card?.landType === cond.landType || countsAsTypes(draft, ctx, id).includes(cond.landType);
        });
        if (!found) return false;
        break;
      }
      case 'while_own_turn':
        if (!draft.activePlayers.includes(source.player)) return false;
        break;
      case 'while_own_card_in_play': {
        const inPlay = p.zones.some((zone) =>
          [zone.creature, ...zoneBuildings(zone)].some((id) => {
            if (!id || draft.instances[id]!.cardId !== cond.cardId) return false;
            if (cond.minDamage !== undefined && draft.instances[id]!.damage < cond.minDamage) return false;
            return true;
          }),
        );
        if (!inPlay) return false;
        break;
      }
      case 'if_payload_killer_self':
        if (!payload?.killerInstanceId || payload.killerInstanceId !== source.instanceId) return false;
        break;
      case 'if_payload_zone_matches_self': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        const pZone = payload?.zone ?? (payload?.instanceId ? draft.instances[payload.instanceId]?.zone ?? undefined : undefined);
        if (!src || src.zone === null || pZone === undefined || pZone === null || !payload?.player) return false;
        if (payload.player === source.player) {
          if (pZone !== src.zone) return false;
        } else {
          const opp = opponentZoneFor(draft, source.player, src.zone);
          if (!opp || opp.player !== payload.player || opp.zone !== pZone) return false;
        }
        break;
      }
      case 'if_payload_zone_own_creature': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null || payload?.zone === undefined || payload.zone === null) return false;
        if (payload.player !== source.player || payload.zone !== src.zone) return false;
        break;
      }
      case 'while_played_land_type': {
        const hit = draft.turnPlayedCardIds.some((cid) => ctx.catalog.getCard(cid)?.landType === cond.landType);
        if (!hit) return false;
        break;
      }
      case 'while_played_distinct_land_types': {
        const types = new Set(
          draft.turnPlayedCardIds
            .map((cid) => ctx.catalog.getCard(cid)?.landType)
            .filter((t): t is NonNullable<typeof t> => Boolean(t)),
        );
        if (types.size < cond.min) return false;
        break;
      }
      case 'if_payload_zone_land_type': {
        if (!payload?.player || payload.zone === undefined || payload.zone === null) return false;
        const land = draft.players[payload.player]!.lands[payload.zone];
        if (!land || land.flipped || land.type !== cond.landType) return false;
        break;
      }
      case 'while_no_tokens_in_play': {
        const total = alivePlayerIds(draft).reduce((sum, pid) => sum + draft.players[pid]!.lands.reduce((s, l) => s + l.iceTokens, 0), 0);
        if (total > 0) return false;
        break;
      }
      case 'while_opponents_turn': {
        // Активные игроки — противники источника (docs/MECHANICS-V2.md §7).
        const opponents = opponentsOf(draft, source.player);
        if (!draft.activePlayers.some((pid) => opponents.includes(pid))) return false;
        break;
      }
      case 'while_on_land_type': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        const l = p.lands[src.zone]!;
        if (l.flipped || l.type !== cond.landType) return false;
        break;
      }
      case 'while_distinct_lands': {
        const distinct = effectiveDistinctLandTypes(draft, ctx, source.player);
        if (cond.min !== undefined && distinct < cond.min) return false;
        if (cond.max !== undefined && distinct > cond.max) return false;
        break;
      }
      case 'while_self_ready': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        const flipped =
          payload?.instanceId && payload.instanceId === source.instanceId && payload.wasFlipped !== undefined
            ? payload.wasFlipped
            : Boolean(src?.flipped);
        if (flipped) return false;
        break;
      }
      case 'while_self_flipped': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        const flipped =
          payload?.instanceId && payload.instanceId === source.instanceId && payload.wasFlipped !== undefined
            ? payload.wasFlipped
            : Boolean(src?.flipped);
        if (!flipped) return false;
        break;
      }
      case 'while_opponents_hand_empty': {
        const anyCards = opponentsOf(draft, source.player).some(
          (pid) => draft.players[pid]!.hand.length > 0,
        );
        if (anyCards) return false;
        break;
      }
      case 'while_no_other_creatures': {
        const scope = cond.scope ?? 'all';
        for (const pid of scope === 'own' ? [source.player] : draft.order) {
          for (const zone of draft.players[pid]!.zones) {
            if (zone.creature && zone.creature !== source.instanceId) return false;
          }
        }
        break;
      }
      case 'while_empty_lands': {
        // «Пустая земля» (PDF): на зоне нет существ (строения не мешают).
        const empty = p.zones.filter((z) => !z.creature).length;
        if (empty < cond.min) return false;
        break;
      }
      case 'while_on_flipped_land': {
        const id = cond.scope === 'self' ? source.instanceId : targetInstanceId;
        if (!id) break; // target-scoped: checked per candidate
        const inst = instance(draft, id);
        if (inst.zone === null) return false;
        if (!draft.players[inst.controller]!.lands[inst.zone]!.flipped) return false;
        break;
      }
      case 'while_land_count': {
        const count =
          p.lands.filter((l) => !l.flipped && l.type === cond.landType).length +
          landCountModifier(draft, ctx, source.player, cond.landType);
        if (cond.min !== undefined && count < cond.min) return false;
        if (cond.max !== undefined && count > cond.max) return false;
        break;
      }
      case 'while_lane_ice_token': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        let tokens = p.lands[src.zone]?.iceTokens ?? 0;
        const opp = opponentZoneFor(draft, source.player, src.zone);
        if (opp) tokens += draft.players[opp.player]!.lands[opp.zone]?.iceTokens ?? 0;
        if (tokens < (cond.min ?? 1)) return false;
        break;
      }
      case 'while_zone_has_flipped_creature': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        const id = draft.players[source.player]!.zones[src.zone]!.creature;
        if (!id || !draft.instances[id]!.flipped) return false;
        break;
      }
      case 'while_lives_at_most': {
        const team = teamOf(draft, source.player);
      const lives = team ? team.lives : draft.players[source.player]!.lives;
      if (lives > cond.max) return false;
        break;
      }
      case 'while_opponent_creatures_at_most': {
        const count = opponentsOf(draft, source.player).reduce(
          (sum, pid) => sum + draft.players[pid]!.zones.filter((z) => z.creature).length, 0,
        );
        if (count > cond.max) return false;
        break;
      }
      case 'while_zone_has_creature': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        if (!draft.players[source.player]!.zones[src.zone]!.creature) return false;
        break;
      }
      case 'while_zone_has_building': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        if (zoneBuildings(p.zones[src.zone]!).length === 0) return false;
        break;
      }
      case 'while_zone_has_no_creature': {
        const src = source.instanceId ? instance(draft, source.instanceId) : null;
        if (!src || src.zone === null) return false;
        if (p.zones[src.zone]!.creature) return false;
        break;
      }
      case 'while_no_land_type_played': {
        if (draft.turnPlayedCardIds.some((cid) => ctx.catalog.getCard(cid)?.landType === cond.landType)) return false;
        break;
      }
      case 'if_payload_name_contains': {
        // The word was validated against the hero's wordSetup at choose_word.
        const word = draft.chosenWord[source.player] ?? '';
        if (!word || !payload?.cardId) return false;
        const name = ctx.catalog.getCard(payload.cardId)?.name ?? '';
        if (!name.toLowerCase().includes(word.toLowerCase())) return false;
        break;
      }
      case 'if_payload_instance_self': {
        if (!source.instanceId || payload?.instanceId !== source.instanceId) return false;
        break;
      }
      case 'while_target_moved_this_turn': {
        const id = targetInstanceId ?? source.instanceId;
        if (!id || !instance(draft, id).movedThisTurn) return false;
        break;
      }
      case 'while_lives_even': {
        const team = teamOf(draft, source.player);
        const lives = team ? team.lives : p.lives;
        if (lives % 2 !== 0) return false;
        break;
      }
      case 'while_damage_at_most': {
        const id = source.instanceId;
        if (!id || instance(draft, id).damage > cond.amount) return false;
        break;
      }
      case 'while_effective_def_at_most': {
        // Remaining DEF <= N including bonuses: base + bonuses + turnBuffs, WITHOUT
        // auras — calling computeEff here would recurse infinitely (an aura's
        // condition on the same instance would re-evaluate itself). scope 'target'
        // inspects the per-target candidate.
        const id = cond.scope === 'target' ? targetInstanceId : source.instanceId;
        if (!id) return false;
        const inst = instance(draft, id);
        const card = ctx.catalog.getCard(inst.cardId);
        const buffs = draft.turnBuffs
          .filter((b) => b.instanceId === id && b.stat === 'defense')
          .reduce((sum, b) => sum + b.amount, 0);
        const remaining = (card?.defense ?? 0) + inst.bonusDefense + buffs - inst.damage;
        if (remaining > cond.max) return false;
        break;
      }
      case 'while_lives_at_least': {
        const team = teamOf(draft, source.player);
        const lives = team ? team.lives : p.lives;
        if (lives < cond.min) return false;
        break;
      }
      case 'while_attached_at_least': {
        const inst = source.instanceId ? instance(draft, source.instanceId) : null;
        if ((inst?.attached?.length ?? 0) < cond.min) return false;
        break;
      }
      case 'while_card_name_contains': {
        const word = draft.chosenWord[source.player] ?? '';
        if (!word) return false;
        const needle = word.toLowerCase();
        if (!draft.turnPlayedCardIds.some((cid) => (ctx.catalog.getCard(cid)?.name ?? '').toLowerCase().includes(needle))) return false;
        break;
      }
      case 'while_played_card_type': {
        if (!draft.turnPlayedCardIds.some((cid) => ctx.catalog.getCard(cid)?.type === cond.type)) return false;
        break;
      }
      case 'while_no_spells_played': {
        if (draft.turnPlayedCardIds.some((cid) => ctx.catalog.getCard(cid)?.type === 'spell')) return false;
        break;
      }
      case 'while_opponents_hand_at_least': {
        const holds = opponentsOf(draft, source.player).some((pid) => draft.players[pid]!.hand.length >= cond.min);
        if (!holds) return false;
        break;
      }
      case 'while_any_player_hand_at_most': {
        const holds = alivePlayerIds(draft).some((pid) => draft.players[pid]!.hand.length <= cond.max);
        if (!holds) return false;
        break;
      }
      case 'while_first_card_played': {
        if (draft.turnPlayedCardIds.length !== 1) return false;
        break;
      }
      case 'while_has_bonus_attack': {
        const id = source.instanceId;
        if (!id) return false;
        const inst = instance(draft, id);
        if (inst.bonusAttack < (cond.min ?? 1)) return false;
        break;
      }
      case 'if_option': {
        // Branch gate: evaluated in runSteps before the step's choices are
        // counted (docs §6). By the time a step runs, its branch is chosen.
        break;
      }
    }
  }
  return true;
}

function sameTeam(draft: MatchState, a: string, b: string): boolean {
  if (a === b) return true;
  const ta = draft.players[a]?.teamId;
  const tb = draft.players[b]?.teamId;
  return ta !== undefined && ta !== null && ta === tb;
}

const VIRTUAL_LAND_TYPES = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'] as const;

export function effectiveDistinctLandTypes(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): number {
  const p = draft.players[playerId];
  if (!p) return 0;
  const set = new Set(p.lands.filter((l) => !l.flipped).map((l) => l.type));
  for (const lt of VIRTUAL_LAND_TYPES) {
    if (!set.has(lt) && landCountModifier(draft, ctx, playerId, lt) > 0) {
      set.add(lt);
    }
  }
  return set.size;
}

/** Resolve a stat amount: flat, per-discard, per-damage, per-lands, per-target. */
export function resolveStatAmount(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  amount: StatAmount,
  payload?: TriggerPayload,
  choices?: import('./types').TargetChoice[],
): number {
  if (typeof amount === 'number') return amount;
  if (amount.kind === 'payload_damage') return payload?.amount ?? 0;
  const p = draft.players[source.player]!;
  switch (amount.kind) {
    case 'per_discard': {
      if (amount.where === 'opponent') {
        const maxOpp = Math.max(0, ...opponentsOf(draft, source.player).map((oid) => draft.players[oid]!.discard.length));
        return Math.floor(maxOpp / amount.every) * amount.amount;
      }
      return Math.floor(p.discard.length / amount.every) * amount.amount;
    }
    case 'per_damage': {
      if (!source.instanceId) return 0;
      return instance(draft, source.instanceId).damage * amount.amount;
    }
    case 'per_distinct_lands':
      return effectiveDistinctLandTypes(draft, ctx, source.player) * amount.amount;
    case 'per_opponent_distinct_lands': {
      const types = new Set<string>();
      for (const pid of opponentsOf(draft, source.player)) {
        for (const l of draft.players[pid]!.lands) {
          if (!l.flipped) types.add(l.type);
        }
        for (const lt of VIRTUAL_LAND_TYPES) {
          if (landCountModifier(draft, ctx, pid, lt) > 0) types.add(lt);
        }
      }
      return types.size * amount.amount;
    }
    case 'per_lands': {
      let count = 0;
      const src = source.instanceId ? instance(draft, source.instanceId) : null;
      const choicePlayer = amount.where === 'choice'
        ? choices?.find((c) => c.kind === 'player')?.playerId
        : undefined;
      if (amount.where === 'choice' && !choicePlayer) return 0;
      const pids =
        amount.where === 'own' || amount.where === 'adjacent_own'
          ? [source.player]
          : amount.where === 'choice'
            ? [choicePlayer!]
            : alivePlayerIds(draft);
      for (const pid of pids) {
        const other = draft.players[pid]!;
        other.lands.forEach((land, zone) => {
          if (amount.where === 'adjacent' || amount.where === 'adjacent_own') {
            if (!src || src.zone === null) return;
            if (pid === source.player) {
              if (Math.abs(zone - src.zone) !== 1) return;
            } else if (amount.where === 'adjacent') {
              const adjMatch = [src.zone - 1, src.zone + 1].some((nz) => {
                const opp = opponentZoneFor(draft, source.player, nz);
                return Boolean(opp && opp.player === pid && opp.zone === zone);
              });
              if (!adjMatch) return;
            } else {
              return;
            }
          }
          if (amount.landType && (land.flipped || land.type !== amount.landType)) return;
          if (amount.flipped && !land.flipped) return;
          if (amount.empty && other.zones[zone]?.creature) return;
          if (amount.token && land.iceTokens <= 0) return;
          count += 1;
        });
        if (
          amount.landType &&
          !amount.flipped &&
          !amount.empty &&
          !amount.token &&
          amount.where !== 'adjacent' &&
          amount.where !== 'adjacent_own'
        ) {
          count += landCountModifier(draft, ctx, pid, amount.landType);
        }
      }
      return count * amount.amount;
    }
    case 'per_counter': {
      const value = counterValue(draft, amount.counter, amount.scope, source.player);
      return Math.floor(value / (amount.every ?? 1)) * amount.amount;
    }
    case 'target_hand_size': {
      const picked = choices?.find((c) => c.kind === 'player');
      return picked ? draft.players[picked.playerId]!.hand.length * amount.amount : 0;
    }
    case 'payload_cost':
      return (payload?.cost ?? 0) * amount.amount;
    case 'per_played_name': {
      const needle = (cardId: string): boolean => {
        const name = ctx.catalog.getCard(cardId)?.name ?? '';
        return amount.matchers.some((m) => {
          if (typeof m === 'string') {
            return name.toLowerCase().includes(m.toLowerCase());
          }
          if (m && typeof m === 'object' && 'cardIds' in m && Array.isArray((m as { cardIds: unknown[] }).cardIds)) {
            return ((m as { cardIds: string[] }).cardIds).includes(cardId);
          }
          return false;
        });
      };
      return draft.turnPlayedCardIds.filter(needle).length * amount.amount;
    }
    case 'per_token_players':
      return alivePlayerIds(draft).filter((pid) => draft.players[pid]!.lands.some((l) => l.iceTokens > 0)).length * amount.amount;
    case 'per_target': {
      const targets = resolveTarget(draft, ctx, amount.target, source, undefined);
      let count = 0;
      for (const target of targets) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        if (amount.excludeSelf && target.instanceId === source.instanceId) continue;
        if (amount.filter && !targetMatchesFilter(draft, ctx, source, target.instanceId, amount.filter)) continue;
        count += 1;
      }
      return count * amount.amount;
    }
    case 'chosen_amount': {
      const answer = choices?.[amount.index];
      if (!answer || answer.kind !== 'amount') {
        throw new DomainError('invalid_choice', `no amount answer at index ${amount.index}`);
      }
      return answer.value;
    }
    case 'target_damage': {
      const targets = resolveTarget(draft, ctx, amount.target, source, choices, undefined);
      let total = 0;
      for (const target of targets) {
        if (target.kind === 'creature' || target.kind === 'building') total += instance(draft, target.instanceId).damage;
      }
      return total;
    }
    case 'target_attack': {
      const targets = resolveTarget(draft, ctx, amount.target, source, choices, undefined);
      let total = 0;
      for (const target of targets) {
        if (target.kind !== 'creature' && target.kind !== 'building') continue;
        const inst = instance(draft, target.instanceId);
        const card = ctx.catalog.getCard(inst.cardId);
        let attack = (card?.attack ?? 0) + inst.bonusAttack;
        for (const buff of draft.turnBuffs) {
          if (buff.instanceId === target.instanceId && buff.stat === 'attack') {
            attack += buff.amount;
            attack *= buff.multiplier ?? 1;
          }
        }
        total += attack;
      }
      return total;
    }
    case 'attached_count': {
      const targets = resolveTarget(draft, ctx, amount.target, source, choices, undefined);
      let total = 0;
      for (const target of targets) {
        if (target.kind === 'creature' || target.kind === 'building') total += instance(draft, target.instanceId).attached?.length ?? 0;
      }
      return total;
    }
    case 'chosen_card_cost': {
      const answer = choices?.[amount.index];
      if (!answer || answer.kind !== 'card') {
        throw new DomainError('invalid_choice', `no card answer at index ${amount.index}`);
      }
      const inst = instance(draft, answer.instanceId);
      return ctx.catalog.getCard(inst.cardId)?.cost ?? 0;
    }
    case 'team_companion_cost': {
      let total = 0;
      for (const pid of [source.player, ...teammatesOf(draft, source.player)]) {
        const comp = draft.players[pid]!.companion;
        if (comp) total += ctx.catalog.getCard(draft.instances[comp]!.cardId)?.cost ?? 0;
      }
      return total;
    }
    case 'team_companion_count': {
      let count = 0;
      for (const pid of [source.player, ...teammatesOf(draft, source.player)]) {
        if (draft.players[pid]!.companion) count += 1;
      }
      return count;
    }
    case 'payload_count':
      return (payload?.count ?? 1) * amount.amount;
    case 'lives_ladder': {
      const lives = teamOf(draft, source.player)
        ? teamOf(draft, source.player)!.lives
        : player(draft, source.player).lives;
      return lives >= amount.threshold ? amount.high : amount.low;
    }
  }
}

function targetMatchesFilter(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  instanceId: string,
  filter: TargetFilter,
): boolean {
  const inst = instance(draft, instanceId);
  const card: CardData | undefined = ctx.catalog.getCard(inst.cardId);
  if (!card) return false;
  let match = true;
  if (filter.ready && inst.flipped) match = false;
  if (match && filter.flipped === true && !inst.flipped) match = false;
  if (match && filter.undamaged === true && inst.damage > 0) match = false;
  if (match && filter.landType && card.landType !== filter.landType && !countsAsTypes(draft, ctx, instanceId).includes(filter.landType)) match = false;
  if (match && filter.sameCard) {
    const ownCardId = source.instanceId ? instance(draft, source.instanceId).cardId : undefined;
    if (card.id !== ownCardId) match = false;
  }
  if (match && filter.cardIds && !filter.cardIds.includes(card.id)) match = false;
  if (match && filter.zoneToken) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || owner.lands[inst.zone]!.iceTokens <= 0) match = false;
  }
  if (match && filter.zoneFlipped) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || !owner.lands[inst.zone]!.flipped) match = false;
  }
  if (match && filter.zoneBuilding) {
    const owner = draft.players[inst.controller]!;
    if (inst.zone === null || zoneBuildings(owner.zones[inst.zone]!).length === 0) match = false;
  }
  if (match && filter.cardType && card.type !== filter.cardType) match = false;
  if (match && filter.maxCost !== undefined && card.cost > filter.maxCost) match = false;
  if (match && filter.exactCost !== undefined && card.cost !== filter.exactCost) match = false;
  if (match && filter.movedThisTurn && !inst.movedThisTurn) match = false;
  if (match && filter.enteredThisTurn && !inst.enteredThisTurn) match = false;
  if (match && filter.nameContains) {
    const lower = card.name.toLowerCase();
    const pats = filter.nameContains.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (pats.length > 0 && !pats.some((pat) => lower.includes(pat))) match = false;
  }
  return filter.negate ? !match : match;
}

export interface CardCostModifierBreakdown {
  total: number;
  reasons: Array<{ delta: number; label: string }>;
}

function sourceDisplayName(
  draft: MatchState,
  ctx: Pick<Ctx, 'catalog'>,
  source: EffectSource,
): string {
  if (source.instanceId) {
    const cid = draft.instances[source.instanceId]?.cardId;
    const card = cid ? ctx.catalog.getCard(cid) : undefined;
    if (card?.name) return card.name;
  }
  const hero = ctx.catalog.getHero(draft.players[source.player]?.heroId ?? '');
  return hero?.name ?? 'Эффект в игре';
}

/**
 * Detailed cost modifier breakdown for playing `card` (docs/MECHANICS-V2.md §3 cost_mod).
 * Shared by both `playedCardCostModifier` (play enforcement) and `handCardHints` (UI).
 */
export function analyzePlayedCardCostModifier(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: string,
  card: CardData,
  handInstanceId: string,
): CardCostModifierBreakdown {
  let total = 0;
  const reasons: Array<{ delta: number; label: string }> = [];
  const source: EffectSource = { player: playerId, instanceId: handInstanceId };
  for (const ability of card.abilities ?? []) {
    if (ability.kind !== 'passive' || ability.trigger !== undefined) continue;
    if (ability.mechanic) {
      const p = draft.players[playerId]!;
      let delta = 0;
      switch (ability.mechanic) {
        case 'ethan_flyboy_cost': {
          const cost1Count = draft.turnPlayedCardIds.filter((cid) => {
            const c = ctx.catalog.getCard(cid);
            return c?.type === 'creature' && c.cost === 1;
          }).length;
          if (cost1Count >= 2) delta = -card.cost;
          break;
        }
        case 'fancy_armadillo_cost': {
          const hasCost2 = draft.turnPlayedCardIds.some((cid) => {
            const c = ctx.catalog.getCard(cid);
            return c?.type === 'creature' && c.cost >= 2;
          });
          if (hasCost2) delta = -card.cost;
          break;
        }
        case 'flamingo_chief_burn': {
          let burns = 0;
          for (const pid of alivePlayerIds(draft)) {
            for (const z of draft.players[pid]!.zones) {
              for (const cid of zoneCreatures(z)) {
                burns += draft.instances[cid]?.burnTokens ?? 0;
              }
            }
          }
          delta = -burns;
          break;
        }
        case 'sludge_of_liberty_discount':
          if (p.hand.filter((id) => id !== handInstanceId).length === 0) delta = -2;
          break;
        case 'spiked_colossus_sacrifice': {
          const maxIce = Math.max(
            0,
            ...alivePlayerIds(draft).map((pid) => draft.players[pid]!.lands.filter((l) => l.iceTokens > 0).length),
          );
          delta = -maxIce;
          break;
        }
        case 'lednerius_ice_titan': {
          const counts = alivePlayerIds(draft)
            .map((pid) => draft.players[pid]!.lands.filter((l) => l.iceTokens > 0).length)
            .sort((a, b) => b - a);
          delta = -((counts[0] ?? 0) + (counts[1] ?? 0));
          break;
        }
        case 'volcano_head_burn': {
          const maxOppBurn = Math.max(
            0,
            ...opponentsOf(draft, playerId).map((pid) => draft.players[pid]!.burnTokens ?? 0),
          );
          delta = -maxOppBurn;
          break;
        }
        case 'pumpkin_leaf_guardian': {
          const pumpkins = p.discard.filter((id) => /тыкв/i.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? '')).length;
          if (pumpkins >= 10 || p.discard.length >= 10) delta = -2;
          break;
        }
        case 'hot_head_cost_reduction': {
          let cost1Count = 0;
          for (const z of p.zones) {
            for (const cid of zoneCreatures(z)) {
              const c = ctx.catalog.getCard(draft.instances[cid]?.cardId ?? '');
              if (c?.cost === 1) cost1Count++;
            }
          }
          delta = -cost1Count;
          break;
        }
      }
      if (delta !== 0) {
        total += delta;
        reasons.push({ delta, label: ability.text?.trim() || card.name });
      }
      continue;
    }
    const single = Array.isArray(ability.effect) ? ability.effect[0] : ability.effect;
    const effect: EffectSpec | undefined = single;
    if (!effect || effect.op !== 'cost_mod' || !conditionsHold(draft, ctx, source, ability.conditions, undefined)) continue;
    const delta = resolveStatAmount(draft, ctx, source, effect.amount);
    if (delta !== 0) {
      total += delta;
      reasons.push({ delta, label: ability.text?.trim() || card.name });
    }
  }
  forSource(draft, ctx, (inPlaySource, ability) => {
    if (inPlaySource.player !== playerId || ability.kind !== 'passive' || ability.trigger !== undefined) return;
    let delta = 0;
    if (ability.mechanic === 'quiet_scholar_second_spell_discount' && card.type === 'spell') {
      const spellsPlayed = draft.turnCounters[`spell_cast:${playerId}`] ?? 0;
      if (spellsPlayed === 1) delta = -1;
    } else if (ability.mechanic === 'polished_armadillo_grokhot_discount' && card.type === 'creature' && card.rumble) {
      delta = -1;
    } else if (ability.mechanic === 'goose_goose_letter_discount') {
      const chosen = draft.chosenWord?.[playerId]?.trim().toLowerCase();
      if (chosen) {
        const letter = chosen[0]!;
        const alreadyPlayedLetter = draft.turnPlayedCardIds.some((cid) =>
          (ctx.catalog.getCard(cid)?.name ?? '').trim().toLowerCase().startsWith(letter),
        );
        if (card.name.trim().toLowerCase().startsWith(letter) && !alreadyPlayedLetter) delta = -1;
      }
    } else if (
      ability.mechanic === 'king_of_ooo_non_hand_discount' &&
      draft.instances[handInstanceId]?.location !== 'hand' &&
      (draft.turnCounters[`non_hand_play:${playerId}`] ?? 0) === 0
    ) {
      delta = -1;
    }
    if (delta !== 0) {
      total += delta;
      const srcName = sourceDisplayName(draft, ctx, inPlaySource);
      reasons.push({
        delta,
        label: `«${srcName}»: ${delta < 0 ? `${delta} к стоимости` : `+${delta} к стоимости`}`,
      });
    }
  });
  // Расходуемые скидки следующего розыгрыша (Призрак Джинни, Непустой гроб, Шпаргалка).
  for (const discount of draft.discounts) {
    if (discount.player !== playerId) continue;
    if (discount.cardType && discount.cardType !== card.type) continue;
    if (discount.nameContains && !card.name.toLowerCase().includes(discount.nameContains.toLowerCase())) continue;
    if (discount.grantedOnTurn !== draft.turn) continue;
    if (discount.amount !== 0) {
      total += discount.amount;
      reasons.push({
        delta: discount.amount,
        label:
          discount.amount < 0
            ? `Скидка на следующий розыгрыш (${discount.amount} д.)`
            : `Удорожание следующего розыгрыша (+${discount.amount} д.)`,
      });
    }
    break; // «следующее» — ровно одна скидка на розыгрыш
  }
  return { total, reasons };
}

/**
 * Cost modifier for playing `card` (docs/MECHANICS-V2.md §3 cost_mod). A
 * self-referencing discount (Остролист, Домик) is printed on the card being
 * played, so its own hand instance is the source — board copies of the same
 * card do not stack.
 */
export function playedCardCostModifier(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: string,
  card: CardData,
  handInstanceId: string,
): number {
  return analyzePlayedCardCostModifier(draft, ctx, playerId, card, handInstanceId).total;
}

/** Consume the discount used by a successful play (docs/MECHANICS-V2.md §3, A10). */
export function consumeDiscount(
  draft: MatchState,
  playerId: string,
  card: Pick<CardData, 'type' | 'name'>,
): void {
  const index = draft.discounts.findIndex(
    (d) =>
      d.player === playerId &&
      d.grantedOnTurn === draft.turn &&
      (!d.cardType || d.cardType === card.type) &&
      (!d.nameContains || card.name.toLowerCase().includes(d.nameContains.toLowerCase())),
  );
  if (index >= 0) draft.discounts.splice(index, 1);
}

/** Sum of «считается за дополнительную землю» contributions for a land type. */
export function landCountModifier(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: string,
  landType: string,
): number {
  let total = 0;
  forSource(draft, ctx, (source, ability) => {
    if (source.player !== playerId || ability.kind !== 'passive' || ability.trigger !== undefined) return;
    const single = Array.isArray(ability.effect) ? ability.effect[0] : ability.effect;
    const effect: EffectSpec | undefined = single;
    if (!effect || effect.op !== 'land_count_mod' || !conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
    if (effect.landType && effect.landType !== landType) return;
    total += effect.amount;
  });
  forEachInheritedBuildingAbility(draft, ctx, (carrierSource, _donor, ability, _idx, carrierIsCreature) => {
    if (carrierIsCreature || carrierSource.player !== playerId) return;
    if (ability.kind !== 'passive' || ability.trigger !== undefined) return;
    const single = Array.isArray(ability.effect) ? ability.effect[0] : ability.effect;
    const effect: EffectSpec | undefined = single;
    if (!effect || effect.op !== 'land_count_mod' || !conditionsHold(draft, ctx, carrierSource, ability.conditions, undefined)) return;
    if (effect.landType && effect.landType !== landType) return;
    total += effect.amount;
  });
  return total;
}

export type { ResolvedTarget };

/** Modifier effects only (suppress / no_retaliation / damage_immunity / damage_redirect). */
const MODIFIER_OPS = new Set(['suppress', 'no_retaliation', 'damage_immunity', 'damage_redirect', 'counts_as', 'attack_mod', 'defense_mod', 'dodge', 'land_flip_protection', 'restrict_play', 'allow_frozen_play', 'guard_player', 'damage_cap', 'damage_bonus', 'inherit_adjacent_buildings']);

type RuleEffect = Extract<EffectSpec, { op: 'suppress' | 'no_retaliation' | 'damage_immunity' | 'damage_redirect' | 'counts_as' | 'attack_mod' | 'defense_mod' | 'dodge' | 'land_flip_protection' | 'restrict_play' | 'allow_frozen_play' | 'guard_player' | 'damage_cap' | 'damage_bonus' }>;

function ruleEffects(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
): Array<{ source: EffectSource; effect: RuleEffect; onlyInstanceId?: string }> {
  const out: Array<{ source: EffectSource; effect: RuleEffect; onlyInstanceId?: string }> = [];
  forSource(draft, ctx, (source, ability) => {
    if (ability.kind !== 'passive' || ability.trigger !== undefined) return;
    const effect = ability.effect;
    if (!effect || Array.isArray(effect) || !MODIFIER_OPS.has(effect.op)) return;
    if (!conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
    out.push({ source, effect: effect as RuleEffect });
  });
  forEachInheritedBuildingAbility(draft, ctx, (carrierSource, _donor, a, _idx, carrierIsCreature) => {
    if (a.kind !== 'passive' || a.trigger !== undefined) return;
    const eff = a.effect;
    if (!eff || Array.isArray(eff) || !MODIFIER_OPS.has(eff.op)) return;
    if (eff.op === 'inherit_adjacent_buildings') return;
    if (a.conditions && !conditionsHold(draft, ctx, carrierSource, a.conditions, undefined)) return;
    out.push({
      source: carrierSource,
      effect: eff as RuleEffect,
      onlyInstanceId: carrierIsCreature ? carrierSource.instanceId ?? undefined : undefined,
    });
  });
  return out;
}

function coversInstance(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  target: TargetRef,
  instanceId: string,
  filter?: TargetFilter,
  onlyInstanceId?: string,
): boolean {
  if (onlyInstanceId && instanceId !== onlyInstanceId) return false;
  const targets = resolveTarget(draft, ctx, target, source, undefined);
  return targets.some(
    (t) =>
      (t.kind === 'creature' || t.kind === 'building') &&
      t.instanceId === instanceId &&
      // Coverage may be narrowed by a target filter (Морозильная камера: zoneToken).
      (!filter || targetMatchesFilter(draft, ctx, source, instanceId, filter)),
  );
}

/** Is this trigger suppressed for the source (Дворец Костей)? */
export function isTriggerSuppressed(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  source: EffectSource,
  trigger: Trigger,
): boolean {
  if (!source.instanceId) return false;
  for (const { source: modSource, effect, onlyInstanceId } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress' || (!effect.triggers?.includes(trigger) && !effect.all)) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, source.instanceId, effect.filter, onlyInstanceId)) return true;
  }
  return false;
}

/** Are this instance's active abilities suppressed (Чародейка Вайда)? */
export function areActivesSuppressed(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
): boolean {
  for (const { source: modSource, effect, onlyInstanceId } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress' || (!effect.actives && !effect.all)) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, instanceId, effect.filter, onlyInstanceId)) return true;
  }
  return false;
}

/** Detailed suppression status for view hints and UX distinction (actives vs all-text mute). */
export function activeSuppressionDetails(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
): { suppressedActives: boolean; suppressedAll: boolean } {
  let suppressedActives = false;
  let suppressedAll = false;
  for (const { source: modSource, effect, onlyInstanceId } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress') continue;
    if (!coversInstance(draft, ctx, modSource, effect.target, instanceId, effect.filter, onlyInstanceId)) continue;
    if (effect.all) {
      suppressedAll = true;
    } else if (effect.actives) {
      suppressedActives = true;
    }
  }
  return { suppressedActives, suppressedAll };
}

/** Is this attacker banned from attacking (Морозильная камера)? */
export function attacksSuppressed(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  attackerId: string,
): boolean {
  for (const { source: modSource, effect, onlyInstanceId } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress' || (!effect.attacks && !effect.all)) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, attackerId, effect.filter, onlyInstanceId)) return true;
  }
  return false;
}

/** Are incoming attacks against this defender banned (Крутой пёс)? */
export function incomingAttacksSuppressed(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  defenderId: string,
): boolean {
  for (const { source: modSource, effect, onlyInstanceId } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress' || !effect.incomingAttacks) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, defenderId, effect.filter, onlyInstanceId)) return true;
  }
  return false;
}

/** d6 minimum for creature attacks against the covered unit to whiff (Прозрачный ниндзя, docs §H14). */
export function dodgeMin(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  defenderId: string,
): number | undefined {
  let min: number | undefined;
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'dodge') continue;
    if (!coversInstance(draft, ctx, modSource, effect.target, defenderId, undefined)) continue;
    min = min === undefined ? effect.min : Math.min(min, effect.min);
  }
  return min;
}

/**
 * The land of `playerId`'s `zone` may not be flipped down by `byPlayer`
 * (Яблочный страж, docs §H15): a land_flip_protection creature stands there,
 * is the land owner's, and `byPlayer` is its opponent.
 */
export function landFlipProtected(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  zone: number,
  byPlayer: PlayerId,
): boolean {
  if (draft.players[playerId]?.lands[zone]?.cannotFlipUntilTurn !== undefined) {
    return true;
  }
  for (const { source, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'land_flip_protection') continue;
    if (!source.instanceId) continue;
    const inst = instance(draft, source.instanceId);
    if (inst.location !== 'field' || inst.zone !== zone) continue;
    if (inst.controller !== playerId) continue;
    if (inst.controller === byPlayer) continue; // свои эффекты не блокируются
    return true;
  }
  return false;
}

/** Frozen-land creature play permit (monika_card_9 / monika_card_24, docs §H16). */
export function frozenPlayPermitted(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  zone: number,
): boolean {
  for (const { source, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'allow_frozen_play') continue;
    if (effect.scope === 'all') return true;
    if (effect.scope === 'own') {
      if (source.player === playerId) return true;
      continue;
    }
    if (effect.scope === 'team') {
      if (sameTeam(draft, source.player, playerId)) return true;
      continue;
    }
    if (!source.instanceId) continue;
    const inst = instance(draft, source.instanceId);
    if (inst.controller === playerId && inst.zone === zone) return true;
  }
  return false;
}

/** Player damage at/below the threshold goes to the covered guardian (Мило-страж, docs §H16). */
export function playerGuard(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  lives: number,
): string | undefined {
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'guard_player') continue;
    if (lives > effect.threshold) continue;
    const covered = resolveTarget(draft, ctx, effect.target, modSource, undefined).find(
      (t) => t.kind === 'creature',
    );
    if (covered && covered.kind === 'creature') {
      const inst = instance(draft, covered.instanceId);
      if (inst.controller === playerId) return covered.instanceId;
    }
  }
  return undefined;
}

/** Creature-hit damage cap for the covered unit (Подушка боли, docs §H16). */
export function damageCapFor(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  targetId: string,
  fromAttack: boolean,
): number | undefined {
  let cap: number | undefined;
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'damage_cap') continue;
    if (!coversInstance(draft, ctx, modSource, effect.target, targetId, undefined)) continue;
    if (fromAttack) cap = cap === undefined ? effect.max : Math.min(cap, effect.max);
  }
  return cap;
}

/** Extra spell damage against the covered unit (Подушка боли, docs §H16). */
export function spellDamageBonusFor(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  targetId: string,
  bySpell: boolean,
): number {
  let bonus = 0;
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'damage_bonus') continue;
    if (!bySpell || !coversInstance(draft, ctx, modSource, effect.target, targetId, undefined)) continue;
    bonus += effect.amount;
  }
  return bonus;
}

/** `playerId` may not play a card of this cost right now (Няш-мяш, docs §H15). */
export function playRestricted(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  cost: number,
): boolean {
  for (const { source, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'restrict_play' || effect.who !== 'opponents') continue;
    if (!opponentsOf(draft, source.player).includes(playerId)) continue;
    if (cost <= effect.maxCost) return true;
  }
  return false;
}

/** Whether `playerId` controls an unmuted creature with `living_sands_taunt_and_restrict`. */
export function hasLivingSandsRestrict(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): boolean {
  const p = draft.players[playerId];
  if (!p || p.eliminated) return false;
  const muted = mutedInstanceIds(draft, ctx);
  return p.zones.some((z) => {
    const cid = z.creature;
    if (!cid || muted.has(cid)) return false;
    return Boolean(ctx.catalog.getCard(draft.instances[cid]!.cardId)?.abilities?.some((a) => a.mechanic === 'living_sands_taunt_and_restrict'));
  });
}

/** Find an unmuted Living Sands creature controlled by `playerId`, if any. */
export function livingSandsTauntId(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): string | null {
  const p = draft.players[playerId];
  if (!p || p.eliminated) return null;
  const muted = mutedInstanceIds(draft, ctx);
  for (const z of p.zones) {
    const cid = z.creature;
    if (!cid || muted.has(cid)) continue;
    if (ctx.catalog.getCard(draft.instances[cid]!.cardId)?.abilities?.some((a) => a.mechanic === 'living_sands_taunt_and_restrict')) {
      return cid;
    }
  }
  return null;
}

/**
 * The covered creature cannot be TARGETED by an opponent's spells (`spells`)
 * or opponent creatures' abilities (`creatureAbilities`) — Облачная башня,
 * Мятная мороженка (docs §H11). Own sources never shield against their owner.
 */
export function targetingSuppressed(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  targetId: string,
  byPlayer: PlayerId,
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
): boolean {
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'suppress' || modSource.player === byPlayer) continue;
    const blocksSpell = effect.spells === true && abilityKind === 'spell';
    const blocksCreature = effect.creatureAbilities === true && abilityKind === 'creature';
    if ((blocksSpell || blocksCreature) && coversInstance(draft, ctx, modSource, effect.target, targetId, undefined)) {
      return true;
    }
  }
  return false;
}

/** Sum of damage immunity for the victim (Пушистая лиса). */
export function damageImmunity(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  victimId: string,
  fromAttack: boolean,
): number {
  let total = 0;
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'damage_immunity') continue;
    if (effect.from === 'attacks' && !fromAttack) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, victimId, undefined)) total += effect.amount;
  }
  return total;
}

/** Redirect target for the victim, if any (Ведриния-style, granted or printed). */
export function damageRedirectTarget(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  victimId: string,
): string | null {
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'damage_redirect') continue;
    if (!effect.from) continue;
    if (effect.excludeSelf && modSource.instanceId === victimId) continue;
    if (coversInstance(draft, ctx, modSource, effect.from, victimId)) return modSource.instanceId;
  }
  return null;
}


/**
 * Land types the instance additionally counts as (Кроха слон — радужным;
 * Очаровательный город — существа линии радужными). Live scan, §2А.
 */
export function countsAsTypes(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
): string[] {
  const out: string[] = [];
  const chosen = draft.instances[instanceId]?.chosenLandType;
  if (chosen) out.push(chosen);
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'counts_as') continue;
    if (coversInstance(draft, ctx, modSource, effect.target, instanceId, undefined)) {
      out.push(effect.landType);
    }
  }
  return out;
}

/** Does the attacking creature provoke no retaliation (Призрачные бро)? */
export function hasNoRetaliation(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  attackerId: string,
): boolean {
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'no_retaliation') continue;
    if (coversInstance(draft, ctx, modSource, effect.target, attackerId, undefined)) return true;
  }
  return false;
}


/** Active abilities granted to this card by live grant_ability auras (Финн). */
export function collectGrantedActives(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  instanceId: string,
): AbilitySpec[] {
  const out: AbilitySpec[] = [];
  forSource(draft, ctx, (source, ability) => {
    if (ability.kind !== 'passive' || ability.trigger !== undefined) return;
    const effect = ability.effect;
    if (!effect || Array.isArray(effect) || effect.op !== 'grant_ability') return;
    if (!conditionsHold(draft, ctx, source, ability.conditions, undefined)) return;
    if (effect.ability.kind !== 'active') return;
    const targets = resolveTarget(draft, ctx, effect.target, source, undefined);
    for (const target of targets) {
      if (target.kind !== 'creature' && target.kind !== 'building') continue;
      if (target.instanceId !== instanceId) continue;
      // Per-target conditions (Финн: «не получившие урон»).
      if (!conditionsHold(draft, ctx, source, ability.conditions, target.instanceId)) continue;
      out.push(effect.ability);
    }
  });
  return out;
}


export function zoneAllowsExtraBuilding(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
  zone: number,
  muted?: Set<string>,
): boolean {
  const z = draft.players[playerId]?.zones[zone];
  if (!z) return false;
  const mutedSet = muted ?? mutedInstanceIds(draft, ctx);
  for (const id of [z.creature, ...zoneBuildings(z)]) {
    if (!id || mutedSet.has(id)) continue;
    const card = ctx.catalog.getCard(draft.instances[id]!.cardId);
    if (card?.abilities?.some((a) => a.kind === 'passive' && a.mechanic === 'allow_extra_building_on_lane')) {
      return true;
    }
  }
  return false;
}

/** Attack/defense modifiers of the DEFENDING creature (A8: «+N АТК пока защищается»). */
export function defenseMods(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  defenderId: string,
  attackerZoneLand: string | null,
): Array<Extract<RuleEffect, { op: 'defense_mod' }>> {
  const out: Array<Extract<RuleEffect, { op: 'defense_mod' }>> = [];
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'defense_mod') continue;
    if (effect.landType && effect.landType !== attackerZoneLand) continue;
    if (coversInstance(draft, ctx, modSource, effect.target, defenderId, undefined)) out.push(effect);
  }
  return out;
}

/** Combat modifiers of the attacking creature (A3: тройной урон, бонус, в лицо). */
export function attackMods(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  attackerId: string,
): Array<Extract<RuleEffect, { op: 'attack_mod' }>> {
  const out: Array<Extract<RuleEffect, { op: 'attack_mod' }>> = [];
  for (const { source: modSource, effect } of ruleEffects(draft, ctx)) {
    if (effect.op !== 'attack_mod') continue;
    if (coversInstance(draft, ctx, modSource, effect.target, attackerId, undefined)) out.push(effect);
  }
  return out;
}

/** Whether `playerId` may reveal and play the top card of their deck (+1 AP cost, `fromNonHand`). */
export function canPlayTopOfDeck(
  state: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): boolean {
  const p = state.players[playerId];
  if (!p || p.eliminated) return false;
  if (state.topDeckPlayPlayers?.includes(playerId)) return true;
  if (p.hand.length > 1) return false;
  const muted = mutedInstanceIds(state, ctx);
  for (const z of p.zones) {
    const ids = [...(z.creatures ?? (z.creature ? [z.creature] : [])), ...zoneBuildings(z)];
    for (const cid of ids) {
      if (muted.has(cid)) continue;
      const card = ctx.catalog.getCard(state.instances[cid]!.cardId);
      if (card?.abilities?.some((a) => a.mechanic === 'flickerbug_deck_play')) {
        return true;
      }
    }
  }
  if (p.companion && !muted.has(p.companion)) {
    const card = ctx.catalog.getCard(state.instances[p.companion]!.cardId);
    if (card?.abilities?.some((a) => a.mechanic === 'flickerbug_deck_play')) {
      return true;
    }
  }
  return false;
}
