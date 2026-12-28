import { cards as allCards, catalog, heroes, type CardData, type HeroData } from '@card-wars/content';
import type { SavedDeck } from '../../../decks';
import type { AggregatedStats } from '../../profile';

export interface SnakeCardItem {
  card: CardData;
  plays: number;
}

export interface MenuSnakeSelection {
  hero: HeroData;
  heroPlays: number;
  cards: SnakeCardItem[];
  isFromStats: boolean;
}

/**
 * Selects the hero and top N unique cards for the Main Menu winding snake showcase:
 * 1. Prefers the player's most-played hero & most-played cards from synced CRDT stats.
 * 2. Fills remaining slots cleanly from the active deck (prioritizing favorites & unique IDs).
 * 3. Falls back to catalog entries so the snake is always full and visually balanced.
 */
export function selectMenuSnakeItems(
  stats: AggregatedStats,
  activeDeck: SavedDeck | null,
  favoriteIds: readonly string[],
  count = 7,
): MenuSnakeSelection {
  const favHeroEntry = stats.favoriteHero
    ? catalog.getHero(stats.favoriteHero.heroId)
    : undefined;
  const deckHero = activeDeck ? catalog.getHero(activeDeck.heroId) : undefined;
  const hero = favHeroEntry ?? deckHero ?? heroes[0]!;
  const heroPlays = favHeroEntry ? (stats.favoriteHero?.played ?? 0) : 0;

  const picked = new Map<string, SnakeCardItem>();
  let usedStats = Boolean(favHeroEntry);

  // 1. Most played cards across synced devices
  for (const entry of stats.cardRanking) {
    if (picked.size >= count) break;
    const card = catalog.getCard(entry.cardId);
    if (!card || picked.has(card.id)) continue;
    picked.set(card.id, { card, plays: entry.plays });
    usedStats = true;
  }

  // 2. Active deck cards (favorites first, then unique order)
  if (picked.size < count && activeDeck) {
    const favSet = new Set(favoriteIds);
    const uniqueDeckCards = [...new Set(activeDeck.cards)]
      .map((id) => catalog.getCard(id))
      .filter((c): c is CardData => Boolean(c));

    uniqueDeckCards.sort((a, b) => Number(favSet.has(b.id)) - Number(favSet.has(a.id)));

    for (const card of uniqueDeckCards) {
      if (picked.size >= count) break;
      if (!picked.has(card.id)) {
        picked.set(card.id, { card, plays: 0 });
      }
    }
  }

  // 3. Final catalog fallback
  if (picked.size < count) {
    for (const card of allCards) {
      if (picked.size >= count) break;
      if (!picked.has(card.id)) {
        picked.set(card.id, { card, plays: 0 });
      }
    }
  }

  return {
    hero,
    heroPlays,
    cards: [...picked.values()].slice(0, count),
    isFromStats: usedStats,
  };
}
