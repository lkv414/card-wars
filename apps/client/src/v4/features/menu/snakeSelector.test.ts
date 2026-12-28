import { describe, expect, it } from 'vitest';
import { cards, heroes } from '@card-wars/content';
import { aggregateStats, createEmptyStatsBucket } from '../../profile';
import type { SavedDeck } from '../../../decks';
import { selectMenuSnakeItems } from './snakeSelector';

describe('selectMenuSnakeItems', () => {
  const sampleHero = heroes[0]!;
  const altHero = heroes[1]!;
  const sampleCards = cards.slice(0, 10);

  const deck: SavedDeck = {
    id: 'test-deck',
    name: 'Тест',
    heroId: sampleHero.id,
    lands: ['corn', 'corn', 'blue', 'blue'],
    cards: sampleCards.slice(0, 7).map((c) => c.id),
  };

  it('falls back to active deck hero and unique cards for a fresh profile', () => {
    const emptyStats = aggregateStats({ d1: createEmptyStatsBucket() });
    const result = selectMenuSnakeItems(emptyStats, deck, [sampleCards[5]!.id], 7);

    expect(result.isFromStats).toBe(false);
    expect(result.hero.id).toBe(sampleHero.id);
    expect(result.heroPlays).toBe(0);
    expect(result.cards).toHaveLength(7);
    // Favorite card in active deck is promoted first
    expect(result.cards[0]!.card.id).toBe(sampleCards[5]!.id);
  });

  it('prioritizes most-played hero and cards from aggregated CRDT stats', () => {
    const bucket = createEmptyStatsBucket();
    bucket.online = { played: 5, won: 3 };
    bucket.heroMatches[altHero.id] = { played: 5, won: 3 };
    bucket.cardPlays[sampleCards[8]!.id] = 12;
    bucket.cardPlays[sampleCards[9]!.id] = 7;
    const stats = aggregateStats({ d1: bucket });

    const result = selectMenuSnakeItems(stats, deck, [], 7);

    expect(result.isFromStats).toBe(true);
    expect(result.hero.id).toBe(altHero.id);
    expect(result.heroPlays).toBe(5);
    expect(result.cards[0]!.card.id).toBe(sampleCards[8]!.id);
    expect(result.cards[0]!.plays).toBe(12);
    expect(result.cards[1]!.card.id).toBe(sampleCards[9]!.id);
    expect(result.cards[1]!.plays).toBe(7);
    expect(result.cards).toHaveLength(7);
  });
});
