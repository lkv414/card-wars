import { describe, expect, it } from 'vitest';
import { PHYSICAL_LAND_TYPES, validateDeckRules } from '../deck';
import { catalog, defaultConfig, makeSetup, P1 } from './helpers';

const deps = { config: defaultConfig, catalog };
const validSetup = makeSetup().players.find((p) => p.id === P1)!;
const validDeck = { heroId: validSetup.heroId, lands: validSetup.lands, cards: validSetup.deck };

describe('validateDeckRules', () => {
  it('accepts a valid deck and exposes 7 physical land types', () => {
    expect(PHYSICAL_LAND_TYPES).toHaveLength(7);
    expect(PHYSICAL_LAND_TYPES).not.toContain('rainbow');
    expect(validateDeckRules(validDeck, deps)).toEqual([]);
  });

  it('rejects unknown hero', () => {
    const issues = validateDeckRules({ ...validDeck, heroId: 'missing-hero' }, deps);
    expect(issues).toContainEqual({ code: 'unknown_hero', heroId: 'missing-hero' });
  });

  it('rejects wrong land count, rainbow land, and unknown land', () => {
    expect(
      validateDeckRules({ ...validDeck, lands: ['corn', 'corn'] }, deps),
    ).toContainEqual({ code: 'invalid_land_count', actual: 2, expected: defaultConfig.landsPerPlayer });

    expect(
      validateDeckRules({ ...validDeck, lands: ['rainbow', 'corn', 'corn', 'corn'] }, deps),
    ).toContainEqual({ code: 'rainbow_land_forbidden' });

    expect(
      validateDeckRules({ ...validDeck, lands: ['mars', 'corn', 'corn', 'corn'] }, deps),
    ).toContainEqual({ code: 'unknown_land_type', land: 'mars' });
  });

  it('rejects decks smaller than config.deckSize, unknown cards, and copy-limit overflow', () => {
    expect(
      validateDeckRules({ ...validDeck, cards: validDeck.cards.slice(0, defaultConfig.deckSize - 1) }, deps),
    ).toContainEqual({
      code: 'deck_too_small',
      actual: defaultConfig.deckSize - 1,
      minimum: defaultConfig.deckSize,
    });

    const withUnknown = [...validDeck.cards];
    withUnknown[0] = 'does-not-exist';
    expect(validateDeckRules({ ...validDeck, cards: withUnknown }, deps)).toContainEqual({
      code: 'unknown_card',
      cardId: 'does-not-exist',
    });

    const cardId = validDeck.cards[0]!;
    const tooMany = [...validDeck.cards];
    for (let i = 0; i <= defaultConfig.copyLimit; i++) tooMany[i] = cardId;
    const issues = validateDeckRules({ ...validDeck, cards: tooMany }, deps);
    expect(issues.some((i) => i.code === 'copy_limit_exceeded' && i.cardId === cardId)).toBe(true);
  });
});
