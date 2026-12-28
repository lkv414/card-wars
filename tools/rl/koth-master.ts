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
  lands as catalogLands,
  officialDecks,
  validateDeckRules,
  type PhysicalLandType,
} from '@card-wars/content';
import type { Command } from '@card-wars/protocol';
import { decideBotCandidates, planBotCandidates } from '../../apps/server/src/bot';
import {
  evaluatePolicyForView,
  getActivePolicyModel,
  type LoadedPolicyModel,
} from '../../apps/server/src/bot-policy';
import { DEFAULT_CARD_VOCAB } from '../../apps/server/src/bot-policy-spec';
import { config } from '../../apps/server/src/config';

const deps = { config, catalog };
const MAX_STEPS_NN = 260;
const MAX_STEPS_HYBRID = 300;
const MASTER_VALUE_WEIGHT = 70;
const SHARE_BASE_URL = 'https://card-wars.lkv414.workers.dev/decks?deck=';

const LAND_NAMES_RU: Record<PhysicalLandType, string> = {
  corn: 'Кукуруза',
  blue: 'Синие равнины',
  good: 'Добрые земли',
  ice: 'Мороз',
  sand: 'Песок',
  swamp: 'Болото',
  lava: 'Лава',
};

const LAND_SHORT_RU: Record<PhysicalLandType, string> = {
  corn: 'Кукуруза',
  blue: 'Синие',
  good: 'Добрые',
  ice: 'Мороз',
  sand: 'Песок',
  swamp: 'Болото',
  lava: 'Лава',
};

type FamilyName = PhysicalLandType | 'open';

interface DeckEntry {
  id: string;
  name: string;
  source: string;
  family?: FamilyName;
  heroId: string;
  lands: PhysicalLandType[];
  landIds?: string[];
  cards: string[];
  description?: string;
  evoWr?: number;
}

interface BotWeightsShape {
  cardPlayValue?: Record<string, number>;
  pairSynergies?: Record<string, number>;
  heroCardSynergies?: Record<string, number>;
}

interface MatchupResult {
  aId: string;
  bId: string;
  aWins: number;
  bWins: number;
  draws: number;
  capped: number;
  games: number;
}

interface StandingRow {
  rank: number;
  id: string;
  name: string;
  source: string;
  family?: string;
  heroId: string;
  heroName: string;
  lands: PhysicalLandType[];
  landIds: string[];
  cards: string[];
  wins: number;
  losses: number;
  draws: number;
  capped: number;
  games: number;
  points: number;
  winrate: number;
  shareUrl: string;
  shareCodeValid: boolean;
  validationErrors: string[];
  stats: DeckSummaryStats;
}

interface DeckSummaryStats {
  creatures: number;
  spells: number;
  buildings: number;
  avgCost: number;
  curve: [number, number, number, number];
  keyBuildings: Array<{ id: string; name: string; count: number }>;
  coreCards: Array<{ id: string; name: string; type: string; landType: string; cost: number; count: number }>;
}

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1] !== undefined) return process.argv[idx + 1]!;
  return fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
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

// --- Exact v3 deck share link encoder / verifier (mirrors apps/client/src/decks.ts) ---

function crc32(text: string): number {
  let crc = 0xffffffff;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function base64UrlEncode(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(text: string): string {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

const cardById = new Map<string, CardData>();
const cardBySuffix = new Map<string, string>();
const suffixCollisions = new Set<string>();
for (const c of cards) {
  cardById.set(c.id, c);
  const dash = c.id.lastIndexOf('-');
  const suffix = dash >= 0 ? c.id.slice(dash + 1) : '';
  if (suffix.length === 7) {
    if (cardBySuffix.has(suffix)) suffixCollisions.add(suffix);
    else cardBySuffix.set(suffix, c.id);
  }
}

const heroNameById = new Map<string, string>();
for (const h of heroes) heroNameById.set(h.id, h.name);

const landsByType = new Map<PhysicalLandType, string[]>();
for (const lt of PHYSICAL_LAND_TYPES) landsByType.set(lt, []);
for (const l of catalogLands) {
  const arr = landsByType.get(l.landType as PhysicalLandType);
  if (arr) arr.push(l.id);
}

function pickRealLandIds(landTypes: PhysicalLandType[]): string[] {
  const seen = new Map<PhysicalLandType, number>();
  return landTypes.map((lt) => {
    const pool = landsByType.get(lt) ?? [];
    if (pool.length === 0) return '';
    const idx = seen.get(lt) ?? 0;
    seen.set(lt, idx + 1);
    return pool[idx % pool.length]!;
  });
}

function encodeDeckCode(deck: {
  name: string;
  heroId: string;
  lands: PhysicalLandType[];
  landIds?: string[];
  cards: string[];
  description?: string;
}): string {
  const counts = new Map<string, number>();
  for (const cid of deck.cards) counts.set(cid, (counts.get(cid) ?? 0) + 1);

  let canV3 = true;
  const compact: Array<[string, number]> = [];
  for (const [cid, count] of counts.entries()) {
    const dash = cid.lastIndexOf('-');
    const suffix = dash >= 0 ? cid.slice(dash + 1) : '';
    if (suffix.length !== 7 || suffixCollisions.has(suffix) || cardBySuffix.get(suffix) !== cid) {
      canV3 = false;
      break;
    }
    compact.push([suffix, count]);
  }
  const payloadObj: Record<string, unknown> = {
    v: canV3 ? 3 : 2,
    n: deck.name,
    h: deck.heroId,
    l: deck.lands,
    c: canV3 ? compact : Array.from(counts.entries()),
  };
  if (deck.landIds?.some(Boolean)) payloadObj.li = deck.landIds;
  const cleanDesc = deck.description?.trim();
  if (cleanDesc) payloadObj.d = cleanDesc.slice(0, 200);
  const payload = JSON.stringify(payloadObj);
  const crc = crc32(payload).toString(16).padStart(8, '0');
  return `${base64UrlEncode(payload)}.${crc}`;
}

function verifyDeckCode(
  code: string,
  expected: { heroId: string; lands: PhysicalLandType[]; cards: string[]; landIds?: string[] },
): boolean {
  const dot = code.lastIndexOf('.');
  if (dot <= 0) return false;
  let payload: string;
  try {
    payload = base64UrlDecode(code.slice(0, dot));
  } catch {
    return false;
  }
  const expectedCrc = crc32(payload).toString(16).padStart(8, '0');
  if (code.slice(dot + 1) !== expectedCrc) return false;

  const parsed = JSON.parse(payload) as {
    v: number;
    h: string;
    l: string[];
    c: Array<[string, number]>;
    li?: string[];
  };
  if (parsed.h !== expected.heroId) return false;
  if (parsed.l.length !== expected.lands.length) return false;
  for (let i = 0; i < expected.lands.length; i++) {
    if (parsed.l[i] !== expected.lands[i]) return false;
  }
  if (expected.landIds && parsed.li) {
    for (let i = 0; i < expected.landIds.length; i++) {
      if (parsed.li[i] !== expected.landIds[i]) return false;
    }
  }
  const expanded: string[] = [];
  for (const [token, cnt] of parsed.c) {
    const cid = parsed.v === 3 ? cardBySuffix.get(token) : token;
    if (!cid || !cardById.has(cid)) return false;
    for (let i = 0; i < cnt; i++) expanded.push(cid);
  }
  if (expanded.length !== expected.cards.length) return false;
  const a = [...expanded].sort();
  const b = [...expected.cards].sort();
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// --- Deck rule checks & synergy helpers ---

function tileCountsOf(lands: PhysicalLandType[]): Map<PhysicalLandType, number> {
  const m = new Map<PhysicalLandType, number>();
  for (const l of lands) m.set(l, (m.get(l) ?? 0) + 1);
  return m;
}

function cardLandCountsOf(deckCards: string[]): Map<LandType, number> {
  const m = new Map<LandType, number>();
  for (const id of deckCards) {
    const c = cardById.get(id);
    if (!c) continue;
    m.set(c.landType, (m.get(c.landType) ?? 0) + 1);
  }
  return m;
}

function isCleanDeck(
  deck: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  focusLand?: FamilyName,
  allowHumanBypass = false,
): boolean {
  if (deck.lands.length !== config.landsPerPlayer) return false;
  if (deck.cards.length !== config.deckSize) return false;
  for (const id of deck.cards) {
    const c = cardById.get(id);
    if (!c || c.type === 'companion') return false;
  }
  if (validateDeckRules({ heroId: deck.heroId, lands: deck.lands, cards: deck.cards }, deps).length !== 0) {
    return false;
  }
  if (allowHumanBypass) return true;

  const tCounts = tileCountsOf(deck.lands);
  const cCounts = cardLandCountsOf(deck.cards);
  for (const [lt, tCount] of tCounts.entries()) {
    const have = cCounts.get(lt) ?? 0;
    if (tCount === 1 && have < 6) return false;
    if (tCount >= 2 && have < 8) return false;
    if (tCount === 4 && have < 16) return false;
  }
  if (focusLand && focusLand !== 'open') {
    if ((tCounts.get(focusLand) ?? 0) < 2) return false;
    if ((cCounts.get(focusLand) ?? 0) < 16) return false;
  }
  return true;
}

function deckSignature(heroId: string, lands: PhysicalLandType[], deckCards: string[]): string {
  const ls = [...lands].sort().join(',');
  const cs = [...deckCards].sort().join(',');
  return `${heroId}|${ls}|${cs}`;
}

function playableForLands(lands: PhysicalLandType[]): CardData[] {
  const tCounts = tileCountsOf(lands);
  return cards.filter((c) => {
    if (c.type === 'companion') return false;
    if (c.landType === 'rainbow') return true;
    const haveTiles = tCounts.get(c.landType as PhysicalLandType) ?? 0;
    if (haveTiles === 0) return false;
    const req = c.cost === 0 ? 0 : Math.max(config.landRequirementPerCard, c.cost);
    return haveTiles >= req;
  });
}

function scoreCardWeight(
  c: CardData,
  heroId: string,
  tCounts: Map<PhysicalLandType, number>,
  existingCounts: Map<string, number>,
  weights: BotWeightsShape,
  focusLand: FamilyName,
): number {
  const playVal = weights.cardPlayValue?.[c.id] ?? 0;
  const heroSyn = weights.heroCardSynergies?.[`${heroId}|${c.id}`] ?? 0;
  const curve = c.cost === 0 ? 2.1 : c.cost === 1 ? 2.6 : c.cost === 2 ? 0.9 : 0.25;
  const isFocus = focusLand !== 'open' && c.landType === focusLand;
  const onLand = c.landType !== 'rainbow' && tCounts.has(c.landType as PhysicalLandType) ? 0.8 : 0;
  const bldgBonus = c.type === 'building' ? 0.55 : 0;
  let w = 1.4 + curve + onLand + bldgBonus + (isFocus ? 1.1 : 0) + playVal * 0.17 + heroSyn * 0.25;

  // Mild synergy boost for pairs already in deck.
  let synAdded = 0;
  for (const ex of existingCounts.keys()) {
    if (ex === c.id) continue;
    const ps = weights.pairSynergies?.[pairKey(ex, c.id)] ?? 0;
    if (ps > 0) synAdded += Math.min(1.5, ps * 0.3);
  }
  w += Math.min(3.0, synAdded);

  // Avoid over-weighting dead ice-token synergy if no ice tiles.
  if (c.landType === 'rainbow' && !tCounts.has('ice')) {
    const raw = JSON.stringify(c).toLowerCase();
    if (raw.includes('жетон') && raw.includes('мороз')) w *= 0.25;
  }
  return Math.max(0.15, w);
}

function pickLandSplit(rng: () => number, focusLand: FamilyName): PhysicalLandType[] {
  const others = PHYSICAL_LAND_TYPES.filter((l) => l !== focusLand);
  const pickOther = (exclude: PhysicalLandType[] = []): PhysicalLandType => {
    const avail = others.filter((x) => !exclude.includes(x));
    return avail[Math.floor(rng() * avail.length)]!;
  };
  if (focusLand !== 'open') {
    const r = rng();
    if (r < 0.36) return [focusLand, focusLand, focusLand, focusLand];
    if (r < 0.66) {
      const o = pickOther();
      return [focusLand, focusLand, o, o];
    }
    if (r < 0.88) {
      const o = pickOther();
      return [focusLand, focusLand, focusLand, o];
    }
    const o1 = pickOther();
    const o2 = pickOther([o1]);
    return [focusLand, focusLand, o1, o2];
  }
  // Open family: mono, 3/1, 2/2, 2/1/1, or rare 4-land rainbow splash.
  const all = [...PHYSICAL_LAND_TYPES];
  const r = rng();
  const a = all[Math.floor(rng() * all.length)]!;
  const b = all.filter((x) => x !== a)[Math.floor(rng() * (all.length - 1))]!;
  if (r < 0.22) return [a, a, a, a];
  if (r < 0.56) return [a, a, b, b];
  if (r < 0.78) return [a, a, a, b];
  if (r < 0.93) {
    const c = all.filter((x) => x !== a && x !== b)[Math.floor(rng() * (all.length - 2))]!;
    return [a, a, b, c];
  }
  const shuffled = [...all].sort(() => rng() - 0.5);
  return [shuffled[0]!, shuffled[1]!, shuffled[2]!, shuffled[3]!];
}

function minCardsForTileCount(tCount: number): number {
  if (tCount >= 4) return 16;
  if (tCount >= 2) return 8;
  return 6;
}

function repairDeckForLands(
  rng: () => number,
  heroId: string,
  lands: PhysicalLandType[],
  rawCards: string[],
  weights: BotWeightsShape,
  focusLand: FamilyName,
): string[] | null {
  const tCounts = tileCountsOf(lands);
  const pool = playableForLands(lands);
  if (pool.length < 16) return null;
  const poolIds = new Set(pool.map((c) => c.id));

  const kept: string[] = [];
  const counts = new Map<string, number>();
  for (const cid of rawCards) {
    if (!poolIds.has(cid)) continue;
    const cnt = counts.get(cid) ?? 0;
    if (cnt >= config.copyLimit) continue;
    kept.push(cid);
    counts.set(cid, cnt + 1);
  }

  const pickAndAdd = (sub: CardData[]): boolean => {
    const avail = sub.filter((c) => (counts.get(c.id) ?? 0) < config.copyLimit);
    if (avail.length === 0) return false;
    const ws = avail.map((c) => scoreCardWeight(c, heroId, tCounts, counts, weights, focusLand));
    const chosen = weightedPick(rng, avail, ws);
    kept.push(chosen.id);
    counts.set(chosen.id, (counts.get(chosen.id) ?? 0) + 1);
    return true;
  };

  // Helper to remove lowest-value surplus card to make room for minimum quotas.
  const trimSurplusCard = (protectedLand?: LandType): boolean => {
    const cCounts = cardLandCountsOf(kept);
    const candidatesIdx: Array<{ idx: number; score: number }> = [];
    for (let i = 0; i < kept.length; i++) {
      const cid = kept[i]!;
      const c = cardById.get(cid)!;
      if (protectedLand && c.landType === protectedLand) continue;
      if (c.landType !== 'rainbow') {
        const lt = c.landType as PhysicalLandType;
        const req = Math.max(
          minCardsForTileCount(tCounts.get(lt) ?? 0),
          focusLand !== 'open' && lt === focusLand ? 16 : 0,
        );
        if ((cCounts.get(lt) ?? 0) <= req) continue;
      }
      const val = scoreCardWeight(c, heroId, tCounts, counts, weights, focusLand);
      candidatesIdx.push({ idx: i, score: val + rng() * 0.8 });
    }
    if (candidatesIdx.length === 0) return false;
    candidatesIdx.sort((a, b) => a.score - b.score);
    const remIdx = candidatesIdx[0]!.idx;
    const [removed] = kept.splice(remIdx, 1);
    if (!removed) return false;
    const prev = counts.get(removed) ?? 1;
    if (prev <= 1) counts.delete(removed);
    else counts.set(removed, prev - 1);
    return true;
  };

  // Enforce per-land minimums first (and focus >= 16).
  const reqLands: Array<{ lt: PhysicalLandType; min: number }> = [];
  for (const [lt, tCount] of tCounts.entries()) {
    const min = Math.max(minCardsForTileCount(tCount), focusLand !== 'open' && lt === focusLand ? 16 : 0);
    reqLands.push({ lt, min });
  }
  reqLands.sort((a, b) => b.min - a.min);

  for (const { lt, min } of reqLands) {
    const sub = pool.filter((c) => c.landType === lt);
    let safety = 0;
    while ((cardLandCountsOf(kept).get(lt) ?? 0) < min && safety < 40) {
      safety++;
      if (kept.length >= config.deckSize) {
        if (!trimSurplusCard(lt)) break;
      }
      if (!pickAndAdd(sub)) break;
    }
  }

  // Trim excess if somehow > 40.
  while (kept.length > config.deckSize) {
    if (!trimSurplusCard()) kept.pop();
  }

  // Fill remaining slots targeting 18-25 creatures, 2-6 buildings, 10-16 spells.
  const creatures = pool.filter((c) => c.type === 'creature');
  const buildings = pool.filter((c) => c.type === 'building');
  const spells = pool.filter((c) => c.type === 'spell');
  const targetB = buildings.length > 0 ? 2 + Math.floor(rng() * 5) : 0;
  const targetC = 18 + Math.floor(rng() * 8);

  while (kept.length < config.deckSize) {
    let bNow = 0;
    let cNow = 0;
    for (const id of kept) {
      const t = cardById.get(id)?.type;
      if (t === 'building') bNow++;
      else if (t === 'creature') cNow++;
    }
    if (bNow < targetB && buildings.length > 0 && pickAndAdd(buildings)) continue;
    if (cNow < targetC && creatures.length > 0 && pickAndAdd(creatures)) continue;
    if (spells.length > 0 && rng() < 0.7 && pickAndAdd(spells)) continue;
    if (!pickAndAdd(pool)) break;
  }

  if (!isCleanDeck({ heroId, lands, cards: kept }, focusLand)) return null;
  return kept;
}

function buildSeedDeck(
  rng: () => number,
  heroId: string,
  lands: PhysicalLandType[],
  weights: BotWeightsShape,
  focusLand: FamilyName,
): string[] | null {
  return repairDeckForLands(rng, heroId, lands, [], weights, focusLand);
}

const STRONG_HERO_IDS = [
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
  'goose-choose-32f1df9',
  'gunter-f6f466e',
  'jake-2x2-0b47549',
].filter((id) => heroNameById.has(id));

const allHeroIds = heroes.map((h) => h.id);

function pickHeroForDeck(rng: () => number, deckCards: string[], weights: BotWeightsShape): string {
  if (rng() < 0.55 && weights.heroCardSynergies) {
    let bestHero = '';
    let bestScore = -1e9;
    const pool = STRONG_HERO_IDS.length > 0 ? STRONG_HERO_IDS : allHeroIds;
    for (const hid of pool) {
      let s = rng() * 0.8;
      for (const cid of deckCards) {
        s += weights.heroCardSynergies[`${hid}|${cid}`] ?? 0;
      }
      if (s > bestScore) {
        bestScore = s;
        bestHero = hid;
      }
    }
    if (bestHero) return bestHero;
  }
  if (rng() < 0.6 && STRONG_HERO_IDS.length > 0) {
    return STRONG_HERO_IDS[Math.floor(rng() * STRONG_HERO_IDS.length)]!;
  }
  return allHeroIds[Math.floor(rng() * allHeroIds.length)]!;
}

function mutateCandidate(
  rng: () => number,
  parent: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  partner: { heroId: string; lands: PhysicalLandType[]; cards: string[] } | null,
  weights: BotWeightsShape,
  focusLand: FamilyName,
): { heroId: string; lands: PhysicalLandType[]; cards: string[] } | null {
  let heroId = parent.heroId;
  let lands = [...parent.lands];
  let draft = [...parent.cards];

  // 25% crossover with compatible elite
  if (partner && rng() < 0.25) {
    const half = 20;
    const a = [...parent.cards].sort(() => rng() - 0.5).slice(0, half);
    const b = [...partner.cards].sort(() => rng() - 0.5).slice(0, config.deckSize - half);
    draft = [...a, ...b];
    if (rng() < 0.5) heroId = partner.heroId;
  }

  // 15% land-split exploration
  if (rng() < 0.15) {
    lands = pickLandSplit(rng, focusLand);
  }

  // 20% hero mutation
  if (rng() < 0.2) {
    heroId = pickHeroForDeck(rng, draft, weights);
  }

  const tCounts = tileCountsOf(lands);
  const pool = playableForLands(lands);
  const counts = new Map<string, number>();
  for (const cid of draft) counts.set(cid, (counts.get(cid) ?? 0) + 1);

  // Copy tuning (boost a 1x or 2x card to 2x/3x by swapping a weak 1x) OR 2-6 card swaps
  const doCopyTune = rng() < 0.35;
  if (doCopyTune && draft.length >= 2) {
    const boostable = [...counts.entries()].filter(([, cnt]) => cnt < config.copyLimit);
    const trimmable = draft
      .map((cid, idx) => ({ cid, idx, cnt: counts.get(cid) ?? 1 }))
      .filter((x) => x.cnt === 1);
    if (boostable.length > 0 && trimmable.length > 0) {
      const target = boostable[Math.floor(rng() * boostable.length)]![0];
      const victim = trimmable[Math.floor(rng() * trimmable.length)]!;
      draft[victim.idx] = target;
      counts.set(target, (counts.get(target) ?? 0) + 1);
      counts.delete(victim.cid);
    }
  }

  const swapCount = 2 + Math.floor(rng() * 5); // 2..6 swaps
  for (let s = 0; s < swapCount; s++) {
    if (draft.length === 0 || pool.length === 0) break;
    const pos = Math.floor(rng() * draft.length);
    const oldId = draft[pos]!;
    const oldCnt = counts.get(oldId) ?? 1;
    if (oldCnt <= 1) counts.delete(oldId);
    else counts.set(oldId, oldCnt - 1);

    const avail = pool.filter((c) => c.id !== oldId && (counts.get(c.id) ?? 0) < config.copyLimit);
    if (avail.length === 0) {
      counts.set(oldId, oldCnt);
      continue;
    }
    const ws = avail.map((c) => scoreCardWeight(c, heroId, tCounts, counts, weights, focusLand));
    const rep = weightedPick(rng, avail, ws);
    draft[pos] = rep.id;
    counts.set(rep.id, (counts.get(rep.id) ?? 0) + 1);
  }

  const repaired = repairDeckForLands(rng, heroId, lands, draft, weights, focusLand);
  if (!repaired) return null;
  return { heroId, lands, cards: repaired };
}

// --- Simulation engines ---

function actorOf(state: MatchState): 'p1' | 'p2' | null {
  if (state.status === 'finished') return null;
  if (state.status === 'mulligan') {
    const pid = state.order.find((id) => state.mulliganDecisions[id] === undefined);
    return pid === 'p1' || pid === 'p2' ? pid : null;
  }
  if (state.pending) {
    return state.pending.player === 'p1' || state.pending.player === 'p2' ? state.pending.player : null;
  }
  const active = state.activePlayers.find((id) => !state.players[id]?.battleReady);
  return active === 'p1' || active === 'p2' ? active : null;
}

function pickNN(
  state: MatchState,
  actor: 'p1' | 'p2',
  policyModel: LoadedPolicyModel,
): Command[] {
  const view = viewFor(deps, state, actor, { journal: [] });
  const raw =
    state.status === 'mulligan'
      ? ([
          { type: 'keep_hand', player: actor },
          { type: 'mulligan', player: actor },
        ] as Command[])
      : decideBotCandidates(view, deps);
  if (raw.length <= 1) return raw;
  const { logits } = evaluatePolicyForView(policyModel, view, raw, deps, DEFAULT_CARD_VOCAB);
  const indexed = raw.map((cmd, idx) => ({
    cmd,
    idx,
    logit: idx < logits.length ? logits[idx]! : -Infinity,
  }));
  indexed.sort((a, b) => (b.logit - a.logit) || (a.idx - b.idx));
  return indexed.map((x) => x.cmd);
}

function runDuel(
  d1: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  d2: { heroId: string; lands: PhysicalLandType[]; cards: string[] },
  seed: number,
  agent: 'nn' | 'hybrid',
  policyModel: LoadedPolicyModel,
): { winner: 'p1' | 'p2' | 'draw'; scoreP1: number; capped: boolean } {
  let state = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'P1', heroId: d1.heroId, deck: [...d1.cards], lands: [...d1.lands] },
      { id: 'p2', nickname: 'P2', heroId: d2.heroId, deck: [...d2.cards], lands: [...d2.lands] },
    ],
    seed,
  }).state;

  const maxSteps = agent === 'hybrid' ? MAX_STEPS_HYBRID : MAX_STEPS_NN;
  let steps = 0;
  while (state.status !== 'finished' && steps < maxSteps) {
    const actor = actorOf(state);
    if (!actor) break;
    let cands: Command[];
    if (agent === 'hybrid') {
      const view = viewFor(deps, state, actor, { journal: [] });
      cands = planBotCandidates(state, actor, view, deps, {
        policyModel,
        policyValueWeight: MASTER_VALUE_WEIGHT,
      });
    } else {
      cands = pickNN(state, actor, policyModel);
    }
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
    const w1 = state.winners.includes('p1');
    const w2 = state.winners.includes('p2');
    if (w1 && !w2) return { winner: 'p1', scoreP1: 1, capped: false };
    if (w2 && !w1) return { winner: 'p2', scoreP1: 0, capped: false };
    return { winner: 'draw', scoreP1: 0.5, capped: false };
  }
  const diff = (state.players.p1?.lives ?? 0) - (state.players.p2?.lives ?? 0);
  const soft = agent === 'nn' ? 0.5 + Math.max(-0.2, Math.min(0.2, diff / 50)) : 0.5;
  return { winner: 'draw', scoreP1: soft, capped: true };
}

function loadHumanDecks(): DeckEntry[] {
  const humanPath = path.join(process.cwd(), 'tools', 'human-benchmark-decks.json');
  if (!fs.existsSync(humanPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(humanPath, 'utf8')) as {
    decks: Array<{ id: string; name: string; heroId: string; lands: PhysicalLandType[]; cards: string[] }>;
  };
  const out: DeckEntry[] = [];
  for (const hd of parsed.decks) {
    if (isCleanDeck({ heroId: hd.heroId, lands: hd.lands, cards: hd.cards }, undefined, true)) {
      out.push({
        id: hd.id,
        name: hd.name,
        source: 'human',
        heroId: hd.heroId,
        lands: [...hd.lands],
        cards: [...hd.cards],
      });
    }
  }
  return out;
}

function loadStage0Decks(): DeckEntry[] {
  const scratchDir =
    process.env.RL_SCRATCH_DIR ||
    'C:\\Users\\dankk\\.gemini\\antigravity\\brain\\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\\scratch\\rl-runs';
  const p = path.join(scratchDir, 'evolved_meta_798.json');
  if (!fs.existsSync(p)) return [];
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as {
    decks: Array<{ id: string; heroId: string; lands: PhysicalLandType[]; cards: string[]; winrate?: number }>;
  };
  const out: DeckEntry[] = [];
  for (const d of parsed.decks) {
    if (isCleanDeck({ heroId: d.heroId, lands: d.lands, cards: d.cards })) {
      out.push({
        id: d.id,
        name: d.id,
        source: 'stage0',
        heroId: d.heroId,
        lands: [...d.lands],
        cards: [...d.cards],
        evoWr: d.winrate,
      });
    }
  }
  return out;
}

function summarizeDeck(deckCards: string[]): DeckSummaryStats {
  const counts = new Map<string, number>();
  let creatures = 0;
  let spells = 0;
  let buildings = 0;
  let costSum = 0;
  const curve: [number, number, number, number] = [0, 0, 0, 0];

  for (const cid of deckCards) {
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
    const c = cardById.get(cid);
    if (!c) continue;
    if (c.type === 'creature') creatures++;
    else if (c.type === 'spell') spells++;
    else if (c.type === 'building') buildings++;
    costSum += c.cost;
    curve[Math.min(3, c.cost) as 0 | 1 | 2 | 3]++;
  }

  const keyBuildings: Array<{ id: string; name: string; count: number }> = [];
  const coreCards: Array<{ id: string; name: string; type: string; landType: string; cost: number; count: number }> = [];
  for (const [cid, count] of counts.entries()) {
    const c = cardById.get(cid);
    if (!c) continue;
    if (c.type === 'building') keyBuildings.push({ id: cid, name: c.name, count });
    coreCards.push({ id: cid, name: c.name, type: c.type, landType: c.landType, cost: c.cost, count });
  }
  keyBuildings.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru'));
  coreCards.sort((a, b) => b.count - a.count || a.cost - b.cost || a.name.localeCompare(b.name, 'ru'));

  return {
    creatures,
    spells,
    buildings,
    avgCost: Number((costSum / Math.max(1, deckCards.length)).toFixed(2)),
    curve,
    keyBuildings,
    coreCards: coreCards.slice(0, 12),
  };
}

function landLabelRu(lands: PhysicalLandType[]): string {
  const counts = tileCountsOf(lands);
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([lt, cnt]) => (cnt === 4 ? LAND_NAMES_RU[lt] : `${LAND_SHORT_RU[lt]}×${cnt}`));
  return parts.join(' + ');
}

function computeStandings(contenders: DeckEntry[], matchups: MatchupResult[]): StandingRow[] {
  const acc = new Map<
    string,
    { wins: number; losses: number; draws: number; capped: number; games: number }
  >();
  for (const c of contenders) {
    acc.set(c.id, { wins: 0, losses: 0, draws: 0, capped: 0, games: 0 });
  }
  for (const m of matchups) {
    const a = acc.get(m.aId);
    const b = acc.get(m.bId);
    if (!a || !b) continue;
    a.wins += m.aWins;
    a.losses += m.bWins;
    a.draws += m.draws;
    a.capped += m.capped;
    a.games += m.games;

    b.wins += m.bWins;
    b.losses += m.aWins;
    b.draws += m.draws;
    b.capped += m.capped;
    b.games += m.games;
  }

  const rows: StandingRow[] = contenders.map((c) => {
    const st = acc.get(c.id)!;
    const points = st.wins + 0.5 * st.draws;
    const wr = st.games > 0 ? points / st.games : 0;
    const landIds = c.landIds?.length === 4 ? c.landIds : pickRealLandIds(c.lands);
    const validationErrors = validateDeckRules({ heroId: c.heroId, lands: c.lands, cards: c.cards }, deps).map(
      (i) => i.code,
    );
    const shareCode = encodeDeckCode({
      name: c.name,
      heroId: c.heroId,
      lands: c.lands,
      landIds,
      cards: c.cards,
      description: c.description,
    });
    const shareCodeValid = verifyDeckCode(shareCode, {
      heroId: c.heroId,
      lands: c.lands,
      landIds,
      cards: c.cards,
    });
    return {
      rank: 0,
      id: c.id,
      name: c.name,
      source: c.source,
      family: c.family,
      heroId: c.heroId,
      heroName: heroNameById.get(c.heroId) ?? c.heroId,
      lands: c.lands,
      landIds,
      cards: c.cards,
      wins: st.wins,
      losses: st.losses,
      draws: st.draws,
      capped: st.capped,
      games: st.games,
      points,
      winrate: Number(wr.toFixed(4)),
      shareUrl: `${SHARE_BASE_URL}${shareCode}`,
      shareCodeValid,
      validationErrors,
      stats: summarizeDeck(c.cards),
    };
  });

  rows.sort((a, b) => b.winrate - a.winrate || b.wins - a.wins || a.losses - b.losses || a.id.localeCompare(b.id));
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });
  return rows;
}

// --- Mode: evolve ---

function runEvolve(): void {
  const family = getArg('--land', 'corn') as FamilyName;
  const outPath = getArg('--out', '');
  const popSize = Number(getArg('--pop', '16'));
  const gens = Number(getArg('--gens', '8'));
  const evalPairs = Number(getArg('--pairs', '6'));
  const seedBase = Number(getArg('--seed', String(0x9000 + family.charCodeAt(0) * 131 + family.length * 17)));
  if (!outPath) throw new Error('--out is required');

  const policyModel = getActivePolicyModel();
  if (!policyModel) throw new Error('Active policy model failed to load');
  const weights = loadBotWeights();
  const rng = mulberry32(seedBase);

  const humanDecks = loadHumanDecks();
  const stage0Decks = loadStage0Decks();
  const officialValid: DeckEntry[] = [];
  for (const od of officialDecks) {
    const ls = od.lands as PhysicalLandType[];
    if (isCleanDeck({ heroId: od.heroId, lands: ls, cards: [...od.deck] }, undefined, true)) {
      officialValid.push({
        id: `off:${od.id}`,
        name: od.name,
        source: 'official',
        heroId: od.heroId,
        lands: [...ls],
        cards: [...od.deck],
      });
    }
  }
  const baseGauntlet: DeckEntry[] = [...humanDecks, ...officialValid.slice(0, 6)];

  // Seed initial population.
  const t0 = performance.now();
  const seenSigs = new Set<string>();
  let pop: Array<{ heroId: string; lands: PhysicalLandType[]; cards: string[]; wr: number; origin: string }> = [];

  const pushUnique = (
    cand: { heroId: string; lands: PhysicalLandType[]; cards: string[] } | null,
    origin: string,
  ): boolean => {
    if (!cand) return false;
    if (!isCleanDeck(cand, family)) return false;
    const sig = deckSignature(cand.heroId, cand.lands, cand.cards);
    if (seenSigs.has(sig)) return false;
    seenSigs.add(sig);
    pop.push({ ...cand, wr: 0, origin });
    return true;
  };

  for (const hd of humanDecks) {
    pushUnique({ heroId: hd.heroId, lands: hd.lands, cards: hd.cards }, `seed:${hd.id}`);
  }
  for (const sd of stage0Decks) {
    if (pop.length >= Math.floor(popSize * 0.65)) break;
    pushUnique({ heroId: sd.heroId, lands: sd.lands, cards: sd.cards }, `seed:${sd.id}`);
  }
  // Ensure we also seed at least one mono deck if specific land.
  if (family !== 'open') {
    const monoLands: PhysicalLandType[] = [family, family, family, family];
    for (let k = 0; k < 3 && pop.length < popSize; k++) {
      const h = STRONG_HERO_IDS[(k + Math.floor(rng() * STRONG_HERO_IDS.length)) % STRONG_HERO_IDS.length]!;
      pushUnique({ heroId: h, lands: monoLands, cards: buildSeedDeck(rng, h, monoLands, weights, family) ?? [] }, 'seed:mono');
    }
  }
  let seedTries = 0;
  while (pop.length < popSize && seedTries < popSize * 12) {
    seedTries++;
    const lands = pickLandSplit(rng, family);
    const h = STRONG_HERO_IDS.length > 0 && rng() < 0.7
      ? STRONG_HERO_IDS[Math.floor(rng() * STRONG_HERO_IDS.length)]!
      : allHeroIds[Math.floor(rng() * allHeroIds.length)]!;
    const cardsBuilt = buildSeedDeck(rng, h, lands, weights, family);
    if (cardsBuilt) pushUnique({ heroId: h, lands, cards: cardsBuilt }, 'seed:syn');
  }

  if (pop.length === 0) throw new Error(`[evolve:${family}] empty initial population`);
  if (baseGauntlet.length === 0) throw new Error(`[evolve:${family}] empty gauntlet`);
  console.log(`[evolve:${family}] start pop=${pop.length} gens=${gens} pairs=${evalPairs} gauntlet=${baseGauntlet.length}`);

  let prevElites: DeckEntry[] = [];
  for (let g = 0; g < gens; g++) {
    const genGauntlet: DeckEntry[] = [...baseGauntlet, ...prevElites.slice(0, 2)];
    for (let ci = 0; ci < pop.length; ci++) {
      const cand = pop[ci]!;
      let score = 0;
      for (let p = 0; p < evalPairs; p++) {
        const opp = genGauntlet[(g * 5 + ci * 3 + p * 7) % genGauntlet.length]!;
        const s = seedBase + g * 10007 + ci * 97 + p * 1009;
        score += runDuel(cand, opp, s, 'nn', policyModel).scoreP1;
        score += 1 - runDuel(opp, cand, s, 'nn', policyModel).scoreP1;
      }
      cand.wr = score / (evalPairs * 2);
    }
    pop.sort((a, b) => b.wr - a.wr);
    prevElites = pop.slice(0, 2).map((e, idx) => ({
      id: `${family}-g${g}-e${idx}`,
      name: `${family}-g${g}-e${idx}`,
      source: 'elite',
      heroId: e.heroId,
      lands: e.lands,
      cards: e.cards,
    }));

    const best = pop[0]!;
    console.log(
      `  [evolve:${family}] gen ${g + 1}/${gens} best=${(best.wr * 100).toFixed(1)}% top4=[${pop
        .slice(0, 4)
        .map((x) => `${(x.wr * 100).toFixed(0)}%`)
        .join(', ')}] (${heroNameById.get(best.heroId) ?? best.heroId}, ${landLabelRu(best.lands)})`,
    );

    if (g < gens - 1) {
      const elites = pop.slice(0, Math.max(3, Math.min(5, pop.length)));
      const next: typeof pop = elites.map((e) => ({ ...e, cards: [...e.cards], lands: [...e.lands] }));
      const nextSigs = new Set<string>(next.map((e) => deckSignature(e.heroId, e.lands, e.cards)));
      let attempts = 0;
      while (next.length < popSize && attempts < popSize * 20) {
        attempts++;
        const parent = elites[Math.floor(rng() * elites.length)]!;
        const partner = elites.length > 1 ? elites[Math.floor(rng() * elites.length)]! : null;
        const child = mutateCandidate(rng, parent, partner === parent ? null : partner, weights, family);
        if (!child) continue;
        if (!isCleanDeck(child, family)) continue;
        const sig = deckSignature(child.heroId, child.lands, child.cards);
        if (nextSigs.has(sig)) continue;
        nextSigs.add(sig);
        next.push({ ...child, wr: 0, origin: `gen:${g + 1}` });
      }
      pop = next;
    }
  }

  // Final verification pass on top 8 distinct candidates with larger mirrored gauntlet.
  const verifyPool = pop.slice(0, Math.min(8, pop.length));
  const verifyPairs = Math.max(evalPairs, 10);
  for (let i = 0; i < verifyPool.length; i++) {
    const cand = verifyPool[i]!;
    let score = 0;
    for (let p = 0; p < verifyPairs; p++) {
      const opp = baseGauntlet[p % baseGauntlet.length]!;
      const s = seedBase + 900001 + i * 31 + p * 2003;
      score += runDuel(cand, opp, s, 'nn', policyModel).scoreP1;
      score += 1 - runDuel(opp, cand, s, 'nn', policyModel).scoreP1;
    }
    cand.wr = score / (verifyPairs * 2);
  }
  verifyPool.sort((a, b) => b.wr - a.wr);

  const finalists: DeckEntry[] = verifyPool.slice(0, 4).map((e, idx) => {
    const hName = heroNameById.get(e.heroId) ?? e.heroId;
    const fLabel = family === 'open' ? 'Микс' : LAND_NAMES_RU[family];
    return {
      id: `koth:${family}:${idx + 1}`,
      name: `Топ-${idx + 1} ${fLabel}: ${hName}`,
      source: `evolved:${family}`,
      family,
      heroId: e.heroId,
      lands: e.lands,
      landIds: pickRealLandIds(e.lands),
      cards: e.cards,
      evoWr: Number(e.wr.toFixed(4)),
    };
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        family,
        elapsedSec: Number(((performance.now() - t0) / 1000).toFixed(1)),
        popSize,
        gens,
        evalPairs,
        finalists,
      },
      null,
      2,
    ),
  );
  console.log(
    `[evolve:${family}] DONE in ${((performance.now() - t0) / 1000).toFixed(1)}s -> ${outPath} (top=${(finalists[0]!.evoWr! * 100).toFixed(1)}%)`,
  );
}

// --- Mode: round-robin ---

function runRoundRobin(): void {
  const contendersPath = getArg('--contenders', '');
  const outPath = getArg('--out', '');
  const pairs = Number(getArg('--pairs', '3'));
  const chunkIdx = Number(getArg('--chunk-idx', '0'));
  const chunkTotal = Number(getArg('--chunk-total', '1'));
  const seed = Number(getArg('--seed', '9001'));
  const agent = (getArg('--agent', 'hybrid') === 'nn' ? 'nn' : 'hybrid') as 'nn' | 'hybrid';
  if (!contendersPath || !outPath) throw new Error('--contenders and --out required');

  const policyModel = getActivePolicyModel();
  if (!policyModel) throw new Error('Active policy model failed to load');

  const raw = JSON.parse(fs.readFileSync(contendersPath, 'utf8')) as { contenders?: DeckEntry[]; decks?: DeckEntry[] };
  const contenders = raw.contenders ?? raw.decks ?? [];
  if (contenders.length < 2) throw new Error('Need at least 2 contenders');

  const allPairs: Array<[number, number]> = [];
  for (let i = 0; i < contenders.length; i++) {
    for (let j = i + 1; j < contenders.length; j++) {
      allPairs.push([i, j]);
    }
  }
  const myPairs = allPairs.filter((_, idx) => idx % chunkTotal === chunkIdx);
  const t0 = performance.now();
  const matchups: MatchupResult[] = [];
  let gamesDone = 0;
  const totalGames = myPairs.length * pairs * 2;

  console.log(
    `[rr chunk ${chunkIdx + 1}/${chunkTotal}] agent=${agent} pairs=${myPairs.length}/${allPairs.length} (${totalGames} games)`,
  );

  for (let mi = 0; mi < myPairs.length; mi++) {
    const [i, j] = myPairs[mi]!;
    const da = contenders[i]!;
    const db = contenders[j]!;
    let aWins = 0;
    let bWins = 0;
    let draws = 0;
    let capped = 0;

    for (let p = 0; p < pairs; p++) {
      const gSeed = seed + i * 1009 + j * 131 + p * 7919;
      const r1 = runDuel(da, db, gSeed, agent, policyModel);
      if (r1.winner === 'p1') aWins++;
      else if (r1.winner === 'p2') bWins++;
      else draws++;
      if (r1.capped) capped++;

      const r2 = runDuel(db, da, gSeed, agent, policyModel);
      if (r2.winner === 'p2') aWins++;
      else if (r2.winner === 'p1') bWins++;
      else draws++;
      if (r2.capped) capped++;
      gamesDone += 2;
    }

    matchups.push({ aId: da.id, bId: db.id, aWins, bWins, draws, capped, games: pairs * 2 });
    if ((mi + 1) % Math.max(1, Math.floor(myPairs.length / 5)) === 0 || mi === myPairs.length - 1) {
      const elapsed = (performance.now() - t0) / 1000;
      console.log(`  [rr chunk ${chunkIdx + 1}/${chunkTotal}] ${gamesDone}/${totalGames} games (${elapsed.toFixed(1)}s)`);
    }
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        agent,
        pairs,
        chunkIdx,
        chunkTotal,
        elapsedSec: Number(((performance.now() - t0) / 1000).toFixed(1)),
        matchups,
      },
      null,
      2,
    ),
  );
}

// --- Mode: report ---

function runReport(): void {
  const dir = getArg('--dir', '');
  const outPath = getArg('--out', path.join(process.cwd(), 'tools', 'master-koth-798.json'));
  const printOnly = hasFlag('--print-only');
  if (!dir) throw new Error('--dir is required');

  const landChampions: Record<string, StandingRow> = {};
  const landTables: Record<string, StandingRow[]> = {};

  for (const lt of PHYSICAL_LAND_TYPES) {
    const contendersFile = path.join(dir, `land_final_${lt}_contenders.json`);
    const resultsFile = path.join(dir, `land_final_${lt}_results.json`);
    if (!fs.existsSync(contendersFile) || !fs.existsSync(resultsFile)) {
      throw new Error(`Missing land final files for ${lt} in ${dir}`);
    }
    const { contenders } = JSON.parse(fs.readFileSync(contendersFile, 'utf8')) as { contenders: DeckEntry[] };
    const { matchups } = JSON.parse(fs.readFileSync(resultsFile, 'utf8')) as { matchups: MatchupResult[] };
    const table = computeStandings(contenders, matchups);
    landTables[lt] = table;
    const champ = table[0]!;
    // Re-name cleanly for share link.
    const champName = `Мастер Топ-1: ${LAND_NAMES_RU[lt]} (${champ.heroName})`;
    const champDesc = `Чемпион земли ${LAND_NAMES_RU[lt]} (Мастер NN+1.5ply, ${(champ.winrate * 100).toFixed(1)}% в финале земли)`;
    const code = encodeDeckCode({
      name: champName,
      heroId: champ.heroId,
      lands: champ.lands,
      landIds: champ.landIds,
      cards: champ.cards,
      description: champDesc,
    });
    const codeOk = verifyDeckCode(code, champ);
    landChampions[lt] = {
      ...champ,
      name: champName,
      shareUrl: `${SHARE_BASE_URL}${code}`,
      shareCodeValid: codeOk,
    };
  }

  const grandContendersFile = path.join(dir, 'grand_contenders.json');
  const grandResultsFile = path.join(dir, 'grand_results.json');
  const { contenders: grandContenders } = JSON.parse(fs.readFileSync(grandContendersFile, 'utf8')) as {
    contenders: DeckEntry[];
  };
  const { matchups: grandMatchups } = JSON.parse(fs.readFileSync(grandResultsFile, 'utf8')) as {
    matchups: MatchupResult[];
  };
  const grandTable = computeStandings(grandContenders, grandMatchups);
  const gTop = grandTable[0]!;
  const gTopName = `Мастер Глобальный Топ-1: ${gTop.heroName} (${landLabelRu(gTop.lands)})`;
  const gTopDesc = `Абсолютный чемпион 798 карт (Мастер NN+1.5ply, ${(gTop.winrate * 100).toFixed(1)}% в Гранд-финале)`;
  const gTopCode = encodeDeckCode({
    name: gTopName,
    heroId: gTop.heroId,
    lands: gTop.lands,
    landIds: gTop.landIds,
    cards: gTop.cards,
    description: gTopDesc,
  });
  const globalChampion: StandingRow = {
    ...gTop,
    name: gTopName,
    shareUrl: `${SHARE_BASE_URL}${gTopCode}`,
    shareCodeValid: verifyDeckCode(gTopCode, gTop),
  };

  // Validate all 8 crowned decks strictly.
  const allCrowned: StandingRow[] = [globalChampion, ...PHYSICAL_LAND_TYPES.map((lt) => landChampions[lt]!)];
  for (const d of allCrowned) {
    if (d.validationErrors.length > 0) {
      throw new Error(`Deck validation failed for ${d.id}: ${d.validationErrors.join(',')}`);
    }
    if (!d.shareCodeValid) {
      throw new Error(`Share link verification failed for ${d.id}`);
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    catalogCards: cards.length,
    catalogHeroes: heroes.length,
    catalogLands: catalogLands.length,
    botEngine: `Master Hybrid (int8 PPO+Value + 1.5-ply beam, w=${MASTER_VALUE_WEIGHT})`,
    globalChampion,
    landChampions,
    grandFinals: grandTable,
    landFinals: landTables,
    grandMatchups,
  };

  if (!printOnly) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`Saved Master KOTH report to ${outPath}`);
  }

  console.log('\n=== ГЛОБАЛЬНЫЙ ТОП-1 ===');
  console.log(
    `#${globalChampion.rank} ${globalChampion.name} | ${globalChampion.wins}W-${globalChampion.losses}L-${globalChampion.draws}D (${(globalChampion.winrate * 100).toFixed(1)}%) | ${globalChampion.stats.creatures}с/${globalChampion.stats.spells}з/${globalChampion.stats.buildings}стр avgCost=${globalChampion.stats.avgCost} | cap=${globalChampion.capped}`,
  );
  console.log(`URL: ${globalChampion.shareUrl}`);

  console.log('\n=== ТОП-1 ПО КАЖДОЙ ИЗ 7 ЗЕМЕЛЬ ===');
  for (const lt of PHYSICAL_LAND_TYPES) {
    const c = landChampions[lt]!;
    console.log(
      `[${LAND_NAMES_RU[lt]}] ${c.heroName} | ${landLabelRu(c.lands)} | ${(c.winrate * 100).toFixed(1)}% (${c.wins}W-${c.losses}L-${c.draws}D) | ${c.stats.creatures}с/${c.stats.spells}з/${c.stats.buildings}стр avg=${c.stats.avgCost}`,
    );
    console.log(`  URL: ${c.shareUrl}`);
  }

  console.log('\n=== ТАБЛИЦА ГРАНД-ФИНАЛА (14 колод) ===');
  for (const r of grandTable) {
    console.log(
      `#${String(r.rank).padStart(2)} ${r.name.padEnd(36)} | ${r.source.padEnd(14)} | ${landLabelRu(r.lands).padEnd(22)} | ${String(r.wins).padStart(2)}W-${String(r.losses).padStart(2)}L-${r.draws}D (${(r.winrate * 100).toFixed(1)}%)`,
    );
  }
}

const mode = getArg('--mode', '');
if (mode === 'evolve') runEvolve();
else if (mode === 'round-robin') runRoundRobin();
else if (mode === 'report') runReport();
else throw new Error('Usage: koth-master.ts --mode <evolve|round-robin|report> ...');
