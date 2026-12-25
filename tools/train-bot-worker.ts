import { parentPort } from 'node:worker_threads';
import {
  applyCommand,
  createMatch,
  validateDeckRules,
  type Command as DomainCommand,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { cards, catalog, heroes, officialDecks } from '@card-wars/content';
import { config } from '../apps/server/src/config';
import {
  decideBotCandidates,
  planBotCandidates,
  type BotEvalWeights,
} from '../apps/server/src/bot';

type PhysicalLand = Exclude<LandType, 'rainbow'>;

const PHYSICAL_LANDS: PhysicalLand[] = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'];
const MAX_STEPS_PER_GAME = 220;
const MAX_PAIRS_CARDS_PER_PLAYER = 16;

interface DeckSpec {
  heroId: string;
  lands: PhysicalLand[];
  cards: string[];
}

type StatsJob = {
  job: 'stats';
  count: number;
  seedOffset: number;
  mode: 'fast' | 'planner';
  seedDecks?: DeckSpec[];
};

type SpsaEvalJob = {
  job: 'spsa_eval';
  pairsCount: number;
  seedOffset: number;
  weightsA: BotEvalWeights;
  weightsB: BotEvalWeights;
};

type WorkerJob = StatsJob | SpsaEvalJob;

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rand: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

const cardsByLand = new Map<LandType, string[]>();
for (const c of cards) {
  if (c.type === 'companion') continue;
  const list = cardsByLand.get(c.landType) ?? [];
  list.push(c.id);
  cardsByLand.set(c.landType, list);
}

const officialSpecs: DeckSpec[] = officialDecks.map((od) => ({
  heroId: od.heroId,
  lands: [...od.lands] as PhysicalLand[],
  cards: [...od.deck],
}));

function buildThematicDeck(
  rand: () => number,
  heroIdx: number,
  landA: PhysicalLand,
  landB?: PhysicalLand,
): DeckSpec {
  const hero = heroes[heroIdx % heroes.length]!;
  const lands: PhysicalLand[] = landB
    ? [landA, landA, landB, landB]
    : [landA, landA, landA, landA];

  const rainbowPool = cardsByLand.get('rainbow') ?? [];
  const primaryPool = cardsByLand.get(landA) ?? [];
  const secondaryPool = landB ? (cardsByLand.get(landB) ?? []) : [];

  const counts = new Map<string, number>();
  const deck: string[] = [];

  const tryAddPool = (pool: string[], targetAdd: number) => {
    const shuffled = shuffle(pool, rand);
    let added = 0;
    for (const cid of shuffled) {
      if (deck.length >= config.deckSize || added >= targetAdd) break;
      const meta = catalog.getCard(cid);
      if (!meta || meta.type === 'companion') continue;
      // Bias slightly toward playable low-cost cards for better games
      const maxCopies = meta.cost <= 2 ? (rand() < 0.65 ? 3 : 2) : (rand() < 0.45 ? 2 : 1);
      for (let k = 0; k < maxCopies && deck.length < config.deckSize && added < targetAdd; k++) {
        const cur = counts.get(cid) ?? 0;
        if (cur >= config.copyLimit) break;
        counts.set(cid, cur + 1);
        deck.push(cid);
        added++;
      }
    }
  };

  if (landB) {
    tryAddPool(primaryPool, 13);
    tryAddPool(secondaryPool, 13);
    tryAddPool(rainbowPool, 14);
  } else {
    tryAddPool(primaryPool, 24);
    tryAddPool(rainbowPool, 16);
  }

  // Fallback fill to 40 if a land pool is small.
  if (deck.length < config.deckSize) {
    tryAddPool(rainbowPool, config.deckSize - deck.length);
  }
  if (deck.length < config.deckSize) {
    tryAddPool(primaryPool, config.deckSize - deck.length);
  }
  if (deck.length < config.deckSize && landB) {
    tryAddPool(secondaryPool, config.deckSize - deck.length);
  }

  return { heroId: hero.id, lands, cards: deck };
}

function mutateDeck(base: DeckSpec, rand: () => number): DeckSpec {
  const landSet = new Set(base.lands);
  const pool: string[] = [...(cardsByLand.get('rainbow') ?? [])];
  for (const lt of landSet) {
    pool.push(...(cardsByLand.get(lt) ?? []));
  }
  const nextCards = [...base.cards];
  const counts = new Map<string, number>();
  for (const cid of nextCards) counts.set(cid, (counts.get(cid) ?? 0) + 1);

  const swaps = 2 + Math.floor(rand() * 3);
  for (let i = 0; i < swaps && nextCards.length > 0 && pool.length > 0; i++) {
    const idx = Math.floor(rand() * nextCards.length);
    const removed = nextCards[idx]!;
    const replacement = pool[Math.floor(rand() * pool.length)]!;
    const cur = counts.get(replacement) ?? 0;
    if (cur >= config.copyLimit) continue;
    counts.set(removed, Math.max(0, (counts.get(removed) ?? 1) - 1));
    counts.set(replacement, cur + 1);
    nextCards[idx] = replacement;
  }

  const candidate: DeckSpec = { heroId: base.heroId, lands: [...base.lands], cards: nextCards };
  const issues = validateDeckRules(candidate, { config, catalog });
  return issues.length === 0 ? candidate : base;
}

function pickDeck(rand: () => number, gameIdx: number, seedDecks?: DeckSpec[]): DeckSpec {
  const r = rand();
  if (r < 0.30) {
    return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
  }
  if (seedDecks && seedDecks.length > 0 && r < 0.50) {
    return mutateDeck(seedDecks[Math.floor(rand() * seedDecks.length)]!, rand);
  }
  const landA = PHYSICAL_LANDS[Math.floor(rand() * PHYSICAL_LANDS.length)]!;
  const landB = rand() < 0.55
    ? PHYSICAL_LANDS.filter((l) => l !== landA)[Math.floor(rand() * (PHYSICAL_LANDS.length - 1))]
    : undefined;
  const spec = buildThematicDeck(rand, gameIdx + Math.floor(rand() * heroes.length), landA, landB);
  const issues = validateDeckRules(spec, { config, catalog });
  if (issues.length === 0) return spec;
  return officialSpecs[Math.floor(rand() * officialSpecs.length)]!;
}

function bumpStat(map: Map<string, [number, number]>, key: string, won: boolean): void {
  const entry = map.get(key);
  if (entry) {
    if (won) entry[0] += 1;
    entry[1] += 1;
  } else {
    map.set(key, [won ? 1 : 0, 1]);
  }
}

function actorOf(state: MatchState): string | null {
  if (state.status === 'mulligan') {
    return state.order.find((pid) => state.mulliganDecisions[pid] === undefined) ?? null;
  }
  if (state.pending) return state.pending.player;
  if (state.status === 'running') {
    return state.activePlayers.find((pid) => !state.players[pid]!.battleReady) ?? null;
  }
  return null;
}

function runStatsJob(job: StatsJob) {
  const rand = makeRng(job.seedOffset);
  const deps = { config, catalog };
  const cardPlayed = new Map<string, [number, number]>();
  const cardBoard = new Map<string, [number, number]>();
  const pairs = new Map<string, [number, number]>();
  const winnersPool: DeckSpec[] = [];
  let gamesPlayed = 0;
  let errors = 0;

  for (let g = 0; g < job.count; g++) {
    const d1 = pickDeck(rand, g * 2, job.seedDecks ?? (winnersPool.length >= 4 ? winnersPool : undefined));
    const d2 = pickDeck(rand, g * 2 + 1, job.seedDecks ?? (winnersPool.length >= 4 ? winnersPool : undefined));
    const seed = ((job.seedOffset + g * 2654435761) >>> 0) || 1;

    let state: MatchState;
    try {
      state = createMatch(deps, {
        players: [
          { id: 'p1', nickname: 'A', heroId: d1.heroId, lands: d1.lands, deck: d1.cards },
          { id: 'p2', nickname: 'B', heroId: d2.heroId, lands: d2.lands, deck: d2.cards },
        ],
        seed,
      }).state;
    } catch {
      errors++;
      continue;
    }

    const playedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
    const survivedIds: Record<string, Set<string>> = { p1: new Set(), p2: new Set() };
    let prevTurn = state.turn;
    let steps = 0;

    while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
      if (state.turn > prevTurn) {
        prevTurn = state.turn;
        for (const pid of ['p1', 'p2'] as const) {
          for (const z of state.players[pid]!.zones) {
            if (z.creature) {
              const inst = state.instances[z.creature];
              if (inst) survivedIds[pid]!.add(inst.cardId);
            }
            const bIds = z.buildings?.length ? z.buildings : (z.building ? [z.building] : []);
            for (const bId of bIds) {
              const inst = state.instances[bId];
              if (inst) survivedIds[pid]!.add(inst.cardId);
            }
          }
        }
      }

      const actor = actorOf(state);
      if (!actor) break;
      const view = viewFor(deps, state, actor);
      const cands = job.mode === 'planner' && state.status === 'running'
        ? planBotCandidates(state, actor, view, deps)
        : decideBotCandidates(view, deps);

      let moved = false;
      for (const cmd of cands) {
        const res = applyCommand(state, cmd as DomainCommand, deps);
        if (res.ok) {
          if (cmd.type === 'play_card') {
            const inst = state.instances[cmd.instanceId];
            if (inst) playedIds[actor]!.add(inst.cardId);
          }
          state = res.state;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }

    gamesPlayed++;
    if (parentPort && gamesPlayed % 25 === 0) {
      parentPort.postMessage({ type: 'progress', done: gamesPlayed, total: job.count });
    }
    const winner = state.winners?.[0] ?? null;
    if (winner === 'p1' && winnersPool.length < 16) winnersPool.push(d1);
    else if (winner === 'p2' && winnersPool.length < 16) winnersPool.push(d2);

    if (winner !== 'p1' && winner !== 'p2') continue;
    for (const pid of ['p1', 'p2'] as const) {
      const won = winner === pid;
      const pList = [...playedIds[pid]!];
      for (const cid of pList) bumpStat(cardPlayed, cid, won);
      for (const cid of survivedIds[pid]!) bumpStat(cardBoard, cid, won);
      const capped = pList.slice(0, MAX_PAIRS_CARDS_PER_PLAYER).sort();
      for (let i = 0; i < capped.length; i++) {
        for (let j = i + 1; j < capped.length; j++) {
          bumpStat(pairs, `${capped[i]!}|${capped[j]!}`, won);
        }
      }
    }
  }

  return {
    cardPlayed: Object.fromEntries(cardPlayed.entries()),
    cardBoard: Object.fromEntries(cardBoard.entries()),
    pairs: Object.fromEntries(pairs.entries()),
    gamesPlayed,
    errors,
  };
}

function runSpsaEvalJob(job: SpsaEvalJob) {
  const rand = makeRng(job.seedOffset);
  const depsA = { config, catalog, evalWeights: job.weightsA };
  const depsB = { config, catalog, evalWeights: job.weightsB };
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalMs = 0;
  let calls = 0;

  for (let i = 0; i < job.pairsCount; i++) {
    const deck = officialSpecs[i % officialSpecs.length]!;
    const seed = ((job.seedOffset + i * 7919) >>> 0) || 1;
    // Play mirrored pair (A as p1, then A as p2) to cancel first-player advantage.
    for (const aIsP1 of [true, false]) {
      let state = createMatch({ config, catalog }, {
        players: [
          { id: 'p1', nickname: 'A', heroId: deck.heroId, lands: deck.lands, deck: deck.cards },
          { id: 'p2', nickname: 'B', heroId: deck.heroId, lands: deck.lands, deck: deck.cards },
        ],
        seed: seed + (rand() > 2 ? 1 : 0),
      }).state;

      let steps = 0;
      while (state.status !== 'finished' && steps++ < MAX_STEPS_PER_GAME) {
        const actor = actorOf(state);
        if (!actor) break;
        const isA = (actor === 'p1') === aIsP1;
        const deps = isA ? depsA : depsB;
        const view = viewFor(deps, state, actor);
        let cands;
        if (state.status === 'running') {
          const t0 = performance.now();
          cands = planBotCandidates(state, actor, view, deps);
          totalMs += performance.now() - t0;
          calls++;
        } else {
          cands = decideBotCandidates(view, deps);
        }
        let moved = false;
        for (const cmd of cands) {
          const res = applyCommand(state, cmd as DomainCommand, deps);
          if (res.ok) {
            state = res.state;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }

      const winner = state.winners?.[0] ?? null;
      if (!winner) draws++;
      else if ((winner === 'p1') === aIsP1) winsA++;
      else winsB++;
    }
  }

  return { winsA, winsB, draws, totalMs, calls };
}

if (parentPort) {
  parentPort.on('message', (msg: WorkerJob) => {
    try {
      const result = msg.job === 'stats' ? runStatsJob(msg) : runSpsaEvalJob(msg);
      parentPort!.postMessage({ ok: true, result });
    } catch (err) {
      parentPort!.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
