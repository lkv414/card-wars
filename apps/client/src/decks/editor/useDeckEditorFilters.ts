import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import {
  FIVE_SETS_CARD_POOL,
  OFFICIAL_SETS,
  buildSetCardPool,
  cards,
  catalog,
  type LandType,
} from '@card-wars/content';
import {
  getEffectiveCopyLimit,
  loadFavorites,
  saveFavorites,
  validateDeckAgainstPool,
} from '../../decks';
import {
  LAND_ORDER,
  TYPE_RANK,
  hasFloop,
  type AtkFilter,
  type BaseCardType,
  type CostFilter,
  type DefFilter,
  type SortBy,
} from './types';

export function useDeckEditorFilters(initialCards: readonly string[], deckLands: readonly LandType[]) {
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [sortBy, setSortBy] = useState<SortBy>('default');
  const [selectedTypes, setSelectedTypes] = useState<BaseCardType[]>([]);
  const [costFilter, setCostFilter] = useState<CostFilter>('all');
  const [selectedLands, setSelectedLands] = useState<LandType[]>([]);
  const [onlyMyLands, setOnlyMyLands] = useState(false);
  const [atkFilter, setAtkFilter] = useState<AtkFilter>('all');
  const [defFilter, setDefFilter] = useState<DefFilter>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [floopOnly, setFloopOnly] = useState(false);
  const [showCompanions, setShowCompanions] = useState(() =>
    initialCards.some((id) => catalog.getCard(id)?.type === 'companion'),
  );
  const [fiveSetsOnly, setFiveSetsOnly] = useState(false);
  const [fiveSetsBoxId, setFiveSetsBoxId] = useState<string>('all');
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavorites());

  const fiveSetsList = useMemo(() => OFFICIAL_SETS.filter((s) => s.inFiveSets), []);
  const activePoolLimits = useMemo<ReadonlyMap<string, number> | null>(() => {
    if (!fiveSetsOnly) return null;
    return fiveSetsBoxId === 'all' ? FIVE_SETS_CARD_POOL : buildSetCardPool([fiveSetsBoxId]);
  }, [fiveSetsOnly, fiveSetsBoxId]);

  const getCardMaxCopies = useCallback(
    (cardId: string) => getEffectiveCopyLimit(cardId, activePoolLimits),
    [activePoolLimits],
  );

  const poolCheck = useMemo(
    () => (activePoolLimits ? validateDeckAgainstPool(initialCards, activePoolLimits) : null),
    [activePoolLimits, initialCards],
  );

  const activeFilterCount =
    selectedTypes.length +
    (costFilter !== 'all' ? 1 : 0) +
    selectedLands.length +
    (onlyMyLands ? 1 : 0) +
    (atkFilter !== 'all' ? 1 : 0) +
    (defFilter !== 'all' ? 1 : 0) +
    (favoritesOnly ? 1 : 0) +
    (floopOnly ? 1 : 0) +
    (showCompanions ? 1 : 0) +
    (fiveSetsOnly ? 1 : 0);

  const hasActiveFilters = search.trim().length > 0 || activeFilterCount > 0;

  const resetFilters = useCallback(() => {
    setSearch('');
    setSelectedTypes([]);
    setCostFilter('all');
    setSelectedLands([]);
    setOnlyMyLands(false);
    setAtkFilter('all');
    setDefFilter('all');
    setFavoritesOnly(false);
    setFloopOnly(false);
    setShowCompanions(false);
    setFiveSetsOnly(false);
    setFiveSetsBoxId('all');
  }, []);

  const toggleType = useCallback((t: BaseCardType) => {
    setSelectedTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }, []);

  const toggleLandFilter = useCallback((type: LandType) => {
    setSelectedLands((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type],
    );
  }, []);

  const toggleFavorite = useCallback((cardId: string) => {
    setFavorites((current) => {
      const next = new Set(current);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      saveFavorites(next);
      return next;
    });
  }, []);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const myLandsSet = onlyMyLands ? new Set<LandType>([...deckLands, 'rainbow']) : null;

    const list = cards.filter((card) => {
      if (activePoolLimits && !activePoolLimits.has(card.id)) return false;
      if (card.type === 'companion' && !showCompanions) return false;
      if (selectedTypes.length > 0 && card.type !== 'companion' && !selectedTypes.includes(card.type)) {
        return false;
      }
      if (costFilter === '0' && card.cost !== 0) return false;
      if (costFilter === '1' && card.cost !== 1) return false;
      if (costFilter === '2' && card.cost !== 2) return false;
      if (costFilter === '3+' && card.cost < 3) return false;

      if (myLandsSet && !myLandsSet.has(card.landType)) return false;
      if (selectedLands.length > 0 && !selectedLands.includes(card.landType)) return false;

      if (atkFilter !== 'all') {
        if (card.type !== 'creature' || typeof card.attack !== 'number') return false;
        if (atkFilter === '0-2' && (card.attack < 0 || card.attack > 2)) return false;
        if (atkFilter === '3-4' && (card.attack < 3 || card.attack > 4)) return false;
        if (atkFilter === '5+' && card.attack < 5) return false;
      }
      if (defFilter !== 'all') {
        if (card.type !== 'creature' || typeof card.defense !== 'number') return false;
        if (defFilter === '1-3' && (card.defense < 1 || card.defense > 3)) return false;
        if (defFilter === '4-6' && (card.defense < 4 || card.defense > 6)) return false;
        if (defFilter === '7+' && card.defense < 7) return false;
      }

      if (favoritesOnly && !favorites.has(card.id)) return false;
      if (floopOnly && !hasFloop(card)) return false;
      if (q) {
        const hay = `${card.name} ${card.description ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      if (sortBy === 'cost') return a.cost - b.cost || a.name.localeCompare(b.name, 'ru');
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'ru');
      if (sortBy === 'type') {
        return (
          TYPE_RANK[a.type] - TYPE_RANK[b.type] ||
          a.cost - b.cost ||
          a.name.localeCompare(b.name, 'ru')
        );
      }
      if (sortBy === 'attack') {
        const aAtk = a.attack ?? -1;
        const bAtk = b.attack ?? -1;
        return bAtk - aAtk || a.cost - b.cost || a.name.localeCompare(b.name, 'ru');
      }
      if (sortBy === 'defense') {
        const aDef = a.defense ?? -1;
        const bDef = b.defense ?? -1;
        return bDef - aDef || a.cost - b.cost || a.name.localeCompare(b.name, 'ru');
      }
      const landDiff = (LAND_ORDER[a.landType] ?? 99) - (LAND_ORDER[b.landType] ?? 99);
      if (landDiff !== 0) return landDiff;
      const costDiff = a.cost - b.cost;
      if (costDiff !== 0) return costDiff;
      return a.name.localeCompare(b.name, 'ru');
    });
  }, [
    deferredSearch,
    sortBy,
    selectedTypes,
    costFilter,
    selectedLands,
    onlyMyLands,
    deckLands,
    atkFilter,
    defFilter,
    favoritesOnly,
    floopOnly,
    showCompanions,
    activePoolLimits,
    favorites,
  ]);

  return {
    search,
    setSearch,
    deferredSearch,
    sortBy,
    setSortBy,
    selectedTypes,
    toggleType,
    costFilter,
    setCostFilter,
    selectedLands,
    toggleLandFilter,
    onlyMyLands,
    setOnlyMyLands,
    atkFilter,
    setAtkFilter,
    defFilter,
    setDefFilter,
    favoritesOnly,
    setFavoritesOnly,
    floopOnly,
    setFloopOnly,
    showCompanions,
    setShowCompanions,
    fiveSetsOnly,
    setFiveSetsOnly,
    fiveSetsBoxId,
    setFiveSetsBoxId,
    fiveSetsList,
    activePoolLimits,
    getCardMaxCopies,
    poolCheck,
    favorites,
    toggleFavorite,
    activeFilterCount,
    hasActiveFilters,
    resetFilters,
    filtered,
  };
}

export type DeckEditorFiltersState = ReturnType<typeof useDeckEditorFilters>;
