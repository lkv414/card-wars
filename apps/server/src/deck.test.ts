import { describe, expect, it } from 'vitest';
import { catalog, deckPresets } from '@card-wars/content';
import { CONFIG as config } from '@card-wars/protocol';
import { presetDeck, validateDeck } from './deck';

const deps = { config, catalog };
const valid = presetDeck(deckPresets[0]!);

function asLobbyDeck(deck: typeof valid) {
  return { heroId: deck.heroId, lands: [...deck.lands] as string[], cards: [...deck.cards] };
}

describe('validateDeck', () => {
  it('принимает пресет колоды', () => {
    const res = validateDeck(asLobbyDeck(valid), deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.deck.cards).toHaveLength(config.deckSize);
    expect(res.deck.lands).toHaveLength(config.landsPerPlayer);
  });

  it('отклоняет неверный размер колоды (< 40) и разрешает ≥ 40', () => {
    const deck = asLobbyDeck(valid);
    deck.cards = deck.cards.slice(0, 39);
    expect(validateDeck(deck, deps)).toEqual({ ok: false, error: 'В колоде 39 карт, нужно не менее 40' });

    const larger = asLobbyDeck(valid);
    const extraId = deckPresets[1]!.deck.find((id) => !larger.cards.includes(id)) ?? larger.cards[0]!;
    if (larger.cards.includes(extraId)) {
      // ensure <= 3 copies if deck presets overlapped completely
      const counts = new Map<string, number>();
      for (const c of larger.cards) counts.set(c, (counts.get(c) ?? 0) + 1);
      const underCap = [...counts.entries()].find(([, n]) => n < config.copyLimit)?.[0];
      if (!underCap) throw new Error('expected card under copyLimit');
      larger.cards.push(underCap);
    } else {
      larger.cards.push(extraId);
    }
    expect(validateDeck(larger, deps).ok).toBe(true);
  });

  it('отклоняет неизвестную карту и героя', () => {
    const deck = asLobbyDeck(valid);
    deck.cards[0] = 'unknown-card';
    expect(validateDeck(deck, deps).ok).toBe(false);

    const badHero = asLobbyDeck(valid);
    badHero.heroId = 'unknown-hero';
    expect(validateDeck(badHero, deps).ok).toBe(false);
  });

  it('отклоняет превышение лимита копий', () => {
    const deck = asLobbyDeck(valid);
    const cardId = deck.cards[0]!;
    const otherIndex = deck.cards.findIndex((id) => id !== cardId);
    deck.cards[otherIndex] = cardId; // 5 копий одной карты при том же размере колоды
    const res = validateDeck(deck, deps);
    expect(res.ok).toBe(false);
  });

  it('отклоняет неверные земли', () => {
    const shortLands = asLobbyDeck(valid);
    shortLands.lands = shortLands.lands.slice(0, 3);
    expect(validateDeck(shortLands, deps).ok).toBe(false);

    const badLand = asLobbyDeck(valid);
    badLand.lands = ['unknown_land', ...badLand.lands.slice(1)] as string[];
    expect(validateDeck(badLand, deps).ok).toBe(false);

    const rainbowLand = asLobbyDeck(valid);
    rainbowLand.lands = ['rainbow', 'corn', 'corn', 'corn'] as string[];
    expect(validateDeck(rainbowLand, deps)).toEqual({
      ok: false,
      error: 'Радужные земли нельзя добавлять в колоду',
    });
  });
});
