import { LAND_TYPES, type CardData, type LandType } from '@card-wars/content';

export type SortKey = 'default' | 'cost' | 'name' | 'type' | 'attack' | 'defense';
export type BaseCardType = 'creature' | 'building' | 'spell';
export type CostFilterKey = 'all' | '0' | '1' | '2' | '3+';
export type AtkFilterKey = 'all' | '0-2' | '3-4' | '5+';
export type DefFilterKey = 'all' | '1-3' | '4-6' | '7+';
export type MechanicFilterKey =
  | 'all'
  | 'floop'
  | 'enters'
  | 'passive'
  | 'death'
  | 'draw'
  | 'ice'
  | 'shield'
  | 'burn'
  | 'rumble'
  | 'absorb';

export interface DeckEditorFilterCriteria {
  search: string;
  onlyMyLands: boolean;
  selectedSets: readonly string[];
  selectedLands: readonly LandType[];
  selectedTypes: readonly BaseCardType[];
  costFilter: CostFilterKey;
  atkFilter: AtkFilterKey;
  defFilter: DefFilterKey;
  floopOnly: boolean;
  showCompanions?: boolean;
  onlyInDeck: boolean;
  onlyFavorites: boolean;
  mechanicFilter: MechanicFilterKey;
  sortBy: SortKey;
}

export interface DeckEditorFilterContext {
  deckLands: readonly LandType[];
  activePoolLimits: ReadonlyMap<string, number> | null;
  deckCounts: ReadonlyMap<string, number>;
  favoriteSet: ReadonlySet<string>;
}

/** Exact v3 land order derived from canonical LAND_TYPES. */
export const LAND_ORDER: Record<LandType, number> = Object.fromEntries(
  LAND_TYPES.map((lt, idx) => [lt, idx]),
) as Record<LandType, number>;

/** Exact v3 card type sort rank. */
export const TYPE_RANK: Record<CardData['type'], number> = {
  creature: 0,
  building: 1,
  spell: 2,
  companion: 3,
};

const DRAW_RE = /(?<![а-яё])(тян[а-яё]*|вытян[а-яё]*|добор[а-яё]*|(?:возьми|бери|брать)\s+(?:ещ[её]\s+)?(?:\d+|дополнительн[а-яё]*|одну|две|три)?\s*карт[а-яё]*)/i;
const ICE_RE = /(?<![а-яё])(мороз[а-яё]*|замороз[а-яё]*|заморожен[а-яё]*|лед(?:ян[а-яё]*|ов[а-яё]*|ник[а-яё]*)?|л[её]д(?![а-яё])|льда(?![а-яё])|льду(?![а-яё])|льдом(?![а-яё]))/i;
const SHIELD_RE = /(?<![а-яё])щит[а-яё]*/i;
const BURN_RE = /(?<![а-яё])(ожог[а-яё]*|поджог[а-яё]*|поджеч[а-яё]*|горит(?![а-яё]))/i;

export function hasFloop(card: CardData): boolean {
  return (card.abilities ?? []).some((a) => a.kind === 'active');
}

function collectEffectOps(card: CardData): string[] {
  const ops: string[] = [];
  for (const ability of card.abilities ?? []) {
    const eff = ability.effect;
    if (!eff) continue;
    if (Array.isArray(eff)) {
      for (const item of eff) {
        if (item && typeof item.op === 'string') ops.push(item.op);
      }
    } else if (typeof eff.op === 'string') {
      ops.push(eff.op);
    }
  }
  return ops;
}

function getCardRuleText(card: CardData): string {
  const parts: string[] = [];
  if (card.description) parts.push(card.description);
  for (const ability of card.abilities ?? []) {
    if (ability.text) parts.push(ability.text);
  }
  return parts.join(' ').toLowerCase();
}

export function matchesMechanicFilter(card: CardData, filter: MechanicFilterKey): boolean {
  if (filter === 'all') return true;
  if (filter === 'floop') return hasFloop(card);
  if (filter === 'enters') return (card.abilities ?? []).some((a) => a.trigger === 'on_enters_play');
  if (filter === 'passive') {
    return (card.abilities ?? []).some((a) => a.kind === 'passive' && a.trigger !== 'on_cast');
  }
  if (filter === 'death') {
    return (card.abilities ?? []).some(
      (a) => a.trigger === 'on_death' || a.trigger === 'on_leave_play',
    );
  }
  if (filter === 'rumble') return Boolean(card.rumble);
  if (filter === 'absorb') return Boolean(card.absorb);

  const ops = collectEffectOps(card);
  const text = getCardRuleText(card);

  if (filter === 'draw') {
    return (
      (card.abilities ?? []).some((a) => a.trigger === 'on_draw') ||
      ops.some((op) => op.includes('draw')) ||
      DRAW_RE.test(text)
    );
  }
  if (filter === 'ice') {
    return (
      (card.abilities ?? []).some(
        (a) => a.trigger === 'on_freeze' || a.trigger === 'on_ice_token_removed',
      ) ||
      ops.some((op) => op.includes('freeze') || op.includes('ice')) ||
      ICE_RE.test(text)
    );
  }
  if (filter === 'shield') {
    return ops.some((op) => op.includes('shield')) || SHIELD_RE.test(text);
  }
  if (filter === 'burn') {
    return (
      (card.abilities ?? []).some((a) => a.trigger === 'on_burn') ||
      ops.some((op) => op.includes('burn')) ||
      BURN_RE.test(text)
    );
  }
  return true;
}

export function matchesAttackFilter(card: CardData, atkFilter: AtkFilterKey): boolean {
  if (atkFilter === 'all') return true;
  if (card.type !== 'creature' || card.attack == null) return false;
  if (atkFilter === '0-2') return card.attack <= 2;
  if (atkFilter === '3-4') return card.attack >= 3 && card.attack <= 4;
  return card.attack >= 5;
}

export function matchesDefenseFilter(card: CardData, defFilter: DefFilterKey): boolean {
  if (defFilter === 'all') return true;
  if (card.type !== 'creature' || card.defense == null) return false;
  if (defFilter === '1-3') return card.defense >= 1 && card.defense <= 3;
  if (defFilter === '4-6') return card.defense >= 4 && card.defense <= 6;
  return card.defense >= 7;
}

/** Exact v3 comparator for catalog sorting. */
export function compareCatalogCards(a: CardData, b: CardData, sortBy: SortKey): number {
  if (sortBy === 'cost') {
    return a.cost - b.cost || a.name.localeCompare(b.name, 'ru');
  }
  if (sortBy === 'name') {
    return a.name.localeCompare(b.name, 'ru');
  }
  if (sortBy === 'type') {
    return (
      TYPE_RANK[a.type] - TYPE_RANK[b.type] ||
      a.cost - b.cost ||
      a.name.localeCompare(b.name, 'ru')
    );
  }
  if (sortBy === 'attack') {
    return (
      (b.attack ?? -1) - (a.attack ?? -1) ||
      a.cost - b.cost ||
      a.name.localeCompare(b.name, 'ru')
    );
  }
  if (sortBy === 'defense') {
    return (
      (b.defense ?? -1) - (a.defense ?? -1) ||
      a.cost - b.cost ||
      a.name.localeCompare(b.name, 'ru')
    );
  }
  const landDiff = (LAND_ORDER[a.landType] ?? 99) - (LAND_ORDER[b.landType] ?? 99);
  if (landDiff !== 0) return landDiff;
  const costDiff = a.cost - b.cost;
  if (costDiff !== 0) return costDiff;
  return a.name.localeCompare(b.name, 'ru');
}

export function filterAndSortCatalogCards(
  cards: readonly CardData[],
  criteria: DeckEditorFilterCriteria,
  ctx: DeckEditorFilterContext,
): CardData[] {
  const q = criteria.search.trim().toLowerCase();
  const myLands = new Set(ctx.deckLands);
  const selectedLands = criteria.selectedLands.length > 0 ? new Set(criteria.selectedLands) : null;
  const selectedTypes = criteria.selectedTypes.length > 0 ? new Set(criteria.selectedTypes) : null;

  const list = cards.filter((c) => {
    if (c.type === 'companion' && !criteria.showCompanions) return false;
    if (criteria.onlyMyLands && c.landType !== 'rainbow' && !myLands.has(c.landType)) return false;
    if (c.type !== 'companion' && ctx.activePoolLimits && !ctx.activePoolLimits.has(c.id)) return false;
    if (selectedLands && !selectedLands.has(c.landType)) return false;
    if (selectedTypes && !selectedTypes.has(c.type as BaseCardType)) return false;
    if (criteria.costFilter === '0' && c.cost !== 0) return false;
    if (criteria.costFilter === '1' && c.cost !== 1) return false;
    if (criteria.costFilter === '2' && c.cost !== 2) return false;
    if (criteria.costFilter === '3+' && c.cost < 3) return false;
    if (!matchesAttackFilter(c, criteria.atkFilter)) return false;
    if (!matchesDefenseFilter(c, criteria.defFilter)) return false;
    if (criteria.floopOnly && !hasFloop(c)) return false;
    if (!matchesMechanicFilter(c, criteria.mechanicFilter)) return false;
    if (criteria.onlyInDeck && (ctx.deckCounts.get(c.id) ?? 0) === 0) return false;
    if (criteria.onlyFavorites && !ctx.favoriteSet.has(c.id)) return false;
    if (q) {
      const hay = `${c.name} ${c.description ?? ''} ${(c.abilities ?? []).map((a) => a.text).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => compareCatalogCards(a, b, criteria.sortBy));
  return list;
}

export function countActiveFilters(criteria: DeckEditorFilterCriteria): number {
  let count = 0;
  if (criteria.search.trim().length > 0) count += 1;
  if (criteria.selectedSets.length > 0) count += 1;
  if (criteria.selectedLands.length > 0) count += 1;
  if (criteria.selectedTypes.length > 0) count += 1;
  if (criteria.costFilter !== 'all') count += 1;
  if (criteria.atkFilter !== 'all') count += 1;
  if (criteria.defFilter !== 'all') count += 1;
  if (criteria.floopOnly) count += 1;
  if (criteria.showCompanions) count += 1;
  if (criteria.onlyInDeck) count += 1;
  if (criteria.onlyFavorites) count += 1;
  if (criteria.mechanicFilter !== 'all') count += 1;
  return count;
}
