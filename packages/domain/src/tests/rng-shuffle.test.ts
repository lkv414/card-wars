import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { createRngState, rngInt, shuffle } from '../rng';
import type { CardCatalog } from '../catalog';
import { createMatch } from '../match/create';
import { applyCommand } from '../match/apply';
import { schastevarSearchPotion } from '../mechanics/expansion/combat-damage';
import {
  pharaohDragonSwapDeckDiscard,
  shuffleDiscardToDeckStep,
  slyRickDeckContest,
  swampCycloneRecycle,
} from '../mechanics/expansion/deck-discard';
import type { CardData, HeroData, MatchState } from '../types';
import { defaultConfig } from './helpers';

const testCards: Record<string, CardData> = {};
for (let i = 0; i < 14; i += 1) {
  const id = `c-${i}`;
  testCards[id] = {
    id,
    name: i === 0 ? 'Зелье силы' : `Card ${i}`,
    type: i === 0 ? 'spell' : 'creature',
    cost: 0,
    landType: 'corn',
    attack: 2,
    defense: 5,
  };
}
const testHeroes: Record<string, HeroData> = {
  h1: { id: 'h1', name: 'Hero', text: '' },
};
const catalog: CardCatalog = {
  getCard: (id) => testCards[id],
  getHero: (id) => testHeroes[id],
};
const deps = { config: defaultConfig, catalog };

function makeDeck(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 14; i += 1) {
    for (let c = 0; c < 3 && out.length < 40; c += 1) out.push(`c-${i}`);
  }
  return out;
}

const makeCtx = () => ({ ...deps, events: [], frame: { queue: [], steps: 0 } });

function makeMatch(seed = 12345, seedEntropy?: readonly [number, number, number]): MatchState {
  const { state } = createMatch(deps, {
    seed,
    seedEntropy,
    instantStart: true,
    manualFreeDraw: true,
    players: [
      { id: 'p1', nickname: 'P1', heroId: 'h1', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
      { id: 'p2', nickname: 'P2', heroId: 'h1', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
    ],
  });
  return state;
}

describe('128-bit sfc32 RNG and deck shuffling', () => {
  it('is deterministic with identical seed + entropy and diverges with different extraEntropy', () => {
    const a = makeMatch(777, [1, 2, 3]);
    const b = makeMatch(777, [1, 2, 3]);
    const c = makeMatch(777, [1, 2, 4]);
    expect(a.players.p1!.deck).toEqual(b.players.p1!.deck);
    expect(a.players.p1!.hand).toEqual(b.players.p1!.hand);
    expect(a.players.p1!.deck).not.toEqual(c.players.p1!.deck);
  });

  it('produces uniform position distribution and breaks up 3-copy clusters across 2000 shuffles', () => {
    const rng = createRngState(42, [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]);
    const orderedDeck = makeDeck();
    const n = orderedDeck.length; // 40
    const trials = 2000;
    const posSum = new Array<number>(n).fill(0);
    const seenTop5 = new Set<string>();
    let adjacentPairs = 0;
    let totalAdjacencies = 0;

    for (let t = 0; t < trials; t += 1) {
      const ids = orderedDeck.map((cid, idx) => `${idx}:${cid}`);
      const shuffled = shuffle(rng, ids);
      seenTop5.add(shuffled.slice(0, 5).join(','));
      for (let pos = 0; pos < n; pos += 1) {
        const origIdx = Number(shuffled[pos]!.split(':')[0]!);
        posSum[origIdx] = posSum[origIdx]! + pos;
        if (pos > 0) {
          const prevCard = shuffled[pos - 1]!.split(':')[1]!;
          const curCard = shuffled[pos]!.split(':')[1]!;
          if (prevCard === curCard) adjacentPairs += 1;
          totalAdjacencies += 1;
        }
      }
    }

    // Expected mean position is (n - 1) / 2 = 19.5; allow comfortable statistical margin.
    const expectedMean = (n - 1) / 2;
    for (let i = 0; i < n; i += 1) {
      const mean = posSum[i]! / trials;
      expect(mean).toBeGreaterThan(expectedMean - 1.5);
      expect(mean).toBeLessThan(expectedMean + 1.5);
    }

    // Nearly every trial should yield a distinct opening 5-card hand.
    expect(seenTop5.size).toBeGreaterThan(trials * 0.99);

    // Original deck has 13 cards x 3 copies + 1 card x 1 copy.
    // Expected adjacent same-card rate ≈ (13 * 3 * 2) / (40 * 39) = 78 / 1560 = 0.05.
    const adjRate = adjacentPairs / totalAdjacencies;
    expect(adjRate).toBeGreaterThan(0.035);
    expect(adjRate).toBeLessThan(0.065);
  });

  it('preserves all 4 sfc32 state words across applyCommand clones', () => {
    const state = makeMatch(9001, [11, 22, 33]);
    expect(state.rng.b).toBeDefined();
    expect(state.rng.c).toBeDefined();
    expect(state.rng.d).toBeDefined();
    const res = applyCommand(state, { type: 'draw_free', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.rng.b).toBeDefined();
      expect(res.state.rng.c).toBeDefined();
      expect(res.state.rng.d).toBeDefined();
    }
  });

  it('rngInt stays strictly within [0, maxExclusive)', () => {
    const rng = createRngState(101);
    for (let i = 0; i < 500; i += 1) {
      const v = rngInt(rng, 7);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(7);
    }
    expect(rngInt(rng, 1)).toBe(0);
  });

  it('fixes all previously discarded shuffle() mechanics (actually reorders deck/discard)', () => {
    const base = makeMatch(31415, [27182, 81828, 45904]);

    // 1) schastevarSearchPotion (no matching potions -> shuffles deck)
    const noPotionState = produce(base, (d) => {
      for (const id of d.players.p1!.deck) {
        if (d.instances[id]!.cardId === 'c-0') d.instances[id]!.cardId = 'c-1';
      }
      const before = [...d.players.p1!.deck];
      schastevarSearchPotion(d, makeCtx(), { player: 'p1', instanceId: null }, undefined, undefined, undefined, 'p1');
      expect(d.players.p1!.deck).not.toEqual(before);
    });
    expect(noPotionState.players.p1!.deck.length).toBe(base.players.p1!.deck.length);

    // 2) shuffleDiscardToDeckStep (moves card from discard to deck and shuffles instead of leaving it at bottom)
    const afterDiscShuffle = produce(base, (d) => {
      const moved = d.players.p1!.deck.pop()!;
      d.instances[moved]!.location = 'discard';
      d.players.p1!.discard.push(moved);
      const beforeDeck = [...d.players.p1!.deck];
      shuffleDiscardToDeckStep(
        d,
        makeCtx(),
        { player: 'p1', instanceId: null },
        { remaining: 1 },
        [{ kind: 'card', instanceId: moved }],
        undefined,
        'p1',
      );
      expect(d.players.p1!.deck.slice(0, beforeDeck.length)).not.toEqual(beforeDeck);
    });
    expect(afterDiscShuffle.players.p1!.discard.length).toBe(0);

    // 3) pharaohDragonSwapDeckDiscard (swaps and shuffles new deck)
    const afterSwap = produce(base, (d) => {
      const moved = d.players.p1!.deck.splice(0, 15);
      for (const id of moved) d.instances[id]!.location = 'discard';
      d.players.p1!.discard = moved;
      const beforeOrder = [...moved];
      pharaohDragonSwapDeckDiscard(d, makeCtx(), { player: 'p1', instanceId: null }, undefined, undefined, undefined, 'p1');
      expect(d.players.p1!.deck.length).toBe(15);
      expect(d.players.p1!.deck).not.toEqual(beforeOrder);
    });
    expect(afterSwap.players.p1!.discard.length).toBe(base.players.p1!.deck.length - 15);

    // 4) slyRickDeckContest (shuffles both decks)
    const afterSly = produce(base, (d) => {
      const beforeMy = [...d.players.p1!.deck];
      const beforeOpp = [...d.players.p2!.deck];
      slyRickDeckContest(
        d,
        makeCtx(),
        { player: 'p1', instanceId: null },
        undefined,
        [{ kind: 'player', playerId: 'p2' }],
        undefined,
        'p1',
      );
      const mySame =
        d.players.p1!.deck.length === beforeMy.length &&
        d.players.p1!.deck.every((id, i) => id === beforeMy[i]);
      expect(mySame).toBe(false);
      expect(d.players.p2!.deck).not.toEqual(beforeOpp);
    });
    expect(afterSly.players.p2!.deck.length).toBe(base.players.p2!.deck.length);

    // 5) swampCycloneRecycle (shuffles discard before taking 2 cards)
    let diffFromFirstTwo = 0;
    for (let trial = 0; trial < 12; trial += 1) {
      const tState = makeMatch(500 + trial, [trial + 1, trial * 17, 999 + trial]);
      produce(tState, (d) => {
        const pile = d.players.p1!.deck.splice(0, 12);
        for (const id of pile) d.instances[id]!.location = 'discard';
        d.players.p1!.discard = pile;
        const firstTwo = [pile[0]!, pile[1]!];
        const prevHandLen = d.players.p1!.hand.length;
        swampCycloneRecycle(d, makeCtx(), { player: 'p1', instanceId: null }, undefined, undefined, undefined, 'p1');
        const taken = d.players.p1!.hand.slice(prevHandLen);
        if (taken[0] !== firstTwo[0] || taken[1] !== firstTwo[1]) diffFromFirstTwo += 1;
      });
    }
    expect(diffFromFirstTwo).toBeGreaterThan(0);
  });
});
