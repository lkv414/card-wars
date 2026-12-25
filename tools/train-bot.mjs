import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

// Multi-threaded offline self-play trainer for Card Wars v3 server bots.
// Bundles `tools/train-bot-worker.ts` once via esbuild, distributes seeded matches
// across Node worker threads, computes Empirical Bayes card/threat/synergy priors,
// runs SPSA weight calibration with non-regressive final validation, and writes
// compact `apps/server/src/bot-weights.json`.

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

function runWorkerJob(workerPath, payload, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath);
    let settled = false;
    worker.on('message', (msg) => {
      if (msg && msg.type === 'progress') {
        if (onProgress) onProgress(msg.done, msg.total);
        return;
      }
      settled = true;
      void worker.terminate();
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error || 'Worker failed'));
    });
    worker.once('error', (err) => {
      if (!settled) {
        settled = true;
        void worker.terminate();
        reject(err);
      }
    });
    worker.once('exit', (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`Worker exited unexpectedly with code ${code}`));
      }
    });
    worker.postMessage(payload);
  });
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

function sanitizeCardNames() {
  const map = new Map();
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.resolve(ROOT, 'packages/content/src/generated/cards.json'), 'utf8'),
    );
    for (const c of raw) map.set(c.id, String(c.name).replace(/\s+/g, ' ').trim());
  } catch {
    // Names are only for console summary logging.
  }
  return map;
}

async function runSpsaMatch(workerPath, workers, pairsCount, seedOffset, weightsA, weightsB) {
  const workerCount = Math.min(workers, pairsCount);
  const perWorker = Math.floor(pairsCount / workerCount);
  const rem = pairsCount % workerCount;
  const tasks = [];
  for (let w = 0; w < workerCount; w++) {
    const count = perWorker + (w < rem ? 1 : 0);
    if (count <= 0) continue;
    tasks.push(
      runWorkerJob(workerPath, {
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
  const cardNames = sanitizeCardNames();
  const tmpFile = path.join(os.tmpdir(), `cw-train-worker-${process.pid}-${Date.now()}.cjs`);

  console.log(
    `[bot:train] games=${opts.games} spsaIters=${opts.spsaIters} workers=${opts.workers} seed=${opts.seed}`,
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

  try {
    // Phase 1: Parallel self-play statistics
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
        runWorkerJob(
          tmpFile,
          {
            job: 'stats',
            count,
            seedOffset: opts.seed + w * 100003,
            mode: 'fast',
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
    let totalGames = 0;
    let totalErrors = 0;
    for (const r of statsResults) {
      mergeCounterRecord(cardPlayed, r.cardPlayed);
      mergeCounterRecord(cardBoard, r.cardBoard);
      mergeCounterRecord(pairStats, r.pairs);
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
          tmpFile,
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
        tmpFile,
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
      version: 1,
      generatedAt: new Date().toISOString(),
      gamesSimulated: totalGames,
      evalWeights: weights,
      boardThreat,
      cardPlayValue,
      pairSynergies,
    };

    const json = JSON.stringify(payload, null, 2) + '\n';
    if (!opts.dryRun) {
      fs.writeFileSync(opts.out, json, 'utf8');
      console.log(`[bot:train] wrote ${opts.out} (${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB)`);
    } else {
      console.log(`[bot:train] dry-run (${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB)`);
    }

    const topThreats = Object.entries(boardThreat)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    const topPlayed = Object.entries(cardPlayValue)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    const topPairs = Object.entries(pairSynergies).slice(0, 10);

    const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
    console.log('\n=== TOP 10 BOARD THREATS ===');
    for (const [id, v] of topThreats) console.log(`  ${fmt(v)}  ${cardNames.get(id) ?? id} (${id})`);

    console.log('\n=== TOP 10 CARD PLAY VALUES ===');
    for (const [id, v] of topPlayed) console.log(`  ${fmt(v)}  ${cardNames.get(id) ?? id} (${id})`);

    console.log('\n=== TOP 10 SYNERGY PAIRS ===');
    for (const [key, v] of topPairs) {
      const [a, b] = key.split('|');
      console.log(`  ${fmt(v)}  ${cardNames.get(a) ?? a} + ${cardNames.get(b) ?? b}`);
    }
    console.log(
      `\n[bot:train] summary: threats=${Object.keys(boardThreat).length} playValues=${Object.keys(cardPlayValue).length} pairs=${Object.keys(pairSynergies).length} | ${validationSummary}`,
    );
  } finally {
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
