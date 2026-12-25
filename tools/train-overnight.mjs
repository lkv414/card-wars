import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Resumable 4-phase overnight training orchestrator for Card Wars v3.
// Defaults are calibrated for a 7-hour run on 7 workers (8-thread AMD Ryzen 5 3550H)
// with ~15% safety margin so all 4 phases + final benchmark finish before morning.
//
// Usage:
//   node tools/train-overnight.mjs [--hours=7] [--resume] [--smoke] [--dry-run] [--workers=N]

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const STATE_PATH = path.resolve(ROOT, 'tools/overnight-state.json');
const REPORT_PATH = path.resolve(ROOT, 'tools/overnight-report.json');
const TRAIN_SCRIPT = path.resolve(ROOT, 'tools/train-bot.mjs');
const BENCH_SCRIPT = path.resolve(ROOT, 'tools/benchmark-bot.mjs');

// Calibrated from empirical runs on 7 workers (8-thread AMD Ryzen 5 3550H):
//   Phase 1 fast stats ~62 g/s | Phase 2 Planner SPSA ~2.25 g/s
//   Phase 3 intra-land ~75 g/s (harmonic), fast evo ~112 g/s, Planner final ~14.6 g/s
//   Phase 4 KOTH fast ~50 g/s, Planner title ~4.0-5.3 g/s
// Total target: ~5.7-6.1 hours (~1.06M games) leaving ~15% safety margin under 7h.
const BASE_7H_BUDGET = {
  // Phase 1 (~1.79h): Global self-play stats, cardPower, pair/triple/quad/quint & loop mining (400k fast games).
  phase1Waves: 4,
  phase1WaveGames: 100_000,
  // Phase 2 (~1.32h): Deep Planner SPSA evalWeights tuning (360 iters x 14 pairs = ~10.7k Planner games).
  phase2SpsaIters: 360,
  phase2SpsaPairs: 14,
  phase2SpsaValPairs: 28,
  // Phase 3 (~2.10h): Clean All-Lands Overdrive (420k intra-land + ~153k fast evo + ~8.6k Planner).
  phase3Stage1Games: 60_000,
  phase3Stage2Gens: 16,
  phase3Stage2Pop: 52,
  phase3PlannerFinalGens: 1,
  // Phase 4 (~0.40h): Global KOTH with 1.5-ply Planner title matches & gauntlet (~64.5k fast + ~650 Planner).
  phase4KothRounds: 8,
  phase4KothGens: 8,
  phase4KothPop: 36,
  phase4KothMatches: 12,
  phase4KothTitlePairs: 24,
  benchPairs: 20,
};

function parseArgs(argv) {
  const args = {
    hours: 7,
    resume: false,
    smoke: false,
    dryRun: false,
    workers: Math.max(1, Math.min(os.cpus().length - 1, 10)),
    seed: 20261226,
  };
  for (const raw of argv) {
    if (raw === '--resume') args.resume = true;
    else if (raw === '--smoke') args.smoke = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw.startsWith('--hours=')) {
      const h = Number.parseFloat(raw.slice(8));
      if (Number.isFinite(h) && h > 0) args.hours = h;
    } else if (raw.startsWith('--workers=')) {
      const w = Number.parseInt(raw.slice(10), 10);
      if (Number.isFinite(w) && w >= 1) args.workers = w;
    } else if (raw.startsWith('--seed=')) {
      const s = Number.parseInt(raw.slice(7), 10);
      if (Number.isFinite(s) && s > 0) args.seed = s;
    }
  }
  return args;
}

function buildPlan(opts) {
  if (opts.smoke) {
    return {
      phase1Waves: 1,
      phase1WaveGames: 1400,
      phase2SpsaIters: 2,
      phase2SpsaPairs: 7,
      phase2SpsaValPairs: 7,
      phase3Stage1Games: 1400,
      phase3Stage2Gens: 2,
      phase3Stage2Pop: 14,
      phase3PlannerFinalGens: 1,
      phase4KothRounds: 1,
      phase4KothGens: 2,
      phase4KothPop: 14,
      phase4KothMatches: 4,
      phase4KothTitlePairs: 4,
      benchPairs: 2,
    };
  }
  const scale = opts.hours / 7;
  const sInt = (base, min) => Math.max(min, Math.round(base * scale));
  return {
    phase1Waves: BASE_7H_BUDGET.phase1Waves,
    phase1WaveGames: Math.max(10_000, Math.round((BASE_7H_BUDGET.phase1WaveGames * scale) / 1000) * 1000),
    phase2SpsaIters: sInt(BASE_7H_BUDGET.phase2SpsaIters, 20),
    phase2SpsaPairs: BASE_7H_BUDGET.phase2SpsaPairs,
    phase2SpsaValPairs: BASE_7H_BUDGET.phase2SpsaValPairs,
    phase3Stage1Games: Math.max(2_000, Math.round((BASE_7H_BUDGET.phase3Stage1Games * scale) / 500) * 500),
    phase3Stage2Gens: Math.max(4, Math.min(20, Math.round(BASE_7H_BUDGET.phase3Stage2Gens * Math.sqrt(scale)))),
    phase3Stage2Pop: BASE_7H_BUDGET.phase3Stage2Pop,
    phase3PlannerFinalGens: BASE_7H_BUDGET.phase3PlannerFinalGens,
    phase4KothRounds: Math.max(2, Math.min(10, Math.round(BASE_7H_BUDGET.phase4KothRounds * Math.sqrt(scale)))),
    phase4KothGens: BASE_7H_BUDGET.phase4KothGens,
    phase4KothPop: BASE_7H_BUDGET.phase4KothPop,
    phase4KothMatches: BASE_7H_BUDGET.phase4KothMatches,
    phase4KothTitlePairs: BASE_7H_BUDGET.phase4KothTitlePairs,
    benchPairs: BASE_7H_BUDGET.benchPairs,
  };
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
  if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`;
  return `${rem}s`;
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function runNodeScript(scriptPath, cliArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...cliArgs], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(scriptPath)} exited with code ${code}`));
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const plan = buildPlan(opts);
  const dryFlags = opts.dryRun ? ['--dry-run'] : [];
  const resumeFlag = opts.resume ? ['--resume'] : [];

  const phases = [
    {
      id: 'phase1_stats',
      title: 'Phase 1: Global Self-Play Stats & Combo/Loop Mining',
      script: TRAIN_SCRIPT,
      args: [
        `--waves=${plan.phase1Waves}`,
        `--wave-games=${plan.phase1WaveGames}`,
        '--evolve-gens=0',
        '--koth-rounds=0',
        '--spsa-iters=0',
        `--workers=${opts.workers}`,
        `--seed=${opts.seed}`,
        ...resumeFlag,
        ...dryFlags,
      ],
    },
    {
      id: 'phase2_spsa',
      title: 'Phase 2: Deep Planner SPSA evalWeights Calibration',
      script: TRAIN_SCRIPT,
      args: [
        '--spsa-only',
        `--spsa-iters=${plan.phase2SpsaIters}`,
        `--spsa-pairs=${plan.phase2SpsaPairs}`,
        `--spsa-val-pairs=${plan.phase2SpsaValPairs}`,
        `--workers=${opts.workers}`,
        `--seed=${opts.seed + 1000}`,
        ...resumeFlag,
        ...dryFlags,
      ],
    },
    {
      id: 'phase3_overdrive',
      title: 'Phase 3: Clean All-Lands Overdrive (splash gate + buildings + 6 human bosses)',
      script: TRAIN_SCRIPT,
      args: [
        '--all-lands-overdrive',
        `--stage1-games=${plan.phase3Stage1Games}`,
        `--stage2-gens=${plan.phase3Stage2Gens}`,
        `--stage2-pop=${plan.phase3Stage2Pop}`,
        `--planner-final-gens=${plan.phase3PlannerFinalGens}`,
        `--workers=${opts.workers}`,
        `--seed=${opts.seed + 2000}`,
        ...resumeFlag,
        ...dryFlags,
      ],
    },
    {
      id: 'phase4_koth',
      title: 'Phase 4: Global KOTH (1.5-ply Planner title matches & human gauntlet)',
      script: TRAIN_SCRIPT,
      args: [
        '--koth-only',
        '--koth-title-mode=planner',
        `--koth-rounds=${plan.phase4KothRounds}`,
        `--koth-gens=${plan.phase4KothGens}`,
        `--koth-pop=${plan.phase4KothPop}`,
        `--koth-matches=${plan.phase4KothMatches}`,
        `--koth-title-pairs=${plan.phase4KothTitlePairs}`,
        `--workers=${opts.workers}`,
        `--seed=${opts.seed + 3000}`,
        ...dryFlags,
      ],
    },
    {
      id: 'phase5_benchmark',
      title: 'Phase 5: Final Human-Deck A/B Benchmark (Planner vs Baseline)',
      script: BENCH_SCRIPT,
      args: [`--pairs=${plan.benchPairs}`],
    },
  ];

  const startedAt = new Date().toISOString();
  const prevState = opts.resume ? loadState() : null;
  const completed = new Set(prevState?.completedPhases ?? []);
  const phaseDurationsSec = { ...(prevState?.phaseDurationsSec ?? {}) };

  const state = {
    startedAt: prevState?.startedAt ?? startedAt,
    updatedAt: startedAt,
    hours: opts.hours,
    workers: opts.workers,
    smoke: opts.smoke,
    dryRun: opts.dryRun,
    plan,
    completedPhases: [...completed],
    phaseDurationsSec,
    activePhase: null,
  };

  const tAll = performance.now();
  console.log(`[overnight] === CARD WARS V3 OVERNIGHT TRAINING (${opts.smoke ? 'SMOKE' : `${opts.hours}h`} | workers=${opts.workers} | resume=${opts.resume} | dryRun=${opts.dryRun}) ===`);
  console.log(`[overnight] Plan: ${JSON.stringify(plan)}`);

  for (let i = 0; i < phases.length; i++) {
    const phase = phases[i];
    if (completed.has(phase.id)) {
      console.log(`[overnight] SKIP ${phase.title} (already completed in overnight-state.json)`);
      continue;
    }

    state.activePhase = phase.id;
    state.updatedAt = new Date().toISOString();
    if (!opts.dryRun) saveState(state);

    const tPhase = performance.now();
    console.log(`\n[overnight] [${new Date().toISOString()}] START ${phase.title}`);
    await runNodeScript(phase.script, phase.args);
    const durSec = (performance.now() - tPhase) / 1000;
    phaseDurationsSec[phase.id] = Math.round(durSec * 10) / 10;
    completed.add(phase.id);
    state.completedPhases = [...completed];
    state.activePhase = null;
    state.updatedAt = new Date().toISOString();
    if (!opts.dryRun) saveState(state);

    const totalElapsedSec = (performance.now() - tAll) / 1000;
    const remainingCount = phases.length - (i + 1);
    console.log(
      `[overnight] DONE ${phase.id} in ${fmtDuration(durSec)} | total elapsed ${fmtDuration(totalElapsedSec)} | phases left: ${remainingCount}`,
    );
  }

  const totalSec = (performance.now() - tAll) / 1000;
  const report = {
    completedAt: new Date().toISOString(),
    startedAt: state.startedAt,
    totalElapsedSec: Math.round(totalSec * 10) / 10,
    totalElapsedHuman: fmtDuration(totalSec),
    hoursTarget: opts.hours,
    workers: opts.workers,
    smoke: opts.smoke,
    dryRun: opts.dryRun,
    plan,
    phaseDurationsSec,
    outputs: {
      weights: 'apps/server/src/bot-weights.json',
      smartDeckData: 'apps/client/src/decks/smart-deck-data.json',
      combos: 'tools/combo-report.json',
      allLands: 'tools/all-lands-overdrive-report.json',
      koth: 'tools/koth-champions.json',
    },
  };
  if (!opts.dryRun) {
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`[overnight] wrote ${REPORT_PATH}`);
  }
  console.log(`\n[overnight] === COMPLETE in ${fmtDuration(totalSec)} ===`);
}

main().catch((err) => {
  console.error('[overnight] failed:', err);
  process.exit(1);
});
