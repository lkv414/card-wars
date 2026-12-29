import { describe, expect, it } from 'vitest';
import { cards } from '@card-wars/content';
import { computeDeckSummary, computeLandBalance, countUnplayableCards } from './deckSummary';

describe('computeDeckSummary', () => {
  it('computes exact type counts, average cost, curve buckets, and formatted line', () => {
    const creature0 = cards.find((c) => c.type === 'creature' && c.cost === 0)!;
    const creature1 = cards.find((c) => c.type === 'creature' && c.cost === 1)!;
    const spell2 = cards.find((c) => c.type === 'spell' && c.cost === 2)!;
    const building3 = cards.find((c) => c.type === 'building' && c.cost >= 3)!;

    const list = [creature0.id, creature1.id, spell2.id, building3.id];
    const summary = computeDeckSummary(list);

    expect(summary.total).toBe(4);
    expect(summary.creatures).toBe(2);
    expect(summary.spells).toBe(1);
    expect(summary.buildings).toBe(1);
    expect(summary.curve).toEqual({ c0: 1, c1: 1, c2: 1, c3p: 1 });
    const expectedAvg = Math.round(((creature0.cost + creature1.cost + spell2.cost + building3.cost) / 4) * 10) / 10;
    expect(summary.avgCost).toBe(expectedAvg);
    expect(summary.line).toBe(
      `Состав: 2 существ / 1 заклинаний / 1 строений | ср. цена ${expectedAvg.toFixed(1)} | кривая 0:1 / 1:1 / 2:1 / 3+:1`,
    );
  });

  it('handles empty decks cleanly', () => {
    const summary = computeDeckSummary([]);
    expect(summary.total).toBe(0);
    expect(summary.avgCost).toBe(0);
    expect(summary.line).toBe('Состав: 0 существ / 0 заклинаний / 0 строений | ср. цена 0.0 | кривая 0:0 / 1:0 / 2:0 / 3+:0');
  });

  it('counts unplayable non-rainbow cards against selected lands', () => {
    const cornCard = cards.find((c) => c.landType === 'corn')!;
    const blueCard = cards.find((c) => c.landType === 'blue')!;
    const rainbowCard = cards.find((c) => c.landType === 'rainbow')!;

    expect(
      countUnplayableCards([cornCard.id, blueCard.id, rainbowCard.id], ['blue', 'blue', 'blue', 'blue']),
    ).toBe(1);
  });

  it('computes land balance warnings in canonical LAND_TYPES order', () => {
    const cornCard = cards.find((c) => c.landType === 'corn')!;
    const blueCard = cards.find((c) => c.landType === 'blue')!;
    const rainbowCard = cards.find((c) => c.landType === 'rainbow')!;

    const deckCards = [
      ...Array.from({ length: 12 }, () => cornCard.id),
      blueCard.id,
      rainbowCard.id,
    ];
    const balance = computeLandBalance(deckCards, ['corn', 'good', 'good', 'good']);

    expect(balance).toEqual([
      { landType: 'corn', cardCount: 12, landSlots: 1, warning: 'low_lands' },
      { landType: 'blue', cardCount: 1, landSlots: 0, warning: 'missing_land' },
      { landType: 'good', cardCount: 0, landSlots: 3, warning: null },
      { landType: 'rainbow', cardCount: 1, landSlots: 0, warning: null },
    ]);
  });
});
