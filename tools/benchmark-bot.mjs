import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Stage 2: Human Deck Benchmark & A/B Bot Evaluation with Bad-Play Detector.
// Compares the 1.5-ply Planner Bot (`planBotCandidates`) against the Heuristic-Only
// Baseline (`decideBotCandidates`) on mirrored seeds across human & champion decks.
// Usage: node tools/benchmark-bot.mjs [--pairs=20]

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function loadEsbuild() {
  try {
    return require('esbuild');
  } catch {
    const pnpmDir = path.join(ROOT, 'node_modules/.pnpm');
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (!entry.startsWith('esbuild@')) continue;
      const candidate = path.join(pnpmDir, entry, 'node_modules/esbuild');
      if (fs.existsSync(candidate)) return require(candidate);
    }
    throw new Error('Could not locate esbuild');
  }
}

async function loadBundle() {
  const esbuild = loadEsbuild();
  const outFile = path.join(os.tmpdir(), `cw-bench-${process.pid}.mjs`);
  await esbuild.build({
    stdin: {
      contents: `
        export { createMatch, applyCommand, computeEff } from './packages/domain/src/index.ts';
        export { viewFor } from './packages/application/src/view.ts';
        export { catalog } from './packages/content/src/index.ts';
        export { decideBotCandidates } from './apps/server/src/bot.ts';
        export { planBotCandidates } from './apps/server/src/bot-planner.ts';
        export { config } from './apps/server/src/config.ts';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
    logLevel: 'silent',
  });
  const mod = await import(`file://${outFile.replace(/\\/g, '/')}`);
  fs.unlinkSync(outFile);
  return mod;
}

function allEffectsOf(ab) {
  if (!ab) return [];
  if (Array.isArray(ab.effect)) return ab.effect;
  return ab.effect ? [ab.effect] : [];
}

function parsePairs(argv) {
  const arg = argv.find((a) => a.startsWith('--pairs='));
  const n = arg ? Number(arg.slice('--pairs='.length)) : 20;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 20;
}

function runGame(mod, deps, deckA, deckB, botA, botB, seed, badPlays) {
  const setup = {
    seed,
    mode: 'ffa',
    players: [
      { id: 'p1', nickname: deckA.name, heroId: deckA.heroId, lands: deckA.lands, deck: deckA.cards },
      { id: 'p2', nickname: deckB.name, heroId: deckB.heroId, lands: deckB.lands, deck: deckB.cards },
    ],
  };
  let state = mod.createMatch(deps, setup).state;
  const maxSteps = 450;
  const trackPlayer = (_pid, kind) => (kind === 'planner' ? badPlays : null);

  for (let step = 0; step < maxSteps && state.status !== 'finished'; step++) {
    const actor = state.pending?.player ?? (
      state.status === 'mulligan'
        ? state.order.find((pid) => !state.mulliganDecisions[pid])
        : state.activePlayers.find((pid) => !state.players[pid].battleReady)
    );
    if (!actor) break;

    const kind = actor === 'p1' ? botA : botB;
    const view = mod.viewFor(deps, state, actor);
    const cands = kind === 'planner'
      ? mod.planBotCandidates(state, actor, view, deps)
      : mod.decideBotCandidates(view, deps);

    let executed = null;
    for (const cmd of cands) {
      const res = mod.applyCommand(state, cmd, deps);
      if (res.ok) {
        executed = cmd;
        const bp = trackPlayer(actor, kind);
        if (bp) inspectCommandForBadPlays(state, actor, cmd, deps, bp);
        state = res.state;
        break;
      }
    }
    if (!executed) break;
  }

  const winner = state.winners?.[0] ?? null;
  return { winner, turns: state.turn, finished: state.status === 'finished' };
}

function inspectCommandForBadPlays(state, actor, cmd, deps, bp) {
  const me = state.players[actor];
  if (!me) return;

  if (cmd.type === 'floop') {
    const inst = state.instances[cmd.instanceId];
    if (!inst) return;
    const card = deps.catalog.getCard(inst.cardId);
    const active = card?.abilities?.find((a) => a.kind === 'active');
    if (!active) return;

    // 1. Empty Школа floop (grant_random_discard_active with no creature in lane)
    if (active.mechanic === 'grant_random_discard_active' && inst.zone !== null) {
      if (!me.zones[inst.zone]?.creature) {
        bp.emptySchoolFloops++;
      }
    }

    // 2. Wasted self-flipping `-ATK this_turn` debuff on own lane
    const effs = allEffectsOf(active);
    if (
      inst.slot === 'creature' &&
      effs.length > 0 &&
      effs.every((e) => e.op === 'stat_buff' && e.stat === 'attack' && typeof e.amount === 'number' && e.amount < 0 && e.duration === 'this_turn')
    ) {
      bp.wastedSelfFlipDebuffs++;
    }

    // 3. Suicidal sacrifice for draw_cards: 1 (e.g. Смог killing >=2 ATK or +1 action engine)
    if (active.additionalCost?.destroyOwnCreature && effs.every((e) => e.op === 'draw_cards' && (e.count ?? 1) <= 1)) {
      const target = cmd.targets?.find((t) => t.kind === 'creature');
      if (target && state.instances[target.instanceId]) {
        const vInst = state.instances[target.instanceId];
        const vCard = deps.catalog.getCard(vInst.cardId);
        const hasActionEngine = Boolean(vCard?.abilities?.some((a) => allEffectsOf(a).some((e) => e.op === 'gain_actions')));
        if ((vCard?.attack ?? 0) >= 2 || hasActionEngine) {
          bp.suicidalDrawSacrifices++;
        }
      }
    }
  }

  // 4. Casting positive `this_turn` ATK buff onto a flipped creature
  if (cmd.type === 'play_card') {
    const inst = state.instances[cmd.instanceId];
    if (!inst) return;
    const card = deps.catalog.getCard(inst.cardId);
    if (card?.type !== 'spell') return;
    const cast = card.abilities?.find((a) => a.trigger === 'on_cast');
    const effs = allEffectsOf(cast);
    const hasPosAtkThisTurn = effs.some(
      (e) => e.op === 'stat_buff' && e.stat === 'attack' && e.duration === 'this_turn' && (typeof e.amount !== 'number' || e.amount > 0),
    );
    if (hasPosAtkThisTurn && cmd.targets) {
      for (const t of cmd.targets) {
        if (t.kind === 'creature' && state.instances[t.instanceId]?.flipped) {
          bp.buffOnFlipped++;
        }
      }
    }
  }
}

function runMirroredSeries(mod, deps, label, deckA, deckB, botA, botB, pairs, baseSeed, badPlays) {
  let winsA = 0, winsB = 0, draws = 0, totalTurns = 0;
  for (let i = 0; i < pairs; i++) {
    const seed = baseSeed + i * 97;
    // Game 1: A goes first
    const r1 = runGame(mod, deps, deckA, deckB, botA, botB, seed, badPlays);
    totalTurns += r1.turns;
    if (r1.winner === 'p1') winsA++;
    else if (r1.winner === 'p2') winsB++;
    else draws++;

    // Game 2: B goes first (mirrored seat)
    const r2 = runGame(mod, deps, deckB, deckA, botB, botA, seed, badPlays);
    totalTurns += r2.turns;
    if (r2.winner === 'p2') winsA++;
    else if (r2.winner === 'p1') winsB++;
    else draws++;
  }
  const games = pairs * 2;
  const wr = ((winsA / games) * 100).toFixed(1);
  const avgT = (totalTurns / games).toFixed(1);
  console.log(`${label.padEnd(50)} | ${String(winsA).padStart(2)}W-${String(winsB).padStart(2)}L-${draws}D (${wr.padStart(5)}%) | avg ${avgT} turns`);
}

const pairs = parsePairs(process.argv.slice(2));
const mod = await loadBundle();
const deps = { config: mod.config, catalog: mod.catalog };
const { decks } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/human-benchmark-decks.json'), 'utf8'));
const byId = new Map(decks.map((d) => [d.id, d]));

const badPlays = {
  emptySchoolFloops: 0,
  wastedSelfFlipDebuffs: 0,
  suicidalDrawSacrifices: 0,
  buffOnFlipped: 0,
};

console.log(`=== Stage 2 Human Deck Benchmark (${pairs * 2} mirrored games per matchup) ===`);
console.log('\n[A/B] New Planner Bot vs Heuristic-Only Baseline (mirror decks):');
runMirroredSeries(mod, deps, 'пень: Planner vs Baseline', byId.get('human-stump'), byId.get('human-stump'), 'planner', 'baseline', pairs, 1001, badPlays);
runMirroredSeries(mod, deps, 'кукурузная залупа: Planner vs Baseline', byId.get('human-corn-flip'), byId.get('human-corn-flip'), 'planner', 'baseline', pairs, 2001, badPlays);
runMirroredSeries(mod, deps, 'Король горы MAX: Planner vs Baseline', byId.get('king-max'), byId.get('king-max'), 'planner', 'baseline', pairs, 3001, badPlays);

console.log('\n[Cross] New Planner Bot — Human Decks vs Champions:');
runMirroredSeries(mod, deps, 'пень vs кукурузная залупа', byId.get('human-stump'), byId.get('human-corn-flip'), 'planner', 'planner', pairs, 4001, badPlays);
runMirroredSeries(mod, deps, 'пень vs Король горы MAX', byId.get('human-stump'), byId.get('king-max'), 'planner', 'planner', pairs, 5001, badPlays);
runMirroredSeries(mod, deps, 'кукурузная залупа vs Король горы MAX', byId.get('human-corn-flip'), byId.get('king-max'), 'planner', 'planner', pairs, 6001, badPlays);
runMirroredSeries(mod, deps, 'пень vs Болото Топ-1', byId.get('human-stump'), byId.get('swamp-mono'), 'planner', 'planner', pairs, 7001, badPlays);
runMirroredSeries(mod, deps, 'кукурузная залупа vs Добрые Топ-1', byId.get('human-corn-flip'), byId.get('good-midrange'), 'planner', 'planner', pairs, 8001, badPlays);

console.log('\n[Bad-Play Detector across all Planner Bot turns]:');
console.log(JSON.stringify(badPlays, null, 2));
