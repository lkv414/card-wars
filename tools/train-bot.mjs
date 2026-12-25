import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

// Multi-threaded offline self-play trainer (1M+ games via resumable 200k waves),
// cross-land matrix, real in-game loop detector, 1-5 card combo miner,
// niche-preserving evolution, 1.5-ply Global KOTH, and compact smart-deck export.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_EVAL_WEIGHTS = {
  myLifeNormal: 10,
  myLifeDanger: 16,
  oppLifeNormal: 14,
  oppLifeKill: 20,
  incomingNormal: 9,
  incomingDanger: 14,
  playerBurn: 22,
  allyAttack: 4,
  allyDefense: 2.5,
  enemyAttack: 4.5,
  enemyDefense: 2.5,
  enemyCreatureBurn: 7,
  myCreatureBurn: 4,
  allyEngineMult: 0.7,
  cardDraw: 11,
  hellbentBonus: 18,
  handCard: 4,
  oppHandDisruption: 4,
  buildingWithCreature: 10,
  buildingEmpty: 6,
  frozenLand: 6,
};

function parseArgs(argv) {
  const args = {
    games: 1200,
    waves: 1,
    waveGames: 0,
    checkpoint: path.resolve(ROOT, 'tools/train-checkpoint.json'),
    resume: false,
    evolveGens: 6,
    evolvePop: 24,
    evolveMatches: 6,
    evolveOut: path.resolve(ROOT, 'tools/evolved-decks.json'),
    kothRounds: 4,
    kothGens: 5,
    kothPop: 24,
    kothMatches: 8,
    kothTitlePairs: 20,
    kothTitleMode: 'fast',
    kothOut: path.resolve(ROOT, 'tools/koth-champions.json'),
    kothOnly: false,
    polishKing: false,
    polishLockLands: false,
    polishRounds: 8,
    polishGens: 4,
    polishPop: 28,
    polishMatches: 10,
    polishFinalPairs: 20,
    topByLand: false,
    landGens: 4,
    landPop: 36,
    landOut: path.resolve(ROOT, 'tools/top-decks-by-land.json'),
    focusLand: '',
    focusGames: 100000,
    focusGens: 12,
    focusPop: 48,
    focusPolishRounds: 4,
    focusOut: '',
    allLandsOverdrive: false,
    stage1Games: 20000,
    stage2Gens: 8,
    stage2Pop: 40,
    allLandsOut: path.resolve(ROOT, 'tools/all-lands-overdrive-report.json'),
    stage1Checkpoint: path.resolve(ROOT, 'tools/all-lands-stage1-checkpoint.json'),
    plannerFinalGens: 0,
    comboOut: path.resolve(ROOT, 'tools/combo-report.json'),
    smartOut: path.resolve(ROOT, 'apps/client/src/decks/smart-deck-data.json'),
    exportSmartOnly: false,
    spsaIters: 6,
    spsaPairsPerIter: 8,
    spsaOnly: false,
    spsaCheckpoint: path.resolve(ROOT, 'tools/spsa-checkpoint.json'),
    spsaValPairs: 16,
    workers: Math.max(1, Math.min(os.cpus().length - 1, 10)),
    seed: 42,
    out: path.resolve(ROOT, 'apps/server/src/bot-weights.json'),
    dryRun: false,
  };
  for (const raw of argv) {
    if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--koth-only') args.kothOnly = true;
    else if (raw === '--polish-king') args.polishKing = true;
    else if (raw === '--polish-lock-lands') args.polishLockLands = true;
    else if (raw.startsWith('--polish-rounds=')) args.polishRounds = Math.max(1, Number.parseInt(raw.slice(16), 10) || args.polishRounds);
    else if (raw.startsWith('--polish-gens=')) args.polishGens = Math.max(1, Number.parseInt(raw.slice(14), 10) || args.polishGens);
    else if (raw.startsWith('--polish-pop=')) args.polishPop = Math.max(6, Number.parseInt(raw.slice(13), 10) || args.polishPop);
    else if (raw.startsWith('--polish-matches=')) args.polishMatches = Math.max(1, Number.parseInt(raw.slice(17), 10) || args.polishMatches);
    else if (raw.startsWith('--polish-final-pairs=')) args.polishFinalPairs = Math.max(1, Number.parseInt(raw.slice(21), 10) || args.polishFinalPairs);
    else if (raw === '--top-by-land') args.topByLand = true;
    else if (raw.startsWith('--land-gens=')) args.landGens = Math.max(1, Number.parseInt(raw.slice(12), 10) || args.landGens);
    else if (raw.startsWith('--land-pop=')) args.landPop = Math.max(12, Number.parseInt(raw.slice(11), 10) || args.landPop);
    else if (raw.startsWith('--land-out=')) args.landOut = path.resolve(ROOT, raw.slice(11));
    else if (raw.startsWith('--focus-land=')) args.focusLand = raw.slice(13).trim();
    else if (raw.startsWith('--focus-games=')) args.focusGames = Math.max(100, Number.parseInt(raw.slice(14), 10) || args.focusGames);
    else if (raw.startsWith('--focus-gens=')) args.focusGens = Math.max(1, Number.parseInt(raw.slice(13), 10) || args.focusGens);
    else if (raw.startsWith('--focus-pop=')) args.focusPop = Math.max(12, Number.parseInt(raw.slice(12), 10) || args.focusPop);
    else if (raw.startsWith('--focus-polish-rounds=')) args.focusPolishRounds = Math.max(0, Number.parseInt(raw.slice(22), 10) || 0);
    else if (raw.startsWith('--focus-out=')) args.focusOut = path.resolve(ROOT, raw.slice(12));
    else if (raw === '--all-lands-overdrive') args.allLandsOverdrive = true;
    else if (raw.startsWith('--stage1-games=')) args.stage1Games = Math.max(200, Number.parseInt(raw.slice(15), 10) || args.stage1Games);
    else if (raw.startsWith('--stage2-gens=')) args.stage2Gens = Math.max(1, Number.parseInt(raw.slice(14), 10) || args.stage2Gens);
    else if (raw.startsWith('--stage2-pop=')) args.stage2Pop = Math.max(12, Number.parseInt(raw.slice(13), 10) || args.stage2Pop);
    else if (raw.startsWith('--all-lands-out=')) args.allLandsOut = path.resolve(ROOT, raw.slice(16));
    else if (raw.startsWith('--stage1-checkpoint=')) args.stage1Checkpoint = path.resolve(ROOT, raw.slice(20));
    else if (raw.startsWith('--planner-final-gens=')) args.plannerFinalGens = Math.max(0, Number.parseInt(raw.slice(21), 10) || 0);
    else if (raw === '--resume') args.resume = true;
    else if (raw === '--export-smart-only') args.exportSmartOnly = true;
    else if (raw === '--spsa-only') args.spsaOnly = true;
    else if (raw.startsWith('--spsa-checkpoint=')) args.spsaCheckpoint = path.resolve(ROOT, raw.slice(18));
    else if (raw.startsWith('--spsa-val-pairs=')) args.spsaValPairs = Math.max(1, Number.parseInt(raw.slice(17), 10) || args.spsaValPairs);
    else if (raw.startsWith('--games=')) args.games = Math.max(1, Number.parseInt(raw.slice(8), 10) || args.games);
    else if (raw.startsWith('--waves=')) args.waves = Math.max(1, Number.parseInt(raw.slice(8), 10) || 1);
    else if (raw.startsWith('--wave-games=')) args.waveGames = Math.max(1, Number.parseInt(raw.slice(13), 10) || 0);
    else if (raw.startsWith('--checkpoint=')) args.checkpoint = path.resolve(ROOT, raw.slice(13));
    else if (raw.startsWith('--evolve-gens=')) args.evolveGens = Math.max(0, Number.parseInt(raw.slice(14), 10) || 0);
    else if (raw.startsWith('--evolve-pop=')) args.evolvePop = Math.max(6, Number.parseInt(raw.slice(13), 10) || args.evolvePop);
    else if (raw.startsWith('--evolve-matches=')) args.evolveMatches = Math.max(1, Number.parseInt(raw.slice(17), 10) || args.evolveMatches);
    else if (raw.startsWith('--evolve-out=')) args.evolveOut = path.resolve(ROOT, raw.slice(13));
    else if (raw.startsWith('--koth-rounds=')) args.kothRounds = Math.max(0, Number.parseInt(raw.slice(14), 10) || 0);
    else if (raw.startsWith('--koth-gens=')) args.kothGens = Math.max(1, Number.parseInt(raw.slice(12), 10) || args.kothGens);
    else if (raw.startsWith('--koth-pop=')) args.kothPop = Math.max(6, Number.parseInt(raw.slice(11), 10) || args.kothPop);
    else if (raw.startsWith('--koth-matches=')) args.kothMatches = Math.max(1, Number.parseInt(raw.slice(15), 10) || args.kothMatches);
    else if (raw.startsWith('--koth-title-pairs=')) args.kothTitlePairs = Math.max(1, Number.parseInt(raw.slice(19), 10) || args.kothTitlePairs);
    else if (raw.startsWith('--koth-title-mode=')) args.kothTitleMode = raw.slice(18) === 'planner' ? 'planner' : 'fast';
    else if (raw.startsWith('--koth-out=')) args.kothOut = path.resolve(ROOT, raw.slice(11));
    else if (raw.startsWith('--combo-out=')) args.comboOut = path.resolve(ROOT, raw.slice(12));
    else if (raw.startsWith('--smart-out=')) args.smartOut = path.resolve(ROOT, raw.slice(12));
    else if (raw.startsWith('--spsa-iters=')) args.spsaIters = Math.max(0, Number.parseInt(raw.slice(13), 10) || 0);
    else if (raw.startsWith('--spsa-pairs=')) args.spsaPairsPerIter = Math.max(1, Number.parseInt(raw.slice(13), 10) || args.spsaPairsPerIter);
    else if (raw.startsWith('--workers=')) args.workers = Math.max(1, Number.parseInt(raw.slice(10), 10) || args.workers);
    else if (raw.startsWith('--seed=')) args.seed = Number.parseInt(raw.slice(7), 10) || args.seed;
    else if (raw.startsWith('--out=')) args.out = path.resolve(ROOT, raw.slice(6));
  }
  return args;
}

function loadEsbuild() {
  const require = createRequire(import.meta.url);
  try {
    return require('esbuild');
  } catch {
    const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
    const entries = fs.readdirSync(pnpmDir).filter((name) => name.startsWith('esbuild@'));
    entries.sort().reverse();
    for (const entry of entries) {
      const candidate = path.join(pnpmDir, entry, 'node_modules', 'esbuild');
      if (fs.existsSync(candidate)) return require(candidate);
    }
    throw new Error('Could not locate esbuild in node_modules or node_modules/.pnpm');
  }
}

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class WorkerPool {
  constructor(workerPath, size) {
    this.size = Math.max(1, size);
    this.nextReqId = 1;
    this.pending = new Map();
    this.workers = [];
    for (let i = 0; i < this.size; i++) {
      const w = new Worker(workerPath);
      w.on('message', (msg) => {
        const entry = this.pending.get(msg.reqId);
        if (!entry) return;
        if (msg.type === 'progress') {
          if (entry.onProgress) entry.onProgress(msg.done, msg.total);
          return;
        }
        this.pending.delete(msg.reqId);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'Worker job failed'));
      });
      w.on('error', (err) => {
        for (const [id, entry] of this.pending.entries()) {
          if (entry.workerIdx === i) {
            this.pending.delete(id);
            entry.reject(err);
          }
        }
      });
      this.workers.push(w);
    }
  }

  run(workerIdx, payload, onProgress) {
    const idx = workerIdx % this.size;
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject, onProgress, workerIdx: idx });
      this.workers[idx].postMessage({ reqId, payload });
    });
  }

  async terminate() {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

function mergeCounterRecord(target, src) {
  if (!src) return;
  for (const [k, pair] of Object.entries(src)) {
    const prev = target.get(k);
    if (prev) {
      prev[0] += pair[0];
      prev[1] += pair[1];
    } else {
      target.set(k, [pair[0], pair[1]]);
    }
  }
}

function mergeLoopRecord(target, src) {
  if (!src) return;
  for (const [k, tri] of Object.entries(src)) {
    const prev = target.get(k);
    if (prev) {
      prev[0] += tri[0];
      prev[1] += tri[1];
      prev[2] += tri[2];
    } else {
      target.set(k, [tri[0], tri[1], tri[2]]);
    }
  }
}

function mapToFilteredObject(map, minGames) {
  const out = {};
  for (const [k, pair] of map.entries()) {
    if (pair[1] >= minGames) out[k] = pair;
  }
  return out;
}

function loopMapToFilteredObject(map, minGames) {
  const out = {};
  for (const [k, tri] of map.entries()) {
    if (tri[1] >= minGames) out[k] = tri;
  }
  return out;
}

function pruneCounterMapTop(map, maxEntries, minGames) {
  if (map.size <= maxEntries) return;
  const entries = [...map.entries()].filter(([, v]) => v[1] >= minGames);
  entries.sort((a, b) => b[1][1] - a[1][1]);
  map.clear();
  for (const [k, v] of entries.slice(0, maxEntries)) map.set(k, v);
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function smoothedWr(wins, games, prior = 12) {
  return (wins + prior * 0.5) / (games + prior);
}

function loadCardMeta() {
  const names = new Map();
  const lands = new Map();
  let total = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'packages/content/src/generated/cards.json'), 'utf8'));
    total = raw.filter((c) => c.type !== 'companion').length;
    for (const c of raw) {
      names.set(c.id, String(c.name).replace(/\s+/g, ' ').trim());
      lands.set(c.id, c.landType);
    }
  } catch {
    // Logging metadata only.
  }
  return { names, lands, total };
}

function loadHeroNames() {
  const map = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'packages/content/src/generated/heroes.json'), 'utf8'));
    for (const c of raw) map.set(c.id, String(c.name).replace(/\s+/g, ' ').trim());
  } catch {
    // Logging metadata only.
  }
  return map;
}

function copyBreakdown(cards) {
  const counts = new Map();
  for (const cid of cards) counts.set(cid, (counts.get(cid) ?? 0) + 1);
  let x1 = 0;
  let x2 = 0;
  let x3 = 0;
  for (const n of counts.values()) {
    if (n === 1) x1++;
    else if (n === 2) x2++;
    else x3++;
  }
  return { unique: counts.size, x1, x2, x3 };
}

function primaryLandOf(deck) {
  const counts = new Map();
  for (const l of deck.lands) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'corn';
}

function deckIdentityKey(deck) {
  return `${deck.heroId}|${[...deck.lands].sort().join(',')}|${[...deck.cards].sort().join(',')}`;
}

function buildEvolutionPairs(popSize, matchesPerDeck, seed) {
  const rand = makeRng(seed);
  const pairs = [];
  for (let i = 0; i < popSize; i++) {
    for (let m = 0; m < matchesPerDeck; m++) {
      let j = Math.floor(rand() * (popSize - 1));
      if (j >= i) j += 1;
      const pairSeed = ((seed + i * 7919 + m * 104729 + j * 31) >>> 0) || 1;
      pairs.push([i, j, pairSeed]);
    }
  }
  return pairs;
}

function formatDeckEntry(r, heroNames) {
  return {
    heroId: r.deck.heroId,
    heroName: heroNames.get(r.deck.heroId) ?? r.deck.heroId,
    lands: r.deck.lands,
    archetype: r.deck.archetype ?? 'mix',
    wins: r.wins,
    games: r.games,
    winRate: round2(r.rawWr * 100),
    avgTurns: r.avgTurns,
    copies: copyBreakdown(r.deck.cards),
    cards: r.deck.cards,
  };
}

function selectNicheElites(ranked, maxElites = 10) {
  const picked = [];
  const seenKeys = new Set();
  const seenArch = new Set();

  for (const r of ranked) {
    if (picked.length >= 3) break;
    const key = deckIdentityKey(r.deck);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      seenArch.add(r.deck.archetype ?? 'mix');
      picked.push(r.deck);
    }
  }
  for (const r of ranked) {
    if (picked.length >= maxElites) break;
    const arch = r.deck.archetype ?? 'mix';
    if (seenArch.has(arch)) continue;
    const key = deckIdentityKey(r.deck);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    seenArch.add(arch);
    picked.push(r.deck);
  }
  for (const r of ranked) {
    if (picked.length >= Math.min(6, maxElites)) break;
    const key = deckIdentityKey(r.deck);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      picked.push(r.deck);
    }
  }
  return picked;
}

function loadOfficialDecks() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'packages/content/src/generated/official-decks.json'), 'utf8'));
    return raw.slice(0, 6).map((od) => ({
      label: `official:${od.name ?? od.id}`,
      deck: { heroId: od.heroId, lands: od.lands, cards: od.deck, archetype: `official:${od.id}` },
    }));
  } catch {
    return [];
  }
}

function loadHumanBenchmarkDecks() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'tools/human-benchmark-decks.json'), 'utf8'));
    const items = Array.isArray(raw?.decks) ? raw.decks : [];
    const allDecks = items
      .filter((d) => d?.heroId && Array.isArray(d.lands) && Array.isArray(d.cards) && d.cards.length === 40)
      .map((d) => ({
        id: String(d.id ?? ''),
        isHuman: String(d.id ?? '').startsWith('human-') || String(d.source ?? '').startsWith('user-link'),
        label: `Human: ${d.name ?? d.id}`,
        deck: { heroId: d.heroId, lands: [...d.lands], cards: [...d.cards], archetype: `human:${d.id}` },
      }));
    return {
      humanDecks: allDecks.filter((d) => d.isHuman),
      allDecks,
    };
  } catch {
    return { humanDecks: [], allDecks: [] };
  }
}

function buildDiverseSpsaDeckPool(kothJson, humanBench) {
  const pool = [];
  const seen = new Set();
  const push = (d) => {
    if (!d?.heroId || !Array.isArray(d.lands) || !Array.isArray(d.cards) || d.cards.length !== 40) return;
    const spec = { heroId: d.heroId, lands: [...d.lands], cards: [...d.cards], archetype: d.archetype ?? 'spsa' };
    const k = deckIdentityKey(spec);
    if (seen.has(k)) return;
    seen.add(k);
    pool.push(spec);
  };
  for (const h of humanBench.humanDecks) push(h.deck);
  if (kothJson?.currentKing) push(kothJson.currentKing);
  for (const d of Object.values(kothJson?.landChampions ?? {})) push(d);
  for (const off of loadOfficialDecks().slice(0, 4)) push(off.deck);
  return pool;
}

function writeSmartDeckData(smartOutPath, params) {
  const { gamesSimulated, cardPlayValue, boardThreat, pairEntries, tripleEntries, quadEntries, quintEntries, loopEntries, heroCardEntries, landCounters } = params;

  // Compact cardPower (top 350 by combined signal)
  const powerAll = new Map();
  for (const [id, v] of Object.entries(cardPlayValue ?? {})) {
    powerAll.set(id, (powerAll.get(id) ?? 0) + v);
  }
  for (const [id, v] of Object.entries(boardThreat ?? {})) {
    powerAll.set(id, (powerAll.get(id) ?? 0) + v * 0.7);
  }
  const cardPower = Object.fromEntries(
    [...powerAll.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 350)
      .map(([k, v]) => [k, round2(v)]),
  );

  // Compact pairs (top 250)
  const pairs = (pairEntries ?? []).slice(0, 250).map((e) => [e.ids[0], e.ids[1], round2(e.val ?? (e.lift * 0.2))]);

  // Compact combos (mix of top loops, triples, quads, quints — max 120)
  const combos = [];
  const seenCombo = new Set();
  const pushCombo = (ids, score, wr, loop) => {
    const key = [...ids].sort().join('|');
    if (seenCombo.has(key) || ids.length < 2 || ids.length > 5) return;
    seenCombo.add(key);
    combos.push({ cards: ids, score: round2(score), wr: round2(wr), ...(loop ? { loop } : {}) });
  };
  for (const l of (loopEntries ?? []).slice(0, 40)) {
    pushCombo(l.ids, l.lift, l.winRate, l.loopKind);
  }
  for (const q5 of (quintEntries ?? []).slice(0, 20)) {
    pushCombo(q5.ids, q5.lift, q5.winRate);
  }
  for (const q4 of (quadEntries ?? []).slice(0, 25)) {
    pushCombo(q4.ids, q4.lift, q4.winRate);
  }
  for (const t of (tripleEntries ?? []).slice(0, 50)) {
    pushCombo(t.ids, t.lift, t.winRate);
  }
  const finalCombos = combos.slice(0, 120);

  // Compact heroCards (top 8 cards per hero)
  const heroCards = {};
  const heroBuckets = new Map();
  for (const e of heroCardEntries ?? []) {
    const list = heroBuckets.get(e.heroId) ?? [];
    if (list.length < 8) {
      list.push([e.cardId, round2(e.val ?? (e.lift * 0.2))]);
      heroBuckets.set(e.heroId, list);
    }
  }
  for (const [hId, list] of heroBuckets.entries()) {
    heroCards[hId] = list;
  }

  // Compact landCounters (top 10 counter-cards per enemy land)
  const compactLandCounters = {};
  for (const [lt, list] of Object.entries(landCounters ?? {})) {
    compactLandCounters[lt] = list.slice(0, 10).map((e) => [e.cardId, round2(e.lift)]);
  }

  const smartPayload = {
    version: 1,
    gamesSimulated,
    cardPower,
    pairs,
    combos: finalCombos,
    heroCards,
    landCounters: compactLandCounters,
  };
  const json = JSON.stringify(smartPayload);
  fs.mkdirSync(path.dirname(smartOutPath), { recursive: true });
  fs.writeFileSync(smartOutPath, json, 'utf8');
  return Buffer.byteLength(json, 'utf8');
}

function exportSmartFromExisting(opts) {
  if (!fs.existsSync(opts.out)) {
    throw new Error(`Missing weights file: ${opts.out}`);
  }
  const weights = JSON.parse(fs.readFileSync(opts.out, 'utf8'));
  const combo = fs.existsSync(opts.comboOut)
    ? JSON.parse(fs.readFileSync(opts.comboOut, 'utf8'))
    : {};

  const pairEntries = (combo.topPairs ?? []).map((e) => ({
    ids: e.ids,
    lift: e.lift ?? 0,
    winRate: e.winRate ?? 50,
    val: e.val ?? round2(clamp((e.lift ?? 0) * 0.4, 1, 8)),
  }));
  const heroCardEntries = (combo.topHeroCards ?? []).map((e) => ({
    heroId: e.heroId,
    cardId: e.cardId,
    lift: e.lift ?? 0,
    val: e.val ?? round2(clamp((e.lift ?? 0) * 0.45, 1, 10)),
  }));

  const bytes = writeSmartDeckData(opts.smartOut, {
    gamesSimulated: weights.gamesSimulated ?? 0,
    cardPlayValue: weights.cardPlayValue ?? {},
    boardThreat: weights.boardThreat ?? {},
    pairEntries,
    tripleEntries: combo.topTriples ?? [],
    quadEntries: combo.topQuads ?? [],
    quintEntries: combo.topQuints ?? [],
    loopEntries: combo.topLoops ?? [],
    heroCardEntries,
    landCounters: combo.landCounters ?? {},
  });
  console.log(`[bot:train] exported ${opts.smartOut} (${(bytes / 1024).toFixed(1)} KB)`);
}

function computeAggregatedStats(maps, cardMeta, heroNames) {
  const { cardPlayed, cardBoard, pairStats, tripleStats, quadStats, quintStats, loopStats, heroCardStats, cardVsEnemyLandStats, landMixMatchupStats, archMatchupStats, totalGames } = maps;
  const cardNames = cardMeta.names;
  const cardLands = cardMeta.lands;

  const minCardGames = totalGames >= 50000 ? 15 : 6;
  const minPairGames = totalGames >= 50000 ? 20 : 8;
  const minHeroCardGames = totalGames >= 50000 ? 15 : 10;
  const minTripleGames = totalGames >= 50000 ? 12 : 4;
  const minQuadGames = totalGames >= 50000 ? 10 : 3;
  const minLoopGames = totalGames >= 50000 ? 10 : 2;
  const minCounterGames = totalGames >= 50000 ? 20 : 5;

  const playedWr = new Map();
  const cardPlayValue = {};
  for (const [id, [wins, games]] of cardPlayed.entries()) {
    const wr = smoothedWr(wins, games, 12);
    playedWr.set(id, wr);
    if (games < minCardGames) continue;
    const val = round2(clamp((wr - 0.5) * 50, -8, 12));
    if (Math.abs(val) >= 0.5) cardPlayValue[id] = val;
  }

  const boardThreat = {};
  for (const [id, [wins, games]] of cardBoard.entries()) {
    if (games < minCardGames) continue;
    const wr = smoothedWr(wins, games, 12);
    const val = round2(clamp((wr - 0.5) * 65, 0, 16));
    if (val >= 0.5) boardThreat[id] = val;
  }

  const pairEntries = [];
  for (const [key, [wins, games]] of pairStats.entries()) {
    if (games < minPairGames) continue;
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const idA = key.slice(0, sep);
    const idB = key.slice(sep + 1);
    const wrAB = smoothedWr(wins, games, 16);
    const base = ((playedWr.get(idA) ?? 0.5) + (playedWr.get(idB) ?? 0.5)) / 2;
    const lift = wrAB - base;
    if (lift <= 0.015) continue;
    const val = round2(clamp(lift * 40, 1.0, 8.0));
    pairEntries.push({
      key,
      ids: [idA, idB],
      names: [cardNames.get(idA) ?? idA, cardNames.get(idB) ?? idB],
      lands: [cardLands.get(idA) ?? '?', cardLands.get(idB) ?? '?'],
      wins,
      games,
      winRate: round2((wins / games) * 100),
      lift: round2(lift * 100),
      val,
    });
  }
  pairEntries.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));

  const buildNComboEntries = (map, arity, minG, minLift) => {
    const out = [];
    for (const [key, [wins, games]] of map.entries()) {
      if (games < minG) continue;
      const parts = key.split('|');
      if (parts.length !== arity) continue;
      const wr = smoothedWr(wins, games, 16);
      const base = parts.reduce((s, id) => s + (playedWr.get(id) ?? 0.5), 0) / arity;
      const lift = wr - base;
      if (lift <= minLift) continue;
      out.push({
        key,
        ids: parts,
        names: parts.map((id) => cardNames.get(id) ?? id),
        lands: parts.map((id) => cardLands.get(id) ?? '?'),
        wins,
        games,
        winRate: round2((wins / games) * 100),
        lift: round2(lift * 100),
      });
    }
    out.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));
    return out;
  };

  const tripleEntries = buildNComboEntries(tripleStats, 3, minTripleGames, 0.025);
  const quadEntries = buildNComboEntries(quadStats, 4, minQuadGames, 0.025);
  const quintEntries = buildNComboEntries(quintStats, 5, minQuadGames, 0.025);

  const loopEntries = [];
  for (const [key, [wins, games, triggers]] of loopStats.entries()) {
    if (games < minLoopGames) continue;
    const parts = key.split('|');
    if (parts.length < 3) continue;
    const loopKind = parts[0];
    const ids = parts.slice(1);
    const wr = smoothedWr(wins, games, 14);
    const base = ids.reduce((s, id) => s + (playedWr.get(id) ?? 0.5), 0) / ids.length;
    const lift = wr - base;
    if (lift <= 0.015) continue;
    loopEntries.push({
      loopKind,
      ids,
      names: ids.map((id) => cardNames.get(id) ?? id),
      wins,
      games,
      triggers,
      winRate: round2((wins / games) * 100),
      lift: round2(lift * 100),
    });
  }
  loopEntries.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));

  const heroTotals = new Map();
  for (const [key, [wins, games]] of heroCardStats.entries()) {
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const hId = key.slice(0, sep);
    const prev = heroTotals.get(hId);
    if (prev) { prev[0] += wins; prev[1] += games; }
    else heroTotals.set(hId, [wins, games]);
  }
  const heroWr = new Map();
  for (const [hId, [wins, games]] of heroTotals.entries()) {
    heroWr.set(hId, smoothedWr(wins, games, 24));
  }

  const heroCardEntries = [];
  for (const [key, [wins, games]] of heroCardStats.entries()) {
    if (games < minHeroCardGames) continue;
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const hId = key.slice(0, sep);
    const cId = key.slice(sep + 1);
    const wrHC = smoothedWr(wins, games, 16);
    const base = ((heroWr.get(hId) ?? 0.5) + (playedWr.get(cId) ?? 0.5)) / 2;
    const lift = wrHC - base;
    if (lift <= 0.015) continue;
    heroCardEntries.push({
      key,
      heroId: hId,
      heroName: heroNames.get(hId) ?? hId,
      cardId: cId,
      cardName: cardNames.get(cId) ?? cId,
      wins,
      games,
      winRate: round2((wins / games) * 100),
      lift: round2(lift * 100),
      val: round2(clamp(lift * 45, 1.0, 10.0)),
    });
  }
  heroCardEntries.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));

  // Land counter cards (cheat-free public enemy primary land matchup)
  const landCounters = {};
  for (const [key, [wins, games]] of cardVsEnemyLandStats.entries()) {
    if (games < minCounterGames) continue;
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const cid = key.slice(0, sep);
    const lt = key.slice(sep + 1);
    const wr = smoothedWr(wins, games, 16);
    const base = playedWr.get(cid) ?? 0.5;
    const lift = wr - base;
    if (lift <= 0.03) continue;
    const list = landCounters[lt] ?? [];
    list.push({
      cardId: cid,
      cardName: cardNames.get(cid) ?? cid,
      wins,
      games,
      winRate: round2((wins / games) * 100),
      lift: round2(lift * 100),
    });
    landCounters[lt] = list;
  }
  for (const lt of Object.keys(landCounters)) {
    landCounters[lt].sort((a, b) => (b.lift - a.lift) || (b.games - a.games));
    landCounters[lt] = landCounters[lt].slice(0, 20);
  }

  const buildMatchupList = (map, minG) => {
    const out = [];
    for (const [key, [wins, games]] of map.entries()) {
      if (games < minG) continue;
      const [a, b] = key.split('|');
      out.push({ a, b, wins, games, winRate: round2((wins / games) * 100) });
    }
    out.sort((a, b) => b.games - a.games);
    return out.slice(0, 100);
  };

  const landMixMatchups = buildMatchupList(landMixMatchupStats, minCounterGames);
  const archMatchups = buildMatchupList(archMatchupStats, minCounterGames);

  return {
    cardPlayValue,
    boardThreat,
    pairEntries,
    tripleEntries,
    quadEntries,
    quintEntries,
    loopEntries,
    heroCardEntries,
    landCounters,
    landMixMatchups,
    archMatchups,
  };
}

function saveCheckpoint(checkpointPath, state) {
  const payload = {
    version: 2,
    savedAt: new Date().toISOString(),
    completedWaves: state.completedWaves,
    totalGames: state.totalGames,
    totalErrors: state.totalErrors,
    weights: state.weights,
    cardPlayed: Object.fromEntries(state.cardPlayed.entries()),
    cardBoard: Object.fromEntries(state.cardBoard.entries()),
    pairs: mapToFilteredObject(state.pairStats, 3),
    triples: mapToFilteredObject(state.tripleStats, 4),
    quads: mapToFilteredObject(state.quadStats, 4),
    quints: mapToFilteredObject(state.quintStats, 4),
    loopSets: loopMapToFilteredObject(state.loopStats, 3),
    heroCard: mapToFilteredObject(state.heroCardStats, 2),
    cardVsEnemyLand: mapToFilteredObject(state.cardVsEnemyLandStats, 3),
    landMixMatchup: Object.fromEntries(state.landMixMatchupStats.entries()),
    archMatchup: Object.fromEntries(state.archMatchupStats.entries()),
  };
  const tmpPath = `${checkpointPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
  fs.renameSync(tmpPath, checkpointPath);
}

function loadCheckpoint(checkpointPath) {
  const raw = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
  const toMap = (obj) => new Map(Object.entries(obj ?? {}));
  return {
    completedWaves: raw.completedWaves ?? 0,
    totalGames: raw.totalGames ?? 0,
    totalErrors: raw.totalErrors ?? 0,
    weights: raw.weights ?? { ...DEFAULT_EVAL_WEIGHTS },
    cardPlayed: toMap(raw.cardPlayed),
    cardBoard: toMap(raw.cardBoard),
    pairStats: toMap(raw.pairs),
    tripleStats: toMap(raw.triples),
    quadStats: toMap(raw.quads),
    quintStats: toMap(raw.quints),
    loopStats: toMap(raw.loopSets),
    heroCardStats: toMap(raw.heroCard),
    cardVsEnemyLandStats: toMap(raw.cardVsEnemyLand),
    landMixMatchupStats: toMap(raw.landMixMatchup),
    archMatchupStats: toMap(raw.archMatchup),
  };
}

async function runTitleMatch(pool, workers, challenger, king, pairsCount, seedOffset, usePlanner) {
  const workerCount = Math.min(workers, pairsCount);
  const perWorker = Math.floor(pairsCount / workerCount);
  const rem = pairsCount % workerCount;
  const tasks = [];
  for (let w = 0; w < workerCount; w++) {
    const count = perWorker + (w < rem ? 1 : 0);
    if (count <= 0) continue;
    tasks.push(
      pool.run(w, {
        job: 'koth_title_match',
        challenger,
        king,
        pairsCount: count,
        seedOffset: seedOffset + w * 10007,
        usePlanner,
      }),
    );
  }
  const results = await Promise.all(tasks);
  let winsChallenger = 0;
  let winsKing = 0;
  let draws = 0;
  let totalTurns = 0;
  let gamesPlayed = 0;
  for (const r of results) {
    winsChallenger += r.winsChallenger;
    winsKing += r.winsKing;
    draws += r.draws;
    totalTurns += r.totalTurns;
    gamesPlayed += r.gamesPlayed;
  }
  return {
    winsChallenger,
    winsKing,
    draws,
    avgTurns: gamesPlayed > 0 ? round2(totalTurns / gamesPlayed) : 0,
    gamesPlayed,
  };
}

async function runSpsaMatch(pool, workers, pairsCount, seedOffset, weightsA, weightsB, decks) {
  const workerCount = Math.min(workers, pairsCount);
  const perWorker = Math.floor(pairsCount / workerCount);
  const rem = pairsCount % workerCount;
  const tasks = [];
  for (let w = 0; w < workerCount; w++) {
    const count = perWorker + (w < rem ? 1 : 0);
    if (count <= 0) continue;
    tasks.push(
      pool.run(w, {
        job: 'spsa_eval',
        pairsCount: count,
        seedOffset: seedOffset + w * 1009,
        weightsA,
        weightsB,
        ...(decks && decks.length > 0 ? { decks } : {}),
      }),
    );
  }
  const results = await Promise.all(tasks);
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalMs = 0;
  let calls = 0;
  for (const r of results) {
    winsA += r.winsA;
    winsB += r.winsB;
    draws += r.draws;
    totalMs += r.totalMs;
    calls += r.calls;
  }
  return { winsA, winsB, draws, totalMs, calls };
}

function buildComboPackagesFromEntries(agg) {
  const pkgs = [];
  for (const l of (agg.loopEntries ?? []).slice(0, 40)) pkgs.push(l.ids);
  for (const q5 of (agg.quintEntries ?? []).slice(0, 20)) pkgs.push(q5.ids);
  for (const q4 of (agg.quadEntries ?? []).slice(0, 25)) pkgs.push(q4.ids);
  for (const t of (agg.tripleEntries ?? []).slice(0, 60)) pkgs.push(t.ids);
  for (const p of (agg.pairEntries ?? []).slice(0, 60)) pkgs.push(p.ids);
  return pkgs;
}

function buildPowerMapFromAgg(agg) {
  const power = {};
  for (const [id, v] of Object.entries(agg.cardPlayValue ?? {})) power[id] = (power[id] ?? 0) + v;
  for (const [id, v] of Object.entries(agg.boardThreat ?? {})) power[id] = (power[id] ?? 0) + v * 0.7;
  return power;
}

async function runGlobalKoth(pool, opts, heroNames, initialKing, initialHof, comboPackages, cardPower) {
  const usePlannerTitle = opts.kothTitleMode === 'planner';
  const tKoth = performance.now();
  const humanBench = loadHumanBenchmarkDecks();
  const hallOfFame = initialHof.length > 0 ? [...initialHof] : [initialKing];
  let currentKing = initialKing;
  if (!hallOfFame.some((d) => deckIdentityKey(d) === deckIdentityKey(currentKing))) {
    hallOfFame.unshift(currentKing);
  }
  for (const h of humanBench.humanDecks) {
    if (!hallOfFame.some((d) => deckIdentityKey(d) === deckIdentityKey(h.deck))) {
      hallOfFame.push(h.deck);
    }
  }
  const reignHistory = [];
  const landChampions = new Map();
  let defenses = 0;
  let totalKothGames = 0;

  console.log(
    `[bot:train] === GLOBAL KOTH (${opts.kothRounds} rounds x ${opts.kothGens} gens, pop=${opts.kothPop}, title=${opts.kothTitlePairs * 2} games [${opts.kothTitleMode}]) ===`,
  );
  console.log(
    `[bot:train] Initial King: ${heroNames.get(currentKing.heroId) ?? currentKing.heroId} [${currentKing.lands.join('/')}] arch=${currentKing.archetype ?? 'mix'}`,
  );

  for (let round = 1; round <= opts.kothRounds; round++) {
    const seedChal = await pool.run(0, {
      job: 'koth_seed_challengers',
      king: currentKing,
      count: opts.kothPop,
      seed: opts.seed + 700000 + round * 19991,
      hallOfFame,
      comboPackages,
      cardPower,
    });
    let challengers = seedChal.decks;
    let bestChalRanked = null;

    for (let gen = 1; gen <= opts.kothGens; gen++) {
      const tGen = performance.now();
      const workerCount = Math.min(opts.workers, challengers.length);
      const buckets = Array.from({ length: workerCount }, () => []);
      for (let i = 0; i < challengers.length; i++) {
        buckets[i % workerCount].push({
          idx: i,
          vsKingPairs: opts.kothMatches,
          vsFieldPairs: 2,
          seed: ((opts.seed + round * 100000 + gen * 10000 + i * 97) >>> 0) || 1,
        });
      }
      const evalResults = await Promise.all(
        buckets.map((tasks, w) =>
          pool.run(w, { job: 'koth_eval', challengers, king: currentKing, hallOfFame, tasks }),
        ),
      );
      const agg = challengers.map(() => [0, 0, 0, 0, 0]);
      let genGames = 0;
      let genErrors = 0;
      for (const r of evalResults) {
        genGames += r.gamesPlayed;
        genErrors += r.errors;
        for (let i = 0; i < r.stats.length; i++) {
          for (let j = 0; j < 5; j++) agg[i][j] += r.stats[i][j];
        }
      }
      totalKothGames += genGames;
      const ranked = challengers
        .map((deck, idx) => {
          const [wk, gk, wf, gf, turns] = agg[idx];
          const wrK = smoothedWr(wk, gk, 6);
          const wrF = smoothedWr(wf, gf, 4);
          return {
            deck,
            winsVsKing: wk,
            gamesVsKing: gk,
            rawWrVsKing: gk > 0 ? wk / gk : 0,
            winsVsField: wf,
            gamesVsField: gf,
            avgTurns: gk > 0 ? round2(turns / gk) : 0,
            fitness: 0.8 * wrK + 0.2 * wrF,
          };
        })
        .sort((a, b) => b.fitness - a.fitness);

      for (const r of ranked) {
        const pLand = primaryLandOf(r.deck);
        const prev = landChampions.get(pLand);
        if (!prev || r.fitness > prev.fitness) landChampions.set(pLand, r);
      }

      bestChalRanked = ranked[0];
      const genSec = (performance.now() - tGen) / 1000;
      console.log(
        `[bot:train] koth r${round}/${opts.kothRounds} g${gen}/${opts.kothGens}: ${genGames} games in ${genSec.toFixed(1)}s (${(genGames / Math.max(0.01, genSec)).toFixed(1)} g/s, err=${genErrors}) | best ${(bestChalRanked.rawWrVsKing * 100).toFixed(1)}% (${bestChalRanked.winsVsKing}/${bestChalRanked.gamesVsKing}) ${heroNames.get(bestChalRanked.deck.heroId) ?? bestChalRanked.deck.heroId} [${bestChalRanked.deck.lands.join('/')}] arch=${bestChalRanked.deck.archetype ?? 'mix'}`,
      );

      if (gen < opts.kothGens) {
        const elites = [];
        const seenArchHero = new Set();
        for (const r of ranked) {
          if (elites.length < 3) {
            elites.push(r.deck);
            seenArchHero.add(`${r.deck.archetype}|${r.deck.heroId}`);
          } else if (elites.length < 6) {
            const key = `${r.deck.archetype}|${r.deck.heroId}`;
            if (!seenArchHero.has(key)) {
              seenArchHero.add(key);
              elites.push(r.deck);
            }
          }
        }
        const bred = await pool.run(0, {
          job: 'breed_population',
          elites,
          targetSize: opts.kothPop,
          seed: opts.seed + round * 33333 + gen * 7777,
          comboPackages,
          cardPower,
        });
        challengers = bred.decks;
      }
    }

    const title = await runTitleMatch(
      pool,
      opts.workers,
      bestChalRanked.deck,
      currentKing,
      opts.kothTitlePairs,
      opts.seed + 900000 + round * 50000,
      usePlannerTitle,
    );
    totalKothGames += title.gamesPlayed;
    const chalWon = title.winsChallenger > title.winsKing;
    const entry = {
      round,
      mode: opts.kothTitleMode,
      challengerHero: heroNames.get(bestChalRanked.deck.heroId) ?? bestChalRanked.deck.heroId,
      challengerLands: bestChalRanked.deck.lands,
      challengerArchetype: bestChalRanked.deck.archetype ?? 'mix',
      kingHero: heroNames.get(currentKing.heroId) ?? currentKing.heroId,
      kingLands: currentKing.lands,
      kingArchetype: currentKing.archetype ?? 'mix',
      score: `${title.winsChallenger}-${title.winsKing}`,
      draws: title.draws,
      avgTurns: title.avgTurns,
      dethroned: chalWon,
    };
    reignHistory.push(entry);

    if (chalWon) {
      console.log(
        `[bot:train] 👑 NEW KING (R${round}, ${opts.kothTitleMode}): ${entry.challengerHero} [${entry.challengerLands.join('/')}] arch=${entry.challengerArchetype} beat ${entry.kingHero} ${entry.score} (avgT=${entry.avgTurns})`,
      );
      if (!hallOfFame.some((d) => deckIdentityKey(d) === deckIdentityKey(currentKing))) {
        if (hallOfFame.length < 8) hallOfFame.push(currentKing);
        else hallOfFame[hallOfFame.length - 1] = currentKing;
      }
      currentKing = bestChalRanked.deck;
      defenses = 0;
    } else {
      defenses++;
      console.log(
        `[bot:train] 🛡️ KING DEFENDED (R${round}, #${defenses}, ${opts.kothTitleMode}): ${entry.kingHero} held off ${entry.challengerHero} ${title.winsKing}-${title.winsChallenger} (avgT=${entry.avgTurns})`,
      );
    }
  }

  // Final Boss Gauntlet
  const gauntletOpponents = [];
  const seenOppKeys = new Set([deckIdentityKey(currentKing)]);
  for (const d of hallOfFame) {
    const k = deckIdentityKey(d);
    if (seenOppKeys.has(k)) continue;
    seenOppKeys.add(k);
    gauntletOpponents.push({ label: `HoF: ${heroNames.get(d.heroId) ?? d.heroId} [${d.lands.join('/')}] (${d.archetype ?? 'mix'})`, deck: d });
  }
  for (const [land, champ] of [...landChampions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const k = deckIdentityKey(champ.deck);
    if (seenOppKeys.has(k)) continue;
    seenOppKeys.add(k);
    gauntletOpponents.push({ label: `Land(${land}): ${heroNames.get(champ.deck.heroId) ?? champ.deck.heroId} [${champ.deck.lands.join('/')}] (${champ.deck.archetype ?? 'mix'})`, deck: champ.deck });
  }
  for (const off of loadOfficialDecks()) {
    const k = deckIdentityKey(off.deck);
    if (seenOppKeys.has(k)) continue;
    seenOppKeys.add(k);
    gauntletOpponents.push(off);
  }
  for (const h of humanBench.humanDecks) {
    const k = deckIdentityKey(h.deck);
    if (seenOppKeys.has(k)) continue;
    seenOppKeys.add(k);
    gauntletOpponents.push({ label: h.label, deck: h.deck });
  }

  let gauntlet = [];
  if (gauntletOpponents.length > 0 && !opts.dryRun) {
    const pairsPerOpp = usePlannerTitle ? 6 : 15;
    const workerCount = Math.min(opts.workers, gauntletOpponents.length);
    const buckets = Array.from({ length: workerCount }, () => []);
    for (let i = 0; i < gauntletOpponents.length; i++) buckets[i % workerCount].push(gauntletOpponents[i]);
    const gRes = await Promise.all(
      buckets.map((opps, w) =>
        pool.run(w, {
          job: 'koth_gauntlet',
          king: currentKing,
          opponents: opps,
          pairsPerOpponent: pairsPerOpp,
          seedOffset: opts.seed + 2000000 + w * 50021,
          usePlanner: usePlannerTitle,
        }),
      ),
    );
    for (const r of gRes) {
      totalKothGames += r.gamesPlayed;
      gauntlet.push(...r.results);
    }
  }

  const landChampsReport = {};
  for (const [land, r] of [...landChampions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    landChampsReport[land] = {
      heroId: r.deck.heroId,
      heroName: heroNames.get(r.deck.heroId) ?? r.deck.heroId,
      lands: r.deck.lands,
      archetype: r.deck.archetype ?? 'mix',
      winsVsKing: r.winsVsKing,
      gamesVsKing: r.gamesVsKing,
      winRateVsKing: round2(r.rawWrVsKing * 100),
      avgTurns: r.avgTurns,
      copies: copyBreakdown(r.deck.cards),
      cards: r.deck.cards,
    };
  }

  const kothReport = {
    generatedAt: new Date().toISOString(),
    rounds: opts.kothRounds,
    gensPerRound: opts.kothGens,
    popSize: opts.kothPop,
    titleGamesPerRound: opts.kothTitlePairs * 2,
    titleMode: opts.kothTitleMode,
    totalGamesPlayed: totalKothGames,
    defenses,
    currentKing: {
      heroId: currentKing.heroId,
      heroName: heroNames.get(currentKing.heroId) ?? currentKing.heroId,
      lands: currentKing.lands,
      archetype: currentKing.archetype ?? 'mix',
      copies: copyBreakdown(currentKing.cards),
      cards: currentKing.cards,
    },
    reignHistory,
    hallOfFame: hallOfFame.map((d) => ({
      heroId: d.heroId,
      heroName: heroNames.get(d.heroId) ?? d.heroId,
      lands: d.lands,
      archetype: d.archetype ?? 'mix',
      copies: copyBreakdown(d.cards),
      cards: d.cards,
    })),
    landChampions: landChampsReport,
    gauntlet,
  };

  const kothSec = (performance.now() - tKoth) / 1000;
  console.log(`[bot:train] GLOBAL KOTH done: ${totalKothGames} games in ${kothSec.toFixed(1)}s (${(totalKothGames / Math.max(0.01, kothSec)).toFixed(1)} g/s)`);

  if (!opts.dryRun) {
    fs.writeFileSync(opts.kothOut, JSON.stringify(kothReport, null, 2) + '\n', 'utf8');
    console.log(`[bot:train] wrote ${opts.kothOut}`);
  }
  return { currentKing, hallOfFame, kothReport };
}

function deckCardDiff(oldCards, newCards, cardNames) {
  const cOld = new Map();
  const cNew = new Map();
  for (const id of oldCards) cOld.set(id, (cOld.get(id) ?? 0) + 1);
  for (const id of newCards) cNew.set(id, (cNew.get(id) ?? 0) + 1);
  const removed = [];
  const added = [];
  for (const id of new Set([...cOld.keys(), ...cNew.keys()])) {
    const delta = (cNew.get(id) ?? 0) - (cOld.get(id) ?? 0);
    const name = cardNames.get(id) ?? id;
    if (delta < 0) removed.push({ id, name, count: -delta });
    else if (delta > 0) added.push({ id, name, count: delta });
  }
  removed.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  added.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    removed,
    added,
    text: [
      ...removed.map((x) => `-${x.count}x ${x.name}`),
      ...added.map((x) => `+${x.count}x ${x.name}`),
    ].join(', '),
  };
}

function summarizeGauntlet(gauntlet) {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const g of gauntlet ?? []) {
    wins += g.winsKing ?? 0;
    losses += g.winsOpp ?? 0;
    draws += g.draws ?? 0;
  }
  const total = wins + losses + draws;
  return { wins, losses, draws, total, winRate: total > 0 ? round2((wins / total) * 100) : 0 };
}

async function runPolishKing(pool, opts, heroNames, cardMeta, kothJson, cardPower, pairSynergies, comboPackages) {
  const tStart = performance.now();
  const ck = kothJson.currentKing;
  const originalKing = {
    heroId: ck.heroId,
    lands: [...ck.lands],
    cards: [...ck.cards],
    archetype: ck.archetype ?? 'mix',
  };
  const origKey = deckIdentityKey(originalKing);

  // Build authoritative Gauntlet opponent pool from kothJson (HoF + landChampions).
  const allBossEntries = [];
  const seenBossKeys = new Set();
  for (const d of kothJson.hallOfFame ?? []) {
    const deck = { heroId: d.heroId, lands: [...d.lands], cards: [...d.cards], archetype: d.archetype ?? 'mix' };
    const k = deckIdentityKey(deck);
    if (seenBossKeys.has(k) || k === origKey) continue;
    seenBossKeys.add(k);
    allBossEntries.push({
      label: `HoF: ${heroNames.get(deck.heroId) ?? deck.heroId} [${deck.lands.join('/')}] (${deck.archetype})`,
      deck,
    });
  }
  for (const [land, d] of Object.entries(kothJson.landChampions ?? {}).sort((a, b) => a[0].localeCompare(b[0]))) {
    const deck = { heroId: d.heroId, lands: [...d.lands], cards: [...d.cards], archetype: d.archetype ?? 'mix' };
    const k = deckIdentityKey(deck);
    if (seenBossKeys.has(k) || k === origKey) continue;
    seenBossKeys.add(k);
    allBossEntries.push({
      label: `Land(${land}): ${heroNames.get(deck.heroId) ?? deck.heroId} [${deck.lands.join('/')}] (${deck.archetype})`,
      deck,
    });
  }

  // Match the boss that had the lowest winrate against the original King (fallback: landChampions.good).
  let hardBoss = null;
  if (Array.isArray(kothJson.gauntlet) && kothJson.gauntlet.length > 0) {
    const sortedG = [...kothJson.gauntlet].sort((a, b) => (a.winRate ?? 100) - (b.winRate ?? 100));
    const worstLabel = sortedG[0]?.label;
    hardBoss = allBossEntries.find((b) => b.label === worstLabel) ?? null;
  }
  if (!hardBoss && kothJson.landChampions?.good) {
    const d = kothJson.landChampions.good;
    hardBoss = {
      label: `Land(good): ${heroNames.get(d.heroId) ?? d.heroId} [${d.lands.join('/')}] (${d.archetype ?? 'mix'})`,
      deck: { heroId: d.heroId, lands: [...d.lands], cards: [...d.cards], archetype: d.archetype ?? 'mix' },
    };
  }

  // Focused 6-deck field for fast screening: [originalKing, hardBoss, ...4 diverse bosses].
  const polishField = [originalKing];
  const gateOpponents = [];
  const fieldKeys = new Set([origKey]);
  if (hardBoss && !fieldKeys.has(deckIdentityKey(hardBoss.deck))) {
    polishField.push(hardBoss.deck);
    gateOpponents.push(hardBoss);
    fieldKeys.add(deckIdentityKey(hardBoss.deck));
  }
  for (const b of allBossEntries) {
    if (polishField.length >= 6) break;
    const k = deckIdentityKey(b.deck);
    if (fieldKeys.has(k)) continue;
    polishField.push(b.deck);
    gateOpponents.push(b);
    fieldKeys.add(k);
  }

  const runMiniGate = async (deck) => {
    if (gateOpponents.length === 0) return { wins: 0, total: 0, gamesPlayed: 0 };
    const workerCount = Math.min(opts.workers, gateOpponents.length);
    const buckets = Array.from({ length: workerCount }, () => []);
    for (let i = 0; i < gateOpponents.length; i++) buckets[i % workerCount].push(gateOpponents[i]);
    const gRes = await Promise.all(
      buckets.map((opps, w) =>
        pool.run(w, {
          job: 'koth_gauntlet',
          king: deck,
          opponents: opps,
          pairsPerOpponent: 4,
          seedOffset: opts.seed + 7100000 + w * 50021,
          usePlanner: true,
        }),
      ),
    );
    let wins = 0;
    let total = 0;
    let gamesPlayed = 0;
    for (const r of gRes) {
      gamesPlayed += r.gamesPlayed;
      for (const x of r.results) {
        wins += x.winsKing;
        total += x.games;
      }
    }
    return { wins, total, gamesPlayed };
  };

  const oldGauntletStats = summarizeGauntlet(kothJson.gauntlet);
  let bestKing = originalKing;
  const polishHistory = [];
  const promotedCandidates = [];
  let totalPolishGames = 0;

  console.log(
    `[bot:train] === POLISH KING (${opts.polishRounds} rounds x ${opts.polishGens} gens, pop=${opts.polishPop}, lockLands=${opts.polishLockLands}, matches=${opts.polishMatches * 2}vK + ${polishField.length * 2}vF, final=${opts.polishFinalPairs * 2} planner games) ===`,
  );
  console.log(
    `[bot:train] Target King: ${heroNames.get(originalKing.heroId) ?? originalKing.heroId} [${originalKing.lands.join('/')}] arch=${originalKing.archetype} | Old Gauntlet: ${oldGauntletStats.wins}-${oldGauntletStats.losses} (${oldGauntletStats.winRate}%)`,
  );
  if (hardBoss) console.log(`[bot:train] Hardest boss tracked: ${hardBoss.label}`);

  const baseGate = await runMiniGate(originalKing);
  totalPolishGames += baseGate.gamesPlayed;
  let bestGateWins = baseGate.wins;
  console.log(
    `[bot:train] Baseline mini-gate (planner ${baseGate.total}g vs ${gateOpponents.length} bosses): ${baseGate.wins}/${baseGate.total} (${baseGate.total > 0 ? round2((baseGate.wins / baseGate.total) * 100) : 0}%)`,
  );

  for (let round = 1; round <= opts.polishRounds; round++) {
    const seeded = await pool.run(0, {
      job: 'polish_seed_variants',
      base: bestKing,
      elites: [bestKing],
      count: opts.polishPop,
      seed: opts.seed + 3100000 + round * 17911,
      lockLands: opts.polishLockLands,
      cardPower,
      pairSynergies,
      comboPackages,
    });
    let candidates = seeded.decks;
    if (candidates.length === 0) {
      console.log(`[bot:train] polish r${round}: no unique variants generated, stopping.`);
      break;
    }

    let finalRanked = [];
    for (let gen = 1; gen <= opts.polishGens; gen++) {
      const tGen = performance.now();
      const workerCount = Math.min(opts.workers, candidates.length);
      const buckets = Array.from({ length: workerCount }, () => []);
      for (let i = 0; i < candidates.length; i++) {
        buckets[i % workerCount].push({
          idx: i,
          vsKingPairs: opts.polishMatches,
          vsFieldPairs: polishField.length,
          seed: ((opts.seed + 4000000 + round * 100000 + gen * 10000 + i * 97) >>> 0) || 1,
        });
      }
      const evalResults = await Promise.all(
        buckets.map((tasks, w) =>
          pool.run(w, {
            job: 'koth_eval',
            challengers: candidates,
            king: bestKing,
            hallOfFame: polishField,
            tasks,
          }),
        ),
      );
      const agg = candidates.map(() => [0, 0, 0, 0, 0]);
      let genGames = 0;
      let genErrors = 0;
      for (const r of evalResults) {
        genGames += r.gamesPlayed;
        genErrors += r.errors;
        for (let i = 0; i < r.stats.length; i++) {
          for (let j = 0; j < 5; j++) agg[i][j] += r.stats[i][j];
        }
      }
      totalPolishGames += genGames;

      const ranked = candidates
        .map((deck, idx) => {
          const [wk, gk, wf, gf, turns] = agg[idx];
          const wrK = smoothedWr(wk, gk, 6);
          const wrF = smoothedWr(wf, gf, 4);
          return {
            deck,
            winsVsKing: wk,
            gamesVsKing: gk,
            rawWrVsKing: gk > 0 ? wk / gk : 0,
            winsVsField: wf,
            gamesVsField: gf,
            rawWrVsField: gf > 0 ? wf / gf : 0,
            avgTurns: gk > 0 ? round2(turns / gk) : 0,
            fitness: 0.55 * wrK + 0.45 * wrF,
          };
        })
        .sort((a, b) => b.fitness - a.fitness);

      finalRanked = ranked;
      const top = ranked[0];
      const genSec = (performance.now() - tGen) / 1000;
      console.log(
        `[bot:train] polish r${round}/${opts.polishRounds} g${gen}/${opts.polishGens}: ${genGames}g in ${genSec.toFixed(1)}s (${(genGames / Math.max(0.01, genSec)).toFixed(1)} g/s, err=${genErrors}) | best [${top.deck.lands.join('/')}] vK=${(top.rawWrVsKing * 100).toFixed(1)}% (${top.winsVsKing}/${top.gamesVsKing}) vF=${(top.rawWrVsField * 100).toFixed(1)}% (${top.winsVsField}/${top.gamesVsField}) fit=${(top.fitness * 100).toFixed(1)}%`,
      );

      if (gen < opts.polishGens) {
        const elites = [];
        const seenE = new Set();
        for (const r of ranked) {
          const ek = deckIdentityKey(r.deck);
          if (seenE.has(ek)) continue;
          seenE.add(ek);
          elites.push(r.deck);
          if (elites.length >= 5) break;
        }
        const bred = await pool.run(0, {
          job: 'polish_seed_variants',
          base: bestKing,
          elites,
          count: opts.polishPop,
          seed: opts.seed + 3500000 + round * 33331 + gen * 7717,
          lockLands: opts.polishLockLands,
          cardPower,
          pairSynergies,
          comboPackages,
        });
        if (bred.decks.length === 0) break;
        candidates = bred.decks;
      }
    }

    // Real 1.5-ply Planner verification on top 3 distinct finalists.
    const finalists = [];
    const seenF = new Set([deckIdentityKey(bestKing)]);
    for (const r of finalRanked) {
      const k = deckIdentityKey(r.deck);
      if (seenF.has(k)) continue;
      seenF.add(k);
      finalists.push(r);
      if (finalists.length >= 3) break;
    }

    let bestFinalist = null;
    for (let f = 0; f < finalists.length; f++) {
      const fin = finalists[f];
      const res = await runTitleMatch(
        pool,
        opts.workers,
        fin.deck,
        bestKing,
        10,
        opts.seed + 5100000 + round * 50000 + f * 9001,
        true,
      );
      totalPolishGames += res.gamesPlayed;
      const diffMargin = res.winsChallenger - res.winsKing;
      console.log(
        `[bot:train]   finalist #${f + 1} (planner 20g): [${fin.deck.lands.join('/')}] ${res.winsChallenger}-${res.winsKing}${res.draws ? `-${res.draws}` : ''} (avgT=${res.avgTurns})`,
      );
      if (
        !bestFinalist ||
        diffMargin > bestFinalist.margin ||
        (diffMargin === bestFinalist.margin && fin.fitness > bestFinalist.fitness)
      ) {
        bestFinalist = { ...fin, res, margin: diffMargin };
      }
    }

    if (bestFinalist && bestFinalist.res.winsChallenger > bestFinalist.res.winsKing) {
      let totalWinsCand = bestFinalist.res.winsChallenger;
      let totalWinsBest = bestFinalist.res.winsKing;
      let totalDraws = bestFinalist.res.draws;
      if (totalWinsCand - totalWinsBest < 4) {
        const extra = await runTitleMatch(
          pool,
          opts.workers,
          bestFinalist.deck,
          bestKing,
          10,
          opts.seed + 5900000 + round * 70001,
          true,
        );
        totalPolishGames += extra.gamesPlayed;
        totalWinsCand += extra.winsChallenger;
        totalWinsBest += extra.winsKing;
        totalDraws += extra.draws;
        console.log(
          `[bot:train]   tiebreak +20g (planner 40g total): ${totalWinsCand}-${totalWinsBest}${totalDraws ? `-${totalDraws}` : ''}`,
        );
      }

      if (totalWinsCand > totalWinsBest) {
        let origScore = `${totalWinsCand}-${totalWinsBest}`;
        let origOk = true;
        if (deckIdentityKey(bestKing) !== origKey) {
          const vsOrig = await runTitleMatch(
            pool,
            opts.workers,
            bestFinalist.deck,
            originalKing,
            6,
            opts.seed + 6300000 + round * 40009,
            true,
          );
          totalPolishGames += vsOrig.gamesPlayed;
          origScore = `${vsOrig.winsChallenger}-${vsOrig.winsKing}`;
          origOk = vsOrig.winsChallenger >= vsOrig.winsKing;
        }
        let hardScore = 'n/a';
        if (hardBoss) {
          const vsHard = await runTitleMatch(
            pool,
            opts.workers,
            bestFinalist.deck,
            hardBoss.deck,
            6,
            opts.seed + 6700000 + round * 30011,
            true,
          );
          totalPolishGames += vsHard.gamesPlayed;
          hardScore = `${vsHard.winsChallenger}-${vsHard.winsKing}`;
        }

        const stepDiff = deckCardDiff(bestKing.cards, bestFinalist.deck.cards, cardMeta.names);
        if (origOk) {
          const candGate = await runMiniGate(bestFinalist.deck);
          totalPolishGames += candGate.gamesPlayed;
          const gateOk = candGate.wins >= baseGate.wins - 4;
          if (gateOk) {
            bestKing = bestFinalist.deck;
            if (candGate.wins > bestGateWins) bestGateWins = candGate.wins;
            promotedCandidates.push({ round, gateWins: candGate.wins, gateTotal: candGate.total, deck: bestKing });
            polishHistory.push({
              round,
              promoted: true,
              lands: bestKing.lands,
              scoreVsPrev: `${totalWinsCand}-${totalWinsBest}`,
              scoreVsOrig: origScore,
              scoreVsHardBoss: hardScore,
              miniGate: `${candGate.wins}/${candGate.total}`,
              diff: stepDiff.text,
            });
            console.log(
              `[bot:train] ⬆️ PROMOTED (R${round}): [${bestKing.lands.join('/')}] vPrev=${totalWinsCand}-${totalWinsBest} vOrig=${origScore} vHard=${hardScore} gate=${candGate.wins}/${candGate.total} (base=${baseGate.wins}, best=${bestGateWins}) | ${stepDiff.text}`,
            );
          } else {
            polishHistory.push({
              round,
              promoted: false,
              lands: bestFinalist.deck.lands,
              scoreVsPrev: `${totalWinsCand}-${totalWinsBest}`,
              scoreVsOrig: origScore,
              scoreVsHardBoss: hardScore,
              miniGate: `${candGate.wins}/${candGate.total}`,
              diff: stepDiff.text,
            });
            console.log(
              `[bot:train]   rejected (mini-gate collapsed: ${candGate.wins}/${candGate.total} vs base-4=${baseGate.wins - 4}): vPrev=${totalWinsCand}-${totalWinsBest} vOrig=${origScore} | ${stepDiff.text}`,
            );
          }
        } else {
          polishHistory.push({
            round,
            promoted: false,
            lands: bestFinalist.deck.lands,
            scoreVsPrev: `${totalWinsCand}-${totalWinsBest}`,
            scoreVsOrig: origScore,
            scoreVsHardBoss: hardScore,
            diff: stepDiff.text,
          });
          console.log(
            `[bot:train]   rejected (regressed vs originalKing ${origScore}): vPrev=${totalWinsCand}-${totalWinsBest} vHard=${hardScore} | ${stepDiff.text}`,
          );
        }
      } else {
        polishHistory.push({
          round,
          promoted: false,
          lands: bestFinalist.deck.lands,
          scoreVsPrev: `${totalWinsCand}-${totalWinsBest}`,
          scoreVsOrig: 'n/a',
          scoreVsHardBoss: 'n/a',
          diff: '',
        });
        console.log(`[bot:train]   held (failed +20g confirmation: ${totalWinsCand}-${totalWinsBest})`);
      }
    } else {
      polishHistory.push({
        round,
        promoted: false,
        lands: bestFinalist?.deck.lands ?? bestKing.lands,
        scoreVsPrev: bestFinalist ? `${bestFinalist.res.winsChallenger}-${bestFinalist.res.winsKing}` : 'n/a',
        scoreVsOrig: 'n/a',
        scoreVsHardBoss: 'n/a',
        diff: '',
      });
      console.log(`[bot:train]   held (no finalist beat current bestKing in planner 20g)`);
    }
  }

  // Final authoritative benchmark (1.5-ply planner).
  const improved = deckIdentityKey(bestKing) !== origKey;
  let finalH2H = { winsChallenger: 0, winsKing: 0, draws: 0, avgTurns: 0, gamesPlayed: 0 };
  if (improved) {
    finalH2H = await runTitleMatch(
      pool,
      opts.workers,
      bestKing,
      originalKing,
      opts.polishFinalPairs,
      opts.seed + 8800000,
      true,
    );
    totalPolishGames += finalH2H.gamesPlayed;
  }

  const bestKey = deckIdentityKey(bestKing);
  const gauntletOpponents = allBossEntries.filter((b) => deckIdentityKey(b.deck) !== bestKey);
  const runSameSeedGauntlet = async (kingDeck) => {
    const out = [];
    if (gauntletOpponents.length === 0) return out;
    const workerCount = Math.min(opts.workers, gauntletOpponents.length);
    const buckets = Array.from({ length: workerCount }, () => []);
    for (let i = 0; i < gauntletOpponents.length; i++) buckets[i % workerCount].push(gauntletOpponents[i]);
    const gRes = await Promise.all(
      buckets.map((opps, w) =>
        pool.run(w, {
          job: 'koth_gauntlet',
          king: kingDeck,
          opponents: opps,
          pairsPerOpponent: 8,
          seedOffset: opts.seed + 9200000 + w * 50021,
          usePlanner: true,
        }),
      ),
    );
    for (const r of gRes) {
      totalPolishGames += r.gamesPlayed;
      out.push(...r.results);
    }
    return out;
  };
  const newGauntlet = await runSameSeedGauntlet(bestKing);
  const origSameSeedGauntlet = improved ? await runSameSeedGauntlet(originalKing) : newGauntlet;
  const newGauntletStats = summarizeGauntlet(newGauntlet);
  const origSameSeedStats = summarizeGauntlet(origSameSeedGauntlet);
  const fullDiff = deckCardDiff(originalKing.cards, bestKing.cards, cardMeta.names);
  const h2hWr = finalH2H.gamesPlayed > 0 ? round2((finalH2H.winsChallenger / finalH2H.gamesPlayed) * 100) : 0;

  console.log('\n=== POLISH KING FINAL BENCHMARK (1.5-ply planner) ===');
  console.log(`  Total polish games: ${totalPolishGames} in ${((performance.now() - tStart) / 1000).toFixed(1)}s`);
  console.log(`  Promotions: ${polishHistory.filter((h) => h.promoted).length}/${polishHistory.length}`);
  console.log(`  Original King: ${heroNames.get(originalKing.heroId) ?? originalKing.heroId} [${originalKing.lands.join('/')}]`);
  console.log(`  Polished King: ${heroNames.get(bestKing.heroId) ?? bestKing.heroId} [${bestKing.lands.join('/')}]`);
  console.log(
    `  Polished vs Original (${finalH2H.gamesPlayed}g): ${finalH2H.winsChallenger}-${finalH2H.winsKing}${finalH2H.draws ? `-${finalH2H.draws}` : ''} (${h2hWr}%, avgT=${finalH2H.avgTurns})`,
  );
  console.log(
    `  Original King Same-Seed Gauntlet: ${origSameSeedStats.wins}-${origSameSeedStats.losses}${origSameSeedStats.draws ? `-${origSameSeedStats.draws}` : ''} (${origSameSeedStats.winRate}%) across ${origSameSeedGauntlet.length} bosses`,
  );
  console.log(
    `  Polished King Same-Seed Gauntlet: ${newGauntletStats.wins}-${newGauntletStats.losses}${newGauntletStats.draws ? `-${newGauntletStats.draws}` : ''} (${newGauntletStats.winRate}%) across ${newGauntlet.length} bosses`,
  );
  for (const g of newGauntlet) {
    const oldG = origSameSeedGauntlet.find((x) => x.label === g.label);
    const oldStr = oldG ? ` (orig ${oldG.winsKing}-${oldG.winsOpp}${oldG.draws ? `-${oldG.draws}` : ''})` : '';
    console.log(`    ${g.winsKing}-${g.winsOpp}${g.draws ? `-${g.draws}` : ''} (${g.winRate}%)${oldStr}  ${g.label}`);
  }
  console.log(`  Diff (orig -> polished): ${fullDiff.text || '(no changes)'}`);

  const cardCounts = new Map();
  for (const id of bestKing.cards) cardCounts.set(id, (cardCounts.get(id) ?? 0) + 1);
  console.log('\n=== POLISHED DECKLIST ===');
  for (const [id, cnt] of [...cardCounts.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${cnt}x ${cardMeta.names.get(id) ?? id} (${id})`);
  }

  const shouldSave =
    !opts.dryRun &&
    improved &&
    finalH2H.winsChallenger > finalH2H.winsKing &&
    newGauntletStats.winRate >= origSameSeedStats.winRate - 0.5;

  if (shouldSave) {
    const nextHof = [...(kothJson.hallOfFame ?? [])];
    if (!nextHof.some((d) => deckIdentityKey({ heroId: d.heroId, lands: d.lands, cards: d.cards }) === origKey)) {
      nextHof.push(kothJson.currentKing);
    }
    const updatedKoth = {
      ...kothJson,
      generatedAt: new Date().toISOString(),
      currentKing: {
        heroId: bestKing.heroId,
        heroName: heroNames.get(bestKing.heroId) ?? bestKing.heroId,
        lands: bestKing.lands,
        archetype: bestKing.archetype,
        copies: copyBreakdown(bestKing.cards),
        cards: bestKing.cards,
      },
      hallOfFame: nextHof,
      gauntlet: newGauntlet,
      polishSummary: {
        generatedAt: new Date().toISOString(),
        rounds: opts.polishRounds,
        gensPerRound: opts.polishGens,
        totalPolishGames,
        originalKing: kothJson.currentKing,
        vsOriginalKing: {
          winsPolished: finalH2H.winsChallenger,
          winsOriginal: finalH2H.winsKing,
          draws: finalH2H.draws,
          games: finalH2H.gamesPlayed,
          winRate: h2hWr,
          avgTurns: finalH2H.avgTurns,
        },
        oldGauntletWr: oldGauntletStats.winRate,
        origSameSeedGauntletWr: origSameSeedStats.winRate,
        newGauntletWr: newGauntletStats.winRate,
        diff: fullDiff.text,
        polishHistory,
      },
    };
    fs.writeFileSync(opts.kothOut, JSON.stringify(updatedKoth, null, 2) + '\n', 'utf8');
    console.log(`[bot:train] UPDATED ${opts.kothOut} with polished King!`);
  } else {
    console.log(`[bot:train] Did NOT overwrite ${opts.kothOut} (improved=${improved}, H2H=${finalH2H.winsChallenger}-${finalH2H.winsKing}, gauntlet=${newGauntletStats.winRate}% vs origSameSeed=${origSameSeedStats.winRate}%).`);
  }

  return { improved, bestKing, finalH2H, oldGauntletStats, newGauntletStats, fullDiff, polishHistory };
}

const LAND_NAMES_RU = {
  corn: 'Кукурузные поля',
  blue: 'Синие равнины',
  good: 'Добрые земли',
  ice: 'Ледяные земли',
  sand: 'Песчаные земли',
  swamp: 'Бесполезные болота',
  lava: 'Земли призраков (Лава)',
};

const ALL_PHYSICAL_LANDS = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'];

function distinctLandCount(lands) {
  return new Set(lands).size;
}

function landCardCount(cards, cardMeta, land) {
  let n = 0;
  for (const id of cards) {
    if (cardMeta.lands.get(id) === land) n++;
  }
  return n;
}

function partnerKeyFor(lands, targetLand) {
  const others = [...new Set(lands.filter((x) => x !== targetLand))].sort();
  return others.length > 0 ? others.join('+') : 'mono';
}

async function runTopByLand(pool, opts, heroNames, cardMeta, cardPower, pairSynergies, heroCardSynergies, comboPackages) {
  const tStart = performance.now();
  const kothJson = fs.existsSync(opts.kothOut) ? JSON.parse(fs.readFileSync(opts.kothOut, 'utf8')) : null;
  const evoJson = fs.existsSync(opts.evolveOut) ? JSON.parse(fs.readFileSync(opts.evolveOut, 'utf8')) : null;

  const toSpec = (d) => ({
    heroId: d.heroId,
    lands: [...d.lands],
    cards: [...d.cards],
    archetype: d.archetype ?? 'mix',
  });

  // Collect all strong existing decks as candidate seeds.
  const existingPool = [];
  const seenExist = new Set();
  const addExist = (d) => {
    if (!d?.heroId || !Array.isArray(d.lands) || !Array.isArray(d.cards) || d.cards.length !== 40) return;
    const spec = toSpec(d);
    const k = deckIdentityKey(spec);
    if (seenExist.has(k)) return;
    seenExist.add(k);
    existingPool.push(spec);
  };
  if (kothJson?.currentKing) addExist(kothJson.currentKing);
  for (const d of Object.values(kothJson?.landChampions ?? {})) addExist(d);
  for (const d of kothJson?.hallOfFame ?? []) addExist(d);
  for (const d of evoJson?.topDecks ?? []) addExist(d);
  for (const d of evoJson?.archetypeChampions ?? []) addExist(d);

  // Build fixed 8-boss Meta Benchmark (deduplicated).
  const metaBenchmarks = [];
  const seenMeta = new Set();
  const pushBench = (label, d) => {
    if (!d?.heroId || !Array.isArray(d.lands) || !Array.isArray(d.cards) || d.cards.length !== 40) return;
    const deck = toSpec(d);
    const k = deckIdentityKey(deck);
    if (seenMeta.has(k)) return;
    seenMeta.add(k);
    metaBenchmarks.push({ label, deck });
  };
  if (kothJson?.currentKing) pushBench(`King: ${kothJson.currentKing.heroName} [${kothJson.currentKing.lands.join('/')}]`, kothJson.currentKing);
  if (kothJson?.landChampions?.good) pushBench(`Good: ${kothJson.landChampions.good.heroName} [${kothJson.landChampions.good.lands.join('/')}]`, kothJson.landChampions.good);
  const lavaHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.every((x) => x === 'lava'));
  if (lavaHof) pushBench(`Lava: ${lavaHof.heroName} [${lavaHof.lands.join('/')}]`, lavaHof);
  const sandIceHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.includes('sand') && d.lands.includes('ice'));
  if (sandIceHof) pushBench(`SandIce: ${sandIceHof.heroName} [${sandIceHof.lands.join('/')}]`, sandIceHof);
  if (kothJson?.landChampions?.blue) pushBench(`Blue: ${kothJson.landChampions.blue.heroName} [${kothJson.landChampions.blue.lands.join('/')}]`, kothJson.landChampions.blue);
  if (kothJson?.landChampions?.corn) pushBench(`Corn: ${kothJson.landChampions.corn.heroName} [${kothJson.landChampions.corn.lands.join('/')}]`, kothJson.landChampions.corn);
  const evoSwamp = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'swamp').length >= 3);
  if (evoSwamp) pushBench(`Swamp: ${evoSwamp.heroName} [${evoSwamp.lands.join('/')}]`, evoSwamp);
  else if (kothJson?.landChampions?.swamp) pushBench(`Swamp: ${kothJson.landChampions.swamp.heroName} [${kothJson.landChampions.swamp.lands.join('/')}]`, kothJson.landChampions.swamp);
  const evoIce = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'ice').length >= 3);
  if (evoIce) pushBench(`Ice: ${evoIce.heroName} [${evoIce.lands.join('/')}]`, evoIce);
  else if (kothJson?.landChampions?.ice) pushBench(`Ice: ${kothJson.landChampions.ice.heroName} [${kothJson.landChampions.ice.lands.join('/')}]`, kothJson.landChampions.ice);

  // Fill up to 8 benchmarks if any slot was skipped.
  for (const d of existingPool) {
    if (metaBenchmarks.length >= 8) break;
    pushBench(`Bench: ${heroNames.get(d.heroId) ?? d.heroId} [${d.lands.join('/')}]`, d);
  }

  console.log(
    `[bot:train] === TOP 3 BY LAND (7 lands x ${opts.landGens} gens x pop=${opts.landPop}, 8-boss planner 64g finalists) ===`,
  );
  console.log(`[bot:train] Meta benchmarks (${metaBenchmarks.length}): ${metaBenchmarks.map((b) => b.label).join(' | ')}`);

  const reportByLand = {};
  let totalGames = 0;

  for (let lIdx = 0; lIdx < ALL_PHYSICAL_LANDS.length; lIdx++) {
    const L = ALL_PHYSICAL_LANDS[lIdx];
    const tLand = performance.now();
    console.log(`\n[bot:train] --- [${lIdx + 1}/7] ${LAND_NAMES_RU[L]} (${L}) ---`);

    const seedRes = await pool.run(0, {
      job: 'land_seed_variants',
      targetLand: L,
      count: opts.landPop,
      seed: opts.seed + 8100000 + lIdx * 100003,
      seedDecks: existingPool,
      cardPower,
      pairSynergies,
      heroCardSynergies,
      comboPackages,
    });
    let population = seedRes.decks;
    let finalRanked = [];

    for (let gen = 1; gen <= opts.landGens; gen++) {
      const tGen = performance.now();
      const workerCount = Math.min(opts.workers, population.length);
      const buckets = Array.from({ length: workerCount }, () => []);
      for (let i = 0; i < population.length; i++) {
        buckets[i % workerCount].push({
          idx: i,
          vsKingPairs: 3,
          vsFieldPairs: 11,
          seed: ((opts.seed + 8200000 + lIdx * 100000 + gen * 10000 + i * 97) >>> 0) || 1,
        });
      }
      const evalResults = await Promise.all(
        buckets.map((tasks, w) =>
          pool.run(w, {
            job: 'koth_eval',
            challengers: population,
            king: metaBenchmarks[0].deck,
            hallOfFame: metaBenchmarks.slice(1).map((b) => b.deck),
            tasks,
          }),
        ),
      );
      const agg = population.map(() => [0, 0, 0, 0, 0]);
      let genGames = 0;
      let genErrors = 0;
      for (const r of evalResults) {
        genGames += r.gamesPlayed;
        genErrors += r.errors;
        for (let i = 0; i < r.stats.length; i++) {
          for (let j = 0; j < 5; j++) agg[i][j] += r.stats[i][j];
        }
      }
      totalGames += genGames;

      const ranked = population
        .map((deck, idx) => {
          const [wk, gk, wf, gf, turns] = agg[idx];
          const wrK = smoothedWr(wk, gk, 6);
          const wrF = smoothedWr(wf, gf, 6);
          return {
            deck,
            winsVsKing: wk,
            gamesVsKing: gk,
            winsVsField: wf,
            gamesVsField: gf,
            rawWr: (gk + gf) > 0 ? (wk + wf) / (gk + gf) : 0,
            avgTurns: gk > 0 ? round2(turns / gk) : 0,
            fitness: 0.25 * wrK + 0.75 * wrF,
          };
        })
        .sort((a, b) => b.fitness - a.fitness);

      finalRanked = ranked;
      const top = ranked[0];
      console.log(
        `[bot:train]   ${L} g${gen}/${opts.landGens}: ${genGames}g in ${((performance.now() - tGen) / 1000).toFixed(1)}s (err=${genErrors}) | top ${(top.rawWr * 100).toFixed(1)}% ${heroNames.get(top.deck.heroId) ?? top.deck.heroId} [${top.deck.lands.join('/')}] (L=${landCardCount(top.deck.cards, cardMeta, L)})`,
      );

      if (gen < opts.landGens) {
        const elites = [];
        const seenE = new Set();
        const addElite = (d) => {
          const k = deckIdentityKey(d);
          if (seenE.has(k)) return false;
          seenE.add(k);
          elites.push(d);
          return true;
        };
        // Top 3 Mono
        for (const r of ranked) {
          if (elites.length >= 3) break;
          if (distinctLandCount(r.deck.lands) === 1) addElite(r.deck);
        }
        // Top 5 Dual-Hybrids (at most 1 per partner land)
        const seenPartners = new Set();
        let dualCount = 0;
        for (const r of ranked) {
          if (dualCount >= 5) break;
          if (distinctLandCount(r.deck.lands) !== 2) continue;
          const pk = partnerKeyFor(r.deck.lands, L);
          if (seenPartners.has(pk)) continue;
          if (addElite(r.deck)) {
            seenPartners.add(pk);
            dualCount++;
          }
        }
        // Top 2 Multi-land (3+ distinct)
        let triCount = 0;
        for (const r of ranked) {
          if (triCount >= 2) break;
          if (distinctLandCount(r.deck.lands) < 3) continue;
          if (addElite(r.deck)) triCount++;
        }
        for (const r of ranked) {
          if (elites.length >= 10) break;
          addElite(r.deck);
        }

        const bred = await pool.run(0, {
          job: 'land_seed_variants',
          targetLand: L,
          count: opts.landPop,
          seed: opts.seed + 8300000 + lIdx * 50021 + gen * 7717,
          elites,
          cardPower,
          pairSynergies,
          heroCardSynergies,
          comboPackages,
        });
        population = bred.decks;
      }
    }

    // Phase B: Select up to 6 distinct finalists (up to 2 Mono, up to 4 Hybrids across distinct land splits).
    const finalists = [];
    const seenF = new Set();
    const addFin = (r) => {
      const k = deckIdentityKey(r.deck);
      if (seenF.has(k)) return false;
      seenF.add(k);
      finalists.push(r);
      return true;
    };
    let monoFin = 0;
    for (const r of finalRanked) {
      if (monoFin >= 2) break;
      if (distinctLandCount(r.deck.lands) === 1 && addFin(r)) monoFin++;
    }
    const seenSplits = new Set();
    // Prefer at least 1 multi-land hybrid among the 4 hybrid slots if available.
    const triBest = finalRanked.find((r) => distinctLandCount(r.deck.lands) >= 3);
    let hybFin = 0;
    if (triBest && addFin(triBest)) {
      seenSplits.add([...triBest.deck.lands].sort().join(','));
      hybFin++;
    }
    for (const r of finalRanked) {
      if (hybFin >= 4) break;
      if (distinctLandCount(r.deck.lands) < 2) continue;
      const sk = [...r.deck.lands].sort().join(',');
      if (seenSplits.has(sk)) continue;
      if (addFin(r)) {
        seenSplits.add(sk);
        hybFin++;
      }
    }
    for (const r of finalRanked) {
      if (finalists.length >= 6) break;
      addFin(r);
    }

    // Run real 1.5-ply Planner Gauntlet (4 pairs = 8 games x 8 bosses = 64 games per finalist) in parallel across workers.
    const verified = await Promise.all(
      finalists.map(async (fin, fi) => {
        const gRes = await pool.run(fi % opts.workers, {
          job: 'koth_gauntlet',
          king: fin.deck,
          opponents: metaBenchmarks,
          pairsPerOpponent: 4,
          seedOffset: opts.seed + 8600000 + lIdx * 100003 + fi * 10007,
          usePlanner: true,
        });
        let w = 0;
        let l = 0;
        let d = 0;
        let turns = 0;
        let games = 0;
        for (const r of gRes.results) {
          w += r.winsKing;
          l += r.winsOpp;
          d += r.draws;
          turns += r.avgTurns * r.games;
          games += r.games;
        }
        return {
          deck: fin.deck,
          wins: w,
          losses: l,
          draws: d,
          games,
          metaWinRate: games > 0 ? round2((w / games) * 100) : 0,
          avgTurns: games > 0 ? round2(turns / games) : 0,
          gauntlet: gRes.results,
          landCards: landCardCount(fin.deck.cards, cardMeta, L),
          distinctLands: distinctLandCount(fin.deck.lands),
          partnerKey: partnerKeyFor(fin.deck.lands, L),
          landsKey: [...fin.deck.lands].sort().join(','),
        };
      }),
    );
    for (const v of verified) totalGames += v.games;
    verified.sort((a, b) => b.metaWinRate - a.metaWinRate || b.wins - a.wins);

    const monoPicked = verified.find((v) => v.distinctLands === 1);
    const hybCandidates = verified.filter((v) => v.distinctLands >= 2);
    const hyb1 = hybCandidates[0];
    const hyb2 =
      hybCandidates.find((v) => v !== hyb1 && v.partnerKey !== hyb1?.partnerKey) ??
      hybCandidates.find((v) => v !== hyb1 && v.landsKey !== hyb1?.landsKey) ??
      hybCandidates.find((v) => v !== hyb1) ??
      verified.find((v) => v !== monoPicked && v !== hyb1);

    const picked = [];
    if (monoPicked) picked.push({ slot: 'mono', slotRu: 'Моно', ...monoPicked });
    if (hyb1) picked.push({ slot: 'hybrid_1', slotRu: 'Гибрид', ...hyb1 });
    if (hyb2) picked.push({ slot: 'hybrid_2', slotRu: 'Альт-комбо', ...hyb2 });
    picked.sort((a, b) => b.metaWinRate - a.metaWinRate || b.wins - a.wins);

    const landSec = (performance.now() - tLand) / 1000;
    console.log(`[bot:train]   ${LAND_NAMES_RU[L]} DONE in ${landSec.toFixed(1)}s:`);
    for (const p of picked) {
      console.log(
        `[bot:train]     [${p.slotRu}] ${p.metaWinRate}% (${p.wins}-${p.losses}${p.draws ? `-${p.draws}` : ''}) | ${heroNames.get(p.deck.heroId) ?? p.deck.heroId} [${p.deck.lands.join('/')}] (L=${p.landCards}/40)`,
      );
    }

    reportByLand[L] = {
      land: L,
      nameRu: LAND_NAMES_RU[L],
      decks: picked.map((p) => ({
        slot: p.slot,
        slotRu: p.slotRu,
        heroId: p.deck.heroId,
        heroName: heroNames.get(p.deck.heroId) ?? p.deck.heroId,
        lands: p.deck.lands,
        archetype: p.deck.archetype,
        landCards: p.landCards,
        wins: p.wins,
        losses: p.losses,
        draws: p.draws,
        games: p.games,
        metaWinRate: p.metaWinRate,
        avgTurns: p.avgTurns,
        copies: copyBreakdown(p.deck.cards),
        cards: p.deck.cards,
        gauntlet: p.gauntlet,
      })),
    };
  }

  const outReport = {
    generatedAt: new Date().toISOString(),
    totalGamesPlayed: totalGames,
    elapsedSeconds: round2((performance.now() - tStart) / 1000),
    gensPerLand: opts.landGens,
    popPerLand: opts.landPop,
    benchmarks: metaBenchmarks.map((b) => ({ label: b.label, heroId: b.deck.heroId, lands: b.deck.lands })),
    byLand: reportByLand,
  };

  if (!opts.dryRun) {
    fs.writeFileSync(opts.landOut, JSON.stringify(outReport, null, 2) + '\n', 'utf8');
    console.log(`\n[bot:train] wrote ${opts.landOut} (${totalGames} games in ${outReport.elapsedSeconds}s)`);
  }
  return outReport;
}

async function runFocusLandOverdrive(pool, opts, heroNames, cardMeta) {
  const tStart = performance.now();
  const L = opts.focusLand;
  if (!ALL_PHYSICAL_LANDS.includes(L)) {
    throw new Error(`Invalid --focus-land=${L}. Expected one of: ${ALL_PHYSICAL_LANDS.join(', ')}`);
  }
  const outPath = opts.focusOut || path.resolve(ROOT, `tools/${L}-overdrive-report.json`);
  const kothJson = fs.existsSync(opts.kothOut) ? JSON.parse(fs.readFileSync(opts.kothOut, 'utf8')) : null;
  const evoJson = fs.existsSync(opts.evolveOut) ? JSON.parse(fs.readFileSync(opts.evolveOut, 'utf8')) : null;
  const topByLandJson = fs.existsSync(opts.landOut) ? JSON.parse(fs.readFileSync(opts.landOut, 'utf8')) : null;
  const globalWeights = fs.existsSync(opts.out) ? JSON.parse(fs.readFileSync(opts.out, 'utf8')) : {};

  const toSpec = (d) => ({
    heroId: d.heroId,
    lands: [...d.lands],
    cards: [...d.cards],
    archetype: d.archetype ?? 'mix',
  });

  // Build 10-boss Meta Benchmark (including current King & top land champions).
  const metaBenchmarks = [];
  const seenMeta = new Set();
  const pushMeta = (label, d) => {
    if (!d?.heroId || !Array.isArray(d.lands) || !Array.isArray(d.cards) || d.cards.length !== 40) return;
    const deck = toSpec(d);
    const k = deckIdentityKey(deck);
    if (seenMeta.has(k)) return;
    seenMeta.add(k);
    metaBenchmarks.push({ label, deck });
  };
  if (kothJson?.currentKing) pushMeta(`King: ${kothJson.currentKing.heroName} [${kothJson.currentKing.lands.join('/')}]`, kothJson.currentKing);
  if (topByLandJson?.byLand?.lava?.decks?.[0]) {
    const d = topByLandJson.byLand.lava.decks[0];
    pushMeta(`TopLava: ${d.heroName} [${d.lands.join('/')}]`, d);
  }
  if (topByLandJson?.byLand?.swamp?.decks?.[0]) {
    const d = topByLandJson.byLand.swamp.decks[0];
    pushMeta(`TopSwamp: ${d.heroName} [${d.lands.join('/')}]`, d);
  }
  if (kothJson?.landChampions?.good) pushMeta(`Good: ${kothJson.landChampions.good.heroName} [${kothJson.landChampions.good.lands.join('/')}]`, kothJson.landChampions.good);
  const lavaHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.every((x) => x === 'lava'));
  if (lavaHof) pushMeta(`LavaHoF: ${lavaHof.heroName} [${lavaHof.lands.join('/')}]`, lavaHof);
  const sandIceHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.includes('sand') && d.lands.includes('ice'));
  if (sandIceHof) pushMeta(`SandIce: ${sandIceHof.heroName} [${sandIceHof.lands.join('/')}]`, sandIceHof);
  if (kothJson?.landChampions?.blue) pushMeta(`Blue: ${kothJson.landChampions.blue.heroName} [${kothJson.landChampions.blue.lands.join('/')}]`, kothJson.landChampions.blue);
  const evoIce = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'ice').length >= 3);
  if (evoIce) pushMeta(`Ice: ${evoIce.heroName} [${evoIce.lands.join('/')}]`, evoIce);
  const evoSwamp = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'swamp').length >= 3);
  if (evoSwamp) pushMeta(`SwampMono: ${evoSwamp.heroName} [${evoSwamp.lands.join('/')}]`, evoSwamp);
  if (topByLandJson?.byLand?.good?.decks?.[0]) {
    const d = topByLandJson.byLand.good.decks[0];
    pushMeta(`TopGood: ${d.heroName} [${d.lands.join('/')}]`, d);
  }

  // Full 15-boss Global KOTH Gauntlet from kothJson.
  const globalGauntletOpps = [];
  const seenG = new Set();
  for (const d of kothJson?.hallOfFame ?? []) {
    const deck = toSpec(d);
    const k = deckIdentityKey(deck);
    if (seenG.has(k)) continue;
    seenG.add(k);
    globalGauntletOpps.push({ label: `HoF: ${heroNames.get(deck.heroId) ?? deck.heroId} [${deck.lands.join('/')}] (${deck.archetype})`, deck });
  }
  for (const [land, d] of Object.entries(kothJson?.landChampions ?? {}).sort((a, b) => a[0].localeCompare(b[0]))) {
    const deck = toSpec(d);
    const k = deckIdentityKey(deck);
    if (seenG.has(k)) continue;
    seenG.add(k);
    globalGauntletOpps.push({ label: `Land(${land}): ${heroNames.get(deck.heroId) ?? deck.heroId} [${deck.lands.join('/')}] (${deck.archetype})`, deck });
  }
  if (kothJson?.currentKing) {
    const deck = toSpec(kothJson.currentKing);
    const k = deckIdentityKey(deck);
    if (!seenG.has(k)) {
      seenG.add(k);
      globalGauntletOpps.push({ label: `King: ${kothJson.currentKing.heroName} [${deck.lands.join('/')}]`, deck });
    }
  }

  const prevBestLandDecks = (topByLandJson?.byLand?.[L]?.decks ?? []).map(toSpec);
  const prevBestLandDeck = prevBestLandDecks[0] ?? null;

  const targetCardIds = new Set();
  for (const [cid, lt] of cardMeta.lands.entries()) {
    if (lt === L) targetCardIds.add(cid);
  }

  // Build initial global cardPower hint for exploratory filler slots.
  const globalPower = {};
  for (const [id, v] of Object.entries(globalWeights.cardPlayValue ?? {})) globalPower[id] = (globalPower[id] ?? 0) + v;
  for (const [id, v] of Object.entries(globalWeights.boardThreat ?? {})) globalPower[id] = (globalPower[id] ?? 0) + v * 0.7;

  console.log(
    `[bot:train] === FOCUS LAND OVERDRIVE: ${LAND_NAMES_RU[L]} (${L}) | targetCards=${targetCardIds.size} | games=${opts.focusGames} | evo=${opts.focusGens}x${opts.focusPop} | polish=${opts.focusPolishRounds}r | workers=${opts.workers} ===`,
  );
  console.log(`[bot:train] Meta benchmarks (${metaBenchmarks.length}): ${metaBenchmarks.map((b) => b.label).join(' | ')}`);

  // --- Phase 1: 100k All-Land-Card Self-Play Mining ---
  const tP1 = performance.now();
  const workerCount = Math.min(opts.workers, opts.focusGames);
  const perWorker = Math.floor(opts.focusGames / workerCount);
  const rem = opts.focusGames % workerCount;
  const progress = new Array(workerCount).fill(0);
  let lastLog = performance.now();

  const statsRes = await Promise.all(
    Array.from({ length: workerCount }, (_, w) => {
      const count = perWorker + (w < rem ? 1 : 0);
      return pool.run(
        w,
        {
          job: 'land_focus_stats',
          targetLand: L,
          count,
          seedOffset: opts.seed + 9100000 + w * 100003,
          metaBosses: metaBenchmarks.map((b) => b.deck),
          seedDecks: prevBestLandDecks,
          cardPower: globalPower,
        },
        (done) => {
          progress[w] = done;
          const now = performance.now();
          if (now - lastLog >= 30000) {
            lastLog = now;
            const sum = progress.reduce((a, b) => a + b, 0);
            const el = (now - tP1) / 1000;
            const gps = sum / Math.max(0.1, el);
            const eta = Math.max(0, (opts.focusGames - sum) / Math.max(0.1, gps));
            console.log(
              `[bot:train] focus-p1 ${sum}/${opts.focusGames} (${((sum / opts.focusGames) * 100).toFixed(1)}%) | ${gps.toFixed(1)} g/s | ETA ${Math.round(eta / 60)}m ${Math.round(eta % 60)}s`,
            );
          }
        },
      );
    }),
  );

  const mPlayed = new Map();
  const mBoard = new Map();
  const mPairs = new Map();
  const mTriples = new Map();
  const mLoops = new Map();
  const mHero = new Map();
  const mHeroCard = new Map();
  const mSplit = new Map();
  let p1Games = 0;
  let p1Errors = 0;
  for (const r of statsRes) {
    mergeCounterRecord(mPlayed, r.cardPlayed);
    mergeCounterRecord(mBoard, r.cardBoard);
    mergeCounterRecord(mPairs, r.pairs);
    mergeCounterRecord(mTriples, r.triples);
    mergeLoopRecord(mLoops, r.loopSets);
    mergeCounterRecord(mHero, r.heroStats);
    mergeCounterRecord(mHeroCard, r.heroCard);
    mergeCounterRecord(mSplit, r.splitStats);
    p1Games += r.gamesPlayed;
    p1Errors += r.errors;
  }
  let totalAllGames = p1Games;
  const p1Sec = (performance.now() - tP1) / 1000;
  let coveredTarget = 0;
  for (const cid of targetCardIds) if (mPlayed.has(cid)) coveredTarget++;

  // Compute fresh focus-specific weights & rankings.
  const focusCardPlayValue = {};
  const focusBoardThreat = {};
  const focusCardPower = {};
  const landCardRankings = [];
  for (const [cid, [w, g]] of mPlayed.entries()) {
    const wr = smoothedWr(w, g, 25);
    const pv = round2(clamp((wr - 0.5) * 48, -10, 14));
    focusCardPlayValue[cid] = pv;
    const b = mBoard.get(cid);
    const bt = b ? round2(clamp((smoothedWr(b[0], b[1], 25) - 0.5) * 56, 0, 16)) : 0;
    if (b && bt >= 0.5) focusBoardThreat[cid] = bt;
    focusCardPower[cid] = round2(pv + 0.7 * bt);
    if (targetCardIds.has(cid)) {
      landCardRankings.push({
        id: cid,
        name: cardMeta.names.get(cid) ?? cid,
        wins: w,
        games: g,
        winRate: round2((w / Math.max(1, g)) * 100),
        playVal: pv,
        boardThreat: bt,
        power: focusCardPower[cid],
      });
    }
  }
  landCardRankings.sort((a, b) => b.power - a.power || b.winRate - a.winRate);

  const heroRankings = [...mHero.entries()]
    .map(([hid, [w, g]]) => ({
      heroId: hid,
      heroName: heroNames.get(hid) ?? hid,
      wins: w,
      games: g,
      winRate: round2((w / Math.max(1, g)) * 100),
      smoothed: round2(smoothedWr(w, g, 40) * 100),
    }))
    .sort((a, b) => b.smoothed - a.smoothed);

  const splitRankings = [...mSplit.entries()]
    .filter(([, [, g]]) => g >= 200)
    .map(([split, [w, g]]) => ({
      split,
      wins: w,
      games: g,
      winRate: round2((w / Math.max(1, g)) * 100),
    }))
    .sort((a, b) => b.winRate - a.winRate);

  const pairEntries = [...mPairs.entries()]
    .filter(([, [, g]]) => g >= 25)
    .map(([key, [w, g]]) => {
      const [a, b] = key.split('|');
      const wa = mPlayed.get(a);
      const wb = mPlayed.get(b);
      const exp = ((wa ? smoothedWr(wa[0], wa[1], 25) : 0.5) + (wb ? smoothedWr(wb[0], wb[1], 25) : 0.5)) / 2;
      const wr = w / g;
      return {
        key,
        ids: [a, b],
        names: [cardMeta.names.get(a) ?? a, cardMeta.names.get(b) ?? b],
        wins: w,
        games: g,
        winRate: round2(wr * 100),
        lift: round2((wr - exp) * 100),
        val: round2(clamp((wr - exp) * 28, -4, 8)),
      };
    })
    .filter((e) => e.lift > 2)
    .sort((a, b) => b.lift * Math.log(b.games) - a.lift * Math.log(a.games));

  const tripleEntries = [...mTriples.entries()]
    .filter(([, [, g]]) => g >= 12)
    .map(([key, [w, g]]) => {
      const ids = key.split('|');
      const wr = w / g;
      const avg = ids.reduce((s, id) => {
        const x = mPlayed.get(id);
        return s + (x ? smoothedWr(x[0], x[1], 25) : 0.5);
      }, 0) / ids.length;
      return {
        key,
        ids,
        names: ids.map((id) => cardMeta.names.get(id) ?? id),
        wins: w,
        games: g,
        winRate: round2(wr * 100),
        lift: round2((wr - avg) * 100),
      };
    })
    .filter((e) => e.lift > 3)
    .sort((a, b) => b.lift * Math.log(b.games) - a.lift * Math.log(a.games));

  const loopEntries = [...mLoops.entries()]
    .filter(([, [, g]]) => g >= 10)
    .map(([key, [w, g, trig]]) => {
      const parts = key.split('|');
      const loopKind = parts[0];
      const ids = parts.slice(1);
      const wr = w / g;
      return {
        loopKind,
        ids,
        names: ids.map((id) => cardMeta.names.get(id) ?? id),
        wins: w,
        games: g,
        triggers: trig,
        winRate: round2(wr * 100),
      };
    })
    .sort((a, b) => b.winRate * Math.log(b.games + 1) - a.winRate * Math.log(a.games + 1));

  const focusPairSynergies = Object.fromEntries(pairEntries.slice(0, 300).map((e) => [e.key, e.val]));
  const focusHeroCardSynergies = {};
  for (const [k, [w, g]] of mHeroCard.entries()) {
    if (g < 15) continue;
    const wr = smoothedWr(w, g, 20);
    if (wr > 0.53) focusHeroCardSynergies[k] = round2((wr - 0.5) * 20);
  }
  const focusComboPackages = [
    ...loopEntries.slice(0, 35).map((x) => x.ids),
    ...tripleEntries.slice(0, 60).map((x) => x.ids),
    ...pairEntries.slice(0, 60).map((x) => x.ids),
  ];
  const preferredHeroes = heroRankings.slice(0, 16).map((h) => h.heroId);

  console.log(
    `[bot:train] PHASE 1 DONE: ${p1Games}g in ${p1Sec.toFixed(1)}s (${(p1Games / Math.max(0.1, p1Sec)).toFixed(1)} g/s, err=${p1Errors}) | coverage=${coveredTarget}/${targetCardIds.size} (${((coveredTarget / Math.max(1, targetCardIds.size)) * 100).toFixed(1)}%)`,
  );
  console.log('[bot:train] TOP 15 LAND CARDS:');
  for (const c of landCardRankings.slice(0, 15)) {
    console.log(`  pow=${c.power} | ${c.winRate}% (${c.wins}/${c.games}) | ${c.name}`);
  }
  console.log('[bot:train] TOP 10 HEROES FOR LAND:');
  for (const h of heroRankings.slice(0, 10)) {
    console.log(`  sm=${h.smoothed}% raw=${h.winRate}% (${h.wins}/${h.games}) | ${h.heroName}`);
  }
  console.log('[bot:train] TOP 10 LAND SPLITS:');
  for (const s of splitRankings.slice(0, 10)) {
    console.log(`  ${s.winRate}% (${s.wins}/${s.games}) | [${s.split}]`);
  }
  console.log('[bot:train] TOP 8 LOOPS:');
  for (const l of loopEntries.slice(0, 8)) {
    console.log(`  [${l.loopKind}] ${l.winRate}% (${l.wins}/${l.games}, trig=${l.triggers}) | ${l.names.join(' + ')}`);
  }

  // --- Phase 2A: Deep Niche-Preserving Evolution ---
  console.log(`\n[bot:train] === PHASE 2A: DEEP EVOLUTION (${opts.focusGens} gens x ${opts.focusPop} pop) ===`);
  const seedRes = await pool.run(0, {
    job: 'land_seed_variants',
    targetLand: L,
    count: opts.focusPop,
    seed: opts.seed + 9500001,
    seedDecks: prevBestLandDecks,
    preferredHeroes,
    cardPower: focusCardPower,
    pairSynergies: focusPairSynergies,
    heroCardSynergies: focusHeroCardSynergies,
    comboPackages: focusComboPackages,
  });
  let population = seedRes.decks;
  let finalRanked = [];

  for (let gen = 1; gen <= opts.focusGens; gen++) {
    const tGen = performance.now();
    const wCount = Math.min(opts.workers, population.length);
    const buckets = Array.from({ length: wCount }, () => []);
    for (let i = 0; i < population.length; i++) {
      buckets[i % wCount].push({
        idx: i,
        vsKingPairs: 3,
        vsFieldPairs: 11,
        seed: ((opts.seed + 9600000 + gen * 10000 + i * 97) >>> 0) || 1,
      });
    }
    const evalResults = await Promise.all(
      buckets.map((tasks, w) =>
        pool.run(w, {
          job: 'koth_eval',
          challengers: population,
          king: metaBenchmarks[0].deck,
          hallOfFame: metaBenchmarks.slice(1).map((b) => b.deck),
          tasks,
        }),
      ),
    );
    const agg = population.map(() => [0, 0, 0, 0, 0]);
    let genGames = 0;
    let genErr = 0;
    for (const r of evalResults) {
      genGames += r.gamesPlayed;
      genErr += r.errors;
      for (let i = 0; i < r.stats.length; i++) {
        for (let j = 0; j < 5; j++) agg[i][j] += r.stats[i][j];
      }
    }
    totalAllGames += genGames;
    const ranked = population
      .map((deck, idx) => {
        const [wk, gk, wf, gf, turns] = agg[idx];
        const wrK = smoothedWr(wk, gk, 6);
        const wrF = smoothedWr(wf, gf, 6);
        return {
          deck,
          winsVsKing: wk,
          gamesVsKing: gk,
          winsVsField: wf,
          gamesVsField: gf,
          rawWr: (gk + gf) > 0 ? (wk + wf) / (gk + gf) : 0,
          avgTurns: gk > 0 ? round2(turns / gk) : 0,
          fitness: 0.25 * wrK + 0.75 * wrF,
        };
      })
      .sort((a, b) => b.fitness - a.fitness);
    finalRanked = ranked;
    const top = ranked[0];
    console.log(
      `[bot:train]   evo g${gen}/${opts.focusGens}: ${genGames}g in ${((performance.now() - tGen) / 1000).toFixed(1)}s (err=${genErr}) | top ${(top.rawWr * 100).toFixed(1)}% ${heroNames.get(top.deck.heroId) ?? top.deck.heroId} [${top.deck.lands.join('/')}] (L=${landCardCount(top.deck.cards, cardMeta, L)})`,
    );

    if (gen < opts.focusGens) {
      const elites = [];
      const seenE = new Set();
      const addE = (d) => {
        const k = deckIdentityKey(d);
        if (seenE.has(k)) return false;
        seenE.add(k);
        elites.push(d);
        return true;
      };
      // 4 Mono
      let cMono = 0;
      for (const r of ranked) if (cMono < 4 && distinctLandCount(r.deck.lands) === 1 && addE(r.deck)) cMono++;
      // 4 3+1 distinct partners
      const seen31 = new Set();
      let c31 = 0;
      for (const r of ranked) {
        if (c31 >= 4) break;
        if (distinctLandCount(r.deck.lands) !== 2) continue;
        if (r.deck.lands.filter((x) => x === L).length !== 3) continue;
        const pk = partnerKeyFor(r.deck.lands, L);
        if (seen31.has(pk)) continue;
        if (addE(r.deck)) { seen31.add(pk); c31++; }
      }
      // 4 2+2 distinct partners
      const seen22 = new Set();
      let c22 = 0;
      for (const r of ranked) {
        if (c22 >= 4) break;
        if (distinctLandCount(r.deck.lands) !== 2) continue;
        if (r.deck.lands.filter((x) => x === L).length !== 2) continue;
        const pk = partnerKeyFor(r.deck.lands, L);
        if (seen22.has(pk)) continue;
        if (addE(r.deck)) { seen22.add(pk); c22++; }
      }
      // 2 Tri-land
      let cTri = 0;
      for (const r of ranked) if (cTri < 2 && distinctLandCount(r.deck.lands) >= 3 && addE(r.deck)) cTri++;
      for (const r of ranked) if (elites.length < 14) addE(r.deck);

      const bred = await pool.run(0, {
        job: 'land_seed_variants',
        targetLand: L,
        count: opts.focusPop,
        seed: opts.seed + 9700000 + gen * 7717,
        elites,
        preferredHeroes,
        cardPower: focusCardPower,
        pairSynergies: focusPairSynergies,
        heroCardSynergies: focusHeroCardSynergies,
        comboPackages: focusComboPackages,
      });
      population = bred.decks;
    }
  }

  // --- Phase 2B: 1.5-ply Planner Tournament (top 8 finalists x 64g vs 8 Meta Bosses) ---
  const bench8 = metaBenchmarks.slice(0, 8);
  const finalists = [];
  const seenF = new Set();
  const addF = (r) => {
    const k = deckIdentityKey(r.deck);
    if (seenF.has(k)) return false;
    seenF.add(k);
    finalists.push(r.deck);
    return true;
  };
  let fm = 0;
  for (const r of finalRanked) if (fm < 2 && distinctLandCount(r.deck.lands) === 1 && addF(r)) fm++;
  const seenSplits = new Set();
  for (const r of finalRanked) {
    if (finalists.length >= 8) break;
    if (distinctLandCount(r.deck.lands) < 2) continue;
    const sk = [...r.deck.lands].sort().join(',');
    if (seenSplits.has(sk)) continue;
    if (addF(r)) seenSplits.add(sk);
  }
  for (const r of finalRanked) if (finalists.length < 8) addF(r);

  const evalOnBench8 = async (deck, seedOff, idx) => {
    const gRes = await pool.run(idx % opts.workers, {
      job: 'koth_gauntlet',
      king: deck,
      opponents: bench8,
      pairsPerOpponent: 4,
      seedOffset: seedOff,
      usePlanner: true,
    });
    let w = 0; let l = 0; let d = 0; let turns = 0; let games = 0;
    for (const r of gRes.results) {
      w += r.winsKing; l += r.winsOpp; d += r.draws;
      turns += r.avgTurns * r.games; games += r.games;
    }
    totalAllGames += gRes.gamesPlayed;
    return {
      deck,
      wins: w, losses: l, draws: d, games,
      metaWinRate: games > 0 ? round2((w / games) * 100) : 0,
      avgTurns: games > 0 ? round2(turns / games) : 0,
      gauntlet: gRes.results,
      landCards: landCardCount(deck.cards, cardMeta, L),
      distinctLands: distinctLandCount(deck.lands),
      partnerKey: partnerKeyFor(deck.lands, L),
      landsKey: [...deck.lands].sort().join(','),
    };
  };

  console.log(`\n[bot:train] === PHASE 2B: 1.5-PLY PLANNER VERIFICATION (${finalists.length} finalists x 64g) ===`);
  const verified = await Promise.all(finalists.map((d, i) => evalOnBench8(d, opts.seed + 9800000 + i * 10007, i)));
  verified.sort((a, b) => b.metaWinRate - a.metaWinRate || b.wins - a.wins);
  for (const v of verified) {
    console.log(
      `[bot:train]   ${v.metaWinRate}% (${v.wins}-${v.losses}${v.draws ? `-${v.draws}` : ''}) | ${heroNames.get(v.deck.heroId) ?? v.deck.heroId} [${v.deck.lands.join('/')}] (L=${v.landCards}/40)`,
    );
  }

  let bestMono = verified.find((v) => v.distinctLands === 1);
  const hybs = verified.filter((v) => v.distinctLands >= 2);
  let bestHybrid1 = hybs[0];
  let bestHybrid2 = hybs.find((v) => v !== bestHybrid1 && v.partnerKey !== bestHybrid1?.partnerKey) ?? hybs.find((v) => v !== bestHybrid1);

  // --- Phase 2C: Surgical Polish on bestMono & bestHybrid1 ---
  const polishOne = async (label, entry, seedBase) => {
    if (!entry || opts.focusPolishRounds <= 0) return entry;
    console.log(`\n[bot:train] === PHASE 2C: SURGICAL POLISH [${label}] ${heroNames.get(entry.deck.heroId) ?? entry.deck.heroId} [${entry.deck.lands.join('/')}] (${entry.wins}/${entry.games}) ===`);
    let cur = entry;
    for (let r = 1; r <= opts.focusPolishRounds; r++) {
      let cands = (await pool.run(0, {
        job: 'land_seed_variants',
        targetLand: L,
        count: 28,
        seed: seedBase + r * 31337,
        elites: [cur.deck],
        preferredHeroes: [cur.deck.heroId, ...preferredHeroes.slice(0, 6)],
        cardPower: focusCardPower,
        pairSynergies: focusPairSynergies,
        heroCardSynergies: focusHeroCardSynergies,
        comboPackages: focusComboPackages,
      })).decks.filter((d) => [...d.lands].sort().join(',') === cur.landsKey);
      if (cands.length === 0) break;

      let topRanked = [];
      for (let g = 1; g <= 3; g++) {
        const wc = Math.min(opts.workers, cands.length);
        const bk = Array.from({ length: wc }, () => []);
        for (let i = 0; i < cands.length; i++) {
          bk[i % wc].push({ idx: i, vsKingPairs: 3, vsFieldPairs: 8, seed: ((seedBase + r * 10000 + g * 1000 + i * 37) >>> 0) || 1 });
        }
        const ev = await Promise.all(bk.map((tasks, w) => pool.run(w, {
          job: 'koth_eval',
          challengers: cands,
          king: metaBenchmarks[0].deck,
          hallOfFame: metaBenchmarks.slice(1).map((b) => b.deck),
          tasks,
        })));
        const ag = cands.map(() => [0, 0, 0, 0, 0]);
        for (const x of ev) {
          totalAllGames += x.gamesPlayed;
          for (let i = 0; i < x.stats.length; i++) for (let j = 0; j < 5; j++) ag[i][j] += x.stats[i][j];
        }
        topRanked = cands
          .map((deck, i) => {
            const [wk, gk, wf, gf] = ag[i];
            return { deck, fit: 0.25 * smoothedWr(wk, gk, 6) + 0.75 * smoothedWr(wf, gf, 6) };
          })
          .sort((a, b) => b.fit - a.fit);
        if (g < 3) {
          const el = topRanked.slice(0, 5).map((x) => x.deck);
          cands = (await pool.run(0, {
            job: 'land_seed_variants',
            targetLand: L,
            count: 28,
            seed: seedBase + r * 31337 + g * 919,
            elites: el,
            preferredHeroes: [cur.deck.heroId, ...preferredHeroes.slice(0, 6)],
            cardPower: focusCardPower,
            pairSynergies: focusPairSynergies,
            heroCardSynergies: focusHeroCardSynergies,
            comboPackages: focusComboPackages,
          })).decks.filter((d) => [...d.lands].sort().join(',') === cur.landsKey);
          if (cands.length === 0) break;
        }
      }

      const curKey = deckIdentityKey(cur.deck);
      const top2 = topRanked.map((x) => x.deck).filter((d) => deckIdentityKey(d) !== curKey).slice(0, 2);
      if (top2.length === 0) continue;
      // Same-seed 64g planner check against exact same bench8!
      const tested = await Promise.all(top2.map((d, idx) => evalOnBench8(d, opts.seed + 9950000 + seedBase % 10000, idx)));
      const bestCand = tested.sort((a, b) => b.wins - a.wins)[0];
      if (bestCand && bestCand.wins > cur.wins) {
        const diff = deckCardDiff(cur.deck.cards, bestCand.deck.cards, cardMeta.names).text;
        console.log(`[bot:train]   ⬆️ POLISH R${r} [${label}]: ${cur.wins}/64 -> ${bestCand.wins}/64 (${bestCand.metaWinRate}%) | ${diff}`);
        cur = bestCand;
      } else {
        console.log(`[bot:train]   held R${r} [${label}]: best cand ${bestCand?.wins ?? 0}/64 vs cur ${cur.wins}/64`);
      }
    }
    return cur;
  };

  // Re-evaluate bestMono and bestHybrid1 on the exact same polish seed first for apples-to-apples comparisons.
  if (bestMono) bestMono = await evalOnBench8(bestMono.deck, opts.seed + 9950000 + 1111, 0);
  if (bestHybrid1) bestHybrid1 = await evalOnBench8(bestHybrid1.deck, opts.seed + 9950000 + 2222, 1);
  bestMono = await polishOne('Mono', bestMono, opts.seed + 1111);
  bestHybrid1 = await polishOne('Hybrid', bestHybrid1, opts.seed + 2222);

  // --- Phase 3: Final Authoritative 1.5-ply Planner Benchmarks ---
  const finalPicked = [];
  if (bestMono) finalPicked.push({ slot: 'mono', slotRu: 'Моно', ...bestMono });
  if (bestHybrid1) finalPicked.push({ slot: 'hybrid_1', slotRu: 'Гибрид', ...bestHybrid1 });
  if (bestHybrid2) finalPicked.push({ slot: 'hybrid_2', slotRu: 'Альт-комбо', ...bestHybrid2 });
  finalPicked.sort((a, b) => b.metaWinRate - a.metaWinRate || b.wins - a.wins);

  const overallChamp = finalPicked[0];
  let vsKingH2H = null;
  if (overallChamp && kothJson?.currentKing) {
    vsKingH2H = await runTitleMatch(pool, opts.workers, overallChamp.deck, toSpec(kothJson.currentKing), 20, opts.seed + 10100000, true);
    totalAllGames += vsKingH2H.gamesPlayed;
  }
  let vsPrevCornH2H = null;
  if (overallChamp && prevBestLandDeck && deckIdentityKey(overallChamp.deck) !== deckIdentityKey(prevBestLandDeck)) {
    vsPrevCornH2H = await runTitleMatch(pool, opts.workers, overallChamp.deck, prevBestLandDeck, 20, opts.seed + 10200000, true);
    totalAllGames += vsPrevCornH2H.gamesPlayed;
  }

  const runFull15Gauntlet = async (deck) => {
    const wc = Math.min(opts.workers, globalGauntletOpps.length);
    const bk = Array.from({ length: wc }, () => []);
    for (let i = 0; i < globalGauntletOpps.length; i++) bk[i % wc].push(globalGauntletOpps[i]);
    const gRes = await Promise.all(
      bk.map((opps, w) =>
        pool.run(w, {
          job: 'koth_gauntlet',
          king: deck,
          opponents: opps,
          pairsPerOpponent: 6,
          seedOffset: opts.seed + 10500000 + w * 50021,
          usePlanner: true,
        }),
      ),
    );
    const results = [];
    for (const r of gRes) {
      totalAllGames += r.gamesPlayed;
      results.push(...r.results);
    }
    return { results, stats: summarizeGauntlet(results) };
  };

  console.log(`\n[bot:train] === PHASE 3: FINAL AUTHORITATIVE BENCHMARKS (1.5-ply planner) ===`);
  const champGauntlet = overallChamp ? await runFull15Gauntlet(overallChamp.deck) : null;
  const monoGauntlet = bestMono && overallChamp && deckIdentityKey(bestMono.deck) !== deckIdentityKey(overallChamp.deck)
    ? await runFull15Gauntlet(bestMono.deck)
    : champGauntlet;

  if (overallChamp) {
    console.log(`  #1 Overdrive ${LAND_NAMES_RU[L]}: ${heroNames.get(overallChamp.deck.heroId) ?? overallChamp.deck.heroId} [${overallChamp.deck.lands.join('/')}] (L=${overallChamp.landCards}/40)`);
    if (vsKingH2H) console.log(`  vs King Рекардо (40g): ${vsKingH2H.winsChallenger}-${vsKingH2H.winsKing}${vsKingH2H.draws ? `-${vsKingH2H.draws}` : ''} (${round2((vsKingH2H.winsChallenger / vsKingH2H.gamesPlayed) * 100)}%)`);
    if (vsPrevCornH2H) console.log(`  vs Prev Best ${L} (40g): ${vsPrevCornH2H.winsChallenger}-${vsPrevCornH2H.winsKing}${vsPrevCornH2H.draws ? `-${vsPrevCornH2H.draws}` : ''} (${round2((vsPrevCornH2H.winsChallenger / vsPrevCornH2H.gamesPlayed) * 100)}%)`);
    if (champGauntlet) console.log(`  Champ 15-Boss Gauntlet: ${champGauntlet.stats.wins}-${champGauntlet.stats.losses}${champGauntlet.stats.draws ? `-${champGauntlet.stats.draws}` : ''} (${champGauntlet.stats.winRate}%)`);
    if (monoGauntlet && monoGauntlet !== champGauntlet) console.log(`  Mono  15-Boss Gauntlet: ${monoGauntlet.stats.wins}-${monoGauntlet.stats.losses}${monoGauntlet.stats.draws ? `-${monoGauntlet.stats.draws}` : ''} (${monoGauntlet.stats.winRate}%)`);
  }

  const outReport = {
    generatedAt: new Date().toISOString(),
    targetLand: L,
    nameRu: LAND_NAMES_RU[L],
    totalGamesPlayed: totalAllGames,
    phase1Games: p1Games,
    phase1Errors: p1Errors,
    elapsedSeconds: round2((performance.now() - tStart) / 1000),
    coverage: { observed: coveredTarget, total: targetCardIds.size, percent: round2((coveredTarget / Math.max(1, targetCardIds.size)) * 100) },
    topCards: landCardRankings.slice(0, 30),
    bottomCards: landCardRankings.slice(-10),
    topHeroes: heroRankings.slice(0, 15),
    topSplits: splitRankings.slice(0, 12),
    topPairs: pairEntries.slice(0, 25),
    topTriples: tripleEntries.slice(0, 20),
    topLoops: loopEntries.slice(0, 20),
    benchmarks: {
      vsKingH2H,
      vsPrevLandH2H: vsPrevCornH2H,
      champGauntlet15: champGauntlet ? { ...champGauntlet.stats, details: champGauntlet.results } : null,
      monoGauntlet15: monoGauntlet && monoGauntlet !== champGauntlet ? { ...monoGauntlet.stats, details: monoGauntlet.results } : null,
    },
    topDecks: finalPicked.map((p) => ({
      slot: p.slot,
      slotRu: p.slotRu,
      heroId: p.deck.heroId,
      heroName: heroNames.get(p.deck.heroId) ?? p.deck.heroId,
      lands: p.deck.lands,
      archetype: p.deck.archetype,
      landCards: p.landCards,
      wins: p.wins,
      losses: p.losses,
      draws: p.draws,
      games: p.games,
      metaWinRate: p.metaWinRate,
      avgTurns: p.avgTurns,
      copies: copyBreakdown(p.deck.cards),
      cards: p.deck.cards,
      gauntlet: p.gauntlet,
    })),
  };

  if (!opts.dryRun) {
    fs.writeFileSync(outPath, JSON.stringify(outReport, null, 2) + '\n', 'utf8');
    console.log(`[bot:train] wrote ${outPath}`);

    // Update byLand[L] in tools/top-decks-by-land.json if improved.
    if (topByLandJson?.byLand?.[L]) {
      const prevDecks = topByLandJson.byLand[L].decks ?? [];
      const prevTop = Math.max(0, ...prevDecks.map((d) => d.metaWinRate ?? 0));
      const newTop = Math.max(0, ...outReport.topDecks.map((d) => d.metaWinRate ?? 0));
      if (newTop >= prevTop) {
        topByLandJson.byLand[L] = { land: L, nameRu: LAND_NAMES_RU[L], decks: outReport.topDecks };
        topByLandJson.generatedAt = new Date().toISOString();
        fs.writeFileSync(opts.landOut, JSON.stringify(topByLandJson, null, 2) + '\n', 'utf8');
        console.log(`[bot:train] UPDATED ${opts.landOut} byLand.${L} (${prevTop}% -> ${newTop}%)`);
      }
    }
  }
  return outReport;
}

function describeSplitRu(lands) {
  const counts = new Map();
  for (const l of lands) counts.set(l, (counts.get(l) ?? 0) + 1);
  const vals = [...counts.values()].sort((a, b) => b - a);
  if (vals.length === 1) return 'Моно';
  if (vals.length === 2) return `${vals[0]}+${vals[1]}`;
  return `${vals.length}-земли`;
}

function cardDiffCount(aCards, bCards) {
  const ca = new Map();
  const cb = new Map();
  for (const id of aCards) ca.set(id, (ca.get(id) ?? 0) + 1);
  for (const id of bCards) cb.set(id, (cb.get(id) ?? 0) + 1);
  let diff = 0;
  for (const id of new Set([...ca.keys(), ...cb.keys()])) {
    diff += Math.abs((ca.get(id) ?? 0) - (cb.get(id) ?? 0));
  }
  return Math.floor(diff / 2);
}

async function runAllLandsOverdrive(pool, opts, heroNames, cardMeta) {
  const tStart = performance.now();
  const kothJson = fs.existsSync(opts.kothOut) ? JSON.parse(fs.readFileSync(opts.kothOut, 'utf8')) : null;
  const evoJson = fs.existsSync(opts.evolveOut) ? JSON.parse(fs.readFileSync(opts.evolveOut, 'utf8')) : null;
  const topByLandJson = fs.existsSync(opts.landOut) ? JSON.parse(fs.readFileSync(opts.landOut, 'utf8')) : null;

  const toSpec = (d) => ({
    heroId: d.heroId,
    lands: [...d.lands],
    cards: [...d.cards],
    archetype: d.archetype ?? 'mix',
  });

  // Load or initialize Stage-1 checkpoint (only when --resume is explicitly passed).
  let stage1 = {};
  if (opts.resume && fs.existsSync(opts.stage1Checkpoint)) {
    try {
      stage1 = JSON.parse(fs.readFileSync(opts.stage1Checkpoint, 'utf8'));
      console.log(`[bot:train] RESUMED Stage-1 checkpoint with lands: ${Object.keys(stage1).join(', ')}`);
    } catch {
      stage1 = {};
    }
  }

  let totalAllGames = 0;
  const stage1Anomalies = [];

  console.log(
    `[bot:train] === ALL-LANDS OVERDRIVE (Stage1: 7 x ${opts.stage1Games} intra-land | Stage2: 7 x ${opts.stage2Gens}x${opts.stage2Pop} merged + unbucketed Top-3 + Cross-Land Showdown) ===`,
  );

  // --- STAGE 1: Pure Intra-Land Self-Play across all 7 lands ---
  for (let lIdx = 0; lIdx < ALL_PHYSICAL_LANDS.length; lIdx++) {
    const L = ALL_PHYSICAL_LANDS[lIdx];
    if (stage1[L]) {
      totalAllGames += stage1[L].gamesPlayed ?? 0;
      console.log(`[bot:train] [Stage1 ${lIdx + 1}/7] ${LAND_NAMES_RU[L]} (${L}) loaded from checkpoint (${stage1[L].gamesPlayed}g)`);
      continue;
    }

    const tLand = performance.now();
    console.log(`\n[bot:train] [Stage1 ${lIdx + 1}/7] ${LAND_NAMES_RU[L]} (${L}) — ${opts.stage1Games} pure [L×4 vs L×4] games...`);
    const workerCount = Math.min(opts.workers, opts.stage1Games);
    const perWorker = Math.floor(opts.stage1Games / workerCount);
    const rem = opts.stage1Games % workerCount;
    const progress = new Array(workerCount).fill(0);
    let lastLog = performance.now();

    const statsRes = await Promise.all(
      Array.from({ length: workerCount }, (_, w) => {
        const count = perWorker + (w < rem ? 1 : 0);
        return pool.run(
          w,
          {
            job: 'land_focus_stats',
            targetLand: L,
            mode: 'intra_land',
            count,
            seedOffset: opts.seed + 12000000 + lIdx * 1000003 + w * 100003,
            metaBosses: [],
          },
          (done) => {
            progress[w] = done;
            const now = performance.now();
            if (now - lastLog >= 30000) {
              lastLog = now;
              const sum = progress.reduce((a, b) => a + b, 0);
              const el = (now - tLand) / 1000;
              const gps = sum / Math.max(0.1, el);
              console.log(`[bot:train]   s1-${L}: ${sum}/${opts.stage1Games} (${((sum / opts.stage1Games) * 100).toFixed(1)}%) | ${gps.toFixed(1)} g/s`);
            }
          },
        );
      }),
    );

    const mPlayed = new Map();
    const mBoard = new Map();
    const mPairs = new Map();
    const mTriples = new Map();
    const mLoops = new Map();
    const mHero = new Map();
    const mHeroCard = new Map();
    let games = 0;
    let errors = 0;
    for (const r of statsRes) {
      mergeCounterRecord(mPlayed, r.cardPlayed);
      mergeCounterRecord(mBoard, r.cardBoard);
      mergeCounterRecord(mPairs, r.pairs);
      mergeCounterRecord(mTriples, r.triples);
      mergeLoopRecord(mLoops, r.loopSets);
      mergeCounterRecord(mHero, r.heroStats);
      mergeCounterRecord(mHeroCard, r.heroCard);
      games += r.gamesPlayed;
      errors += r.errors;
    }
    totalAllGames += games;

    const targetIds = new Set();
    for (const [cid, lt] of cardMeta.lands.entries()) if (lt === L) targetIds.add(cid);
    let observed = 0;
    for (const cid of targetIds) if (mPlayed.has(cid)) observed++;

    const cardPlayValue = {};
    const boardThreat = {};
    const cardPower = {};
    const landCardRankings = [];
    for (const [cid, [w, g]] of mPlayed.entries()) {
      const wr = smoothedWr(w, g, 25);
      const pv = round2(clamp((wr - 0.5) * 48, -10, 14));
      cardPlayValue[cid] = pv;
      const b = mBoard.get(cid);
      const bt = b ? round2(clamp((smoothedWr(b[0], b[1], 25) - 0.5) * 56, 0, 16)) : 0;
      if (b && bt >= 0.5) boardThreat[cid] = bt;
      cardPower[cid] = round2(pv + 0.7 * bt);
      if (targetIds.has(cid)) {
        const rawWr = round2((w / Math.max(1, g)) * 100);
        landCardRankings.push({ id: cid, name: cardMeta.names.get(cid) ?? cid, wins: w, games: g, winRate: rawWr, power: cardPower[cid] });
        if (g >= 150 && rawWr >= 68) {
          stage1Anomalies.push({ land: L, kind: 'card', id: cid, name: cardMeta.names.get(cid) ?? cid, winRate: rawWr, games: g });
        }
      }
    }
    landCardRankings.sort((a, b) => b.power - a.power || b.winRate - a.winRate);

    const heroRankings = [...mHero.entries()]
      .map(([hid, [w, g]]) => {
        const rawWr = round2((w / Math.max(1, g)) * 100);
        if (g >= 150 && rawWr >= 64) {
          stage1Anomalies.push({ land: L, kind: 'hero', id: hid, name: heroNames.get(hid) ?? hid, winRate: rawWr, games: g });
        }
        return { heroId: hid, heroName: heroNames.get(hid) ?? hid, wins: w, games: g, winRate: rawWr, smoothed: round2(smoothedWr(w, g, 40) * 100) };
      })
      .sort((a, b) => b.smoothed - a.smoothed);

    const pairEntries = [...mPairs.entries()]
      .filter(([, [, g]]) => g >= 20)
      .map(([key, [w, g]]) => {
        const [a, b] = key.split('|');
        const wa = mPlayed.get(a);
        const wb = mPlayed.get(b);
        const exp = ((wa ? smoothedWr(wa[0], wa[1], 25) : 0.5) + (wb ? smoothedWr(wb[0], wb[1], 25) : 0.5)) / 2;
        const wr = w / g;
        return { key, ids: [a, b], names: [cardMeta.names.get(a) ?? a, cardMeta.names.get(b) ?? b], wins: w, games: g, winRate: round2(wr * 100), lift: round2((wr - exp) * 100), val: round2(clamp((wr - exp) * 28, -4, 8)) };
      })
      .filter((e) => e.lift > 2)
      .sort((a, b) => b.lift * Math.log(b.games) - a.lift * Math.log(a.games));

    const tripleEntries = [...mTriples.entries()]
      .filter(([, [, g]]) => g >= 10)
      .map(([key, [w, g]]) => {
        const ids = key.split('|');
        const wr = w / g;
        const avg = ids.reduce((s, id) => {
          const x = mPlayed.get(id);
          return s + (x ? smoothedWr(x[0], x[1], 25) : 0.5);
        }, 0) / ids.length;
        return { key, ids, names: ids.map((id) => cardMeta.names.get(id) ?? id), wins: w, games: g, winRate: round2(wr * 100), lift: round2((wr - avg) * 100) };
      })
      .filter((e) => e.lift > 3)
      .sort((a, b) => b.lift * Math.log(b.games) - a.lift * Math.log(a.games));

    const loopEntries = [...mLoops.entries()]
      .filter(([, [, g]]) => g >= 8)
      .map(([key, [w, g, trig]]) => {
        const parts = key.split('|');
        const loopKind = parts[0];
        const ids = parts.slice(1);
        return { loopKind, ids, names: ids.map((id) => cardMeta.names.get(id) ?? id), wins: w, games: g, triggers: trig, winRate: round2((w / g) * 100) };
      })
      .sort((a, b) => b.winRate * Math.log(b.games + 1) - a.winRate * Math.log(a.games + 1));

    const heroCardSynergies = {};
    for (const [k, [w, g]] of mHeroCard.entries()) {
      if (g < 12) continue;
      const wr = smoothedWr(w, g, 20);
      if (wr > 0.54) heroCardSynergies[k] = round2((wr - 0.5) * 20);
    }

    const sec = (performance.now() - tLand) / 1000;
    console.log(
      `[bot:train]   s1-${L} DONE: ${games}g in ${sec.toFixed(1)}s (${(games / Math.max(0.1, sec)).toFixed(1)} g/s, err=${errors}) | cov=${observed}/${targetIds.size}`,
    );
    console.log(`[bot:train]   Top 5 cards: ${landCardRankings.slice(0, 5).map((c) => `${c.name} (${c.winRate}%)`).join(', ')}`);
    console.log(`[bot:train]   Top 5 heroes: ${heroRankings.slice(0, 5).map((h) => `${h.heroName} (${h.smoothed}%)`).join(', ')}`);

    stage1[L] = {
      land: L,
      gamesPlayed: games,
      errors,
      coverage: { observed, total: targetIds.size },
      cardPower,
      topCards: landCardRankings.slice(0, 20),
      topHeroes: heroRankings.slice(0, 15),
      topPairs: pairEntries.slice(0, 80),
      topTriples: tripleEntries.slice(0, 30),
      topLoops: loopEntries.slice(0, 25),
      heroCardSynergies: Object.fromEntries(Object.entries(heroCardSynergies).sort((a, b) => b[1] - a[1]).slice(0, 80)),
    };

    if (!opts.dryRun) {
      fs.writeFileSync(opts.stage1Checkpoint, JSON.stringify(stage1, null, 2) + '\n', 'utf8');
    }
  }

  console.log('\n[bot:train] === STAGE 1 ANOMALY RADAR ===');
  if (stage1Anomalies.length === 0) {
    console.log('  Clean — no hero >= 64% or card >= 68% outliers detected across 140k+ intra-land games.');
  } else {
    for (const a of stage1Anomalies.slice(0, 20)) {
      console.log(`  ⚠️ [${a.land}] ${a.kind}: ${a.name} (${a.id}) — ${a.winRate}% (${a.games}g)`);
    }
  }

  // --- Merge all 7 Stage-1 profiles into unified cross-land knowledge base ---
  const mergedCardPower = {};
  const rainbowAcc = new Map();
  const mergedPairSynergies = {};
  const mergedHeroCardSynergies = {};
  const mergedComboPackages = [];
  const seenPkgKeys = new Set();
  const pushPkg = (ids) => {
    const k = [...ids].sort().join('|');
    if (ids.length < 2 || seenPkgKeys.has(k)) return;
    seenPkgKeys.add(k);
    mergedComboPackages.push(ids);
  };

  for (const L of ALL_PHYSICAL_LANDS) {
    const s = stage1[L];
    if (!s) continue;
    for (const [cid, pow] of Object.entries(s.cardPower ?? {})) {
      const lt = cardMeta.lands.get(cid);
      if (lt === L) {
        mergedCardPower[cid] = pow;
      } else if (lt === 'rainbow') {
        const cur = rainbowAcc.get(cid) ?? [0, 0];
        cur[0] += pow;
        cur[1] += 1;
        rainbowAcc.set(cid, cur);
      }
    }
    for (const p of s.topPairs ?? []) {
      const prev = mergedPairSynergies[p.key];
      if (prev === undefined || p.val > prev) mergedPairSynergies[p.key] = p.val;
    }
    for (const [hk, val] of Object.entries(s.heroCardSynergies ?? {})) {
      const prev = mergedHeroCardSynergies[hk];
      if (prev === undefined || val > prev) mergedHeroCardSynergies[hk] = val;
    }
    for (const l of s.topLoops ?? []) pushPkg(l.ids);
    for (const t of s.topTriples ?? []) pushPkg(t.ids);
    for (const p of (s.topPairs ?? []).slice(0, 30)) pushPkg(p.ids);
  }
  for (const [cid, [sum, n]] of rainbowAcc.entries()) {
    mergedCardPower[cid] = round2(sum / Math.max(1, n));
  }

  console.log(
    `[bot:train] MERGED CROSS-LAND KB: cards=${Object.keys(mergedCardPower).length} pairs=${Object.keys(mergedPairSynergies).length} heroCards=${Object.keys(mergedHeroCardSynergies).length} combos=${mergedComboPackages.length}`,
  );

  // --- STAGE 2A: Unbucketed Cross-Land Evolution per Land (using merged KB) ---
  const metaBenchmarks = [];
  const seenMeta = new Set();
  const pushBench = (label, d) => {
    if (!d?.heroId || !Array.isArray(d.lands) || !Array.isArray(d.cards) || d.cards.length !== 40) return;
    const deck = toSpec(d);
    const k = deckIdentityKey(deck);
    if (seenMeta.has(k)) return;
    seenMeta.add(k);
    metaBenchmarks.push({ label, deck });
  };
  const humanBench = loadHumanBenchmarkDecks();
  for (const h of humanBench.humanDecks) {
    pushBench(h.label, h.deck);
  }
  if (kothJson?.currentKing) pushBench(`King: ${kothJson.currentKing.heroName} [${kothJson.currentKing.lands.join('/')}]`, kothJson.currentKing);
  if (kothJson?.landChampions?.good) pushBench(`Good: ${kothJson.landChampions.good.heroName} [${kothJson.landChampions.good.lands.join('/')}]`, kothJson.landChampions.good);
  const lavaHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.every((x) => x === 'lava'));
  if (lavaHof) pushBench(`Lava: ${lavaHof.heroName} [${lavaHof.lands.join('/')}]`, lavaHof);
  const sandIceHof = (kothJson?.hallOfFame ?? []).find((d) => d.lands.includes('sand') && d.lands.includes('ice'));
  if (sandIceHof) pushBench(`SandIce: ${sandIceHof.heroName} [${sandIceHof.lands.join('/')}]`, sandIceHof);
  if (kothJson?.landChampions?.blue) pushBench(`Blue: ${kothJson.landChampions.blue.heroName} [${kothJson.landChampions.blue.lands.join('/')}]`, kothJson.landChampions.blue);
  if (kothJson?.landChampions?.corn) pushBench(`Corn: ${kothJson.landChampions.corn.heroName} [${kothJson.landChampions.corn.lands.join('/')}]`, kothJson.landChampions.corn);
  const evoSwamp = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'swamp').length >= 3);
  if (evoSwamp) pushBench(`Swamp: ${evoSwamp.heroName} [${evoSwamp.lands.join('/')}]`, evoSwamp);
  const evoIce = (evoJson?.archetypeChampions ?? []).find((d) => d.lands.filter((x) => x === 'ice').length >= 3);
  if (evoIce) pushBench(`Ice: ${evoIce.heroName} [${evoIce.lands.join('/')}]`, evoIce);
  for (const d of kothJson?.hallOfFame ?? []) {
    if (metaBenchmarks.length >= 12) break;
    pushBench(`HoF: ${d.heroName} [${d.lands.join('/')}]`, d);
  }
  const bossBenchmarks = metaBenchmarks.slice(0, 12);

  console.log(`\n[bot:train] === STAGE 2A: CROSS-LAND EVOLUTION (7 lands x ${opts.stage2Gens} gens x pop=${opts.stage2Pop}, unbucketed Top-3, plannerFinalGens=${opts.plannerFinalGens}) ===`);
  console.log(`[bot:train] Meta + Human benchmarks (${bossBenchmarks.length}): ${bossBenchmarks.map((b) => b.label).join(' | ')}`);

  const byLandResult = {};
  const all21Champs = [];

  for (let lIdx = 0; lIdx < ALL_PHYSICAL_LANDS.length; lIdx++) {
    const L = ALL_PHYSICAL_LANDS[lIdx];
    const tLand = performance.now();
    const prevDecks = (topByLandJson?.byLand?.[L]?.decks ?? []).map(toSpec);
    const preferredHeroes = (stage1[L]?.topHeroes ?? []).slice(0, 14).map((h) => h.heroId);

    console.log(`\n[bot:train] --- [Stage2 ${lIdx + 1}/7] ${LAND_NAMES_RU[L]} (${L}) ---`);
    let population = (await pool.run(0, {
      job: 'land_seed_variants',
      targetLand: L,
      count: opts.stage2Pop,
      seed: opts.seed + 13000000 + lIdx * 100003,
      seedDecks: prevDecks,
      preferredHeroes,
      cardPower: mergedCardPower,
      pairSynergies: mergedPairSynergies,
      heroCardSynergies: mergedHeroCardSynergies,
      comboPackages: mergedComboPackages,
    })).decks;

    let finalRanked = [];
    for (let gen = 1; gen <= opts.stage2Gens; gen++) {
      const tGen = performance.now();
      const usePlannerGen = opts.plannerFinalGens > 0 && gen > opts.stage2Gens - opts.plannerFinalGens;
      const wc = Math.min(opts.workers, population.length);
      const bk = Array.from({ length: wc }, () => []);
      for (let i = 0; i < population.length; i++) {
        bk[i % wc].push({
          idx: i,
          vsKingPairs: usePlannerGen ? 1 : 3,
          vsFieldPairs: usePlannerGen ? 4 : Math.max(11, bossBenchmarks.length - 1),
          seed: ((opts.seed + 13500000 + lIdx * 100000 + gen * 10000 + i * 97) >>> 0) || 1,
        });
      }
      const ev = await Promise.all(
        bk.map((tasks, w) =>
          pool.run(w, {
            job: 'koth_eval',
            challengers: population,
            king: bossBenchmarks[0].deck,
            hallOfFame: bossBenchmarks.slice(1).map((b) => b.deck),
            tasks,
            usePlanner: usePlannerGen,
          }),
        ),
      );
      const ag = population.map(() => [0, 0, 0, 0, 0]);
      let genGames = 0;
      let genErr = 0;
      for (const x of ev) {
        genGames += x.gamesPlayed;
        genErr += x.errors;
        for (let i = 0; i < x.stats.length; i++) for (let j = 0; j < 5; j++) ag[i][j] += x.stats[i][j];
      }
      totalAllGames += genGames;
      const ranked = population
        .map((deck, i) => {
          const [wk, gk, wf, gf, turns] = ag[i];
          const wrK = smoothedWr(wk, gk, 6);
          const wrF = smoothedWr(wf, gf, 6);
          return {
            deck,
            rawWr: (gk + gf) > 0 ? (wk + wf) / (gk + gf) : 0,
            avgTurns: gk > 0 ? round2(turns / gk) : 0,
            fitness: 0.25 * wrK + 0.75 * wrF,
          };
        })
        .sort((a, b) => b.fitness - a.fitness);
      finalRanked = ranked;
      const top = ranked[0];
      console.log(
        `[bot:train]   ${L} g${gen}/${opts.stage2Gens}${usePlannerGen ? ' [planner]' : ''}: ${genGames}g in ${((performance.now() - tGen) / 1000).toFixed(1)}s (err=${genErr}) | top ${(top.rawWr * 100).toFixed(1)}% ${heroNames.get(top.deck.heroId) ?? top.deck.heroId} [${top.deck.lands.join('/')}]`,
      );

      if (gen < opts.stage2Gens) {
        // Keep 12 diverse elites during search so mono, 3+1, 2+2, 3-land all get a fair shot.
        const elites = [];
        const seenE = new Set();
        const addE = (d) => {
          const k = deckIdentityKey(d);
          if (seenE.has(k)) return false;
          seenE.add(k);
          elites.push(d);
          return true;
        };
        let cm = 0;
        for (const r of ranked) if (cm < 2 && distinctLandCount(r.deck.lands) === 1 && addE(r.deck)) cm++;
        const seenP = new Set();
        let ch = 0;
        for (const r of ranked) {
          if (ch >= 6) break;
          if (distinctLandCount(r.deck.lands) < 2) continue;
          const pk = partnerKeyFor(r.deck.lands, L);
          if (seenP.has(pk)) continue;
          if (addE(r.deck)) { seenP.add(pk); ch++; }
        }
        for (const r of ranked) if (elites.length < 12) addE(r.deck);

        population = (await pool.run(0, {
          job: 'land_seed_variants',
          targetLand: L,
          count: opts.stage2Pop,
          seed: opts.seed + 13700000 + lIdx * 50021 + gen * 7717,
          elites,
          preferredHeroes,
          cardPower: mergedCardPower,
          pairSynergies: mergedPairSynergies,
          heroCardSynergies: mergedHeroCardSynergies,
          comboPackages: mergedComboPackages,
        })).decks;
      }
    }

    // Pick top 6 distinct finalists (PURELY by strength — no forced mono/hybrid quotas!).
    const finalists = [];
    const seenF = new Set();
    for (const r of finalRanked) {
      if (finalists.length >= 6) break;
      const k = deckIdentityKey(r.deck);
      if (seenF.has(k)) continue;
      if (finalists.some((f) => f.heroId === r.deck.heroId && [...f.lands].sort().join(',') === [...r.deck.lands].sort().join(',') && cardDiffCount(f.cards, r.deck.cards) < 5)) continue;
      seenF.add(k);
      finalists.push(r.deck);
    }
    for (const r of finalRanked) {
      if (finalists.length >= 6) break;
      const k = deckIdentityKey(r.deck);
      if (!seenF.has(k)) { seenF.add(k); finalists.push(r.deck); }
    }

    // Verify all 6 finalists with real 1.5-ply Planner Gauntlet (4 pairs x all human+meta bosses).
    const verified = await Promise.all(
      finalists.map(async (deck, fi) => {
        const gRes = await pool.run(fi % opts.workers, {
          job: 'koth_gauntlet',
          king: deck,
          opponents: bossBenchmarks,
          pairsPerOpponent: 4,
          seedOffset: opts.seed + 14000000 + lIdx * 100003 + fi * 10007,
          usePlanner: true,
        });
        let w = 0; let l = 0; let d = 0; let turns = 0; let games = 0;
        for (const r of gRes.results) {
          w += r.winsKing; l += r.winsOpp; d += r.draws;
          turns += r.avgTurns * r.games; games += r.games;
        }
        return {
          deck,
          wins: w, losses: l, draws: d, games,
          metaWinRate: games > 0 ? round2((w / games) * 100) : 0,
          avgTurns: games > 0 ? round2(turns / games) : 0,
          gauntlet: gRes.results,
          landCards: landCardCount(deck.cards, cardMeta, L),
          landsKey: [...deck.lands].sort().join(','),
        };
      }),
    );
    for (const v of verified) totalAllGames += v.games;
    verified.sort((a, b) => b.metaWinRate - a.metaWinRate || b.wins - a.wins);

    // Pick Top 3 PURELY by 1.5-ply planner strength (genuinely distinct decks, NO forced group buckets!).
    const picked = [];
    for (const v of verified) {
      if (picked.length >= 3) break;
      const tooSimilar = picked.some(
        (p) => p.deck.heroId === v.deck.heroId && p.landsKey === v.landsKey && cardDiffCount(p.deck.cards, v.deck.cards) < 6,
      );
      if (!tooSimilar) picked.push(v);
    }
    for (const v of verified) {
      if (picked.length >= 3) break;
      if (!picked.includes(v)) picked.push(v);
    }

    const landSec = (performance.now() - tLand) / 1000;
    console.log(`[bot:train]   ${LAND_NAMES_RU[L]} TOP-3 (pure strength, ${landSec.toFixed(1)}s):`);
    const formattedDecks = picked.map((p, rankIdx) => {
      const slotRu = describeSplitRu(p.deck.lands);
      console.log(
        `[bot:train]     #${rankIdx + 1} [${slotRu}] ${p.metaWinRate}% (${p.wins}-${p.losses}${p.draws ? `-${p.draws}` : ''}) | ${heroNames.get(p.deck.heroId) ?? p.deck.heroId} [${p.deck.lands.join('/')}] (L=${p.landCards}/40)`,
      );
      const item = {
        rank: rankIdx + 1,
        land: L,
        slot: `top_${rankIdx + 1}`,
        slotRu,
        heroId: p.deck.heroId,
        heroName: heroNames.get(p.deck.heroId) ?? p.deck.heroId,
        lands: p.deck.lands,
        archetype: p.deck.archetype,
        landCards: p.landCards,
        wins: p.wins,
        losses: p.losses,
        draws: p.draws,
        games: p.games,
        metaWinRate: p.metaWinRate,
        avgTurns: p.avgTurns,
        copies: copyBreakdown(p.deck.cards),
        cards: p.deck.cards,
        gauntlet: p.gauntlet,
      };
      all21Champs.push({ ...item, deck: p.deck });
      return item;
    });

    byLandResult[L] = {
      land: L,
      nameRu: LAND_NAMES_RU[L],
      decks: formattedDecks,
    };
  }

  // --- STAGE 2B: Cross-Land Champions Showdown (21 Champions vs #1 of other 6 lands + King) ---
  console.log('\n[bot:train] === STAGE 2B: CROSS-LAND CHAMPIONS SHOWDOWN (1.5-ply planner, 42g per champion) ===');
  const top1ByLand = {};
  for (const L of ALL_PHYSICAL_LANDS) {
    if (byLandResult[L]?.decks?.[0]) top1ByLand[L] = byLandResult[L].decks[0];
  }
  const kingSpec = kothJson?.currentKing ? toSpec(kothJson.currentKing) : null;

  const showdownResults = await Promise.all(
    all21Champs.map(async (champ, idx) => {
      const opps = [];
      const seenO = new Set([deckIdentityKey(champ.deck)]);
      for (const otherL of ALL_PHYSICAL_LANDS) {
        if (otherL === champ.land) continue;
        const o = top1ByLand[otherL];
        if (!o) continue;
        const os = toSpec(o);
        const k = deckIdentityKey(os);
        if (seenO.has(k)) continue;
        seenO.add(k);
        opps.push({ label: `#1 ${otherL}: ${o.heroName} [${o.lands.join('/')}]`, deck: os });
      }
      if (kingSpec && !seenO.has(deckIdentityKey(kingSpec))) {
        opps.push({ label: `King: ${kothJson.currentKing.heroName} [${kingSpec.lands.join('/')}]`, deck: kingSpec });
      }
      const gRes = await pool.run(idx % opts.workers, {
        job: 'koth_gauntlet',
        king: champ.deck,
        opponents: opps,
        pairsPerOpponent: 3,
        seedOffset: opts.seed + 15000000 + idx * 10007,
        usePlanner: true,
      });
      let w = 0; let l = 0; let d = 0; let g = 0;
      for (const r of gRes.results) { w += r.winsKing; l += r.winsOpp; d += r.draws; g += r.games; }
      return {
        land: champ.land,
        rankInLand: champ.rank,
        slotRu: champ.slotRu,
        heroId: champ.heroId,
        heroName: champ.heroName,
        lands: champ.lands,
        metaWinRate: champ.metaWinRate,
        crossWins: w,
        crossLosses: l,
        crossDraws: d,
        crossGames: g,
        crossWinRate: g > 0 ? round2((w / g) * 100) : 0,
        details: gRes.results,
        deck: champ.deck,
      };
    }),
  );
  for (const r of showdownResults) totalAllGames += r.crossGames;
  showdownResults.sort((a, b) => b.crossWinRate - a.crossWinRate || b.metaWinRate - a.metaWinRate);

  // Attach cross-land stats back onto byLandResult entries.
  for (const r of showdownResults) {
    const entry = byLandResult[r.land]?.decks?.find((d) => d.rank === r.rankInLand);
    if (entry) {
      entry.crossWins = r.crossWins;
      entry.crossLosses = r.crossLosses;
      entry.crossDraws = r.crossDraws;
      entry.crossGames = r.crossGames;
      entry.crossWinRate = r.crossWinRate;
    }
  }

  // Title Match: #1 Overall Cross-Land Champion vs King Рекардо (40 planner games).
  const overallChamp = showdownResults[0];
  let vsKingTitle = null;
  if (overallChamp && kingSpec) {
    vsKingTitle = await runTitleMatch(pool, opts.workers, overallChamp.deck, kingSpec, 20, opts.seed + 16000000, true);
    totalAllGames += vsKingTitle.gamesPlayed;
  }

  // Stage-2 Anomaly Radar.
  const stage2Anomalies = [];
  const heroCounts = new Map();
  for (const c of all21Champs) heroCounts.set(c.heroName, (heroCounts.get(c.heroName) ?? 0) + 1);
  for (const [hn, cnt] of heroCounts.entries()) {
    if (cnt >= 5) stage2Anomalies.push(`Hero "${hn}" dominates ${cnt}/21 slots — audit its mechanics for hidden bugs.`);
  }
  for (const s of showdownResults) {
    if (s.crossWinRate >= 85) stage2Anomalies.push(`Deck ${s.heroName} [${s.lands.join('/')}] (${s.land}) hit ${s.crossWinRate}% cross-land WR — audit for rules exploits.`);
  }

  console.log('\n=== GLOBAL TOP 10 CROSS-LAND CHAMPIONS (1.5-ply planner) ===');
  for (let i = 0; i < Math.min(10, showdownResults.length); i++) {
    const r = showdownResults[i];
    console.log(`  #${i + 1} [${r.land}/${r.slotRu}] cross=${r.crossWinRate}% (${r.crossWins}-${r.crossLosses}) meta=${r.metaWinRate}% | ${r.heroName} [${r.lands.join('/')}]`);
  }
  if (overallChamp && vsKingTitle) {
    console.log(
      `\n  TITLE MATCH #1 Overall (${overallChamp.heroName} [${overallChamp.lands.join('/')}]) vs King Рекардо (40g): ${vsKingTitle.winsChallenger}-${vsKingTitle.winsKing}${vsKingTitle.draws ? `-${vsKingTitle.draws}` : ''} (${round2((vsKingTitle.winsChallenger / vsKingTitle.gamesPlayed) * 100)}%)`,
    );
  }
  if (stage2Anomalies.length > 0) {
    console.log('\n=== STAGE 2 ANOMALY RADAR ===');
    for (const msg of stage2Anomalies) console.log(`  ⚠️ ${msg}`);
  } else {
    console.log('\n=== STAGE 2 ANOMALY RADAR: Clean ===');
  }

  const outReport = {
    generatedAt: new Date().toISOString(),
    totalGamesPlayed: totalAllGames,
    elapsedSeconds: round2((performance.now() - tStart) / 1000),
    stage1GamesPerLand: opts.stage1Games,
    stage2Gens: opts.stage2Gens,
    stage2Pop: opts.stage2Pop,
    stage1Anomalies,
    stage2Anomalies,
    stage1Summary: Object.fromEntries(
      ALL_PHYSICAL_LANDS.map((L) => [L, {
        gamesPlayed: stage1[L]?.gamesPlayed ?? 0,
        coverage: stage1[L]?.coverage ?? null,
        topCards: (stage1[L]?.topCards ?? []).slice(0, 10),
        topHeroes: (stage1[L]?.topHeroes ?? []).slice(0, 6),
        topLoops: (stage1[L]?.topLoops ?? []).slice(0, 6),
        topPairs: (stage1[L]?.topPairs ?? []).slice(0, 8),
      }]),
    ),
    overallTop10: showdownResults.slice(0, 10).map(({ deck: _d, ...rest }) => rest),
    vsKingTitle,
    byLand: byLandResult,
  };

  if (!opts.dryRun) {
    fs.writeFileSync(opts.allLandsOut, JSON.stringify(outReport, null, 2) + '\n', 'utf8');
    console.log(`\n[bot:train] wrote ${opts.allLandsOut}`);

    const updatedTop = {
      generatedAt: new Date().toISOString(),
      totalGamesPlayed: totalAllGames,
      elapsedSeconds: outReport.elapsedSeconds,
      mode: 'all-lands-overdrive-unbucketed',
      benchmarks: metaBenchmarks.map((b) => ({ label: b.label, heroId: b.deck.heroId, lands: b.deck.lands })),
      byLand: byLandResult,
    };
    fs.writeFileSync(opts.landOut, JSON.stringify(updatedTop, null, 2) + '\n', 'utf8');
    console.log(`[bot:train] UPDATED ${opts.landOut}`);
  }
  return outReport;
}

function writeAllOutputs(opts, maps, agg, weights) {
  const pairSynergies = Object.fromEntries(agg.pairEntries.slice(0, 300).map((e) => [e.key, e.val]));
  const heroCardSynergies = Object.fromEntries(agg.heroCardEntries.slice(0, 250).map((e) => [e.key, e.val]));

  if (!opts.dryRun) {
    const comboReport = {
      generatedAt: new Date().toISOString(),
      gamesSimulated: maps.totalGames,
      cardCoverage: {
        observed: maps.cardPlayed.size,
        totalNonCompanion: maps.totalNonCompanion,
        percent: maps.totalNonCompanion > 0 ? round2((maps.cardPlayed.size / maps.totalNonCompanion) * 100) : 0,
      },
      topPairs: agg.pairEntries.slice(0, 100),
      topTriples: agg.tripleEntries.slice(0, 100),
      topQuads: agg.quadEntries.slice(0, 80),
      topQuints: agg.quintEntries.slice(0, 60),
      topLoops: agg.loopEntries.slice(0, 80),
      topHeroCards: agg.heroCardEntries.slice(0, 50),
      landCounters: agg.landCounters,
      landMixMatchups: agg.landMixMatchups,
      archMatchups: agg.archMatchups,
    };
    fs.writeFileSync(opts.comboOut, JSON.stringify(comboReport, null, 2) + '\n', 'utf8');

    const weightsPayload = {
      version: 2,
      generatedAt: new Date().toISOString(),
      gamesSimulated: maps.totalGames,
      evalWeights: weights,
      boardThreat: agg.boardThreat,
      cardPlayValue: agg.cardPlayValue,
      pairSynergies,
      heroCardSynergies,
    };
    const wJson = JSON.stringify(weightsPayload, null, 2) + '\n';
    fs.writeFileSync(opts.out, wJson, 'utf8');

    const smartBytes = writeSmartDeckData(opts.smartOut, {
      gamesSimulated: maps.totalGames,
      cardPlayValue: agg.cardPlayValue,
      boardThreat: agg.boardThreat,
      pairEntries: agg.pairEntries,
      tripleEntries: agg.tripleEntries,
      quadEntries: agg.quadEntries,
      quintEntries: agg.quintEntries,
      loopEntries: agg.loopEntries,
      heroCardEntries: agg.heroCardEntries,
      landCounters: agg.landCounters,
    });
    console.log(
      `[bot:train] saved outputs: weights=${(Buffer.byteLength(wJson) / 1024).toFixed(1)}KB smart=${(smartBytes / 1024).toFixed(1)}KB`,
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.exportSmartOnly) {
    exportSmartFromExisting(opts);
    return;
  }

  const esbuild = loadEsbuild();
  const cardMeta = loadCardMeta();
  const heroNames = loadHeroNames();
  const tmpFile = path.join(os.tmpdir(), `cw-train-worker-${process.pid}-${Date.now()}.cjs`);
  const gamesPerWave = opts.waveGames > 0 ? opts.waveGames : opts.games;

  console.log(
    `[bot:train] waves=${opts.waves} waveGames=${gamesPerWave} total=${opts.waves * gamesPerWave} evolveGens=${opts.evolveGens} kothRounds=${opts.kothRounds} [${opts.kothTitleMode}] spsaIters=${opts.spsaIters} workers=${opts.workers} resume=${opts.resume}`,
  );
  const tBundle = performance.now();
  await esbuild.build({
    entryPoints: [path.resolve(__dirname, 'train-bot-worker.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: tmpFile,
    logLevel: 'silent',
    alias: {
      '@card-wars/domain': path.resolve(ROOT, 'packages/domain/src/index.ts'),
      '@card-wars/domain/deck': path.resolve(ROOT, 'packages/domain/src/deck.ts'),
      '@card-wars/application': path.resolve(ROOT, 'packages/application/src/index.ts'),
      '@card-wars/content': path.resolve(ROOT, 'packages/content/src/index.ts'),
      '@card-wars/protocol': path.resolve(ROOT, 'packages/protocol/src/index.ts'),
    },
  });
  console.log(`[bot:train] bundled worker in ${(performance.now() - tBundle).toFixed(0)}ms`);

  const pool = new WorkerPool(tmpFile, opts.workers);
  try {
    // Load existing seeds
    let evolvedChampions = [];
    let archetypeChampions = [];
    let currentKing = null;
    let initialHof = [];

    if (fs.existsSync(opts.evolveOut)) {
      try {
        const existing = JSON.parse(fs.readFileSync(opts.evolveOut, 'utf8'));
        if (Array.isArray(existing.topDecks)) {
          evolvedChampions = existing.topDecks.map((d) => ({ heroId: d.heroId, lands: d.lands, cards: d.cards, archetype: d.archetype }));
        }
        if (Array.isArray(existing.archetypeChampions)) {
          archetypeChampions = existing.archetypeChampions.map((d) => ({ heroId: d.heroId, lands: d.lands, cards: d.cards, archetype: d.archetype }));
        }
      } catch {
        // ignore invalid file
      }
    }
    if (fs.existsSync(opts.kothOut)) {
      try {
        const ek = JSON.parse(fs.readFileSync(opts.kothOut, 'utf8'));
        if (ek.currentKing?.cards?.length) {
          currentKing = { heroId: ek.currentKing.heroId, lands: ek.currentKing.lands, cards: ek.currentKing.cards, archetype: ek.currentKing.archetype };
        }
        if (Array.isArray(ek.hallOfFame)) {
          initialHof = ek.hallOfFame.map((d) => ({ heroId: d.heroId, lands: d.lands, cards: d.cards, archetype: d.archetype }));
        }
      } catch {
        // ignore invalid file
      }
    }

    // Phase 0: Niche-Preserving Evolution (skip if resuming past wave 0 or running standalone modes)
    if (opts.evolveGens > 0 && !opts.spsaOnly && !opts.kothOnly && !opts.polishKing && !opts.topByLand && !opts.focusLand && !opts.allLandsOverdrive && !(opts.resume && fs.existsSync(opts.checkpoint))) {
      const tEvo = performance.now();
      const seedRes = await pool.run(0, { job: 'seed_population', count: opts.evolvePop, seed: opts.seed + 777 });
      let population = seedRes.decks;
      let finalRanked = [];

      for (let gen = 1; gen <= opts.evolveGens; gen++) {
        const tGen = performance.now();
        const pairs = buildEvolutionPairs(population.length, opts.evolveMatches, opts.seed + gen * 100003);
        const workerCount = Math.min(opts.workers, pairs.length);
        const chunkSize = Math.ceil(pairs.length / workerCount);
        const results = await Promise.all(
          Array.from({ length: workerCount }, (_, w) => {
            const slice = pairs.slice(w * chunkSize, (w + 1) * chunkSize);
            return slice.length > 0 ? pool.run(w, { job: 'evolve_eval', decks: population, pairs: slice }) : null;
          }).filter(Boolean),
        );
        const agg = population.map(() => [0, 0, 0]);
        let genGames = 0;
        let genErrors = 0;
        for (const r of results) {
          genGames += r.gamesPlayed;
          genErrors += r.errors;
          for (let i = 0; i < r.stats.length; i++) {
            agg[i][0] += r.stats[i][0];
            agg[i][1] += r.stats[i][1];
            agg[i][2] += r.stats[i][2];
          }
        }
        const ranked = population
          .map((deck, idx) => {
            const [wins, games, totalTurns] = agg[idx];
            return { deck, wins, games, avgTurns: games > 0 ? round2(totalTurns / games) : 0, rawWr: games > 0 ? wins / games : 0, wr: smoothedWr(wins, games, 8) };
          })
          .sort((a, b) => b.wr - a.wr);

        finalRanked = ranked;
        const top = ranked[0];
        const cb = copyBreakdown(top.deck.cards);
        const genSec = (performance.now() - tGen) / 1000;
        console.log(
          `[bot:train] evo gen ${gen}/${opts.evolveGens}: ${genGames} games in ${genSec.toFixed(1)}s (${(genGames / Math.max(0.01, genSec)).toFixed(1)} g/s, err=${genErrors}) | top ${(top.rawWr * 100).toFixed(1)}% (${top.wins}/${top.games}) ${heroNames.get(top.deck.heroId) ?? top.deck.heroId} [${top.deck.lands.join('/')}] arch=${top.deck.archetype ?? 'mix'} copies=${cb.x1}x1/${cb.x2}x2/${cb.x3}x3`,
        );

        if (gen < opts.evolveGens) {
          const elites = selectNicheElites(ranked, 10);
          const bred = await pool.run(0, { job: 'breed_population', elites, targetSize: opts.evolvePop, seed: opts.seed + gen * 54321 });
          population = bred.decks;
        }
      }

      evolvedChampions = finalRanked.slice(0, 8).map((r) => r.deck);
      const bestByArch = new Map();
      for (const r of finalRanked) {
        const arch = r.deck.archetype ?? 'mix';
        if (!arch.startsWith('official:') && !bestByArch.has(arch)) bestByArch.set(arch, r);
      }
      archetypeChampions = [...bestByArch.values()].map((r) => r.deck);
      if (!currentKing && evolvedChampions[0]) currentKing = evolvedChampions[0];

      if (!opts.dryRun) {
        fs.writeFileSync(opts.evolveOut, JSON.stringify({
          generatedAt: new Date().toISOString(),
          generations: opts.evolveGens,
          population: opts.evolvePop,
          matchesPerDeck: opts.evolveMatches,
          topDecks: finalRanked.slice(0, 8).map((r) => formatDeckEntry(r, heroNames)),
          archetypeChampions: [...bestByArch.values()].map((r) => formatDeckEntry(r, heroNames)),
        }, null, 2) + '\n', 'utf8');
      }
      console.log(`[bot:train] phase 0 done in ${((performance.now() - tEvo) / 1000).toFixed(1)}s`);
    }

    if (opts.kothOnly) {
      if (!currentKing) currentKing = evolvedChampions[0];
      if (!currentKing) throw new Error('No initial King found for --koth-only');
      let comboPackages = [];
      let cardPower = {};
      if (fs.existsSync(opts.comboOut)) {
        const c = JSON.parse(fs.readFileSync(opts.comboOut, 'utf8'));
        comboPackages = [
          ...(c.topLoops ?? []).slice(0, 40).map((x) => x.ids),
          ...(c.topTriples ?? []).slice(0, 60).map((x) => x.ids),
          ...(c.topPairs ?? []).slice(0, 60).map((x) => x.ids),
        ];
      }
      if (fs.existsSync(opts.out)) {
        const w = JSON.parse(fs.readFileSync(opts.out, 'utf8'));
        for (const [id, v] of Object.entries(w.cardPlayValue ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v;
        for (const [id, v] of Object.entries(w.boardThreat ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v * 0.7;
      }
      await runGlobalKoth(pool, opts, heroNames, currentKing, initialHof, comboPackages, cardPower);
      return;
    }

    if (opts.polishKing) {
      if (!fs.existsSync(opts.kothOut)) throw new Error(`Missing ${opts.kothOut} for --polish-king`);
      const kothJson = JSON.parse(fs.readFileSync(opts.kothOut, 'utf8'));
      let comboPackages = [];
      let cardPower = {};
      let pairSynergies = {};
      if (fs.existsSync(opts.comboOut)) {
        const c = JSON.parse(fs.readFileSync(opts.comboOut, 'utf8'));
        comboPackages = [
          ...(c.topLoops ?? []).slice(0, 40).map((x) => x.ids),
          ...(c.topTriples ?? []).slice(0, 60).map((x) => x.ids),
          ...(c.topPairs ?? []).slice(0, 60).map((x) => x.ids),
        ];
      }
      if (fs.existsSync(opts.out)) {
        const w = JSON.parse(fs.readFileSync(opts.out, 'utf8'));
        for (const [id, v] of Object.entries(w.cardPlayValue ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v;
        for (const [id, v] of Object.entries(w.boardThreat ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v * 0.7;
        pairSynergies = w.pairSynergies ?? {};
      }
      await runPolishKing(pool, opts, heroNames, cardMeta, kothJson, cardPower, pairSynergies, comboPackages);
      return;
    }

    if (opts.topByLand) {
      let comboPackages = [];
      let cardPower = {};
      let pairSynergies = {};
      let heroCardSynergies = {};
      if (fs.existsSync(opts.comboOut)) {
        const c = JSON.parse(fs.readFileSync(opts.comboOut, 'utf8'));
        comboPackages = [
          ...(c.topLoops ?? []).slice(0, 40).map((x) => x.ids),
          ...(c.topTriples ?? []).slice(0, 60).map((x) => x.ids),
          ...(c.topPairs ?? []).slice(0, 60).map((x) => x.ids),
        ];
      }
      if (fs.existsSync(opts.out)) {
        const w = JSON.parse(fs.readFileSync(opts.out, 'utf8'));
        for (const [id, v] of Object.entries(w.cardPlayValue ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v;
        for (const [id, v] of Object.entries(w.boardThreat ?? {})) cardPower[id] = (cardPower[id] ?? 0) + v * 0.7;
        pairSynergies = w.pairSynergies ?? {};
        heroCardSynergies = w.heroCardSynergies ?? {};
      }
      await runTopByLand(pool, opts, heroNames, cardMeta, cardPower, pairSynergies, heroCardSynergies, comboPackages);
      return;
    }

    if (opts.focusLand) {
      await runFocusLandOverdrive(pool, opts, heroNames, cardMeta);
      return;
    }

    if (opts.allLandsOverdrive) {
      await runAllLandsOverdrive(pool, opts, heroNames, cardMeta);
      return;
    }

    const humanBench = loadHumanBenchmarkDecks();
    const kothJsonForSpsa = fs.existsSync(opts.kothOut) ? JSON.parse(fs.readFileSync(opts.kothOut, 'utf8')) : null;
    const spsaDecks = buildDiverseSpsaDeckPool(kothJsonForSpsa, humanBench);

    if (opts.spsaOnly) {
      const existingPayload = fs.existsSync(opts.out)
        ? JSON.parse(fs.readFileSync(opts.out, 'utf8'))
        : { version: 2, gamesSimulated: 0, boardThreat: {}, cardPlayValue: {}, pairSynergies: {}, heroCardSynergies: {} };
      const initialWeights = { ...DEFAULT_EVAL_WEIGHTS, ...(existingPayload.evalWeights ?? {}) };
      for (const k of Object.keys(DEFAULT_EVAL_WEIGHTS)) {
        if (typeof initialWeights[k] !== 'number' || !Number.isFinite(initialWeights[k]) || initialWeights[k] < 0) {
          initialWeights[k] = DEFAULT_EVAL_WEIGHTS[k];
        }
      }
      let weights = { ...initialWeights };
      let bestWeights = { ...initialWeights };
      let bestScore = -Infinity;
      let startIter = 0;

      if (opts.resume && fs.existsSync(opts.spsaCheckpoint)) {
        try {
          const ck = JSON.parse(fs.readFileSync(opts.spsaCheckpoint, 'utf8'));
          if (ck.weights && typeof ck.completedIters === 'number') {
            weights = { ...initialWeights, ...ck.weights };
            bestWeights = { ...initialWeights, ...(ck.bestWeights ?? ck.weights) };
            bestScore = typeof ck.bestScore === 'number' ? ck.bestScore : -Infinity;
            startIter = ck.completedIters;
            console.log(`[bot:train] RESUMED SPSA checkpoint: completedIters=${startIter}/${opts.spsaIters}`);
          }
        } catch {
          // start fresh if checkpoint unreadable
        }
      }

      const tSpsa = performance.now();
      const keys = Object.keys(DEFAULT_EVAL_WEIGHTS);
      const useSpall = opts.spsaIters >= 20;
      console.log(
        `[bot:train] === SPSA-ONLY (${opts.spsaIters} iters x ${opts.spsaPairsPerIter} pairs, decks=${spsaDecks.length}, schedule=${useSpall ? 'spall' : 'fast'}, valPairs=${opts.spsaValPairs}) ===`,
      );

      for (let iter = startIter; iter < opts.spsaIters; iter++) {
        const rand = makeRng(opts.seed + 99991 + iter * 1009);
        const decay = useSpall ? 1 / Math.pow(1 + iter * 0.08, 0.602) : 1 / (1 + iter * 0.25);
        const stepScale = (useSpall ? 0.14 : 0.12) * decay;
        const delta = {};
        const wPlus = {};
        const wMinus = {};
        for (const k of keys) {
          const sign = rand() < 0.5 ? 1 : -1;
          delta[k] = sign;
          const baseVal = weights[k];
          wPlus[k] = round2(clamp(baseVal * (1 + sign * stepScale), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          wMinus[k] = round2(clamp(baseVal * (1 - sign * stepScale), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
        }
        const evalRes = await runSpsaMatch(pool, opts.workers, opts.spsaPairsPerIter, opts.seed + 500000 + iter * 10000, wPlus, wMinus, spsaDecks);
        const diff = evalRes.winsA - evalRes.winsB;
        if (diff !== 0) {
          const norm = diff / Math.max(1, evalRes.winsA + evalRes.winsB);
          const lr = (useSpall ? 0.09 : 0.08) * decay * norm;
          for (const k of keys) {
            weights[k] = round2(clamp(weights[k] * (1 + lr * delta[k]), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          }
        }
        console.log(
          `[bot:train] spsa iter ${iter + 1}/${opts.spsaIters}: W+ ${evalRes.winsA} - ${evalRes.winsB} W- (D=${evalRes.draws}, avg=${(evalRes.totalMs / Math.max(1, evalRes.calls)).toFixed(1)}ms/call)`,
        );

        const isCheckpoint = (iter + 1) % 5 === 0 || iter + 1 === opts.spsaIters;
        if (isCheckpoint && !opts.dryRun) {
          fs.writeFileSync(
            opts.spsaCheckpoint,
            JSON.stringify({ completedIters: iter + 1, weights, bestWeights, bestScore, updatedAt: new Date().toISOString() }, null, 2) + '\n',
            'utf8',
          );
        }
        // Periodic snapshot check every 20 iterations for long Spall runs.
        if (useSpall && (iter + 1) % 20 === 0 && iter + 1 < opts.spsaIters) {
          const chk = await runSpsaMatch(pool, opts.workers, Math.min(12, opts.spsaValPairs), opts.seed + 850000 + iter * 101, weights, bestWeights, spsaDecks);
          const margin = chk.winsA - chk.winsB;
          console.log(`[bot:train] spsa checkpoint @${iter + 1}: cand vs best = ${chk.winsA}-${chk.winsB} (D=${chk.draws})`);
          if (margin > 0) {
            bestWeights = { ...weights };
            bestScore = margin;
          }
        }
      }

      // Compare final weights against best periodic candidate, initialWeights, and DEFAULT_EVAL_WEIGHTS.
      let candidate = weights;
      if (bestScore > -Infinity) {
        const cb = await runSpsaMatch(pool, opts.workers, opts.spsaValPairs, opts.seed + 880000, weights, bestWeights, spsaDecks);
        if (cb.winsB > cb.winsA) {
          console.log(`[bot:train] selecting best periodic checkpoint (${cb.winsB}-${cb.winsA} over final)`);
          candidate = bestWeights;
        }
      }
      const valDefault = await runSpsaMatch(pool, opts.workers, opts.spsaValPairs, opts.seed + 900000, candidate, DEFAULT_EVAL_WEIGHTS, spsaDecks);
      const valInit = await runSpsaMatch(pool, opts.workers, opts.spsaValPairs, opts.seed + 950000, candidate, initialWeights, spsaDecks);
      const spsaSec = (performance.now() - tSpsa) / 1000;
      const accepted = valDefault.winsA >= valDefault.winsB && valInit.winsA >= valInit.winsB;
      const finalEvalWeights = accepted ? candidate : initialWeights;
      console.log(
        `[bot:train] final SPSA-ONLY validation: ${accepted ? 'ACCEPTED' : 'REVERTED'} | vsDefault=${valDefault.winsA}-${valDefault.winsB} vsInit=${valInit.winsA}-${valInit.winsB} (${spsaSec.toFixed(1)}s)`,
      );

      if (!opts.dryRun) {
        const nonNegBoardThreat = {};
        for (const [id, v] of Object.entries(existingPayload.boardThreat ?? {})) {
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0.5) nonNegBoardThreat[id] = v;
        }
        const nextPayload = {
          ...existingPayload,
          version: 2,
          generatedAt: new Date().toISOString(),
          evalWeights: finalEvalWeights,
          boardThreat: nonNegBoardThreat,
        };
        fs.writeFileSync(opts.out, JSON.stringify(nextPayload, null, 2) + '\n', 'utf8');
        console.log(`[bot:train] updated evalWeights in ${opts.out}`);
      }
      return;
    }

    // --- Iterative Waves (e.g. 5 x 200,000 = 1,000,000 games) ---
    let maps;
    let weights = { ...DEFAULT_EVAL_WEIGHTS };
    let completedWaves = 0;

    if (opts.resume && fs.existsSync(opts.checkpoint)) {
      const ck = loadCheckpoint(opts.checkpoint);
      maps = { ...ck, totalNonCompanion: cardMeta.total };
      weights = ck.weights;
      completedWaves = ck.completedWaves;
      console.log(`[bot:train] RESUMED from checkpoint: completedWaves=${completedWaves}/${opts.waves} totalGames=${maps.totalGames}`);
    } else {
      maps = {
        cardPlayed: new Map(),
        cardBoard: new Map(),
        pairStats: new Map(),
        tripleStats: new Map(),
        quadStats: new Map(),
        quintStats: new Map(),
        loopStats: new Map(),
        heroCardStats: new Map(),
        cardVsEnemyLandStats: new Map(),
        landMixMatchupStats: new Map(),
        archMatchupStats: new Map(),
        totalGames: 0,
        totalErrors: 0,
        totalNonCompanion: cardMeta.total,
      };
    }

    let lastAgg = computeAggregatedStats(maps, cardMeta, heroNames);
    let comboPackages = buildComboPackagesFromEntries(lastAgg);
    let cardPower = buildPowerMapFromAgg(lastAgg);
    let expandTriples = lastAgg.tripleEntries.slice(0, 120).map((e) => e.key);
    let kothDecks = currentKing ? [currentKing, ...initialHof.filter((d) => deckIdentityKey(d) !== deckIdentityKey(currentKing))] : [];

    for (let wave = completedWaves + 1; wave <= opts.waves; wave++) {
      const tWave = performance.now();
      console.log(`[bot:train] === WAVE ${wave}/${opts.waves} (${gamesPerWave} games, expandTriples=${expandTriples.length}, comboPkgs=${comboPackages.length}) ===`);

      const workerCount = Math.min(opts.workers, gamesPerWave);
      const perWorker = Math.floor(gamesPerWave / workerCount);
      const rem = gamesPerWave % workerCount;
      const workerProgress = new Array(workerCount).fill(0);
      let lastLogAt = performance.now();

      const statsResults = await Promise.all(
        Array.from({ length: workerCount }, (_, w) => {
          const count = perWorker + (w < rem ? 1 : 0);
          return pool.run(
            w,
            {
              job: 'stats',
              count,
              seedOffset: opts.seed + wave * 1000003 + w * 100003,
              mode: 'fast',
              seedDecks: evolvedChampions.length > 0 ? evolvedChampions : undefined,
              kothDecks: kothDecks.length > 0 ? kothDecks : undefined,
              archetypeChampions: archetypeChampions.length > 0 ? archetypeChampions : undefined,
              humanDecks: humanBench.humanDecks.length > 0 ? humanBench.humanDecks.map((h) => h.deck) : undefined,
              comboPackages,
              cardPower,
              expandTriples,
              runtimeWeights: weights,
            },
            (done) => {
              workerProgress[w] = done;
              const now = performance.now();
              if (now - lastLogAt >= 60000) {
                lastLogAt = now;
                const sum = workerProgress.reduce((a, b) => a + b, 0);
                const elapsed = (now - tWave) / 1000;
                const gps = sum / Math.max(0.1, elapsed);
                const eta = Math.max(0, (gamesPerWave - sum) / Math.max(0.1, gps));
                console.log(`[bot:train] w${wave}/${opts.waves}: ${sum}/${gamesPerWave} (${((sum / gamesPerWave) * 100).toFixed(1)}%) | ${gps.toFixed(1)} g/s | wave ETA ${Math.round(eta / 60)}m ${Math.round(eta % 60)}s`);
              }
            },
          );
        }),
      );

      let waveGames = 0;
      let waveErrors = 0;
      for (const r of statsResults) {
        mergeCounterRecord(maps.cardPlayed, r.cardPlayed);
        mergeCounterRecord(maps.cardBoard, r.cardBoard);
        mergeCounterRecord(maps.pairStats, r.pairs);
        mergeCounterRecord(maps.tripleStats, r.triples);
        mergeCounterRecord(maps.quadStats, r.quads);
        mergeCounterRecord(maps.quintStats, r.quints);
        mergeLoopRecord(maps.loopStats, r.loopSets);
        mergeCounterRecord(maps.heroCardStats, r.heroCard);
        mergeCounterRecord(maps.cardVsEnemyLandStats, r.cardVsEnemyLand);
        mergeCounterRecord(maps.landMixMatchupStats, r.landMixMatchup);
        mergeCounterRecord(maps.archMatchupStats, r.archMatchup);
        waveGames += r.gamesPlayed;
        waveErrors += r.errors;
      }
      maps.totalGames += waveGames;
      maps.totalErrors += waveErrors;

      // Bound main-process map sizes between waves
      pruneCounterMapTop(maps.tripleStats, 250000, 3);
      pruneCounterMapTop(maps.quadStats, 180000, 3);
      pruneCounterMapTop(maps.quintStats, 180000, 3);

      const waveSec = (performance.now() - tWave) / 1000;
      console.log(
        `[bot:train] WAVE ${wave}/${opts.waves} done: ${waveGames} games in ${waveSec.toFixed(1)}s (${(waveGames / Math.max(0.01, waveSec)).toFixed(1)} g/s, err=${waveErrors}) | cumulative=${maps.totalGames} | coverage=${maps.cardPlayed.size}/${cardMeta.total}`,
      );

      lastAgg = computeAggregatedStats(maps, cardMeta, heroNames);
      comboPackages = buildComboPackagesFromEntries(lastAgg);
      cardPower = buildPowerMapFromAgg(lastAgg);
      expandTriples = lastAgg.tripleEntries.slice(0, 120).map((e) => e.key);
      completedWaves = wave;

      if (!opts.dryRun) {
        writeAllOutputs(opts, maps, lastAgg, weights);
        saveCheckpoint(opts.checkpoint, { ...maps, completedWaves, weights });
        console.log(`[bot:train] checkpoint saved: ${opts.checkpoint} (wave ${wave}/${opts.waves})`);
      }
    }

    // --- Post-Waves: Global KOTH (with optional 1.5-ply planner title matches & gauntlet!) ---
    if (opts.kothRounds > 0) {
      const startKing = currentKing ?? evolvedChampions[0];
      if (startKing) {
        const kRes = await runGlobalKoth(pool, opts, heroNames, startKing, initialHof, comboPackages, cardPower);
        currentKing = kRes.currentKing;
        initialHof = kRes.hallOfFame;
      }
    }

    // --- Final Phase: SPSA Weight Calibration ---
    let validationSummary = 'skipped (spsa-iters=0)';
    if (opts.spsaIters > 0) {
      const tSpsa = performance.now();
      const rand = makeRng(opts.seed + 99991);
      const keys = Object.keys(DEFAULT_EVAL_WEIGHTS);
      const useSpall = opts.spsaIters >= 20;
      for (let iter = 0; iter < opts.spsaIters; iter++) {
        const decay = useSpall ? 1 / Math.pow(1 + iter * 0.08, 0.602) : 1 / (1 + iter * 0.25);
        const stepScale = (useSpall ? 0.14 : 0.12) * decay;
        const delta = {};
        const wPlus = {};
        const wMinus = {};
        for (const k of keys) {
          const sign = rand() < 0.5 ? 1 : -1;
          delta[k] = sign;
          const baseVal = weights[k];
          wPlus[k] = round2(clamp(baseVal * (1 + sign * stepScale), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          wMinus[k] = round2(clamp(baseVal * (1 - sign * stepScale), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
        }

        const evalRes = await runSpsaMatch(pool, opts.workers, opts.spsaPairsPerIter, opts.seed + 500000 + iter * 10000, wPlus, wMinus, spsaDecks);
        const diff = evalRes.winsA - evalRes.winsB;
        if (diff !== 0) {
          const norm = diff / Math.max(1, evalRes.winsA + evalRes.winsB);
          const lr = (useSpall ? 0.09 : 0.08) * decay * norm;
          for (const k of keys) {
            weights[k] = round2(clamp(weights[k] * (1 + lr * delta[k]), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          }
        }
        console.log(
          `[bot:train] spsa iter ${iter + 1}/${opts.spsaIters}: W+ ${evalRes.winsA} - ${evalRes.winsB} W- (avg=${(evalRes.totalMs / Math.max(1, evalRes.calls)).toFixed(1)}ms/call)`,
        );
      }
      const valRes = await runSpsaMatch(pool, opts.workers, Math.min(16, opts.spsaValPairs), opts.seed + 900000, weights, DEFAULT_EVAL_WEIGHTS, spsaDecks);
      const spsaSec = (performance.now() - tSpsa) / 1000;
      if (valRes.winsA >= valRes.winsB) {
        validationSummary = `ACCEPTED (${valRes.winsA}-${valRes.winsB}, ${spsaSec.toFixed(1)}s)`;
      } else {
        weights = { ...DEFAULT_EVAL_WEIGHTS };
        validationSummary = `REVERTED (${valRes.winsA}-${valRes.winsB}, ${spsaSec.toFixed(1)}s)`;
      }
      console.log(`[bot:train] final SPSA validation: ${validationSummary}`);
    }

    lastAgg = computeAggregatedStats(maps, cardMeta, heroNames);
    if (!opts.dryRun) {
      writeAllOutputs(opts, maps, lastAgg, weights);
    }

    console.log('\n=== SUMMARY ===');
    console.log(`  totalGames=${maps.totalGames} errors=${maps.totalErrors} coverage=${maps.cardPlayed.size}/${cardMeta.total}`);
    console.log(`  pairs=${lastAgg.pairEntries.length} triples=${lastAgg.tripleEntries.length} quads=${lastAgg.quadEntries.length} quints=${lastAgg.quintEntries.length} loops=${lastAgg.loopEntries.length}`);
    console.log(`  SPSA=${validationSummary}`);
    if (lastAgg.loopEntries.length > 0) {
      console.log('\n=== TOP 10 DETECTED IN-GAME LOOPS ===');
      for (const l of lastAgg.loopEntries.slice(0, 10)) {
        console.log(`  [${l.loopKind}] +${l.lift.toFixed(1)}% lift  ${l.winRate.toFixed(1)}% (${l.wins}/${l.games}, trig=${l.triggers})  ${l.names.join(' + ')}`);
      }
    }
    if (lastAgg.quadEntries.length > 0) {
      console.log('\n=== TOP 5 4-CARD COMBOS ===');
      for (const q of lastAgg.quadEntries.slice(0, 5)) {
        console.log(`  +${q.lift.toFixed(1)}% lift  ${q.winRate.toFixed(1)}% (${q.wins}/${q.games})  ${q.names.join(' + ')}`);
      }
    }
    if (lastAgg.quintEntries.length > 0) {
      console.log('\n=== TOP 5 5-CARD COMBOS ===');
      for (const q of lastAgg.quintEntries.slice(0, 5)) {
        console.log(`  +${q.lift.toFixed(1)}% lift  ${q.winRate.toFixed(1)}% (${q.wins}/${q.games})  ${q.names.join(' + ')}`);
      }
    }
  } finally {
    await pool.terminate();
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('[bot:train] failed:', err);
  process.exit(1);
});
