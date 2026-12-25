import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

// Multi-threaded offline self-play trainer & evolutionary deckbuilder for Card Wars v3.
// Bundles `tools/train-bot-worker.ts` once via esbuild, keeps a persistent warm WorkerPool
// across Phase 0 (evolutionary mechanic-deck learning), Phase 1 (high-volume self-play stats),
// and Phase 2 (SPSA weight calibration with non-regressive final validation).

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
    spsaIters: 6,
    spsaPairsPerIter: 8,
    workers: Math.max(1, Math.min(os.cpus().length - 1, 10)),
    seed: 42,
    out: path.resolve(ROOT, 'apps/server/src/bot-weights.json'),
    dryRun: false,
  };
  for (const raw of argv) {
    if (raw === '--dry-run') {
      args.dryRun = true;
    } else if (raw.startsWith('--games=')) {
      args.games = Math.max(1, Number.parseInt(raw.slice(8), 10) || args.games);
    } else if (raw.startsWith('--evolve-gens=')) {
      args.evolveGens = Math.max(0, Number.parseInt(raw.slice(14), 10) || 0);
    } else if (raw.startsWith('--evolve-pop=')) {
      args.evolvePop = Math.max(6, Number.parseInt(raw.slice(13), 10) || args.evolvePop);
    } else if (raw.startsWith('--evolve-matches=')) {
      args.evolveMatches = Math.max(1, Number.parseInt(raw.slice(17), 10) || args.evolveMatches);
    } else if (raw.startsWith('--evolve-out=')) {
      args.evolveOut = path.resolve(ROOT, raw.slice(13));
    } else if (raw.startsWith('--spsa-iters=')) {
      args.spsaIters = Math.max(0, Number.parseInt(raw.slice(13), 10) || 0);
    } else if (raw.startsWith('--spsa-pairs=')) {
      args.spsaPairsPerIter = Math.max(1, Number.parseInt(raw.slice(13), 10) || args.spsaPairsPerIter);
    } else if (raw.startsWith('--workers=')) {
      args.workers = Math.max(1, Number.parseInt(raw.slice(10), 10) || args.workers);
    } else if (raw.startsWith('--seed=')) {
      args.seed = Number.parseInt(raw.slice(7), 10) || args.seed;
    } else if (raw.startsWith('--out=')) {
      args.out = path.resolve(ROOT, raw.slice(6));
    }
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

function loadNames(relPath) {
  const map = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, relPath), 'utf8'));
    for (const c of raw) map.set(c.id, String(c.name).replace(/\s+/g, ' ').trim());
  } catch {
    // Names are only for console summary logging.
  }
  return map;
}

function copyBreakdown(cards) {
  const counts = new Map();
  for (const cid of cards) counts.set(cid, (counts.get(cid) ?? 0) + 1);
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  for (const n of counts.values()) {
    if (n === 1) c1++;
    else if (n === 2) c2++;
    else c3++;
  }
  return { unique: counts.size, x1: c1, x2: c2, x3: c3 };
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
  const cardNames = loadNames('packages/content/src/generated/cards.json');
  const heroNames = loadNames('packages/content/src/generated/heroes.json');
  const tmpFile = path.join(os.tmpdir(), `cw-train-worker-${process.pid}-${Date.now()}.cjs`);

  console.log(
    `[bot:train] evolveGens=${opts.evolveGens} evolvePop=${opts.evolvePop} games=${opts.games} spsaIters=${opts.spsaIters} workers=${opts.workers} seed=${opts.seed}`,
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
    // Phase 0: Evolutionary Deck Learning
    let evolvedChampions = [];
    let evolvedReport = [];
    if (opts.evolveGens > 0) {
      const tEvo = performance.now();
      const seedRes = await pool.run(0, {
        job: 'seed_population',
        count: opts.evolvePop,
        seed: opts.seed + 777,
      });
      let population = seedRes.decks;
      const eliteCount = Math.min(6, Math.max(2, Math.floor(opts.evolvePop / 4)));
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
          const elites = ranked.slice(0, eliteCount).map((r) => r.deck);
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
      evolvedReport = finalRanked.slice(0, 8).map((r) => ({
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
      }));
      const evoSec = (performance.now() - tEvo) / 1000;
      console.log(`[bot:train] phase 0 done in ${evoSec.toFixed(1)}s`);

      if (!opts.dryRun) {
        const evoJson = JSON.stringify({
          generatedAt: new Date().toISOString(),
          generations: opts.evolveGens,
          population: opts.evolvePop,
          matchesPerDeck: opts.evolveMatches,
          topDecks: evolvedReport,
        }, null, 2) + '\n';
        fs.writeFileSync(opts.evolveOut, evoJson, 'utf8');
        console.log(`[bot:train] wrote ${opts.evolveOut}`);
      }
    }

    // Phase 1: High-volume parallel self-play statistics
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
            ...(evolvedChampions.length > 0 ? { seedDecks: evolvedChampions } : {}),
          },
          (done) => {
            workerProgress[w] = done;
            const now = performance.now();
            if (now - lastLogAt >= 15000) {
              lastLogAt = now;
              const sum = workerProgress.reduce((a, b) => a + b, 0);
              const elapsed = (now - tStats) / 1000;
              console.log(`[bot:train] phase 1 progress: ${sum}/${opts.games} games (${(sum / Math.max(0.1, elapsed)).toFixed(1)} games/s)`);
            }
          },
        ),
      );
    }

    const statsResults = await Promise.all(statsTasks);
    const cardPlayed = new Map();
    const cardBoard = new Map();
    const pairStats = new Map();
    const heroCardStats = new Map();
    let totalGames = 0;
    let totalErrors = 0;
    for (const r of statsResults) {
      mergeCounterRecord(cardPlayed, r.cardPlayed);
      mergeCounterRecord(cardBoard, r.cardBoard);
      mergeCounterRecord(pairStats, r.pairs);
      mergeCounterRecord(heroCardStats, r.heroCard);
      totalGames += r.gamesPlayed;
      totalErrors += r.errors;
    }

    const statsSec = (performance.now() - tStats) / 1000;
    console.log(
      `[bot:train] phase 1 done: ${totalGames} games in ${statsSec.toFixed(1)}s (${(totalGames / Math.max(0.01, statsSec)).toFixed(1)} games/s, errors=${totalErrors})`,
    );

    // Compute Empirical Bayes smoothed priors
    const playedWr = new Map();
    const cardPlayValue = {};
    for (const [id, [wins, games]] of cardPlayed.entries()) {
      const wr = smoothedWr(wins, games, 12);
      playedWr.set(id, wr);
      if (games < 6) continue;
      const val = round2(clamp((wr - 0.5) * 50, -8, 12));
      if (Math.abs(val) >= 0.5) cardPlayValue[id] = val;
    }

    const boardThreat = {};
    for (const [id, [wins, games]] of cardBoard.entries()) {
      if (games < 6) continue;
      const wr = smoothedWr(wins, games, 12);
      const val = round2(clamp((wr - 0.5) * 65, -10, 16));
      if (Math.abs(val) >= 0.5) boardThreat[id] = val;
    }

    const pairEntries = [];
    for (const [key, [wins, games]] of pairStats.entries()) {
      if (games < 8) continue;
      const sep = key.indexOf('|');
      if (sep < 0) continue;
      const idA = key.slice(0, sep);
      const idB = key.slice(sep + 1);
      const wrAB = smoothedWr(wins, games, 12);
      const base = ((playedWr.get(idA) ?? 0.5) + (playedWr.get(idB) ?? 0.5)) / 2;
      const lift = wrAB - base;
      if (lift <= 0.015) continue;
      const val = round2(clamp(lift * 40, 1.0, 8.0));
      pairEntries.push([key, val]);
    }
    pairEntries.sort((a, b) => b[1] - a[1]);
    const pairSynergies = Object.fromEntries(pairEntries.slice(0, 200));

    // Hero + Card synergies (lift over hero baseline + card baseline)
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
      if (games < 10) continue;
      const sep = key.indexOf('|');
      if (sep < 0) continue;
      const hId = key.slice(0, sep);
      const cId = key.slice(sep + 1);
      const wrHC = smoothedWr(wins, games, 14);
      const base = ((heroWr.get(hId) ?? 0.5) + (playedWr.get(cId) ?? 0.5)) / 2;
      const lift = wrHC - base;
      if (lift <= 0.015) continue;
      const val = round2(clamp(lift * 45, 1.0, 10.0));
      heroCardEntries.push([key, val]);
    }
    heroCardEntries.sort((a, b) => b[1] - a[1]);
    const heroCardSynergies = Object.fromEntries(heroCardEntries.slice(0, 200));

    // Phase 2: SPSA weight calibration using mirrored planBotCandidates matches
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

      // Non-regressive final validation: W_tuned vs DEFAULT_EVAL_WEIGHTS (16 mirrored games).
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
    if (evolvedReport.length > 0) {
      console.log('\n=== TOP EVOLVED DECKS ===');
      for (const d of evolvedReport) {
        console.log(
          `  ${d.winRate.toFixed(1)}% (${d.wins}/${d.games})  ${d.heroName} [${d.lands.join('/')}]  arch=${d.archetype}  copies=${d.copies.x1}x1/${d.copies.x2}x2/${d.copies.x3}x3 (${d.copies.unique} unique)  avgT=${d.avgTurns}`,
        );
      }
    }

    const topThreats = Object.entries(boardThreat).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const topPlayed = Object.entries(cardPlayValue).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const topPairs = Object.entries(pairSynergies).slice(0, 10);
    const topHeroCards = Object.entries(heroCardSynergies).slice(0, 10);

    console.log('\n=== TOP 10 BOARD THREATS ===');
    for (const [id, v] of topThreats) console.log(`  ${fmt(v)}  ${cardNames.get(id) ?? id} (${id})`);

    console.log('\n=== TOP 10 CARD PLAY VALUES ===');
    for (const [id, v] of topPlayed) console.log(`  ${fmt(v)}  ${cardNames.get(id) ?? id} (${id})`);

    console.log('\n=== TOP 10 SYNERGY PAIRS ===');
    for (const [key, v] of topPairs) {
      const [a, b] = key.split('|');
      console.log(`  ${fmt(v)}  ${cardNames.get(a) ?? a} + ${cardNames.get(b) ?? b}`);
    }

    console.log('\n=== TOP 10 HERO + CARD SYNERGIES ===');
    for (const [key, v] of topHeroCards) {
      const [h, c] = key.split('|');
      console.log(`  ${fmt(v)}  ${heroNames.get(h) ?? h} + ${cardNames.get(c) ?? c}`);
    }

    console.log(
      `\n[bot:train] summary: threats=${Object.keys(boardThreat).length} playValues=${Object.keys(cardPlayValue).length} pairs=${Object.keys(pairSynergies).length} heroCards=${Object.keys(heroCardSynergies).length} | ${validationSummary}`,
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
