import type { CardCatalog, GameConfig, LandType } from '@card-wars/domain';
import { getLand, validateDeckRules, type DeckPreset } from '@card-wars/content';
import type { LobbyDeck } from '@card-wars/protocol';

export interface DeckSetup {
  heroId: string;
  lands: LandType[];
  landIds?: (string | null)[];
  cards: string[];
}

export type DeckValidation = { ok: true; deck: DeckSetup } | { ok: false; error: string };

/** Validate a lobby deck against the catalog and CONFIG (docs/CARDS.md «Формат колоды»). */
export function validateDeck(
  deck: LobbyDeck,
  deps: { config: GameConfig; catalog: CardCatalog },
): DeckValidation {
  const issues = validateDeckRules(deck, deps);
  if (issues.length > 0) {
    const issue = issues[0]!;
    switch (issue.code) {
      case 'unknown_hero':
        return { ok: false, error: 'Неизвестный герой' };
      case 'invalid_land_count':
        return { ok: false, error: `Нужно ровно ${issue.expected} земли` };
      case 'rainbow_land_forbidden':
        return { ok: false, error: 'Радужные земли нельзя добавлять в колоду' };
      case 'unknown_land_type':
        return { ok: false, error: `Неизвестный тип земли: ${issue.land}` };
      case 'deck_too_small':
        return { ok: false, error: `В колоде ${issue.actual} карт, нужно не менее ${issue.minimum}` };
      case 'unknown_card':
        return { ok: false, error: `Неизвестная карта: ${issue.cardId}` };
      case 'copy_limit_exceeded':
        return { ok: false, error: `Больше ${issue.limit} копий карты ${issue.cardId}` };
      case 'creature_attack_exceeds_hero_limit':
        return { ok: false, error: `Существа с атакой больше ${issue.maxAttack} запрещены для этого героя` };
      case 'missing_required_research_notes':
        return { ok: false, error: `Для этого героя нужно минимум ${issue.required} разных заклинаний за ${issue.exactCost} ОД (сейчас ${issue.actual})` };
    }
  }
  const lands = deck.lands as LandType[];

  let landIds: (string | null)[] | undefined;
  if (Array.isArray(deck.landIds)) {
    landIds = lands.map((landType, i) => {
      const id = deck.landIds?.[i];
      if (typeof id !== 'string') return null;
      const entry = getLand(id);
      return entry && entry.landType === landType ? id : null;
    });
  }

  return {
    ok: true,
    deck: {
      heroId: deck.heroId,
      lands: [...lands],
      ...(landIds ? { landIds } : {}),
      cards: [...deck.cards],
    },
  };
}

export function presetDeck(preset: DeckPreset): DeckSetup {
  return {
    heroId: preset.heroId,
    lands: [...preset.lands],
    cards: [...preset.deck],
  };
}
