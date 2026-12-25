import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

// Multi-threaded offline self-play trainer, niche-preserving evolutionary deckbuilder,
// King-of-the-Hill (KOTH) boss-challenge tournament, and 2/3-card combo miner.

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
    evolveGens: 6,
    evolvePop: 24,
    evolveMatches: 6,
    evolveOut: path.resolve(ROOT, 'tools/evolved-decks.json'),
    kothRounds: 4,
    kothGens: 5,
    kothPop: 24,
    kothMatches: 8,
    kothTitlePairs: 20,
    kothOut: path.resolve(ROOT, 'tools/koth-champions.json'),
    kothOnly: false,
    comboOut: path.resolve(ROOT, 'tools/combo-report.json'),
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
    else if (raw.startsWith('--games=')) args.games = Math.max(1, Number.parseInt(raw.slice(8), 10) || args.games);
    else if (raw.startsWith('--evolve-gens=')) args.evolveGens = Math.max(0, Number.parseInt(raw.slice(14), 10) || 0);
    else if (raw.startsWith('--evolve-pop=')) args.evolvePop = Math.max(6, Number.parseInt(raw.slice(13), 10) || args.evolvePop);
    else if (raw.startsWith('--evolve-matches=')) args.evolveMatches = Math.max(1, Number.parseInt(raw.slice(17), 10) || args.evolveMatches);
    else if (raw.startsWith('--evolve-out=')) args.evolveOut = path.resolve(ROOT, raw.slice(13));
    else if (raw.startsWith('--koth-rounds=')) args.kothRounds = Math.max(0, Number.parseInt(raw.slice(14), 10) || 0);
    else if (raw.startsWith('--koth-gens=')) args.kothGens = Math.max(1, Number.parseInt(raw.slice(12), 10) || args.kothGens);
    else if (raw.startsWith('--koth-pop=')) args.kothPop = Math.max(6, Number.parseInt(raw.slice(11), 10) || args.kothPop);
    else if (raw.startsWith('--koth-matches=')) args.kothMatches = Math.max(1, Number.parseInt(raw.slice(15), 10) || args.kothMatches);
    else if (raw.startsWith('--koth-title-pairs=')) args.kothTitlePairs = Math.max(1, Number.parseInt(raw.slice(19), 10) || args.kothTitlePairs);
    else if (raw.startsWith('--koth-out=')) args.kothOut = path.resolve(ROOT, raw.slice(11));
    else if (raw.startsWith('--combo-out=')) args.comboOut = path.resolve(ROOT, raw.slice(12));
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
      if (fs.existsSync(candidate)) {
        return require(candidate);
      }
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

function loadComboPackages(comboPath) {
  try {
    if (!fs.existsSync(comboPath)) return [];
    const raw = JSON.parse(fs.readFileSync(comboPath, 'utf8'));
    const out = [];
    if (Array.isArray(raw.topPairs)) {
      for (const p of raw.topPairs.slice(0, 80)) {
        if (Array.isArray(p.ids) && p.ids.length >= 2) out.push(p.ids);
      }
    }
    if (Array.isArray(raw.topTriples)) {
      for (const t of raw.topTriples.slice(0, 80)) {
        if (Array.isArray(t.ids) && t.ids.length >= 3) out.push(t.ids);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function loadCardPower(weightsPath) {
  try {
    if (!fs.existsSync(weightsPath)) return {};
    const raw = JSON.parse(fs.readFileSync(weightsPath, 'utf8'));
    const power = {};
    for (const [id, v] of Object.entries(raw.cardPlayValue ?? {})) {
      power[id] = (power[id] ?? 0) + v;
    }
    for (const [id, v] of Object.entries(raw.boardThreat ?? {})) {
      power[id] = (power[id] ?? 0) + v * 0.7;
    }
    return power;
  } catch {
    return {};
  }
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

  // Top 3 overall elites
  for (const r of ranked) {
    if (picked.length >= 3) break;
    const key = deckIdentityKey(r.deck);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      seenArch.add(r.deck.archetype ?? 'mix');
      picked.push(r.deck);
    }
  }
  // #1 elite from each distinct archetype recipe so non-Lava niches survive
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
  // Fill remaining slots with highest overall ranked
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

async function runTitleMatch(pool, workers, challenger, king, pairsCount, seedOffset) {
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const esbuild = loadEsbuild();
  const cardMeta = loadCardMeta();
  const cardNames = cardMeta.names;
  const cardLands = cardMeta.lands;
  const heroNames = loadHeroNames();
  const tmpFile = path.join(os.tmpdir(), `cw-train-worker-${process.pid}-${Date.now()}.cjs`);

  console.log(
    `[bot:train] evolveGens=${opts.evolveGens} kothRounds=${opts.kothRounds} games=${opts.games} spsaIters=${opts.spsaIters} workers=${opts.workers} seed=${opts.seed}`,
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
    // --- Phase 0: Niche-Preserving Evolutionary Deck Learning ---
    let evolvedChampions = [];
    let archetypeChampions = [];
    let evolvedReport = [];
    if (opts.evolveGens > 0) {
      const tEvo = performance.now();
      const seedRes = await pool.run(0, {
        job: 'seed_population',
        count: opts.evolvePop,
        seed: opts.seed + 777,
      });
      let population = seedRes.decks;
      let finalRanked = [];

      for (let gen = 1; gen <= opts.evolveGens; gen++) {
        const tGen = performance.now();
        const pairs = buildEvolutionPairs(population.length, opts.evolveMatches, opts.seed + gen * 100003);
        const workerCount = Math.min(opts.workers, pairs.length);
        const chunkSize = Math.ceil(pairs.length / workerCount);
        const tasks = [];
        for (let w = 0; w < workerCount; w++) {
          const slice = pairs.slice(w * chunkSize, (w + 1) * chunkSize);
          if (slice.length === 0) continue;
          tasks.push(pool.run(w, { job: 'evolve_eval', decks: population, pairs: slice }));
        }
        const results = await Promise.all(tasks);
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
            return {
              deck,
              wins,
              games,
              avgTurns: games > 0 ? round2(totalTurns / games) : 0,
              rawWr: games > 0 ? wins / games : 0,
              wr: smoothedWr(wins, games, 8),
            };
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
          const bred = await pool.run(0, {
            job: 'breed_population',
            elites,
            targetSize: opts.evolvePop,
            seed: opts.seed + gen * 54321,
          });
          population = bred.decks;
        }
      }

      evolvedChampions = finalRanked.slice(0, 8).map((r) => r.deck);
      evolvedReport = finalRanked.slice(0, 8).map((r) => formatDeckEntry(r, heroNames));

      // Extract #1 champion per distinct archetype recipe
      const bestByArch = new Map();
      for (const r of finalRanked) {
        const arch = r.deck.archetype ?? 'mix';
        if (arch.startsWith('official:')) continue;
        if (!bestByArch.has(arch)) bestByArch.set(arch, r);
      }
      const archReport = [...bestByArch.values()].map((r) => formatDeckEntry(r, heroNames));
      archetypeChampions = [...bestByArch.values()].map((r) => r.deck);

      const evoSec = (performance.now() - tEvo) / 1000;
      console.log(`[bot:train] phase 0 done in ${evoSec.toFixed(1)}s (archetype niches=${archReport.length})`);

      if (!opts.dryRun) {
        const evoJson = JSON.stringify({
          generatedAt: new Date().toISOString(),
          generations: opts.evolveGens,
          population: opts.evolvePop,
          matchesPerDeck: opts.evolveMatches,
          topDecks: evolvedReport,
          archetypeChampions: archReport,
        }, null, 2) + '\n';
        fs.writeFileSync(opts.evolveOut, evoJson, 'utf8');
        console.log(`[bot:train] wrote ${opts.evolveOut}`);
      }
    } else if (fs.existsSync(opts.evolveOut)) {
      const existing = JSON.parse(fs.readFileSync(opts.evolveOut, 'utf8'));
      if (Array.isArray(existing.topDecks)) {
        evolvedChampions = existing.topDecks.map((d) => ({
          heroId: d.heroId,
          lands: d.lands,
          cards: d.cards,
          archetype: d.archetype,
        }));
      }
      if (Array.isArray(existing.archetypeChampions)) {
        archetypeChampions = existing.archetypeChampions.map((d) => ({
          heroId: d.heroId,
          lands: d.lands,
          cards: d.cards,
          archetype: d.archetype,
        }));
      }
      console.log(`[bot:train] loaded ${evolvedChampions.length} evolved decks from ${opts.evolveOut}`);
    }

    // --- Phase 0.5: Global King-of-the-Hill (KOTH) Boss-Challenge Tournament ---
    let currentKing = opts.evolveGens > 0 ? (evolvedChampions[0] ?? null) : null;
    let initialHof = [];
    if (!currentKing && fs.existsSync(opts.kothOut)) {
      try {
        const existingKoth = JSON.parse(fs.readFileSync(opts.kothOut, 'utf8'));
        if (existingKoth.currentKing?.cards?.length) {
          currentKing = {
            heroId: existingKoth.currentKing.heroId,
            lands: existingKoth.currentKing.lands,
            cards: existingKoth.currentKing.cards,
            archetype: existingKoth.currentKing.archetype,
          };
        }
        if (Array.isArray(existingKoth.hallOfFame)) {
          initialHof = existingKoth.hallOfFame.map((d) => ({
            heroId: d.heroId,
            lands: d.lands,
            cards: d.cards,
            archetype: d.archetype,
          }));
        }
        console.log(`[bot:train] loaded reigning King from ${opts.kothOut}: ${heroNames.get(currentKing?.heroId) ?? currentKing?.heroId}`);
      } catch {
        // Ignore parse error, fallback below
      }
    }
    if (!currentKing) currentKing = evolvedChampions[0] ?? null;

    const comboPackages = loadComboPackages(opts.comboOut);
    const cardPower = loadCardPower(opts.out);
    if (comboPackages.length > 0) {
      console.log(`[bot:train] loaded ${comboPackages.length} combo packages + ${Object.keys(cardPower).length} card power priors`);
    }

    let kothDecks = [];
    let kothReport = null;
    if (opts.kothRounds > 0 && currentKing) {
      const tKoth = performance.now();
      const hallOfFame = initialHof.length > 0 ? [...initialHof] : [currentKing];
      if (!hallOfFame.some((d) => deckIdentityKey(d) === deckIdentityKey(currentKing))) {
        hallOfFame.unshift(currentKing);
      }
      const reignHistory = [];
      const landChampions = new Map();
      let defenses = 0;
      let totalKothGames = 0;

      console.log(
        `[bot:train] === PHASE 0.5 GLOBAL KOTH (${opts.kothRounds} rounds x ${opts.kothGens} gens, pop=${opts.kothPop}, title=${opts.kothTitlePairs * 2} games) ===`,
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
              pool.run(w, {
                job: 'koth_eval',
                challengers,
                king: currentKing,
                hallOfFame,
                tasks,
              }),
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
              const fitness = 0.8 * wrK + 0.2 * wrF;
              return {
                deck,
                winsVsKing: wk,
                gamesVsKing: gk,
                rawWrVsKing: gk > 0 ? wk / gk : 0,
                winsVsField: wf,
                gamesVsField: gf,
                avgTurns: gk > 0 ? round2(turns / gk) : 0,
                fitness,
              };
            })
            .sort((a, b) => b.fitness - a.fitness);

          // Track best contender per physical land across all rounds
          for (const r of ranked) {
            const pLand = primaryLandOf(r.deck);
            const prev = landChampions.get(pLand);
            if (!prev || r.fitness > prev.fitness) {
              landChampions.set(pLand, r);
            }
          }

          bestChalRanked = ranked[0];
          const genSec = (performance.now() - tGen) / 1000;
          console.log(
            `[bot:train] koth r${round}/${opts.kothRounds} g${gen}/${opts.kothGens}: ${genGames} games in ${genSec.toFixed(1)}s (${(genGames / Math.max(0.01, genSec)).toFixed(1)} g/s, err=${genErrors}) | best vs King ${(bestChalRanked.rawWrVsKing * 100).toFixed(1)}% (${bestChalRanked.winsVsKing}/${bestChalRanked.gamesVsKing}) ${heroNames.get(bestChalRanked.deck.heroId) ?? bestChalRanked.deck.heroId} [${bestChalRanked.deck.lands.join('/')}] arch=${bestChalRanked.deck.archetype ?? 'mix'}`,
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
        );
        totalKothGames += title.gamesPlayed;
        const chalWon = title.winsChallenger > title.winsKing;
        const entry = {
          round,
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
            `[bot:train] 👑 NEW KING CROWNED (R${round}): ${entry.challengerHero} [${entry.challengerLands.join('/')}] arch=${entry.challengerArchetype} beat ${entry.kingHero} [${entry.kingLands.join('/')}] ${entry.score} (draws=${entry.draws}, avgT=${entry.avgTurns})`,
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
            `[bot:train] 🛡️ KING DEFENDED (R${round}, #${defenses}): ${entry.kingHero} [${entry.kingLands.join('/')}] held off ${entry.challengerHero} [${entry.challengerLands.join('/')}] ${title.winsKing}-${title.winsChallenger} (draws=${entry.draws}, avgT=${entry.avgTurns})`,
          );
        }
      }

      // Final Global Boss Gauntlet (30 mirrored games per opponent across WorkerPool)
      const gauntletOpponents = [];
      const seenOppKeys = new Set([deckIdentityKey(currentKing)]);
      for (let i = 0; i < hallOfFame.length; i++) {
        const d = hallOfFame[i];
        const k = deckIdentityKey(d);
        if (seenOppKeys.has(k)) continue;
        seenOppKeys.add(k);
        gauntletOpponents.push({
          label: `HoF: ${heroNames.get(d.heroId) ?? d.heroId} [${d.lands.join('/')}] (${d.archetype ?? 'mix'})`,
          deck: d,
        });
      }
      for (const [land, champ] of [...landChampions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const k = deckIdentityKey(champ.deck);
        if (seenOppKeys.has(k)) continue;
        seenOppKeys.add(k);
        gauntletOpponents.push({
          label: `Land(${land}): ${heroNames.get(champ.deck.heroId) ?? champ.deck.heroId} [${champ.deck.lands.join('/')}] (${champ.deck.archetype ?? 'mix'})`,
          deck: champ.deck,
        });
      }
      for (const off of loadOfficialDecks()) {
        const k = deckIdentityKey(off.deck);
        if (seenOppKeys.has(k)) continue;
        seenOppKeys.add(k);
        gauntletOpponents.push(off);
      }

      let gauntlet = [];
      if (gauntletOpponents.length > 0 && !opts.dryRun) {
        const pairsPerOpp = 15;
        const workerCount = Math.min(opts.workers, gauntletOpponents.length);
        const buckets = Array.from({ length: workerCount }, () => []);
        for (let i = 0; i < gauntletOpponents.length; i++) {
          buckets[i % workerCount].push(gauntletOpponents[i]);
        }
        const gRes = await Promise.all(
          buckets.map((opps, w) =>
            pool.run(w, {
              job: 'koth_gauntlet',
              king: currentKing,
              opponents: opps,
              pairsPerOpponent: pairsPerOpp,
              seedOffset: opts.seed + 2000000 + w * 50021,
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

      kothDecks = [currentKing, ...hallOfFame.filter((d) => deckIdentityKey(d) !== deckIdentityKey(currentKing))];
      kothReport = {
        generatedAt: new Date().toISOString(),
        rounds: opts.kothRounds,
        gensPerRound: opts.kothGens,
        popSize: opts.kothPop,
        titleGamesPerRound: opts.kothTitlePairs * 2,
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
      console.log(`[bot:train] phase 0.5 GLOBAL KOTH done: ${totalKothGames} games in ${kothSec.toFixed(1)}s (${(totalKothGames / Math.max(0.01, kothSec)).toFixed(1)} games/s)`);

      if (!opts.dryRun) {
        fs.writeFileSync(opts.kothOut, JSON.stringify(kothReport, null, 2) + '\n', 'utf8');
        console.log(`[bot:train] wrote ${opts.kothOut}`);
      }

      if (opts.kothOnly) {
        console.log('\n=== GLOBAL KOTH FINAL KING ===');
        const k = kothReport.currentKing;
        console.log(
          `  👑 ${k.heroName} [${k.lands.join('/')}] arch=${k.archetype} copies=${k.copies.x1}x1/${k.copies.x2}x2/${k.copies.x3}x3 (defenses=${kothReport.defenses})`,
        );
        if (Object.keys(landChampsReport).length > 0) {
          console.log('\n=== BEST CONTENDER PER LAND (VS KING) ===');
          for (const [land, lc] of Object.entries(landChampsReport)) {
            console.log(`  [${land}] ${lc.winRateVsKing.toFixed(1)}% (${lc.winsVsKing}/${lc.gamesVsKing})  ${lc.heroName} [${lc.lands.join('/')}] arch=${lc.archetype} copies=${lc.copies.x1}x1/${lc.copies.x2}x2/${lc.copies.x3}x3`);
          }
        }
        if (gauntlet.length > 0) {
          console.log('\n=== FINAL BOSS GAUNTLET (KING VS FIELD) ===');
          for (const g of gauntlet) {
            console.log(`  ${g.winRate.toFixed(1)}% (${g.winsKing}-${g.winsOpp}, d=${g.draws}, avgT=${g.avgTurns})  vs ${g.label}`);
          }
        }
        console.log('[bot:train] --koth-only complete');
        return;
      }
    }

    if (opts.kothOnly) {
      console.log('[bot:train] --koth-only complete');
      return;
    }

    // --- Phase 1: High-Volume Self-Play Statistics & 2/3-Card Combo Discovery ---
    const tStats = performance.now();
    const workerCount = Math.min(opts.workers, opts.games);
    const perWorker = Math.floor(opts.games / workerCount);
    const rem = opts.games % workerCount;
    const statsTasks = [];
    const workerProgress = new Array(workerCount).fill(0);
    let lastLogAt = performance.now();
    for (let w = 0; w < workerCount; w++) {
      const count = perWorker + (w < rem ? 1 : 0);
      if (count <= 0) continue;
      statsTasks.push(
        pool.run(
          w,
          {
            job: 'stats',
            count,
            seedOffset: opts.seed + w * 100003,
            mode: 'fast',
            seedDecks: evolvedChampions.length > 0 ? evolvedChampions : undefined,
            kothDecks: kothDecks.length > 0 ? kothDecks : undefined,
            archetypeChampions: archetypeChampions.length > 0 ? archetypeChampions : undefined,
          },
          (done) => {
            workerProgress[w] = done;
            const now = performance.now();
            if (now - lastLogAt >= 30000) {
              lastLogAt = now;
              const sum = workerProgress.reduce((a, b) => a + b, 0);
              const elapsed = (now - tStats) / 1000;
              const gps = sum / Math.max(0.1, elapsed);
              const eta = Math.max(0, (opts.games - sum) / Math.max(0.1, gps));
              console.log(
                `[bot:train] phase 1: ${sum}/${opts.games} (${((sum / opts.games) * 100).toFixed(1)}%) | ${gps.toFixed(1)} games/s | ETA ${Math.round(eta / 60)}m ${Math.round(eta % 60)}s`,
              );
            }
          },
        ),
      );
    }

    const statsResults = await Promise.all(statsTasks);
    const cardPlayed = new Map();
    const cardBoard = new Map();
    const pairStats = new Map();
    const tripleStats = new Map();
    const heroCardStats = new Map();
    let totalGames = 0;
    let totalErrors = 0;
    for (const r of statsResults) {
      mergeCounterRecord(cardPlayed, r.cardPlayed);
      mergeCounterRecord(cardBoard, r.cardBoard);
      mergeCounterRecord(pairStats, r.pairs);
      mergeCounterRecord(tripleStats, r.triples);
      mergeCounterRecord(heroCardStats, r.heroCard);
      totalGames += r.gamesPlayed;
      totalErrors += r.errors;
    }

    const statsSec = (performance.now() - tStats) / 1000;
    console.log(
      `[bot:train] phase 1 done: ${totalGames} games in ${statsSec.toFixed(1)}s (${(totalGames / Math.max(0.01, statsSec)).toFixed(1)} games/s, errors=${totalErrors}) | uniqueCards=${cardPlayed.size}/${cardMeta.total}`,
    );

    const minCardGames = totalGames >= 50000 ? 15 : 6;
    const minPairGames = totalGames >= 50000 ? 20 : 8;
    const minHeroCardGames = totalGames >= 50000 ? 15 : 10;
    const minTripleGames = totalGames >= 50000 ? 12 : 4;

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
    const pairSynergies = Object.fromEntries(pairEntries.slice(0, 300).map((e) => [e.key, e.val]));

    const tripleEntries = [];
    for (const [key, [wins, games]] of tripleStats.entries()) {
      if (games < minTripleGames) continue;
      const parts = key.split('|');
      if (parts.length !== 3) continue;
      const wrABC = smoothedWr(wins, games, 16);
      const base = ((playedWr.get(parts[0]) ?? 0.5) + (playedWr.get(parts[1]) ?? 0.5) + (playedWr.get(parts[2]) ?? 0.5)) / 3;
      const lift = wrABC - base;
      if (lift <= 0.025) continue;
      tripleEntries.push({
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
    tripleEntries.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));

    const heroTotals = new Map();
    for (const [key, [wins, games]] of heroCardStats.entries()) {
      const sep = key.indexOf('|');
      if (sep < 0) continue;
      const hId = key.slice(0, sep);
      const prev = heroTotals.get(hId);
      if (prev) {
        prev[0] += wins;
        prev[1] += games;
      } else {
        heroTotals.set(hId, [wins, games]);
      }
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
      const val = round2(clamp(lift * 45, 1.0, 10.0));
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
        val,
      });
    }
    heroCardEntries.sort((a, b) => (b.lift - a.lift) || (b.games - a.games));
    const heroCardSynergies = Object.fromEntries(heroCardEntries.slice(0, 250).map((e) => [e.key, e.val]));

    if (!opts.dryRun) {
      const comboReport = {
        generatedAt: new Date().toISOString(),
        gamesSimulated: totalGames,
        cardCoverage: {
          observed: cardPlayed.size,
          totalNonCompanion: cardMeta.total,
          percent: cardMeta.total > 0 ? round2((cardPlayed.size / cardMeta.total) * 100) : 0,
        },
        topPairs: pairEntries.slice(0, 100),
        topTriples: tripleEntries.slice(0, 100),
        topHeroCards: heroCardEntries.slice(0, 50),
      };
      fs.writeFileSync(opts.comboOut, JSON.stringify(comboReport, null, 2) + '\n', 'utf8');
      console.log(`[bot:train] wrote ${opts.comboOut}`);
    }

    // --- Phase 2: SPSA Weight Calibration ---
    let weights = { ...DEFAULT_EVAL_WEIGHTS };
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

        const evalRes = await runSpsaMatch(
          pool,
          opts.workers,
          opts.spsaPairsPerIter,
          opts.seed + 500000 + iter * 10000,
          wPlus,
          wMinus,
        );
        const diff = evalRes.winsA - evalRes.winsB;
        if (diff !== 0) {
          const norm = diff / Math.max(1, evalRes.winsA + evalRes.winsB);
          const lr = 0.08 * decay * norm;
          for (const k of keys) {
            const nextVal = weights[k] * (1 + lr * delta[k]);
            weights[k] = round2(clamp(nextVal, 0.2, DEFAULT_EVAL_WEIGHTS[k] * 2.5));
          }
        }
        console.log(
          `[bot:train] spsa iter ${iter + 1}/${opts.spsaIters}: W+ ${evalRes.winsA} - ${evalRes.winsB} W- (draws=${evalRes.draws}, avg=${(evalRes.totalMs / Math.max(1, evalRes.calls)).toFixed(1)}ms/call)`,
        );
      }

      const valRes = await runSpsaMatch(
        pool,
        opts.workers,
        8,
        opts.seed + 900000,
        weights,
        DEFAULT_EVAL_WEIGHTS,
      );
      const spsaSec = (performance.now() - tSpsa) / 1000;
      if (valRes.winsA >= valRes.winsB) {
        validationSummary = `ACCEPTED tuned weights (${valRes.winsA}-${valRes.winsB}, draws=${valRes.draws}, ${spsaSec.toFixed(1)}s)`;
      } else {
        weights = { ...DEFAULT_EVAL_WEIGHTS };
        validationSummary = `REVERTED to default weights (${valRes.winsA}-${valRes.winsB}, draws=${valRes.draws}, ${spsaSec.toFixed(1)}s)`;
      }
      console.log(`[bot:train] final validation: ${validationSummary}`);
    }

    const payload = {
      version: 2,
      generatedAt: new Date().toISOString(),
      gamesSimulated: totalGames,
      evalWeights: weights,
      boardThreat,
      cardPlayValue,
      pairSynergies,
      heroCardSynergies,
    };

    const json = JSON.stringify(payload, null, 2) + '\n';
    if (!opts.dryRun) {
      fs.writeFileSync(opts.out, json, 'utf8');
      console.log(`[bot:train] wrote ${opts.out} (${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB)`);
    } else {
      console.log(`[bot:train] dry-run (${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB)`);
    }

    const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
    if (kothReport) {
      console.log('\n=== KOTH FINAL KING ===');
      const k = kothReport.currentKing;
      console.log(
        `  👑 ${k.heroName} [${k.lands.join('/')}] arch=${k.archetype} copies=${k.copies.x1}x1/${k.copies.x2}x2/${k.copies.x3}x3 (defenses=${kothReport.defenses})`,
      );
    }

    console.log('\n=== TOP 10 2-CARD COMBOS (BY LIFT) ===');
    for (const e of pairEntries.slice(0, 10)) {
      console.log(`  +${e.lift.toFixed(2)}% lift  ${e.winRate.toFixed(1)}% (${e.wins}/${e.games})  ${e.names[0]} + ${e.names[1]}`);
    }

    console.log('\n=== TOP 10 3-CARD COMBOS (BY LIFT) ===');
    for (const e of tripleEntries.slice(0, 10)) {
      console.log(`  +${e.lift.toFixed(2)}% lift  ${e.winRate.toFixed(1)}% (${e.wins}/${e.games})  ${e.names.join(' + ')}`);
    }

    console.log('\n=== TOP 10 HERO + CARD SYNERGIES ===');
    for (const e of heroCardEntries.slice(0, 10)) {
      console.log(`  +${e.lift.toFixed(2)}% lift  ${e.winRate.toFixed(1)}% (${e.wins}/${e.games})  ${e.heroName} + ${e.cardName}`);
    }

    const topThreats = Object.entries(boardThreat).sort((a, b) => b[1] - a[1]).slice(0, 10);
    console.log('\n=== TOP 10 BOARD THREATS ===');
    for (const [id, v] of topThreats) console.log(`  ${fmt(v)}  ${cardNames.get(id) ?? id} (${id})`);

    console.log(
      `\n[bot:train] summary: coverage=${cardPlayed.size}/${cardMeta.total} threats=${Object.keys(boardThreat).length} playValues=${Object.keys(cardPlayValue).length} pairs=${Object.keys(pairSynergies).length} triples=${tripleEntries.length} heroCards=${Object.keys(heroCardSynergies).length} | ${validationSummary}`,
    );
  } finally {
    await pool.terminate();
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup failure
    }
  }
}

main().catch((err) => {
  console.error('[bot:train] failed:', err);
  process.exit(1);
});
