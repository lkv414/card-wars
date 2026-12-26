import { parentPort } from 'node:worker_threads';
import {
  applyCommand,
  createMatch,
  validateDeckRules,
  type AbilitySpec,
  type Command as DomainCommand,
  type EffectSpec,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { cards, catalog, heroes, officialDecks } from '@card-wars/content';
import { config } from '../apps/server/src/config';
import {
  BURN_APPLY_MECHANICS,
  BURN_SCALING_MECHANICS,
  decideBotCandidates,
  planBotCandidates,
  type BotEvalWeights,
} from '../apps/server/src/bot';

type PhysicalLand = Exclude<LandType, 'rainbow'>;

type MechanicTag =
  | 'graveyard_recursion'
  | 'discard_opponent'
  | 'discard_self'
  | 'action_ramp'
  | 'draw_engine'
  | 'burn_engine'
  | 'freeze_ice'
  | 'heal_shield'
  | 'hellbent'
  | 'cross_land'
  | 'sac_death';

const ALL_TAGS: MechanicTag[] = [
  'graveyard_recursion',
  'discard_opponent',
  'discard_self',
  'action_ramp',
  'draw_engine',
  'burn_engine',
  'freeze_ice',
  'heal_shield',
  'hellbent',
  'cross_land',
  'sac_death',
];

interface ArchetypeRecipe {
  name: string;
  tags: MechanicTag[];
}

const PHYSICAL_LANDS: PhysicalLand[] = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'];
const MAX_STEPS_PER_GAME = 220;
const MAX_PAIRS_CARDS_PER_PLAYER = 16;
const MAX_TRIPLES_CARDS_PER_PLAYER = 9;
const MAX_EXPAND_CARDS_PER_PLAYER = 12;
const TRIPLES_PRUNE_THRESHOLD = 250_000;
const QUADS_PRUNE_THRESHOLD = 200_000;
const LOOPS_PRUNE_THRESHOLD = 120_000;

const ALL_LAND_PAIRS: Array<[PhysicalLand, PhysicalLand]> = [];
for (let i = 0; i < PHYSICAL_LANDS.length; i++) {
  for (let j = i + 1; j < PHYSICAL_LANDS.length; j++) {
    ALL_LAND_PAIRS.push([PHYSICAL_LANDS[i]!, PHYSICAL_LANDS[j]!]);
  }
}

// Purely data-driven mechanic recipes (zero hardcoded card IDs).
const ARCHETYPE_RECIPES: ArchetypeRecipe[] = [
  {
    name: 'recursion_discard_ramp',
    tags: ['graveyard_recursion', 'discard_opponent', 'discard_self', 'action_ramp', 'sac_death'],
  },
  {
    name: 'action_tempo_draw',
    tags: ['action_ramp', 'draw_engine', 'graveyard_recursion'],
  },
  {
    name: 'burn_sacrifice',
    tags: ['burn_engine', 'sac_death', 'hellbent', 'action_ramp'],
  },
  {
    name: 'freeze_control',
    tags: ['freeze_ice', 'draw_engine', 'action_ramp'],
  },
  {
    name: 'cross_land_aggro',
    tags: ['cross_land', 'action_ramp', 'draw_engine'],
  },
  {
    name: 'heal_grind',
    tags: ['heal_shield', 'draw_engine', 'graveyard_recursion'],
  },
  {
    name: 'discard_lock',
    tags: ['discard_opponent', 'graveyard_recursion', 'draw_engine', 'discard_self'],
  },
];

interface DeckSpec {
  heroId: string;
  lands: PhysicalLand[];
  cards: string[];
  archetype?: string;
}

type SeedPopulationJob = {
  job: 'seed_population';
  count: number;
  seed: number;
};

type EvolveEvalJob = {
  job: 'evolve_eval';
  decks: DeckSpec[];
  pairs: Array<[number, number, number]>;
};

type BreedPopulationJob = {
  job: 'breed_population';
  elites: DeckSpec[];
  targetSize: number;
  seed: number;
  comboPackages?: string[][];
  cardPower?: Record<string, number>;
};

type KothSeedChallengersJob = {
  job: 'koth_seed_challengers';
  king: DeckSpec;
  count: number;
  seed: number;
  hallOfFame?: DeckSpec[];
  comboPackages?: string[][];
  cardPower?: Record<string, number>;
};

type PolishSeedVariantsJob = {
  job: 'polish_seed_variants';
  base: DeckSpec;
  elites?: DeckSpec[];
  count: number;
  seed: number;
  lockLands?: boolean;
  cardPower: Record<string, number>;
  pairSynergies?: Record<string, number>;
  comboPackages?: string[][];
};

type LandSeedVariantsJob = {
  job: 'land_seed_variants';
  targetLand: PhysicalLand;
  count: number;
  seed: number;
  elites?: DeckSpec[];
  seedDecks?: DeckSpec[];
  preferredHeroes?: string[];
  cardPower: Record<string, number>;
  pairSynergies?: Record<string, number>;
  heroCardSynergies?: Record<string, number>;
  comboPackages?: string[][];
};

type LandFocusStatsJob = {
  job: 'land_focus_stats';
  targetLand: PhysicalLand;
  count: number;
  seedOffset: number;
  mode?: 'intra_land' | 'mixed';
  metaBosses: DeckSpec[];
  seedDecks?: DeckSpec[];
  cardPower?: Record<string, number>;
};

type KothEvalTask = {
  idx: number;
  vsKingPairs: number;
  vsFieldPairs: number;
  seed: number;
};

type KothEvalJob = {
  job: 'koth_eval';
  challengers: DeckSpec[];
  king: DeckSpec;
  hallOfFame: DeckSpec[];
  tasks: KothEvalTask[];
  usePlanner?: boolean;
};

type KothTitleMatchJob = {
  job: 'koth_title_match';
  challenger: DeckSpec;
  king: DeckSpec;
  pairsCount: number;
  seedOffset: number;
  usePlanner?: boolean;
};

type KothGauntletJob = {
  job: 'koth_gauntlet';
  king: DeckSpec;
  opponents: Array<{ label: string; deck: DeckSpec }>;
  pairsPerOpponent: number;
  seedOffset: number;
  usePlanner?: boolean;
};

type StatsJob = {
  job: 'stats';
  count: number;
  seedOffset: number;
  mode: 'fast' | 'planner';
  seedDecks?: DeckSpec[];
  kothDecks?: DeckSpec[];
  archetypeChampions?: DeckSpec[];
  humanDecks?: DeckSpec[];
  comboPackages?: string[][];
  cardPower?: Record<string, number>;
  expandTriples?: string[];
  runtimeWeights?: Partial<BotEvalWeights>;
};

type SpsaEvalJob = {
  job: 'spsa_eval';
  pairsCount: number;
  seedOffset: number;
  weightsA: BotEvalWeights;
  weightsB: BotEvalWeights;
  decks?: DeckSpec[];
};

type WorkerJob =
  | SeedPopulationJob
  | EvolveEvalJob
  | BreedPopulationJob
  | KothSeedChallengersJob
  | PolishSeedVariantsJob
  | LandSeedVariantsJob
  | LandFocusStatsJob
  | KothEvalJob
  | KothTitleMatchJob
  | KothGauntletJob
  | StatsJob
  | SpsaEvalJob;

interface WorkerEnvelope {
  reqId: number;
  payload: WorkerJob;
}

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rand: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function sortedPairKey(a: PhysicalLand, b: PhysicalLand): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function landMixSignature(lands: PhysicalLand[]): string {
  const counts = new Map<PhysicalLand, number>();
  for (const l of lands) counts.set(l, (counts.get(l) ?? 0) + 1);
  if (counts.size === 4) return '4-distinct';
  if (counts.size === 3) return '3-distinct';
  return [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .map(([l, n]) => `${l}x${n}`)
    .join('+');
}

// --- Data-driven Mechanic Tagging & Cross-Land Bridge Graph (ZERO hardcoded card IDs) ---

function tagEffects(effs: EffectSpec[], out: Set<MechanicTag>): void {
  for (const eff of effs) {
    switch (eff.op) {
      case 'return_from_discard':
      case 'play_from_discard':
      case 'attach_card':
        out.add('graveyard_recursion');
        break;
      case 'opponent_discards':
      case 'discard_top_deck':
        out.add('discard_opponent');
        break;
      case 'discard_from_hand':
      case 'discard_chosen':
        out.add('discard_self');
        break;
      case 'gain_actions':
      case 'grant_discount':
      case 'arm_free_play':
        out.add('action_ramp');
        break;
      case 'draw_cards':
      case 'reveal_until':
      case 'reveal_deck_top':
      case 'peek_deck_top':
      case 'resolve_peek_discard_draw':
        out.add('draw_engine');
        break;
      case 'burn_creature':
        out.add('burn_engine');
        break;
      case 'freeze_land':
      case 'freeze_creature':
      case 'remove_token':
      case 'transfer_token':
        out.add('freeze_ice');
        break;
      case 'heal':
      case 'gain_shield':
      case 'guard_player':
      case 'damage_cap':
        out.add('heal_shield');
        break;
      case 'attack_mod':
        if (eff.multiplier && eff.multiplier > 1) out.add('cross_land');
        if (eff.landType) out.add('cross_land');
        break;
      case 'stat_buff':
        if (eff.multiplier && eff.multiplier > 1) out.add('cross_land');
        if (typeof eff.amount === 'object' && eff.amount !== null && eff.amount.kind === 'per_discard') {
          out.add('discard_self');
          out.add('graveyard_recursion');
        }
        break;
      case 'destroy_own_n':
        out.add('sac_death');
        break;
      case 'repeat_effect':
        tagEffects([eff.effect], out);
        break;
      default:
        break;
    }
  }
}

function tagAbilities(abs: AbilitySpec[] | undefined, out: Set<MechanicTag>): void {
  if (!abs) return;
  for (const ab of abs) {
    if (ab.trigger === 'on_death' || ab.trigger === 'on_leave_play') {
      out.add('sac_death');
    }
    if (ab.trigger === 'on_burn') out.add('burn_engine');
    if (ab.trigger === 'on_freeze' || ab.trigger === 'on_ice_token_removed') out.add('freeze_ice');
    if (ab.trigger === 'on_return_to_hand') out.add('graveyard_recursion');
    if (ab.trigger === 'on_card_discarded') {
      out.add('discard_opponent');
      out.add('discard_self');
    }
    if (ab.trigger === 'on_heal') out.add('heal_shield');
    if (ab.additionalCost) {
      if (ab.additionalCost.destroySelf || ab.additionalCost.destroyOwnCreature || ab.additionalCost.destroyOwnBuilding) {
        out.add('sac_death');
      }
      if (ab.additionalCost.discardFromHand || ab.additionalCost.discardFromHandName) {
        out.add('discard_self');
      }
    }
    if (ab.targets) {
      for (const t of ab.targets) {
        if (t.kind === 'own_discard_card' || t.kind === 'any_discard_card') {
          out.add('graveyard_recursion');
        }
      }
    }
    if (ab.conditions) {
      for (const c of ab.conditions) {
        if (c.kind === 'while_discard_count' || c.kind === 'if_discard_count') {
          out.add('discard_self');
          out.add('graveyard_recursion');
        }
        if (c.kind === 'while_lane_ice_token' || c.kind === 'while_zone_ice_token' || c.kind === 'while_team_creature_on_token_land') {
          out.add('freeze_ice');
        }
        if (c.kind === 'while_on_land_type' || c.kind === 'while_distinct_lands') {
          out.add('cross_land');
        }
        if (c.kind === 'while_opponents_hand_empty') out.add('discard_opponent');
        if (c.kind === 'while_any_player_hand_at_most') out.add('hellbent');
      }
    }
    const mech = ab.mechanic ?? '';
    if (mech) {
      if (/burn|flame|lava|fire|volcan|molten|ash|conflagrat|torch|pyro/i.test(mech)) out.add('burn_engine');
      if (/freeze|ice|frost|glacier|snow|avalanche|token/i.test(mech)) out.add('freeze_ice');
      if (/resurrect|return|discard_to_return|replay|grave/i.test(mech)) out.add('graveyard_recursion');
      if (/mill|discard/i.test(mech)) out.add('discard_opponent');
      if (/action|discount|free/i.test(mech)) out.add('action_ramp');
      if (/draw|peek|reveal/i.test(mech)) out.add('draw_engine');
      if (/heal|shield|prevent_damage/i.test(mech)) out.add('heal_shield');
      if (/smoldering|geyser|erupting|ash_construct|phoenix_fire_storm/i.test(mech)) out.add('hellbent');
      if (/sacrifice|death/i.test(mech)) out.add('sac_death');
    }
    if (ab.effect) {
      tagEffects(Array.isArray(ab.effect) ? ab.effect : [ab.effect], out);
    }
  }
}

function extractCrossLandRefs(abilities: AbilitySpec[] | undefined, ownLand: LandType): {
  refs: Set<PhysicalLand>;
  wantsDistinct: boolean;
} {
  const refs = new Set<PhysicalLand>();
  let wantsDistinct = false;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec.kind === 'while_distinct_lands' || rec.kind === 'per_distinct_lands') {
      wantsDistinct = true;
    }
    if (rec.kind === 'per_lands' && !rec.landType) {
      wantsDistinct = true;
    }
    for (const [k, v] of Object.entries(rec)) {
      if ((k === 'landType' || k === 'zoneLandType') && typeof v === 'string' && v !== 'rainbow' && v !== 'chosen') {
        const pl = v as PhysicalLand;
        if (PHYSICAL_LANDS.includes(pl) && pl !== ownLand) {
          refs.add(pl);
        }
      } else {
        walk(v);
      }
    }
  };
  walk(abilities);
  return { refs, wantsDistinct };
}

const cardTags = new Map<string, Set<MechanicTag>>();
const cardsByLand = new Map<LandType, string[]>();
const landTagCounts = new Map<PhysicalLand, Map<MechanicTag, number>>();
const bridgePairs = new Map<string, string[]>();
const distinctLandCards: string[] = [];

for (const lt of PHYSICAL_LANDS) {
  landTagCounts.set(lt, new Map());
}

for (const c of cards) {
  if (c.type === 'companion') continue;
  const list = cardsByLand.get(c.landType) ?? [];
  list.push(c.id);
  cardsByLand.set(c.landType, list);

  const tags = new Set<MechanicTag>();
  tagAbilities(c.abilities, tags);
  if (c.cost === 0 && (c.abilities?.length ?? 0) > 0) {
    tags.add('action_ramp');
  }
  cardTags.set(c.id, tags);

  const { refs, wantsDistinct } = extractCrossLandRefs(c.abilities, c.landType);
  if (wantsDistinct) {
    distinctLandCards.push(c.id);
    tags.add('cross_land');
  }
  if (refs.size > 0) {
    tags.add('cross_land');
    if (c.landType !== 'rainbow') {
      for (const targetLand of refs) {
        const pk = sortedPairKey(c.landType as PhysicalLand, targetLand);
        const arr = bridgePairs.get(pk) ?? [];
        arr.push(c.id);
        bridgePairs.set(pk, arr);
      }
    } else {
      // Rainbow card referencing a physical land pairs well with every other physical land.
      for (const targetLand of refs) {
        for (const other of PHYSICAL_LANDS) {
          if (other === targetLand) continue;
          const pk = sortedPairKey(targetLand, other);
          const arr = bridgePairs.get(pk) ?? [];
          arr.push(c.id);
          bridgePairs.set(pk, arr);
        }
      }
    }
  }

  if (c.landType !== 'rainbow') {
    const lmap = landTagCounts.get(c.landType as PhysicalLand);
    if (lmap) {
      for (const t of tags) {
        lmap.set(t, (lmap.get(t) ?? 0) + 1);
      }
    }
  }
}

const heroTags = new Map<string, Set<MechanicTag>>();
for (const h of heroes) {
  const tags = new Set<MechanicTag>();
  const abs: AbilitySpec[] = [];
  if (h.ability) abs.push(h.ability);
  if (h.abilities) abs.push(...h.abilities);
  tagAbilities(abs, tags);
  heroTags.set(h.id, tags);
}

const officialSpecs: DeckSpec[] = officialDecks.map((od) => ({
  heroId: od.heroId,
  lands: [...od.lands] as PhysicalLand[],
  cards: [...od.deck],
  archetype: `official:${od.id}`,
}));

function primaryLandOf(deck: DeckSpec): PhysicalLand {
  const counts = new Map<PhysicalLand, number>();
  for (const l of deck.lands) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'corn';
}

function tagOverlapScore(tags: Set<MechanicTag> | undefined, recipeTags: MechanicTag[]): number {
  if (!tags || tags.size === 0) return 0;
  let score = 0;
  for (let i = 0; i < recipeTags.length; i++) {
    if (tags.has(recipeTags[i]!)) {
      score += i === 0 ? 4 : i === 1 ? 3 : 2;
    }
  }
  return score;
}

function chooseLandsForRecipe(
  recipe: ArchetypeRecipe,
  rand: () => number,
  avoidLand?: PhysicalLand,
): PhysicalLand[] {
  const ranked = PHYSICAL_LANDS.map((lt) => {
    const lmap = landTagCounts.get(lt)!;
    let density = 0;
    for (let i = 0; i < recipe.tags.length; i++) {
      const cnt = lmap.get(recipe.tags[i]!) ?? 0;
      density += cnt * (i === 0 ? 1.8 : i === 1 ? 1.3 : 0.9);
    }
    if (avoidLand && lt === avoidLand) density *= 0.15;
    return { lt, density: density * (0.75 + rand() * 0.5) };
  }).sort((a, b) => b.density - a.density);

  const primary = ranked[rand() < 0.72 ? 0 : Math.min(2, Math.floor(rand() * 3))]!.lt;
  const rSplit = rand();
  if (rSplit < 0.42) {
    return [primary, primary, primary, primary];
  }
  const rest = ranked.filter((x) => x.lt !== primary);
  const secondary = rest[rand() < 0.7 ? 0 : Math.floor(rand() * Math.min(4, rest.length))]!.lt;
  if (rSplit < 0.62) {
    return [primary, primary, primary, secondary];
  }
  if (rSplit < 0.88) {
    return [primary, primary, secondary, secondary];
  }
  const tertiary = rest.filter((x) => x.lt !== secondary)[Math.floor(rand() * Math.max(1, rest.length - 1))]!.lt;
  if (rSplit < 0.95) {
    return [primary, primary, secondary, tertiary];
  }
  const fourth = rest.filter((x) => x.lt !== secondary && x.lt !== tertiary)[Math.floor(rand() * Math.max(1, rest.length - 2))]!.lt;
  return [primary, secondary, tertiary, fourth];
}

function chooseHeroForRecipe(
  recipe: ArchetypeRecipe,
  rand: () => number,
  avoidHeroId?: string,
): string {
  const pool = avoidHeroId ? heroes.filter((h) => h.id !== avoidHeroId) : heroes;
  const scored = pool.map((h) => ({
    id: h.id,
    score: tagOverlapScore(heroTags.get(h.id), recipe.tags) + rand() * 2.5,
  })).sort((a, b) => b.score - a.score);
  const poolSize = Math.min(scored.length, rand() < 0.75 ? 8 : 24);
  return scored[Math.floor(rand() * poolSize)]!.id;
}

function buildArchetypeDeckWithOptions(
  recipe: ArchetypeRecipe,
  rand: () => number,
  opts?: {
    forcedLands?: PhysicalLand[];
    avoidLand?: PhysicalLand;
    avoidHeroId?: string;
    cardPower?: Record<string, number>;
  },
): DeckSpec {
  const lands = opts?.forcedLands ? [...opts.forcedLands] : chooseLandsForRecipe(recipe, rand, opts?.avoidLand);
  const heroId = chooseHeroForRecipe(recipe, rand, opts?.avoidHeroId);
  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const power = opts?.cardPower;

  const scoredCards: Array<{ id: string; type: string; cost: number; tagScore: number; score: number }> = [];
  for (const c of cards) {
    if (c.type === 'companion' || !landSet.has(c.landType)) continue;
    const tScore = tagOverlapScore(cardTags.get(c.id), recipe.tags);
    const statScore = c.type === 'creature' ? ((c.attack ?? 0) + (c.defense ?? 0)) * 0.45 : 0;
    const curveScore = c.cost === 0 ? 3.5 : c.cost === 1 ? 3.0 : c.cost === 2 ? 2.0 : Math.max(0, 1.5 - (c.cost - 2) * 0.8);
    const countOfLand = c.landType === 'rainbow' ? 4 : lands.filter((l) => l === c.landType).length;
    const reliability = c.cost > 0 && c.landType !== 'rainbow' && countOfLand < c.cost ? -6.0 : (c.cost > 0 && c.landType !== 'rainbow' && countOfLand < 2 ? -2.0 : 0);
    const empPower = power ? (power[c.id] ?? 0) * 0.25 : 0;
    const total = tScore * 2.4 + statScore + curveScore + reliability + empPower + rand() * 4.2;
    scoredCards.push({ id: c.id, type: c.type, cost: c.cost, tagScore: tScore, score: total });
  }
  scoredCards.sort((a, b) => b.score - a.score);

  const counts = new Map<string, number>();
  const deck: string[] = [];
  let creatures = 0;
  let spells = 0;
  let buildings = 0;
  const maxCreatures = 22 + Math.floor(rand() * 7);
  const maxSpells = 8 + Math.floor(rand() * 7);
  const maxBuildings = 3 + Math.floor(rand() * 4);

  const addCopies = (entry: (typeof scoredCards)[number], ignoreTypeCap: boolean) => {
    if (deck.length >= config.deckSize) return;
    if (!ignoreTypeCap) {
      if (entry.type === 'creature' && creatures >= maxCreatures) return;
      if (entry.type === 'spell' && spells >= maxSpells) return;
      if (entry.type === 'building' && buildings >= maxBuildings) return;
    }
    let targetCopies: number;
    if (entry.tagScore >= 3 && entry.cost <= 2) {
      const r = rand();
      targetCopies = r < 0.55 ? 3 : r < 0.90 ? 2 : 1;
    } else if (entry.tagScore >= 1 && entry.cost <= 2) {
      const r = rand();
      targetCopies = r < 0.30 ? 3 : r < 0.78 ? 2 : 1;
    } else if (entry.cost >= 3) {
      targetCopies = rand() < 0.40 ? 2 : 1;
    } else {
      const r = rand();
      targetCopies = r < 0.20 ? 3 : r < 0.60 ? 2 : 1;
    }
    targetCopies = Math.min(config.copyLimit, targetCopies);

    for (let k = 0; k < targetCopies && deck.length < config.deckSize; k++) {
      const cur = counts.get(entry.id) ?? 0;
      if (cur >= config.copyLimit) break;
      if (!ignoreTypeCap) {
        if (entry.type === 'creature' && creatures >= maxCreatures) break;
        if (entry.type === 'spell' && spells >= maxSpells) break;
        if (entry.type === 'building' && buildings >= maxBuildings) break;
      }
      counts.set(entry.id, cur + 1);
      deck.push(entry.id);
      if (entry.type === 'creature') creatures++;
      else if (entry.type === 'spell') spells++;
      else if (entry.type === 'building') buildings++;
    }
  };

  // 35% chance to pre-seed 2-4 strong buildings so stats/KOTH explore building value & synergies.
  if (rand() < 0.35) {
    const bPool = scoredCards.filter((e) => e.type === 'building');
    const bGoal = Math.min(maxBuildings, 2 + Math.floor(rand() * 3));
    for (const entry of bPool) {
      if (buildings >= bGoal || deck.length >= config.deckSize) break;
      addCopies(entry, false);
    }
  }

  for (const entry of scoredCards) {
    if (deck.length >= config.deckSize) break;
    addCopies(entry, false);
  }
  if (deck.length < config.deckSize) {
    for (const entry of scoredCards) {
      if (deck.length >= config.deckSize) break;
      addCopies(entry, true);
    }
  }

  const candidate: DeckSpec = { heroId, lands, cards: deck, archetype: recipe.name };
  const issues = validateDeckRules(candidate, { config, catalog });
  if (issues.length === 0) return candidate;
  return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

function buildArchetypeDeck(recipe: ArchetypeRecipe, rand: () => number, cardPower?: Record<string, number>): DeckSpec {
  return buildArchetypeDeckWithOptions(recipe, rand, cardPower ? { cardPower } : undefined);
}

/**
 * Full cross-land matrix builder:
 * - Covers ALL 21 2-land pairs (2+2 / 3+1) seeded with matching bridge cards.
 * - Covers 3-land (2+1+1) and 4-distinct-land (1+1+1+1) mixes seeded with distinct-land payoff cards.
 * - Respects land-cost playability (never floods unplayable cost-2+ cards into a 1-copy splash).
 */
function buildCrossLandDeck(rand: () => number, cardPower?: Record<string, number>): DeckSpec {
  const mode = rand();
  let lands: PhysicalLand[];
  let seedIds: string[] = [];
  let label: string;

  if (mode < 0.72) {
    // One of all 21 physical land pairs
    const [a, b] = ALL_LAND_PAIRS[Math.floor(rand() * ALL_LAND_PAIRS.length)]!;
    const pk = sortedPairKey(a, b);
    const bridges = bridgePairs.get(pk) ?? [];
    lands = rand() < 0.65 ? [a, a, b, b] : (rand() < 0.5 ? [a, a, a, b] : [b, b, b, a]);
    seedIds = shuffle(bridges, rand).slice(0, 4);
    label = `cross:${a}+${b}`;
  } else if (mode < 0.88) {
    // 3 distinct lands (2+1+1)
    const picked = shuffle(PHYSICAL_LANDS, rand).slice(0, 3);
    lands = [picked[0]!, picked[0]!, picked[1]!, picked[2]!];
    seedIds = shuffle(distinctLandCards, rand).slice(0, 4);
    label = `cross:3-distinct`;
  } else {
    // 4 distinct lands (1+1+1+1)
    lands = shuffle(PHYSICAL_LANDS, rand).slice(0, 4);
    seedIds = shuffle(distinctLandCards, rand).slice(0, 5);
    label = `cross:4-distinct`;
  }

  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const landCounts = new Map<PhysicalLand, number>();
  for (const l of lands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);

  const heroId = heroes[Math.floor(rand() * heroes.length)]!.id;
  const counts = new Map<string, number>();
  const deck: string[] = [];

  for (const sid of seedIds) {
    const meta = catalog.getCard(sid);
    if (!meta || meta.type === 'companion' || !landSet.has(meta.landType)) continue;
    if (meta.landType !== 'rainbow' && meta.cost > (landCounts.get(meta.landType as PhysicalLand) ?? 0)) continue;
    const copies = Math.min(config.copyLimit, rand() < 0.5 ? 2 : 3);
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(sid) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(sid, cur + 1);
      deck.push(sid);
    }
  }

  // Ensure every selected physical land has at least 2 playable cards so the land is truly used.
  const scoredRest: Array<{ id: string; cost: number; land: LandType; score: number }> = [];
  for (const c of cards) {
    if (c.type === 'companion' || !landSet.has(c.landType) || counts.has(c.id)) continue;
    const avail = c.landType === 'rainbow' ? 4 : (landCounts.get(c.landType as PhysicalLand) ?? 0);
    if (c.cost > 0 && c.landType !== 'rainbow' && c.cost > avail) continue;
    const emp = cardPower ? (cardPower[c.id] ?? 0) * 0.35 : 0;
    const curve = c.cost === 0 ? 3.2 : c.cost === 1 ? 2.8 : c.cost === 2 ? 1.6 : 0.6;
    const isCross = cardTags.get(c.id)?.has('cross_land') ? 2.2 : 0;
    scoredRest.push({ id: c.id, cost: c.cost, land: c.landType, score: emp + curve + isCross + rand() * 5.0 });
  }
  scoredRest.sort((a, b) => b.score - a.score);

  for (const lt of landCounts.keys()) {
    const ltCards = scoredRest.filter((x) => x.land === lt);
    let added = 0;
    for (const entry of ltCards) {
      if (added >= 2 || deck.length >= config.deckSize) break;
      const copies = entry.cost <= 1 ? (rand() < 0.5 ? 2 : 1) : 1;
      for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
        const cur = counts.get(entry.id) ?? 0;
        if (cur >= config.copyLimit) break;
        counts.set(entry.id, cur + 1);
        deck.push(entry.id);
        added++;
      }
    }
  }

  for (const entry of scoredRest) {
    if (deck.length >= config.deckSize) break;
    const r = rand();
    const copies = entry.cost <= 2 ? (r < 0.28 ? 3 : r < 0.72 ? 2 : 1) : (r < 0.3 ? 2 : 1);
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(entry.id) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(entry.id, cur + 1);
      deck.push(entry.id);
    }
  }

  const candidate: DeckSpec = { heroId, lands, cards: deck, archetype: label };
  if (validateDeckRules(candidate, { config, catalog }).length === 0) return candidate;
  return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

/** Build a deck centered around a discovered 2- to 5-card combo package (data-driven, zero hardcoded IDs). */
function buildComboPackageDeck(
  pkg: string[],
  rand: () => number,
  cardPower?: Record<string, number>,
  avoidHeroId?: string,
): DeckSpec | null {
  const pkgCards = pkg
    .map((id) => catalog.getCard(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c && c.type !== 'companion'));
  if (pkgCards.length < 2) return null;

  const reqLands = new Map<PhysicalLand, number>();
  const combinedTags = new Set<MechanicTag>();
  for (const c of pkgCards) {
    if (c.landType !== 'rainbow') {
      const lt = c.landType as PhysicalLand;
      reqLands.set(lt, Math.max(reqLands.get(lt) ?? 0, Math.max(1, c.cost)));
    }
    const t = cardTags.get(c.id);
    if (t) for (const tag of t) combinedTags.add(tag);
  }

  const lands: PhysicalLand[] = [];
  for (const [lt, need] of reqLands.entries()) {
    const add = Math.min(need, 4 - lands.length);
    for (let i = 0; i < add; i++) lands.push(lt);
  }
  const existing = [...reqLands.keys()];
  const fillLand: PhysicalLand =
    existing.length > 0
      ? existing[Math.floor(rand() * existing.length)]!
      : PHYSICAL_LANDS[Math.floor(rand() * PHYSICAL_LANDS.length)]!;
  while (lands.length < 4) {
    if (lands.length === 3 && rand() < 0.35 && existing.length === 1) {
      const splash = PHYSICAL_LANDS.filter((l) => l !== fillLand)[Math.floor(rand() * (PHYSICAL_LANDS.length - 1))]!;
      lands.push(splash);
    } else {
      lands.push(fillLand);
    }
  }
  if (lands.length !== 4) return null;

  const recipeTags = [...combinedTags];
  const heroPool = avoidHeroId ? heroes.filter((h) => h.id !== avoidHeroId) : heroes;
  const heroScored = heroPool.map((h) => ({
    id: h.id,
    score: tagOverlapScore(heroTags.get(h.id), recipeTags) + rand() * 3.0,
  })).sort((a, b) => b.score - a.score);
  const heroId = heroScored[Math.floor(rand() * Math.min(10, heroScored.length))]!.id;

  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const landCounts = new Map<PhysicalLand, number>();
  for (const l of lands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);

  const counts = new Map<string, number>();
  const deck: string[] = [];

  for (const c of pkgCards) {
    if (!landSet.has(c.landType)) return null;
    if (c.landType !== 'rainbow' && c.cost > (landCounts.get(c.landType as PhysicalLand) ?? 0)) return null;
    const copies = Math.min(config.copyLimit, rand() < 0.65 ? 3 : 2);
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(c.id) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(c.id, cur + 1);
      deck.push(c.id);
    }
  }

  const scoredRest: Array<{ id: string; cost: number; score: number }> = [];
  for (const c of cards) {
    if (c.type === 'companion' || !landSet.has(c.landType) || counts.has(c.id)) continue;
    const avail = c.landType === 'rainbow' ? 4 : (landCounts.get(c.landType as PhysicalLand) ?? 0);
    if (c.cost > 0 && c.landType !== 'rainbow' && c.cost > avail) continue;
    const tScore = tagOverlapScore(cardTags.get(c.id), recipeTags);
    const emp = cardPower ? (cardPower[c.id] ?? 0) * 0.45 : 0;
    const statScore = c.type === 'creature' ? ((c.attack ?? 0) + (c.defense ?? 0)) * 0.35 : 0;
    const curveScore = c.cost === 0 ? 3.0 : c.cost === 1 ? 2.8 : c.cost === 2 ? 1.8 : Math.max(0, 1.0 - (c.cost - 2) * 0.6);
    scoredRest.push({ id: c.id, cost: c.cost, score: tScore * 1.8 + emp + statScore + curveScore + rand() * 5.0 });
  }
  scoredRest.sort((a, b) => b.score - a.score);

  for (const entry of scoredRest) {
    if (deck.length >= config.deckSize) break;
    const r = rand();
    const copies = entry.cost <= 2 ? (r < 0.3 ? 3 : r < 0.72 ? 2 : 1) : (r < 0.3 ? 2 : 1);
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(entry.id) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(entry.id, cur + 1);
      deck.push(entry.id);
    }
  }

  const label = `combo:${pkgCards.length}c`;
  const candidate: DeckSpec = { heroId, lands, cards: deck, archetype: label };
  return validateDeckRules(candidate, { config, catalog }).length === 0 ? candidate : null;
}

/** Cross-land / cross-mechanic explorer: tests rare cards & unusual combinations across all 843 cards. */
function buildComboExplorerDeck(rand: () => number): DeckSpec {
  const landA = PHYSICAL_LANDS[Math.floor(rand() * PHYSICAL_LANDS.length)]!;
  const landB = rand() < 0.6
    ? PHYSICAL_LANDS.filter((l) => l !== landA)[Math.floor(rand() * (PHYSICAL_LANDS.length - 1))]
    : undefined;
  const lands: PhysicalLand[] = landB
    ? (rand() < 0.35 ? [landA, landA, landA, landB] : [landA, landA, landB, landB])
    : [landA, landA, landA, landA];
  const tagA = ALL_TAGS[Math.floor(rand() * ALL_TAGS.length)]!;
  const tagB = ALL_TAGS[Math.floor(rand() * ALL_TAGS.length)]!;
  const recipe: ArchetypeRecipe = {
    name: `explore:${tagA}+${tagB}`,
    tags: tagA === tagB ? [tagA] : [tagA, tagB],
  };
  const heroId = heroes[Math.floor(rand() * heroes.length)]!.id;
  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const pool = shuffle(
    cards.filter((c) => c.type !== 'companion' && landSet.has(c.landType)),
    rand,
  );
  pool.sort((a, b) => {
    const sa = tagOverlapScore(cardTags.get(a.id), recipe.tags) + rand() * 8;
    const sb = tagOverlapScore(cardTags.get(b.id), recipe.tags) + rand() * 8;
    return sb - sa;
  });

  const counts = new Map<string, number>();
  const deck: string[] = [];
  for (const c of pool) {
    if (deck.length >= config.deckSize) break;
    const r = rand();
    const copies = r < 0.38 ? 1 : r < 0.78 ? 2 : 3;
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(c.id) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(c.id, cur + 1);
      deck.push(c.id);
    }
  }
  const candidate: DeckSpec = { heroId, lands, cards: deck, archetype: recipe.name };
  if (validateDeckRules(candidate, { config, catalog }).length === 0) return candidate;
  return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

function recipeForDeck(deck: DeckSpec): ArchetypeRecipe | undefined {
  if (!deck.archetype) return undefined;
  return ARCHETYPE_RECIPES.find((r) => r.name === deck.archetype);
}

function legalPoolForLands(lands: PhysicalLand[]): string[] {
  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const out: string[] = [];
  for (const lt of landSet) {
    const list = cardsByLand.get(lt);
    if (list) out.push(...list);
  }
  return out;
}

/** True if any card in the deck rewards controlling distinct land types (unfiltered). */
function hasDistinctLandPayoff(deckCards: string[]): boolean {
  for (const cid of deckCards) {
    const meta = catalog.getCard(cid);
    if (!meta) continue;
    for (const ab of meta.abilities ?? []) {
      for (const cond of ab.conditions ?? []) {
        if (cond.kind === 'while_distinct_lands') return true;
      }
      const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
      for (const eff of effs) {
        if (eff.op === 'stat_buff' && typeof eff.amount === 'object' && eff.amount !== null) {
          if (eff.amount.kind === 'per_distinct_lands') return true;
          if (eff.amount.kind === 'per_lands' && !eff.amount.landType) return true;
        }
      }
    }
  }
  return false;
}

/** Collect card counts, paid card counts (cost >= 1), and explicit land references per physical land. */
function analyzeDeckLands(lands: PhysicalLand[], deckCards: string[]): {
  primaryLand: PhysicalLand;
  countsByLand: Map<PhysicalLand, number>;
  paidCountsByLand: Map<PhysicalLand, number>;
  referencedLands: Set<PhysicalLand>;
} {
  const slotCounts = new Map<PhysicalLand, number>();
  for (const lt of lands) slotCounts.set(lt, (slotCounts.get(lt) ?? 0) + 1);
  const countsByLand = new Map<PhysicalLand, number>();
  const paidCountsByLand = new Map<PhysicalLand, number>();
  const referencedLands = new Set<PhysicalLand>();

  const noteRef = (lt: LandType | undefined) => {
    if (!lt || lt === 'rainbow') return;
    referencedLands.add(lt as PhysicalLand);
  };

  for (const cid of deckCards) {
    const meta = catalog.getCard(cid);
    if (!meta) continue;
    if (meta.landType !== 'rainbow') {
      const pl = meta.landType as PhysicalLand;
      countsByLand.set(pl, (countsByLand.get(pl) ?? 0) + 1);
      if ((meta.cost ?? 0) >= 1) {
        paidCountsByLand.set(pl, (paidCountsByLand.get(pl) ?? 0) + 1);
      }
    }
    for (const ab of meta.abilities ?? []) {
      for (const cond of ab.conditions ?? []) {
        if (
          cond.kind === 'while_on_land_type' ||
          cond.kind === 'while_own_creature_on_land_type' ||
          cond.kind === 'while_land_count' ||
          cond.kind === 'if_payload_land_type' ||
          cond.kind === 'if_payload_zone_land_type'
        ) {
          noteRef(cond.landType);
        }
      }
      const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
      for (const eff of effs) {
        if (eff.op === 'attack_mod' && eff.landType) noteRef(eff.landType);
        else if (eff.op === 'land_count_mod' && eff.landType) noteRef(eff.landType);
        else if (eff.op === 'stat_buff' && typeof eff.amount === 'object' && eff.amount !== null) {
          if (eff.amount.kind === 'per_lands' && eff.amount.landType) noteRef(eff.amount.landType);
        }
      }
    }
  }

  let primaryLand: PhysicalLand = lands[0]!;
  let bestSlots = slotCounts.get(primaryLand) ?? 0;
  let bestCards = countsByLand.get(primaryLand) ?? 0;
  for (const lt of lands) {
    const sc = slotCounts.get(lt) ?? 0;
    const cc = countsByLand.get(lt) ?? 0;
    if (sc > bestSlots || (sc === bestSlots && cc > bestCards)) {
      primaryLand = lt;
      bestSlots = sc;
      bestCards = cc;
    }
  }
  return { primaryLand, countsByLand, paidCountsByLand, referencedLands };
}

/**
 * Splash-land justification gate: every non-primary land must have either
 * >= 4 paid cards (cost >= 1) of that land, an explicit land-type payoff,
 * or the deck must carry a distinct-land-type payoff.
 */
function isSplashJustified(lands: PhysicalLand[], deckCards: string[]): boolean {
  const unique = new Set(lands);
  if (unique.size <= 1) return true;
  if (hasDistinctLandPayoff(deckCards)) return true;
  const { primaryLand, paidCountsByLand, referencedLands } = analyzeDeckLands(lands, deckCards);
  for (const lt of unique) {
    if (lt === primaryLand) continue;
    const paid = paidCountsByLand.get(lt) ?? 0;
    if (paid < 4 && !referencedLands.has(lt)) return false;
  }
  return true;
}

/**
 * Replace any dead or unjustified splash lands with the deck's primary land unless a card
 * cares about distinct land diversity (e.g. while_distinct_lands / per_distinct_lands).
 */
function pruneUnusedLands(lands: PhysicalLand[], deckCards: string[]): PhysicalLand[] {
  if (new Set(lands).size <= 1) return lands;
  if (hasDistinctLandPayoff(deckCards)) return lands;
  const { primaryLand, paidCountsByLand, referencedLands } = analyzeDeckLands(lands, deckCards);
  const keepLands = new Set<PhysicalLand>([primaryLand]);
  for (const lt of lands) {
    if (lt === primaryLand) continue;
    const paid = paidCountsByLand.get(lt) ?? 0;
    if (paid >= 4 || referencedLands.has(lt)) keepLands.add(lt);
  }
  return lands.map((lt) => (keepLands.has(lt) ? lt : primaryLand));
}

const FREEZE_PRODUCER_MECHANIC_RE = /freeze|ice_token|avalanche_leopard|ghost_bunny|thin_ice/i;

function cardFreezesOrPlacesIceToken(cardId: string): boolean {
  const meta = catalog.getCard(cardId);
  if (!meta) return false;
  for (const ab of meta.abilities ?? []) {
    if (ab.mechanic && FREEZE_PRODUCER_MECHANIC_RE.test(ab.mechanic)) return true;
    const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
    for (const eff of effs) {
      if ((eff as { op?: string }).op === 'freeze_land' || (eff as { op?: string }).op === 'add_ice_token') return true;
    }
  }
  return false;
}

function cardIsIceTokenConsumerOnly(cardId: string): boolean {
  if (cardFreezesOrPlacesIceToken(cardId)) return false;
  const meta = catalog.getCard(cardId);
  if (!meta) return false;
  for (const ab of meta.abilities ?? []) {
    for (const cond of ab.conditions ?? []) {
      if (cond.kind === 'while_zone_ice_token') return true;
    }
    const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
    for (const eff of effs) {
      if ((eff as { filter?: { zoneToken?: boolean } }).filter?.zoneToken) return true;
    }
  }
  return false;
}

function heroFreezesOrPlacesIceToken(heroId: string): boolean {
  const hero = catalog.getHero(heroId);
  if (!hero) return false;
  const abs = [...(hero.ability ? [hero.ability] : []), ...(hero.abilities ?? [])];
  for (const ab of abs) {
    if (ab.mechanic && FREEZE_PRODUCER_MECHANIC_RE.test(ab.mechanic)) return true;
    const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
    for (const eff of effs) {
      if ((eff as { op?: string }).op === 'freeze_land' || (eff as { op?: string }).op === 'add_ice_token') return true;
    }
  }
  return false;
}

function deckHasFreezeSource(heroId: string, deckCards: string[]): boolean {
  if (heroFreezesOrPlacesIceToken(heroId)) return true;
  return deckCards.some((cid) => cardFreezesOrPlacesIceToken(cid));
}

function cardAppliesBurn(cardId: string): boolean {
  const meta = catalog.getCard(cardId);
  if (!meta) return false;
  for (const ab of meta.abilities ?? []) {
    if (ab.mechanic && BURN_APPLY_MECHANICS.has(ab.mechanic)) return true;
    const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
    for (const eff of effs) {
      const op = (eff as { op?: string }).op;
      if (op === 'burn_creature' || op === 'burn_player') return true;
    }
  }
  return false;
}

function cardIsBurnPayoffOnly(cardId: string): boolean {
  if (cardAppliesBurn(cardId)) return false;
  const meta = catalog.getCard(cardId);
  if (!meta) return false;
  for (const ab of meta.abilities ?? []) {
    if (ab.mechanic && BURN_SCALING_MECHANICS.has(ab.mechanic)) return true;
  }
  return false;
}

function heroAppliesBurn(heroId: string): boolean {
  const hero = catalog.getHero(heroId);
  if (!hero) return false;
  const abs = [...(hero.ability ? [hero.ability] : []), ...(hero.abilities ?? [])];
  for (const ab of abs) {
    if (ab.mechanic && BURN_APPLY_MECHANICS.has(ab.mechanic)) return true;
    const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
    for (const eff of effs) {
      const op = (eff as { op?: string }).op;
      if (op === 'burn_creature' || op === 'burn_player') return true;
    }
  }
  return false;
}

function deckHasBurnSource(heroId: string, deckCards: string[]): boolean {
  if (heroAppliesBurn(heroId)) return true;
  return deckCards.some((cid) => cardAppliesBurn(cid));
}

/** True if a synergy payoff card has zero enablers in this hero+deck (e.g. Snow Avalanche with no freeze). */
function isCardDeadInDeck(heroId: string, deckCards: string[], cardId: string): boolean {
  if (cardIsIceTokenConsumerOnly(cardId) && !deckHasFreezeSource(heroId, deckCards)) return true;
  if (cardIsBurnPayoffOnly(cardId) && !deckHasBurnSource(heroId, deckCards)) return true;
  return false;
}

/** Strip dead-synergy cards and refill to deckSize from legal, non-dead cards. */
function stripDeadSynergyCards(
  heroId: string,
  lands: PhysicalLand[],
  deckCards: string[],
  rand: () => number,
  cardPower?: Record<string, number>,
): string[] {
  const hasFreeze = deckHasFreezeSource(heroId, deckCards);
  const hasBurn = deckHasBurnSource(heroId, deckCards);
  const kept: string[] = [];
  const counts = new Map<string, number>();
  let removed = 0;

  for (const cid of deckCards) {
    const deadIce = !hasFreeze && cardIsIceTokenConsumerOnly(cid);
    const deadBurn = !hasBurn && cardIsBurnPayoffOnly(cid);
    if (deadIce || deadBurn) {
      removed++;
      continue;
    }
    kept.push(cid);
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  if (removed === 0 && kept.length >= config.deckSize) return kept;

  const landCounts = new Map<PhysicalLand, number>();
  for (const lt of lands) landCounts.set(lt, (landCounts.get(lt) ?? 0) + 1);

  const isLegalRefill = (cid: string): boolean => {
    const c = catalog.getCard(cid);
    if (!c || c.type === 'companion') return false;
    if (c.landType !== 'rainbow' && c.cost > (landCounts.get(c.landType) ?? 0)) return false;
    if (!hasFreeze && cardIsIceTokenConsumerOnly(cid)) return false;
    if (!hasBurn && cardIsBurnPayoffOnly(cid)) return false;
    return true;
  };

  // Prefer bumping strong existing cards in the deck first, then top legal cards.
  const existingCandidates = [...counts.keys()]
    .filter((cid) => (counts.get(cid) ?? 0) < config.copyLimit && isLegalRefill(cid))
    .sort((a, b) => (cardPower?.[b] ?? 0) - (cardPower?.[a] ?? 0));

  for (const cid of existingCandidates) {
    while (kept.length < config.deckSize && (counts.get(cid) ?? 0) < config.copyLimit && rand() < 0.7) {
      kept.push(cid);
      counts.set(cid, (counts.get(cid) ?? 0) + 1);
    }
  }

  const legalPool = legalPoolForLands(lands).filter(isLegalRefill);
  if (cardPower) {
    legalPool.sort((a, b) => (cardPower[b] ?? 0) - (cardPower[a] ?? 0));
  } else {
    shuffle(legalPool, rand);
  }

  for (const cid of legalPool) {
    while (kept.length < config.deckSize && (counts.get(cid) ?? 0) < config.copyLimit) {
      kept.push(cid);
      counts.set(cid, (counts.get(cid) ?? 0) + 1);
    }
    if (kept.length >= config.deckSize) break;
  }

  return kept;
}

function repairDeckForLands(heroId: string, lands: PhysicalLand[], rawCards: string[], rand: () => number, archetype?: string): DeckSpec {
  const landSet = new Set<LandType>([...lands, 'rainbow']);
  const counts = new Map<string, number>();
  const valid: string[] = [];
  for (const cid of rawCards) {
    if (valid.length >= config.deckSize) break;
    const meta = catalog.getCard(cid);
    if (!meta || meta.type === 'companion' || !landSet.has(meta.landType)) continue;
    const cur = counts.get(cid) ?? 0;
    if (cur >= config.copyLimit) continue;
    counts.set(cid, cur + 1);
    valid.push(cid);
  }
  const pool = shuffle(legalPoolForLands(lands), rand);
  for (const cid of pool) {
    if (valid.length >= config.deckSize) break;
    const cur = counts.get(cid) ?? 0;
    if (cur >= config.copyLimit) continue;
    counts.set(cid, cur + 1);
    valid.push(cid);
  }
  const cleanedLands = pruneUnusedLands(lands, valid);
  const droppedAny = cleanedLands.some((lt, idx) => lt !== lands[idx]);
  let cleanedCards = valid;
  if (droppedAny) {
    const cleanedSet = new Set<LandType>([...cleanedLands, 'rainbow']);
    const cCounts = new Map<string, number>();
    cleanedCards = [];
    for (const cid of valid) {
      const meta = catalog.getCard(cid);
      if (!meta || !cleanedSet.has(meta.landType)) continue;
      const cur = cCounts.get(cid) ?? 0;
      if (cur >= config.copyLimit) continue;
      cCounts.set(cid, cur + 1);
      cleanedCards.push(cid);
    }
    const refillPool = shuffle(legalPoolForLands(cleanedLands), rand);
    for (const cid of refillPool) {
      if (cleanedCards.length >= config.deckSize) break;
      const cur = cCounts.get(cid) ?? 0;
      if (cur >= config.copyLimit) continue;
      cCounts.set(cid, cur + 1);
      cleanedCards.push(cid);
    }
  }
  cleanedCards = stripDeadSynergyCards(heroId, cleanedLands, cleanedCards, rand);
  const cleanedCandidate: DeckSpec = { heroId, lands: cleanedLands, cards: cleanedCards, archetype };
  if (validateDeckRules(cleanedCandidate, { config, catalog }).length === 0) {
    return cleanedCandidate;
  }
  const candidate: DeckSpec = { heroId, lands, cards: valid, archetype };
  return validateDeckRules(candidate, { config, catalog }).length === 0
    ? candidate
    : officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

function mutateDeckSmart(base: DeckSpec, rand: () => number, cardPower?: Record<string, number>): DeckSpec {
  let nextHero = base.heroId;
  let nextLands = [...base.lands];
  const nextCards = [...base.cards];
  const recipe = recipeForDeck(base);

  if (rand() < 0.22) {
    nextHero = recipe ? chooseHeroForRecipe(recipe, rand) : heroes[Math.floor(rand() * heroes.length)]!.id;
  }

  if (rand() < 0.18) {
    const countsByLand = new Map<PhysicalLand, number>();
    for (const l of nextLands) countsByLand.set(l, (countsByLand.get(l) ?? 0) + 1);
    const unique = [...countsByLand.entries()].sort((a, b) => b[1] - a[1]);
    const main = unique[0]![0];
    if (unique.length === 1) {
      const splash = PHYSICAL_LANDS.filter((l) => l !== main)[Math.floor(rand() * (PHYSICAL_LANDS.length - 1))]!;
      nextLands = rand() < 0.5 ? [main, main, main, splash] : [main, main, splash, splash];
    } else {
      const sec = unique[1]![0];
      const r = rand();
      if (r < 0.35) nextLands = [main, main, main, main];
      else if (r < 0.68) nextLands = [main, main, main, sec];
      else if (r < 0.90) nextLands = [main, main, sec, sec];
      else {
        const rest = PHYSICAL_LANDS.filter((l) => l !== main && l !== sec);
        const third = rest[Math.floor(rand() * rest.length)]!;
        nextLands = [main, main, sec, third];
      }
    }
  }

  const landSet = new Set<LandType>([...nextLands, 'rainbow']);
  const pool = legalPoolForLands(nextLands);
  const tagPool = recipe
    ? pool.filter((id) => tagOverlapScore(cardTags.get(id), recipe.tags) > 0)
    : [];

  const counts = new Map<string, number>();
  for (const cid of nextCards) counts.set(cid, (counts.get(cid) ?? 0) + 1);

  const copyShifts = rand() < 0.7 ? 1 + Math.floor(rand() * 2) : 0;
  const distinctInDeck = [...counts.keys()];
  for (let i = 0; i < copyShifts && distinctInDeck.length >= 2; i++) {
    const dropIdx = Math.floor(rand() * nextCards.length);
    const dropId = nextCards[dropIdx]!;
    const boostCandidates = distinctInDeck.filter((id) => id !== dropId && (counts.get(id) ?? 0) < config.copyLimit && landSet.has(catalog.getCard(id)?.landType ?? 'rainbow'));
    if (boostCandidates.length === 0) break;
    const boostId = boostCandidates[Math.floor(rand() * boostCandidates.length)]!;
    counts.set(dropId, Math.max(0, (counts.get(dropId) ?? 1) - 1));
    counts.set(boostId, (counts.get(boostId) ?? 0) + 1);
    nextCards[dropIdx] = boostId;
  }

  const swaps = 1 + Math.floor(rand() * 4);
  for (let i = 0; i < swaps && nextCards.length > 0 && pool.length > 0; i++) {
    const idx = Math.floor(rand() * nextCards.length);
    const removed = nextCards[idx]!;
    const useTagPool = tagPool.length > 0 && rand() < 0.55;
    const src = useTagPool ? tagPool : pool;
    let replacement: string;
    if (cardPower && rand() < 0.45) {
      let bestId = src[Math.floor(rand() * src.length)]!;
      let bestPow = cardPower[bestId] ?? 0;
      for (let t = 0; t < 3; t++) {
        const cand = src[Math.floor(rand() * src.length)]!;
        const p = cardPower[cand] ?? 0;
        if (p > bestPow) {
          bestPow = p;
          bestId = cand;
        }
      }
      replacement = bestId;
    } else {
      replacement = src[Math.floor(rand() * src.length)]!;
    }
    const cur = counts.get(replacement) ?? 0;
    if (cur >= config.copyLimit) continue;
    counts.set(removed, Math.max(0, (counts.get(removed) ?? 1) - 1));
    counts.set(replacement, cur + 1);
    nextCards[idx] = replacement;
  }

  return repairDeckForLands(nextHero, nextLands, nextCards, rand, base.archetype);
}

function crossoverDecks(a: DeckSpec, b: DeckSpec, rand: () => number): DeckSpec {
  const heroId = rand() < 0.5 ? a.heroId : b.heroId;
  const lands = rand() < 0.5 ? [...a.lands] : [...b.lands];
  const combined = [...shuffle(a.cards, rand).slice(0, 22), ...shuffle(b.cards, rand).slice(0, 22)];
  const archetype = rand() < 0.5 ? a.archetype : b.archetype;
  return repairDeckForLands(heroId, lands, combined, rand, archetype);
}

function runSeedPopulationJob(job: SeedPopulationJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const decks: DeckSpec[] = [];
  const officialCount = Math.min(4, Math.floor(job.count * 0.2), officialSpecs.length);
  const pickedOfficials = shuffle(officialSpecs, rand).slice(0, officialCount);
  decks.push(...pickedOfficials);

  let recipeIdx = 0;
  while (decks.length < job.count) {
    if (decks.length % 5 === 4) {
      decks.push(buildCrossLandDeck(rand));
    } else {
      const recipe = ARCHETYPE_RECIPES[recipeIdx % ARCHETYPE_RECIPES.length]!;
      recipeIdx++;
      decks.push(buildArchetypeDeck(recipe, rand));
    }
  }
  return { decks };
}

function runBreedPopulationJob(job: BreedPopulationJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const elites = job.elites.slice(0, job.targetSize);
  const next: DeckSpec[] = elites.map((e) => ({ ...e, lands: [...e.lands], cards: [...e.cards] }));
  const immigrants = Math.max(2, Math.floor((job.targetSize - elites.length) * 0.18));
  const immigrantStart = job.targetSize - immigrants;
  const pkgs = job.comboPackages ?? [];

  while (next.length < job.targetSize) {
    if (next.length >= immigrantStart || elites.length === 0) {
      const r = rand();
      if (pkgs.length > 0 && r < 0.35) {
        const pkg = pkgs[Math.floor(rand() * pkgs.length)]!;
        const built = buildComboPackageDeck(pkg, rand, job.cardPower);
        if (built) {
          next.push(built);
          continue;
        }
      }
      if (r < 0.65) {
        next.push(buildCrossLandDeck(rand, job.cardPower));
      } else {
        const recipe = ARCHETYPE_RECIPES[Math.floor(rand() * ARCHETYPE_RECIPES.length)]!;
        next.push(rand() < 0.25 ? buildComboExplorerDeck(rand) : buildArchetypeDeck(recipe, rand, job.cardPower));
      }
      continue;
    }
    const r = rand();
    if (r < 0.35 && elites.length >= 2) {
      const a = elites[Math.floor(rand() * elites.length)]!;
      const b = elites[Math.floor(rand() * elites.length)]!;
      next.push(mutateDeckSmart(crossoverDecks(a, b, rand), rand, job.cardPower));
    } else {
      const parent = elites[Math.floor(rand() * elites.length)]!;
      next.push(mutateDeckSmart(parent, rand, job.cardPower));
    }
  }
  return { decks: next };
}

function runKothSeedChallengersJob(job: KothSeedChallengersJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const kingLand = primaryLandOf(job.king);
  const kingHero = job.king.heroId;
  const decks: DeckSpec[] = [];
  const pkgs = job.comboPackages ?? [];

  let recipeIdx = 0;
  for (const lt of PHYSICAL_LANDS) {
    if (decks.length >= job.count) break;
    const recipeMono = ARCHETYPE_RECIPES[(recipeIdx++) % ARCHETYPE_RECIPES.length]!;
    decks.push(buildArchetypeDeckWithOptions(recipeMono, rand, {
      forcedLands: [lt, lt, lt, lt],
      avoidHeroId: lt === kingLand ? undefined : kingHero,
      cardPower: job.cardPower,
    }));
    if (decks.length >= job.count) break;
    const splash = PHYSICAL_LANDS.filter((x) => x !== lt)[Math.floor(rand() * (PHYSICAL_LANDS.length - 1))]!;
    const recipeHyb = ARCHETYPE_RECIPES[(recipeIdx++) % ARCHETYPE_RECIPES.length]!;
    const hybLands: PhysicalLand[] = rand() < 0.5 ? [lt, lt, lt, splash] : [lt, lt, splash, splash];
    decks.push(buildArchetypeDeckWithOptions(recipeHyb, rand, {
      forcedLands: hybLands,
      avoidHeroId: lt === kingLand ? kingHero : undefined,
      cardPower: job.cardPower,
    }));
  }

  const comboTarget = Math.min(job.count, decks.length + Math.max(2, Math.floor(job.count * 0.25)));
  let comboTries = 0;
  while (decks.length < comboTarget && pkgs.length > 0 && comboTries < comboTarget * 4) {
    comboTries++;
    const pkg = pkgs[Math.floor(rand() * pkgs.length)]!;
    const built = buildComboPackageDeck(pkg, rand, job.cardPower, rand() < 0.7 ? kingHero : undefined);
    if (built) decks.push(built);
  }

  const hof = job.hallOfFame ?? [];
  while (decks.length < job.count) {
    const r = rand();
    if (hof.length > 1 && r < 0.25) {
      const prev = hof[1 + Math.floor(rand() * (hof.length - 1))]!;
      decks.push(mutateDeckSmart(prev, rand, job.cardPower));
    } else if (r < 0.50) {
      decks.push(buildCrossLandDeck(rand, job.cardPower));
    } else if (r < 0.68) {
      decks.push(mutateDeckSmart(job.king, rand, job.cardPower));
    } else if (r < 0.85) {
      decks.push(buildComboExplorerDeck(rand));
    } else {
      const recipe = ARCHETYPE_RECIPES[(recipeIdx++) % ARCHETYPE_RECIPES.length]!;
      decks.push(buildArchetypeDeckWithOptions(recipe, rand, {
        avoidLand: kingLand,
        avoidHeroId: kingHero,
        cardPower: job.cardPower,
      }));
    }
  }
  return { decks };
}

function actorOf(state: MatchState): string | null {
  if (state.status === 'mulligan') {
    return state.order.find((pid) => state.mulliganDecisions[pid] === undefined) ?? null;
  }
  if (state.pending) return state.pending.player;
  if (state.status === 'running') {
    return state.activePlayers.find((pid) => !state.players[pid]!.battleReady) ?? null;
  }
  return null;
}

function playSingleFastGame(
  deps: { config: typeof config; catalog: typeof catalog; evalWeights?: Partial<BotEvalWeights> },
  d1: DeckSpec,
  d2: DeckSpec,
  seed: number,
): { winner: string | null; turns: number } {
  let state = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
      { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
    ],
    seed,
  }).state;

  let steps = 0;
  while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
    const actor = actorOf(state);
    if (!actor) break;
    const view = viewFor(deps, state, actor, { skipCombatForecast: true });
    const cands = decideBotCandidates(view, deps);
    let moved = false;
    for (const cmd of cands) {
      const res = applyCommand(state, cmd as DomainCommand, deps);
      if (res.ok) {
        state = res.state;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }

  return { winner: state.winners?.[0] ?? null, turns: state.turn };
}

function playSinglePlannerGame(
  deps: { config: typeof config; catalog: typeof catalog; evalWeights?: Partial<BotEvalWeights> },
  d1: DeckSpec,
  d2: DeckSpec,
  seed: number,
): { winner: string | null; turns: number } {
  let state = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
      { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
    ],
    seed,
  }).state;

  let steps = 0;
  while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
    const actor = actorOf(state);
    if (!actor) break;
    const view = viewFor(deps, state, actor);
    const cands = state.status === 'running'
      ? planBotCandidates(state, actor, view, deps)
      : decideBotCandidates(view, deps);
    let moved = false;
    for (const cmd of cands) {
      const res = applyCommand(state, cmd as DomainCommand, deps);
      if (res.ok) {
        state = res.state;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }

  return { winner: state.winners?.[0] ?? null, turns: state.turn };
}

function runEvolveEvalJob(job: EvolveEvalJob) {
  const deps = { config, catalog };
  const stats: Array<[number, number, number]> = job.decks.map(() => [0, 0, 0]);
  let gamesPlayed = 0;
  let errors = 0;

  for (const [idxA, idxB, seed] of job.pairs) {
    const dA = job.decks[idxA];
    const dB = job.decks[idxB];
    if (!dA || !dB) continue;
    for (const aIsP1 of [true, false]) {
      try {
        const res = aIsP1
          ? playSingleFastGame(deps, dA, dB, seed)
          : playSingleFastGame(deps, dB, dA, seed + 1);
        gamesPlayed++;
        const sA = stats[idxA]!;
        const sB = stats[idxB]!;
        sA[1] += 1;
        sB[1] += 1;
        sA[2] += res.turns;
        sB[2] += res.turns;
        if (res.winner === 'p1') {
          if (aIsP1) sA[0] += 1;
          else sB[0] += 1;
        } else if (res.winner === 'p2') {
          if (aIsP1) sB[0] += 1;
          else sA[0] += 1;
        }
      } catch {
        errors++;
      }
    }
  }
  return { stats, gamesPlayed, errors };
}

function runPolishSeedVariantsJob(job: PolishSeedVariantsJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const heroId = job.base.heroId;
  const elites = job.elites && job.elites.length > 0 ? job.elites : [job.base];
  const pairSyn = job.pairSynergies ?? {};
  const pkgs = job.comboPackages ?? [];

  const deckKey = (d: DeckSpec): string =>
    `${[...d.lands].sort().join(',')}:${[...d.cards].sort().join(',')}`;

  const seen = new Set<string>([deckKey(job.base)]);
  const out: DeckSpec[] = [];

  const landFreq = new Map<PhysicalLand, number>();
  for (const lt of job.base.lands) landFreq.set(lt, (landFreq.get(lt) ?? 0) + 1);
  const uniqueLands = [...landFreq.entries()].sort((a, b) => b[1] - a[1]).map(([lt]) => lt);

  // Top-10 highest cardPower distinct cards in base form the synergy core.
  const baseUnique = [...new Set(job.base.cards)];
  baseUnique.sort((a, b) => (job.cardPower[b] ?? 0) - (job.cardPower[a] ?? 0));
  const baseCore = baseUnique.slice(0, 10);

  const pairBoost = (cardId: string, coreIds: string[]): number => {
    let best = 0;
    for (const cid of coreIds) {
      if (cid === cardId) continue;
      const v1 = pairSyn[`${cardId}|${cid}`];
      if (v1 !== undefined && v1 > best) best = v1;
      const v2 = pairSyn[`${cid}|${cardId}`];
      if (v2 !== undefined && v2 > best) best = v2;
    }
    return best * 0.5;
  };

  const poolCache = new Map<string, string[]>();
  const zeroPoolCache = new Map<string, string[]>();
  const rankPool = (lands: PhysicalLand[]): string[] => {
    const cacheKey = [...lands].sort().join(',');
    const cached = poolCache.get(cacheKey);
    if (cached) return cached;
    const landCounts = new Map<PhysicalLand, number>();
    for (const lt of lands) landCounts.set(lt, (landCounts.get(lt) ?? 0) + 1);
    const legal = legalPoolForLands(lands).filter((id) => {
      const c = catalog.getCard(id);
      if (!c || c.type === 'companion') return false;
      if (c.landType === 'rainbow') return true;
      return c.cost <= (landCounts.get(c.landType) ?? 0);
    });
    legal.sort((a, b) => {
      const ca = catalog.getCard(a);
      const cb = catalog.getCard(b);
      const sa = (job.cardPower[a] ?? 0) + pairBoost(a, baseCore) + (ca && ca.cost <= 1 ? 1.5 : 0);
      const sb = (job.cardPower[b] ?? 0) + pairBoost(b, baseCore) + (cb && cb.cost <= 1 ? 1.5 : 0);
      return sb - sa;
    });
    poolCache.set(cacheKey, legal);
    return legal;
  };
  const rankZeroCostPool = (lands: PhysicalLand[]): string[] => {
    const cacheKey = [...lands].sort().join(',');
    const cached = zeroPoolCache.get(cacheKey);
    if (cached) return cached;
    const zeros = rankPool(lands).filter((id) => catalog.getCard(id)?.cost === 0);
    zeroPoolCache.set(cacheKey, zeros);
    return zeros;
  };

  const makeCounts = (cards: string[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const id of cards) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  };

  const removeCopies = (cards: string[], counts: Map<string, number>, cardId: string, maxRemove: number): number => {
    let removed = 0;
    for (let i = cards.length - 1; i >= 0 && removed < maxRemove; i--) {
      if (cards[i] === cardId) {
        cards.splice(i, 1);
        removed++;
      }
    }
    if (removed > 0) {
      const next = (counts.get(cardId) ?? 0) - removed;
      if (next <= 0) counts.delete(cardId);
      else counts.set(cardId, next);
    }
    return removed;
  };

  const addCopies = (cards: string[], counts: Map<string, number>, cardId: string, amount: number): number => {
    let added = 0;
    while (added < amount && cards.length < config.deckSize) {
      const cur = counts.get(cardId) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(cardId, cur + 1);
      cards.push(cardId);
      added++;
    }
    return added;
  };

  const pickLegal = (rankedPool: string[], topN: number): string => {
    const lim = Math.min(rankedPool.length, topN);
    return rankedPool[Math.floor(rand() * lim)]!;
  };

  const pickReplacement = (rankedPool: string[], zeroPool: string[], droppedCost: number): string => {
    if (droppedCost === 0 && zeroPool.length > 0 && rand() < 0.78) {
      return pickLegal(zeroPool, 14);
    }
    return pickLegal(rankedPool, 30);
  };

  const maxTries = job.count * 10;
  let tries = 0;

  // Seed a cleaned version of job.base right away so dead-synergy cards (e.g. Snow Avalanche with no freeze) are immediately purged.
  const cleanedBaseCards = stripDeadSynergyCards(heroId, job.base.lands, job.base.cards, rand, job.cardPower);
  const cleanedBase: DeckSpec = { heroId, lands: [...job.base.lands], cards: cleanedBaseCards, archetype: job.base.archetype };
  if (validateDeckRules(cleanedBase, { config, catalog }).length === 0 && deckKey(cleanedBase) !== deckKey(job.base)) {
    const ck = deckKey(cleanedBase);
    seen.add(ck);
    out.push(cleanedBase);
  }

  while (out.length < job.count && tries < maxTries) {
    tries++;

    // 80% keep base lands; 20% test balanced [u0,u0,u1,u1] split when 2 distinct lands (unless lockLands).
    const nextLands: PhysicalLand[] =
      !job.lockLands && uniqueLands.length === 2 && rand() < 0.2
        ? [uniqueLands[0]!, uniqueLands[0]!, uniqueLands[1]!, uniqueLands[1]!]
        : [...job.base.lands];
    const landCounts = new Map<PhysicalLand, number>();
    for (const lt of nextLands) landCounts.set(lt, (landCounts.get(lt) ?? 0) + 1);
    const rankedPool = rankPool(nextLands);
    const zeroPool = rankZeroCostPool(nextLands);
    if (rankedPool.length === 0) break;

    const isCastableOnNext = (id: string): boolean => {
      const c = catalog.getCard(id);
      if (!c || c.type === 'companion') return false;
      if (c.landType === 'rainbow') return true;
      return c.cost <= (landCounts.get(c.landType) ?? 0);
    };

    const source = elites.length > 0 && rand() < 0.35
      ? elites[Math.floor(rand() * elites.length)]!
      : job.base;
    const nextCards = [...source.cards];
    const counts = makeCounts(nextCards);

    // Drop any card no longer castable on the chosen land split before applying op.
    for (const id of [...counts.keys()]) {
      if (!isCastableOnNext(id)) removeCopies(nextCards, counts, id, config.copyLimit);
    }

    const sortWeakest = (): string[] =>
      [...counts.keys()].sort((a, b) => (job.cardPower[a] ?? 0) - (job.cardPower[b] ?? 0));
    const sortStrongest = (): string[] =>
      [...counts.keys()].sort((a, b) => (job.cardPower[b] ?? 0) - (job.cardPower[a] ?? 0));

    const roll = rand();
    if (roll >= 0.9 && elites.length >= 2) {
      // Op 5: Elite crossover (~10%)
      const idxA = Math.floor(rand() * elites.length);
      let idxB = Math.floor(rand() * (elites.length - 1));
      if (idxB >= idxA) idxB += 1;
      const ca = makeCounts(elites[idxA]!.cards);
      const cb = makeCounts(elites[idxB]!.cards);
      nextCards.length = 0;
      counts.clear();
      for (const [id, na] of ca.entries()) {
        if (!isCastableOnNext(id)) continue;
        const shared = Math.min(na, cb.get(id) ?? 0);
        if (shared > 0) addCopies(nextCards, counts, id, shared);
      }
      const unionWeighted: Array<{ id: string; w: number }> = [];
      for (const id of new Set([...ca.keys(), ...cb.keys()])) {
        if (!isCastableOnNext(id)) continue;
        const maxNeeded = Math.max(ca.get(id) ?? 0, cb.get(id) ?? 0) - (counts.get(id) ?? 0);
        for (let k = 0; k < maxNeeded; k++) {
          unionWeighted.push({ id, w: Math.max(1, (job.cardPower[id] ?? 0) + 12) });
        }
      }
      while (nextCards.length < config.deckSize && unionWeighted.length > 0) {
        const totalW = unionWeighted.reduce((s, x) => s + x.w, 0);
        let pick = rand() * totalW;
        let chosenIdx = unionWeighted.length - 1;
        for (let i = 0; i < unionWeighted.length; i++) {
          pick -= unionWeighted[i]!.w;
          if (pick <= 0) {
            chosenIdx = i;
            break;
          }
        }
        const chosen = unionWeighted.splice(chosenIdx, 1)[0]!;
        addCopies(nextCards, counts, chosen.id, 1);
      }
      // One small ballast swap.
      const weak = sortWeakest();
      if (weak.length > 0) {
        const dropId = weak[Math.floor(rand() * Math.min(4, weak.length))]!;
        const droppedCost = catalog.getCard(dropId)?.cost ?? 1;
        removeCopies(nextCards, counts, dropId, 1);
        for (let t = 0; t < 12 && nextCards.length < config.deckSize; t++) {
          addCopies(nextCards, counts, pickReplacement(rankedPool, zeroPool, droppedCost), 1);
        }
      }
    } else if (roll < 0.3) {
      // Op 1: Full playset ballast replacement (~30%)
      const weak = sortWeakest();
      if (weak.length > 0) {
        const dropId = weak[Math.floor(rand() * Math.min(6, weak.length))]!;
        const droppedCost = catalog.getCard(dropId)?.cost ?? 1;
        const dropped = removeCopies(nextCards, counts, dropId, config.copyLimit);
        const useOneCard = rand() < 0.55;
        for (let t = 0; t < 20 && nextCards.length < config.deckSize; t++) {
          const cand = pickReplacement(rankedPool, zeroPool, droppedCost);
          if (cand === dropId) continue;
          const need = config.deckSize - nextCards.length;
          addCopies(nextCards, counts, cand, useOneCard ? Math.min(dropped, need) : 1);
        }
      }
    } else if (roll < 0.55) {
      // Op 2: Targeted 1-2 ballast swaps (~25%)
      const weak = sortWeakest();
      const numSwaps = rand() < 0.5 ? 1 : 2;
      for (let s = 0; s < numSwaps && weak.length > 0; s++) {
        const half = Math.max(1, Math.ceil(weak.length / 2));
        const dropId = weak[Math.floor(rand() * half)]!;
        const droppedCost = catalog.getCard(dropId)?.cost ?? 1;
        const removed = removeCopies(nextCards, counts, dropId, 1);
        if (removed === 0) continue;
        if (rand() < 0.4) {
          const bumpable = sortStrongest().filter((id) => id !== dropId && (counts.get(id) ?? 0) < config.copyLimit);
          if (bumpable.length > 0) {
            const zeroBump = droppedCost === 0 ? bumpable.filter((id) => catalog.getCard(id)?.cost === 0) : [];
            const pickFrom = zeroBump.length > 0 && rand() < 0.6 ? zeroBump : bumpable;
            addCopies(nextCards, counts, pickFrom[Math.floor(rand() * Math.min(5, pickFrom.length))]!, 1);
            continue;
          }
        }
        for (let t = 0; t < 15 && nextCards.length < config.deckSize; t++) {
          const cand = pickReplacement(rankedPool, zeroPool, droppedCost);
          if (cand === dropId) continue;
          if (addCopies(nextCards, counts, cand, 1) > 0) break;
        }
      }
    } else if (roll < 0.75) {
      // Op 3: Copy-count tightening (~20%)
      const shifts = rand() < 0.5 ? 2 : 3;
      for (let s = 0; s < shifts; s++) {
        const weak = sortWeakest();
        const strong = sortStrongest().filter((id) => (counts.get(id) ?? 0) < config.copyLimit);
        if (weak.length === 0 || strong.length === 0) break;
        const dropId = weak[Math.floor(rand() * Math.min(6, weak.length))]!;
        const droppedCost = catalog.getCard(dropId)?.cost ?? 1;
        const zeroStrong = droppedCost === 0 ? strong.filter((id) => id !== dropId && catalog.getCard(id)?.cost === 0) : [];
        const boostId =
          zeroStrong.length > 0 && rand() < 0.6
            ? zeroStrong[0]
            : strong.find((id) => id !== dropId);
        if (!boostId) break;
        if (removeCopies(nextCards, counts, dropId, 1) > 0) {
          addCopies(nextCards, counts, boostId, 1);
        }
      }
    } else {
      // Op 4: Combo/synergy package injection (~15%)
      const legalPkgs = pkgs.filter(
        (pkg) => pkg.length >= 2 && pkg.length <= 3 && pkg.every((id) => isCastableOnNext(id)),
      );
      if (legalPkgs.length > 0) {
        const pkg = legalPkgs[Math.floor(rand() * legalPkgs.length)]!;
        const pkgSet = new Set(pkg);
        const dropPool = sortWeakest().filter((id) => !pkgSet.has(id));
        let toDrop = pkg.length;
        for (const did of dropPool) {
          if (toDrop <= 0) break;
          toDrop -= removeCopies(nextCards, counts, did, toDrop);
        }
        for (const cid of pkg) addCopies(nextCards, counts, cid, 1);
      } else {
        const weak = sortWeakest();
        if (weak.length > 0) removeCopies(nextCards, counts, weak[0]!, 1);
      }
    }

    // Refill any remaining shortfall using ranked castable pool (respecting copyLimit).
    for (let i = 0; i < rankedPool.length && nextCards.length < config.deckSize; i++) {
      const cand = rankedPool[i]!;
      addCopies(nextCards, counts, cand, config.copyLimit);
    }

    const repaired = repairDeckForLands(heroId, nextLands, nextCards, rand, job.base.archetype);
    if (repaired.cards.some((cid) => isCardDeadInDeck(heroId, repaired.cards, cid))) continue;
    if (validateDeckRules(repaired, { config, catalog }).length !== 0) continue;
    const k = deckKey(repaired);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(repaired);
  }

  return { decks: out };
}

function runLandSeedVariantsJob(job: LandSeedVariantsJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const L = job.targetLand;
  const pkgs = job.comboPackages ?? [];
  const heroSyn = job.heroCardSynergies ?? {};
  const pairSyn = job.pairSynergies ?? {};
  const partners = PHYSICAL_LANDS.filter((x) => x !== L);

  const countLandCards = (cards: string[], land: LandType): number => {
    let n = 0;
    for (const id of cards) {
      if (catalog.getCard(id)?.landType === land) n++;
    }
    return n;
  };

  const landCountsMap = (lands: PhysicalLand[]): Map<PhysicalLand, number> => {
    const m = new Map<PhysicalLand, number>();
    for (const lt of lands) m.set(lt, (m.get(lt) ?? 0) + 1);
    return m;
  };

  const distinctLandsCount = (lands: PhysicalLand[]): number => new Set(lands).size;

  const minLandCardsFor = (lands: PhysicalLand[]): number => {
    const d = distinctLandsCount(lands);
    if (d === 1) return 26;
    if (d === 2) return 18;
    return 14;
  };

  const isCastableOn = (id: string, lc: Map<PhysicalLand, number>): boolean => {
    const c = catalog.getCard(id);
    if (!c || c.type === 'companion') return false;
    if (c.landType === 'rainbow') return true;
    return c.cost <= (lc.get(c.landType) ?? 0);
  };

  const archetypeLabelFor = (lands: PhysicalLand[]): string => {
    const d = [...new Set(lands)];
    if (d.length === 1) return 'land:mono';
    if (d.length === 2) {
      const other = d.find((x) => x !== L) ?? L;
      return `land:dual:${other}`;
    }
    const others = d.filter((x) => x !== L).sort();
    return `land:tri:${others.join('+')}`;
  };

  const deckMeetsLandIdentity = (deck: DeckSpec): boolean => {
    const lc = landCountsMap(deck.lands);
    const d = lc.size;
    const targetSlots = lc.get(L) ?? 0;
    if (d === 1 && targetSlots !== 4) return false;
    if (d >= 2 && targetSlots < 2) return false;
    if (countLandCards(deck.cards, L) < minLandCardsFor(deck.lands)) return false;
    if (!deck.cards.every((id) => isCastableOn(id, lc))) return false;
    if (!isSplashJustified(deck.lands, deck.cards)) return false;
    if (deck.cards.some((id) => isCardDeadInDeck(deck.heroId, deck.cards, id))) return false;
    return validateDeckRules(deck, { config, catalog }).length === 0;
  };

  const deckKey = (d: DeckSpec): string =>
    `${d.heroId}|${[...d.lands].sort().join(',')}|${[...d.cards].sort().join(',')}`;

  // Rank heroes from preferredHeroes (if provided) + heroCardSynergies for land L + overall synergy.
  const landCardSet = new Set(cardsByLand.get(L) ?? []);
  const heroScore = new Map<string, number>();
  for (const h of heroes) heroScore.set(h.id, 0);
  if (job.preferredHeroes && job.preferredHeroes.length > 0) {
    for (let i = 0; i < job.preferredHeroes.length; i++) {
      const hid = job.preferredHeroes[i]!;
      if (heroScore.has(hid)) heroScore.set(hid, (heroScore.get(hid) ?? 0) + Math.max(5, 40 - i * 2));
    }
  }
  for (const [key, val] of Object.entries(heroSyn)) {
    if (val <= 0) continue;
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const hid = key.slice(0, sep);
    const cid = key.slice(sep + 1);
    if (!heroScore.has(hid)) continue;
    const bonus = landCardSet.has(cid) ? val * 2.5 : val * 0.35;
    heroScore.set(hid, (heroScore.get(hid) ?? 0) + bonus);
  }
  const rankedHeroes = [...heroScore.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([hid]) => hid);
  const topHeroes = rankedHeroes.slice(0, Math.min(16, rankedHeroes.length));
  const pickHero = (): string => {
    if (topHeroes.length > 0 && rand() < 0.78) {
      return topHeroes[Math.floor(rand() * topHeroes.length)]!;
    }
    return heroes[Math.floor(rand() * heroes.length)]!.id;
  };

  const poolCache = new Map<string, { all: string[]; target: string[]; zero: string[]; buildings: string[]; byLandPaid: Map<PhysicalLand, string[]> }>();
  const getPools = (lands: PhysicalLand[]) => {
    const ck = [...lands].sort().join(',');
    const cached = poolCache.get(ck);
    if (cached) return cached;
    const lc = landCountsMap(lands);
    const all = legalPoolForLands(lands).filter((id) => isCastableOn(id, lc));
    all.sort((a, b) => {
      const ca = catalog.getCard(a)!;
      const cb = catalog.getCard(b)!;
      const sa = (job.cardPower[a] ?? 0) + (ca.landType === L ? 2.5 : 0) + (ca.cost <= 1 ? 1.5 : 0);
      const sb = (job.cardPower[b] ?? 0) + (cb.landType === L ? 2.5 : 0) + (cb.cost <= 1 ? 1.5 : 0);
      return sb - sa;
    });
    const target = all.filter((id) => catalog.getCard(id)?.landType === L);
    const zero = all.filter((id) => catalog.getCard(id)?.cost === 0);
    const buildings = all
      .filter((id) => catalog.getCard(id)?.type === 'building')
      .sort((a, b) => ((job.cardPower[b] ?? 0) + 1.5) - ((job.cardPower[a] ?? 0) + 1.5));
    const byLandPaid = new Map<PhysicalLand, string[]>();
    for (const lt of new Set(lands)) {
      byLandPaid.set(
        lt,
        all.filter((id) => {
          const c = catalog.getCard(id);
          return c?.landType === lt && (c.cost ?? 0) >= 1;
        }),
      );
    }
    const res = { all, target, zero, buildings, byLandPaid };
    poolCache.set(ck, res);
    return res;
  };

  const pickWeightedTop = (list: string[], topN: number): string => {
    const lim = Math.min(list.length, topN);
    // Slight bias toward top entries without losing diversity.
    const u = Math.pow(rand(), 1.35);
    return list[Math.floor(u * lim)]!;
  };

  const makeCounts = (cards: string[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const id of cards) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  };

  const addCopies = (cards: string[], counts: Map<string, number>, cardId: string, amount: number): number => {
    let added = 0;
    while (added < amount && cards.length < config.deckSize) {
      const cur = counts.get(cardId) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(cardId, cur + 1);
      cards.push(cardId);
      added++;
    }
    return added;
  };

  const removeCopies = (cards: string[], counts: Map<string, number>, cardId: string, maxRemove: number): number => {
    let removed = 0;
    for (let i = cards.length - 1; i >= 0 && removed < maxRemove; i--) {
      if (cards[i] === cardId) {
        cards.splice(i, 1);
        removed++;
      }
    }
    if (removed > 0) {
      const next = (counts.get(cardId) ?? 0) - removed;
      if (next <= 0) counts.delete(cardId);
      else counts.set(cardId, next);
    }
    return removed;
  };

  const buildDeckForSplit = (lands: PhysicalLand[], heroId: string): DeckSpec | null => {
    const lc = landCountsMap(lands);
    const minL = minLandCardsFor(lands);
    const pools = getPools(lands);
    if (pools.all.length === 0 || pools.target.length === 0) return null;

    const cards: string[] = [];
    const counts = new Map<string, number>();

    // 55% seed from a legal combo package containing at least one card of land L.
    if (pkgs.length > 0 && rand() < 0.55) {
      const legalPkgs = pkgs.filter(
        (pkg) => pkg.length >= 2 && pkg.length <= 4 && pkg.some((id) => landCardSet.has(id)) && pkg.every((id) => isCastableOn(id, lc)),
      );
      if (legalPkgs.length > 0) {
        const pkg = legalPkgs[Math.floor(rand() * legalPkgs.length)]!;
        for (const cid of pkg) {
          addCopies(cards, counts, cid, rand() < 0.5 ? 2 : 1);
        }
      }
    }

    // 45% seed a dedicated building package (3-6 buildings, 2-3 distinct x 1-2 copies).
    if (pools.buildings.length > 0 && rand() < 0.45) {
      const bGoal = 3 + Math.floor(rand() * 4);
      const bDistinct = 2 + (rand() < 0.5 ? 1 : 0);
      let bAdded = 0;
      const chosen = new Set<string>();
      for (let t = 0; t < 20 && chosen.size < bDistinct && bAdded < bGoal; t++) {
        const cid = pickWeightedTop(pools.buildings, 18);
        if (chosen.has(cid)) continue;
        chosen.add(cid);
        const qty = Math.min(bGoal - bAdded, rand() < 0.65 ? 2 : 1);
        bAdded += addCopies(cards, counts, cid, qty);
      }
    }

    // For multi-land splits, seed 5-8 paid cards (cost >= 1) of every secondary land so the splash is justified.
    const uniqueLands = [...new Set(lands)];
    if (uniqueLands.length >= 2) {
      const primary = [...lc.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      for (const sec of uniqueLands) {
        if (sec === primary) continue;
        const secPool = pools.byLandPaid.get(sec) ?? [];
        if (secPool.length === 0) continue;
        const secGoal = 5 + Math.floor(rand() * 4);
        let sTries = 0;
        const countSecPaid = () => cards.filter((id) => {
          const c = catalog.getCard(id);
          return c?.landType === sec && (c.cost ?? 0) >= 1;
        }).length;
        while (sTries < 40 && countSecPaid() < secGoal && cards.length < config.deckSize) {
          sTries++;
          const cid = pickWeightedTop(secPool, 20);
          addCopies(cards, counts, cid, rand() < 0.55 ? 2 : 1);
        }
      }
    }

    // Seed 4-8 zero-cost cards for healthy low curve.
    const zeroGoal = Math.min(pools.zero.length * 2, 4 + Math.floor(rand() * 5));
    let zeroTries = 0;
    while (zeroTries < 30 && cards.filter((id) => catalog.getCard(id)?.cost === 0).length < zeroGoal) {
      zeroTries++;
      const cid = pickWeightedTop(pools.zero, 16);
      addCopies(cards, counts, cid, rand() < 0.45 ? 2 : 1);
    }

    // Fill target land L up to minL + 0..6 extra.
    const targetGoal = Math.min(config.deckSize, minL + Math.floor(rand() * 7));
    let tTries = 0;
    while (tTries < 80 && countLandCards(cards, L) < targetGoal && cards.length < config.deckSize) {
      tTries++;
      const cid = pickWeightedTop(pools.target, 28);
      const copyRoll = rand();
      const qty = copyRoll < 0.4 ? 3 : copyRoll < 0.78 ? 2 : 1;
      addCopies(cards, counts, cid, qty);
    }

    // Fill remaining slots from castable pool (35% biased to zeroPool).
    let fTries = 0;
    while (fTries < 120 && cards.length < config.deckSize) {
      fTries++;
      const useZero = pools.zero.length > 0 && rand() < 0.35;
      const cid = useZero ? pickWeightedTop(pools.zero, 16) : pickWeightedTop(pools.all, 36);
      const copyRoll = rand();
      const qty = copyRoll < 0.3 ? 3 : copyRoll < 0.7 ? 2 : 1;
      addCopies(cards, counts, cid, qty);
    }

    // Deterministic refill if still short.
    for (const cid of pools.all) {
      if (cards.length >= config.deckSize) break;
      addCopies(cards, counts, cid, config.copyLimit);
    }

    const deck: DeckSpec = {
      heroId,
      lands: [...lands],
      cards,
      archetype: archetypeLabelFor(lands),
    };
    return deckMeetsLandIdentity(deck) ? deck : null;
  };

  const mutatePreserveNiche = (elite: DeckSpec): DeckSpec | null => {
    const lands = [...elite.lands];
    const lc = landCountsMap(lands);
    const minL = minLandCardsFor(lands);
    const pools = getPools(lands);
    if (pools.all.length === 0 || pools.target.length === 0) return null;

    const heroId = rand() < 0.18 ? pickHero() : elite.heroId;
    const cards = [...elite.cards];
    const counts = makeCounts(cards);

    // Strip any non-castable cards defensively.
    for (const id of [...counts.keys()]) {
      if (!isCastableOn(id, lc)) removeCopies(cards, counts, id, config.copyLimit);
    }

    const sortWeakest = (): string[] =>
      [...counts.keys()].sort((a, b) => (job.cardPower[a] ?? 0) - (job.cardPower[b] ?? 0));
    const sortStrongest = (): string[] =>
      [...counts.keys()].sort((a, b) => (job.cardPower[b] ?? 0) - (job.cardPower[a] ?? 0));

    const pickRepl = (droppedCost: number, mustBeTargetLand: boolean): string => {
      if (mustBeTargetLand) return pickWeightedTop(pools.target, 28);
      if (droppedCost === 0 && pools.zero.length > 0 && rand() < 0.75) {
        return pickWeightedTop(pools.zero, 16);
      }
      return pickWeightedTop(pools.all, 34);
    };

    const roll = rand();
    if (roll < 0.12 && pools.buildings.length > 0) {
      // Dedicated building-package mutation targeting 3-6 buildings.
      const countBuildings = () => cards.filter((id) => catalog.getCard(id)?.type === 'building').length;
      const bTarget = 3 + Math.floor(rand() * 4);
      if (countBuildings() < bTarget) {
        const needed = bTarget - countBuildings();
        for (let t = 0; t < needed; t++) {
          const weak = sortWeakest().filter((id) => catalog.getCard(id)?.type !== 'building');
          const dropId = weak.find((id) => catalog.getCard(id)?.landType !== L || countLandCards(cards, L) > minL);
          const cand = pickWeightedTop(pools.buildings, 16);
          if (dropId && removeCopies(cards, counts, dropId, 1) > 0) {
            addCopies(cards, counts, cand, 1);
          }
        }
      } else {
        const curB = [...counts.keys()].filter((id) => catalog.getCard(id)?.type === 'building');
        const dropId = curB[Math.floor(rand() * curB.length)];
        const cand = pickWeightedTop(pools.buildings, 16);
        if (dropId && cand !== dropId && removeCopies(cards, counts, dropId, 1) > 0) {
          addCopies(cards, counts, cand, 1);
        }
      }
    } else if (roll < 0.36) {
      // Playset replacement of a weak card.
      const weak = sortWeakest();
      if (weak.length > 0) {
        const dropId = weak[Math.floor(rand() * Math.min(6, weak.length))]!;
        const dropMeta = catalog.getCard(dropId);
        const dropped = removeCopies(cards, counts, dropId, config.copyLimit);
        const needTarget = countLandCards(cards, L) < minL;
        for (let t = 0; t < 20 && cards.length < config.deckSize; t++) {
          const cand = pickRepl(dropMeta?.cost ?? 1, needTarget || (dropMeta?.landType === L && rand() < 0.5));
          if (cand === dropId) continue;
          const remaining = config.deckSize - cards.length;
          addCopies(cards, counts, cand, rand() < 0.5 ? Math.min(dropped, remaining) : 1);
        }
      }
    } else if (roll < 0.68) {
      // 1-2 targeted ballast swaps (cost-preserving).
      const swaps = rand() < 0.5 ? 1 : 2;
      for (let s = 0; s < swaps; s++) {
        const weak = sortWeakest();
        if (weak.length === 0) break;
        const dropId = weak[Math.floor(rand() * Math.max(1, Math.ceil(weak.length * 0.55)))]!;
        const dropMeta = catalog.getCard(dropId);
        if (removeCopies(cards, counts, dropId, 1) === 0) continue;
        const needTarget = countLandCards(cards, L) < minL;
        if (!needTarget && rand() < 0.35) {
          const bumpable = sortStrongest().filter((id) => id !== dropId && (counts.get(id) ?? 0) < config.copyLimit);
          if (bumpable.length > 0) {
            const zBump = dropMeta?.cost === 0 ? bumpable.filter((id) => catalog.getCard(id)?.cost === 0) : [];
            const src = zBump.length > 0 && rand() < 0.6 ? zBump : bumpable;
            addCopies(cards, counts, src[Math.floor(rand() * Math.min(5, src.length))]!, 1);
            continue;
          }
        }
        for (let t = 0; t < 15 && cards.length < config.deckSize; t++) {
          const cand = pickRepl(dropMeta?.cost ?? 1, needTarget);
          if (cand === dropId) continue;
          if (addCopies(cards, counts, cand, 1) > 0) break;
        }
      }
    } else if (roll < 0.85) {
      // Copy-count tightening.
      const shifts = rand() < 0.5 ? 2 : 3;
      for (let s = 0; s < shifts; s++) {
        const weak = sortWeakest();
        const strong = sortStrongest().filter((id) => (counts.get(id) ?? 0) < config.copyLimit);
        if (weak.length === 0 || strong.length === 0) break;
        const dropId = weak[Math.floor(rand() * Math.min(6, weak.length))]!;
        const dropMeta = catalog.getCard(dropId);
        const needTargetIfDropped = dropMeta?.landType === L && countLandCards(cards, L) <= minL;
        const boostPool = needTargetIfDropped
          ? strong.filter((id) => id !== dropId && catalog.getCard(id)?.landType === L)
          : dropMeta?.cost === 0
            ? strong.filter((id) => id !== dropId && catalog.getCard(id)?.cost === 0)
            : strong.filter((id) => id !== dropId);
        const boostId = boostPool[0] ?? strong.find((id) => id !== dropId);
        if (!boostId) break;
        if (needTargetIfDropped && catalog.getCard(boostId)?.landType !== L) continue;
        if (removeCopies(cards, counts, dropId, 1) > 0) addCopies(cards, counts, boostId, 1);
      }
    } else {
      // Pair-synergy package injection.
      const coreIds = sortStrongest().slice(0, 8);
      let bestCand: string | null = null;
      let bestBoost = -Infinity;
      for (const cid of pools.all.slice(0, 40)) {
        if ((counts.get(cid) ?? 0) >= config.copyLimit) continue;
        let boost = 0;
        for (const core of coreIds) {
          const v = pairSyn[`${cid}|${core}`] ?? pairSyn[`${core}|${cid}`] ?? 0;
          if (v > boost) boost = v;
        }
        if (boost > bestBoost && rand() < 0.45) {
          bestBoost = boost;
          bestCand = cid;
        }
      }
      if (bestCand) {
        const weak = sortWeakest().filter((id) => id !== bestCand);
        const dropId = weak.find((id) => catalog.getCard(id)?.landType !== L || countLandCards(cards, L) > minL);
        if (dropId && removeCopies(cards, counts, dropId, 1) > 0) {
          addCopies(cards, counts, bestCand, 1);
        }
      }
    }

    // Ensure target land L floor and exact deck size.
    while (countLandCards(cards, L) < minL) {
      const nonTarget = sortWeakest().find((id) => catalog.getCard(id)?.landType !== L);
      if (!nonTarget) break;
      if (removeCopies(cards, counts, nonTarget, 1) === 0) break;
      addCopies(cards, counts, pickWeightedTop(pools.target, 28), 1);
    }
    for (const cid of pools.target) {
      if (cards.length >= config.deckSize) break;
      if (countLandCards(cards, L) >= minL) break;
      addCopies(cards, counts, cid, config.copyLimit);
    }
    for (const cid of pools.all) {
      if (cards.length >= config.deckSize) break;
      addCopies(cards, counts, cid, config.copyLimit);
    }

    const deck: DeckSpec = {
      heroId,
      lands,
      cards,
      archetype: archetypeLabelFor(lands),
    };
    return deckMeetsLandIdentity(deck) ? deck : null;
  };

  const out: DeckSpec[] = [];
  const seen = new Set<string>();
  const pushUnique = (d: DeckSpec | null | undefined): boolean => {
    if (!d) return false;
    const normalized: DeckSpec = { ...d, archetype: archetypeLabelFor(d.lands) };
    if (!deckMeetsLandIdentity(normalized)) return false;
    const k = deckKey(normalized);
    if (seen.has(k)) return false;
    seen.add(k);
    out.push(normalized);
    return true;
  };

  if (job.elites && job.elites.length > 0) {
    // Breeding mode: preserve elites first, then mutate preserving each elite's niche.
    for (const e of job.elites) {
      if (out.length >= job.count) break;
      pushUnique(e);
    }
    let tries = 0;
    while (out.length < job.count && tries < job.count * 12) {
      tries++;
      const parent = job.elites[Math.floor(rand() * job.elites.length)]!;
      pushUnique(mutatePreserveNiche(parent));
    }
    return { decks: out };
  }

  // Initial seeding mode: include matching proven seedDecks first.
  for (const sd of job.seedDecks ?? []) {
    if (out.length >= Math.min(8, job.count)) break;
    pushUnique(sd);
  }

  // 12 Mono [L,L,L,L]
  const monoTarget = Math.min(job.count, out.length + 12);
  let tries = 0;
  while (out.length < monoTarget && tries < 80) {
    tries++;
    pushUnique(buildDeckForSplit([L, L, L, L], pickHero()));
  }

  // 18 Dual-land hybrids (3 per each of the 6 partner lands)
  for (const p of partners) {
    let addedForP = 0;
    let pTries = 0;
    while (addedForP < 3 && out.length < job.count && pTries < 30) {
      pTries++;
      const split: PhysicalLand[] = addedForP % 2 === 0 ? [L, L, L, p] : [L, L, p, p];
      if (pushUnique(buildDeckForSplit(split, pickHero()))) addedForP++;
    }
  }

  // Remaining (up to ~6) Multi-land [L,L,X,Y]
  tries = 0;
  while (out.length < job.count && tries < 80) {
    tries++;
    const p1 = partners[Math.floor(rand() * partners.length)]!;
    const rest = partners.filter((x) => x !== p1);
    const p2 = rest[Math.floor(rand() * rest.length)]!;
    pushUnique(buildDeckForSplit([L, L, p1, p2], pickHero()));
  }

  return { decks: out };
}

function runLandFocusStatsJob(job: LandFocusStatsJob, reqId: number) {
  const deps = { config, catalog };
  const rand = makeRng(job.seedOffset);
  const L = job.targetLand;
  const allLandCards = [...(cardsByLand.get(L) ?? [])];
  const rainbowCards = [...(cardsByLand.get('rainbow') ?? [])];
  const partners = PHYSICAL_LANDS.filter((x) => x !== L);
  const cardPower = job.cardPower ?? {};

  const abilityTextOf = (id: string): string => {
    const c = catalog.getCard(id);
    return (c?.abilities ?? []).map((a) => a.text ?? '').join(' ').toLowerCase();
  };

  // Purely data-driven mechanic clusters derived from catalog fields (zero hardcoded IDs).
  const clusters: Record<string, string[]> = {
    cost1: allLandCards.filter((id) => (catalog.getCard(id)?.cost ?? 9) <= 1),
    building: allLandCards.filter((id) => catalog.getCard(id)?.type === 'building' || abilityTextOf(id).includes('строен')),
    flip: allLandCards.filter((id) => {
      const t = abilityTextOf(id);
      return t.includes('переверн') || t.includes('лицевой стороной вниз');
    }),
    burnFace: allLandCards.filter((id) => {
      const t = abilityTextOf(id);
      return t.includes('соперник') && t.includes('урон');
    }),
    rampDraw: allLandCards.filter((id) => {
      const tags = cardTags.get(id);
      return Boolean(tags?.has('action_ramp') || tags?.has('draw_engine'));
    }),
    tribal: allLandCards.filter((id) => {
      const t = abilityTextOf(id);
      return t.includes('букв') || t.includes('назван');
    }),
  };
  const clusterNames = Object.keys(clusters).filter((k) => clusters[k]!.length >= 3);

  const clustersForCard = (id: string): string[] => {
    const hit: string[] = [];
    for (const k of clusterNames) {
      if (clusters[k]!.includes(id)) hit.push(k);
    }
    return hit;
  };

  const landCountsMap = (lands: PhysicalLand[]): Map<PhysicalLand, number> => {
    const m = new Map<PhysicalLand, number>();
    for (const lt of lands) m.set(lt, (m.get(lt) ?? 0) + 1);
    return m;
  };

  const isCastableOn = (id: string, lc: Map<PhysicalLand, number>): boolean => {
    const c = catalog.getCard(id);
    if (!c || c.type === 'companion') return false;
    if (c.landType === 'rainbow') return true;
    return c.cost <= (lc.get(c.landType) ?? 0);
  };

  const countLand = (cards: string[], land: LandType): number => {
    let n = 0;
    for (const id of cards) if (catalog.getCard(id)?.landType === land) n++;
    return n;
  };

  const minLandFor = (lands: PhysicalLand[]): number => {
    const d = new Set(lands).size;
    if (d === 1) return 26;
    if (d === 2) return 18;
    return 14;
  };

  const buildExploratoryFocusDeck = (forcedCardIdx: number): DeckSpec => {
    const isIntra = job.mode === 'intra_land';
    const featuredId = allLandCards[Math.abs(forcedCardIdx) % allLandCards.length]!;
    const featuredCost = catalog.getCard(featuredId)?.cost ?? 1;

    // Pick split: pure [L,L,L,L] in intra_land mode; mixed 40/30/20/10 otherwise.
    let lands: PhysicalLand[];
    if (isIntra) {
      lands = [L, L, L, L];
    } else if (featuredCost >= 3) {
      if (featuredCost === 3 && rand() < 0.35) {
        const p = partners[Math.floor(rand() * partners.length)]!;
        lands = [L, L, L, p];
      } else {
        lands = [L, L, L, L];
      }
    } else {
      const r = rand();
      const p1 = partners[Math.floor(rand() * partners.length)]!;
      if (r < 0.4) lands = [L, L, L, L];
      else if (r < 0.7) lands = [L, L, L, p1];
      else if (r < 0.9) lands = [L, L, p1, p1];
      else {
        const rest = partners.filter((x) => x !== p1);
        const p2 = rest[Math.floor(rand() * rest.length)]!;
        lands = [L, L, p1, p2];
      }
    }

    const lc = landCountsMap(lands);
    const minL = minLandFor(lands);

    // Hero exploration across all 74 heroes (90% uniform in intra_land mode, 65% otherwise).
    const seedHeroChance = isIntra ? 0.1 : 0.35;
    const heroId =
      job.seedDecks && job.seedDecks.length > 0 && rand() < seedHeroChance
        ? job.seedDecks[Math.floor(rand() * job.seedDecks.length)]!.heroId
        : heroes[Math.floor(rand() * heroes.length)]!.id;

    const castableLand = allLandCards.filter((id) => isCastableOn(id, lc));
    const castableOther: string[] = [];
    for (const [lt, cnt] of lc.entries()) {
      if (lt === L || cnt <= 0) continue;
      for (const id of cardsByLand.get(lt) ?? []) {
        if (isCastableOn(id, lc)) castableOther.push(id);
      }
    }
    const castableRainbowZero = rainbowCards.filter((id) => catalog.getCard(id)?.cost === 0);
    const castableAll = [...castableLand, ...castableOther, ...rainbowCards].filter((id) => isCastableOn(id, lc));
    const powerSorted = [...castableAll].sort((a, b) => (cardPower[b] ?? 0) - (cardPower[a] ?? 0));

    // Select cluster matching featuredId (or random cluster).
    const matchingClusters = clustersForCard(featuredId);
    const chosenClusterKey =
      matchingClusters.length > 0
        ? matchingClusters[Math.floor(rand() * matchingClusters.length)]!
        : clusterNames[Math.floor(rand() * clusterNames.length)]!;
    const clusterPool = (clusters[chosenClusterKey] ?? []).filter((id) => isCastableOn(id, lc));

    const cards: string[] = [];
    const counts = new Map<string, number>();
    const add = (id: string, qty: number) => {
      if (!isCastableOn(id, lc)) return;
      for (let i = 0; i < qty && cards.length < config.deckSize; i++) {
        const cur = counts.get(id) ?? 0;
        if (cur >= config.copyLimit) break;
        counts.set(id, cur + 1);
        cards.push(id);
      }
    };

    // Always force 2-3 copies of featured card so all 109 cards get uniform deep coverage.
    add(featuredId, rand() < 0.65 ? 3 : 2);

    // Seed 4-9 zero-cost cards for realistic tempo.
    const zeroGoal = 4 + Math.floor(rand() * 6);
    const zeroPool = [...castableLand.filter((id) => catalog.getCard(id)?.cost === 0), ...castableRainbowZero];
    let zTries = 0;
    while (zTries < 25 && zeroPool.length > 0 && cards.filter((id) => catalog.getCard(id)?.cost === 0).length < zeroGoal) {
      zTries++;
      add(zeroPool[Math.floor(rand() * zeroPool.length)]!, rand() < 0.45 ? 2 : 1);
    }

    // Fill target land L up to minL (+0..6).
    const targetGoal = Math.min(config.deckSize, minL + Math.floor(rand() * 7));
    let tTries = 0;
    while (tTries < 120 && countLand(cards, L) < targetGoal && cards.length < config.deckSize) {
      tTries++;
      const r = rand();
      let cid: string;
      if (clusterPool.length > 0 && r < 0.5) {
        cid = clusterPool[Math.floor(rand() * clusterPool.length)]!;
      } else if (r < 0.75) {
        const lim = Math.min(castableLand.length, 32);
        const lSorted = castableLand;
        cid = lSorted[Math.floor(rand() * Math.max(1, lim))]!;
      } else {
        cid = castableLand[Math.floor(rand() * castableLand.length)]!;
      }
      add(cid, rand() < 0.35 ? 3 : rand() < 0.75 ? 2 : 1);
    }

    // Fill remaining slots (power + partner + exploration).
    let fTries = 0;
    while (fTries < 120 && cards.length < config.deckSize) {
      fTries++;
      const r = rand();
      let cid: string;
      if (r < 0.35 && powerSorted.length > 0) {
        cid = powerSorted[Math.floor(rand() * Math.min(40, powerSorted.length))]!;
      } else if (r < 0.65 && castableOther.length > 0) {
        cid = castableOther[Math.floor(rand() * castableOther.length)]!;
      } else {
        cid = castableAll[Math.floor(rand() * castableAll.length)]!;
      }
      add(cid, rand() < 0.35 ? 2 : 1);
    }

    for (const id of castableLand) {
      if (countLand(cards, L) >= minL || cards.length >= config.deckSize) break;
      add(id, config.copyLimit);
    }
    for (const id of castableAll) {
      if (cards.length >= config.deckSize) break;
      add(id, config.copyLimit);
    }

    const deck: DeckSpec = { heroId, lands, cards, archetype: `focus:${chosenClusterKey}` };
    return validateDeckRules(deck, { config, catalog }).length === 0
      ? deck
      : {
          heroId,
          lands: [L, L, L, L],
          cards: repairDeckForLands(heroId, [L, L, L, L], cards, rand).cards,
          archetype: `focus:${chosenClusterKey}`,
        };
  };

  const bump = (rec: Record<string, [number, number]>, key: string, won: boolean) => {
    const entry = rec[key];
    if (entry) {
      if (won) entry[0] += 1;
      entry[1] += 1;
    } else {
      rec[key] = [won ? 1 : 0, 1];
    }
  };
  const bumpLoop = (rec: Record<string, [number, number, number]>, key: string, won: boolean, trig: number) => {
    const entry = rec[key];
    if (entry) {
      if (won) entry[0] += 1;
      entry[1] += 1;
      entry[2] += trig;
    } else {
      rec[key] = [won ? 1 : 0, 1, trig];
    }
  };

  const cardPlayed: Record<string, [number, number]> = {};
  const cardBoard: Record<string, [number, number]> = {};
  const pairs: Record<string, [number, number]> = {};
  const triples: Record<string, [number, number]> = {};
  const loopSets: Record<string, [number, number, number]> = {};
  const heroStats: Record<string, [number, number]> = {};
  const heroCard: Record<string, [number, number]> = {};
  const splitStats: Record<string, [number, number]> = {};

  let gamesPlayed = 0;
  let errors = 0;
  const landSet = new Set(allLandCards);

  const isIntraMode = job.mode === 'intra_land';
  for (let g = 0; g < job.count; g++) {
    const focusDeckA = buildExploratoryFocusDeck(job.seedOffset + g);
    const vsMeta = !isIntraMode && job.metaBosses.length > 0 && rand() < 0.5;
    const oppDeck = vsMeta
      ? job.metaBosses[Math.floor(rand() * job.metaBosses.length)]!
      : buildExploratoryFocusDeck(job.seedOffset + g + 53);

    const aIsP1 = g % 2 === 0;
    const d1 = aIsP1 ? focusDeckA : oppDeck;
    const d2 = aIsP1 ? oppDeck : focusDeckA;
    const trackP1 = aIsP1 || !vsMeta;
    const trackP2 = !aIsP1 || !vsMeta;

    const seed = ((job.seedOffset + g * 2654435761) >>> 0) || 1;
    try {
      let state = createMatch(deps, {
        players: [
          { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
          { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
        ],
        seed,
      }).state;

      const playedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
      const survivedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
      const gameLoops: Record<string, Map<string, number>> = { p1: new Map(), p2: new Map() };

      let prevTurn = state.turn;
      let turnPlayedList: string[] = [];
      let turnPlayCostSum = 0;
      let turnActionOps = 0;
      let turnOppBurnStart = 0;
      let turnOppHandStart = 0;
      let turnDiscardedOpp = 0;
      let turnActivePid: string | null = null;
      let turnSawDiscardRecursion = false;
      let steps = 0;

      const flushTurnLoops = (pid: string | null, endState: MatchState) => {
        if (!pid) return;
        const opp = pid === 'p1' ? 'p2' : 'p1';
        const uniq = [...new Set(turnPlayedList)].sort().slice(0, 5);
        if (uniq.length < 2) return;
        const keyTail = uniq.join('|');
        const map = gameLoops[pid]!;
        const counts = new Map<string, number>();
        let hasRepeat = false;
        for (const cid of turnPlayedList) {
          const next = (counts.get(cid) ?? 0) + 1;
          counts.set(cid, next);
          if (next >= 2) hasRepeat = true;
        }
        if (hasRepeat || turnSawDiscardRecursion) map.set(`recursion_loop|${keyTail}`, (map.get(`recursion_loop|${keyTail}`) ?? 0) + 1);
        if (turnPlayCostSum >= 3 || turnActionOps >= 4) map.set(`action_chain|${keyTail}`, (map.get(`action_chain|${keyTail}`) ?? 0) + 1);
        if (totalBurnOnPlayer(endState, opp) - turnOppBurnStart >= 3) map.set(`burn_cascade|${keyTail}`, (map.get(`burn_cascade|${keyTail}`) ?? 0) + 1);
        if (turnDiscardedOpp >= 2 || turnOppHandStart - endState.players[opp]!.hand.length >= 2) map.set(`discard_lock|${keyTail}`, (map.get(`discard_lock|${keyTail}`) ?? 0) + 1);
      };

      const resetTracker = (st: MatchState) => {
        const na = st.activePlayers[0] ?? null;
        const opp = na === 'p1' ? 'p2' : 'p1';
        turnActivePid = na;
        turnPlayedList = [];
        turnPlayCostSum = 0;
        turnActionOps = 0;
        turnDiscardedOpp = 0;
        turnSawDiscardRecursion = false;
        turnOppBurnStart = na ? totalBurnOnPlayer(st, opp) : 0;
        turnOppHandStart = na ? st.players[opp]!.hand.length : 0;
      };
      resetTracker(state);

      while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
        if (state.turn > prevTurn) {
          flushTurnLoops(turnActivePid, state);
          prevTurn = state.turn;
          resetTracker(state);
          for (const pid of ['p1', 'p2'] as const) {
            for (const z of state.players[pid]!.zones) {
              if (z.creature) {
                const inst = state.instances[z.creature];
                if (inst) survivedIds[pid]!.add(inst.cardId);
              }
              const bIds = z.buildings?.length ? z.buildings : (z.building ? [z.building] : []);
              for (const bId of bIds) {
                const inst = state.instances[bId];
                if (inst) survivedIds[pid]!.add(inst.cardId);
              }
            }
          }
        }
        const actor = actorOf(state);
        if (!actor) break;
        const view = viewFor(deps, state, actor, { skipCombatForecast: true });
        const cands = decideBotCandidates(view, deps);
        let moved = false;
        for (const cmd of cands) {
          const res = applyCommand(state, cmd as DomainCommand, deps);
          if (res.ok) {
            if (cmd.type === 'play_card') {
              const inst = state.instances[cmd.instanceId];
              if (inst) {
                playedIds[actor]!.add(inst.cardId);
                if (actor === turnActivePid) {
                  turnPlayedList.push(inst.cardId);
                  turnPlayCostSum += catalog.getCard(inst.cardId)?.cost ?? 0;
                  turnActionOps++;
                }
              }
            } else if (cmd.type === 'floop' && actor === turnActivePid) {
              turnActionOps++;
              const inst = state.instances[cmd.instanceId];
              if (inst) turnPlayedList.push(inst.cardId);
            }
            if (actor === turnActivePid) {
              const opp = actor === 'p1' ? 'p2' : 'p1';
              for (const ev of res.events) {
                if (ev.type === 'card_discarded' && ev.player === opp && ev.from === 'hand') turnDiscardedOpp++;
                else if (ev.type === 'card_returned' && ev.player === actor) turnSawDiscardRecursion = true;
              }
            }
            state = res.state;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }
      flushTurnLoops(turnActivePid, state);

      const winner = state.winners?.[0] ?? null;
      if (winner) {
        gamesPlayed++;
        for (const pid of ['p1', 'p2'] as const) {
          if (pid === 'p1' && !trackP1) continue;
          if (pid === 'p2' && !trackP2) continue;
          const won = winner === pid;
          const deck = pid === 'p1' ? d1 : d2;
          const splitKey = [...deck.lands].sort().join('/');
          bump(splitStats, splitKey, won);
          bump(heroStats, deck.heroId, won);

          for (const cid of survivedIds[pid]!) bump(cardBoard, cid, won);
          const pArr = [...playedIds[pid]!].sort();
          for (const cid of pArr) {
            bump(cardPlayed, cid, won);
            if (landSet.has(cid)) bump(heroCard, `${deck.heroId}|${cid}`, won);
          }

          // Focus pairs: prefer pairs with at least one target-land card.
          const limP = Math.min(pArr.length, 14);
          for (let i = 0; i < limP; i++) {
            const ci = pArr[i]!;
            for (let j = i + 1; j < limP; j++) {
              const cj = pArr[j]!;
              if (!landSet.has(ci) && !landSet.has(cj)) continue;
              bump(pairs, `${ci}|${cj}`, won);
            }
          }
          // Focus triples: cards of target land played together.
          const landPlayed = pArr.filter((cid) => landSet.has(cid)).slice(0, 8);
          for (let i = 0; i < landPlayed.length; i++) {
            for (let j = i + 1; j < landPlayed.length; j++) {
              for (let k = j + 1; k < landPlayed.length; k++) {
                bump(triples, `${landPlayed[i]}|${landPlayed[j]}|${landPlayed[k]}`, won);
              }
            }
          }
          for (const [lk, cnt] of gameLoops[pid]!.entries()) {
            bumpLoop(loopSets, lk, won, cnt);
          }
        }
      }
    } catch {
      errors++;
    }

    if ((g + 1) % 1000 === 0 || g + 1 === job.count) {
      parentPort!.postMessage({ type: 'progress', reqId, done: g + 1, total: job.count });
    }
  }

  return { gamesPlayed, errors, cardPlayed, cardBoard, pairs, triples, loopSets, heroStats, heroCard, splitStats };
}

function runKothEvalJob(job: KothEvalJob) {
  const deps = { config, catalog };
  const runner = job.usePlanner ? playSinglePlannerGame : playSingleFastGame;
  const stats: Array<[number, number, number, number, number]> = job.challengers.map(() => [0, 0, 0, 0, 0]);
  const fieldPool = job.hallOfFame.length > 0 ? [...job.hallOfFame, ...officialSpecs.slice(0, 4)] : officialSpecs;
  let gamesPlayed = 0;
  let errors = 0;

  for (const task of job.tasks) {
    const chal = job.challengers[task.idx];
    if (!chal) continue;
    const s = stats[task.idx]!;

    for (let m = 0; m < task.vsKingPairs; m++) {
      const seed = ((task.seed + m * 7919) >>> 0) || 1;
      for (const cIsP1 of [true, false]) {
        try {
          const res = cIsP1
            ? runner(deps, chal, job.king, seed)
            : runner(deps, job.king, chal, seed + 1);
          gamesPlayed++;
          s[1] += 1;
          s[4] += res.turns;
          if ((res.winner === 'p1') === cIsP1 && res.winner !== null) s[0] += 1;
        } catch {
          errors++;
        }
      }
    }

    for (let m = 0; m < task.vsFieldPairs; m++) {
      const opp = fieldPool[(task.idx + m) % fieldPool.length]!;
      const seed = ((task.seed + 50000 + m * 104729) >>> 0) || 1;
      for (const cIsP1 of [true, false]) {
        try {
          const res = cIsP1
            ? runner(deps, chal, opp, seed)
            : runner(deps, opp, chal, seed + 1);
          gamesPlayed++;
          s[3] += 1;
          if ((res.winner === 'p1') === cIsP1 && res.winner !== null) s[2] += 1;
        } catch {
          errors++;
        }
      }
    }
  }

  return { stats, gamesPlayed, errors };
}

function runKothTitleMatchJob(job: KothTitleMatchJob) {
  const deps = { config, catalog };
  const runner = job.usePlanner ? playSinglePlannerGame : playSingleFastGame;
  let winsChallenger = 0;
  let winsKing = 0;
  let draws = 0;
  let totalTurns = 0;
  let gamesPlayed = 0;

  for (let i = 0; i < job.pairsCount; i++) {
    const seed = ((job.seedOffset + i * 7919) >>> 0) || 1;
    for (const cIsP1 of [true, false]) {
      const res = cIsP1
        ? runner(deps, job.challenger, job.king, seed)
        : runner(deps, job.king, job.challenger, seed + 1);
      gamesPlayed++;
      totalTurns += res.turns;
      if (!res.winner) draws++;
      else if ((res.winner === 'p1') === cIsP1) winsChallenger++;
      else winsKing++;
    }
  }
  return { winsChallenger, winsKing, draws, totalTurns, gamesPlayed };
}

function runKothGauntletJob(job: KothGauntletJob) {
  const deps = { config, catalog };
  const runner = job.usePlanner ? playSinglePlannerGame : playSingleFastGame;
  const results: Array<{
    label: string;
    winsKing: number;
    winsOpp: number;
    draws: number;
    games: number;
    winRate: number;
    avgTurns: number;
  }> = [];
  let gamesPlayed = 0;

  for (let o = 0; o < job.opponents.length; o++) {
    const opp = job.opponents[o]!;
    let winsKing = 0;
    let winsOpp = 0;
    let draws = 0;
    let totalTurns = 0;
    let games = 0;

    for (let i = 0; i < job.pairsPerOpponent; i++) {
      const seed = ((job.seedOffset + o * 100003 + i * 7919) >>> 0) || 1;
      for (const kIsP1 of [true, false]) {
        const res = kIsP1
          ? runner(deps, job.king, opp.deck, seed)
          : runner(deps, opp.deck, job.king, seed + 1);
        games++;
        gamesPlayed++;
        totalTurns += res.turns;
        if (!res.winner) draws++;
        else if ((res.winner === 'p1') === kIsP1) winsKing++;
        else winsOpp++;
      }
    }
    results.push({
      label: opp.label,
      winsKing,
      winsOpp,
      draws,
      games,
      winRate: games > 0 ? Math.round((winsKing / games) * 10000) / 100 : 0,
      avgTurns: games > 0 ? Math.round((totalTurns / games) * 100) / 100 : 0,
    });
  }
  return { results, gamesPlayed };
}

function pickDeckForStats(
  rand: () => number,
  seedDecks?: DeckSpec[],
  kothDecks?: DeckSpec[],
  archetypeChampions?: DeckSpec[],
  comboPackages?: string[][],
  cardPower?: Record<string, number>,
  humanDecks?: DeckSpec[],
): DeckSpec {
  const r = rand();
  const champs = kothDecks && kothDecks.length > 0 ? kothDecks : seedDecks;

  if (r < 0.12 && humanDecks && humanDecks.length > 0) {
    const base = humanDecks[Math.floor(rand() * humanDecks.length)]!;
    return rand() < 0.5 ? base : mutateDeckSmart(base, rand, cardPower);
  }
  if (r < 0.30 && champs && champs.length > 0) {
    const base = champs[Math.floor(rand() * champs.length)]!;
    return rand() < 0.5 ? base : mutateDeckSmart(base, rand, cardPower);
  }
  if (r < 0.53) {
    if (comboPackages && comboPackages.length > 0 && rand() < 0.25) {
      const built = buildComboPackageDeck(comboPackages[Math.floor(rand() * comboPackages.length)]!, rand, cardPower);
      if (built) return built;
    }
    const recipe = ARCHETYPE_RECIPES[Math.floor(rand() * ARCHETYPE_RECIPES.length)]!;
    return buildArchetypeDeck(recipe, rand, cardPower);
  }
  if (r < 0.75) {
    return buildCrossLandDeck(rand, cardPower);
  }
  if (r < 0.89) {
    return buildComboExplorerDeck(rand);
  }
  if (archetypeChampions && archetypeChampions.length > 0 && rand() < 0.35) {
    const base = archetypeChampions[Math.floor(rand() * archetypeChampions.length)]!;
    return rand() < 0.5 ? base : mutateDeckSmart(base, rand, cardPower);
  }
  return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

function bumpStat(map: Map<string, [number, number]>, key: string, won: boolean): void {
  const entry = map.get(key);
  if (entry) {
    if (won) entry[0] += 1;
    entry[1] += 1;
  } else {
    map.set(key, [won ? 1 : 0, 1]);
  }
}

function bumpLoopStat(map: Map<string, [number, number, number]>, key: string, won: boolean, triggers: number): void {
  const entry = map.get(key);
  if (entry) {
    if (won) entry[0] += 1;
    entry[1] += 1;
    entry[2] += triggers;
  } else {
    map.set(key, [won ? 1 : 0, 1, triggers]);
  }
}

function pruneSingletons(map: Map<string, [number, number]>): void {
  for (const [k, pair] of map.entries()) {
    if (pair[1] <= 1) map.delete(k);
  }
}

function pruneLoopSingletons(map: Map<string, [number, number, number]>): void {
  for (const [k, tri] of map.entries()) {
    if (tri[1] <= 1) map.delete(k);
  }
}

function serializeFiltered(
  map: Map<string, [number, number]>,
  minGames: number,
): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [k, pair] of map.entries()) {
    if (pair[1] >= minGames) out[k] = pair;
  }
  return out;
}

function serializeLoopsFiltered(
  map: Map<string, [number, number, number]>,
  minGames: number,
): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  for (const [k, tri] of map.entries()) {
    if (tri[1] >= minGames) out[k] = tri;
  }
  return out;
}

function totalBurnOnPlayer(state: MatchState, pid: string): number {
  const p = state.players[pid]!;
  let total = p.burnTokens ?? 0;
  for (const z of p.zones) {
    if (z.creature) total += state.instances[z.creature]?.burnTokens ?? 0;
  }
  return total;
}

function totalFrozenOnPlayer(state: MatchState, pid: string): number {
  let total = 0;
  for (const l of state.players[pid]!.lands) {
    if (l.frozen || l.iceTokens > 0) total++;
  }
  return total;
}

function runStatsJob(job: StatsJob, reqId: number) {
  const rand = makeRng(job.seedOffset);
  const deps = { config, catalog, ...(job.runtimeWeights ? { evalWeights: job.runtimeWeights } : {}) };
  const cardPlayed = new Map<string, [number, number]>();
  const cardBoard = new Map<string, [number, number]>();
  const pairs = new Map<string, [number, number]>();
  const triples = new Map<string, [number, number]>();
  const quads = new Map<string, [number, number]>();
  const quints = new Map<string, [number, number]>();
  const loopSets = new Map<string, [number, number, number]>();
  const heroCard = new Map<string, [number, number]>();
  const cardVsEnemyLand = new Map<string, [number, number]>();
  const landMixMatchup = new Map<string, [number, number]>();
  const archMatchup = new Map<string, [number, number]>();

  // Pre-parse expandTriples into sorted 3-element tuples for fast subset matching
  const expandSeeds = (job.expandTriples ?? [])
    .map((k) => k.split('|'))
    .filter((parts) => parts.length === 3)
    .slice(0, 120);

  let gamesPlayed = 0;
  let errors = 0;

  for (let g = 0; g < job.count; g++) {
    const d1 = pickDeckForStats(rand, job.seedDecks, job.kothDecks, job.archetypeChampions, job.comboPackages, job.cardPower, job.humanDecks);
    const d2 = pickDeckForStats(rand, job.seedDecks, job.kothDecks, job.archetypeChampions, job.comboPackages, job.cardPower, job.humanDecks);
    const seed = ((job.seedOffset + g * 2654435761) >>> 0) || 1;

    let state: MatchState;
    try {
      state = createMatch(deps, {
        players: [
          { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
          { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
        ],
        seed,
      }).state;
    } catch {
      errors++;
      continue;
    }

    const playedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
    const survivedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
    const gameLoops: Record<string, Map<string, number>> = { p1: new Map(), p2: new Map() };

    let prevTurn = state.turn;
    let turnPlayedList: string[] = [];
    let turnPlayCostSum = 0;
    let turnActionOps = 0;
    let turnOppBurnStart = 0;
    let turnOppHandStart = 0;
    let turnDiscardedOpp = 0;
    let turnActivePid: string | null = null;
    let turnSawDiscardRecursion = false;
    let steps = 0;
    const isFast = job.mode === 'fast';

    const flushTurnLoops = (pid: string | null, endState: MatchState) => {
      if (!pid) return;
      const opp = pid === 'p1' ? 'p2' : 'p1';
      const uniq = [...new Set(turnPlayedList)].sort().slice(0, 5);
      if (uniq.length < 2) return;
      const keyTail = uniq.join('|');
      const map = gameLoops[pid]!;

      // 1) recursion_loop: same card played >=2 times in one turn OR returned from discard and played
      const counts = new Map<string, number>();
      let hasRepeat = false;
      for (const cid of turnPlayedList) {
        const next = (counts.get(cid) ?? 0) + 1;
        counts.set(cid, next);
        if (next >= 2) hasRepeat = true;
      }
      if (hasRepeat || turnSawDiscardRecursion) {
        const k = `recursion_loop|${keyTail}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
      // 2) action_chain: >=3 printed action cost spent OR >=4 play/floop ops in one turn
      if (turnPlayCostSum >= 3 || turnActionOps >= 4) {
        const k = `action_chain|${keyTail}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
      // 3) burn_cascade: enemy gained >=3 burn tokens in one turn
      if (totalBurnOnPlayer(endState, opp) - turnOppBurnStart >= 3) {
        const k = `burn_cascade|${keyTail}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
      // 4) discard_lock: opponent lost >=2 cards from hand via discard effects this turn
      if (turnDiscardedOpp >= 2 || turnOppHandStart - endState.players[opp]!.hand.length >= 2) {
        const k = `discard_lock|${keyTail}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
      // 5) freeze_lock: opponent has >=2 frozen lands/ice tokens
      if (totalFrozenOnPlayer(endState, opp) >= 2) {
        const k = `freeze_lock|${keyTail}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
    };

    const resetTurnTracker = (nextState: MatchState) => {
      const nextActive = nextState.activePlayers[0] ?? null;
      const opp = nextActive === 'p1' ? 'p2' : 'p1';
      turnActivePid = nextActive;
      turnPlayedList = [];
      turnPlayCostSum = 0;
      turnActionOps = 0;
      turnDiscardedOpp = 0;
      turnSawDiscardRecursion = false;
      turnOppBurnStart = nextActive ? totalBurnOnPlayer(nextState, opp) : 0;
      turnOppHandStart = nextActive ? nextState.players[opp]!.hand.length : 0;
    };

    resetTurnTracker(state);

    while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
      if (state.turn > prevTurn) {
        flushTurnLoops(turnActivePid, state);
        prevTurn = state.turn;
        resetTurnTracker(state);
        for (const pid of ['p1', 'p2'] as const) {
          for (const z of state.players[pid]!.zones) {
            if (z.creature) {
              const inst = state.instances[z.creature];
              if (inst) survivedIds[pid]!.add(inst.cardId);
            }
            const bIds = z.buildings?.length ? z.buildings : (z.building ? [z.building] : []);
            for (const bId of bIds) {
              const inst = state.instances[bId];
              if (inst) survivedIds[pid]!.add(inst.cardId);
            }
          }
        }
      }

      const actor = actorOf(state);
      if (!actor) break;
      const view = viewFor(deps, state, actor, isFast ? { skipCombatForecast: true } : undefined);
      const cands = !isFast && state.status === 'running'
        ? planBotCandidates(state, actor, view, deps)
        : decideBotCandidates(view, deps);

      let moved = false;
      for (const cmd of cands) {
        const res = applyCommand(state, cmd as DomainCommand, deps);
        if (res.ok) {
          if (cmd.type === 'play_card') {
            const inst = state.instances[cmd.instanceId];
            if (inst) {
              playedIds[actor]!.add(inst.cardId);
              if (actor === turnActivePid) {
                turnPlayedList.push(inst.cardId);
                turnPlayCostSum += catalog.getCard(inst.cardId)?.cost ?? 0;
                turnActionOps++;
              }
            }
          } else if (cmd.type === 'floop' && actor === turnActivePid) {
            turnActionOps++;
            const inst = state.instances[cmd.instanceId];
            if (inst) turnPlayedList.push(inst.cardId);
          }
          if (actor === turnActivePid) {
            const opp = actor === 'p1' ? 'p2' : 'p1';
            for (const ev of res.events) {
              if (ev.type === 'card_discarded' && ev.player === opp && ev.from === 'hand') {
                turnDiscardedOpp++;
              } else if (ev.type === 'card_returned' && ev.player === actor) {
                turnSawDiscardRecursion = true;
              }
            }
          }
          state = res.state;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }

    flushTurnLoops(turnActivePid, state);

    gamesPlayed++;
    if (gamesPlayed % 2000 === 0) {
      if (triples.size > TRIPLES_PRUNE_THRESHOLD) pruneSingletons(triples);
      if (quads.size > QUADS_PRUNE_THRESHOLD) pruneSingletons(quads);
      if (quints.size > QUADS_PRUNE_THRESHOLD) pruneSingletons(quints);
      if (loopSets.size > LOOPS_PRUNE_THRESHOLD) pruneLoopSingletons(loopSets);
    }
    if (parentPort && gamesPlayed % 500 === 0) {
      parentPort.postMessage({ reqId, type: 'progress', done: gamesPlayed, total: job.count });
    }

    const winner = state.winners?.[0] ?? null;
    if (winner !== 'p1' && winner !== 'p2') continue;

    const pLand1 = primaryLandOf(d1);
    const pLand2 = primaryLandOf(d2);
    const mix1 = landMixSignature(d1.lands);
    const mix2 = landMixSignature(d2.lands);
    const arch1 = d1.archetype ?? 'mix';
    const arch2 = d2.archetype ?? 'mix';
    bumpStat(landMixMatchup, `${mix1}|${mix2}`, winner === 'p1');
    bumpStat(landMixMatchup, `${mix2}|${mix1}`, winner === 'p2');
    bumpStat(archMatchup, `${arch1}|${arch2}`, winner === 'p1');
    bumpStat(archMatchup, `${arch2}|${arch1}`, winner === 'p2');

    for (const pid of ['p1', 'p2'] as const) {
      const won = winner === pid;
      const heroId = pid === 'p1' ? d1.heroId : d2.heroId;
      const oppPrimaryLand = pid === 'p1' ? pLand2 : pLand1;
      const pList = [...playedIds[pid]!];
      for (const cid of pList) {
        bumpStat(cardPlayed, cid, won);
        bumpStat(heroCard, `${heroId}|${cid}`, won);
        bumpStat(cardVsEnemyLand, `${cid}|${oppPrimaryLand}`, won);
      }
      for (const cid of survivedIds[pid]!) bumpStat(cardBoard, cid, won);

      const capped = pList.slice(0, MAX_PAIRS_CARDS_PER_PLAYER).sort();
      for (let i = 0; i < capped.length; i++) {
        for (let j = i + 1; j < capped.length; j++) {
          bumpStat(pairs, `${capped[i]!}|${capped[j]!}`, won);
        }
      }
      const triLen = Math.min(capped.length, MAX_TRIPLES_CARDS_PER_PLAYER);
      for (let i = 0; i < triLen; i++) {
        for (let j = i + 1; j < triLen; j++) {
          for (let k = j + 1; k < triLen; k++) {
            bumpStat(triples, `${capped[i]!}|${capped[j]!}|${capped[k]!}`, won);
          }
        }
      }

      // Apriori expansion of top triples -> 4-card (quads) & 5-card (quints)
      if (expandSeeds.length > 0 && pList.length >= 4) {
        const playedSet = playedIds[pid]!;
        const extraSorted = pList.slice(0, MAX_EXPAND_CARDS_PER_PLAYER).sort();
        for (let si = 0; si < expandSeeds.length; si++) {
          const seed3 = expandSeeds[si]!;
          if (!playedSet.has(seed3[0]!) || !playedSet.has(seed3[1]!) || !playedSet.has(seed3[2]!)) continue;
          const extras: string[] = [];
          for (let ei = 0; ei < extraSorted.length && extras.length < 4; ei++) {
            const c = extraSorted[ei]!;
            if (c !== seed3[0] && c !== seed3[1] && c !== seed3[2]) extras.push(c);
          }
          for (let a = 0; a < extras.length; a++) {
            const q4 = [seed3[0]!, seed3[1]!, seed3[2]!, extras[a]!].sort().join('|');
            bumpStat(quads, q4, won);
            for (let b = a + 1; b < extras.length; b++) {
              const q5 = [seed3[0]!, seed3[1]!, seed3[2]!, extras[a]!, extras[b]!].sort().join('|');
              bumpStat(quints, q5, won);
            }
          }
        }
      }

      for (const [lk, cnt] of gameLoops[pid]!.entries()) {
        bumpLoopStat(loopSets, lk, won, cnt);
      }
    }
  }

  const pairMin = job.count >= 5000 ? 3 : 1;
  const tripleMin = job.count >= 5000 ? 4 : 2;
  const quadMin = job.count >= 5000 ? 4 : 1;
  const loopMin = job.count >= 5000 ? 3 : 1;

  return {
    cardPlayed: Object.fromEntries(cardPlayed.entries()),
    cardBoard: Object.fromEntries(cardBoard.entries()),
    pairs: serializeFiltered(pairs, pairMin),
    triples: serializeFiltered(triples, tripleMin),
    quads: serializeFiltered(quads, quadMin),
    quints: serializeFiltered(quints, quadMin),
    loopSets: serializeLoopsFiltered(loopSets, loopMin),
    heroCard: serializeFiltered(heroCard, job.count >= 5000 ? 2 : 1),
    cardVsEnemyLand: serializeFiltered(cardVsEnemyLand, job.count >= 5000 ? 3 : 1),
    landMixMatchup: serializeFiltered(landMixMatchup, 1),
    archMatchup: serializeFiltered(archMatchup, 1),
    gamesPlayed,
    errors,
  };
}

function runSpsaEvalJob(job: SpsaEvalJob) {
  const rand = makeRng(job.seedOffset);
  const depsA = { config, catalog, evalWeights: job.weightsA };
  const depsB = { config, catalog, evalWeights: job.weightsB };
  const deckPool = job.decks && job.decks.length > 0 ? job.decks : officialSpecs;
  const n = deckPool.length;
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalMs = 0;
  let calls = 0;

  for (let i = 0; i < job.pairsCount; i++) {
    // Alternate 50% mirror matchups and 50% cross-deck matchups across the diverse pool.
    const d1 = deckPool[i % n]!;
    const d2 = (n > 1 && (i % 2 === 1))
      ? deckPool[(i + 1 + Math.floor(i / n)) % n]!
      : d1;
    const seed = ((job.seedOffset + i * 7919) >>> 0) || 1;
    for (const aIsP1 of [true, false]) {
      let state = createMatch({ config, catalog }, {
        players: [
          { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
          { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
        ],
        seed: seed + (rand() > 2 ? 1 : 0),
      }).state;

      let steps = 0;
      while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
        const actor = actorOf(state);
        if (!actor) break;
        const isA = (actor === 'p1') === aIsP1;
        const deps = isA ? depsA : depsB;
        const view = viewFor(deps, state, actor);
        let cands;
        if (state.status === 'running') {
          const t0 = performance.now();
          cands = planBotCandidates(state, actor, view, deps);
          totalMs += performance.now() - t0;
          calls++;
        } else {
          cands = decideBotCandidates(view, deps);
        }
        let moved = false;
        for (const cmd of cands) {
          const res = applyCommand(state, cmd as DomainCommand, deps);
          if (res.ok) {
            state = res.state;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }

      const winner = state.winners?.[0] ?? null;
      if (!winner) draws++;
      else if ((winner === 'p1') === aIsP1) winsA++;
      else winsB++;
    }
  }

  return { winsA, winsB, draws, totalMs, calls };
}

if (parentPort) {
  parentPort.on('message', (envelope: WorkerEnvelope) => {
    const { reqId, payload } = envelope;
    try {
      let result: unknown;
      switch (payload.job) {
        case 'seed_population':
          result = runSeedPopulationJob(payload);
          break;
        case 'evolve_eval':
          result = runEvolveEvalJob(payload);
          break;
        case 'breed_population':
          result = runBreedPopulationJob(payload);
          break;
        case 'koth_seed_challengers':
          result = runKothSeedChallengersJob(payload);
          break;
        case 'polish_seed_variants':
          result = runPolishSeedVariantsJob(payload);
          break;
        case 'land_seed_variants':
          result = runLandSeedVariantsJob(payload);
          break;
        case 'land_focus_stats':
          result = runLandFocusStatsJob(payload, reqId);
          break;
        case 'koth_eval':
          result = runKothEvalJob(payload);
          break;
        case 'koth_title_match':
          result = runKothTitleMatchJob(payload);
          break;
        case 'koth_gauntlet':
          result = runKothGauntletJob(payload);
          break;
        case 'stats':
          result = runStatsJob(payload, reqId);
          break;
        case 'spsa_eval':
          result = runSpsaEvalJob(payload);
          break;
      }
      parentPort!.postMessage({ reqId, ok: true, result });
    } catch (err) {
      parentPort!.postMessage({
        reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
