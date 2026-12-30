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
  | { code: 'copy_limit_exceeded'; cardId: string; count: number; limit: number }
  | { code: 'creature_attack_exceeds_hero_limit'; cardId: string; attack: number; maxAttack: number }
  | { code: 'missing_required_research_notes'; actual: number; required: number; exactCost: number };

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

  const hero = catalog.getHero(deck.heroId);
  if (!hero) {
    issues.push({ code: 'unknown_hero', heroId: deck.heroId });
  }
  const rules = hero?.deckRules;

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

  const minDeckSize = config.deckSize + (rules?.minDeckSizeDelta ?? 0);
  if (deck.cards.length < minDeckSize) {
    issues.push({
      code: 'deck_too_small',
      actual: deck.cards.length,
      minimum: minDeckSize,
    });
  }

  const copies = new Map<string, number>();
  const rn = rules?.startingResearchNotes;
  const matchingNotes = new Set<string>();
  let matchingNoteTotal = 0;

  for (const cardId of deck.cards) {
    const card = catalog.getCard(cardId);
    if (!card) {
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

    if (
      rules?.maxCreatureAttack !== undefined &&
      card.type === 'creature' &&
      (card.attack ?? 0) > rules.maxCreatureAttack
    ) {
      issues.push({
        code: 'creature_attack_exceeds_hero_limit',
        cardId,
        attack: card.attack ?? 0,
        maxAttack: rules.maxCreatureAttack,
      });
    }

    if (rn && card.type === rn.cardType && card.cost === rn.exactCost) {
      matchingNotes.add(cardId);
      matchingNoteTotal += 1;
    }
  }

  if (rn) {
    const actual = rn.distinct ? matchingNotes.size : matchingNoteTotal;
    if (actual < rn.count) {
      issues.push({
        code: 'missing_required_research_notes',
        actual,
        required: rn.count,
        exactCost: rn.exactCost,
      });
    }
  }

  return issues;
}
