import fs from 'node:fs';
import {
  applyCommand,
  createMatch,
  type Command as DomainCommand,
  type MatchState,
} from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { catalog, type PhysicalLandType } from '@card-wars/content';
import type { Command } from '@card-wars/protocol';
import { decideBotCandidates, planBotCandidates } from '../../apps/server/src/bot';
import {
  evaluatePolicyForView,
  loadQuantizedPolicy,
  type LoadedPolicyModel,
  type QuantizedPolicyModelJSON,
} from '../../apps/server/src/bot-policy';
import { DEFAULT_CARD_VOCAB } from '../../apps/server/src/bot-policy-spec';
import { config } from '../../apps/server/src/config';

const deps = { config, catalog };
const MAX_STEPS_PER_GAME = 320;

interface DeckEntry {
  id: string;
  heroId: string;
  lands: PhysicalLandType[];
  cards: string[];
}

type AgentKind = 'heuristic' | 'planner' | 'nn' | 'hybrid';

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]!;
  return fallback;
}

function actorOf(state: MatchState): 'p1' | 'p2' | null {
  if (state.status === 'finished') return null;
  if (state.status === 'mulligan') {
    const pid = state.order.find((id) => state.mulliganDecisions[id] === undefined);
    return pid === 'p1' || pid === 'p2' ? pid : null;
  }
  if (state.pending) {
    return state.pending.player === 'p1' || state.pending.player === 'p2'
      ? state.pending.player
      : null;
  }
  const active = state.activePlayers.find((id) => !state.players[id]?.battleReady);
  return active === 'p1' || active === 'p2' ? active : null;
}

function pickCandidates(
  kind: AgentKind,
  state: MatchState,
  actor: 'p1' | 'p2',
  policyModel: LoadedPolicyModel,
  valueWeight: number,
): Command[] {
  const view = viewFor(deps, state, actor, { journal: [] });
  if (kind === 'heuristic') return decideBotCandidates(view, deps);
  if (kind === 'planner') return planBotCandidates(state, actor, view, deps, { policyModel: null });
  if (kind === 'hybrid') {
    return planBotCandidates(state, actor, view, deps, { policyModel, policyValueWeight: valueWeight });
  }
  // 'nn' (0-ply argmax)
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

function runSingleGame(
  agentP1: AgentKind,
  agentP2: AgentKind,
  deckP1: DeckEntry,
  deckP2: DeckEntry,
  seed: number,
  policyModel: LoadedPolicyModel,
  valueWeight: number,
): { winner: 'p1' | 'p2' | 'draw'; capped: boolean; fallbacks: number; msP1: number; movesP1: number } {
  let state = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'P1', heroId: deckP1.heroId, deck: [...deckP1.cards], lands: [...deckP1.lands] },
      { id: 'p2', nickname: 'P2', heroId: deckP2.heroId, deck: [...deckP2.cards], lands: [...deckP2.lands] },
    ],
    seed,
  }).state;

  let steps = 0;
  let fallbacks = 0;
  let msP1 = 0;
  let movesP1 = 0;
  while (state.status !== 'finished' && steps < MAX_STEPS_PER_GAME) {
    const actor = actorOf(state);
    if (!actor) break;
    const t0 = performance.now();
    const cands = pickCandidates(actor === 'p1' ? agentP1 : agentP2, state, actor, policyModel, valueWeight);
    if (actor === 'p1') {
      msP1 += performance.now() - t0;
      movesP1++;
    }
    let applied = false;
    for (let i = 0; i < cands.length; i++) {
      const res = applyCommand(state, cands[i] as DomainCommand, deps);
      if (res.ok) {
        if (i > 0) fallbacks++;
        state = res.state;
        applied = true;
        break;
      }
    }
    if (!applied) break;
    steps++;
  }

  if (state.status === 'finished' && state.winners?.length) {
    const w1 = state.winners.includes('p1');
    const w2 = state.winners.includes('p2');
    return {
      winner: w1 && !w2 ? 'p1' : w2 && !w1 ? 'p2' : 'draw',
      capped: false,
      fallbacks,
      msP1,
      movesP1,
    };
  }
  return { winner: 'draw', capped: true, fallbacks, msP1, movesP1 };
}

function eloFromWr(wr: number): number {
  const c = Math.max(0.01, Math.min(0.99, wr));
  return 400 * Math.log10(c / (1 - c));
}

function runMatchup(
  label: string,
  agentA: AgentKind,
  agentB: AgentKind,
  decks: DeckEntry[],
  pairs: number,
  seed: number,
  policyModel: LoadedPolicyModel,
  valueWeight: number,
): { wr: number; elo: number } {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let capped = 0;
  let fallbacks = 0;
  let totalMsA = 0;
  let totalMovesA = 0;

  for (let p = 0; p < pairs; p++) {
    const d1 = decks[(p * 7 + seed) % decks.length]!;
    let d2 = decks[(p * 13 + seed + 3) % decks.length]!;
    if (d2.id === d1.id && decks.length > 1) {
      d2 = decks[(p * 7 + seed + 1) % decks.length]!;
    }
    const gSeed = seed + p * 1009;

    const r1 = runSingleGame(agentA, agentB, d1, d2, gSeed, policyModel, valueWeight);
    if (r1.winner === 'p1') wins++;
    else if (r1.winner === 'p2') losses++;
    else draws++;
    if (r1.capped) capped++;
    fallbacks += r1.fallbacks;
    totalMsA += r1.msP1;
    totalMovesA += r1.movesP1;

    const r2 = runSingleGame(agentB, agentA, d2, d1, gSeed, policyModel, valueWeight);
    if (r2.winner === 'p2') wins++;
    else if (r2.winner === 'p1') losses++;
    else draws++;
    if (r2.capped) capped++;
    fallbacks += r2.fallbacks;
  }

  const total = pairs * 2;
  const wr = (wins + 0.5 * draws) / total;
  const elo = eloFromWr(wr);
  const avgMs = totalMsA / Math.max(1, totalMovesA);
  console.log(
    `${label}: ${wins}W-${losses}L-${draws}D (${(wr * 100).toFixed(1)}%, Elo=${elo >= 0 ? '+' : ''}${elo.toFixed(0)}, avg=${avgMs.toFixed(2)}ms/move, cap=${capped}, fb=${fallbacks})`,
  );
  return { wr, elo };
}

const modelPath = getArg('--model', '');
const decksPath = getArg('--decks', '');
const pairs = Number(getArg('--pairs', '10'));
const seed = Number(getArg('--seed', '777'));
const valueWeight = Number(getArg('--value-weight', '45'));
const doCalibrate = process.argv.includes('--calibrate');
if (!modelPath || !decksPath) {
  throw new Error('Usage: bench-hybrid.ts --model <int8.json> --decks <training_decks.json> [--pairs N] [--seed S] [--value-weight W] [--calibrate]');
}

const modelJson = JSON.parse(fs.readFileSync(modelPath, 'utf8')) as QuantizedPolicyModelJSON;
const policyModel = loadQuantizedPolicy(modelJson, DEFAULT_CARD_VOCAB);
const decks = (JSON.parse(fs.readFileSync(decksPath, 'utf8')) as { decks: DeckEntry[] }).decks;

console.log(`Hybrid Arena: ${pairs} mirrored pairs (${pairs * 2} games/matchup), decks=${decks.length}, valueWeight=${valueWeight}`);
runMatchup('NN-Only (0-ply int8) vs Heuristic (0-ply)', 'nn', 'heuristic', decks, pairs, seed, policyModel, valueWeight);
runMatchup('Hybrid (NN + 1.5-ply) vs Stage-1 Planner', 'hybrid', 'planner', decks, pairs, seed + 17, policyModel, valueWeight);
runMatchup('Hybrid (NN + 1.5-ply) vs Heuristic (0-ply)', 'hybrid', 'heuristic', decks, pairs, seed + 31, policyModel, valueWeight);

if (doCalibrate) {
  const calPairs = Math.min(pairs, 20);
  console.log(`\nCalibrating policyValueWeight (${calPairs} mirrored pairs each)...`);
  let bestW = valueWeight;
  let bestWr = -1;
  for (const w of [25, 45, 70, 100]) {
    const res = runMatchup(`  Sweep w=${w}: Hybrid vs Stage-1 Planner`, 'hybrid', 'planner', decks, calPairs, seed + 101, policyModel, w);
    if (res.wr > bestWr) {
      bestWr = res.wr;
      bestW = w;
    }
  }
  console.log(`BEST_POLICY_VALUE_WEIGHT=${bestW} (wr=${(bestWr * 100).toFixed(1)}%)`);
}
