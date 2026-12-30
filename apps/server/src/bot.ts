import type {
  AbilitySpec,
  AdditionalCost,
  CardCatalog,
  CardData,
  EffectSpec,
  GameConfig,
  LandType,
  MatchState,
  TargetAsk,
} from '@card-wars/domain';
import type { BotDifficulty, CardView, Command, HandCardView, PlayerView, TargetChoice } from '@card-wars/protocol';
import { planBotCandidates } from './bot-planner';
import {
  learnedBoardThreat,
  learnedCardPlayValue,
  learnedHeroCardSynergy,
  learnedPairSynergy,
  type BotEvalWeights,
} from './bot-weights';

// Server-side bot heuristic (docs/NETWORK.md «Боты»). Purely a function of the
// bot's personal view + public catalog: hidden cards of other players are never used.
// Returns ranked candidate commands so Room can fall back cleanly without skipping a turn.

export interface BotDeps {
  catalog: CardCatalog;
  config: GameConfig;
  evalWeights?: Partial<BotEvalWeights>;
  /** Multiplier for offline-trained weights from bot-weights.json (default: 1). */
  learnedWeightScale?: number;
  /** Simplified beginner heuristics (no info-draw priority, no hellbent protection, basic mulligan). */
  noviceMode?: boolean;
}

type CardSlot = 'creature' | 'building';
type TokenKindLike = 'damage' | 'burn' | 'ice' | 'shield' | 'attack_token' | 'defense_token';

interface TokenRemovalTargetLike {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId: string;
  zone?: number;
  available: Partial<Record<TokenKindLike, number>>;
}

interface TokenRemovalViewLike {
  mode: 'up_to_n' | 'exact_k';
  tokenTypes: TokenKindLike[];
  min: number;
  max: number;
  targets: TokenRemovalTargetLike[];
}

interface ExtendedPendingView {
  tokenRemoval?: TokenRemovalViewLike;
  askKind?: string;
  askOptions?: string[];
  askMin?: number;
  askMax?: number;
}

interface ScoredCommand {
  score: number;
  command: Command;
}

const BENEFICIAL_OPS = new Set([
  'heal',
  'gain_shield',
  'unflip',
  'ready_creature',
  'grant_protection',
  'play_from_discard',
  'play_from_hand',
  'play_revealed',
  'return_from_discard',
  'gain_actions',
  'draw_cards',
]);

const BENEFICIAL_MECHANICS = new Set([
  'buffed_potion_heal_and_draw',
  'sharp_mind_buff',
  'frost_pumpkin_buff',
  'bull_statue_buff_draw',
  'nurse_reveal_heal',
  'sweet_meat_heal_removed',
  'return_cost_actions',
  'peek_reorder',
  'bale_out_retreat',
  'discard_to_return_self',
  'grand_prix_replay',
  'muscle_princess_buff_or_move',
  'baby_finn_and_jake_buff',
  'turtle_princess_prevent_damage',
]);

const HOSTILE_LANDSCAPE_MECHANICS = new Set([
  'clawed_avalanche_leopard',
  'freeze_lane_both_lands',
  'ghost_bunny_freeze',
  'stealthy_leopard_freeze',
  'freeze_and_optional_redistribute_tokens',
  'tattered_leopard_cycle',
  'thin_ice_reaction',
  'darren_flip_land',
  'flamingo_fire_weaver_burn_zone',
  'deadly_clash_fight_to_death',
  'rushing_waves_wipe_and_drop',
]);

const SUMMON_LANDSCAPE_OPS = new Set([
  'play_from_discard',
  'play_from_hand',
  'play_revealed',
  'move_creature',
  'move_building',
]);

const SUMMON_LANDSCAPE_MECHANICS = new Set([
  'fire_dance_resurrect',
  'glacier_drift_move',
]);

export const BURN_APPLY_MECHANICS = new Set([
  'burn_creature_and_lava_opponent',
  'basalt_colossus_burn',
  'lava_eels_burn',
  'lava_gate_burn_lane',
  'torch_temple_burn',
  'flamingo_fire_weaver_burn_zone',
  'feeling_flame_burn',
  'flaming_bolt_burn_and_damage',
  'molten_potion_burn_damage',
  'flame_princess_mass_burn',
  'hunson_sacrifice_burn',
  'flame_wheel_reveal_burn',
  'flaming_dilo_burn_by_atk',
  'trash_bonfire_burn_discard',
]);

export const BURN_SCALING_MECHANICS = new Set([
  'fire_dog_burn_damage',
  'basalt_colossus_burn',
  'lava_canals_damage_burn',
  'conflagration_burn_damage_draw',
  'volcanic_awakening_double_burn',
  'raging_phoenix_burn_attack',
  'flamingo_chief_burn',
  'volcano_head_burn',
  'flamingo_fire_keeper_burn_drain',
  'fiery_crater_remove_burn_damage',
]);

export const HELLBENT_MECHANICS = new Set([
  'smoldering_tyrant_double_attack',
  'geyser_cannon_double_attack',
  'erupting_colossus_double_damage',
  'ash_construct_damage_reduction',
  'phoenix_fire_storm_burn',
]);

const ENEMY_LANE_BUILDING_MECHANICS = new Set([
  'prizrachnaya_pechnaya_burn',
  'lava_canals_damage_burn',
  'lava_gate_burn_lane',
  'torch_temple_burn',
  'fiery_crater_remove_burn_damage',
]);

const FRIENDLY_LANE_BUFF_BUILDING_MECHANICS = new Set([
  'geyser_cannon_double_attack',
  'spicy_palace_lane_buff',
  'cotton_fort_lane_buff',
]);

function targetChoiceKey(c: TargetChoice): string {
  switch (c.kind) {
    case 'creature':
      return `creature:${c.instanceId}`;
    case 'card':
      return `card:${c.instanceId}`;
    case 'player':
      return `player:${c.playerId}`;
    case 'landscape':
      return `landscape:${c.player}:${c.zone}`;
    case 'option':
      return `option:${c.option}`;
    case 'mode':
      return `mode:${c.mode}`;
    case 'amount':
      return `amount:${c.value}`;
    default:
      return JSON.stringify(c);
  }
}

function cardBurnTokens(card: CardView | null | undefined): number {
  if (!card) return 0;
  return (card as CardView & { burnTokens?: number }).burnTokens ?? 0;
}

function totalBurnTokensInView(view: PlayerView): number {
  let total = 0;
  for (const pid of aliveOrderOfView(view)) {
    for (const z of view.players[pid]!.zones) {
      total += cardBurnTokens(z.creature);
    }
  }
  return total;
}

function enemyCreatureBurnTokensInView(view: PlayerView): number {
  let total = 0;
  for (const pid of opponentsOfView(view)) {
    for (const z of view.players[pid]!.zones) {
      total += cardBurnTokens(z.creature);
    }
  }
  return total;
}

export function hasHellbentSynergyOnBoard(view: PlayerView, deps: BotDeps): boolean {
  const me = view.players[view.me];
  if (!me) return false;
  for (const z of me.zones) {
    const cardsToCheck: CardView[] = [];
    if (z.creature) cardsToCheck.push(z.creature);
    cardsToCheck.push(...zoneBuildings(z));
    for (const c of cardsToCheck) {
      const meta = cardOf(deps, c.cardId);
      if (meta?.abilities?.some((ab) => ab.mechanic && HELLBENT_MECHANICS.has(ab.mechanic))) {
        return true;
      }
    }
  }
  return false;
}

function creatureHasOnDeathPayoff(deps: BotDeps, cardId: string): boolean {
  const meta = cardOf(deps, cardId);
  if (!meta?.abilities) return false;
  return meta.abilities.some((ab) => {
    if (ab.kind !== 'passive') return false;
    if (ab.trigger !== 'on_death' && ab.trigger !== 'on_leave_play') return false;
    // Exclude global board-death watchers (which trigger on ANY ally dying, not just self)
    if (ab.conditions?.some((c) => c.kind === 'if_payload_player_self')) return false;
    if (ab.mechanic === 'demonolopendara_burn') return false;
    const effs = allEffectsOf(ab);
    if (effs.some((e) => e.op === 'draw_cards' || e.op === 'deal_damage' || e.op === 'burn_creature' || e.op === 'gain_actions')) {
      return true;
    }
    return Boolean(ab.mechanic);
  });
}

function hasBoardAllyDeathPayoff(view: PlayerView, deps: BotDeps): boolean {
  const me = view.players[view.me];
  if (!me) return false;
  for (const z of me.zones) {
    const cardsToCheck: CardView[] = [];
    if (z.creature) cardsToCheck.push(z.creature);
    cardsToCheck.push(...zoneBuildings(z));
    for (const c of cardsToCheck) {
      const meta = cardOf(deps, c.cardId);
      if (
        meta?.abilities?.some(
          (ab) =>
            ab.kind === 'passive' &&
            ab.trigger === 'on_death' &&
            (ab.conditions?.some((cond) => cond.kind === 'if_payload_player_self') ||
              ab.mechanic === 'demonolopendara_burn' ||
              ab.mechanic === 'marshall_lee_death_ping'),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

const PASSIVE_THREAT_ENGINE_MECHANICS = new Set([
  'raging_phoenix_burn_attack',
  'volcano_head_burn',
  'flamingo_chief_burn',
  'demonolopendara_burn',
  'marshall_lee_death_ping',
]);

/**
 * Generic metadata-driven threat score for a creature on the board (zero hardcoded card IDs/names).
 * Used both for targeting priority and for 1.5-ply board evaluation.
 */
export function creaturePassiveThreat(
  deps: BotDeps,
  cardId: string,
  onLandType?: string | null,
  _isOwn?: boolean,
): number {
  const meta = cardOf(deps, cardId);
  if (!meta?.abilities?.length) return 0;
  let threat = 0;

  for (const ab of meta.abilities) {
    const mech = ab.mechanic ?? '';
    const effs = allEffectsOf(ab);

    if (ab.kind === 'passive') {
      if (ab.trigger === 'start_of_turn') {
        threat += 12;
      } else if (
        ab.trigger === 'on_death' &&
        (ab.conditions?.some((c) => c.kind === 'if_payload_player_self') ||
          mech === 'demonolopendara_burn' ||
          mech === 'marshall_lee_death_ping')
      ) {
        threat += 14;
      } else if (ab.trigger === 'on_burn' || ab.trigger === 'on_card_played' || ab.trigger === 'on_draw') {
        threat += 10;
      }

      if (mech && (HELLBENT_MECHANICS.has(mech) || PASSIVE_THREAT_ENGINE_MECHANICS.has(mech))) {
        threat += 10;
      }

      for (const eff of effs) {
        if (eff.op === 'attack_mod' && eff.multiplier && eff.multiplier > 1) {
          threat += !eff.landType || onLandType === eff.landType ? 14 : 5;
        }
      }
    } else if (ab.kind === 'active' && (ab.cost ?? 0) <= 1) {
      if (
        effs.some(
          (e) =>
            e.op === 'grant_discount' ||
            e.op === 'draw_cards' ||
            e.op === 'gain_actions' ||
            e.op === 'destroy',
        )
      ) {
        threat += 12;
      }
      if (mech && (BURN_APPLY_MECHANICS.has(mech) || BURN_SCALING_MECHANICS.has(mech))) {
        threat += 10;
      }
    }
  }

  return Math.min(32, threat);
}

function allConditionsOfAbility(ab: AbilitySpec): NonNullable<AbilitySpec['conditions']> {
  const out: NonNullable<AbilitySpec['conditions']> = [...(ab.conditions ?? [])];
  for (const eff of allEffectsOf(ab)) {
    const effConds = (eff as { conditions?: AbilitySpec['conditions'] }).conditions;
    if (Array.isArray(effConds)) out.push(...effConds);
  }
  return out;
}

function creatureAttackMultiplierBonus(
  view: PlayerView,
  deps: BotDeps,
  pid: string,
  zone: number,
  card: CardView,
): number {
  const p = view.players[pid];
  const land = p?.lands[zone];
  const zState = p?.zones[zone];
  if (!p || !land || !zState) return 0;

  let mult = 1;
  const meta = cardOf(deps, card.cardId);
  for (const ab of meta?.abilities ?? []) {
    if (ab.kind !== 'passive') continue;
    if (ab.mechanic === 'smoldering_tyrant_double_attack' && pid === view.me && view.myHand.length <= 1) {
      mult *= 2;
    }
    for (const eff of allEffectsOf(ab)) {
      if (eff.op === 'attack_mod' && eff.multiplier && eff.multiplier > 1) {
        if (eff.vs === 'ownZone' && (!eff.landType || land.type === eff.landType)) {
          mult *= eff.multiplier;
        }
      } else if (eff.op === 'stat_buff' && eff.stat === 'attack' && eff.multiplier && eff.multiplier > 1) {
        const conds = allConditionsOfAbility(ab);
        const landCond = conds.find((c) => c.kind === 'while_on_land_type');
        if (!landCond || landCond.landType === land.type) mult *= eff.multiplier;
      }
    }
  }

  for (const b of zoneBuildings(zState)) {
    const bMeta = cardOf(deps, b.cardId);
    if (
      pid === view.me &&
      view.myHand.length <= 1 &&
      bMeta?.abilities?.some((ab) => ab.mechanic === 'geyser_cannon_double_attack')
    ) {
      mult *= 2;
    }
  }

  return mult > 1 ? Math.min(40, (mult - 1) * 15) : 0;
}

function laneHasEnemyLeaveBurnBuilding(view: PlayerView, deps: BotDeps, enemyPid: string, enemyZone: number): boolean {
  const opp = opponentZoneForView(view, enemyPid, enemyZone);
  if (!opp || opp.player !== view.me) return false;
  const myZone = view.players[view.me]?.zones[opp.zone];
  if (!myZone) return false;
  for (const b of zoneBuildings(myZone)) {
    const meta = cardOf(deps, b.cardId);
    if (
      meta?.abilities?.some(
        (ab) =>
          ab.kind === 'passive' &&
          ab.trigger === 'on_leave_play' &&
          (ab.mechanic === 'prizrachnaya_pechnaya_burn' ||
            allEffectsOf(ab).some((e) => (e as { op?: string }).op === 'burn_player' || e.op === 'burn_creature')),
      )
    ) {
      return true;
    }
  }
  return false;
}

function isAbilityGrantingAttackBuff(ability: AbilitySpec | undefined): boolean {
  if (!ability) return false;
  if (ability.mechanic === 'baby_finn_and_jake_buff' || ability.mechanic === 'muscle_princess_buff_or_move') {
    return true;
  }
  return allEffectsOf(ability).some((e) => e.op === 'stat_buff' && e.stat === 'attack' && isPositiveStatAmount(e.amount));
}

function isAbilityApplyingBurn(ability: AbilitySpec | undefined): boolean {
  if (!ability) return false;
  if (ability.mechanic && BURN_APPLY_MECHANICS.has(ability.mechanic)) return true;
  return allEffectsOf(ability).some((e) => e.op === 'burn_creature');
}

function cardRequiredLandType(meta: CardData | undefined): LandType | null {
  if (!meta || meta.cost <= 0 || meta.landType === 'rainbow') return null;
  return meta.landType;
}

function handDemandByLand(view: PlayerView, deps: BotDeps): Map<string, number> {
  const demand = new Map<string, number>();
  for (const hc of view.myHand) {
    const lt = cardRequiredLandType(cardOf(deps, hc.cardId));
    if (lt) demand.set(lt, (demand.get(lt) ?? 0) + 1);
  }
  return demand;
}

function unflippedLandCounts(view: PlayerView): Map<string, number> {
  const counts = new Map<string, number>();
  const me = view.players[view.me];
  if (!me) return counts;
  for (const l of me.lands) {
    if (!l.flipped) counts.set(l.type, (counts.get(l.type) ?? 0) + 1);
  }
  return counts;
}

function cardOf(deps: BotDeps, cardId: string): CardData | undefined {
  return deps.catalog.getCard(cardId);
}

function zoneBuildings(zone: PlayerView['players'][string]['zones'][number]): CardView[] {
  const extended = zone as { building: CardView | null; buildings?: CardView[] };
  if (Array.isArray(extended.buildings) && extended.buildings.length > 0) {
    return extended.buildings;
  }
  return zone.building ? [zone.building] : [];
}

function allEffectsOf(ability: AbilitySpec | undefined): EffectSpec[] {
  if (!ability?.effect) return [];
  return Array.isArray(ability.effect) ? ability.effect : [ability.effect];
}

function opponentsOfView(view: PlayerView): string[] {
  const me = view.players[view.me]!;
  return view.order.filter((pid) => {
    if (pid === view.me) return false;
    const p = view.players[pid]!;
    if (p.eliminated) return false;
    if (me.teamId && p.teamId === me.teamId) return false;
    return true;
  });
}

function aliveOrderOfView(view: PlayerView): string[] {
  return view.order.filter((pid) => !view.players[pid]?.eliminated);
}

/** Mirror of domain `opponentZoneFor` operating purely on PlayerView. */
export function opponentZoneForView(
  view: PlayerView,
  attackerId: string,
  zone: number,
): { player: string; zone: number } | null {
  const attacker = view.players[attackerId];
  if (!attacker || attacker.eliminated) return null;
  const facing = attacker.zones[zone]?.facing;
  if (facing !== undefined && (facing === null || !view.players[facing.player]?.eliminated)) {
    return facing;
  }
  const zoneCount = attacker.zones.length;
  if (zone < 0 || zone >= zoneCount) return null;

  if (view.mode === 'teams' && view.teamVariant === 'wall' && attacker.teamId && view.teams) {
    const team = view.teams[attacker.teamId];
    const enemyTeam = Object.values(view.teams).find((t) => t.id !== attacker.teamId && !t.eliminated);
    if (!team || !enemyTeam) return null;
    const half = team.playerIds.indexOf(attackerId);
    if (half < 0) return null;
    const rowLength = zoneCount * team.playerIds.length;
    const global = half * zoneCount + zone;
    const mirrored = rowLength - 1 - global;
    const defenderId = enemyTeam.playerIds[Math.floor(mirrored / zoneCount)];
    if (!defenderId || view.players[defenderId]?.eliminated) return null;
    return { player: defenderId, zone: mirrored % zoneCount };
  }

  const alive = aliveOrderOfView(view);
  const start = alive.indexOf(attackerId);
  if (start < 0) return null;
  const direction: -1 | 1 = zone < Math.floor(zoneCount / 2) ? -1 : 1;
  const selfTeam = attacker.teamId;
  let defenderId: string | null = null;
  for (let step = 1; step < alive.length; step++) {
    const idx = (start + direction * step + alive.length * 2) % alive.length;
    const candidate = alive[idx]!;
    if (candidate === attackerId) continue;
    if (selfTeam !== null && view.players[candidate]?.teamId === selfTeam) continue;
    defenderId = candidate;
    break;
  }
  if (!defenderId) return null;
  return { player: defenderId, zone: zoneCount - 1 - zone };
}

function canAttackThisTurn(view: PlayerView): boolean {
  if (view.canAttackThisTurn !== undefined) return view.canAttackThisTurn;
  if (view.round > 1) return true;
  if (view.mode === 'teams') {
    if (view.teamVariant === 'wall') return false;
    return view.order.indexOf(view.activePlayer) >= 3;
  }
  const alive = aliveOrderOfView(view);
  return alive.indexOf(view.activePlayer) === alive.length - 1;
}

function isFirstRoundFloopForbidden(view: PlayerView): boolean {
  if (view.firstRoundRestricted !== undefined) return view.firstRoundRestricted;
  if (view.round !== 1) return false;
  if (view.mode === 'teams') {
    if (view.teamVariant === 'wall') return true;
    return view.order.indexOf(view.activePlayer) < 3;
  }
  const alive = aliveOrderOfView(view);
  return alive.indexOf(view.activePlayer) < alive.length - 1;
}

function isPositiveStatAmount(amount: unknown): boolean {
  if (typeof amount === 'number') return amount > 0;
  if (!amount || typeof amount !== 'object') return false;
  const obj = amount as Record<string, unknown>;
  if (typeof obj.amount === 'number') return obj.amount > 0;
  if (typeof obj.high === 'number') return obj.high > 0;
  return true;
}

export function isBeneficialAbility(abilityOrEffect: AbilitySpec | EffectSpec | EffectSpec[] | undefined): boolean {
  if (!abilityOrEffect) return false;
  if ('kind' in abilityOrEffect || 'mechanic' in abilityOrEffect) {
    const ab = abilityOrEffect as AbilitySpec;
    if (ab.mechanic && BENEFICIAL_MECHANICS.has(ab.mechanic)) return true;
    const effs = allEffectsOf(ab);
    return effs.some((e) => isEffectBeneficial(e));
  }
  const effs = Array.isArray(abilityOrEffect) ? abilityOrEffect : [abilityOrEffect];
  return effs.some((e) => isEffectBeneficial(e));
}

function isEffectBeneficial(eff: EffectSpec | undefined): boolean {
  if (!eff || typeof eff !== 'object') return false;
  if (BENEFICIAL_OPS.has(eff.op)) return true;
  if (eff.op === 'stat_buff') return isPositiveStatAmount(eff.amount);
  return false;
}

function maxOpponentHandCount(view: PlayerView): number {
  let max = 0;
  for (const pid of opponentsOfView(view)) {
    const hc = view.players[pid]?.handCount ?? 0;
    if (hc > max) max = hc;
  }
  return max;
}

function cardMatchesDiscardEffectFilter(
  deps: BotDeps,
  cardId: string,
  ability: AbilitySpec,
  eff: EffectSpec,
): boolean {
  const meta = cardOf(deps, cardId);
  if (!meta) return false;
  if (eff.op === 'return_from_discard' && eff.filter) {
    const f = eff.filter;
    if (f.type && meta.type !== f.type) return false;
    if (f.landType && meta.landType !== f.landType) return false;
    if (f.cost !== undefined && meta.cost !== f.cost) return false;
  }
  if (eff.op === 'play_from_discard' && eff.match) {
    const m = eff.match;
    if (m.type && meta.type !== m.type) return false;
    if (m.maxCost !== undefined && meta.cost > m.maxCost) return false;
    if (m.cardIds && !m.cardIds.includes(cardId)) return false;
  }
  if (ability.targets) {
    for (const ask of ability.targets) {
      if (ask.kind !== 'own_discard_card' && ask.kind !== 'any_discard_card') continue;
      if (!isDiscardCardPassable(deps, cardId, ask.filter)) return false;
    }
  }
  return true;
}

function hasMatchingDiscardTarget(
  view: PlayerView,
  deps: BotDeps,
  ability: AbilitySpec,
  eff: EffectSpec,
): boolean {
  const me = view.players[view.me]!;
  if (me.discard.length === 0) {
    if (eff.op === 'play_from_discard' && eff.from === 'any') {
      return opponentsOfView(view).some((pid) =>
        view.players[pid]!.discard.some((d) => cardMatchesDiscardEffectFilter(deps, d.cardId, ability, eff)),
      );
    }
    return false;
  }
  if (me.discard.some((d) => cardMatchesDiscardEffectFilter(deps, d.cardId, ability, eff))) return true;
  if (eff.op === 'play_from_discard' && eff.from === 'any') {
    return opponentsOfView(view).some((pid) =>
      view.players[pid]!.discard.some((d) => cardMatchesDiscardEffectFilter(deps, d.cardId, ability, eff)),
    );
  }
  return false;
}

function discardContainsLoopPiece(view: PlayerView, deps: BotDeps, ability: AbilitySpec, eff: EffectSpec): boolean {
  const me = view.players[view.me]!;
  const maxOppHand = maxOpponentHandCount(view);
  return me.discard.some((d) => {
    if (!cardMatchesDiscardEffectFilter(deps, d.cardId, ability, eff)) return false;
    const meta = cardOf(deps, d.cardId);
    if (!meta) return false;
    if (meta.cost === 0) return true;
    for (const ab of meta.abilities ?? []) {
      for (const e of allEffectsOf(ab)) {
        if (e.op === 'gain_actions') return true;
        if (e.op === 'opponent_discards' && maxOppHand > 0) return true;
        if (e.op === 'return_from_discard' || e.op === 'play_from_discard') return true;
      }
    }
    return false;
  });
}

function scoreDiscardTarget(
  view: PlayerView,
  deps: BotDeps,
  cardId: string,
  isPlayFromDiscard: boolean,
): number {
  const meta = cardOf(deps, cardId);
  if (!meta) return 0;
  const me = view.players[view.me]!;
  const maxOppHand = maxOpponentHandCount(view);
  const wScale = deps.learnedWeightScale ?? 1;
  let score =
    meta.cost * 3 +
    (meta.attack ?? 0) +
    (meta.defense ?? 0) +
    (wScale > 0
      ? (learnedCardPlayValue(cardId) * 0.6 + learnedHeroCardSynergy(me.heroId, cardId) * 0.5) * wScale
      : 0);

  const reqLands = meta.cost === 0
    ? 0
    : (meta.landType === 'rainbow' ? meta.cost : Math.max(deps.config.landRequirementPerCard, meta.cost));
  const playableNow =
    isPlayFromDiscard ||
    (meta.cost <= me.actions && (view.anyLand || landRequirementMet(view, deps, meta.landType, reqLands)));
  if (playableNow) score += 14;
  if (meta.cost === 0) score += 10;

  let hasGainActions = false;
  let hasRecursion = false;
  let hasOppDiscard = false;
  let hasDraw = false;
  let hasDestroySelfDiscardPayoff = false;

  for (const ab of meta.abilities ?? []) {
    const abEffs = allEffectsOf(ab);
    for (const e of abEffs) {
      if (e.op === 'gain_actions') hasGainActions = true;
      if (e.op === 'return_from_discard' || e.op === 'play_from_discard') hasRecursion = true;
      if (e.op === 'opponent_discards' && maxOppHand > 0) {
        hasOppDiscard = true;
        if (ab.additionalCost?.destroySelf && me.discard.length >= 5) {
          hasDestroySelfDiscardPayoff = true;
        }
      }
      if (e.op === 'draw_cards') hasDraw = true;
    }
  }

  if (hasGainActions) score += 16;
  if (hasRecursion) score += 14;
  if (hasOppDiscard) score += 14;
  if (hasDraw) score += 10;
  if (hasDestroySelfDiscardPayoff) score += 10;
  return score;
}

function isDiscardCardPassable(
  deps: BotDeps,
  cardId: string,
  filter: TargetAsk['filter'],
): boolean {
  if (!filter) return true;
  const meta = cardOf(deps, cardId);
  if (!meta) return false;
  if (filter.landType && meta.landType !== filter.landType) return false;
  if (filter.cardType && meta.type !== filter.cardType) return false;
  if (filter.minCost !== undefined && meta.cost < filter.minCost) return false;
  if (filter.maxCost !== undefined && meta.cost > filter.maxCost) return false;
  if (filter.exactCost !== undefined && meta.cost !== filter.exactCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(cardId)) return false;
  if (filter.nameContains) {
    const lower = meta.name.toLowerCase();
    const pats = filter.nameContains.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (pats.length > 0 && !pats.some((pat) => lower.includes(pat))) return false;
  }
  return true;
}

function cardPassesAskFilter(
  view: PlayerView,
  deps: BotDeps,
  pid: string,
  zone: number,
  card: CardView,
  filter: TargetAsk['filter'],
): boolean {
  if (pid !== view.me && card.protected) return false;
  if (!filter) return true;
  if (filter.ready && card.flipped) return false;
  if (filter.flipped === true && !card.flipped) return false;
  if (filter.undamaged === true && card.damage > 0) return false;
  if (filter.excludeIds && filter.excludeIds.includes(card.instanceId)) return false;
  if (filter.controller === 'own' && pid !== view.me) return false;
  if (filter.controller === 'opponent' && pid === view.me) return false;
  if (filter.controller === 'not_own' && pid === view.me) return false;
  if (filter.maxDefense !== undefined) {
    const effDef = (card as CardView & { effDefense?: number }).effDefense;
    if (effDef !== undefined && effDef > filter.maxDefense) return false;
  }
  if (filter.enteredThisTurn) {
    const entered = (card as CardView & { enteredThisTurn?: boolean; playedTurn?: number | null });
    if (!entered.enteredThisTurn && entered.playedTurn !== view.turn) return false;
  }
  const meta = cardOf(deps, card.cardId);
  // Domain checks card.landType (and counts_as modifiers), NOT the underlying land tile.
  if (filter.landType && meta?.landType !== filter.landType) return false;
  if (filter.zoneLandType && view.players[pid]?.lands[zone]?.type !== filter.zoneLandType) return false;
  if (filter.zoneToken && (view.players[pid]?.lands[zone]?.iceTokens ?? 0) <= 0) return false;
  if (filter.zoneFlipped && !view.players[pid]?.lands[zone]?.flipped) return false;
  if (filter.zoneBuilding && zoneBuildings(view.players[pid]!.zones[zone]!).length === 0) return false;
  if (filter.cardType && meta?.type !== filter.cardType) return false;
  if (filter.minCost !== undefined && (meta?.cost ?? -1) < filter.minCost) return false;
  if (filter.maxCost !== undefined && (meta?.cost ?? 99) > filter.maxCost) return false;
  if (filter.exactCost !== undefined && (meta?.cost ?? -1) !== filter.exactCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(card.cardId)) return false;
  if (filter.nameContains && meta) {
    const lower = meta.name.toLowerCase();
    const pats = filter.nameContains.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (pats.length > 0 && !pats.some((pat) => lower.includes(pat))) return false;
  }
  return true;
}

/** Check visible opponent auras like Cloud Tower that shield adjacent creatures from opponent targeting. */
function isVisiblyProtectedFrom(
  view: PlayerView,
  deps: BotDeps,
  targetPid: string,
  targetZone: number,
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
): boolean {
  if (targetPid === view.me) return false;
  const targetPlayer = view.players[targetPid];
  if (!targetPlayer) return false;
  if (targetPlayer.zones[targetZone]?.creature?.protected) return true;
  if (abilityKind !== 'spell' && abilityKind !== 'creature') return false;
  for (const adj of [targetZone - 1, targetZone + 1]) {
    if (adj < 0 || adj >= targetPlayer.zones.length) continue;
    for (const b of zoneBuildings(targetPlayer.zones[adj]!)) {
      const meta = cardOf(deps, b.cardId);
      const suppressed = meta?.abilities?.some(
        (ab) =>
          ab.kind === 'passive' &&
          !ab.trigger &&
          ab.effect &&
          !Array.isArray(ab.effect) &&
          ab.effect.op === 'suppress' &&
          (ab.effect.spells || ab.effect.creatureAbilities),
      );
      if (suppressed) return true;
    }
  }
  return false;
}

function findCreatureInView(
  view: PlayerView,
  instanceId: string,
): { pid: string; zone: number; card: CardView } | null {
  for (const pid of view.order) {
    const zones = view.players[pid]!.zones;
    for (let z = 0; z < zones.length; z++) {
      const c = zones[z]!.creature;
      if (c && c.instanceId === instanceId) return { pid, zone: z, card: c };
    }
  }
  return null;
}

function findCardLocationInView(
  view: PlayerView,
  instanceId: string,
): { pid: string; zone: number | null; card: CardView } | null {
  for (const pid of view.order) {
    const p = view.players[pid]!;
    for (let z = 0; z < p.zones.length; z++) {
      const c = p.zones[z]!.creature;
      if (c && c.instanceId === instanceId) return { pid, zone: z, card: c };
      for (const b of zoneBuildings(p.zones[z]!)) {
        if (b.instanceId === instanceId) return { pid, zone: z, card: b };
      }
    }
    if (p.companion?.instanceId === instanceId) {
      return { pid, zone: null, card: p.companion };
    }
  }
  return null;
}

function boardThreatOf(view: PlayerView, pid: string): number {
  const p = view.players[pid];
  if (!p || p.eliminated) return 0;
  let total = 0;
  for (const z of p.zones) {
    if (z.creature) {
      const remDef = Math.max(1, z.creature.effDefense - z.creature.damage);
      total += z.creature.effAttack * 2 + remDef;
    }
  }
  return total;
}

function rankOpponents(
  view: PlayerView,
  reason: 'damage' | 'discard' | 'mill' | 'board',
): string[] {
  const opponents = opponentsOfView(view);
  return [...opponents].sort((a, b) => {
    const pa = view.players[a]!;
    const pb = view.players[b]!;
    if (reason === 'discard') {
      if (pb.handCount !== pa.handCount) return pb.handCount - pa.handCount;
    } else if (reason === 'mill') {
      const da = pa.deckCount > 0 ? pa.deckCount : 999;
      const db = pb.deckCount > 0 ? pb.deckCount : 999;
      if (da !== db) return da - db;
    } else if (reason === 'damage') {
      if (pa.lives !== pb.lives) return pa.lives - pb.lives;
    }
    return boardThreatOf(view, pb.id) - boardThreatOf(view, pa.id);
  });
}

function scoreCreatureTarget(
  view: PlayerView,
  deps: BotDeps,
  pid: string,
  zone: number,
  card: CardView,
  beneficial: boolean,
  ability: AbilitySpec | undefined,
): number {
  const isMine = pid === view.me || (view.players[view.me]?.teamId !== null && view.players[pid]?.teamId === view.players[view.me]?.teamId);
  const remDef = Math.max(0, card.effDefense - card.damage);
  const effs = allEffectsOf(ability);
  const hasHeal = effs.some((e) => e.op === 'heal') || ability?.mechanic === 'buffed_potion_heal_and_draw';
  const hasUnflip = effs.some((e) => e.op === 'unflip' || e.op === 'ready_creature');
  const oppFacing = opponentZoneForView(view, pid, zone);
  const facingMine = oppFacing?.player === view.me;
  const oppCreature = oppFacing ? view.players[oppFacing.player]?.zones[oppFacing.zone]?.creature : null;

  if (ability?.mechanic === 'hunson_sacrifice_burn') {
    if (!isMine) return -1000;
    const deathBonus = creatureHasOnDeathPayoff(deps, card.cardId) ? 40 : 0;
    const ownLand = view.players[pid]?.lands[zone]?.type ?? null;
    const keepValue =
      card.effAttack * 3 +
      remDef +
      creatureAttackMultiplierBonus(view, deps, pid, zone, card) +
      creaturePassiveThreat(deps, card.cardId, ownLand, true);
    return deathBonus + (card.flipped ? 12 : 0) - keepValue;
  }

  if (beneficial) {
    if (!isMine) return -1000;
    if (hasHeal && card.damage === 0 && effs.every((e) => e.op === 'heal')) return -100;
    if (hasUnflip && !card.flipped && effs.every((e) => e.op === 'unflip' || e.op === 'ready_creature')) return -100;
    let score = card.effAttack * 2 + remDef + (hasHeal ? card.damage * 4 : 0);
    const hasPositiveThisTurnAtkBuff = effs.some(
      (e) =>
        e.op === 'stat_buff' &&
        e.stat === 'attack' &&
        e.duration === 'this_turn' &&
        (typeof e.amount !== 'number' || e.amount > 0),
    );
    if (isAbilityGrantingAttackBuff(ability)) {
      score += creatureAttackMultiplierBonus(view, deps, pid, zone, card);
      if (!oppCreature) score += 12;
      if (hasPositiveThisTurnAtkBuff && card.flipped) score -= 120;
    }
    if (hasUnflip && card.flipped) score += 25;
    if (!card.flipped) score += 4;
    return score;
  }

  if (isMine) return -1000;
  const wScale = deps.learnedWeightScale ?? 1;
  let score = card.effAttack * 3 + remDef;
  score += creaturePassiveThreat(deps, card.cardId, view.players[pid]?.lands[zone]?.type ?? null, false);
  if (wScale > 0) score += Math.max(0, learnedBoardThreat(card.cardId)) * 0.6 * wScale;
  if (facingMine) score += 10;
  if (remDef <= 2) score += 6;
  if (card.damage > 0) score += 3;
  const burns = cardBurnTokens(card);
  if (burns > 0 && laneHasEnemyLeaveBurnBuilding(view, deps, pid, zone)) {
    score += 18;
  }
  if (isAbilityApplyingBurn(ability)) {
    if (remDef >= 3) score += 8;
    if (burns === 0) score += 4;
  }
  return score;
}

function inferZoneFromCollected(view: PlayerView, collected: TargetChoice[]): number | null {
  for (const c of collected) {
    if (c.kind === 'landscape') return c.zone;
    if (c.kind === 'creature') {
      const loc = findCreatureInView(view, c.instanceId);
      if (loc) return loc.zone;
    }
  }
  return null;
}

function buildDamageDistributionChoice(
  view: PlayerView,
  dd: NonNullable<PlayerView['pending']>['damageDistribution'],
): TargetChoice | null {
  if (!dd || dd.targetIds.length === 0) return null;
  const targets = dd.targetIds.map((id) => {
    const loc = findCardLocationInView(view, id);
    const card = loc?.card;
    const damage = card?.damage ?? 0;
    const effDef = card?.effDefense ?? 1;
    const effAtk = card?.effAttack ?? 0;
    const isMine = loc?.pid === view.me;
    return { id, damage, effDef, effAtk, isMine };
  });

  if (dd.mode === 'reassign') {
    const total = targets.reduce((s, t) => s + t.damage, 0);
    const values = new Array<number>(targets.length).fill(0);
    // Pile damage onto lowest-value / highest-cap targets so strong attackers survive healthy.
    const order = targets
      .map((t, idx) => ({ idx, priority: t.effAtk * 3 + t.effDef, cap: dd.allowLethal ? total : Math.max(0, t.effDef - 1) }))
      .sort((a, b) => a.priority - b.priority);
    let rem = total;
    for (const entry of order) {
      if (rem <= 0) break;
      const put = Math.min(rem, entry.cap);
      values[entry.idx] = put;
      rem -= put;
    }
    return { kind: 'amounts', values };
  }

  // mode === 'add'
  const totalToAdd = dd.totalToAdd ?? 0;
  const values = targets.map((t) => t.damage);
  const order = targets
    .map((t, idx) => ({
      idx,
      // Prefer damaging enemies first (if any), else lowest-value own creatures
      enemyBias: t.isMine ? 0 : 1000,
      priority: t.effAtk * 2 + t.effDef,
      cap: dd.allowLethal ? t.damage + totalToAdd : Math.max(t.damage, t.effDef - 1),
    }))
    .sort((a, b) => (b.enemyBias - a.enemyBias) || (a.priority - b.priority));

  let rem = totalToAdd;
  for (const entry of order) {
    if (rem <= 0) break;
    const room = Math.max(0, entry.cap - values[entry.idx]!);
    const add = Math.min(rem, room);
    values[entry.idx]! += add;
    rem -= add;
  }
  return { kind: 'amounts', values };
}

function handCardDiscardValue(view: PlayerView, deps: BotDeps, card: HandCardView): number {
  const meta = cardOf(deps, card.cardId);
  if (!meta) return 0;
  const effCost = card.effectiveCost ?? meta.cost;
  const me = view.players[view.me]!;
  const canPay = effCost <= me.actions;
  const landsOk = view.anyLand || effCost === 0 || landRequirementMet(view, deps, meta.landType, effCost);
  const wScale = deps.learnedWeightScale ?? 1;
  let score = (meta.attack ?? 0) + (meta.defense ?? 0) + effCost * 5;
  if (wScale > 0) score += learnedCardPlayValue(card.cardId) * 0.5 * wScale;
  if (meta.type === 'creature') score += 8;
  if (canPay && landsOk) score += 12;
  return score;
}

function chooseOptionForAsk(
  view: PlayerView,
  deps: BotDeps,
  ask: TargetAsk,
  ability: AbilitySpec | undefined,
): TargetChoice {
  const options = ask.options ?? ['corn'];
  const me = view.players[view.me]!;

  if (options.includes('discard') && options.includes('destroy')) {
    if (view.myHand.length >= 3) return { kind: 'option', option: 'discard' };
    return { kind: 'option', option: 'destroy' };
  }

  if (options.includes('skip')) {
    for (const preferred of ['both', 'opponent', 'move', 'flip', 'own']) {
      if (options.includes(preferred)) return { kind: 'option', option: preferred };
    }
    return { kind: 'option', option: 'skip' };
  }

  // Land type choice (Chameleon, Creamocracy, Freedom Stack, Musical Chairs)
  if (ability?.mechanic === 'swap_lands_reserves') {
    const usedTypes = new Set<string>();
    for (const pid of aliveOrderOfView(view)) {
      for (const l of view.players[pid]!.lands) {
        usedTypes.add(l.type);
      }
    }
    const available = options.filter((o) => o !== 'rainbow' && !usedTypes.has(o));
    const pool = available.length > 0 ? available : options.filter((o) => o !== 'rainbow');
    if (pool.length > 0) {
      const handCounts = new Map<string, number>();
      for (const h of view.myHand) {
        const lt = cardOf(deps, h.cardId)?.landType;
        if (lt) handCounts.set(lt, (handCounts.get(lt) ?? 0) + 1);
      }
      const best = [...pool].sort((a, b) => (handCounts.get(b) ?? 0) - (handCounts.get(a) ?? 0))[0]!;
      return { kind: 'option', option: best };
    }
  }

  if (ability?.mechanic === 'creamocracy_damage') {
    let bestOpt = options[0]!;
    let bestScore = -999;
    for (const opt of options) {
      let score = 0;
      for (const pid of aliveOrderOfView(view)) {
        const p = view.players[pid]!;
        const sign = pid === view.me ? 1 : -1;
        for (let z = 0; z < p.zones.length; z++) {
          if (!p.zones[z]!.creature) continue;
          if (p.lands[z]?.type === opt) score += sign * 3;
          else score -= sign * 2;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestOpt = opt;
      }
    }
    return { kind: 'option', option: bestOpt };
  }

  // Prefer the most common land type in our hand or on our lands
  const counts = new Map<string, number>();
  for (const h of view.myHand) {
    const lt = cardOf(deps, h.cardId)?.landType;
    if (lt && options.includes(lt)) counts.set(lt, (counts.get(lt) ?? 0) + 2);
  }
  for (const l of me.lands) {
    if (options.includes(l.type)) counts.set(l.type, (counts.get(l.type) ?? 0) + 1);
  }
  const sorted = [...options].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  return { kind: 'option', option: sorted[0] ?? 'corn' };
}

function pickTargetCandidatesForAsk(
  view: PlayerView,
  deps: BotDeps,
  ask: TargetAsk,
  sourceZone: number | null,
  ability: AbilitySpec | undefined,
  collected: TargetChoice[],
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
): TargetChoice[] {
  const me = view.players[view.me]!;
  const beneficial = isBeneficialAbility(ability);
  const effs = allEffectsOf(ability);
  const effectiveZone = sourceZone ?? inferZoneFromCollected(view, collected);
  const pickedIds = new Set(
    collected
      .filter((c): c is Extract<TargetChoice, { kind: 'creature' | 'card' }> => c.kind === 'creature' || c.kind === 'card')
      .map((c) => c.instanceId),
  );
  const pickedLandscapes = new Set(
    collected
      .filter((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape')
      .map((c) => `${c.player}:${c.zone}`),
  );

  if (ask.kind === 'damage_distribution') {
    const ddChoice = buildDamageDistributionChoice(view, view.pending?.damageDistribution);
    return ddChoice ? [ddChoice] : [];
  }

  if (ask.kind === 'any_player') {
    const hasDraw = effs.some((e) => e.op === 'draw_cards');
    const isMillOrDiscard =
      effs.some((e) => e.op === 'opponent_discards' || e.op === 'discard_top_deck') ||
      ability?.mechanic === 'rock_mermaid_mill_player' ||
      ability?.mechanic === 'chronos_drake_mill_creatures' ||
      ability?.mechanic === 'magic_wand_discard_play_spell' ||
      ability?.mechanic === 'unicorn_chaos_bottom_mill';
    const isOtherOnly =
      Boolean(ask.filter?.excludeSelf) ||
      ability?.mechanic === 'each_draw_creature_of_type' ||
      ability?.mechanic === 'twins_compare_top_deck' ||
      ability?.mechanic === 'charlie_bike_for_two';

    if (!isOtherOnly && !isMillOrDiscard && beneficial) {
      if (!hasDraw || me.deckCount > 2) {
        return [{ kind: 'player', playerId: view.me }];
      }
    }
    const reason = isMillOrDiscard
      ? (effs.some((e) => e.op === 'opponent_discards') || ability?.mechanic === 'magic_wand_discard_play_spell' ? 'discard' : 'mill')
      : 'damage';
    const ranked = rankOpponents(view, reason);
    const out: TargetChoice[] = ranked.map((playerId) => ({ kind: 'player', playerId }));
    if (!isOtherOnly) out.push({ kind: 'player', playerId: view.me });
    return out;
  }

  if (ask.kind === 'opponent_player') {
    const isDiscard =
      effs.some((e) => e.op === 'opponent_discards') ||
      ability?.mechanic === 'magic_wand_discard_play_spell' ||
      ability?.mechanic === 'discard_cost0_or_reveal_hand' ||
      ability?.mechanic === 'discard_then_damage';
    const isMill =
      !isDiscard &&
      (effs.some((e) => e.op === 'discard_top_deck') ||
        ability?.mechanic === 'rock_mermaid_mill_player' ||
        ability?.mechanic === 'chronos_drake_mill_creatures' ||
        ability?.mechanic === 'unicorn_chaos_bottom_mill');
    const reason = isDiscard ? 'discard' : isMill ? 'mill' : 'damage';
    return rankOpponents(view, reason).map((playerId) => ({ kind: 'player', playerId }));
  }

  if ((ask.kind as string) === 'creature_or_player') {
    const out: Array<{ score: number; choice: TargetChoice }> = [];
    for (const pid of opponentsOfView(view)) {
      const p = view.players[pid]!;
      out.push({ score: Math.max(5, 30 - p.lives), choice: { kind: 'player', playerId: pid } });
      for (let z = 0; z < p.zones.length; z++) {
        const c = p.zones[z]!.creature;
        if (
          c &&
          !pickedIds.has(c.instanceId) &&
          cardPassesAskFilter(view, deps, pid, z, c, ask.filter) &&
          !isVisiblyProtectedFrom(view, deps, pid, z, abilityKind)
        ) {
          out.push({
            score: scoreCreatureTarget(view, deps, pid, z, c, beneficial, ability),
            choice: { kind: 'creature', instanceId: c.instanceId },
          });
        }
      }
    }
    return out.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'lane_creature' || ask.kind === 'lane_opponent_creature') {
    const zonesToCheck = effectiveZone !== null ? [effectiveZone] : [0, 1, 2, 3];
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    const seen = new Set<string>();
    for (const z of zonesToCheck) {
      const opp = opponentZoneForView(view, view.me, z);
      const oppC = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : undefined;
      if (
        opp &&
        oppC &&
        !pickedIds.has(oppC.instanceId) &&
        !seen.has(oppC.instanceId) &&
        cardPassesAskFilter(view, deps, opp.player, opp.zone, oppC, ask.filter) &&
        !isVisiblyProtectedFrom(view, deps, opp.player, opp.zone, abilityKind)
      ) {
        seen.add(oppC.instanceId);
        candidates.push({
          score: 1000 + scoreCreatureTarget(view, deps, opp.player, opp.zone, oppC, beneficial, ability),
          choice: { kind: 'creature', instanceId: oppC.instanceId },
        });
      }
      if (ask.kind === 'lane_creature') {
        const c = me.zones[z]?.creature;
        if (c && !pickedIds.has(c.instanceId) && !seen.has(c.instanceId) && cardPassesAskFilter(view, deps, view.me, z, c, ask.filter)) {
          seen.add(c.instanceId);
          candidates.push({
            score: 500 + scoreCreatureTarget(view, deps, view.me, z, c, beneficial, ability),
            choice: { kind: 'creature', instanceId: c.instanceId },
          });
        }
      }
      // Secondary fallback for unmerged same-index lane checks
      for (const pid of opponentsOfView(view)) {
        const c = view.players[pid]!.zones[z]?.creature;
        if (
          c &&
          !pickedIds.has(c.instanceId) &&
          !seen.has(c.instanceId) &&
          cardPassesAskFilter(view, deps, pid, z, c, ask.filter) &&
          !isVisiblyProtectedFrom(view, deps, pid, z, abilityKind)
        ) {
          seen.add(c.instanceId);
          candidates.push({
            score: scoreCreatureTarget(view, deps, pid, z, c, beneficial, ability),
            choice: { kind: 'creature', instanceId: c.instanceId },
          });
        }
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'adjacent_creature' || ask.kind === 'adjacent_any_creature') {
    const baseZones = effectiveZone !== null ? [effectiveZone] : [0, 1, 2, 3];
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    for (const base of baseZones) {
      const adj = [base - 1, base + 1].filter((z) => z >= 0 && z < me.zones.length);
      for (const z of adj) {
        const c = me.zones[z]!.creature;
        if (c && !pickedIds.has(c.instanceId) && cardPassesAskFilter(view, deps, view.me, z, c, ask.filter)) {
          candidates.push({
            score: scoreCreatureTarget(view, deps, view.me, z, c, beneficial, ability),
            choice: { kind: 'creature', instanceId: c.instanceId },
          });
        }
        if (ask.kind === 'adjacent_any_creature') {
          const opp = opponentZoneForView(view, view.me, z);
          const oppC = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : undefined;
          if (
            opp &&
            oppC &&
            !pickedIds.has(oppC.instanceId) &&
            cardPassesAskFilter(view, deps, opp.player, opp.zone, oppC, ask.filter) &&
            !isVisiblyProtectedFrom(view, deps, opp.player, opp.zone, abilityKind)
          ) {
            candidates.push({
              score: scoreCreatureTarget(view, deps, opp.player, opp.zone, oppC, beneficial, ability),
              choice: { kind: 'creature', instanceId: oppC.instanceId },
            });
          }
        }
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'any_creature' || ask.kind === 'opponent_creature' || ask.kind === 'own_creature') {
    const scanPlayers =
      ask.kind === 'own_creature'
        ? [view.me]
        : ask.kind === 'opponent_creature'
          ? opponentsOfView(view)
          : beneficial
            ? [view.me, ...opponentsOfView(view)]
            : [...opponentsOfView(view), view.me];

    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    for (const pid of scanPlayers) {
      const zones = view.players[pid]!.zones;
      for (let z = 0; z < zones.length; z++) {
        const c = zones[z]!.creature;
        if (!c || pickedIds.has(c.instanceId)) continue;
        if (!cardPassesAskFilter(view, deps, pid, z, c, ask.filter)) continue;
        if (pid !== view.me && isVisiblyProtectedFrom(view, deps, pid, z, abilityKind)) continue;
        const score = scoreCreatureTarget(view, deps, pid, z, c, beneficial, ability);
        candidates.push({ score, choice: { kind: 'creature', instanceId: c.instanceId } });
      }
    }
    // Never target own creatures with harmful effects unless no opponent exists and it's mandatory
    const sorted = candidates.sort((a, b) => b.score - a.score);
    if (ask.kind === 'any_creature' && !beneficial && ability?.mechanic !== 'hunson_sacrifice_burn') {
      const onlyEnemy = sorted.filter((x) => x.score > -500);
      if (onlyEnemy.length > 0) return onlyEnemy.map((x) => x.choice);
    }
    if (ask.kind === 'any_creature' && beneficial) {
      const onlyAlly = sorted.filter((x) => x.score > -500);
      if (onlyAlly.length > 0) return onlyAlly.map((x) => x.choice);
    }
    return sorted.map((x) => x.choice);
  }

  if (ask.kind === 'lane_building') {
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    const allowedZones = effectiveZone !== null ? [effectiveZone] : [0, 1, 2, 3];
    for (const z of allowedZones) {
      if (z < 0 || z >= me.zones.length) continue;
      for (const b of zoneBuildings(me.zones[z]!)) {
        if (pickedIds.has(b.instanceId)) continue;
        if (!cardPassesAskFilter(view, deps, view.me, z, b, ask.filter)) continue;
        const cost = cardOf(deps, b.cardId)?.cost ?? 0;
        candidates.push({ score: beneficial ? 20 + cost : -100, choice: { kind: 'creature', instanceId: b.instanceId } });
      }
      const opp = opponentZoneForView(view, view.me, z);
      const oppZone = opp ? view.players[opp.player]?.zones[opp.zone] : undefined;
      if (opp && oppZone) {
        for (const b of zoneBuildings(oppZone)) {
          if (pickedIds.has(b.instanceId)) continue;
          if (!cardPassesAskFilter(view, deps, opp.player, opp.zone, b, ask.filter)) continue;
          const cost = cardOf(deps, b.cardId)?.cost ?? 0;
          candidates.push({ score: beneficial ? -100 : 20 + cost, choice: { kind: 'creature', instanceId: b.instanceId } });
        }
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'own_building' || ask.kind === 'opponent_building' || ask.kind === 'any_building') {
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    const scanPlayers =
      ask.kind === 'own_building'
        ? [view.me]
        : ask.kind === 'opponent_building'
          ? opponentsOfView(view)
          : beneficial
            ? [view.me, ...opponentsOfView(view)]
            : [...opponentsOfView(view), view.me];
    for (const pid of scanPlayers) {
      const zones = view.players[pid]!.zones;
      for (let z = 0; z < zones.length; z++) {
        for (const b of zoneBuildings(zones[z]!)) {
          if (pickedIds.has(b.instanceId)) continue;
          if (!cardPassesAskFilter(view, deps, pid, z, b, ask.filter)) continue;
          const cost = cardOf(deps, b.cardId)?.cost ?? 0;
          const isMine = pid === view.me;
          const score = beneficial ? (isMine ? 20 + cost : -100) : (isMine ? -100 : 20 + cost);
          candidates.push({ score, choice: { kind: 'creature', instanceId: b.instanceId } });
        }
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'own_landscape') {
    const isSummon =
      effs.some((e) => SUMMON_LANDSCAPE_OPS.has(e.op)) ||
      (ability?.mechanic ? SUMMON_LANDSCAPE_MECHANICS.has(ability.mechanic) : false);
    const flipDown = effs.some((e) => e.op === 'flip_land' && e.down) || ability?.mechanic === 'death_flip_land_burn';
    const flipUp = effs.some((e) => e.op === 'flip_land' && !e.down);
    const unfreeze = effs.some((e) => e.op === 'freeze_land' && !e.frozen);
    const removeToken = effs.some((e) => e.op === 'remove_token');
    const handDemand = flipDown ? handDemandByLand(view, deps) : new Map<string, number>();
    const openCounts = flipDown ? unflippedLandCounts(view) : new Map<string, number>();
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    for (let z = 0; z < me.lands.length; z++) {
      const land = me.lands[z]!;
      if (ask.filter?.landType && land.type !== ask.filter.landType) continue;
      if (ask.filter?.ready && land.flipped) continue;
      if (ask.filter?.flipped === true && !land.flipped) continue;
      if (ask.filter?.zoneToken && land.iceTokens <= 0) continue;
      if (ask.filter?.empty && me.zones[z]!.creature) continue;
      if (ask.filter?.noBuilding && zoneBuildings(me.zones[z]!).length > 0) continue;
      if (pickedLandscapes.has(`${view.me}:${z}`)) continue;
      let score = 0;
      if (isSummon) {
        if (me.zones[z]!.creature === null) score += 20;
        else if (me.zones[z]!.creature!.flipped) score -= 50;
        if (!land.frozen) score += 10;
      } else if (flipDown) {
        if (land.flipped) {
          score -= 40;
        } else {
          score += 15;
          const demand = handDemand.get(land.type) ?? 0;
          const open = openCounts.get(land.type) ?? 0;
          if (demand === 0) score += 20;
          else if (open > demand) score += 8;
          else if (open <= 1) score -= 18;
          else score -= 6;
        }
        if (me.zones[z]!.creature === null) score += 5;
      } else if (flipUp) {
        score += land.flipped ? 20 : -10;
      } else if (unfreeze) {
        score += land.frozen ? 20 : -10;
      } else if (removeToken) {
        score += land.iceTokens > 0 ? 20 : -10;
      }
      candidates.push({ score, choice: { kind: 'landscape', player: view.me, zone: z } });
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if ((ask.kind as string) === 'lane_landscape') {
    const zonesToCheck = effectiveZone !== null ? [effectiveZone] : [0, 1, 2, 3];
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    for (const z of zonesToCheck) {
      const ownLand = me.lands[z];
      if (
        ownLand &&
        (!ask.filter?.landType || ownLand.type === ask.filter.landType) &&
        (!ask.filter?.ready || !ownLand.flipped) &&
        (!ask.filter?.flipped || ownLand.flipped)
      ) {
        candidates.push({
          score: beneficial ? 20 : 5,
          choice: { kind: 'landscape', player: view.me, zone: z },
        });
      }
      const opp = opponentZoneForView(view, view.me, z);
      const oppLand = opp ? view.players[opp.player]?.lands[opp.zone] : undefined;
      if (
        opp &&
        oppLand &&
        (!ask.filter?.landType || oppLand.type === ask.filter.landType) &&
        (!ask.filter?.ready || !oppLand.flipped) &&
        (!ask.filter?.flipped || oppLand.flipped)
      ) {
        candidates.push({
          score: beneficial ? 0 : 25,
          choice: { kind: 'landscape', player: opp.player, zone: opp.zone },
        });
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'landscape') {
    const isSummon =
      effs.some((e) => SUMMON_LANDSCAPE_OPS.has(e.op)) ||
      (ability?.mechanic ? SUMMON_LANDSCAPE_MECHANICS.has(ability.mechanic) : false);
    const isHostile =
      effs.some((e) => e.op === 'freeze_land' && e.frozen !== false) ||
      effs.some((e) => e.op === 'flip_land' && e.down) ||
      (ability?.mechanic ? HOSTILE_LANDSCAPE_MECHANICS.has(ability.mechanic) : false);

    if (isSummon && ability?.mechanic !== 'portal_nowhere_shift_opponent') {
      const ownCandidates: Array<{ score: number; choice: TargetChoice }> = [];
      for (let z = 0; z < me.lands.length; z++) {
        const land = me.lands[z]!;
        if (ask.filter?.landType && land.type !== ask.filter.landType) continue;
        if (ask.filter?.ready && land.flipped) continue;
        if (ask.filter?.flipped === true && !land.flipped) continue;
        if (ask.filter?.empty && me.zones[z]!.creature) continue;
      if (ask.filter?.noBuilding && zoneBuildings(me.zones[z]!).length > 0) continue;
        if (pickedLandscapes.has(`${view.me}:${z}`)) continue;
        let score = 0;
        if (me.zones[z]!.creature === null) score += 30;
        else if (!me.zones[z]!.creature!.flipped) score += 5;
        else score -= 50;
        if (!land.frozen) score += 15;
        ownCandidates.push({ score, choice: { kind: 'landscape', player: view.me, zone: z } });
      }
      return ownCandidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
    }

    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    const scanPlayers = isHostile ? opponentsOfView(view) : [...opponentsOfView(view), view.me];
    for (const pid of scanPlayers) {
      const p = view.players[pid]!;
      for (let z = 0; z < p.lands.length; z++) {
        const land = p.lands[z]!;
        if (ask.filter?.landType && land.type !== ask.filter.landType) continue;
        if (ask.filter?.ready && land.flipped) continue;
        if (ask.filter?.flipped === true && !land.flipped) continue;
        if (ask.filter?.zoneToken && land.iceTokens <= 0) continue;
        if (ask.filter?.empty && p.zones[z]!.creature) continue;
        if (pickedLandscapes.has(`${pid}:${z}`)) continue;
        let score = pid === view.me ? -20 : 10;
        const c = p.zones[z]!.creature;
        if (c) score += c.effAttack * 2 + (c.effDefense - c.damage);
        if (!land.frozen && (effs.some((e) => e.op === 'freeze_land') || ability?.mechanic?.includes('freeze'))) {
          score += 12;
        }
        if (ability?.mechanic === 'ice_generator_active' && pickedLandscapes.size === 0) {
          score = land.iceTokens > 0 ? 30 + (pid === view.me ? 0 : 10) : -100;
        }
        candidates.push({ score, choice: { kind: 'landscape', player: pid, zone: z } });
      }
    }
    return candidates.sort((a, b) => b.score - a.score).map((x) => x.choice);
  }

  if (ask.kind === 'own_hand_card') {
    const isPlay = effs.some((e) => e.op === 'play_from_hand');
    const matching = view.myHand.filter(
      (c) => !pickedIds.has(c.instanceId) && isDiscardCardPassable(deps, c.cardId, ask.filter),
    );
    const sorted = [...matching].sort((a, b) => {
      const va = handCardDiscardValue(view, deps, a);
      const vb = handCardDiscardValue(view, deps, b);
      return isPlay ? vb - va : va - vb;
    });
    return sorted.map((c) => ({ kind: 'card', instanceId: c.instanceId }));
  }

  if (ask.kind === 'heal_or_damage') {
    const prevCreature = [...collected].reverse().find((c) => c.kind === 'creature');
    if (prevCreature && prevCreature.kind === 'creature') {
      const loc = findCreatureInView(view, prevCreature.instanceId);
      if (loc && loc.pid === view.me) return [{ kind: 'mode', mode: 'heal' }];
      return [{ kind: 'mode', mode: 'damage' }];
    }
    // Check sourceZone own creature if source is own building like Cute Mill
    if (effectiveZone !== null && me.zones[effectiveZone]?.creature) {
      return [{ kind: 'mode', mode: 'heal' }];
    }
    return [{ kind: 'mode', mode: 'damage' }];
  }

  if (ask.kind === 'choose_option') {
    return [chooseOptionForAsk(view, deps, ask, ability)];
  }

  if (ask.kind === 'amount') {
    const min = ask.min ?? 0;
    const max = ask.max ?? 99;
    const hasDestroyOwn = effs.some((e) => e.op === 'destroy_own_n');
    if (hasDestroyOwn) {
      const disposable = me.zones.filter((z) => z.creature && z.creature.effAttack <= 1).length;
      return [{ kind: 'amount', value: Math.max(min, Math.min(max, disposable)) }];
    }
    if (beneficial || ability?.mechanic === 'coop_damage' || !effs.some((e) => e.op === 'deal_damage')) {
      return [{ kind: 'amount', value: max }];
    }
    return [{ kind: 'amount', value: min }];
  }

  if (ask.kind === 'peek_card') {
    const matching = view.myPeek.filter(
      (c) => !pickedIds.has(c.instanceId) && isDiscardCardPassable(deps, c.cardId, ask.filter),
    );
    return matching.map((c) => ({ kind: 'card', instanceId: c.instanceId }));
  }

  if (ask.kind === 'revealed_card') {
    const revealed = (view.revealed[view.me] ?? []).filter(
      (c) => !pickedIds.has(c.instanceId) && isDiscardCardPassable(deps, c.cardId, ask.filter),
    );
    const sorted = [...revealed].sort(
      (a, b) => (cardOf(deps, b.cardId)?.cost ?? 0) - (cardOf(deps, a.cardId)?.cost ?? 0),
    );
    return sorted.map((c) => ({ kind: 'card', instanceId: c.instanceId }));
  }

  if (ask.kind === 'own_discard_card' || ask.kind === 'any_discard_card' || ask.kind === 'visible_card') {
    const isBanish = effs.some((e) => e.op === 'banish_card') || ability?.mechanic === 'starchy_banish_draw';
    const isPlayFromDiscard = effs.some((e) => e.op === 'play_from_discard');
    const opponentPool = opponentsOfView(view).flatMap((pid) =>
      view.players[pid]!.discard.map((d) => ({ pid, card: d })),
    );
    const ownPool = me.discard.map((d) => ({ pid: view.me, card: d }));
    const pool =
      ask.kind === 'own_discard_card'
        ? ownPool
        : isBanish
          ? [...opponentPool, ...ownPool]
          : [...ownPool, ...opponentPool];

    const matchingDiscard = pool
      .filter(
        ({ card }) =>
          !pickedIds.has(card.instanceId) && isDiscardCardPassable(deps, card.cardId, ask.filter),
      )
      .sort((a, b) => {
        if (isBanish) {
          const ca = cardOf(deps, a.card.cardId)?.cost ?? 0;
          const cb = cardOf(deps, b.card.cardId)?.cost ?? 0;
          return cb - ca;
        }
        return (
          scoreDiscardTarget(view, deps, b.card.cardId, isPlayFromDiscard) -
          scoreDiscardTarget(view, deps, a.card.cardId, isPlayFromDiscard)
        );
      });
    const out: TargetChoice[] = matchingDiscard.map(({ card }) => ({
      kind: 'card',
      instanceId: card.instanceId,
    }));

    if (ask.kind === 'visible_card') {
      for (const pid of aliveOrderOfView(view)) {
        const p = view.players[pid]!;
        for (let z = 0; z < p.zones.length; z++) {
          const c = p.zones[z]!.creature;
          if (c && !pickedIds.has(c.instanceId) && cardPassesAskFilter(view, deps, pid, z, c, ask.filter)) {
            out.push({ kind: 'card', instanceId: c.instanceId });
          }
          for (const b of zoneBuildings(p.zones[z]!)) {
            if (!pickedIds.has(b.instanceId) && cardPassesAskFilter(view, deps, pid, z, b, ask.filter)) {
              out.push({ kind: 'card', instanceId: b.instanceId });
            }
          }
        }
        if (p.companion && !pickedIds.has(p.companion.instanceId) && isDiscardCardPassable(deps, p.companion.cardId, ask.filter)) {
          out.push({ kind: 'card', instanceId: p.companion.instanceId });
        }
      }
    }
    return out;
  }

  return [];
}

function buildTargetsList(
  view: PlayerView,
  deps: BotDeps,
  asks: TargetAsk[] | undefined,
  sourceZone: number | null,
  ability: AbilitySpec | undefined,
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
): TargetChoice[] | null {
  if (!asks || asks.length === 0) return [];
  const out: TargetChoice[] = [];
  for (const ask of asks) {
    const candidates = pickTargetCandidatesForAsk(view, deps, ask, sourceZone, ability, out, abilityKind);
    const choice = candidates[0];
    if (!choice) return null;
    out.push(choice);
  }
  return out;
}

function buildTargetVariants(
  view: PlayerView,
  deps: BotDeps,
  asks: TargetAsk[] | undefined,
  sourceZone: number | null,
  ability: AbilitySpec | undefined,
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
  maxVariants = 4,
): TargetChoice[][] {
  if (!asks || asks.length === 0) return [[]];
  if (asks.length === 1) {
    const candidates = pickTargetCandidatesForAsk(view, deps, asks[0]!, sourceZone, ability, [], abilityKind);
    if (candidates.length === 0) return [];
    const seen = new Set<string>();
    const out: TargetChoice[][] = [];
    for (const cand of candidates) {
      const key = targetChoiceKey(cand);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([cand]);
      if (out.length >= maxVariants) break;
    }
    return out;
  }
  const single = buildTargetsList(view, deps, asks, sourceZone, ability, abilityKind);
  return single ? [single] : [];
}

function buildAdditionalCostPicks(
  view: PlayerView,
  deps: BotDeps,
  cost: AdditionalCost | undefined,
  sourceInstanceId?: string,
): TargetChoice[] | null {
  if (!cost) return [];
  const me = view.players[view.me]!;
  const picks: TargetChoice[] = [];
  const usedHand = new Set<string>();

  if (cost.discardFromHand && cost.discardFromHand > 0) {
    // Keep at least 1 other card if possible unless sacrificing for strong effect
    const sortedHand = view.myHand
      .filter((c) => c.instanceId !== sourceInstanceId)
      .sort((a, b) => handCardDiscardValue(view, deps, a) - handCardDiscardValue(view, deps, b));
    if (sortedHand.length < cost.discardFromHand) return null;
    for (let i = 0; i < cost.discardFromHand; i++) {
      const card = sortedHand[i]!;
      usedHand.add(card.instanceId);
      picks.push({ kind: 'card', instanceId: card.instanceId });
    }
  }

  if (cost.discardFromHandName) {
    const needle = cost.discardFromHandName.toLowerCase();
    const match = view.myHand.find(
      (c) =>
        c.instanceId !== sourceInstanceId &&
        !usedHand.has(c.instanceId) &&
        (cardOf(deps, c.cardId)?.name ?? '').toLowerCase().includes(needle),
    );
    if (!match) return null;
    usedHand.add(match.instanceId);
    picks.push({ kind: 'card', instanceId: match.instanceId });
  }

  const orName = (cost as AdditionalCost & { discardFromHandOrName?: { count: number; nameCount: number; name: string } }).discardFromHandOrName;
  if (orName) {
    const needle = orName.name.toLowerCase();
    const nameMatches = view.myHand.filter(
      (c) =>
        c.instanceId !== sourceInstanceId &&
        !usedHand.has(c.instanceId) &&
        (cardOf(deps, c.cardId)?.name ?? '').toLowerCase().includes(needle),
    );
    if (nameMatches.length >= orName.nameCount) {
      for (let i = 0; i < orName.nameCount; i++) {
        usedHand.add(nameMatches[i]!.instanceId);
        picks.push({ kind: 'card', instanceId: nameMatches[i]!.instanceId });
      }
    } else {
      const sortedHand = view.myHand
        .filter((c) => c.instanceId !== sourceInstanceId && !usedHand.has(c.instanceId))
        .sort((a, b) => handCardDiscardValue(view, deps, a) - handCardDiscardValue(view, deps, b));
      if (sortedHand.length < orName.count) return null;
      for (let i = 0; i < orName.count; i++) {
        usedHand.add(sortedHand[i]!.instanceId);
        picks.push({ kind: 'card', instanceId: sortedHand[i]!.instanceId });
      }
    }
  }

  const usedBoard = new Set<string>();
  if (cost.destroyOwnCreature && cost.destroyOwnCreature > 0) {
    const ownCreatures = me.zones
      .map((z, idx) => (z.creature ? { c: z.creature, zone: idx } : null))
      .filter((x): x is { c: CardView; zone: number } => x !== null && x.c.instanceId !== sourceInstanceId)
      .sort((a, b) => {
        const landA = me.lands[a.zone] && !me.lands[a.zone]!.flipped ? me.lands[a.zone]!.type : null;
        const landB = me.lands[b.zone] && !me.lands[b.zone]!.flipped ? me.lands[b.zone]!.type : null;
        const valA =
          a.c.effAttack * 3 +
          Math.max(1, a.c.effDefense - a.c.damage) * 2 +
          creaturePassiveThreat(deps, a.c.cardId, landA, true) -
          (creatureHasOnDeathPayoff(deps, a.c.cardId) ? 14 : 0);
        const valB =
          b.c.effAttack * 3 +
          Math.max(1, b.c.effDefense - b.c.damage) * 2 +
          creaturePassiveThreat(deps, b.c.cardId, landB, true) -
          (creatureHasOnDeathPayoff(deps, b.c.cardId) ? 14 : 0);
        return valA - valB;
      })
      .map((x) => x.c);
    if (ownCreatures.length < cost.destroyOwnCreature) return null;
    for (let i = 0; i < cost.destroyOwnCreature; i++) {
      const c = ownCreatures[i]!;
      usedBoard.add(c.instanceId);
      picks.push({ kind: 'creature', instanceId: c.instanceId });
    }
  }

  if (cost.destroyOwnBuilding && cost.destroyOwnBuilding > 0) {
    const ownBuildings = me.zones
      .flatMap((z) => zoneBuildings(z))
      .filter((b) => !usedBoard.has(b.instanceId) && b.instanceId !== sourceInstanceId);
    if (ownBuildings.length < cost.destroyOwnBuilding) return null;
    for (let i = 0; i < cost.destroyOwnBuilding; i++) {
      const b = ownBuildings[i]!;
      usedBoard.add(b.instanceId);
      picks.push({ kind: 'creature', instanceId: b.instanceId });
    }
  }

  if (cost.floopOwnCreature && cost.floopOwnCreature > 0) {
    const readyCreatures = me.zones
      .map((z) => z.creature)
      .filter((c): c is CardView => c !== null && !c.flipped && !usedBoard.has(c.instanceId) && c.instanceId !== sourceInstanceId)
      .sort((a, b) => a.effAttack - b.effAttack);
    if (readyCreatures.length < cost.floopOwnCreature) return null;
    for (let i = 0; i < cost.floopOwnCreature; i++) {
      picks.push({ kind: 'creature', instanceId: readyCreatures[i]!.instanceId });
    }
  }

  if (cost.payLife && me.lives <= cost.payLife) return null;

  return picks;
}

function shouldProceedOptional(
  view: PlayerView,
  deps: BotDeps,
  ability: AbilitySpec | undefined,
  sourceZone: number | null,
  abilityKind: 'spell' | 'creature' | 'building' | 'hero',
): boolean {
  if (!ability) return true;
  if (ability.mechanic === 'discard_to_return_self') {
    // Unbearable Possum: worth returning 2/8 creature if we have >= 2 cards or a cheap/unplayable card
    if (view.myHand.length === 0) return false;
    if (view.myHand.length >= 2) return true;
    return handCardDiscardValue(view, deps, view.myHand[0]!) < 14;
  }
  if (ability.targets && ability.targets.length > 0 && !Array.isArray(ability.effect)) {
    const firstAsk = ability.targets[0]!;
    const candidates = pickTargetCandidatesForAsk(view, deps, firstAsk, sourceZone, ability, [], abilityKind);
    if (candidates.length === 0) return false;
    const beneficial = isBeneficialAbility(ability);
    const first = candidates[0]!;
    if (first.kind === 'creature') {
      const loc = findCreatureInView(view, first.instanceId);
      if (loc) {
        const s = scoreCreatureTarget(view, deps, loc.pid, loc.zone, loc.card, beneficial, ability);
        if (s <= -50) return false;
      }
    }
    if (firstAsk.kind === 'any_discard_card' && ability.mechanic === 'starchy_banish_draw') {
      const oppHasCard = opponentsOfView(view).some((pid) => view.players[pid]!.discard.length > 0);
      if (!oppHasCard) return false;
    }
  }
  return true;
}

function buildTokenRemovalChoice(
  view: PlayerView,
  tr: TokenRemovalViewLike,
): TargetChoice | null {
  const isNegativeToken = (t: TokenKindLike) => t === 'damage' || t === 'burn' || t === 'ice';
  const entries: Array<{
    score: number;
    target: TokenRemovalTargetLike;
    token: TokenKindLike;
    avail: number;
  }> = [];

  for (const target of tr.targets) {
    const isMine = target.playerId === view.me;
    for (const token of tr.tokenTypes) {
      const avail = target.available[token] ?? 0;
      if (avail <= 0) continue;
      // Remove harmful tokens (damage/burn/ice) from own side, buffs (shield/attack/defense) from enemies
      const helpful = isMine ? isNegativeToken(token) : !isNegativeToken(token);
      const score = helpful ? 100 : -100;
      entries.push({ score, target, token, avail });
    }
  }

  entries.sort((a, b) => b.score - a.score);
  const limit = tr.mode === 'exact_k' ? tr.max : tr.max;
  const removals: Array<{
    kind: 'creature' | 'land' | 'player';
    instanceId?: string;
    playerId?: string;
    zone?: number;
    token: TokenKindLike;
    count: number;
  }> = [];

  let picked = 0;
  for (const e of entries) {
    if (picked >= limit) break;
    if (tr.mode === 'up_to_n' && e.score < 0 && picked >= tr.min) break;
    const take = Math.min(e.avail, limit - picked);
    if (take <= 0) continue;
    removals.push({
      kind: e.target.kind,
      ...(e.target.instanceId !== undefined ? { instanceId: e.target.instanceId } : {}),
      ...(e.target.playerId !== undefined ? { playerId: e.target.playerId } : {}),
      ...(e.target.zone !== undefined ? { zone: e.target.zone } : {}),
      token: e.token,
      count: take,
    });
    picked += take;
  }

  if (picked < tr.min) return null;
  return { kind: 'token_removal', removals } as unknown as TargetChoice;
}

function resolvePendingCandidatesForBot(view: PlayerView, deps: BotDeps): Command[] {
  const pending = view.pending!;
  const pendingExt = pending as typeof pending & ExtendedPendingView;
  const me = view.players[view.me]!;
  const hero = deps.catalog.getHero(me.heroId) as { ability?: AbilitySpec; abilities?: AbilitySpec[] } | undefined;
  const heroAbilityList = [hero?.ability, ...(hero?.abilities ?? [])];
  const isHeroPending = !pending.cardId && (pending.instanceId === null || pending.abilityIndex !== undefined);
  const ability = pending.cardId
    ? cardOf(deps, pending.cardId)?.abilities?.[pending.abilityIndex ?? 0]
    : (isHeroPending ? (heroAbilityList[pending.abilityIndex ?? 0] ?? hero?.ability) : undefined);

  let sourceZone: number | null = null;
  let abilityKind: 'spell' | 'creature' | 'building' | 'hero' = pending.cardId ? 'creature' : 'hero';
  if (pending.cardId) {
    const meta = cardOf(deps, pending.cardId);
    if (meta?.type === 'spell') abilityKind = 'spell';
    else if (meta?.type === 'building') abilityKind = 'building';
  }
  if (pending.instanceId) {
    const idx = me.zones.findIndex(
      (z) =>
        z.creature?.instanceId === pending.instanceId ||
        zoneBuildings(z).some((b) => b.instanceId === pending.instanceId),
    );
    if (idx >= 0) sourceZone = idx;
  }

  if (pending.kind === 'optional') {
    const proceed = shouldProceedOptional(view, deps, ability, sourceZone, abilityKind);
    return [
      { type: 'resolve_choice', player: view.me, answer: { proceed } },
      { type: 'resolve_choice', player: view.me, answer: { proceed: !proceed } },
    ];
  }

  if (pendingExt.tokenRemoval) {
    const choice = buildTokenRemovalChoice(view, pendingExt.tokenRemoval);
    if (choice) {
      return [{ type: 'resolve_choice', player: view.me, answer: { targets: [choice] } }];
    }
  }

  const ask: TargetAsk | undefined =
    ability?.targets?.[pending.askIndex ?? 0] ??
    (pendingExt.askKind
      ? {
          kind: pendingExt.askKind as TargetAsk['kind'],
          options: pendingExt.askOptions,
          min: pendingExt.askMin,
          max: pendingExt.askMax,
        }
      : undefined);
  if (!ask) return [];
  const ranked = pickTargetCandidatesForAsk(view, deps, ask, sourceZone, ability, [], abilityKind);
  let candidates: TargetChoice[];
  if (pending.validTargets && pending.validTargets.length > 0) {
    const rankIndex = new Map<string, number>();
    for (let i = 0; i < ranked.length; i++) {
      rankIndex.set(targetChoiceKey(ranked[i]!), i);
    }
    candidates = [...pending.validTargets].sort((a, b) => {
      const ra = rankIndex.get(targetChoiceKey(a)) ?? Number.MAX_SAFE_INTEGER;
      const rb = rankIndex.get(targetChoiceKey(b)) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  } else {
    candidates = ranked;
  }
  return candidates.map((choice) => ({
    type: 'resolve_choice',
    player: view.me,
    answer: { targets: [choice] },
  }));
}

/** Structural multi-turn valuation of a building card (zero hardcoded card IDs). */
export function buildingBoardValue(
  deps: BotDeps,
  cardId: string,
  hasLivingAllyCreature: boolean,
  myLives: number,
): number {
  const meta = cardOf(deps, cardId);
  if (!meta || meta.type !== 'building') return 0;
  let value = 0;
  for (const ab of meta.abilities ?? []) {
    const mech = ab.mechanic ?? '';
    if (mech === 'bounce_house_intercept_player_damage') {
      value = Math.max(value, myLives <= 12 ? 20 : 12);
      continue;
    }
    if (mech === 'grant_random_discard_active') {
      value = Math.max(value, hasLivingAllyCreature ? 9 : 5);
      continue;
    }
    if (ab.kind === 'active') {
      const effs = allEffectsOf(ab);
      if (effs.some((e) => e.op === 'gain_actions')) {
        value = Math.max(value, 16);
      } else if (
        effs.some(
          (e) =>
            e.op === 'draw_cards' ||
            e.op === 'return_from_discard' ||
            e.op === 'play_from_discard' ||
            e.op === 'freeze_land' ||
            e.op === 'move_creature' ||
            e.op === 'move_building',
        ) ||
        mech === 'move_lane_creature_to_adjacent' ||
        mech === 'heal_or_damage_lane'
      ) {
        value = Math.max(value, 11);
      }
      continue;
    }
    if (ab.kind === 'passive' && !ab.trigger) {
      const effs = allEffectsOf(ab);
      if (effs.some((e) => e.op === 'stat_buff' && (e.stat === 'attack' || e.stat === 'defense'))) {
        value = Math.max(value, hasLivingAllyCreature ? 14 : 8);
      } else {
        value = Math.max(value, hasLivingAllyCreature ? 11 : 8);
      }
      continue;
    }
    if (ab.trigger === 'on_enters_play' || ab.trigger === 'start_of_turn') {
      value = Math.max(value, hasLivingAllyCreature ? 11 : 8);
    }
  }
  return value > 0 ? value : (hasLivingAllyCreature ? 10 : 6);
}

function handHasPlayableUntap(view: PlayerView, deps: BotDeps, remainingActions: number): boolean {
  const freeIds = new Set((view as PlayerView & { playableFreeIds?: string[] }).playableFreeIds ?? []);
  return view.myHand.some((hc) => {
    const cm = cardOf(deps, hc.cardId);
    if (!cm) return false;
    const cost = freeIds.has(hc.instanceId) ? 0 : (hc.effectiveCost ?? cm.cost);
    if (cost > remainingActions) return false;
    return Boolean(
      cm.abilities?.some((ab) =>
        allEffectsOf(ab).some((e) => e.op === 'ready_creature' || e.op === 'unflip'),
      ),
    );
  });
}

function evaluateFloopScore(
  view: PlayerView,
  deps: BotDeps,
  slot: CardSlot,
  zone: number,
  card: CardView,
  ability: AbilitySpec,
  targets: TargetChoice[],
  costPicks: TargetChoice[] = [],
): number {
  const effs = allEffectsOf(ability);
  const me = view.players[view.me]!;
  const maxOppHand = maxOpponentHandCount(view);
  const mech = ability.mechanic ?? '';

  // Never floop Школа (grant_random_discard_active) on an empty lane or with no active creature in discard.
  if (mech === 'grant_random_discard_active') {
    if (!me.zones[zone]?.creature) return -100;
    const hasActiveInDiscard = me.discard.some((d) => {
      const dm = cardOf(deps, d.cardId);
      return dm?.type === 'creature' && Boolean(dm.abilities?.some((a) => a.kind === 'active'));
    });
    if (!hasActiveInDiscard) return -100;
  }

  // Never self-flip an attacker just to apply a negative `this_turn` ATK debuff unless we can untap it this turn.
  if (
    slot === 'creature' &&
    ability.maxUsesPerTurn === undefined &&
    effs.length > 0 &&
    effs.every(
      (e) =>
        e.op === 'stat_buff' &&
        e.stat === 'attack' &&
        typeof e.amount === 'number' &&
        e.amount < 0 &&
        e.duration === 'this_turn',
    )
  ) {
    const remainingActions = me.actions - (ability.cost ?? 0);
    if (!handHasPlayableUntap(view, deps, remainingActions)) return -100;
  }

  let value = ability.additionalCost?.destroyOwnCreature ? 0 : 12;
  let hasDestroySelfPayoff = false;
  let discardSelfPenaltyApplied = false;

  for (const eff of effs) {
    if (eff.op === 'grant_protection') {
      const laneCreature = me.zones[zone]?.creature;
      if (!laneCreature || laneCreature.protected) return -100;
      value += 14;
      continue;
    }
    if (eff.op === 'gain_actions') {
      value += eff.amount * (view.myHand.length > 0 ? 22 : 12);
      hasDestroySelfPayoff = true;
    } else if (eff.op === 'draw_cards') {
      value += 16;
      hasDestroySelfPayoff = true;
    } else if (eff.op === 'deal_damage') {
      value += 12;
    } else if (eff.op === 'destroy') {
      value += 22;
    } else if (eff.op === 'return_from_discard' || eff.op === 'play_from_discard') {
      if (!hasMatchingDiscardTarget(view, deps, ability, eff)) {
        if (effs.every((e) => e.op === 'return_from_discard' || e.op === 'play_from_discard')) {
          return -100;
        }
        value -= 20;
      } else {
        value += eff.op === 'play_from_discard' ? 28 : 22;
        if (discardContainsLoopPiece(view, deps, ability, eff)) value += 8;
        hasDestroySelfPayoff = true;
      }
    } else if (eff.op === 'opponent_discards') {
      const pickedOpp = targets.find((t): t is Extract<TargetChoice, { kind: 'player' }> => t.kind === 'player');
      const targetOppHand = pickedOpp ? (view.players[pickedOpp.playerId]?.handCount ?? 0) : maxOppHand;
      if (targetOppHand <= 0) {
        if (effs.every((e) => e.op === 'opponent_discards')) return -100;
        continue;
      }
      let expectedDiscards = 1;
      if (typeof eff.count === 'number') {
        expectedDiscards = eff.count;
      } else if (typeof eff.count === 'object' && eff.count !== null && eff.count.kind === 'per_discard') {
        const every = Math.max(1, eff.count.every);
        const batches = Math.floor(me.discard.length / every);
        expectedDiscards = batches * eff.count.amount;
      }
      const effectiveDiscards = Math.min(targetOppHand, expectedDiscards);
      if (effectiveDiscards <= 0) {
        if (effs.every((e) => e.op === 'opponent_discards')) return -100;
        continue;
      }
      if (ability.additionalCost?.destroySelf && slot === 'creature') {
        // Weigh visible board presence above discarding 1 unseen card,
        // while allowing 2+ discards or salvaging a doomed creature.
        const remDef = Math.max(1, card.effDefense - card.damage);
        const oppFace = opponentZoneForView(view, view.me, zone);
        const oppCreature = oppFace ? view.players[oppFace.player]?.zones[oppFace.zone]?.creature : null;
        const isDoomed = remDef <= 2 || (oppCreature !== null && oppCreature !== undefined && oppCreature.effAttack >= remDef);
        if (effectiveDiscards >= 2) {
          hasDestroySelfPayoff = true;
        }
        value += effectiveDiscards * 7;
        if (!isDoomed && effectiveDiscards < 2) {
          value -= card.effAttack * 2.5 + remDef * 1.2;
          discardSelfPenaltyApplied = true;
        } else if (isDoomed) {
          value += 8;
        }
      } else {
        hasDestroySelfPayoff = true;
        value += 16 + Math.min(effectiveDiscards, 3) * 8;
      }
    } else if (eff.op === 'grant_discount') {
      const targetType = eff.cardType;
      const hasDiscountTarget = view.myHand.some((hc) => {
        const meta = cardOf(deps, hc.cardId);
        return meta && meta.type === targetType && (hc.effectiveCost ?? meta.cost) >= 2;
      });
      if (hasDiscountTarget) value += 20;
      else value -= 18;
    } else if (eff.op === 'heal') {
      const targetChoice = targets.find((t) => t.kind === 'creature');
      const targetLoc = targetChoice && targetChoice.kind === 'creature' ? findCreatureInView(view, targetChoice.instanceId) : null;
      if (targetLoc && targetLoc.card.damage === 0) value -= 15;
      else value += 10;
    } else if (eff.op === 'stat_buff') {
      if (eff.duration === 'this_turn' && !canAttackThisTurn(view)) value -= 15;
      else value += 10;
    }
  }
  const mechName = mech;
  if (mechName && BURN_APPLY_MECHANICS.has(mechName)) {
    value += 12;
    if (mechName === 'burn_creature_and_lava_opponent' && !me.lands[zone]?.flipped && me.lands[zone]?.type === 'lava') {
      value += 10;
    }
  }
  if (mechName && BURN_SCALING_MECHANICS.has(mechName)) {
    const totalBurns = totalBurnTokensInView(view);
    if (totalBurns === 0 && (mechName === 'lava_canals_damage_burn' || mechName === 'flamingo_fire_keeper_burn_drain')) {
      return -10;
    }
    value += totalBurns * 3;
  }
  if (ability.additionalCost?.destroySelf && !discardSelfPenaltyApplied) {
    if (hasDestroySelfPayoff) {
      value -= card.effAttack + card.effDefense * 0.5;
    } else {
      value -= card.effAttack * 2 + card.effDefense;
    }
  }
  if (ability.additionalCost?.discardFromHand) {
    const hellbentTriggers =
      hasHellbentSynergyOnBoard(view, deps) &&
      view.myHand.length <= 3 &&
      view.myHand.length - ability.additionalCost.discardFromHand <= 1;
    if (hellbentTriggers) value += 12;
    else value -= ability.additionalCost.discardFromHand * 8;
  }
  if (ability.additionalCost?.destroyOwnCreature) {
    let sacCost = 0;
    let counted = 0;
    for (const pick of costPicks) {
      if (pick.kind !== 'creature') continue;
      const loc = findCreatureInView(view, pick.instanceId);
      if (!loc || loc.pid !== view.me) continue;
      const vLand = me.lands[loc.zone] && !me.lands[loc.zone]!.flipped ? me.lands[loc.zone]!.type : null;
      let victimVal =
        loc.card.effAttack * 3.5 +
        Math.max(1, loc.card.effDefense - loc.card.damage) * 2 +
        creaturePassiveThreat(deps, loc.card.cardId, vLand, true) * 0.8;
      if (creatureHasOnDeathPayoff(deps, loc.card.cardId)) victimVal -= 10;
      sacCost += victimVal;
      counted += 1;
      if (counted >= ability.additionalCost.destroyOwnCreature) break;
    }
    value -= counted > 0 ? sacCost : 18;
  }

  // Creatures lose their combat attack when flooped!
  if (slot === 'creature' && canAttackThisTurn(view) && ability.maxUsesPerTurn === undefined) {
    const opp = opponentZoneForView(view, view.me, zone);
    const oppCreature = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : null;
    if (!oppCreature && card.effAttack > 0) {
      value -= card.effAttack * 3;
    } else if (oppCreature) {
      const oppRemDef = Math.max(1, oppCreature.effDefense - oppCreature.damage);
      const myRemDef = Math.max(1, card.effDefense - card.damage);
      if (card.effAttack >= oppRemDef && oppCreature.effAttack < myRemDef) {
        value -= card.effAttack * 2 + 4;
      }
    }
  }
  // Buildings don't lose attack, slight boost
  if (slot === 'building') value += 4;
  return value - (ability.cost ?? 0) * 6;
}

function activeConditionsPassInView(
  view: PlayerView,
  zone: number | null,
  conditions: AbilitySpec['conditions'],
): boolean {
  if (!conditions || conditions.length === 0) return true;
  const me = view.players[view.me]!;
  for (const cond of conditions) {
    switch (cond.kind) {
      case 'while_zone_has_no_creature':
        if (zone === null || Boolean(me.zones[zone]?.creature)) return false;
        break;
      case 'while_zone_has_creature':
        if (zone === null || !me.zones[zone]?.creature) return false;
        break;
      case 'while_zone_has_building':
        if (zone === null || zoneBuildings(me.zones[zone]!).length === 0) return false;
        break;
      case 'while_lane_empty_opponent': {
        if (zone === null) return false;
        const opp = opponentZoneForView(view, view.me, zone);
        if (opp && view.players[opp.player]?.zones[opp.zone]?.creature) return false;
        break;
      }
      case 'while_zone_ice_token':
        if (zone === null || (me.lands[zone]?.iceTokens ?? 0) < 1) return false;
        break;
      case 'while_lane_ice_token': {
        if (zone === null) return false;
        let tokens = me.lands[zone]?.iceTokens ?? 0;
        const opp = opponentZoneForView(view, view.me, zone);
        if (opp) tokens += view.players[opp.player]?.lands[opp.zone]?.iceTokens ?? 0;
        if (tokens < (cond.min ?? 1)) return false;
        break;
      }
      case 'while_no_tokens_in_play': {
        let total = 0;
        for (const p of Object.values(view.players)) {
          if (p.eliminated) continue;
          for (const l of p.lands) total += l.iceTokens ?? 0;
        }
        if (total > 0) return false;
        break;
      }
      case 'while_own_turn':
        if (!view.activePlayers.includes(view.me)) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

function floopCandidates(view: PlayerView, deps: BotDeps): ScoredCommand[] {
  const me = view.players[view.me]!;
  if (isFirstRoundFloopForbidden(view)) return [];
  const out: ScoredCommand[] = [];

  const tryCard = (slot: CardSlot, zone: number, card: CardView) => {
    if (card.flipped || card.canFloop === false) return;
    const meta = cardOf(deps, card.cardId);
    const active = meta?.abilities?.find((a) => a.kind === 'active');
    if (!active || !activeConditionsPassInView(view, zone, active.conditions)) return;
    const cost = active.cost ?? 0;
    if (cost > me.actions) return;

    const costPicks = buildAdditionalCostPicks(view, deps, active.additionalCost, card.instanceId);
    if (costPicks === null) return;

    const interactiveArray = Array.isArray(active.effect);
    const targetVariants = interactiveArray
      ? [[]]
      : buildTargetVariants(view, deps, active.targets, zone, active, slot, 4);
    if (targetVariants.length === 0) return;

    for (let idx = 0; idx < targetVariants.length; idx++) {
      const abilityTargets = targetVariants[idx]!;
      const score = evaluateFloopScore(view, deps, slot, zone, card, active, abilityTargets, costPicks);
      if (score <= 0) continue;

      const allTargets = [...costPicks, ...abilityTargets];
      out.push({
        score: score - idx * 0.01,
        command:
          allTargets.length > 0
            ? { type: 'floop', player: view.me, instanceId: card.instanceId, targets: allTargets }
            : { type: 'floop', player: view.me, instanceId: card.instanceId },
      });
    }
  };

  for (let i = 0; i < me.zones.length; i++) {
    const z = me.zones[i]!;
    if (z.creature) tryCard('creature', i, z.creature);
    for (const b of zoneBuildings(z)) tryCard('building', i, b);
  }
  if (me.companion) tryCard('creature', 0, me.companion);

  return out;
}

function heroAbilityCandidates(view: PlayerView, deps: BotDeps): ScoredCommand[] {
  const me = view.players[view.me]!;
  if (isFirstRoundFloopForbidden(view)) return [];
  const hero = deps.catalog.getHero(me.heroId) as { ability?: AbilitySpec; abilities?: AbilitySpec[] } | undefined;
  const active =
    hero?.abilities?.find((a) => a.kind === 'active') ??
    (hero?.ability?.kind === 'active' ? hero.ability : undefined);
  if (!active || active.kind !== 'active') return [];
  if (active.oncePerTurn && me.heroAbilityUsesThisTurn > 0) return [];
  if (active.oncePerGame && me.heroOncePerGameUsed) return [];
  if (active.maxUsesPerTurn !== undefined && me.heroAbilityUsesThisTurn >= active.maxUsesPerTurn) return [];
  if (!activeConditionsPassInView(view, null, active.conditions)) return [];

  const cost = active.cost ?? 0;
  if (cost > me.actions) return [];

  const costPicks = buildAdditionalCostPicks(view, deps, active.additionalCost);
  if (costPicks === null) return [];

  const interactiveArray = Array.isArray(active.effect);
  const targetVariants = interactiveArray
    ? [[]]
    : buildTargetVariants(view, deps, active.targets, null, active, 'hero', 4);
  if (targetVariants.length === 0) return [];

  const heroMech = active.mechanic ?? '';
  const out: ScoredCommand[] = [];
  for (let idx = 0; idx < targetVariants.length; idx++) {
    const abilityTargets = targetVariants[idx]!;
    let score = 18 - cost * 6;
    if (heroMech === 'death_flip_land_burn') {
      const hasUnflipped = me.lands.some((l) => !l.flipped);
      if (!hasUnflipped) continue;
      score = 28;
    } else if (heroMech === 'hunson_sacrifice_burn') {
      const creaturePick = abilityTargets.find((t) => t.kind === 'creature');
      const loc = creaturePick && creaturePick.kind === 'creature' ? findCreatureInView(view, creaturePick.instanceId) : null;
      if (!loc || loc.pid !== view.me) continue;
      if (hasBoardAllyDeathPayoff(view, deps) || creatureHasOnDeathPayoff(deps, loc.card.cardId)) {
        score = 28;
      } else if (loc.card.effAttack <= 2) {
        score = 14;
      } else {
        continue;
      }
    } else if (heroMech === 'flame_princess_mass_burn') {
      let unburnedEnemy = 0;
      let minOppLives = Infinity;
      for (const pid of opponentsOfView(view)) {
        const op = view.players[pid]!;
        minOppLives = Math.min(minOppLives, op.lives);
        for (const z of op.zones) {
          if (z.creature && cardBurnTokens(z.creature) === 0) unburnedEnemy++;
        }
      }
      if (unburnedEnemy < 2 && minOppLives > 6) continue;
      score = unburnedEnemy * 10;
    } else {
      if (active.additionalCost?.discardFromHand) {
        // Only discard to hero ability (e.g. BMO 1 dmg) if we have spare cards or finish a kill
        const targetCreature = abilityTargets.find((t) => t.kind === 'creature');
        const loc = targetCreature && targetCreature.kind === 'creature' ? findCreatureInView(view, targetCreature.instanceId) : null;
        if (loc && loc.pid === view.me) continue;
        const kills = loc ? (loc.card.effDefense - loc.card.damage <= 1) : false;
        if (!kills && view.myHand.length <= active.additionalCost.discardFromHand) continue;
        score = kills ? 28 : 8;
      }
      if (active.additionalCost?.destroyOwnCreature) {
        score -= 12;
      }
    }
    if (score <= 0) continue;

    const allTargets = [...costPicks, ...abilityTargets];
    out.push({
      score: score - idx * 0.01,
      command:
        allTargets.length > 0
          ? { type: 'hero_ability', player: view.me, targets: allTargets }
          : { type: 'hero_ability', player: view.me },
    });
  }
  return out;
}

function landRequirementMet(view: PlayerView, deps: BotDeps, landType: LandType, required: number): boolean {
  if (required <= 0) return true;
  const me = view.players[view.me]!;
  let count = 0;
  for (const land of me.lands) {
    if (land.flipped) continue;
    if (landType === 'rainbow' || land.type === 'rainbow' || land.type === landType) count++;
  }
  // Account for buildings like Cozy Cottage / Sun King that add corn land counts
  if (landType === 'corn') {
    for (const z of me.zones) {
      for (const b of zoneBuildings(z)) {
        const meta = cardOf(deps, b.cardId);
        for (const ab of meta?.abilities ?? []) {
          if (ab.kind === 'passive' && !ab.trigger && ab.effect && !Array.isArray(ab.effect) && ab.effect.op === 'land_count_mod') {
            if (!ab.effect.landType || ab.effect.landType === 'corn') count += ab.effect.amount;
          }
        }
      }
    }
  }
  return count >= required;
}

function pickUnfreezeCard(view: PlayerView, deps: BotDeps, playingInstanceId: string): string | null {
  const candidates = view.myHand
    .filter((c) => c.instanceId !== playingInstanceId)
    .sort((a, b) => handCardDiscardValue(view, deps, a) - handCardDiscardValue(view, deps, b));
  return candidates[0]?.instanceId ?? null;
}

function scoreZoneForCreature(
  view: PlayerView,
  deps: BotDeps,
  card: HandCardView,
  meta: CardData,
  zone: number,
  effectiveCost: number,
): { score: number; unfreezeWith?: string } | null {
  const me = view.players[view.me]!;
  const zState = me.zones[zone]!;
  const land = me.lands[zone]!;
  const existing = zState.creature;

  // Cannot replace a flipped creature
  if (existing && existing.flipped) return null;

  // Ice-token play restriction on card (e.g. while_zone_ice_token)
  const needsZoneToken = meta.abilities?.some(
    (a) =>
      a.effect === undefined &&
      a.mechanic === undefined &&
      a.conditions?.some((c) => c.kind === 'while_zone_ice_token'),
  );
  if (needsZoneToken && (land.iceTokens ?? 0) <= 0) return null;

  let unfreezeWith: string | undefined;
  let score = 0;
  if (land.frozen && !card.frozenBypassZones?.includes(zone)) {
    const fodder = pickUnfreezeCard(view, deps, card.instanceId);
    if (!fodder || view.myHand.length < 2) return null;
    unfreezeWith = fodder;
    score -= 14; // cost of discarding a card to unfreeze
  }

  const atk = meta.attack ?? 0;
  const def = meta.defense ?? 0;

  if (existing) {
    const rumbleMatch = card.rumbleZones?.find((r) => r.zone === zone);
    const oldValue = existing.effAttack + Math.max(0, existing.effDefense - existing.damage);
    const newValue = atk + def;
    const existingMeta = cardOf(deps, existing.cardId);
    const hasAbsorb = Boolean(existingMeta?.absorb);
    const hasLeavePayoff =
      creatureHasOnDeathPayoff(deps, existing.cardId) ||
      Boolean(
        existingMeta?.abilities?.some(
          (ab) =>
            ab.kind === 'passive' &&
            ab.trigger === 'on_leave_play' &&
            allEffectsOf(ab).some(
              (e) => e.op === 'deal_damage' || e.op === 'draw_cards' || e.op === 'unflip' || e.op === 'burn_creature' || e.op === 'destroy',
            ),
        ),
      );
    const weakOrDying = existing.effDefense - existing.damage <= 2 || existing.effAttack <= 1;
    if (rumbleMatch) {
      score += (effectiveCost - rumbleMatch.cost) * 8 + (newValue - oldValue);
    } else if (hasAbsorb && oldValue >= 3) {
      // Absorb stacks the replaced creature's stats onto the new creature.
      score += 10 + existing.effAttack * 2 + Math.max(0, existing.effDefense - existing.damage);
    } else if (hasLeavePayoff && weakOrDying) {
      score += 6 - oldValue * 0.5;
    } else {
      // Only replace on a full board when strictly upgrading
      const hasEmpty = me.zones.some((z, idx) => z.creature === null && (!me.lands[idx]!.frozen || card.frozenBypassZones?.includes(idx)));
      if (hasEmpty || newValue <= oldValue + 2) return null;
      score -= oldValue + 4;
    }
  }

  const opp = opponentZoneForView(view, view.me, zone);
  const oppLand = opp ? view.players[opp.player]?.lands[opp.zone] : null;
  const oppCreature = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : null;
  if (!oppCreature) {
    score += atk * 2 + 4; // Open lane for face damage
    if (oppLand?.frozen) {
      score += 8 + atk * 1.5; // Pressuring a frozen enemy land forces a discard to block
    }
  } else {
    const oppRemDef = Math.max(1, oppCreature.effDefense - oppCreature.damage);
    const oppAtk = oppCreature.effAttack;
    if (oppAtk >= 3 && def > oppAtk) score += 10; // Strong blocker
    if (atk >= oppRemDef && oppAtk < def) score += 12; // Winning trade
    else if (atk < oppRemDef && oppAtk >= def) score -= 8; // Unfavorable lane
  }

  // Own building lane auras (+ATK / +DEF).
  let hasAttackMult = false;
  for (const ab of meta.abilities ?? []) {
    if (ab.kind !== 'passive') continue;
    if (ab.mechanic === 'smoldering_tyrant_double_attack' || ab.mechanic === 'raging_phoenix_burn_attack') {
      hasAttackMult = true;
    }
    for (const eff of allEffectsOf(ab)) {
      if ((eff.op === 'attack_mod' || eff.op === 'stat_buff') && eff.multiplier && eff.multiplier > 1) {
        hasAttackMult = true;
      }
    }
  }
  for (const b of zoneBuildings(zState)) {
    const bMeta = cardOf(deps, b.cardId);
    for (const ab of bMeta?.abilities ?? []) {
      if (ab.kind !== 'passive' || ab.trigger) continue;
      const isAtkAura =
        Boolean(ab.mechanic && FRIENDLY_LANE_BUFF_BUILDING_MECHANICS.has(ab.mechanic)) ||
        allEffectsOf(ab).some(
          (e) => e.op === 'stat_buff' && e.stat === 'attack' && isPositiveStatAmount(e.amount),
        );
      if (isAtkAura) score += 6 + atk * 1.5 + (hasAttackMult ? 8 : 0);
      const isDefAura = allEffectsOf(ab).some(
        (e) => e.op === 'stat_buff' && e.stat === 'defense' && isPositiveStatAmount(e.amount),
      );
      if (isDefAura) score += 5 + (oppCreature ? 6 : 0);
    }
  }

  // Enemy debuff buildings facing this lane (e.g. -2 ATK aura).
  if (opp) {
    const oppZone = view.players[opp.player]?.zones[opp.zone];
    if (oppZone) {
      for (const b of zoneBuildings(oppZone)) {
        const bMeta = cardOf(deps, b.cardId);
        for (const ab of bMeta?.abilities ?? []) {
          if (ab.kind !== 'passive' || ab.trigger) continue;
          for (const eff of allEffectsOf(ab)) {
            const effTargetKind = (eff as { target?: { kind?: string } }).target?.kind;
            if (
              eff.op === 'stat_buff' &&
              eff.stat === 'attack' &&
              typeof eff.amount === 'number' &&
              eff.amount < 0 &&
              effTargetKind === 'this_lane_opponent_creature'
            ) {
              score -= Math.min(atk, Math.abs(eff.amount)) * 4 + 4;
            }
          }
        }
      }
    }
  }

  // Land synergy (including cross-land attack_mod multipliers like corn/swamp ×3)
  let landMatchBonus = 0;
  let emptyLanePref = 0;
  for (const ab of meta.abilities ?? []) {
    for (const eff of allEffectsOf(ab)) {
      if (eff.op === 'attack_mod' && eff.vs === 'ownZone' && eff.landType) {
        if (land.type === eff.landType) {
          landMatchBonus = Math.max(landMatchBonus, 26);
        } else {
          const hasMatchingEmpty = me.zones.some(
            (otherZ, idx) =>
              idx !== zone &&
              otherZ.creature === null &&
              me.lands[idx]?.type === eff.landType &&
              (!me.lands[idx]!.frozen || card.frozenBypassZones?.includes(idx)),
          );
          if (hasMatchingEmpty) landMatchBonus = Math.min(landMatchBonus, -22);
        }
      }
    }
    for (const cond of allConditionsOfAbility(ab)) {
      if (cond.kind === 'while_on_land_type') {
        if (cond.landType === land.type) {
          landMatchBonus = Math.max(landMatchBonus, 26);
        } else {
          const hasMatchingEmpty = me.zones.some(
            (otherZ, idx) =>
              idx !== zone &&
              otherZ.creature === null &&
              me.lands[idx]?.type === cond.landType &&
              (!me.lands[idx]!.frozen || card.frozenBypassZones?.includes(idx)),
          );
          if (hasMatchingEmpty) landMatchBonus = Math.min(landMatchBonus, -22);
        }
      } else if ((cond.kind as string) === 'while_lane_empty_opponent' || (cond.kind as string) === 'while_opponent_zone_empty') {
        if (!oppCreature) {
          emptyLanePref = Math.max(emptyLanePref, 18);
        } else {
          const hasOpenEnemyEmpty = me.zones.some((otherZ, idx) => {
            if (idx === zone || otherZ.creature !== null) return false;
            if (me.lands[idx]!.frozen && !card.frozenBypassZones?.includes(idx)) return false;
            const otherOpp = opponentZoneForView(view, view.me, idx);
            return !otherOpp || !view.players[otherOpp.player]?.zones[otherOpp.zone]?.creature;
          });
          if (hasOpenEnemyEmpty) emptyLanePref = Math.min(emptyLanePref, -12);
        }
      }
    }
  }
  score += landMatchBonus + emptyLanePref;

  if (oppCreature && oppCreature.effAttack >= def && creatureHasOnDeathPayoff(deps, meta.id)) {
    score += 10;
  }

  if (
    zoneBuildings(zState).length > 0 &&
    meta.abilities?.some((a) => allConditionsOfAbility(a).some((c) => c.kind === 'while_zone_has_building'))
  ) {
    score += 6;
  }

  return { score, ...(unfreezeWith ? { unfreezeWith } : {}) };
}

function spellUtilityBonus(view: PlayerView, deps: BotDeps, meta: CardData, castAbility: AbilitySpec | undefined): number {
  if (!castAbility) return 0;
  const me = view.players[view.me]!;
  const mech = castAbility.mechanic ?? '';
  const effs = allEffectsOf(castAbility);

  if (mech === 'volcanic_awakening_double_burn' || mech === 'conflagration_burn_damage_draw') {
    const enemyBurns = enemyCreatureBurnTokensInView(view);
    if (enemyBurns <= 0) return -100;
    return 12 + enemyBurns * 5 + meta.cost * 4;
  }
  if (mech === 'phoenix_form_resurrect') {
    const hasDeadCreature = me.discard.some((d) => cardOf(deps, d.cardId)?.type === 'creature');
    if (!hasDeadCreature) return -100;
    return 24 + meta.cost * 4;
  }
  if (mech === 'trial_by_fire_reveal_play') {
    return (view.myHand.length <= 2 ? 24 : 16) + meta.cost * 4;
  }

  if (effs.length === 0) {
    if (mech === 'discard_then_damage') {
      const maxOppHand = Math.max(0, ...opponentsOfView(view).map((pid) => view.players[pid]!.handCount));
      return 8 + maxOppHand * 4 + meta.cost * 4;
    }
    return 8 + meta.cost * 4;
  }

  const selfDamage = effs
    .filter((e) => e.op === 'deal_damage' && e.target && 'kind' in e.target && e.target.kind === 'self_player' && typeof e.amount === 'number')
    .reduce((sum, e) => sum + ((e as { amount: number }).amount), 0);
  const gainsActions = effs.some((e) => e.op === 'gain_actions');
  if (selfDamage > 0 && me.lives <= selfDamage) {
    return -100;
  }
  if (gainsActions && selfDamage > 0) {
    const hasCardNeedingAction = view.myHand.some((hc) => {
      if (hc.cardId === meta.id) return false;
      const cm = cardOf(deps, hc.cardId);
      if (!cm) return false;
      const ec = hc.effectiveCost ?? cm.cost;
      return ec > me.actions && ec <= me.actions + 1;
    });
    if (me.lives <= 3 || !hasCardNeedingAction) return -100;
  }

  let bonus = 0;
  const maxOppHand = maxOpponentHandCount(view);
  const hasUnconditionalPayoff = effs.some((e) => e.op === 'draw_cards' || (e.op === 'opponent_discards' && maxOppHand > 0));
  for (const eff of effs) {
    if (eff.op === 'heal') {
      const anyDamaged = me.zones.some((z) => z.creature && z.creature.damage > 0);
      if (!anyDamaged && effs.every((e) => e.op === 'heal')) return -100;
      bonus += 8;
    } else if (eff.op === 'stat_buff' && eff.duration === 'this_turn') {
      if (!canAttackThisTurn(view)) return -100;
      const isPositiveAtkBuff =
        eff.stat === 'attack' && (typeof eff.amount !== 'number' || eff.amount > 0);
      if (isPositiveAtkBuff && !me.zones.some((z) => z.creature && !z.creature.flipped)) {
        return -100;
      }
      const tKind =
        ((eff as { target?: { kind?: string } }).target?.kind) ??
        castAbility.targets?.[0]?.kind;
      if (isPositiveAtkBuff && (tKind === 'each_creature_yours' || tKind === 'each_own_creature_damaged')) {
        const readyMatching = me.zones.filter((z) => {
          const c = z.creature;
          if (!c || c.flipped) return false;
          return tKind === 'each_own_creature_damaged' ? c.damage > 0 : true;
        }).length;
        if (readyMatching === 0) return -100;
        const minOppLives = Math.min(
          Infinity,
          ...opponentsOfView(view).map((pid) => {
            const p = view.players[pid]!;
            return p.teamId && view.teams?.[p.teamId] ? view.teams[p.teamId]!.lives : p.lives;
          }),
        );
        if (readyMatching === 1 && minOppLives > 6) {
          bonus -= 8; // Hold mass-buff for multiple creatures or lethal push
        }
      }
      bonus += 8;
    } else if (eff.op === 'return_from_discard' || eff.op === 'play_from_discard') {
      if (!hasMatchingDiscardTarget(view, deps, castAbility, eff)) {
        if (!hasUnconditionalPayoff) return -100;
        continue;
      }
      bonus += (eff.op === 'play_from_discard' ? 28 : 22) + (meta.cost === 0 ? 10 : 0);
      if (discardContainsLoopPiece(view, deps, castAbility, eff)) bonus += 8;
    } else if (eff.op === 'gain_actions' && selfDamage === 0) {
      bonus += view.myHand.length >= 2 ? 24 : 14;
    } else if (eff.op === 'grant_discount') {
      const targetType = eff.cardType;
      const hasMatching = view.myHand.some((hc) => {
        const cm = cardOf(deps, hc.cardId);
        return cm && cm.type === targetType && (hc.effectiveCost ?? cm.cost) >= 2;
      });
      if (!hasMatching) return -100;
      bonus += 16;
    } else if (eff.op === 'opponent_discards') {
      const hasValidRecursion = effs.some(
        (e) => (e.op === 'return_from_discard' || e.op === 'play_from_discard') && hasMatchingDiscardTarget(view, deps, castAbility, e),
      );
      if (maxOppHand === 0 && !hasValidRecursion && !effs.some((e) => e.op === 'draw_cards')) {
        return -100;
      }
      bonus += maxOppHand > 0 ? 10 + Math.min(maxOppHand, 4) * 5 : 0;
    } else if (eff.op === 'deal_damage' || eff.op === 'destroy') {
      const f = (eff as { filter?: { zoneToken?: boolean } }).filter;
      if (f?.zoneToken) {
        const hasFrozenEnemyCreature = opponentsOfView(view).some((oppId) => {
          const opp = view.players[oppId]!;
          return opp.zones.some((z, zIdx) => Boolean(z.creature && (opp.lands[zIdx]?.iceTokens ?? 0) > 0));
        });
        const isExactHellbentTrigger =
          meta.cost === 0 && hasHellbentSynergyOnBoard(view, deps) && view.myHand.length === 2;
        if (!hasFrozenEnemyCreature && !isExactHellbentTrigger) {
          return -100;
        }
      }
      bonus += 10;
    } else if (eff.op === 'draw_cards') {
      bonus += 10;
    } else if (eff.op === 'redistribute_damage') {
      const damagedCount = me.zones.filter((z) => z.creature && z.creature.damage > 0).length;
      if (damagedCount === 0) return -100;
      bonus += 10;
    } else {
      bonus += 6;
    }
  }
  return bonus + meta.cost * 5;
}

function playCandidates(view: PlayerView, deps: BotDeps): ScoredCommand[] {
  const me = view.players[view.me]!;
  const out: ScoredCommand[] = [];
  const freeIds = new Set((view as PlayerView & { playableFreeIds?: string[] }).playableFreeIds ?? []);
  const myBoardCardIds: string[] = [];
  for (const z of me.zones) {
    if (z.creature) myBoardCardIds.push(z.creature.cardId);
    for (const b of zoneBuildings(z)) myBoardCardIds.push(b.cardId);
  }
  const wScale = deps.learnedWeightScale ?? 1;
  const learnedBonusFor = (cardId: string): number => {
    if (wScale <= 0) return 0;
    let bonus = learnedCardPlayValue(cardId) * 0.2 + learnedHeroCardSynergy(me.heroId, cardId) * 0.4;
    for (const boardCid of myBoardCardIds) {
      bonus += learnedPairSynergy(cardId, boardCid) * 0.6;
    }
    return bonus * wScale;
  };

  const playableCards = me.revealedTopDeck
    ? [...view.myHand, me.revealedTopDeck]
    : view.myHand;
  for (const card of playableCards) {
    const meta = cardOf(deps, card.cardId);
    if (!meta) continue;
    const baseEffective = freeIds.has(card.instanceId) ? 0 : (card.effectiveCost ?? meta.cost);

    if (meta.type === 'companion') {
      if (view.mode !== 'teams' || me.companion) continue;
      if (baseEffective > me.actions) continue;
      const reqLands = baseEffective === 0 ? 0 : (meta.landType === 'rainbow' ? baseEffective : Math.max(deps.config.landRequirementPerCard, baseEffective));
      if (!view.anyLand && !landRequirementMet(view, deps, meta.landType, reqLands)) continue;
      out.push({
        score: 10 + meta.cost * 4,
        command: { type: 'play_card', player: view.me, instanceId: card.instanceId },
      });
      continue;
    }

    if (meta.type === 'spell') {
      if (baseEffective > me.actions) continue;
      const reqLands = baseEffective === 0 ? 0 : (meta.landType === 'rainbow' ? baseEffective : Math.max(deps.config.landRequirementPerCard, baseEffective));
      if (!view.anyLand && !landRequirementMet(view, deps, meta.landType, reqLands)) continue;

      const castAbility = meta.abilities?.find((a) => a.trigger === 'on_cast');
      if (castAbility?.conditions?.length) continue;
      const costPicks = buildAdditionalCostPicks(view, deps, castAbility?.additionalCost, card.instanceId);
      if (costPicks === null) continue;

      const skipImmediateTargets = Array.isArray(castAbility?.effect) || Boolean(castAbility?.optional);
      const targetVariants = skipImmediateTargets
        ? [[]]
        : buildTargetVariants(view, deps, castAbility?.targets, null, castAbility, 'spell', 4);
      if (targetVariants.length === 0) continue;

      const utility = spellUtilityBonus(view, deps, meta, castAbility);
      if (utility <= 0) continue;
      const baseScore = 12 + utility + learnedBonusFor(meta.id);
      for (let idx = 0; idx < targetVariants.length; idx++) {
        const allTargets = [...costPicks, ...targetVariants[idx]!];
        out.push({
          score: baseScore - idx * 0.01,
          command:
            allTargets.length > 0
              ? { type: 'play_card', player: view.me, instanceId: card.instanceId, targets: allTargets }
              : { type: 'play_card', player: view.me, instanceId: card.instanceId },
        });
      }
      continue;
    }

    if (meta.type === 'building') {
      if (baseEffective > me.actions) continue;
      const reqLands = baseEffective === 0 ? 0 : (meta.landType === 'rainbow' ? baseEffective : Math.max(deps.config.landRequirementPerCard, baseEffective));
      if (!view.anyLand && !landRequirementMet(view, deps, meta.landType, reqLands)) continue;
      const allAbs = meta.abilities ?? [];
      const isFriendlyAtkBuff = allAbs.some(
        (ab) =>
          (ab.mechanic && FRIENDLY_LANE_BUFF_BUILDING_MECHANICS.has(ab.mechanic)) ||
          (ab.kind === 'passive' && !ab.trigger && allEffectsOf(ab).some((e) => e.op === 'stat_buff' && e.stat === 'attack')),
      );
      const isFriendlyDefBuff = allAbs.some(
        (ab) => ab.kind === 'passive' && !ab.trigger && allEffectsOf(ab).some((e) => e.op === 'stat_buff' && e.stat === 'defense'),
      );
      const isEngineBuilding = allAbs.some(
        (ab) =>
          ab.mechanic === 'bounce_house_intercept_player_damage' ||
          allEffectsOf(ab).some(
            (e) =>
              e.op === 'gain_actions' ||
              e.op === 'draw_cards' ||
              e.op === 'return_from_discard' ||
              e.op === 'play_from_discard',
          ),
      );
      const isEnemyLane = allAbs.some(
        (ab) =>
          (ab.mechanic && ENEMY_LANE_BUILDING_MECHANICS.has(ab.mechanic)) ||
          (ab.kind === 'passive' && ab.trigger === 'on_leave_play'),
      );
      const isBounceHouse = allAbs.some((ab) => ab.mechanic === 'bounce_house_intercept_player_damage');
      const buildingLearnedBonus = Math.max(-3, learnedBonusFor(meta.id));
      for (let z = 0; z < me.zones.length; z++) {
        const myCreature = me.zones[z]!.creature;
        const existingB = me.zones[z]!.building;
        let replacePenalty = 0;
        if (existingB !== null) {
          if (existingB.flipped) continue;
          const existingBMeta = cardOf(deps, existingB.cardId);
          const existingIsBounce = Boolean(
            existingBMeta?.abilities?.some((ab) => ab.mechanic === 'bounce_house_intercept_player_damage'),
          );
          if (isBounceHouse && existingIsBounce && existingB.damage >= 4) {
            replacePenalty = -3; // Refresh a heavily damaged Bounce House
          } else {
            const existingVal = buildingBoardValue(deps, existingB.cardId, Boolean(myCreature), me.lives);
            const newBaseVal = buildingBoardValue(deps, meta.id, Boolean(myCreature), me.lives);
            if (newBaseVal < existingVal + 8) continue;
            replacePenalty = -existingVal * 0.85;
          }
        }
        const opp = opponentZoneForView(view, view.me, z);
        const oppCreature = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : null;
        let score = buildingBoardValue(deps, meta.id, Boolean(myCreature), me.lives) * 1.4 + meta.cost * 5 + replacePenalty;
        if (isFriendlyAtkBuff) {
          if (myCreature) {
            const hasMult =
              creatureAttackMultiplierBonus(view, deps, view.me, z, myCreature) > 0 ||
              Boolean(
                cardOf(deps, myCreature.cardId)?.abilities?.some(
                  (ab) => ab.mechanic === 'smoldering_tyrant_double_attack' || ab.mechanic === 'raging_phoenix_burn_attack',
                ),
              );
            score += myCreature.effAttack * 4 + (hasMult ? 14 : 6) + (!myCreature.flipped ? 4 : 0) + (!oppCreature ? 6 : 0);
          } else if (!isEngineBuilding) {
            score -= 6;
          }
        } else if (isFriendlyDefBuff) {
          if (myCreature) {
            const remDef = myCreature.effDefense - myCreature.damage;
            const savesCreature = Boolean(oppCreature && oppCreature.effAttack >= remDef);
            score += savesCreature ? 18 : 6;
          } else if (!isEngineBuilding) {
            score -= 4;
          }
        } else if (isEnemyLane) {
          if (oppCreature) {
            score += 18 + (cardBurnTokens(oppCreature) > 0 ? 10 : 0);
          } else {
            score -= 4;
          }
        } else if (myCreature && !isEngineBuilding) {
          score += 4;
        }
        out.push({
          score: score + buildingLearnedBonus,
          command: { type: 'play_card', player: view.me, instanceId: card.instanceId, zone: z },
        });
      }
      continue;
    }

    // Creature
    for (let z = 0; z < me.zones.length; z++) {
      const rumbleCost = card.rumbleZones?.find((r) => r.zone === z)?.cost;
      const effectiveCost = me.zones[z]!.creature && rumbleCost !== undefined ? rumbleCost : baseEffective;
      if (effectiveCost > me.actions) continue;
      const reqLands = effectiveCost === 0 ? 0 : (meta.landType === 'rainbow' ? effectiveCost : Math.max(deps.config.landRequirementPerCard, effectiveCost));
      if (!view.anyLand && !landRequirementMet(view, deps, meta.landType, reqLands)) continue;

      const zoned = scoreZoneForCreature(view, deps, card, meta, z, baseEffective);
      if (!zoned) continue;
      const score = 16 + (meta.attack ?? 0) * 2 + (meta.defense ?? 0) + meta.cost * 8 + zoned.score + learnedBonusFor(meta.id);
      out.push({
        score,
        command: {
          type: 'play_card',
          player: view.me,
          instanceId: card.instanceId,
          zone: z,
          ...(zoned.unfreezeWith ? { unfreezeWith: zoned.unfreezeWith } : {}),
        },
      });
    }
  }

  return out;
}

function isFreeInfoDrawCommand(view: PlayerView, deps: BotDeps, cmd: Command): boolean {
  const me = view.players[view.me];
  if (!me || me.actions <= 0 || me.deckCount <= 2 || me.handCount >= 8) return false;
  const hasInfoDraw = (ab: AbilitySpec | undefined): boolean => {
    if (!ab) return false;
    if (ab.additionalCost?.destroyOwnCreature || ab.additionalCost?.discardFromHand) return false;
    if (ab.mechanic === 'peek_reorder') return true;
    return allEffectsOf(ab).some((e) => e.op === 'draw_cards');
  };
  if (cmd.type === 'floop') {
    const zCard = me.zones
      .flatMap((z) => [z.creature, ...zoneBuildings(z)])
      .find((c) => c?.instanceId === cmd.instanceId);
    if (!zCard) return false;
    const meta = cardOf(deps, zCard.cardId);
    const active = meta?.abilities?.find((a) => a.kind === 'active');
    if (!active || (active.cost ?? 0) > 0) return false;
    return hasInfoDraw(active);
  }
  if (cmd.type === 'play_card') {
    const hc = view.myHand.find((c) => c.instanceId === cmd.instanceId);
    if (!hc) return false;
    const meta = cardOf(deps, hc.cardId);
    if (!meta || meta.type !== 'spell') return false;
    const freeIds = new Set((view as PlayerView & { playableFreeIds?: string[] }).playableFreeIds ?? []);
    const effCost = freeIds.has(hc.instanceId) ? 0 : (hc.effectiveCost ?? meta.cost);
    if (effCost > 0) return false;
    const cast = meta.abilities?.find((a) => a.trigger === 'on_cast');
    return hasInfoDraw(cast);
  }
  if (cmd.type === 'hero_ability') {
    const hero = deps.catalog.getHero(me.heroId);
    const active = hero?.abilities?.find((a) => a.kind === 'active') ?? (hero?.ability?.kind === 'active' ? hero.ability : undefined);
    if (!active || (active.cost ?? 0) > 0) return false;
    return hasInfoDraw(active);
  }
  return false;
}

function shouldMulligan(view: PlayerView, deps: BotDeps): boolean {
  if (deps.noviceMode) {
    // Beginner rule: only mulligan if there is not a single castable card of cost <= 2.
    return !view.myHand.some((card) => {
      const meta = cardOf(deps, card.cardId);
      if (!meta || meta.cost > 2) return false;
      const reqLands = meta.cost === 0 ? 0 : (meta.landType === 'rainbow' ? meta.cost : Math.max(deps.config.landRequirementPerCard, meta.cost));
      return view.anyLand || landRequirementMet(view, deps, meta.landType, reqLands);
    });
  }
  let score = 0;
  let castableCost01 = 0;
  let hasCastableCost2EngineOrCreature = false;
  let castableCreatures = 0;
  let castableDrawSpells = 0;
  let situationalSpells = 0;

  for (const card of view.myHand) {
    const meta = cardOf(deps, card.cardId);
    if (!meta) continue;
    const reqLands = meta.cost === 0 ? 0 : (meta.landType === 'rainbow' ? meta.cost : Math.max(deps.config.landRequirementPerCard, meta.cost));
    const landsOk = view.anyLand || landRequirementMet(view, deps, meta.landType, reqLands);
    const effs = (meta.abilities ?? []).flatMap((ab) => allEffectsOf(ab));
    const isDraw = effs.some((e) => e.op === 'draw_cards');
    const isRamp = effs.some((e) => e.op === 'gain_actions');
    const isSituational =
      meta.type === 'spell' &&
      effs.length > 0 &&
      effs.every((e) => e.op === 'heal' || (e.op === 'stat_buff' && e.duration === 'this_turn') || e.op === 'return_from_discard');
    if (isSituational) situationalSpells++;

    if (!landsOk || meta.cost >= 3) {
      score -= 0.8;
      continue;
    }

    const wScale = deps.learnedWeightScale ?? 1;
    if (wScale > 0) {
      score += Math.max(-0.8, Math.min(1.5, learnedCardPlayValue(meta.id) * 0.15)) * wScale;
    }
    if (meta.cost === 0) {
      castableCost01++;
      if (meta.type === 'creature') {
        castableCreatures++;
        score += 3.0;
      } else if (isDraw || isRamp) {
        if (meta.type === 'spell' && isDraw) castableDrawSpells++;
        score += 3.0;
      } else {
        score += 1.5;
      }
    } else if (meta.cost === 1) {
      castableCost01++;
      if (meta.type === 'creature') {
        castableCreatures++;
        score += 3.0;
      } else if (isDraw || isRamp || meta.type === 'building') {
        if (meta.type === 'spell' && isDraw) castableDrawSpells++;
        score += 2.2;
      } else {
        score += 1.2;
      }
    } else {
      // cost === 2
      if (meta.type === 'creature') {
        castableCreatures++;
        hasCastableCost2EngineOrCreature = true;
        score += 2.2;
      } else if (isDraw || meta.type === 'building' || !isSituational) {
        if (meta.type === 'spell' && isDraw) castableDrawSpells++;
        if (isDraw || meta.type === 'building') hasCastableCost2EngineOrCreature = true;
        score += 1.6;
      } else {
        score += 0.8;
      }
    }
  }

  if (castableCost01 >= 2 || hasCastableCost2EngineOrCreature) score += 2.5;
  if (castableCreatures >= 1) score += 2.0;
  if (castableCreatures === 0 && castableDrawSpells === 0) score -= 2.5;
  if (situationalSpells >= 3 && castableCreatures === 0) score -= 1.5;

  return score < 6.5;
}

function pickBestWord(view: PlayerView, deps: BotDeps, setup: { min: number; max: number }): string {
  const names = view.myHand
    .map((c) => cardOf(deps, c.cardId)?.name ?? '')
    .filter(Boolean);
  if (setup.max === 1) {
    const counts = new Map<string, number>();
    for (const name of names) {
      for (const ch of name.toLowerCase()) {
        if (/[а-яёa-z]/i.test(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
      }
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return best ?? 'о';
  }
  const tokens = new Map<string, number>();
  for (const name of names) {
    for (const word of name.toLowerCase().split(/[^а-яёa-z0-9]+/i)) {
      if (word.length >= setup.min && word.length <= setup.max) {
        tokens.set(word, (tokens.get(word) ?? 0) + 1);
      }
    }
  }
  const bestWord = [...tokens.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (bestWord) return bestWord;
  const fallback = 'котпеследогнь'.slice(0, Math.max(setup.min, Math.min(setup.max, 3)));
  return fallback;
}

/** Ranked command candidates for a bot, allowing Room to skip a rejected play without ending the turn. */
export function decideBotCandidates(view: PlayerView, deps: BotDeps): Command[] {
  const me = view.players[view.me]!;

  if (view.status === 'mulligan') {
    if (me.mulliganDecision !== null) return [];
    const primary: Command = shouldMulligan(view, deps)
      ? { type: 'mulligan', player: view.me }
      : { type: 'keep_hand', player: view.me };
    return primary.type === 'mulligan'
      ? [primary, { type: 'keep_hand', player: view.me }]
      : [primary];
  }

  if (view.pending && view.pending.player === view.me) {
    return resolvePendingCandidatesForBot(view, deps);
  }

  const heroSetup = deps.catalog.getHero(me.heroId)?.wordSetup;
  if (view.status === 'running' && heroSetup && !view.myWord) {
    return [{ type: 'choose_word', player: view.me, word: pickBestWord(view, deps, heroSetup) }];
  }

  if (view.status !== 'running') return [];
  if (!view.activePlayers.includes(view.me)) return [];
  if (me.battleReady) return [];
  if (view.phase !== 'main') return [];

  if (me.canMulligan && view.round === 1 && shouldMulligan(view, deps)) {
    return [{ type: 'mulligan', player: view.me }];
  }
  if ((me.freeDrawsRemaining ?? 0) > 0 && me.deckCount > 0) {
    return [{ type: 'draw_free', player: view.me }];
  }

  const scored: ScoredCommand[] = [
    ...playCandidates(view, deps),
    ...floopCandidates(view, deps),
    ...heroAbilityCandidates(view, deps),
  ];
  const preserveHellbent =
    !deps.noviceMode &&
    hasHellbentSynergyOnBoard(view, deps) &&
    view.myHand.length <= 1 &&
    canAttackThisTurn(view);
  if (!deps.noviceMode && !preserveHellbent) {
    for (const s of scored) {
      if (isFreeInfoDrawCommand(view, deps, s.command)) {
        s.score += 22; // Information-first: resolve free draw/peek before spending actions
      }
    }
  }
  if (deps.noviceMode) {
    if (me.handCount === 0 && me.actions >= deps.config.extraDrawCost && me.deckCount > 5) {
      scored.push({ score: 10, command: { type: 'draw_extra', player: view.me } });
    }
  } else if (!preserveHellbent && me.actions >= deps.config.extraDrawCost && me.deckCount > 5 && me.handCount < 8) {
    scored.push({ score: 15, command: { type: 'draw_extra', player: view.me } });
  }

  scored.sort((a, b) => b.score - a.score);
  return [...scored.map((s) => s.command), { type: 'go_battle', player: view.me }];
}

function noviceSeedUnit(state: MatchState, botId: string, salt: number): number {
  const p = state.players[botId];
  let h = (state.rng.s ^ Math.imul(state.turn + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
  h = (h ^ Math.imul((p?.actions ?? 0) + 1, 0xc2b2ae35) ^ Math.imul((p?.hand.length ?? 0) + 3, 0x27d4eb2f)) >>> 0;
  for (let i = 0; i < botId.length; i++) {
    h = Math.imul(h ^ botId.charCodeAt(i), 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Shared difficulty dispatcher used identically by server Room and offline LocalMatchEngine:
 * - `master`: full 1.5-ply beam search + int8 neural policy + 100% learned weights.
 * - `standard`: single-step tactical heuristic with moderate learned weights (0.45), no lookahead/policy.
 * - `novice`: zero learned weights, beginner mulligan/draw, noisy plays, occasional skipped optional/extra plays.
 */
export function chooseBotCandidatesForDifficulty(
  state: MatchState,
  botId: string,
  view: PlayerView,
  deps: BotDeps,
  difficulty: BotDifficulty,
): Command[] {
  if (state.status === 'mulligan') {
    const mullDeps =
      difficulty === 'novice'
        ? { ...deps, learnedWeightScale: 0, noviceMode: true }
        : difficulty === 'standard'
          ? { ...deps, learnedWeightScale: 0.45 }
          : deps;
    return decideBotCandidates(view, mullDeps);
  }

  if (difficulty === 'master') {
    return planBotCandidates(state, botId, view, deps);
  }

  if (difficulty === 'standard') {
    return decideBotCandidates(view, { ...deps, learnedWeightScale: 0.45 });
  }

  // Novice: no meta weights, no lookahead, deterministic seeded imperfection.
  const heuristic = decideBotCandidates(view, { ...deps, learnedWeightScale: 0, noviceMode: true });
  if (heuristic.length <= 1) return heuristic;

  // Pending choices: sometimes skip optional triggers or pick a suboptimal target from top 4.
  if (state.pending && state.pending.player === botId) {
    if (state.pending.ask.kind === 'optional') {
      const skipIdx = heuristic.findIndex(
        (c) => c.type === 'resolve_choice' && c.answer.proceed === false,
      );
      if (skipIdx > 0 && noviceSeedUnit(state, botId, 11) < 0.3) {
        const skipCmd = heuristic[skipIdx]!;
        return [skipCmd, ...heuristic.filter((_, i) => i !== skipIdx)];
      }
      return heuristic;
    }
    const poolSize = Math.min(4, heuristic.length);
    const chosenIdx = Math.floor(noviceSeedUnit(state, botId, 17) * poolSize);
    if (chosenIdx > 0) {
      return [heuristic[chosenIdx]!, ...heuristic.filter((_, i) => i !== chosenIdx)];
    }
    return heuristic;
  }

  // Keep mandatory setup/free-draw commands first.
  const first = heuristic[0]!;
  if (first.type === 'mulligan' || first.type === 'choose_word' || first.type === 'draw_free') {
    return heuristic;
  }

  const activePlays = heuristic.filter((c) => c.type !== 'go_battle');
  const endPlays = heuristic.filter((c) => c.type === 'go_battle');
  if (activePlays.length === 0) return heuristic;

  // Rerank active plays with wide seeded jitter so novice varies cards/zones/floops naturally.
  const reordered = activePlays
    .map((cmd, idx) => ({
      cmd,
      // Give base rank a gentle edge while allowing wide swaps across all active options.
      score: (activePlays.length - idx) * 0.45 + noviceSeedUnit(state, botId, 31 + idx * 13) * 4.0,
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.cmd);

  // Beginner occasionally forgets a spare floop or last 1-AP play once a creature is on board.
  const me = state.players[botId];
  const hasBoardCreature = Boolean(me?.zones.some((z) => Boolean(z.creature)));
  if (
    endPlays.length > 0 &&
    hasBoardCreature &&
    (me?.actions ?? 0) <= 1 &&
    noviceSeedUnit(state, botId, 97) < 0.3
  ) {
    return [...endPlays, ...reordered];
  }

  return [...reordered, ...endPlays];
}

/** One command for a bot that needs to act, or null when it should wait. */
export function decideBotCommand(view: PlayerView, deps: BotDeps): Command | null {
  return decideBotCandidates(view, deps)[0] ?? null;
}

export { planBotCandidates, maskStateForBot, evaluateStateForBot } from './bot-planner';
export {
  DEFAULT_EVAL_WEIGHTS,
  ACTIVE_BOT_DATA,
  learnedBoardThreat,
  learnedCardPlayValue,
  learnedPairSynergy,
  learnedHeroCardSynergy,
  type BotEvalWeights,
  type BotTrainedData,
} from './bot-weights';
