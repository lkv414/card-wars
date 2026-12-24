import type {
  AbilitySpec,
  AdditionalCost,
  CardCatalog,
  CardData,
  EffectSpec,
  GameConfig,
  LandType,
  TargetAsk,
} from '@card-wars/domain';
import type { CardView, Command, HandCardView, PlayerView, TargetChoice } from '@card-wars/protocol';

// Server-side bot heuristic (docs/NETWORK.md «Боты»). Purely a function of the
// bot's personal view + public catalog: hidden cards of other players are never used.
// Returns ranked candidate commands so Room can fall back cleanly without skipping a turn.

export interface BotDeps {
  catalog: CardCatalog;
  config: GameConfig;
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
  if (filter.maxCost !== undefined && meta.cost > filter.maxCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(cardId)) return false;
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
  if (!filter) return true;
  if (filter.ready && card.flipped) return false;
  if (filter.flipped === true && !card.flipped) return false;
  if (filter.undamaged === true && card.damage > 0) return false;
  const meta = cardOf(deps, card.cardId);
  // Domain checks card.landType (and counts_as modifiers), NOT the underlying land tile.
  if (filter.landType && meta?.landType !== filter.landType) return false;
  if (filter.zoneLandType && view.players[pid]?.lands[zone]?.type !== filter.zoneLandType) return false;
  if (filter.zoneToken && (view.players[pid]?.lands[zone]?.iceTokens ?? 0) <= 0) return false;
  if (filter.zoneFlipped && !view.players[pid]?.lands[zone]?.flipped) return false;
  if (filter.zoneBuilding && zoneBuildings(view.players[pid]!.zones[zone]!).length === 0) return false;
  if (filter.cardType && meta?.type !== filter.cardType) return false;
  if (filter.maxCost !== undefined && (meta?.cost ?? 99) > filter.maxCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(card.cardId)) return false;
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
  if (abilityKind !== 'spell' && abilityKind !== 'creature') return false;
  const targetPlayer = view.players[targetPid];
  if (!targetPlayer) return false;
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

  if (beneficial) {
    if (!isMine) return -1000;
    if (hasHeal && card.damage === 0 && effs.every((e) => e.op === 'heal')) return -100;
    if (hasUnflip && !card.flipped && effs.every((e) => e.op === 'unflip' || e.op === 'ready_creature')) return -100;
    let score = card.effAttack * 2 + remDef + (hasHeal ? card.damage * 4 : 0);
    if (hasUnflip && card.flipped) score += 25;
    if (!card.flipped) score += 4;
    return score;
  }

  if (isMine) return -1000;
  let score = card.effAttack * 3 + remDef;
  if (facingMine) score += 10;
  if (remDef <= 2) score += 6;
  if (card.damage > 0) score += 3;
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
  let score = (meta.attack ?? 0) + (meta.defense ?? 0) + effCost * 5;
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
    return rankOpponents(view, 'damage').map((playerId) => ({ kind: 'player', playerId }));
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
            score: scoreCreatureTarget(view, pid, z, c, beneficial, ability),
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
          score: 1000 + scoreCreatureTarget(view, opp.player, opp.zone, oppC, beneficial, ability),
          choice: { kind: 'creature', instanceId: oppC.instanceId },
        });
      }
      if (ask.kind === 'lane_creature') {
        const c = me.zones[z]?.creature;
        if (c && !pickedIds.has(c.instanceId) && !seen.has(c.instanceId) && cardPassesAskFilter(view, deps, view.me, z, c, ask.filter)) {
          seen.add(c.instanceId);
          candidates.push({
            score: 500 + scoreCreatureTarget(view, view.me, z, c, beneficial, ability),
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
            score: scoreCreatureTarget(view, pid, z, c, beneficial, ability),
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
            score: scoreCreatureTarget(view, view.me, z, c, beneficial, ability),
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
              score: scoreCreatureTarget(view, opp.player, opp.zone, oppC, beneficial, ability),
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
        const score = scoreCreatureTarget(view, pid, z, c, beneficial, ability);
        candidates.push({ score, choice: { kind: 'creature', instanceId: c.instanceId } });
      }
    }
    // Never target own creatures with harmful effects unless no opponent exists and it's mandatory
    const sorted = candidates.sort((a, b) => b.score - a.score);
    if (ask.kind === 'any_creature' && !beneficial) {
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
    const candidates: Array<{ score: number; choice: TargetChoice }> = [];
    for (let z = 0; z < me.lands.length; z++) {
      const land = me.lands[z]!;
      if (ask.filter?.landType && land.type !== ask.filter.landType) continue;
      if (ask.filter?.ready && land.flipped) continue;
      if (ask.filter?.flipped === true && !land.flipped) continue;
      if (ask.filter?.zoneToken && land.iceTokens <= 0) continue;
      if (pickedLandscapes.has(`${view.me}:${z}`)) continue;
      let score = 0;
      if (isSummon) {
        if (me.zones[z]!.creature === null) score += 20;
        else if (me.zones[z]!.creature!.flipped) score -= 50;
        if (!land.frozen) score += 10;
      } else if (flipDown) {
        score += land.flipped ? -20 : 15;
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
        const ca = cardOf(deps, a.card.cardId)?.cost ?? 0;
        const cb = cardOf(deps, b.card.cardId)?.cost ?? 0;
        return cb - ca;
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
    const sortedHand = [...view.myHand].sort(
      (a, b) => handCardDiscardValue(view, deps, a) - handCardDiscardValue(view, deps, b),
    );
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
      (c) => !usedHand.has(c.instanceId) && (cardOf(deps, c.cardId)?.name ?? '').toLowerCase().includes(needle),
    );
    if (!match) return null;
    usedHand.add(match.instanceId);
    picks.push({ kind: 'card', instanceId: match.instanceId });
  }

  const orName = (cost as AdditionalCost & { discardFromHandOrName?: { count: number; nameCount: number; name: string } }).discardFromHandOrName;
  if (orName) {
    const needle = orName.name.toLowerCase();
    const nameMatches = view.myHand.filter(
      (c) => !usedHand.has(c.instanceId) && (cardOf(deps, c.cardId)?.name ?? '').toLowerCase().includes(needle),
    );
    if (nameMatches.length >= orName.nameCount) {
      for (let i = 0; i < orName.nameCount; i++) {
        usedHand.add(nameMatches[i]!.instanceId);
        picks.push({ kind: 'card', instanceId: nameMatches[i]!.instanceId });
      }
    } else {
      const sortedHand = view.myHand
        .filter((c) => !usedHand.has(c.instanceId))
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
      .map((z) => z.creature)
      .filter((c): c is CardView => c !== null && c.instanceId !== sourceInstanceId)
      .sort((a, b) => (a.effAttack + a.effDefense - a.damage) - (b.effAttack + b.effDefense - b.damage));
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
        const s = scoreCreatureTarget(view, loc.pid, loc.zone, loc.card, beneficial, ability);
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
  const candidates =
    pending.validTargets && pending.validTargets.length > 0
      ? pending.validTargets
      : pickTargetCandidatesForAsk(view, deps, ask, sourceZone, ability, [], abilityKind);
  return candidates.map((choice) => ({
    type: 'resolve_choice',
    player: view.me,
    answer: { targets: [choice] },
  }));
}

function evaluateFloopScore(
  view: PlayerView,
  _deps: BotDeps,
  slot: CardSlot,
  zone: number,
  card: CardView,
  ability: AbilitySpec,
  targets: TargetChoice[],
): number {
  const effs = allEffectsOf(ability);
  let value = 12;
  for (const eff of effs) {
    if (eff.op === 'gain_actions') value += eff.amount * 15;
    else if (eff.op === 'draw_cards') value += 16;
    else if (eff.op === 'deal_damage') value += 12;
    else if (eff.op === 'destroy') value += 22;
    else if (eff.op === 'heal') {
      const targetChoice = targets.find((t) => t.kind === 'creature');
      const targetLoc = targetChoice && targetChoice.kind === 'creature' ? findCreatureInView(view, targetChoice.instanceId) : null;
      if (targetLoc && targetLoc.card.damage === 0) value -= 15;
      else value += 10;
    } else if (eff.op === 'stat_buff') {
      if (eff.duration === 'this_turn' && !canAttackThisTurn(view)) value -= 15;
      else value += 10;
    }
  }
  if (ability.additionalCost?.destroySelf) value -= card.effAttack * 2 + card.effDefense;
  if (ability.additionalCost?.discardFromHand) value -= ability.additionalCost.discardFromHand * 8;
  if (ability.additionalCost?.destroyOwnCreature) value -= 14;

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

function floopCandidates(view: PlayerView, deps: BotDeps): ScoredCommand[] {
  const me = view.players[view.me]!;
  if (isFirstRoundFloopForbidden(view)) return [];
  const out: ScoredCommand[] = [];

  const tryCard = (slot: CardSlot, zone: number, card: CardView) => {
    if (card.flipped) return;
    const meta = cardOf(deps, card.cardId);
    const active = meta?.abilities?.find((a) => a.kind === 'active');
    if (!active || active.conditions?.length) return;
    const cost = active.cost ?? 0;
    if (cost > me.actions) return;

    const costPicks = buildAdditionalCostPicks(view, deps, active.additionalCost, card.instanceId);
    if (costPicks === null) return;

    const interactiveArray = Array.isArray(active.effect);
    const abilityTargets = interactiveArray
      ? []
      : buildTargetsList(view, deps, active.targets, zone, active, slot);
    if (abilityTargets === null) return;

    const score = evaluateFloopScore(view, deps, slot, zone, card, active, abilityTargets);
    if (score <= 0) return;

    const allTargets = [...costPicks, ...abilityTargets];
    out.push({
      score,
      command:
        allTargets.length > 0
          ? { type: 'floop', player: view.me, instanceId: card.instanceId, targets: allTargets }
          : { type: 'floop', player: view.me, instanceId: card.instanceId },
    });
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
  if (active.conditions?.length) return [];

  const cost = active.cost ?? 0;
  if (cost > me.actions) return [];

  const costPicks = buildAdditionalCostPicks(view, deps, active.additionalCost);
  if (costPicks === null) return [];

  const interactiveArray = Array.isArray(active.effect);
  const abilityTargets = interactiveArray
    ? []
    : buildTargetsList(view, deps, active.targets, null, active, 'hero');
  if (abilityTargets === null) return [];

  let score = 18 - cost * 6;
  if (active.additionalCost?.discardFromHand) {
    // Only discard to hero ability (e.g. BMO 1 dmg) if we have spare cards or finish a kill
    const targetCreature = abilityTargets.find((t) => t.kind === 'creature');
    const loc = targetCreature && targetCreature.kind === 'creature' ? findCreatureInView(view, targetCreature.instanceId) : null;
    if (loc && loc.pid === view.me) return [];
    const kills = loc ? (loc.card.effDefense - loc.card.damage <= 1) : false;
    if (!kills && view.myHand.length <= active.additionalCost.discardFromHand) return [];
    score = kills ? 28 : 8;
  }
  if (active.additionalCost?.destroyOwnCreature) {
    score -= 12;
  }
  if (score <= 0) return [];

  const allTargets = [...costPicks, ...abilityTargets];
  return [
    {
      score,
      command:
        allTargets.length > 0
          ? { type: 'hero_ability', player: view.me, targets: allTargets }
          : { type: 'hero_ability', player: view.me },
    },
  ];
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
    (a) => a.conditions?.some((c) => c.kind === 'while_zone_ice_token'),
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
    if (rumbleMatch) {
      score += (effectiveCost - rumbleMatch.cost) * 8 + (newValue - oldValue);
    } else {
      // Only replace on a full board when strictly upgrading
      const hasEmpty = me.zones.some((z, idx) => z.creature === null && (!me.lands[idx]!.frozen || card.frozenBypassZones?.includes(idx)));
      if (hasEmpty || newValue <= oldValue + 2) return null;
      score -= oldValue + 4;
    }
  }

  const opp = opponentZoneForView(view, view.me, zone);
  const oppCreature = opp ? view.players[opp.player]?.zones[opp.zone]?.creature : null;
  if (!oppCreature) {
    score += atk * 2 + 4; // Open lane for face damage
  } else {
    const oppRemDef = Math.max(1, oppCreature.effDefense - oppCreature.damage);
    const oppAtk = oppCreature.effAttack;
    if (oppAtk >= 3 && def > oppAtk) score += 10; // Strong blocker
    if (atk >= oppRemDef && oppAtk < def) score += 12; // Winning trade
    else if (atk < oppRemDef && oppAtk >= def) score -= 8; // Unfavorable lane
  }

  // Land synergy
  if (
    meta.abilities?.some((a) =>
      a.conditions?.some((c) => c.kind === 'while_on_land_type' && c.landType === land.type),
    )
  ) {
    score += 6;
  }
  if (
    zoneBuildings(zState).length > 0 &&
    meta.abilities?.some((a) => a.conditions?.some((c) => c.kind === 'while_zone_has_building'))
  ) {
    score += 6;
  }

  return { score, ...(unfreezeWith ? { unfreezeWith } : {}) };
}

function spellUtilityBonus(view: PlayerView, _deps: BotDeps, meta: CardData, castAbility: AbilitySpec | undefined): number {
  if (!castAbility) return 0;
  const effs = allEffectsOf(castAbility);
  if (effs.length === 0) return 4;
  let bonus = 0;
  for (const eff of effs) {
    if (eff.op === 'heal') {
      const anyDamaged = view.players[view.me]!.zones.some((z) => z.creature && z.creature.damage > 0);
      if (!anyDamaged && effs.every((e) => e.op === 'heal')) return -100;
      bonus += 8;
    } else if (eff.op === 'stat_buff' && eff.duration === 'this_turn' && !canAttackThisTurn(view)) {
      return -100;
    } else if (eff.op === 'draw_cards' || eff.op === 'destroy' || eff.op === 'deal_damage') {
      bonus += 10;
    } else if (eff.op === 'redistribute_damage') {
      const damagedCount = view.players[view.me]!.zones.filter((z) => z.creature && z.creature.damage > 0).length;
      if (damagedCount === 0) return -100;
      bonus += 10;
    } else {
      bonus += 6;
    }
  }
  return bonus + (meta.cost * 5);
}

function playCandidates(view: PlayerView, deps: BotDeps): ScoredCommand[] {
  const me = view.players[view.me]!;
  const out: ScoredCommand[] = [];
  const freeIds = new Set((view as PlayerView & { playableFreeIds?: string[] }).playableFreeIds ?? []);

  for (const card of view.myHand) {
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
      const targets = skipImmediateTargets
        ? []
        : buildTargetsList(view, deps, castAbility?.targets, null, castAbility, 'spell');
      if (targets === null) continue;

      const utility = spellUtilityBonus(view, deps, meta, castAbility);
      if (utility <= 0) continue;
      const allTargets = [...costPicks, ...targets];
      out.push({
        score: 12 + utility,
        command:
          allTargets.length > 0
            ? { type: 'play_card', player: view.me, instanceId: card.instanceId, targets: allTargets }
            : { type: 'play_card', player: view.me, instanceId: card.instanceId },
      });
      continue;
    }

    if (meta.type === 'building') {
      if (baseEffective > me.actions) continue;
      const reqLands = baseEffective === 0 ? 0 : (meta.landType === 'rainbow' ? baseEffective : Math.max(deps.config.landRequirementPerCard, baseEffective));
      if (!view.anyLand && !landRequirementMet(view, deps, meta.landType, reqLands)) continue;
      for (let z = 0; z < me.zones.length; z++) {
        if (me.zones[z]!.building !== null) continue;
        const score = 10 + meta.cost * 6 + (me.zones[z]!.creature ? 4 : 0);
        out.push({
          score,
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
      const score = 16 + (meta.attack ?? 0) * 2 + (meta.defense ?? 0) + meta.cost * 8 + zoned.score;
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

function shouldMulligan(view: PlayerView, deps: BotDeps): boolean {
  let cheapCount = 0;
  let playableCheapCreature = 0;
  for (const card of view.myHand) {
    const meta = cardOf(deps, card.cardId);
    if (!meta) continue;
    if (meta.cost <= 2) {
      cheapCount++;
      const landsOk = view.anyLand || meta.cost === 0 || landRequirementMet(view, deps, meta.landType, meta.cost);
      if (meta.type === 'creature' && landsOk) playableCheapCreature++;
    }
  }
  return cheapCount < 2 || playableCheapCreature === 0;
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

  const scored: ScoredCommand[] = [
    ...playCandidates(view, deps),
    ...floopCandidates(view, deps),
    ...heroAbilityCandidates(view, deps),
  ];
  if (me.actions >= deps.config.extraDrawCost && me.deckCount > 5 && me.handCount < 8) {
    scored.push({ score: 15, command: { type: 'draw_extra', player: view.me } });
  }

  scored.sort((a, b) => b.score - a.score);
  return [...scored.map((s) => s.command), { type: 'go_battle', player: view.me }];
}

/** One command for a bot that needs to act, or null when it should wait. */
export function decideBotCommand(view: PlayerView, deps: BotDeps): Command | null {
  return decideBotCandidates(view, deps)[0] ?? null;
}
