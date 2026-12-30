import {
  ALL_SET_FILTER_IDS,
  buildSetCardPool,
  cards as catalogCards,
  LAND_TYPES,
  OFFICIAL_SETS,
  OTHER_CARDS_SET_ID,
  type CardData,
  type LandType,
} from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { describe, expect, it } from 'vitest';
import {
  compareCatalogCards,
  countActiveFilters,
  filterAndSortCatalogCards,
  hasFloop,
  matchesMechanicFilter,
  type DeckEditorFilterContext,
  type DeckEditorFilterCriteria,
  type MechanicFilterKey,
} from './deckEditorFiltersLogic';

const BASE_CRITERIA: DeckEditorFilterCriteria = {
  search: '',
  onlyMyLands: false,
  selectedSets: [],
  selectedLands: [],
  selectedTypes: [],
  costFilter: 'all',
  atkFilter: 'all',
  defFilter: 'all',
  floopOnly: false,
  onlyInDeck: false,
  onlyFavorites: false,
  mechanicFilter: 'all',
  sortBy: 'default',
};

const BASE_CTX: DeckEditorFilterContext = {
  deckLands: ['corn', 'blue', 'good', 'ice'],
  activePoolLimits: null,
  deckCounts: new Map(),
  favoriteSet: new Set(),
};

function makeCard(overrides: Partial<CardData> & Pick<CardData, 'id' | 'name'>): CardData {
  return {
    type: 'creature',
    cost: 1,
    landType: 'corn',
    attack: 2,
    defense: 4,
    ...overrides,
  };
}

describe('compareCatalogCards (v3 sort parity)', () => {
  it('sorts by default using LAND_TYPES order, then cost asc, then ru name', () => {
    const sample: CardData[] = [
      makeCard({ id: 'lava-0', name: 'А', landType: 'lava', cost: 0 }),
      makeCard({ id: 'corn-2', name: 'А', landType: 'corn', cost: 2 }),
      makeCard({ id: 'corn-1-b', name: 'Беркут', landType: 'corn', cost: 1 }),
      makeCard({ id: 'corn-1-a', name: 'Аист', landType: 'corn', cost: 1 }),
      makeCard({ id: 'blue-0', name: 'Я', landType: 'blue', cost: 0 }),
      makeCard({ id: 'rainbow-0', name: 'В', landType: 'rainbow', cost: 0 }),
      makeCard({ id: 'good-0', name: 'Г', landType: 'good', cost: 0 }),
      makeCard({ id: 'ice-0', name: 'Д', landType: 'ice', cost: 0 }),
      makeCard({ id: 'sand-0', name: 'Е', landType: 'sand', cost: 0 }),
      makeCard({ id: 'swamp-0', name: 'Ё', landType: 'swamp', cost: 0 }),
    ];

    const sorted = [...sample].sort((a, b) => compareCatalogCards(a, b, 'default'));
    expect(sorted.map((c) => c.id)).toEqual([
      'corn-1-a',
      'corn-1-b',
      'corn-2',
      'blue-0',
      'good-0',
      'ice-0',
      'sand-0',
      'swamp-0',
      'rainbow-0',
      'lava-0',
    ]);

    const landOrder = sorted.map((c) => c.landType);
    const dedupLands = landOrder.filter((lt, i) => i === 0 || lt !== landOrder[i - 1]);
    expect(dedupLands).toEqual(LAND_TYPES);
  });

  it('supports cost, name, type, attack, and defense comparators', () => {
    const sample: CardData[] = [
      makeCard({ id: 'spell-1', name: 'Яд', type: 'spell', cost: 1, attack: undefined, defense: undefined }),
      makeCard({ id: 'bld-0', name: 'Башня', type: 'building', cost: 0, attack: undefined, defense: undefined }),
      makeCard({ id: 'cr-big', name: 'Титан', type: 'creature', cost: 2, attack: 6, defense: 3 }),
      makeCard({ id: 'cr-tank', name: 'Щитоносец', type: 'creature', cost: 1, attack: 1, defense: 8 }),
    ];

    expect([...sample].sort((a, b) => compareCatalogCards(a, b, 'cost')).map((c) => c.id)).toEqual([
      'bld-0',
      'cr-tank',
      'spell-1',
      'cr-big',
    ]);
    expect([...sample].sort((a, b) => compareCatalogCards(a, b, 'name')).map((c) => c.id)).toEqual([
      'bld-0',
      'cr-big',
      'cr-tank',
      'spell-1',
    ]);
    expect([...sample].sort((a, b) => compareCatalogCards(a, b, 'type')).map((c) => c.id)).toEqual([
      'cr-tank',
      'cr-big',
      'bld-0',
      'spell-1',
    ]);
    expect([...sample].sort((a, b) => compareCatalogCards(a, b, 'attack')).map((c) => c.id)).toEqual([
      'cr-big',
      'cr-tank',
      'bld-0',
      'spell-1',
    ]);
    expect([...sample].sort((a, b) => compareCatalogCards(a, b, 'defense')).map((c) => c.id)).toEqual([
      'cr-tank',
      'cr-big',
      'bld-0',
      'spell-1',
    ]);
  });
});

describe('filterAndSortCatalogCards', () => {
  const sample: CardData[] = [
    makeCard({
      id: 'c1',
      name: 'Кукурузный воин',
      landType: 'corn',
      type: 'creature',
      cost: 1,
      attack: 2,
      defense: 3,
      abilities: [{ kind: 'active', text: 'Флюп: +1 атака' }],
    }),
    makeCard({
      id: 'c2',
      name: 'Синий великан',
      landType: 'blue',
      type: 'creature',
      cost: 2,
      attack: 5,
      defense: 7,
      abilities: [{ kind: 'passive', trigger: 'on_enters_play', text: 'При выходе: возьми 1 карту' }],
    }),
    makeCard({
      id: 'b1',
      name: 'Добрая мельница',
      landType: 'good',
      type: 'building',
      cost: 1,
      attack: undefined,
      defense: undefined,
    }),
    makeCard({
      id: 's1',
      name: 'Радужная вспышка',
      landType: 'rainbow',
      type: 'spell',
      cost: 0,
      attack: undefined,
      defense: undefined,
    }),
    makeCard({
      id: 'comp',
      name: 'Напарник',
      landType: 'corn',
      type: 'companion',
      cost: 0,
    }),
  ];

  it('excludes companions by default and includes all 10 when showCompanions is enabled', () => {
    const res = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, selectedLands: ['corn', 'good'], selectedTypes: ['creature', 'building'] },
      BASE_CTX,
    );
    expect(res.map((c) => c.id)).toEqual(['c1', 'b1']);

    const withComp = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, showCompanions: true },
      BASE_CTX,
    );
    expect(withComp.some((c) => c.id === 'comp')).toBe(true);

    const realCompanions = filterAndSortCatalogCards(
      catalogCards,
      { ...BASE_CRITERIA, showCompanions: true },
      BASE_CTX,
    ).filter((c) => c.type === 'companion');
    expect(realCompanions.length).toBe(10);

    expect(countActiveFilters({ ...BASE_CRITERIA, showCompanions: true })).toBe(1);
  });

  it('filters creatures by attack and defense ranges and excludes non-creatures', () => {
    const byAtk = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, atkFilter: '5+' },
      BASE_CTX,
    );
    expect(byAtk.map((c) => c.id)).toEqual(['c2']);

    const byAtkLow = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, atkFilter: '0-2' },
      BASE_CTX,
    );
    expect(byAtkLow.map((c) => c.id)).toEqual(['c1']);

    const byDef = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, defFilter: '1-3' },
      BASE_CTX,
    );
    expect(byDef.map((c) => c.id)).toEqual(['c1']);

    const byDefHigh = filterAndSortCatalogCards(
      sample,
      { ...BASE_CRITERIA, defFilter: '7+' },
      BASE_CTX,
    );
    expect(byDefHigh.map((c) => c.id)).toEqual(['c2']);
  });

  it('supports floopOnly, onlyInDeck, onlyFavorites, and onlyMyLands', () => {
    expect(
      filterAndSortCatalogCards(sample, { ...BASE_CRITERIA, floopOnly: true }, BASE_CTX).map((c) => c.id),
    ).toEqual(['c1']);
    expect(hasFloop(sample[0]!)).toBe(true);
    expect(hasFloop(sample[1]!)).toBe(false);

    expect(
      filterAndSortCatalogCards(
        sample,
        { ...BASE_CRITERIA, onlyInDeck: true },
        { ...BASE_CTX, deckCounts: new Map([['b1', 2]]) },
      ).map((c) => c.id),
    ).toEqual(['b1']);

    expect(
      filterAndSortCatalogCards(
        sample,
        { ...BASE_CRITERIA, onlyFavorites: true },
        { ...BASE_CTX, favoriteSet: new Set(['s1']) },
      ).map((c) => c.id),
    ).toEqual(['s1']);

    expect(
      filterAndSortCatalogCards(
        sample,
        { ...BASE_CRITERIA, onlyMyLands: true },
        { ...BASE_CTX, deckLands: ['corn'] as LandType[] },
      ).map((c) => c.id),
    ).toEqual(['c1', 's1']);
  });

  it('supports all 8 official sets individually and sums overlapping card counts', () => {
    expect(OFFICIAL_SETS.length).toBe(8);

    const perSetPools = OFFICIAL_SETS.map((s) => buildSetCardPool([s.id]));
    for (let i = 0; i < OFFICIAL_SETS.length; i++) {
      expect(perSetPools[i]!.size, `set ${OFFICIAL_SETS[i]!.id} pool should be non-empty`).toBeGreaterThan(0);
    }

    const firstId = OFFICIAL_SETS[0]!.id;
    const singlePool = perSetPools[0]!;
    const singleCards = filterAndSortCatalogCards(
      catalogCards,
      { ...BASE_CRITERIA, selectedSets: [firstId] },
      { ...BASE_CTX, activePoolLimits: singlePool },
    );
    expect(singleCards.length).toBeGreaterThan(0);
    for (const c of singleCards) {
      expect(singlePool.has(c.id)).toBe(true);
    }

    // Find two sets that share at least one card and verify exact summation
    let overlapPair: [number, number, string] | null = null;
    for (let i = 0; i < perSetPools.length && !overlapPair; i++) {
      for (let j = i + 1; j < perSetPools.length && !overlapPair; j++) {
        for (const cardId of perSetPools[i]!.keys()) {
          if (perSetPools[j]!.has(cardId)) {
            overlapPair = [i, j, cardId];
            break;
          }
        }
      }
    }
    expect(overlapPair).not.toBeNull();
    const [idxA, idxB, sharedCardId] = overlapPair!;
    const combinedPool = buildSetCardPool([OFFICIAL_SETS[idxA]!.id, OFFICIAL_SETS[idxB]!.id]);
    expect(combinedPool.get(sharedCardId)).toBe(
      (perSetPools[idxA]!.get(sharedCardId) ?? 0) + (perSetPools[idxB]!.get(sharedCardId) ?? 0),
    );

    const allIds = OFFICIAL_SETS.map((s) => s.id);
    const allPool = buildSetCardPool(allIds);
    const allSetCards = filterAndSortCatalogCards(
      catalogCards,
      { ...BASE_CRITERIA, selectedSets: allIds },
      { ...BASE_CTX, activePoolLimits: allPool },
    );
    expect(allSetCards.length).toBeGreaterThan(singleCards.length);

    // Selecting ALL_SET_FILTER_IDS (all 8 boxes + OTHER_CARDS_SET_ID) shows 100% of non-companion cards
    const nonCompanions = catalogCards.filter((c) => c.type !== 'companion');
    const fullPool = buildSetCardPool(ALL_SET_FILTER_IDS, CONFIG.copyLimit);
    const fullSetCards = filterAndSortCatalogCards(
      catalogCards,
      { ...BASE_CRITERIA, selectedSets: [...ALL_SET_FILTER_IDS] },
      { ...BASE_CTX, activePoolLimits: fullPool },
    );
    expect(fullSetCards.length).toBe(nonCompanions.length);

    // Selecting only OTHER_CARDS_SET_ID returns non-box non-companion cards with copyLimit = CONFIG.copyLimit
    const otherPool = buildSetCardPool([OTHER_CARDS_SET_ID], CONFIG.copyLimit);
    const otherCards = filterAndSortCatalogCards(
      catalogCards,
      { ...BASE_CRITERIA, selectedSets: [OTHER_CARDS_SET_ID] },
      { ...BASE_CTX, activePoolLimits: otherPool },
    );
    expect(otherCards.length).toBe(nonCompanions.length - allSetCards.length);
    for (const c of otherCards) {
      expect(allPool.has(c.id)).toBe(false);
      expect(otherPool.get(c.id)).toBe(CONFIG.copyLimit);
    }
  });

  it('matches real catalog cards for every mechanicFilter option', () => {
    const playable = catalogCards.filter((c) => c.type !== 'companion');
    const mechanics: MechanicFilterKey[] = [
      'floop',
      'enters',
      'passive',
      'death',
      'draw',
      'ice',
      'shield',
      'burn',
      'rumble',
      'absorb',
    ];
    for (const m of mechanics) {
      const matched = playable.filter((c) => matchesMechanicFilter(c, m));
      expect(matched.length, `mechanicFilter="${m}" should match catalog cards`).toBeGreaterThan(0);
    }
  });

  it('uses Cyrillic-safe word boundaries for mechanic text filters', () => {
    const nextTurnCard = makeCard({
      id: 'fp-ice',
      name: 'Обычное существо',
      description: 'В следующий ход получи +1 к атаке.',
    });
    const drawCard = makeCard({
      id: 'ok-draw',
      name: 'Учёный',
      description: 'Возьми 1 карту.',
    });
    expect(matchesMechanicFilter(nextTurnCard, 'ice')).toBe(false);
    expect(matchesMechanicFilter(drawCard, 'draw')).toBe(true);
  });
});

describe('countActiveFilters', () => {
  it('returns 0 for default criteria and increments for each enabled filter', () => {
    expect(countActiveFilters({ ...BASE_CRITERIA, onlyMyLands: true })).toBe(0);
    expect(
      countActiveFilters({
        ...BASE_CRITERIA,
        search: 'жук',
        selectedSets: ['finn-vs-jake'],
        selectedLands: ['corn'],
        selectedTypes: ['creature'],
        costFilter: '1',
        atkFilter: '3-4',
        defFilter: '4-6',
        floopOnly: true,
        onlyInDeck: true,
        onlyFavorites: true,
        mechanicFilter: 'ice',
      }),
    ).toBe(11);
  });
});
