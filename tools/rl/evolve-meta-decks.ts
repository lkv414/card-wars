import fs from 'node:fs';
import path from 'node:path';
import type { CardData, LandType, MatchState } from '@card-wars/domain';
import { applyCommand, createMatch, type Command as DomainCommand } from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import {
  PHYSICAL_LAND_TYPES,
  cards,
  catalog,
  heroes,
  officialDecks,
  validateDeckRules,
  type PhysicalLandType,
} from '@card-wars/content';
import { decideBotCandidates } from '../../apps/server/src/bot';
import { config } from '../../apps/server/src/config';

const deps = { config, catalog };
const MAX_STEPS = 240;

interface EvolvedDeck {
  id: string;
  source: 'meta';
  heroId: string;
  lands: PhysicalLandType[];
  cards: string[];
  winrate: number;
}

interface BotWeightsShape {
  cardPlayValue?: Record<string, number>;
  pairSynergies?: Record<string, number>;
  heroCardSynergies?: Record<string, number>;
}

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]!;
  return fallback;
}

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function loadBotWeights(): BotWeightsShape {
  const p = path.join(process.cwd(), 'apps', 'server', 'src', 'bot-weights.json');
  if (!fs.existsSync(p)) return {};
  return JSON.parse(fs.readFileSync(p, 'utf8')) as BotWeightsShape;
}

function weightedPick<T>(rng: () => number, items: T[], weights: number[]): T {
  let total = 0;
  for (const w of weights) total += Math.max(0.05, w);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= Math.max(0.05, weights[i]!);
    if (r <= 0) return items[i]!;
  }
  return items[items.length - 1]!;
}

function playableForLands(lands: PhysicalLandType[]): CardData[] {
  const landSet = new Set<LandType>(lands);
  const counts = new Map<LandType, number>();
  for (const l of lands) counts.set(l, (counts.get(l) ?? 0) + 1);
  return cards.filter((c) => {
    if (c.type === 'companion') return false;
    if (c.landType === 'rainbow') return true;
    if (!landSet.has(c.landType)) return false;
    const req = c.cost === 0 ? 0 : Math.max(config.landRequirementPerCard, c.cost);
    return (counts.get(c.landType) ?? 0) >= req;
  });
}

function scoreCardWeight(
  c: CardData,
  heroId: string,
  landSet: Set<LandType>,
  existingCounts: Map<string, number>,
  weights: BotWeightsShape,
): number {
  const playVal = weights.cardPlayValue?.[c.id] ?? 0;
  const heroSyn = weights.heroCardSynergies?.[`${heroId}|${c.id}`] ?? 0;
  const curve = c.cost === 0 ? 2.1 : c.cost === 1 ? 2.5 : c.cost === 2 ? 0.9 : 0.3;
  const onLand = c.landType !== 'rainbow' && landSet.has(c.landType) ? 0.7 : 0;
  let w = 1.6 + curve + onLand + playVal * 0.16 + heroSyn * 0.25;
  for (const ex of existingCounts.keys()) {
    if (ex === c.id) continue;
    const ps = weights.pairSynergies?.[pairKey(ex, c.id)] ?? 0;
    if (ps > 0) w += Math.min(2.2, ps * 0.35);
  }
  return Math.max(0.2, w);
}

function buildSeedDeck(
  rng: () => number,
  heroId: string,
  lands: PhysicalLandType[],
  pool: CardData[],
  weights: BotWeightsShape,
): string[] {
  const landSet = new Set<LandType>(lands);
  const creatures = pool.filter((c) => c.type === 'creature');
  const buildings = pool.filter((c) => c.type === 'building');
  const spells = pool.filter((c) => c.type === 'spell');
  const picked: string[] = [];
  const counts = new Map<string, number>();

  const targetCreatures = 20 + Math.floor(rng() * 5);
  const targetBuildings = buildings.length > 0 ? 2 + Math.floor(rng() * 4) : 0;

  const tryAdd = (sub: CardData[]): boolean => {
    const avail = sub.filter((c) => (counts.get(c.id) ?? 0) < config.copyLimit);
    if (avail.length === 0) return false;
    const ws = avail.map((c) => scoreCardWeight(c, heroId, landSet, counts, weights));
    const card = weightedPick(rng, avail, ws);
    counts.set(card.id, (counts.get(card.id) ?? 0) + 1);
    picked.push(card.id);
    return true;
  };

  let cc = 0;
  let bc = 0;
  while (picked.length < config.deckSize) {
    if (cc < targetCreatures && creatures.length > 0 && tryAdd(creatures)) {
      cc++;
      continue;
    }
    if (bc < targetBuildings && buildings.length > 0 && tryAdd(buildings)) {
      bc++;
      continue;
    }
    if (spells.length > 0 && tryAdd(spells)) continue;
    if (!tryAdd(pool)) break;
  }
  return picked;
}

function mutateDeck(
  rng: () => number,
  heroId: string,
  lands: PhysicalLandType[],
  base: string[],
  pool: CardData[],
  weights: BotWeightsShape,
  mutCount: number,
): string[] {
  const landSet = new Set<LandType>(lands);
  const out = [...base];
  const counts = new Map<string, number>();
  for (const id of out) counts.set(id, (counts.get(id) ?? 0) + 1);

  for (let m = 0; m < mutCount; m++) {
    const pos = Math.floor(rng() * out.length);
    const oldId = out[pos]!;
    const oldCnt = counts.get(oldId) ?? 1;
    if (oldCnt <= 1) counts.delete(oldId);
    else counts.set(oldId, oldCnt - 1);

    const avail = pool.filter((c) => c.id !== oldId && (counts.get(c.id) ?? 0) < config.copyLimit);
    if (avail.length === 0) {
      counts.set(oldId, oldCnt);
      continue;
    }
    const ws = avail.map((c) => scoreCardWeight(c, heroId, landSet, counts, weights));
    const rep = weightedPick(rng, avail, ws);
    out[pos] = rep.id;
    counts.set(rep.id, (counts.get(rep.id) ?? 0) + 1);
  }
  return out;
}

function runFastDuel(
  d1: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  d2: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  seed: number,
): number {
  let state: MatchState = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'A', heroId: d1.heroId, deck: [...d1.cards], lands: [...d1.lands] },
      { id: 'p2', nickname: 'B', heroId: d2.heroId, deck: [...d2.cards], lands: [...d2.lands] },
    ],
    seed,
  }).state;

  let steps = 0;
  while (state.status !== 'finished' && steps < MAX_STEPS) {
    const actor =
      state.status === 'mulligan'
        ? state.order.find((id) => state.mulliganDecisions[id] === undefined)
        : state.pending
          ? state.pending.player
          : state.activePlayers.find((id) => !state.players[id]?.battleReady);
    if (!actor) break;
    const view = viewFor(deps, state, actor, { journal: [] });
    const cands = decideBotCandidates(view, deps);
    let moved = false;
    for (const c of cands) {
      const r = applyCommand(state, c as DomainCommand, deps);
      if (r.ok) {
        state = r.state;
        moved = true;
        break;
      }
    }
    if (!moved) break;
    steps++;
  }
  if (state.status === 'finished' && state.winners?.length) {
    const p1 = state.winners.includes('p1');
    const p2 = state.winners.includes('p2');
    if (p1 && !p2) return 1;
    if (p2 && !p1) return 0;
  }
  const diff = (state.players.p1?.lives ?? 0) - (state.players.p2?.lives ?? 0);
  if (diff > 0) return 0.75;
  if (diff < 0) return 0.25;
  return 0.5;
}

const SCRATCH_DIR =
  process.env.RL_SCRATCH_DIR ||
  'C:\\Users\\dankk\\.gemini\\antigravity\\brain\\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\\scratch\\rl-runs';
const outPath = getArg('--out', path.join(SCRATCH_DIR, 'evolved_meta_798.json'));
const gens = Number(getArg('--gens', '5'));
const popSize = Number(getArg('--pop', '10'));
const evalPairs = Number(getArg('--pairs', '2')); // 2 mirrored pairs = 4 games per candidate per gen

const weights = loadBotWeights();
const rng = mulberry32(0x798c0de);

// Build gauntlet from valid official + valid human decks.
const gauntlet: Array<{ heroId: string; lands: PhysicalLandType[]; cards: string[] }> = [];
for (const od of officialDecks) {
  const lands = od.lands as PhysicalLandType[];
  if (validateDeckRules({ heroId: od.heroId, lands, cards: [...od.deck] }, deps).length === 0) {
    gauntlet.push({ heroId: od.heroId, lands, cards: [...od.deck] });
  }
}
const humanPath = path.join(process.cwd(), 'tools', 'human-benchmark-decks.json');
if (fs.existsSync(humanPath)) {
  const parsed = JSON.parse(fs.readFileSync(humanPath, 'utf8')) as {
    decks: Array<{ heroId: string; lands: PhysicalLandType[]; cards: string[] }>;
  };
  for (const hd of parsed.decks) {
    if (validateDeckRules({ heroId: hd.heroId, lands: hd.lands, cards: hd.cards }, deps).length === 0) {
      gauntlet.push({ heroId: hd.heroId, lands: hd.lands, cards: [...hd.cards] });
    }
  }
}

// 28 archetypes: 2 mono-land + 2 dual-land per each of the 7 physical land types.
const phys = [...PHYSICAL_LAND_TYPES];
const heroIds = heroes.map((h) => h.id);
const archetypes: Array<{ name: string; heroId: string; lands: PhysicalLandType[] }> = [];
for (let i = 0; i < phys.length; i++) {
  const a = phys[i]!;
  const b = phys[(i + 1) % phys.length]!;
  const c = phys[(i + 3) % phys.length]!;
  archetypes.push({ name: `${a}-mono-1`, heroId: heroIds[(i * 4 + 0) % heroIds.length]!, lands: [a, a, a, a] });
  archetypes.push({ name: `${a}-mono-2`, heroId: heroIds[(i * 4 + 1) % heroIds.length]!, lands: [a, a, a, a] });
  archetypes.push({ name: `${a}-${b}-dual`, heroId: heroIds[(i * 4 + 2) % heroIds.length]!, lands: [a, a, b, b] });
  archetypes.push({ name: `${a}-${c}-dual`, heroId: heroIds[(i * 4 + 3) % heroIds.length]!, lands: [a, a, c, c] });
}

// Pick top synergistic hero override for a few key archetypes if present in heroCardSynergies.
const heroPoolStrong = [
  'ricardio-ab40f25',
  'death-8c73b80',
  'hunson-abadeer-3613a3a',
  'jake-e93a01c',
  'billy-eebb206',
  'ice-king-105b469',
  'princess-bubblegum-81b5519',
  'marceline-0757aa3',
  'flame-princess-66c3a6e',
  'lemongrab-e345000',
  'bmo-f0dc351',
  'finn-d429d3e',
].filter((id) => heroIds.includes(id));

const t0 = performance.now();
const evolved: EvolvedDeck[] = [];
console.log(`Evolving ${archetypes.length} meta decks on 798-card catalog (gens=${gens}, pop=${popSize}, pairs=${evalPairs}, gauntlet=${gauntlet.length})...`);

for (let ai = 0; ai < archetypes.length; ai++) {
  const arch = archetypes[ai]!;
  const heroId = ai % 2 === 0 && heroPoolStrong.length > 0
    ? heroPoolStrong[ai % heroPoolStrong.length]!
    : arch.heroId;
  const pool = playableForLands(arch.lands);
  if (pool.length < 18) continue;

  let pop: Array<{ cards: string[]; wr: number }> = [];
  for (let p = 0; p < popSize; p++) {
    const deck = buildSeedDeck(rng, heroId, arch.lands, pool, weights);
    if (validateDeckRules({ heroId, lands: arch.lands, cards: deck }, deps).length === 0) {
      pop.push({ cards: deck, wr: 0 });
    }
  }
  if (pop.length === 0) continue;

  for (let g = 0; g < gens; g++) {
    for (const cand of pop) {
      let score = 0;
      for (let k = 0; k < evalPairs; k++) {
        const opp = gauntlet[(ai * 5 + g * 3 + k * 7) % gauntlet.length]!;
        const s = 5000 + ai * 1000 + g * 100 + k * 17;
        score += runFastDuel({ heroId, lands: arch.lands, cards: cand.cards }, opp, s);
        score += 1 - runFastDuel(opp, { heroId, lands: arch.lands, cards: cand.cards }, s);
      }
      cand.wr = score / (evalPairs * 2);
    }
    pop.sort((a, b) => b.wr - a.wr);
    if (g < gens - 1) {
      const elites = pop.slice(0, Math.max(2, Math.min(4, pop.length)));
      const next: Array<{ cards: string[]; wr: number }> = elites.map((e) => ({ cards: [...e.cards], wr: e.wr }));
      while (next.length < popSize) {
        const parent = elites[Math.floor(rng() * elites.length)]!;
        const mutCount = 3 + Math.floor(rng() * 5);
        const child = mutateDeck(rng, heroId, arch.lands, parent.cards, pool, weights, mutCount);
        if (validateDeckRules({ heroId, lands: arch.lands, cards: child }, deps).length === 0) {
          next.push({ cards: child, wr: 0 });
        }
      }
      pop = next;
    }
  }

  const best = pop[0]!;
  evolved.push({
    id: `evo798:${arch.name}`,
    source: 'meta',
    heroId,
    lands: arch.lands,
    cards: best.cards,
    winrate: Number(best.wr.toFixed(3)),
  });
  console.log(`  [${ai + 1}/${archetypes.length}] ${arch.name} (${heroId}): wr=${(best.wr * 100).toFixed(1)}%`);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(
  outPath,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      catalogCards: cards.length,
      decks: evolved,
    },
    null,
    2,
  ),
);
const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`Saved ${evolved.length} evolved 798-card meta decks to ${outPath} in ${elapsed}s`);
