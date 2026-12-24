import type { CardCatalog } from './catalog';
import type { GameConfig } from './config';

/** Physical land tile types allowed in a player deck (excluding 'rainbow'). */
export const PHYSICAL_LAND_TYPES = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'] as const;
export type PhysicalLandType = (typeof PHYSICAL_LAND_TYPES)[number];

const PHYSICAL_LAND_SET: ReadonlySet<string> = new Set(PHYSICAL_LAND_TYPES);

export interface DeckLike {
  heroId: string;
  lands: readonly string[];
  cards: readonly string[];
}

export type DeckIssue =
  | { code: 'unknown_hero'; heroId: string }
  | { code: 'invalid_land_count'; actual: number; expected: number }
  | { code: 'rainbow_land_forbidden' }
  | { code: 'unknown_land_type'; land: string }
  | { code: 'deck_too_small'; actual: number; minimum: number }
  | { code: 'unknown_card'; cardId: string }
  | { code: 'copy_limit_exceeded'; cardId: string; count: number; limit: number };

export interface DeckValidationDeps {
  config: Pick<GameConfig, 'landsPerPlayer' | 'deckSize' | 'copyLimit'>;
  catalog: Pick<CardCatalog, 'getHero' | 'getCard'>;
}

/**
 * Pure, Immer-free deck rule validation shared by domain, server, and client.
 * Returns all discovered issues in deterministic order (empty array = valid).
 */
export function validateDeckRules(deck: DeckLike, deps: DeckValidationDeps): DeckIssue[] {
  const { config, catalog } = deps;
  const issues: DeckIssue[] = [];

  if (!catalog.getHero(deck.heroId)) {
    issues.push({ code: 'unknown_hero', heroId: deck.heroId });
  }

  if (deck.lands.length !== config.landsPerPlayer) {
    issues.push({
      code: 'invalid_land_count',
      actual: deck.lands.length,
      expected: config.landsPerPlayer,
    });
  } else {
    for (const land of deck.lands) {
      if (land === 'rainbow') {
        issues.push({ code: 'rainbow_land_forbidden' });
      } else if (!PHYSICAL_LAND_SET.has(land)) {
        issues.push({ code: 'unknown_land_type', land });
      }
    }
  }

  if (deck.cards.length < config.deckSize) {
    issues.push({
      code: 'deck_too_small',
      actual: deck.cards.length,
      minimum: config.deckSize,
    });
  }

  const copies = new Map<string, number>();
  for (const cardId of deck.cards) {
    if (!catalog.getCard(cardId)) {
      issues.push({ code: 'unknown_card', cardId });
      continue;
    }
    const count = (copies.get(cardId) ?? 0) + 1;
    if (count > config.copyLimit) {
      issues.push({
        code: 'copy_limit_exceeded',
        cardId,
        count,
        limit: config.copyLimit,
      });
    }
    copies.set(cardId, count);
  }

  return issues;
}
