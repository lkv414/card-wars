import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  applyCommand,
  createMatch,
  type Command as DomainCommand,
  type MatchState,
} from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import {
  PHYSICAL_LAND_TYPES,
  cards as catalogCards,
  catalog,
  heroes as catalogHeroes,
  validateDeckRules,
  type PhysicalLandType,
} from '@card-wars/content';
import type { Command, PlayerView } from '@card-wars/protocol';
import { decideBotCandidates, planBotCandidates } from '../../apps/server/src/bot';
import { maskStateForBot } from '../../apps/server/src/bot-planner';
import { loadQuantizedPolicy, type QuantizedPolicyModelJSON } from '../../apps/server/src/bot-policy';
import {
  DEFAULT_CARD_VOCAB,
  MAX_CANDS,
  encodeCandidates,
  encodeObservation,
  serializeCandidates,
  serializeObservation,
  type SerializedCandidates,
  type SerializedObservation,
} from '../../apps/server/src/bot-policy-spec';
import { config } from '../../apps/server/src/config';

const deps = { config, catalog };
const MAX_STEPS_PER_GAME = 320;
const HP_DELTA_SHAPING = 0.015;

interface DeckEntry {
  id: string;
  source: string;
  heroId: string;
  lands: PhysicalLandType[];
  cards: string[];
}

type SlotMode = 'selfplay' | 'vs_heuristic' | 'vs_planner';

interface GameSlot {
  slotId: number;
  mode: SlotMode;
  controlledSide: 'p1' | 'p2';
  state: MatchState;
  steps: number;
  lastLives: { p1: number; p2: number };
  lastCandCmds: Command[];
  lastActor: 'p1' | 'p2' | null;
  lastSentObs: SerializedObservation | null;
  lastSentCands: SerializedCandidates | null;
  pendingRewards: { p1: number; p2: number };
  seed: number;
  fallbackCount: number;
  gamesDone: number;
  wins: number;
  losses: number;
  draws: number;
}

interface WorkerRequest {
  op: 'reset' | 'step' | 'stats' | 'shutdown';
  slotModes?: SlotMode[];
  controlledSides?: ('p1' | 'p2')[];
  seeds?: number[];
  deckPairs?: Array<[number, number]>;
  actions?: Array<{ slotId: number; actionIdx: number }>;
  deckMode?: 'mixed' | 'pool' | 'random';
}

interface StepResult {
  slotId: number;
  chosenIdx: number;
  fallback: boolean;
}

interface SlotObservation {
  slotId: number;
  gameId: number;
  actor: 'p1' | 'p2';
  reward: number;
  done: boolean;
  terminalOutcome?: { p1: number; p2: number };
  obs: SerializedObservation;
  cands: SerializedCandidates;
}

interface CompletedGame {
  slotId: number;
  gameId: number;
  mode: SlotMode;
  controlledSide: 'p1' | 'p2';
  p1Outcome: number;
  p2Outcome: number;
  steps: number;
  capped: boolean;
}

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]!;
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

function loadDeckPool(poolPath: string): DeckEntry[] {
  if (!fs.existsSync(poolPath)) {
    throw new Error(`training_decks.json not found at ${poolPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(poolPath, 'utf8')) as { decks: DeckEntry[] };
  if (!parsed.decks.length) throw new Error('Deck pool is empty');
  return parsed.decks;
}

function randomLegalDeck(rng: () => number): DeckEntry {
  const phys = [...PHYSICAL_LAND_TYPES];
  for (let outer = 0; outer < 10; outer++) {
    const hero = catalogHeroes[Math.floor(rng() * catalogHeroes.length)]!;
    const pattern = rng();
    let lands: PhysicalLandType[];
    if (pattern < 0.3) {
      const a = phys[Math.floor(rng() * phys.length)]!;
      lands = [a, a, a, a];
    } else if (pattern < 0.7) {
      const a = phys[Math.floor(rng() * phys.length)]!;
      const rest = phys.filter((x) => x !== a);
      const b = rest[Math.floor(rng() * rest.length)]!;
      lands = [a, a, b, b];
    } else if (pattern < 0.88) {
      const a = phys[Math.floor(rng() * phys.length)]!;
      const rest = phys.filter((x) => x !== a);
      const b = rest[Math.floor(rng() * rest.length)]!;
      const c = rest.filter((x) => x !== b)[Math.floor(rng() * (rest.length - 1))]!;
      lands = [a, a, b, c];
    } else {
      const pool = [...phys];
      lands = [];
      for (let i = 0; i < 4; i++) {
        lands.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]!);
      }
    }
    const landSet = new Set<string>(lands);
    const landCounts = new Map<string, number>();
    for (const l of lands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);
    const playable = catalogCards.filter((c) => {
      if (c.type === 'companion') return false;
      if (c.landType === 'rainbow') return true;
      if (!landSet.has(c.landType)) return false;
      const req = c.cost === 0 ? 0 : Math.max(config.landRequirementPerCard, c.cost);
      return (landCounts.get(c.landType) ?? 0) >= req;
    });
    if (playable.length < 15) continue;
    const creatures = playable.filter((c) => c.type === 'creature');
    const picked: string[] = [];
    const counts = new Map<string, number>();
    while (picked.length < config.deckSize) {
      const pool = picked.length < 22 && creatures.length > 0 && rng() < 0.7 ? creatures : playable;
      let added = false;
      for (let t = 0; t < 20; t++) {
        const card = pool[Math.floor(rng() * pool.length)]!;
        const used = counts.get(card.id) ?? 0;
        if (used >= config.copyLimit) continue;
        counts.set(card.id, used + 1);
        picked.push(card.id);
        added = true;
        break;
      }
      if (!added) break;
    }
    if (picked.length !== config.deckSize) continue;
    const issues = validateDeckRules({ heroId: hero.id, lands, cards: picked }, { catalog, config });
    if (issues.length === 0) {
      return { id: `rnd:${hero.id}`, source: 'random', heroId: hero.id, lands, cards: picked };
    }
  }
  throw new Error('Failed to generate random legal deck');
}

function sampleDeck(pool: DeckEntry[], rng: () => number, mode: 'mixed' | 'pool' | 'random'): DeckEntry {
  if (mode === 'pool') return pool[Math.floor(rng() * pool.length)]!;
  if (mode === 'random') return randomLegalDeck(rng);
  return rng() < 0.7 ? pool[Math.floor(rng() * pool.length)]! : randomLegalDeck(rng);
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

function outcomeOf(state: MatchState): { p1: number; p2: number; capped: boolean } {
  if (state.status === 'finished' && state.winners && state.winners.length > 0) {
    const p1Win = state.winners.includes('p1');
    const p2Win = state.winners.includes('p2');
    if (p1Win && !p2Win) return { p1: 1, p2: -1, capped: false };
    if (p2Win && !p1Win) return { p1: -1, p2: 1, capped: false };
    return { p1: 0, p2: 0, capped: false };
  }
  const hpDiff = (state.players.p1?.lives ?? 0) - (state.players.p2?.lives ?? 0);
  if (hpDiff > 0) return { p1: 0.5, p2: -0.5, capped: true };
  if (hpDiff < 0) return { p1: -0.5, p2: 0.5, capped: true };
  return { p1: 0, p2: 0, capped: true };
}

function updateShaping(slot: GameSlot): void {
  const p1Lives = slot.state.players.p1?.lives ?? 0;
  const p2Lives = slot.state.players.p2?.lives ?? 0;
  const dp1 = p1Lives - slot.lastLives.p1;
  const dp2 = p2Lives - slot.lastLives.p2;
  slot.pendingRewards.p1 += HP_DELTA_SHAPING * (dp1 - dp2);
  slot.pendingRewards.p2 += HP_DELTA_SHAPING * (dp2 - dp1);
  slot.lastLives.p1 = p1Lives;
  slot.lastLives.p2 = p2Lives;
}

function filterStrictlyLegal(
  state: MatchState,
  actor: 'p1' | 'p2',
  cands: Command[],
): Command[] {
  if (cands.length <= 1 || state.status === 'mulligan') return cands;
  const { masked } = maskStateForBot(state, actor, deps);
  const filtered: Command[] = [];
  for (const cmd of cands) {
    if (applyCommand(masked, cmd as DomainCommand, deps).ok) {
      filtered.push(cmd);
    }
  }
  return filtered.length > 0 ? filtered : cands;
}

function applyFirstValid(
  slot: GameSlot,
  candidates: Command[],
): number {
  for (let i = 0; i < candidates.length; i++) {
    const res = applyCommand(slot.state, candidates[i] as DomainCommand, deps);
    if (res.ok) {
      if (i > 0) slot.fallbackCount++;
      slot.state = res.state;
      slot.steps++;
      updateShaping(slot);
      return i;
    }
  }
  return -1;
}

function createSlotState(
  pool: DeckEntry[],
  rng: () => number,
  seed: number,
  deckMode: 'mixed' | 'pool' | 'random',
  deckPair?: [number, number],
): MatchState {
  const d1 = deckPair ? pool[Math.abs(deckPair[0]) % pool.length]! : sampleDeck(pool, rng, deckMode);
  const d2 = deckPair ? pool[Math.abs(deckPair[1]) % pool.length]! : sampleDeck(pool, rng, deckMode);
  return createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'P1', heroId: d1.heroId, deck: [...d1.cards], lands: [...d1.lands] },
      { id: 'p2', nickname: 'P2', heroId: d2.heroId, deck: [...d2.cards], lands: [...d2.lands] },
    ],
    seed,
  }).state;
}

function advanceSlotUntilDecision(
  slot: GameSlot,
  pool: DeckEntry[],
  rng: () => number,
  deckMode: 'mixed' | 'pool' | 'random',
  completedOut: CompletedGame[],
): SlotObservation | null {
  while (true) {
    if (slot.state.status === 'finished' || slot.steps >= MAX_STEPS_PER_GAME) {
      const res = outcomeOf(slot.state);
      completedOut.push({
        slotId: slot.slotId,
        gameId: slot.gamesDone,
        mode: slot.mode,
        controlledSide: slot.controlledSide,
        p1Outcome: res.p1,
        p2Outcome: res.p2,
        steps: slot.steps,
        capped: res.capped,
      });
      slot.gamesDone++;
      const ctrlOut = slot.controlledSide === 'p1' ? res.p1 : res.p2;
      if (ctrlOut > 0) slot.wins++;
      else if (ctrlOut < 0) slot.losses++;
      else slot.draws++;

      // Auto-reset slot for next continuous game.
      slot.seed = (slot.seed + 7919) >>> 0;
      slot.state = createSlotState(pool, rng, slot.seed, deckMode);
      slot.steps = 0;
      slot.lastLives = {
        p1: slot.state.players.p1?.lives ?? 25,
        p2: slot.state.players.p2?.lives ?? 25,
      };
      slot.pendingRewards = { p1: 0, p2: 0 };
      slot.lastActor = null;
      slot.lastCandCmds = [];
      continue;
    }

    const actor = actorOf(slot.state);
    if (!actor) {
      slot.steps = MAX_STEPS_PER_GAME;
      continue;
    }

    const view: PlayerView = viewFor(deps, slot.state, actor, { journal: [] });
    const isInternalOpponent =
      slot.mode !== 'selfplay' && actor !== slot.controlledSide;

    if (isInternalOpponent) {
      const cands =
        slot.mode === 'vs_planner'
          ? planBotCandidates(slot.state, actor, view, deps)
          : decideBotCandidates(view, deps);
      if (applyFirstValid(slot, cands) < 0) {
        slot.steps = MAX_STEPS_PER_GAME;
      }
      continue;
    }

    const rawCands =
      slot.state.status === 'mulligan'
        ? [
            { type: 'keep_hand', player: actor } as Command,
            { type: 'mulligan', player: actor } as Command,
          ]
        : filterStrictlyLegal(slot.state, actor, decideBotCandidates(view, deps));

    if (rawCands.length === 0) {
      slot.steps = MAX_STEPS_PER_GAME;
      continue;
    }

    // Auto-advance forced single decisions (no choice to learn).
    if (rawCands.length === 1) {
      if (applyFirstValid(slot, rawCands) < 0) {
        slot.steps = MAX_STEPS_PER_GAME;
      }
      continue;
    }

    const truncated = rawCands.slice(0, MAX_CANDS);
    const encObs = serializeObservation(encodeObservation(view, deps, DEFAULT_CARD_VOCAB));
    const encCands = serializeCandidates(encodeCandidates(view, truncated, deps, DEFAULT_CARD_VOCAB));
    const reward = slot.pendingRewards[actor];
    slot.pendingRewards[actor] = 0;
    slot.lastActor = actor;
    slot.lastCandCmds = truncated;
    slot.lastSentObs = encObs;
    slot.lastSentCands = encCands;
    return {
      slotId: slot.slotId,
      gameId: slot.gamesDone,
      actor,
      reward,
      done: false,
      obs: encObs,
      cands: encCands,
    };
  }
}

function collectBcGames(
  pool: DeckEntry[],
  games: number,
  seed: number,
  outPath: string,
  deckMode: 'mixed' | 'pool' | 'random',
  teacherMode: 'planner' | 'hybrid',
  policyPath: string,
): void {
  const policyModel =
    teacherMode === 'hybrid'
      ? loadQuantizedPolicy(
          JSON.parse(fs.readFileSync(policyPath, 'utf8')) as QuantizedPolicyModelJSON,
          DEFAULT_CARD_VOCAB,
        )
      : null;
  const rng = mulberry32(seed);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const ws = fs.createWriteStream(outPath, { encoding: 'utf8' });
  let totalDecisions = 0;
  let cappedGames = 0;
  let fallbackCount = 0;
  const t0 = performance.now();

  for (let g = 0; g < games; g++) {
    const d1 = sampleDeck(pool, rng, deckMode);
    const d2 = sampleDeck(pool, rng, deckMode);
    let state = createMatch(deps, {
      players: [
        { id: 'p1', nickname: 'T1', heroId: d1.heroId, deck: [...d1.cards], lands: [...d1.lands] },
        { id: 'p2', nickname: 'T2', heroId: d2.heroId, deck: [...d2.cards], lands: [...d2.lands] },
      ],
      seed: seed + g * 131,
    }).state;

    const traj: Array<{
      actor: 'p1' | 'p2';
      obs: SerializedObservation;
      cands: SerializedCandidates;
      teacherIdx: number;
    }> = [];
    let steps = 0;

    while (state.status !== 'finished' && steps < MAX_STEPS_PER_GAME) {
      const actor = actorOf(state);
      if (!actor) break;
      const view = viewFor(deps, state, actor, { journal: [] });
      const rawCands =
        state.status === 'mulligan'
          ? ([
              { type: 'keep_hand', player: actor },
              { type: 'mulligan', player: actor },
            ] as Command[])
          : filterStrictlyLegal(state, actor, decideBotCandidates(view, deps));
      if (rawCands.length === 0) break;

      const teacherCands =
        state.status === 'mulligan' && teacherMode === 'planner'
          ? decideBotCandidates(view, deps)
          : planBotCandidates(state, actor, view, deps, { policyModel });
      const chosen = teacherCands[0] ?? rawCands[0]!;
      const chosenKey = JSON.stringify(chosen);

      const truncated = rawCands.slice(0, MAX_CANDS);
      const teacherIdx = truncated.findIndex((c) => JSON.stringify(c) === chosenKey);

      if (truncated.length >= 2 && teacherIdx >= 0) {
        traj.push({
          actor,
          obs: serializeObservation(encodeObservation(view, deps, DEFAULT_CARD_VOCAB)),
          cands: serializeCandidates(encodeCandidates(view, truncated, deps, DEFAULT_CARD_VOCAB)),
          teacherIdx,
        });
      }

      let applied = false;
      for (let i = 0; i < teacherCands.length; i++) {
        const res = applyCommand(state, teacherCands[i] as DomainCommand, deps);
        if (res.ok) {
          if (i > 0) fallbackCount++;
          state = res.state;
          applied = true;
          break;
        }
      }
      if (!applied) break;
      steps++;
    }

    const out = outcomeOf(state);
    if (out.capped) cappedGames++;
    for (const rec of traj) {
      const outcome = rec.actor === 'p1' ? out.p1 : out.p2;
      ws.write(
        `${JSON.stringify({ obs: rec.obs, cands: rec.cands, teacherIdx: rec.teacherIdx, outcome })}\n`,
      );
      totalDecisions++;
    }
  }

  ws.end();
  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  console.log(
    `BC collected (${teacherMode}): games=${games}, decisions=${totalDecisions}, capped=${cappedGames}, fallbacks=${fallbackCount}, elapsed=${elapsed}s, out=${outPath}`,
  );
}

function writeFrame(socket: net.Socket, obj: unknown): void {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  socket.write(header);
  socket.write(payload);
}

function startTcpServer(
  pool: DeckEntry[],
  port: number,
  numSlots: number,
  seed: number,
  deckMode: 'mixed' | 'pool' | 'random',
): void {
  const rng = mulberry32(seed);
  let slots: GameSlot[] = [];
  let activeDeckMode: 'mixed' | 'pool' | 'random' = deckMode;

  const initSlots = (
    modes?: SlotMode[],
    sides?: ('p1' | 'p2')[],
    seeds?: number[],
    deckPairs?: Array<[number, number]>,
  ) => {
    slots = [];
    for (let i = 0; i < numSlots; i++) {
      const sSeed = seeds?.[i] ?? (seed + i * 9973) >>> 0;
      const st = createSlotState(pool, rng, sSeed, activeDeckMode, deckPairs?.[i]);
      slots.push({
        slotId: i,
        mode: modes?.[i] ?? 'selfplay',
        controlledSide: sides?.[i] ?? (i % 2 === 0 ? 'p1' : 'p2'),
        state: st,
        steps: 0,
        lastLives: { p1: st.players.p1?.lives ?? 25, p2: st.players.p2?.lives ?? 25 },
        lastCandCmds: [],
        lastActor: null,
        lastSentObs: null,
        lastSentCands: null,
        pendingRewards: { p1: 0, p2: 0 },
        seed: sSeed,
        fallbackCount: 0,
        gamesDone: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      });
    }
  };

  initSlots();

  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    let recvBuf = Buffer.alloc(0);

    const handleReq = (req: WorkerRequest) => {
      if (req.op === 'shutdown') {
        writeFrame(socket, { ok: true, shuttingDown: true });
        socket.end();
        server.close(() => process.exit(0));
        return;
      }
      if (req.op === 'stats') {
        const totals = slots.reduce(
          (acc, s) => {
            acc.gamesDone += s.gamesDone;
            acc.fallbackCount += s.fallbackCount;
            acc.wins += s.wins;
            acc.losses += s.losses;
            acc.draws += s.draws;
            return acc;
          },
          { gamesDone: 0, fallbackCount: 0, wins: 0, losses: 0, draws: 0 },
        );
        writeFrame(socket, { ok: true, ...totals });
        return;
      }
      if (req.op === 'reset') {
        if (req.deckMode) activeDeckMode = req.deckMode;
        initSlots(req.slotModes, req.controlledSides, req.seeds, req.deckPairs);
        const observations: SlotObservation[] = [];
        const completed: CompletedGame[] = [];
        for (const slot of slots) {
          const obs = advanceSlotUntilDecision(slot, pool, rng, activeDeckMode, completed);
          if (obs) observations.push(obs);
        }
        writeFrame(socket, { ok: true, vocabHash: DEFAULT_CARD_VOCAB.vocabHash, observations, completed });
        return;
      }
      if (req.op === 'step') {
        const completed: CompletedGame[] = [];
        const observations: SlotObservation[] = [];
        const stepResults: StepResult[] = [];
        for (const act of req.actions ?? []) {
          const slot = slots[act.slotId];
          if (!slot || slot.lastCandCmds.length === 0) continue;
          const idx = Math.max(0, Math.min(act.actionIdx, slot.lastCandCmds.length - 1));
          const ordered = [
            slot.lastCandCmds[idx]!,
            ...slot.lastCandCmds.filter((_, i) => i !== idx),
          ];
          const usedIdx = applyFirstValid(slot, ordered);
          if (usedIdx < 0) {
            slot.steps = MAX_STEPS_PER_GAME;
          }
          stepResults.push({ slotId: act.slotId, chosenIdx: idx, fallback: usedIdx !== 0 });
          slot.lastCandCmds = [];
          const obs = advanceSlotUntilDecision(slot, pool, rng, activeDeckMode, completed);
          if (obs) observations.push(obs);
        }
        writeFrame(socket, { ok: true, observations, completed, stepResults });
        return;
      }
      writeFrame(socket, { ok: false, error: `Unknown op: ${String((req as { op?: string }).op)}` });
    };

    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      while (recvBuf.length >= 4) {
        const len = recvBuf.readUInt32LE(0);
        if (recvBuf.length < 4 + len) break;
        const body = recvBuf.subarray(4, 4 + len).toString('utf8');
        recvBuf = recvBuf.subarray(4 + len);
        try {
          handleReq(JSON.parse(body) as WorkerRequest);
        } catch (err) {
          writeFrame(socket, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }
    });
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(
      `TS RL worker listening on 127.0.0.1:${port} (slots=${numSlots}, vocabHash=${DEFAULT_CARD_VOCAB.vocabHash}, pool=${pool.length})`,
    );
  });
}

const SCRATCH_DIR =
  process.env.RL_SCRATCH_DIR ||
  'C:\\Users\\dankk\\.gemini\\antigravity\\brain\\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\\scratch\\rl-runs';
const poolPath = getArg('--decks', path.join(SCRATCH_DIR, 'training_decks.json'));
const seed = Number(getArg('--seed', '12345'));
const deckMode = getArg('--deck-mode', 'mixed') as 'mixed' | 'pool' | 'random';
const pool = loadDeckPool(poolPath);

if (hasFlag('--collect-bc')) {
  const games = Number(getArg('--games', '160'));
  const outPath = getArg('--out', path.join(SCRATCH_DIR, 'bc_smoke.jsonl'));
  const teacherMode = getArg('--teacher', 'planner') as 'planner' | 'hybrid';
  const policyPath = getArg('--policy', '');
  if (teacherMode === 'hybrid' && !policyPath) {
    throw new Error('--policy <int8.json> is required when --teacher hybrid');
  }
  collectBcGames(pool, games, seed, outPath, deckMode, teacherMode, policyPath);
} else {
  const port = Number(getArg('--port', '19101'));
  const numSlots = Number(getArg('--slots', '12'));
  startTcpServer(pool, port, numSlots, seed, deckMode);
}
