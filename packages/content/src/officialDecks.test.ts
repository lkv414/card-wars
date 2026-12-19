import { describe, expect, it } from 'vitest';
import {
  FIVE_SETS_CARD_POOL,
  FIVE_SETS_IDS,
  OFFICIAL_SETS,
  PLAYABLE_LAND_TYPES,
  buildSetCardPool,
  catalog,
  officialDecks,
} from './index.ts';

describe('officialDecks', () => {
  it('defines 8 sets, 16 decks, and 5 classic sets', () => {
    expect(OFFICIAL_SETS).toHaveLength(8);
    expect(officialDecks).toHaveLength(16);
    expect(FIVE_SETS_IDS).toHaveLength(5);
  });

  it('has valid heroes, 4 playable lands, 40 cards, and compatible land types for every deck', () => {
    const seenIds = new Set<string>();
    const deckById = new Map(officialDecks.map((d) => [d.id, d]));

    for (const set of OFFICIAL_SETS) {
      expect(set.deckIds).toHaveLength(2);
      for (const did of set.deckIds) {
        const deck = deckById.get(did);
        expect(deck, `missing deck ${did} for set ${set.id}`).toBeDefined();
        expect(deck?.setId).toBe(set.id);
        expect(deck?.inFiveSets).toBe(set.inFiveSets);
      }
    }

    for (const deck of officialDecks) {
      expect(seenIds.has(deck.id), `duplicate deck id ${deck.id}`).toBe(false);
      seenIds.add(deck.id);

      expect(catalog.getHero(deck.heroId), `missing hero ${deck.heroId} in ${deck.id}`).toBeDefined();
      expect(deck.lands).toHaveLength(4);
      for (const land of deck.lands) {
        expect(PLAYABLE_LAND_TYPES).toContain(land);
      }

      expect(deck.deck, `deck ${deck.id} must have 40 cards`).toHaveLength(40);
      const entryTotal = deck.entries.reduce((acc, e) => acc + e.count, 0);
      expect(entryTotal).toBe(40);

      const landSet = new Set([...deck.lands, 'rainbow']);
      for (const entry of deck.entries) {
        expect(entry.count).toBeGreaterThanOrEqual(1);
        expect(entry.count).toBeLessThanOrEqual(3);
        const card = catalog.getCard(entry.cardId);
        expect(card, `missing card ${entry.cardId} in ${deck.id}`).toBeDefined();
        expect(
          landSet.has(card!.landType),
          `card ${entry.cardId} (${card!.landType}) incompatible with lands ${deck.lands.join(',')} in ${deck.id}`,
        ).toBe(true);
      }
    }
  });

  it('builds the exact 5-sets physical pool (233 unique cards, 400 copies)', () => {
    expect(FIVE_SETS_CARD_POOL.size).toBe(233);
    const totalCopies = [...FIVE_SETS_CARD_POOL.values()].reduce((acc, n) => acc + n, 0);
    expect(totalCopies).toBe(400);

    expect(FIVE_SETS_CARD_POOL.get('bloody-keep-d1c29e1')).toBe(9);
    expect(FIVE_SETS_CARD_POOL.get('sky-castle-05c8090')).toBe(7);
    expect(FIVE_SETS_CARD_POOL.get('teleport-cf2091e')).toBe(6);
    expect(FIVE_SETS_CARD_POOL.get('all-corn-eye-4c6f574')).toBe(1);
    expect(FIVE_SETS_CARD_POOL.get('pyosik-eae1c71')).toBe(2);

    const singleSetPool = buildSetCardPool(['lemongrab-vs-gunter']);
    expect([...singleSetPool.values()].reduce((acc, n) => acc + n, 0)).toBe(80);
  });
});
