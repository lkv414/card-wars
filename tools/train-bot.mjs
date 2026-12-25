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
    comboOut: path.resolve(ROOT, 'tools/combo-report.json'),
    smartOut: path.resolve(ROOT, 'apps/client/src/decks/smart-deck-data.json'),
    exportSmartOnly: false,
    spsaIters: 6,
    spsaPairsPerIter: 8,
    workers: Math.max(1, Math.min(os.cpus().length - 1, 10)),
    seed: 42,
    out: path.resolve(ROOT, 'apps/server/src/bot-weights.json'),
    dryRun: false,
  };
  for (const raw of argv) {
    if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--koth-only') args.kothOnly = true;
    else if (raw === '--resume') args.resume = true;
    else if (raw === '--export-smart-only') args.exportSmartOnly = true;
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
    const val = round2(clamp((wr - 0.5) * 65, -10, 16));
    if (Math.abs(val) >= 0.5) boardThreat[id] = val;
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

async function runSpsaMatch(pool, workers, pairsCount, seedOffset, weightsA, weightsB) {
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
  const hallOfFame = initialHof.length > 0 ? [...initialHof] : [initialKing];
  let currentKing = initialKing;
  if (!hallOfFame.some((d) => deckIdentityKey(d) === deckIdentityKey(currentKing))) {
    hallOfFame.unshift(currentKing);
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

    // Phase 0: Niche-Preserving Evolution (skip if resuming past wave 0)
    if (opts.evolveGens > 0 && !(opts.resume && fs.existsSync(opts.checkpoint))) {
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
      for (let iter = 0; iter < opts.spsaIters; iter++) {
        const decay = 1 / (1 + iter * 0.25);
        const stepScale = 0.12 * decay;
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

        const evalRes = await runSpsaMatch(pool, opts.workers, opts.spsaPairsPerIter, opts.seed + 500000 + iter * 10000, wPlus, wMinus);
        const diff = evalRes.winsA - evalRes.winsB;
        if (diff !== 0) {
          const norm = diff / Math.max(1, evalRes.winsA + evalRes.winsB);
          const lr = 0.08 * decay * norm;
          for (const k of keys) {
            weights[k] = round2(clamp(weights[k] * (1 + lr * delta[k]), 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          }
        }
        console.log(
          `[bot:train] spsa iter ${iter + 1}/${opts.spsaIters}: W+ ${evalRes.winsA} - ${evalRes.winsB} W- (avg=${(evalRes.totalMs / Math.max(1, evalRes.calls)).toFixed(1)}ms/call)`,
        );
      }
      const valRes = await runSpsaMatch(pool, opts.workers, 8, opts.seed + 900000, weights, DEFAULT_EVAL_WEIGHTS);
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
