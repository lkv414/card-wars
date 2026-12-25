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
const TRIPLES_PRUNE_THRESHOLD = 250_000;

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

type KothGauntletJob = {
  job: 'koth_gauntlet';
  king: DeckSpec;
  opponents: Array<{ label: string; deck: DeckSpec }>;
  pairsPerOpponent: number;
  seedOffset: number;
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
};

type KothTitleMatchJob = {
  job: 'koth_title_match';
  challenger: DeckSpec;
  king: DeckSpec;
  pairsCount: number;
  seedOffset: number;
};

type StatsJob = {
  job: 'stats';
  count: number;
  seedOffset: number;
  mode: 'fast' | 'planner';
  seedDecks?: DeckSpec[];
  kothDecks?: DeckSpec[];
  archetypeChampions?: DeckSpec[];
};

type SpsaEvalJob = {
  job: 'spsa_eval';
  pairsCount: number;
  seedOffset: number;
  weightsA: BotEvalWeights;
  weightsB: BotEvalWeights;
};

type WorkerJob =
  | SeedPopulationJob
  | EvolveEvalJob
  | BreedPopulationJob
  | KothSeedChallengersJob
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

// --- Data-driven Mechanic Tagging (ZERO hardcoded card IDs) ---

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

const cardTags = new Map<string, Set<MechanicTag>>();
const cardsByLand = new Map<LandType, string[]>();
const landTagCounts = new Map<PhysicalLand, Map<MechanicTag, number>>();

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
  if (rSplit < 0.45) {
    return [primary, primary, primary, primary];
  }
  const rest = ranked.filter((x) => x.lt !== primary);
  const secondary = rest[rand() < 0.7 ? 0 : Math.floor(rand() * Math.min(4, rest.length))]!.lt;
  if (rSplit < 0.65) {
    return [primary, primary, primary, secondary];
  }
  return [primary, primary, secondary, secondary];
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
    const reliability = c.cost > 0 && c.landType !== 'rainbow' && countOfLand < 2 ? -2.5 : 0;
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
  const maxBuildings = 2 + Math.floor(rand() * 5);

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

/** Build a deck centered around a discovered 2- or 3-card combo package (data-driven, zero hardcoded IDs). */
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

  // Determine required physical lands from combo pieces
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
  const counts = new Map<string, number>();
  const deck: string[] = [];

  // Include 2–3 copies of every combo piece first
  for (const c of pkgCards) {
    if (!landSet.has(c.landType)) return null;
    const copies = Math.min(config.copyLimit, rand() < 0.65 ? 3 : 2);
    for (let k = 0; k < copies && deck.length < config.deckSize; k++) {
      const cur = counts.get(c.id) ?? 0;
      if (cur >= config.copyLimit) break;
      counts.set(c.id, cur + 1);
      deck.push(c.id);
    }
  }

  // Fill remainder using empirical cardPower + tag synergy + curve sanity
  const scoredRest: Array<{ id: string; cost: number; tagScore: number; score: number }> = [];
  for (const c of cards) {
    if (c.type === 'companion' || !landSet.has(c.landType) || counts.has(c.id)) continue;
    const tScore = tagOverlapScore(cardTags.get(c.id), recipeTags);
    const emp = cardPower ? (cardPower[c.id] ?? 0) * 0.45 : 0;
    const statScore = c.type === 'creature' ? ((c.attack ?? 0) + (c.defense ?? 0)) * 0.35 : 0;
    const curveScore = c.cost === 0 ? 3.0 : c.cost === 1 ? 2.8 : c.cost === 2 ? 1.8 : Math.max(0, 1.0 - (c.cost - 2) * 0.6);
    scoredRest.push({ id: c.id, cost: c.cost, tagScore: tScore, score: tScore * 1.8 + emp + statScore + curveScore + rand() * 5.0 });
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

/** Cross-land / cross-mechanic explorer: tests rare cards & unusual combinations across all 853 cards. */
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
  // Put tagged cards slightly ahead while keeping strong randomness for full 853-card coverage.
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

/**
 * Replace any dead/unused land types with the deck's primary used land unless a card
 * cares about distinct land diversity (e.g. while_distinct_lands / per_distinct_lands).
 */
function pruneUnusedLands(lands: PhysicalLand[], deckCards: string[]): PhysicalLand[] {
  const usedLands = new Set<PhysicalLand>();
  const countsByLand = new Map<PhysicalLand, number>();
  const noteUsed = (lt: LandType | undefined, bumpCount = false) => {
    if (!lt || lt === 'rainbow') return;
    const pl = lt as PhysicalLand;
    usedLands.add(pl);
    if (bumpCount) countsByLand.set(pl, (countsByLand.get(pl) ?? 0) + 1);
  };

  for (const cid of deckCards) {
    const meta = catalog.getCard(cid);
    if (!meta) continue;
    noteUsed(meta.landType, true);
    for (const ab of meta.abilities ?? []) {
      for (const cond of ab.conditions ?? []) {
        if (cond.kind === 'while_distinct_lands') return lands;
        if (
          cond.kind === 'while_on_land_type' ||
          cond.kind === 'while_own_creature_on_land_type' ||
          cond.kind === 'while_land_count' ||
          cond.kind === 'if_payload_land_type' ||
          cond.kind === 'if_payload_zone_land_type'
        ) {
          noteUsed(cond.landType);
        }
      }
      const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
      for (const eff of effs) {
        if (eff.op === 'attack_mod' && eff.landType) noteUsed(eff.landType);
        else if (eff.op === 'land_count_mod' && eff.landType) noteUsed(eff.landType);
        else if (eff.op === 'stat_buff' && typeof eff.amount === 'object' && eff.amount !== null) {
          if (eff.amount.kind === 'per_distinct_lands') return lands;
          if (eff.amount.kind === 'per_lands') {
            if (!eff.amount.landType) return lands;
            noteUsed(eff.amount.landType);
          }
        }
      }
    }
  }

  if (usedLands.size === 0) return lands;
  let primaryLand: PhysicalLand = [...usedLands][0]!;
  let bestCount = countsByLand.get(primaryLand) ?? 0;
  for (const lt of usedLands) {
    const c = countsByLand.get(lt) ?? 0;
    if (c > bestCount) {
      bestCount = c;
      primaryLand = lt;
    }
  }
  return lands.map((lt) => (usedLands.has(lt) ? lt : primaryLand));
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
  const cleanedCandidate: DeckSpec = { heroId, lands: cleanedLands, cards: valid, archetype };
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
      else nextLands = [main, main, sec, sec];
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
      // Sample 4 candidates and pick the highest empirical power score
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
    const recipe = ARCHETYPE_RECIPES[recipeIdx % ARCHETYPE_RECIPES.length]!;
    recipeIdx++;
    decks.push(buildArchetypeDeck(recipe, rand));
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
      if (pkgs.length > 0 && rand() < 0.35) {
        const pkg = pkgs[Math.floor(rand() * pkgs.length)]!;
        const built = buildComboPackageDeck(pkg, rand, job.cardPower);
        if (built) {
          next.push(built);
          continue;
        }
      }
      const recipe = ARCHETYPE_RECIPES[Math.floor(rand() * ARCHETYPE_RECIPES.length)]!;
      next.push(rand() < 0.25 ? buildComboExplorerDeck(rand) : buildArchetypeDeck(recipe, rand, job.cardPower));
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

/**
 * Global KOTH challenger seeding:
 * - Guarantees EVERY physical land (all 7!) gets >=2 dedicated challengers per round.
 * - Seeds ~25% of challengers around discovered 2-/3-card combo packages from combo-report.json.
 * - Keeps >=70% on non-King primary lands/heroes while allowing counter-tech hero pivots.
 */
function runKothSeedChallengersJob(job: KothSeedChallengersJob): { decks: DeckSpec[] } {
  const rand = makeRng(job.seed);
  const kingLand = primaryLandOf(job.king);
  const kingHero = job.king.heroId;
  const decks: DeckSpec[] = [];
  const pkgs = job.comboPackages ?? [];

  // 1) Guarantee >=2 challengers for EVERY ONE of the 7 physical lands (mono + hybrid)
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

  // 2) ~25% discovered 2-/3-card combo package decks
  const comboTarget = Math.min(job.count, decks.length + Math.max(2, Math.floor(job.count * 0.25)));
  let comboTries = 0;
  while (decks.length < comboTarget && pkgs.length > 0 && comboTries < comboTarget * 4) {
    comboTries++;
    const pkg = pkgs[Math.floor(rand() * pkgs.length)]!;
    const built = buildComboPackageDeck(pkg, rand, job.cardPower, rand() < 0.7 ? kingHero : undefined);
    if (built) decks.push(built);
  }

  // 3) Remaining slots: Hall of Fame variants, counter-tech hero pivots, and non-King archetypes
  const hof = job.hallOfFame ?? [];
  while (decks.length < job.count) {
    const r = rand();
    if (hof.length > 1 && r < 0.30) {
      const prev = hof[1 + Math.floor(rand() * (hof.length - 1))]!;
      decks.push(mutateDeckSmart(prev, rand, job.cardPower));
    } else if (r < 0.50) {
      // Counter-tech pivot: mutate King's deck with new hero/land split/cards
      decks.push(mutateDeckSmart(job.king, rand, job.cardPower));
    } else if (r < 0.72) {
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
  deps: { config: typeof config; catalog: typeof catalog },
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

function runKothEvalJob(job: KothEvalJob) {
  const deps = { config, catalog };
  const stats: Array<[number, number, number, number, number]> = job.challengers.map(() => [0, 0, 0, 0, 0]);
  const fieldPool = job.hallOfFame.length > 0 ? [...job.hallOfFame, ...officialSpecs.slice(0, 4)] : officialSpecs;
  let gamesPlayed = 0;
  let errors = 0;

  for (const task of job.tasks) {
    const chal = job.challengers[task.idx];
    if (!chal) continue;
    const s = stats[task.idx]!;

    // Mirrored pairs against reigning King
    for (let m = 0; m < task.vsKingPairs; m++) {
      const seed = ((task.seed + m * 7919) >>> 0) || 1;
      for (const cIsP1 of [true, false]) {
        try {
          const res = cIsP1
            ? playSingleFastGame(deps, chal, job.king, seed)
            : playSingleFastGame(deps, job.king, chal, seed + 1);
          gamesPlayed++;
          s[1] += 1;
          s[4] += res.turns;
          if ((res.winner === 'p1') === cIsP1 && res.winner !== null) s[0] += 1;
        } catch {
          errors++;
        }
      }
    }

    // Mirrored pairs against Hall of Fame / official field
    for (let m = 0; m < task.vsFieldPairs; m++) {
      const opp = fieldPool[(task.idx + m) % fieldPool.length]!;
      const seed = ((task.seed + 50000 + m * 104729) >>> 0) || 1;
      for (const cIsP1 of [true, false]) {
        try {
          const res = cIsP1
            ? playSingleFastGame(deps, chal, opp, seed)
            : playSingleFastGame(deps, opp, chal, seed + 1);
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
  let winsChallenger = 0;
  let winsKing = 0;
  let draws = 0;
  let totalTurns = 0;
  let gamesPlayed = 0;

  for (let i = 0; i < job.pairsCount; i++) {
    const seed = ((job.seedOffset + i * 7919) >>> 0) || 1;
    for (const cIsP1 of [true, false]) {
      const res = cIsP1
        ? playSingleFastGame(deps, job.challenger, job.king, seed)
        : playSingleFastGame(deps, job.king, job.challenger, seed + 1);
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
          ? playSingleFastGame(deps, job.king, opp.deck, seed)
          : playSingleFastGame(deps, opp.deck, job.king, seed + 1);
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
): DeckSpec {
  const r = rand();
  const champs = kothDecks && kothDecks.length > 0 ? kothDecks : seedDecks;

  if (r < 0.25 && champs && champs.length > 0) {
    const base = champs[Math.floor(rand() * champs.length)]!;
    return rand() < 0.5 ? base : mutateDeckSmart(base, rand);
  }
  if (r < 0.55) {
    const recipe = ARCHETYPE_RECIPES[Math.floor(rand() * ARCHETYPE_RECIPES.length)]!;
    return buildArchetypeDeck(recipe, rand);
  }
  if (r < 0.75) {
    return buildComboExplorerDeck(rand);
  }
  if (r < 0.90) {
    return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
  }
  if (archetypeChampions && archetypeChampions.length > 0) {
    const base = archetypeChampions[Math.floor(rand() * archetypeChampions.length)]!;
    return rand() < 0.5 ? base : mutateDeckSmart(base, rand);
  }
  return mutateDeckSmart(officialSpecs[Math.floor(rand() * officialSpecs.length)]!, rand);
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

function pruneSingletons(map: Map<string, [number, number]>): void {
  for (const [k, pair] of map.entries()) {
    if (pair[1] <= 1) map.delete(k);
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

function runStatsJob(job: StatsJob, reqId: number) {
  const rand = makeRng(job.seedOffset);
  const deps = { config, catalog };
  const cardPlayed = new Map<string, [number, number]>();
  const cardBoard = new Map<string, [number, number]>();
  const pairs = new Map<string, [number, number]>();
  const triples = new Map<string, [number, number]>();
  const heroCard = new Map<string, [number, number]>();
  let gamesPlayed = 0;
  let errors = 0;

  for (let g = 0; g < job.count; g++) {
    const d1 = pickDeckForStats(rand, job.seedDecks, job.kothDecks, job.archetypeChampions);
    const d2 = pickDeckForStats(rand, job.seedDecks, job.kothDecks, job.archetypeChampions);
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
    let prevTurn = state.turn;
    let steps = 0;
    const isFast = job.mode === 'fast';

    while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
      if (state.turn > prevTurn) {
        prevTurn = state.turn;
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
            if (inst) playedIds[actor]!.add(inst.cardId);
          }
          state = res.state;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }

    gamesPlayed++;
    if (gamesPlayed % 2000 === 0 && triples.size > TRIPLES_PRUNE_THRESHOLD) {
      pruneSingletons(triples);
    }
    if (parentPort && gamesPlayed % 200 === 0) {
      parentPort.postMessage({ reqId, type: 'progress', done: gamesPlayed, total: job.count });
    }

    const winner = state.winners?.[0] ?? null;
    if (winner !== 'p1' && winner !== 'p2') continue;
    for (const pid of ['p1', 'p2'] as const) {
      const won = winner === pid;
      const heroId = pid === 'p1' ? d1.heroId : d2.heroId;
      const pList = [...playedIds[pid]!];
      for (const cid of pList) {
        bumpStat(cardPlayed, cid, won);
        bumpStat(heroCard, `${heroId}|${cid}`, won);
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
    }
  }

  const pairMin = job.count >= 5000 ? 3 : 1;
  const tripleMin = job.count >= 5000 ? 4 : 2;
  return {
    cardPlayed: Object.fromEntries(cardPlayed.entries()),
    cardBoard: Object.fromEntries(cardBoard.entries()),
    pairs: serializeFiltered(pairs, pairMin),
    triples: serializeFiltered(triples, tripleMin),
    heroCard: serializeFiltered(heroCard, job.count >= 5000 ? 2 : 1),
    gamesPlayed,
    errors,
  };
}

function runSpsaEvalJob(job: SpsaEvalJob) {
  const rand = makeRng(job.seedOffset);
  const depsA = { config, catalog, evalWeights: job.weightsA };
  const depsB = { config, catalog, evalWeights: job.weightsB };
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalMs = 0;
  let calls = 0;

  for (let i = 0; i < job.pairsCount; i++) {
    const deck = officialSpecs[i % officialSpecs.length]!;
    const seed = ((job.seedOffset + i * 7919) >>> 0) || 1;
    for (const aIsP1 of [true, false]) {
      let state = createMatch({ config, catalog }, {
        players: [
          { id: 'p1', nickname: 'A', heroId: deck.heroId, lands: deck.lands, deck: deck.cards },
          { id: 'p2', nickname: 'B', heroId: deck.heroId, lands: deck.lands, deck: deck.cards },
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
