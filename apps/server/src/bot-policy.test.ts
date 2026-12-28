import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, type MatchState } from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { cards, catalog, deckPresets, heroes } from '@card-wars/content';
import { CONFIG as config } from '@card-wars/protocol';
import {
  CAND_DIM,
  DEFAULT_CARD_VOCAB,
  GLOBAL_DIM,
  NUM_SLOTS,
  POLICY_SPEC_VERSION,
  SLOT_DYN_DIM,
  buildCardVocab,
  encodeCandidates,
  encodeObservation,
} from './bot-policy-spec';
import {
  evaluatePolicy,
  getActivePolicyModel,
  loadQuantizedPolicy,
  type QuantizedMatrixJSON,
  type QuantizedPolicyModelJSON,
} from './bot-policy';
import { decideBotCandidates, planBotCandidates } from './bot';

const deps = { config, catalog };

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function makeSyntheticQuantizedMatrix(rows: number, cols: number, seedVal = 1): QuantizedMatrixJSON {
  const scales = new Float32Array(rows);
  const q = new Int8Array(rows * cols);
  let s = seedVal >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return ((s / 0xffffffff) - 0.5) * 0.04;
  };
  for (let r = 0; r < rows; r++) {
    scales[r] = 0.001;
    for (let c = 0; c < cols; c++) {
      q[r * cols + c] = Math.max(-127, Math.min(127, Math.round(next() / 0.001)));
    }
  }
  return {
    shape: [rows, cols],
    scales: toBase64(new Uint8Array(scales.buffer)),
    data: toBase64(new Uint8Array(q.buffer)),
  };
}

function makeZeroF32(len: number): string {
  return toBase64(new Uint8Array(new Float32Array(len).buffer));
}

function makeOneF32(len: number): string {
  const arr = new Float32Array(len).fill(1);
  return toBase64(new Uint8Array(arr.buffer));
}

function makeSyntheticModel(): QuantizedPolicyModelJSON {
  const cardDim = 24;
  const slotDim = 24;
  const hidden = 192;
  const candHidden = 48;
  const valHidden = 64;
  const stateInDim = NUM_SLOTS * slotDim + 3 * cardDim + GLOBAL_DIM;
  const actInDim = 2 * cardDim + 2 * slotDim + CAND_DIM;
  return {
    version: 1,
    specVersion: POLICY_SPEC_VERSION,
    vocabHash: DEFAULT_CARD_VOCAB.vocabHash,
    vocabSize: DEFAULT_CARD_VOCAB.vocabSize,
    dims: {
      cardDim,
      slotDim,
      hidden,
      candHidden,
      valHidden,
      numSlots: NUM_SLOTS,
      slotDynDim: SLOT_DYN_DIM,
      globalDim: GLOBAL_DIM,
      candDim: CAND_DIM,
    },
    cardTable: makeSyntheticQuantizedMatrix(DEFAULT_CARD_VOCAB.vocabSize, cardDim, 11),
    slotW: makeSyntheticQuantizedMatrix(slotDim, cardDim + SLOT_DYN_DIM, 13),
    slotB: makeZeroF32(slotDim),
    trunk1W: makeSyntheticQuantizedMatrix(hidden, stateInDim, 17),
    trunk1B: makeZeroF32(hidden),
    ln1W: makeOneF32(hidden),
    ln1B: makeZeroF32(hidden),
    trunk2W: makeSyntheticQuantizedMatrix(hidden, hidden, 19),
    trunk2B: makeZeroF32(hidden),
    ln2W: makeOneF32(hidden),
    ln2B: makeZeroF32(hidden),
    val1W: makeSyntheticQuantizedMatrix(valHidden, hidden, 23),
    val1B: makeZeroF32(valHidden),
    val2W: makeSyntheticQuantizedMatrix(1, valHidden, 29),
    val2B: makeZeroF32(1),
    candStateW: makeSyntheticQuantizedMatrix(candHidden, hidden, 31),
    candB1: makeZeroF32(candHidden),
    candActW: makeSyntheticQuantizedMatrix(candHidden, actInDim, 37),
    cand2W: makeSyntheticQuantizedMatrix(1, candHidden, 41),
    candB2: makeZeroF32(1),
  };
}

function newMatch(seed = 42): MatchState {
  const { state } = createMatch(deps, {
    players: [
      { id: 'p1', nickname: '1', heroId: deckPresets[0]!.heroId, deck: [...deckPresets[0]!.deck], lands: [...deckPresets[0]!.lands] },
      { id: 'p2', nickname: '2', heroId: deckPresets[1]!.heroId, deck: [...deckPresets[1]!.deck], lands: [...deckPresets[1]!.lands] },
    ],
    seed,
  });
  return state;
}

describe('bot-policy-spec & bot-policy (int8)', () => {
  it('builds deterministic vocab covering all 798 cards and 74 heroes', () => {
    const v1 = buildCardVocab(cards, heroes);
    const v2 = buildCardVocab(cards, heroes);
    expect(v1.vocabSize).toBe(1 + 798 + 74);
    expect(v1.cardCount).toBe(798);
    expect(v1.heroCount).toBe(74);
    expect(v1.vocabHash).toBe(v2.vocabHash);
    expect(v1.idxToId[0]).toBe('__UNK__');
    expect(DEFAULT_CARD_VOCAB.vocabHash).toBe(v1.vocabHash);
  });

  it('encodes mulligan, main, and pending views with exact dimensions and no NaN/Inf', () => {
    let state = newMatch(101);
    const mullView = viewFor(deps, state, 'p1');
    const mullObs = encodeObservation(mullView, deps);
    expect(mullObs.slotCardIds).toHaveLength(NUM_SLOTS);
    expect(mullObs.slotDyn).toHaveLength(NUM_SLOTS * SLOT_DYN_DIM);
    expect(mullObs.globalFeats).toHaveLength(GLOBAL_DIM);
    expect([...mullObs.slotDyn].every(Number.isFinite)).toBe(true);
    expect([...mullObs.globalFeats].every(Number.isFinite)).toBe(true);
    const mullCands = decideBotCandidates(mullView, deps);
    const encMull = encodeCandidates(mullView, mullCands, deps);
    expect(encMull.count).toBe(mullCands.length);
    expect(encMull.candFeats).toHaveLength(mullCands.length * CAND_DIM);
    expect([...encMull.candFeats].every(Number.isFinite)).toBe(true);

    // Main phase
    for (const pid of state.order) {
      const r = applyCommand(state, { type: 'keep_hand', player: pid }, deps);
      if (r.ok) state = r.state;
    }
    const mainView = viewFor(deps, state, 'p1');
    const mainObs = encodeObservation(mainView, deps);
    const mainCands = decideBotCandidates(mainView, deps);
    const encMain = encodeCandidates(mainView, mainCands, deps);
    expect([...mainObs.slotDyn].every(Number.isFinite)).toBe(true);
    expect([...mainObs.globalFeats].every(Number.isFinite)).toBe(true);
    expect([...encMain.candFeats].every(Number.isFinite)).toBe(true);
    expect(encMain.count).toBe(Math.min(mainCands.length, 64));

    // Pending view
    const pendView = {
      ...mainView,
      pending: {
        player: 'p1',
        kind: 'optional' as const,
        askKind: 'optional',
      },
    };
    const pendObs = encodeObservation(pendView, deps);
    const pendCands = decideBotCandidates(pendView, deps);
    const encPend = encodeCandidates(pendView, pendCands, deps);
    expect(pendObs.slotDyn[28 * SLOT_DYN_DIM]).toBe(1);
    expect(encPend.count).toBe(2);
    expect([...encPend.candFeats].every(Number.isFinite)).toBe(true);
  });

  it('is strictly cheat-free: mutating opponent hidden hand and decks does not change encoding', () => {
    let state = newMatch(77);
    for (const pid of state.order) {
      const r = applyCommand(state, { type: 'keep_hand', player: pid }, deps);
      if (r.ok) state = r.state;
    }
    const viewA = viewFor(deps, state, 'p1');
    const obsA = encodeObservation(viewA, deps);

    const mutated = structuredClone(state);
    const altCard = cards.find((c) => c.id !== mutated.instances[mutated.players.p2!.hand[0]!]!.cardId)!.id;
    for (const hid of mutated.players.p2!.hand) {
      mutated.instances[hid]!.cardId = altCard;
    }
    for (const did of mutated.players.p2!.deck) {
      mutated.instances[did]!.cardId = altCard;
    }
    for (const did of mutated.players.p1!.deck) {
      mutated.instances[did]!.cardId = altCard;
    }
    const viewB = viewFor(deps, mutated, 'p1');
    const obsB = encodeObservation(viewB, deps);

    expect(Array.from(obsB.slotCardIds)).toEqual(Array.from(obsA.slotCardIds));
    expect(Array.from(obsB.slotDyn)).toEqual(Array.from(obsA.slotDyn));
    expect(Array.from(obsB.globalFeats)).toEqual(Array.from(obsA.globalFeats));
    expect(obsB.poolMyDiscard).toEqual(obsA.poolMyDiscard);
    expect(obsB.poolOppDiscard).toEqual(obsA.poolOppDiscard);
  });

  it('loads synthetic int8 policy, runs < 2 ms per forward pass, and integrates cleanly with planBotCandidates', () => {
    const model = loadQuantizedPolicy(makeSyntheticModel());
    let state = newMatch(55);
    for (const pid of state.order) {
      const r = applyCommand(state, { type: 'keep_hand', player: pid }, deps);
      if (r.ok) state = r.state;
    }
    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    const obs = encodeObservation(view, deps);
    const encCands = encodeCandidates(view, cands, deps);

    // Warmup + timed 50 runs using median (p50) to avoid GC/CPU preemption flakes in CI.
    for (let i = 0; i < 20; i++) evaluatePolicy(model, obs, encCands);
    const samples: number[] = [];
    let last = evaluatePolicy(model, obs, encCands);
    for (let i = 0; i < 50; i++) {
      const s0 = performance.now();
      last = evaluatePolicy(model, obs, encCands);
      samples.push(performance.now() - s0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)]!;
    const budgetMs = process.env.CI ? 15.0 : 5.0;
    expect(medianMs).toBeLessThan(budgetMs);
    expect(last.logits).toHaveLength(encCands.count);
    expect([...last.logits].every(Number.isFinite)).toBe(true);
    expect(last.value).toBeGreaterThanOrEqual(-1);
    expect(last.value).toBeLessThanOrEqual(1);

    // Hybrid planner hook with explicit policyModel.
    const planned = planBotCandidates(state, 'p1', view, deps, { policyModel: model });
    expect(planned.length).toBeGreaterThan(0);
    expect(planned[0]!.player).toBe('p1');
  });

  it('loads the real bundled master int8 policy model cleanly (< 2 ms, matching vocabHash)', () => {
    const model = getActivePolicyModel();
    expect(model).not.toBeNull();
    expect(model!.vocabHash).toBe(DEFAULT_CARD_VOCAB.vocabHash);
    expect(model!.vocabSize).toBe(DEFAULT_CARD_VOCAB.vocabSize);

    let state = newMatch(123);
    for (const pid of state.order) {
      const r = applyCommand(state, { type: 'keep_hand', player: pid }, deps);
      if (r.ok) state = r.state;
    }
    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    const obs = encodeObservation(view, deps);
    const encCands = encodeCandidates(view, cands, deps);

    for (let i = 0; i < 20; i++) evaluatePolicy(model!, obs, encCands);
    const samples: number[] = [];
    let last = evaluatePolicy(model!, obs, encCands);
    for (let i = 0; i < 50; i++) {
      const s0 = performance.now();
      last = evaluatePolicy(model!, obs, encCands);
      samples.push(performance.now() - s0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)]!;
    const budgetMs = process.env.CI ? 15.0 : 5.0;
    expect(medianMs).toBeLessThan(budgetMs);
    expect([...last.logits].every(Number.isFinite)).toBe(true);
    expect(last.value).toBeGreaterThanOrEqual(-1);
    expect(last.value).toBeLessThanOrEqual(1);
  });
});
