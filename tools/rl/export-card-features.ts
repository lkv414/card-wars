import fs from 'node:fs';
import path from 'node:path';
import type { AbilitySpec, CardData, LandType } from '@card-wars/domain';
import {
  PHYSICAL_LAND_TYPES,
  cards,
  catalog,
  heroes,
  officialDecks,
  validateDeckRules,
  type PhysicalLandType,
} from '@card-wars/content';
import { DEFAULT_CARD_VOCAB, LAND_ORDER } from '../../apps/server/src/bot-policy-spec';
import { config } from '../../apps/server/src/config';

const SCRATCH_DIR =
  process.env.RL_SCRATCH_DIR ||
  'C:\\Users\\dankk\\.gemini\\antigravity\\brain\\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\\scratch\\rl-runs';
const TOP_STEMS = 256;

interface DeckEntry {
  id: string;
  source: 'official' | 'human' | 'meta' | 'generated';
  heroId: string;
  lands: PhysicalLandType[];
  cards: string[];
}

interface BotWeightsShape {
  cardPlayValue?: Record<string, number>;
  pairSynergies?: Record<string, number>;
  heroCardSynergies?: Record<string, number>;
}

function loadBotWeights(): BotWeightsShape {
  const p = path.join(process.cwd(), 'apps', 'server', 'src', 'bot-weights.json');
  if (!fs.existsSync(p)) return {};
  return JSON.parse(fs.readFileSync(p, 'utf8')) as BotWeightsShape;
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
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

function extractStems(text: string): string[] {
  const out: string[] = [];
  const parts = text.toLowerCase().split(/[^а-яёa-z0-9]+/i);
  for (const raw of parts) {
    if (raw.length < 3) continue;
    out.push(raw.slice(0, 6));
  }
  return out;
}

function collectAbilities(card?: CardData, heroTextAbilities?: AbilitySpec[]): AbilitySpec[] {
  if (card) return card.abilities ?? [];
  return heroTextAbilities ?? [];
}

function buildFeatureMatrix(): {
  vocabHash: string;
  vocabSize: number;
  cardRawDim: number;
  features: number[][];
  idxToId: string[];
} {
  const triggers = new Set<string>();
  const ops = new Set<string>();
  const targetKinds = new Set<string>();
  const conds = new Set<string>();
  const stemDf = new Map<string, number>();

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const heroById = new Map(heroes.map((h) => [h.id, h]));

  const visitItem = (abilities: AbilitySpec[], text: string) => {
    for (const ab of abilities) {
      if (ab.trigger) triggers.add(ab.trigger);
      const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
      for (const e of effs) {
        if (e.op) ops.add(e.op);
      }
      for (const t of ab.targets ?? []) targetKinds.add(t.kind);
      for (const c of ab.conditions ?? []) {
        if (c.kind) conds.add(c.kind);
      }
    }
    const uniqueStems = new Set(extractStems(text));
    for (const st of uniqueStems) {
      stemDf.set(st, (stemDf.get(st) ?? 0) + 1);
    }
  };

  for (const c of cards) {
    visitItem(c.abilities ?? [], `${c.name} ${c.description ?? ''}`);
  }
  for (const h of heroes) {
    const abs = [...(h.ability ? [h.ability] : []), ...(h.abilities ?? [])];
    visitItem(abs, `${h.name} ${h.text}`);
  }

  const triggerList = [...triggers].sort();
  const opList = [...ops].sort();
  const targetKindList = [...targetKinds].sort();
  const condList = [...conds].sort();
  const stemList = [...stemDf.entries()]
    .filter(([, df]) => df >= 3)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1))
    .slice(0, TOP_STEMS)
    .map(([st]) => st);

  const triggerIdx = new Map(triggerList.map((v, i) => [v, i]));
  const opIdx = new Map(opList.map((v, i) => [v, i]));
  const targetKindIdx = new Map(targetKindList.map((v, i) => [v, i]));
  const condIdx = new Map(condList.map((v, i) => [v, i]));
  const stemIdx = new Map(stemList.map((v, i) => [v, i]));
  const landIdx = new Map(LAND_ORDER.map((v, i) => [v, i]));

  // 22 numeric/categorical + triggers + ops + targetKinds + conds + 5 addCost + 3 abFlags + stems
  const NUMERIC_DIM = 22;
  const ADD_COST_DIM = 5;
  const AB_FLAG_DIM = 3;
  const cardRawDim =
    NUMERIC_DIM +
    triggerList.length +
    opList.length +
    targetKindList.length +
    condList.length +
    ADD_COST_DIM +
    AB_FLAG_DIM +
    stemList.length;

  const offTrig = NUMERIC_DIM;
  const offOp = offTrig + triggerList.length;
  const offTk = offOp + opList.length;
  const offCond = offTk + targetKindList.length;
  const offAdd = offCond + condList.length;
  const offFlag = offAdd + ADD_COST_DIM;
  const offStem = offFlag + AB_FLAG_DIM;

  const features: number[][] = [];
  for (let i = 0; i < DEFAULT_CARD_VOCAB.vocabSize; i++) {
    const id = DEFAULT_CARD_VOCAB.idxToId[i]!;
    const row = new Array<number>(cardRawDim).fill(0);
    if (i === 0) {
      features.push(row);
      continue;
    }
    const card = cardById.get(id);
    const hero = heroById.get(id);
    let abilities: AbilitySpec[] = [];
    let text = '';

    if (card) {
      row[0] = card.cost / 4;
      row[1] = card.type === 'creature' ? 1 : 0;
      row[2] = card.type === 'building' ? 1 : 0;
      row[3] = card.type === 'spell' ? 1 : 0;
      row[4] = card.type === 'companion' ? 1 : 0;
      row[5] = 0; // isHero
      const li = landIdx.get(card.landType);
      if (li !== undefined) row[6 + li] = 1; // 6..13
      row[14] = (card.attack ?? 0) / 10;
      row[15] = (card.defense ?? 0) / 15;
      row[16] = card.rumble ? 1 : 0;
      row[17] = card.absorb ? 1 : 0;
      abilities = collectAbilities(card);
      text = `${card.name} ${card.description ?? ''}`;
      row[18] = Math.min(abilities.length, 4) / 4;
      row[19] = abilities.some((a) => a.kind === 'active') ? 1 : 0;
      row[20] = abilities.some((a) => a.kind === 'passive') ? 1 : 0;
      row[21] = Math.min(Math.max(...abilities.map((a) => a.cost ?? 0), 0), 3) / 3;
    } else if (hero) {
      row[5] = 1; // isHero
      const abs = [...(hero.ability ? [hero.ability] : []), ...(hero.abilities ?? [])];
      abilities = collectAbilities(undefined, abs);
      text = `${hero.name} ${hero.text}`;
      row[18] = Math.min(abilities.length, 4) / 4;
      row[19] = abilities.some((a) => a.kind === 'active') ? 1 : 0;
      row[20] = abilities.some((a) => a.kind === 'passive') ? 1 : 0;
      row[21] = Math.min(Math.max(...abilities.map((a) => a.cost ?? 0), 0), 3) / 3;
    }

    for (const ab of abilities) {
      if (ab.trigger) {
        const ti = triggerIdx.get(ab.trigger);
        if (ti !== undefined) row[offTrig + ti] = 1;
      }
      const effs = ab.effect ? (Array.isArray(ab.effect) ? ab.effect : [ab.effect]) : [];
      for (const e of effs) {
        const oi = opIdx.get(e.op);
        if (oi !== undefined) row[offOp + oi] = 1;
      }
      for (const t of ab.targets ?? []) {
        const tki = targetKindIdx.get(t.kind);
        if (tki !== undefined) row[offTk + tki] = 1;
      }
      for (const c of ab.conditions ?? []) {
        if (c.kind) {
          const ci = condIdx.get(c.kind);
          if (ci !== undefined) row[offCond + ci] = 1;
        }
      }
      if (ab.additionalCost) {
        if (ab.additionalCost.discardFromHand) row[offAdd + 0] = 1;
        if (ab.additionalCost.destroyOwnCreature) row[offAdd + 1] = 1;
        if (ab.additionalCost.destroyOwnBuilding) row[offAdd + 2] = 1;
        if (ab.additionalCost.floopOwnCreature) row[offAdd + 3] = 1;
        if (ab.additionalCost.payLife) row[offAdd + 4] = 1;
      }
      if (ab.optional) row[offFlag + 0] = 1;
      if (ab.oncePerTurn) row[offFlag + 1] = 1;
      if (ab.oncePerGame) row[offFlag + 2] = 1;
    }

    for (const st of extractStems(text)) {
      const si = stemIdx.get(st);
      if (si !== undefined) row[offStem + si] = 1;
    }

    features.push(row);
  }

  return {
    vocabHash: DEFAULT_CARD_VOCAB.vocabHash,
    vocabSize: DEFAULT_CARD_VOCAB.vocabSize,
    cardRawDim,
    features,
    idxToId: DEFAULT_CARD_VOCAB.idxToId,
  };
}

function generateLegalDeck(
  rng: () => number,
  heroId: string,
  lands: PhysicalLandType[],
  id: string,
  weights: BotWeightsShape,
): DeckEntry | null {
  const landSet = new Set<LandType>(lands);
  const landCounts = new Map<LandType, number>();
  for (const l of lands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);

  const playablePool = cards.filter((c) => {
    if (c.type === 'companion') return false;
    if (c.landType === 'rainbow') return true;
    if (!landSet.has(c.landType)) return false;
    const req = c.cost === 0 ? 0 : Math.max(config.landRequirementPerCard, c.cost);
    return (landCounts.get(c.landType) ?? 0) >= req;
  });
  if (playablePool.length < 15) return null;

  const baseWeight = (c: CardData): number => {
    const playVal = weights.cardPlayValue?.[c.id] ?? 0;
    const heroSyn = weights.heroCardSynergies?.[`${heroId}|${c.id}`] ?? 0;
    const curveBonus = c.cost === 0 ? 1.8 : c.cost === 1 ? 2.2 : c.cost === 2 ? 1.0 : 0.4;
    const onLandBonus = c.landType !== 'rainbow' && landSet.has(c.landType) ? 0.6 : 0;
    return Math.max(0.25, 1.8 + curveBonus + onLandBonus + playVal * 0.14 + heroSyn * 0.25);
  };

  const picked: string[] = [];
  const counts = new Map<string, number>();
  const creatures = playablePool.filter((c) => c.type === 'creature');
  const buildings = playablePool.filter((c) => c.type === 'building');
  const spells = playablePool.filter((c) => c.type === 'spell');

  const targetCreatures = 20 + Math.floor(rng() * 5); // 20..24
  const targetBuildings = buildings.length > 0 ? 3 + Math.floor(rng() * 4) : 0; // 3..6

  const tryAdd = (pool: CardData[]): boolean => {
    const avail = pool.filter((c) => (counts.get(c.id) ?? 0) < config.copyLimit);
    if (avail.length === 0) return false;
    const ws = avail.map((c) => {
      let w = baseWeight(c);
      for (const existing of counts.keys()) {
        if (existing === c.id) continue;
        const ps = weights.pairSynergies?.[pairKey(existing, c.id)] ?? 0;
        if (ps > 0) w += Math.min(2.0, ps * 0.3);
      }
      return w;
    });
    const card = weightedPick(rng, avail, ws);
    counts.set(card.id, (counts.get(card.id) ?? 0) + 1);
    picked.push(card.id);
    return true;
  };

  let cCount = 0;
  let bCount = 0;
  while (picked.length < config.deckSize) {
    if (cCount < targetCreatures && creatures.length > 0 && tryAdd(creatures)) {
      cCount++;
      continue;
    }
    if (bCount < targetBuildings && buildings.length > 0 && tryAdd(buildings)) {
      bCount++;
      continue;
    }
    if (spells.length > 0 && tryAdd(spells)) continue;
    if (!tryAdd(playablePool)) break;
  }

  if (picked.length !== config.deckSize) {
    console.warn(`gen fail len ${id}: ${picked.length}/${config.deckSize}`);
    return null;
  }
  const issues = validateDeckRules({ heroId, lands, cards: picked }, { catalog, config });
  if (issues.length > 0) {
    console.warn(`gen fail rules ${id}: ${issues.map((i) => i.code).join(',')}`);
    return null;
  }
  return { id, source: 'generated', heroId, lands, cards: picked };
}

function deckDedupKey(heroId: string, lands: string[], deckCards: string[]): string {
  return `${heroId}::${[...lands].sort().join(',')}::${[...deckCards].sort().join(',')}`;
}

function extractMetaDecksFromFile(
  filePath: string,
  prefix: string,
  valDeps: { catalog: typeof catalog; config: typeof config },
  seen: Set<string>,
  out: DeckEntry[],
  skipped: Array<{ id: string; reason: string }>,
): void {
  if (!fs.existsSync(filePath)) return;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  let idx = 0;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const rawCards = Array.isArray(obj.cards) ? obj.cards : Array.isArray(obj.deck) ? obj.deck : null;
    if (typeof obj.heroId === 'string' && Array.isArray(obj.lands) && rawCards) {
      const heroId = obj.heroId;
      const lands = obj.lands.map(String) as PhysicalLandType[];
      const deckCards = rawCards.map(String);
      const id = `${prefix}:${typeof obj.id === 'string' ? obj.id : idx++}`;
      const issues = validateDeckRules({ heroId, lands, cards: deckCards }, valDeps);
      if (issues.length > 0) {
        skipped.push({ id, reason: issues.map((i) => i.code).slice(0, 3).join(',') });
        return;
      }
      const key = deckDedupKey(heroId, lands, deckCards);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ id, source: 'meta', heroId, lands, cards: deckCards });
      return;
    }
    for (const val of Object.values(obj)) walk(val);
  };
  walk(raw);
}

function buildTrainingDecks(outDir: string): {
  decks: DeckEntry[];
  skipped: Array<{ id: string; reason: string }>;
} {
  const decks: DeckEntry[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  const seen = new Set<string>();
  const valDeps = { catalog, config };
  const botWeights = loadBotWeights();

  // 1. Official decks.
  for (const od of officialDecks) {
    const expanded = [...od.deck];
    const lands = od.lands as PhysicalLandType[];
    const issues = validateDeckRules({ heroId: od.heroId, lands, cards: expanded }, valDeps);
    if (issues.length === 0) {
      seen.add(deckDedupKey(od.heroId, lands, expanded));
      decks.push({ id: `official:${od.id}`, source: 'official', heroId: od.heroId, lands, cards: expanded });
    } else {
      skipped.push({ id: `official:${od.id}`, reason: issues.map((i) => i.code).join(',') });
    }
  }

  // 2. Human benchmark decks (skip decks containing removed Halloween cards).
  const benchPath = path.join(process.cwd(), 'tools', 'human-benchmark-decks.json');
  if (fs.existsSync(benchPath)) {
    const raw = JSON.parse(fs.readFileSync(benchPath, 'utf8')) as {
      decks: Array<{ id: string; heroId: string; lands: PhysicalLandType[]; cards: string[] }>;
    };
    for (const hd of raw.decks) {
      const issues = validateDeckRules({ heroId: hd.heroId, lands: hd.lands, cards: hd.cards }, valDeps);
      if (issues.length === 0) {
        const key = deckDedupKey(hd.heroId, hd.lands, hd.cards);
        if (!seen.has(key)) {
          seen.add(key);
          decks.push({ id: `human:${hd.id}`, source: 'human', heroId: hd.heroId, lands: hd.lands, cards: hd.cards });
        }
      } else {
        skipped.push({ id: `human:${hd.id}`, reason: issues.map((i) => i.code).slice(0, 3).join(',') });
      }
    }
  }

  // 3. Valid non-Halloween meta champions from evolved_meta_798.json (if present) + legacy files.
  extractMetaDecksFromFile(
    path.join(outDir, 'evolved_meta_798.json'),
    'evo798',
    valDeps,
    seen,
    decks,
    skipped,
  );
  extractMetaDecksFromFile(
    path.join(process.cwd(), 'tools', 'evolved-decks.json'),
    'evolved',
    valDeps,
    seen,
    decks,
    skipped,
  );
  extractMetaDecksFromFile(
    path.join(process.cwd(), 'tools', 'koth-champions.json'),
    'koth',
    valDeps,
    seen,
    decks,
    skipped,
  );

  // 4. 120 synergistic legal decks covering all 7 physical lands & all 74 heroes.
  const rng = mulberry32(0x20261227);
  const phys = [...PHYSICAL_LAND_TYPES];
  for (let i = 0; i < 120; i++) {
    const hero = heroes[i % heroes.length]!;
    let lands: PhysicalLandType[];
    if (i < 21) {
      // 3 mono-land decks per each of the 7 physical land types (including lava!).
      const l = phys[i % phys.length]!;
      lands = [l, l, l, l];
    } else if (i < 77) {
      // Dual-land combinations (2+2).
      const a = phys[Math.floor(rng() * phys.length)]!;
      let b = phys[Math.floor(rng() * phys.length)]!;
      if (b === a) b = phys[(phys.indexOf(a) + 1) % phys.length]!;
      lands = [a, a, b, b];
    } else if (i < 102) {
      // Triple-land (2+1+1).
      const a = phys[Math.floor(rng() * phys.length)]!;
      const rest = phys.filter((x) => x !== a);
      const b = rest[Math.floor(rng() * rest.length)]!;
      const c = rest.filter((x) => x !== b)[Math.floor(rng() * (rest.length - 1))]!;
      lands = [a, a, b, c];
    } else {
      // 4 distinct lands.
      const pool = [...phys];
      lands = [];
      for (let k = 0; k < 4; k++) {
        const pick = Math.floor(rng() * pool.length);
        lands.push(pool.splice(pick, 1)[0]!);
      }
    }
    const deck = generateLegalDeck(rng, hero.id, lands, `gen:${i}:${hero.id}`, botWeights);
    if (deck) {
      const key = deckDedupKey(deck.heroId, deck.lands, deck.cards);
      if (!seen.has(key)) {
        seen.add(key);
        decks.push(deck);
      }
    } else {
      skipped.push({ id: `gen:${i}`, reason: 'gen_failed' });
    }
  }

  return { decks, skipped };
}

const outDir = getArg('--out-dir', SCRATCH_DIR);
fs.mkdirSync(outDir, { recursive: true });

const featData = buildFeatureMatrix();
const featPath = path.join(outDir, 'card_features.json');
fs.writeFileSync(featPath, JSON.stringify(featData));

const deckData = buildTrainingDecks(outDir);
const deckPath = path.join(outDir, 'training_decks.json');
fs.writeFileSync(deckPath, JSON.stringify(deckData, null, 2));

console.log(
  `Exported card_features.json: vocabSize=${featData.vocabSize}, cardRawDim=${featData.cardRawDim}, vocabHash=${featData.vocabHash}`,
);
console.log(
  `Exported training_decks.json: ${deckData.decks.length} legal decks (official=${deckData.decks.filter((d) => d.source === 'official').length}, human=${deckData.decks.filter((d) => d.source === 'human').length}, meta=${deckData.decks.filter((d) => d.source === 'meta').length}, generated=${deckData.decks.filter((d) => d.source === 'generated').length}), skipped=${deckData.skipped.length}`,
);
for (const s of deckData.skipped) {
  console.log(`  skipped ${s.id}: ${s.reason}`);
}
