import { describe, expect, it } from 'vitest';
import { catalog, cards, deckPresets } from '@card-wars/content';
import { CONFIG as config } from '@card-wars/protocol';
import { buildCounterBotDeck } from './bot-deck-builder';
import { presetDeck, validateDeck, type DeckSetup } from './deck';

const deps = { config, catalog };

function makeThemedDeck(land: 'lava' | 'ice' | 'corn' | 'sand'): DeckSetup {
  const landCards = cards.filter((c) => c.type !== 'companion' && c.landType === land);
  const deckCards: string[] = [];
  for (const c of landCards) {
    for (let i = 0; i < 3 && deckCards.length < config.deckSize; i++) {
      deckCards.push(c.id);
    }
    if (deckCards.length >= config.deckSize) break;
  }
  return {
    heroId: deckPresets[0]!.heroId,
    lands: [land, land, land, land],
    cards: deckCards,
  };
}

function assertValidCastable(deck: DeckSetup) {
  expect(validateDeck(deck, deps).ok).toBe(true);
  expect(deck.cards.length).toBe(config.deckSize);
  expect(deck.lands.length).toBe(4);
  const copyCounts = new Map<string, number>();
  const landCounts = new Map<string, number>();
  for (const l of deck.lands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);
  for (const cid of deck.cards) {
    const next = (copyCounts.get(cid) ?? 0) + 1;
    expect(next).toBeLessThanOrEqual(config.copyLimit);
    copyCounts.set(cid, next);
    const meta = catalog.getCard(cid)!;
    expect(meta).toBeDefined();
    expect(meta.type).not.toBe('companion');
    if (meta.landType !== 'rainbow') {
      expect(meta.cost).toBeLessThanOrEqual(landCounts.get(meta.landType) ?? 0);
    }
  }
}

describe('buildCounterBotDeck', () => {
  it('builds legal, castable 40-card decks against empty and themed opponents', () => {
    const emptyDeck = buildCounterBotDeck([], deps, 101);
    const lavaCounter = buildCounterBotDeck([makeThemedDeck('lava')], deps, 202);
    const iceCounter = buildCounterBotDeck([makeThemedDeck('ice')], deps, 303);
    const cornCounter = buildCounterBotDeck([makeThemedDeck('corn')], deps, 404);
    const sandCounter = buildCounterBotDeck([makeThemedDeck('sand')], deps, 505);

    for (const d of [emptyDeck, lavaCounter, iceCounter, cornCounter, sandCounter]) {
      assertValidCastable(d);
      const lowCostCount = d.cards.filter((id) => (catalog.getCard(id)?.cost ?? 9) <= 1).length;
      expect(lowCostCount).toBeGreaterThanOrEqual(20);
    }
  });

  it('adapts decks to different opponents and varies across bot seats', () => {
    const vsLava = buildCounterBotDeck([makeThemedDeck('lava')], deps, 77);
    const vsIce = buildCounterBotDeck([makeThemedDeck('ice')], deps, 77);
    const vsCorn = buildCounterBotDeck([makeThemedDeck('corn')], deps, 77);

    const key = (d: DeckSetup) => `${d.heroId}|${[...d.lands].sort().join(',')}|${[...d.cards].sort().join(',')}`;
    // At least one adaptation across distinct archetypes (not a static preset).
    expect(new Set([key(vsLava), key(vsIce), key(vsCorn)]).size).toBeGreaterThanOrEqual(2);

    // Preset decks are not blindly copied.
    const presetKeys = new Set(deckPresets.map((p) => key(presetDeck(p))));
    expect(presetKeys.has(key(vsLava))).toBe(false);
  });
});
