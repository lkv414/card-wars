import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { CONFIG } from '@card-wars/protocol';
import {
  FIVE_SETS_CARD_POOL,
  LAND_TYPES,
  OFFICIAL_SETS,
  PLAYABLE_LAND_TYPES,
  buildSetCardPool,
  cards,
  catalog,
  heroes,
  type CardData,
  type LandType,
} from '@card-wars/content';
import {
  generateRandomDeck,
  getEffectiveCopyLimit,
  isPlayableLandType,
  loadFavorites,
  saveFavorites,
  trimCardsToPool,
  validateDeckAgainstPool,
  validateSavedDeck,
  type SavedDeck,
} from '../decks';
import {
  CATALOG_ZOOM_SCALE,
  DECK_ZOOM_SCALE,
  computeBoundedZoomScale,
  computeZoomOrigin,
} from './cardZoom';
import { LAND_META, getLandArts, resolveLandImageUrl } from './landImages';
import { soundEngine } from '../sound/SoundEngine';
import { CwDialog } from '../components/CwDialog';
import {
  IconArrowLeft,
  IconCards,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCrown,
  IconDice,
  IconGrid,
  IconLandscapeDot,
  IconList,
  IconSearch,
  IconShield,
  IconSliders,
  IconStar,
  IconSwap,
  IconSword,
  IconTrash,
} from '../components/Icons';

export type SortBy = 'default' | 'cost' | 'name' | 'type' | 'attack' | 'defense';
export type CostFilter = 'all' | '0' | '1' | '2' | '3+';
export type AtkFilter = 'all' | '0-2' | '3-4' | '5+';
export type DefFilter = 'all' | '1-3' | '4-6' | '7+';
export type BaseCardType = 'creature' | 'building' | 'spell';
type MobileTabId = 'catalog' | 'deck' | 'hero_lands';

const TABBED_LAYOUT_MQ = '(max-width: 680px), (max-width: 1200px) and (orientation: portrait)';
const SHORT_LANDSCAPE_MQ = '(min-width: 680.02px) and (orientation: landscape) and (max-height: 540px)';
const COARSE_POINTER_MQ = '(hover: none), (pointer: coarse)';

const BASE_TYPES: Array<{ value: BaseCardType; label: string }> = [
  { value: 'creature', label: 'Существа' },
  { value: 'building', label: 'Строения' },
  { value: 'spell', label: 'Заклинания' },
];

const LAND_FILTER_BUTTONS: Array<{ type: LandType; label: string; color: string }> = [
  { type: 'corn', label: 'Кукуруза', color: '#e0a938' },
  { type: 'blue', label: 'Равнины', color: '#3b82c4' },
  { type: 'good', label: 'Добрые', color: '#e28cb8' },
  { type: 'ice', label: 'Ледяные', color: '#7cc6e8' },
  { type: 'sand', label: 'Песчаные', color: '#d4b46a' },
  { type: 'swamp', label: 'Болота', color: '#5c8c58' },
  { type: 'rainbow', label: 'Радуга', color: '#d97b54' },
  { type: 'lava', label: 'Лавовые', color: '#c94a38' },
];

const LAND_ORDER: Record<LandType, number> = Object.fromEntries(
  LAND_TYPES.map((lt, i) => [lt, i]),
) as Record<LandType, number>;

const TYPE_RANK: Record<CardData['type'], number> = {
  creature: 0,
  building: 1,
  spell: 2,
  companion: 3,
};

const TYPE_LABELS: Record<CardData['type'], string> = {
  creature: 'Существо',
  building: 'Строение',
  spell: 'Заклинание',
  companion: 'Парная',
};

const HOLD_ZOOM_DELAY_MS = 400;
const HOLD_MOVE_TOLERANCE_PX = 10;
const SAVE_DATA_MODE =
  typeof navigator !== 'undefined' &&
  Boolean((navigator as { connection?: { saveData?: boolean } }).connection?.saveData);
const INITIAL_CHUNK = SAVE_DATA_MODE ? 60 : 140;
const CHUNK_SIZE = SAVE_DATA_MODE ? 40 : 90;
const SCROLL_PREFETCH_THRESHOLD = SAVE_DATA_MODE ? 700 : 1200;
const OBSERVER_ROOT_MARGIN = SAVE_DATA_MODE ? '600px' : '1200px';

function hasFloop(card: CardData): boolean {
  if (card.abilities?.some((a) => a.kind === 'active')) return true;
  if (!card.description) return false;
  return /при[её]м|флюп|floop/i.test(card.description);
}

export const DEFAULT_EDITOR_DRAFT_KEY = 'cw-editor-draft';

/** Count cards in deck that cannot be paid for by any of the 4 selected deck lands. */
export function countUnplayableCards(cardsList: readonly string[], lands: readonly LandType[]): number {
  const landSet = new Set(lands);
  let count = 0;
  for (const cid of cardsList) {
    const c = catalog.getCard(cid);
    if (c && c.landType !== 'rainbow' && !landSet.has(c.landType)) {
      count += 1;
    }
  }
  return count;
}

function normalizeDraftLands(deck: SavedDeck): SavedDeck {
  const lands = deck.lands.map((l) => (l === 'rainbow' ? 'blue' : l));
  const landIds = Array.from(
    { length: Math.max(lands.length, CONFIG.landsPerPlayer) },
    (_, i) => deck.landIds?.[i] ?? null,
  );
  return {
    ...deck,
    lands,
    landIds,
    cards: [...deck.cards],
  };
}

function serializeDraft(d: SavedDeck): string {
  return JSON.stringify({
    name: d.name.trim(),
    heroId: d.heroId,
    lands: d.lands,
    landIds: d.landIds ?? [],
    cards: d.cards,
  });
}

export function loadEditorDraft(storageKey = DEFAULT_EDITOR_DRAFT_KEY): SavedDeck | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDeck>;
    if (
      typeof parsed?.id === 'string' &&
      typeof parsed?.name === 'string' &&
      typeof parsed?.heroId === 'string' &&
      Array.isArray(parsed?.lands) &&
      Array.isArray(parsed?.cards)
    ) {
      const lands = (parsed.lands as LandType[]).map((l) => (l === 'rainbow' ? 'blue' : l));
      const landIds = Array.isArray(parsed.landIds)
        ? lands.map((_, i) => {
            const id = parsed.landIds?.[i];
            return typeof id === 'string' ? id : null;
          })
        : undefined;
      return {
        id: parsed.id,
        name: parsed.name,
        heroId: parsed.heroId,
        lands,
        ...(landIds ? { landIds } : {}),
        cards: parsed.cards as string[],
      };
    }
  } catch {
    // ignore invalid sessionStorage draft
  }
  return null;
}

export function clearEditorDraft(storageKey = DEFAULT_EDITOR_DRAFT_KEY): void {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // ignore storage error
  }
}

export function DeckEditor({
  deck,
  onSave,
  onClose,
  storageKey = DEFAULT_EDITOR_DRAFT_KEY,
}: {
  deck: SavedDeck;
  onSave: (deck: SavedDeck) => void;
  onClose: () => void;
  storageKey?: string;
}) {
  const initialDraft = useMemo(() => normalizeDraftLands(deck), [deck]);
  const [draft, setDraft] = useState<SavedDeck>(initialDraft);
  const initialSignature = useMemo(() => serializeDraft(initialDraft), [initialDraft]);

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(draft));
    } catch {
      // ignore storage quota errors
    }
  }, [draft, storageKey]);

  // Viewport & pointer capability state (synced with CSS @media queries)
  const [isTabbedLayout, setIsTabbedLayout] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(TABBED_LAYOUT_MQ).matches
      : false,
  );
  const [isShortLandscape, setIsShortLandscape] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(SHORT_LANDSCAPE_MQ).matches
      : false,
  );
  const [isCoarsePointer, setIsCoarsePointer] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COARSE_POINTER_MQ).matches
      : false,
  );
  const [mobileTab, setMobileTab] = useState<MobileTabId>('catalog');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mqTabbed = window.matchMedia(TABBED_LAYOUT_MQ);
    const mqShortLandscape = window.matchMedia(SHORT_LANDSCAPE_MQ);
    const mqCoarse = window.matchMedia(COARSE_POINTER_MQ);
    const sync = () => {
      // Avoid dismissing soft keyboard when virtual keyboard shrinks height during search input focus
      const active = document.activeElement;
      const editingInput = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
      if (!editingInput) {
        setIsTabbedLayout(mqTabbed.matches);
        setIsShortLandscape(mqShortLandscape.matches);
      }
      setIsCoarsePointer(mqCoarse.matches);
      if (!mqTabbed.matches && !mqShortLandscape.matches) {
        setFiltersModalOpen(false);
      }
    };
    sync();
    mqTabbed.addEventListener('change', sync);
    mqShortLandscape.addEventListener('change', sync);
    mqCoarse.addEventListener('change', sync);
    return () => {
      mqTabbed.removeEventListener('change', sync);
      mqShortLandscape.removeEventListener('change', sync);
      mqCoarse.removeEventListener('change', sync);
    };
  }, []);

  // Filters state
  const [search, setSearch] = useState('');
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
    deck.cards.some((id) => catalog.getCard(id)?.type === 'companion'),
  );
  const [fiveSetsOnly, setFiveSetsOnly] = useState(false);
  const [fiveSetsBoxId, setFiveSetsBoxId] = useState<string>('all');
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavorites());

  // Infinite scroll pagination
  const [visibleCount, setVisibleCount] = useState(INITIAL_CHUNK);

  // Deck view mode in right column / deck tab: 'grid' vs 'list'
  const [deckViewMode, setDeckViewMode] = useState<'grid' | 'list'>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia(TABBED_LAYOUT_MQ).matches ? 'list' : 'grid';
    }
    return 'grid';
  });

  // UI modals
  const [heroPickerOpen, setHeroPickerOpen] = useState(false);
  const [heroSearch, setHeroSearch] = useState('');
  const [openLandSlot, setOpenLandSlot] = useState<number | null>(null);
  const [activeLandTab, setActiveLandTab] = useState<Exclude<LandType, 'rainbow'>>('blue');
  const [dragLandSlot, setDragLandSlot] = useState<number | null>(null);
  const [dragOverLandSlot, setDragOverLandSlot] = useState<number | null>(null);
  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  const [inspectedCard, setInspectedCard] = useState<CardData | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmReroll, setConfirmReroll] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const catalogScrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string, durationMs = 1800) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const errors = validateSavedDeck(draft);
  const isDirty = serializeDraft(draft) !== initialSignature;
  const hero = catalog.getHero(draft.heroId) ?? heroes[0];

  const requestClose = useCallback(() => {
    if (!isDirty) {
      onClose();
      return;
    }
    soundEngine.playModalOpen();
    setConfirmLeave(true);
  }, [isDirty, onClose]);

  const filteredHeroes = useMemo(() => {
    const q = heroSearch.trim().toLowerCase();
    if (!q) return heroes;
    return heroes.filter((item) => `${item.name} ${item.text ?? ''}`.toLowerCase().includes(q));
  }, [heroSearch]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of draft.cards) map.set(id, (map.get(id) ?? 0) + 1);
    return map;
  }, [draft.cards]);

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
    () => (activePoolLimits ? validateDeckAgainstPool(draft.cards, activePoolLimits) : null),
    [activePoolLimits, draft.cards],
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const myLandsSet = onlyMyLands ? new Set<LandType>([...draft.lands, 'rainbow']) : null;

    const list = cards.filter((card) => {
      if (activePoolLimits && !activePoolLimits.has(card.id)) return false;
      if (card.type === 'companion' && !showCompanions) return false;
      if (selectedTypes.length > 0 && card.type !== 'companion' && !selectedTypes.includes(card.type)) {
        return false;
      }
      if (selectedTypes.length > 0 && card.type === 'companion' && !showCompanions) {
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
    search,
    sortBy,
    selectedTypes,
    costFilter,
    selectedLands,
    onlyMyLands,
    draft.lands,
    atkFilter,
    defFilter,
    favoritesOnly,
    floopOnly,
    showCompanions,
    activePoolLimits,
    favorites,
  ]);

  useEffect(() => {
    setVisibleCount(INITIAL_CHUNK);
  }, [
    search,
    sortBy,
    selectedTypes,
    costFilter,
    selectedLands,
    onlyMyLands,
    atkFilter,
    defFilter,
    favoritesOnly,
    floopOnly,
    showCompanions,
    activePoolLimits,
  ]);

  const visibleCards = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scrollEl = catalogScrollRef.current;
    if (visibleCount >= filtered.length) return;

    const handleScroll = () => {
      if (!scrollEl) return;
      if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - SCROLL_PREFETCH_THRESHOLD) {
        setVisibleCount((prev) => Math.min(prev + CHUNK_SIZE, filtered.length));
      }
    };

    if (scrollEl) {
      scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    }

    let observer: IntersectionObserver | null = null;
    if (sentinel) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setVisibleCount((prev) => Math.min(prev + CHUNK_SIZE, filtered.length));
          }
        },
        { root: scrollEl, rootMargin: OBSERVER_ROOT_MARGIN, threshold: 0.01 },
      );
      observer.observe(sentinel);
    }

    return () => {
      if (scrollEl) scrollEl.removeEventListener('scroll', handleScroll);
      if (observer) observer.disconnect();
    };
  }, [filtered.length, visibleCount]);

  const addCard = useCallback(
    (card: CardData) => {
      const maxCopies = getCardMaxCopies(card.id);
      setDraft((d) => {
        if (maxCopies <= 0) {
          soundEngine.playError();
          showToast(`Карта «${card.name}» не входит в выбранные наборы`);
          return d;
        }
        const currentCount = d.cards.filter((id) => id === card.id).length;
        if (currentCount >= maxCopies) {
          soundEngine.playError();
          showToast(
            activePoolLimits && maxCopies < CONFIG.copyLimit
              ? `В выбранных наборах только ${maxCopies} шт. карты «${card.name}»`
              : `Максимум ${maxCopies} копии карты «${card.name}»`,
          );
          return d;
        }
        soundEngine.playCardSelect();
        return { ...d, cards: [...d.cards, card.id] };
      });
    },
    [activePoolLimits, getCardMaxCopies, showToast],
  );

  const removeCardAtIndex = useCallback((index: number) => {
    soundEngine.playCardDiscard();
    setDraft((d) => {
      if (index < 0 || index >= d.cards.length) return d;
      const next = [...d.cards];
      next.splice(index, 1);
      return { ...d, cards: next };
    });
  }, []);

  const removeLastCopyOfCard = useCallback((cardId: string) => {
    soundEngine.playCardDiscard();
    setDraft((d) => {
      const idx = d.cards.lastIndexOf(cardId);
      if (idx < 0) return d;
      const next = [...d.cards];
      next.splice(idx, 1);
      return { ...d, cards: next };
    });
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

  const setLandArt = useCallback((index: number, type: Exclude<LandType, 'rainbow'>, artId: string) => {
    setDraft((d) => {
      const lands = [...d.lands];
      lands[index] = type;
      const landIds = Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => d.landIds?.[i] ?? null);
      landIds[index] = artId;
      return { ...d, lands, landIds };
    });
    setOpenLandSlot(null);
  }, []);

  const swapLands = useCallback((fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= CONFIG.landsPerPlayer) return;
    setDraft((d) => {
      const lands = [...d.lands];
      const tempLand = lands[fromIndex]!;
      lands[fromIndex] = lands[toIndex]!;
      lands[toIndex] = tempLand;

      const landIds = Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => d.landIds?.[i] ?? null);
      const tempId = landIds[fromIndex] ?? null;
      landIds[fromIndex] = landIds[toIndex] ?? null;
      landIds[toIndex] = tempId;

      return { ...d, lands, landIds };
    });
  }, []);

  const handleRandomFill = useCallback(() => {
    if (draft.cards.length >= CONFIG.deckSize) {
      setConfirmReroll(true);
      return;
    }
    const prevCount = draft.cards.length;
    const newCards = generateRandomDeck(draft.heroId, draft.lands, draft.cards, activePoolLimits ?? undefined);
    setDraft((d) => ({ ...d, cards: newCards }));
    const added = newCards.length - prevCount;
    showToast(added > 0 ? `Добавлено ${added} карт(ы)` : 'Колода уже полная');
  }, [activePoolLimits, draft.cards, draft.heroId, draft.lands, showToast]);

  const handleRerollConfirmed = useCallback(() => {
    const newCards = generateRandomDeck(draft.heroId, draft.lands, [], activePoolLimits ?? undefined);
    setDraft((d) => ({ ...d, cards: newCards }));
    setConfirmReroll(false);
    showToast(`Колода пересобрана (${newCards.length} карт)`);
  }, [activePoolLimits, draft.heroId, draft.lands, showToast]);

  const unplayableCount = useMemo(
    () => countUnplayableCards(draft.cards, draft.lands),
    [draft.cards, draft.lands],
  );

  const save = useCallback(() => {
    if (errors.length > 0) {
      soundEngine.playError();
      const baseError =
        draft.cards.length < CONFIG.deckSize
          ? `Не хватает ${CONFIG.deckSize - draft.cards.length} карт до минимума ${CONFIG.deckSize}`
          : errors[0]!;
      showToast(
        unplayableCount > 0 ? `${baseError} · нет подходящей земли для ${unplayableCount} карт` : baseError,
        2000,
      );
      return;
    }
    if (activePoolLimits && poolCheck && (poolCheck.disallowed > 0 || poolCheck.overLimit > 0)) {
      soundEngine.playError();
      showToast('В колоде есть карты вне лимита 5 наборов — нажмите «Убрать лишние» или отключите фильтр', 2400);
      return;
    }
    soundEngine.playDeckSave();
    onSave({
      ...draft,
      name: draft.name.trim(),
      cards: [...draft.cards],
      lands: [...draft.lands],
      landIds: Array.from({ length: draft.lands.length }, (_, i) => draft.landIds?.[i] ?? null),
    });
  }, [activePoolLimits, draft, errors, onSave, poolCheck, showToast, unplayableCount]);

  const landVariants = useMemo(() => {
    const seen = new Map<LandType, number>();
    return draft.lands.map((type) => {
      const next = (seen.get(type) ?? 0) + 1;
      seen.set(type, next);
      return next;
    });
  }, [draft.lands]);

  const deckSlots = useMemo(() => {
    const slotCount = Math.max(CONFIG.deckSize, draft.cards.length);
    return Array.from({ length: slotCount }, (_, index) => {
      const cardId = draft.cards[index];
      return cardId ? { index, card: catalog.getCard(cardId) ?? null, cardId } : { index, card: null, cardId: null };
    });
  }, [draft.cards]);

  const groupedDeck = useMemo(() => {
    const map = new Map<string, { card: CardData; count: number; indices: number[] }>();
    draft.cards.forEach((id, index) => {
      const existing = map.get(id);
      if (existing) {
        existing.count += 1;
        existing.indices.push(index);
      } else {
        const card = catalog.getCard(id);
        if (card) {
          map.set(id, { card, count: 1, indices: [index] });
        }
      }
    });
    return Array.from(map.values()).sort(
      (a, b) => a.card.cost - b.card.cost || a.card.name.localeCompare(b.card.name, 'ru'),
    );
  }, [draft.cards]);

  const isDeckValid = errors.length === 0;
  const isDeckFull = draft.cards.length >= CONFIG.deckSize;
  const landArtsForTab = useMemo(() => getLandArts(activeLandTab), [activeLandTab]);

  const handleMobileTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, idx: number) => {
    const order: MobileTabId[] = ['catalog', 'deck', 'hero_lands'];
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = order.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const targetTab = order[nextIdx]!;
    setMobileTab(targetTab);
    document.getElementById(`cw-mobile-tab-${targetTab}`)?.focus();
  };

  const renderLandDots = () => (
    <span className="cw-lands-dots" aria-hidden="true">
      {Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => {
        const rawLand = draft.lands[i];
        const landType: Exclude<LandType, 'rainbow'> =
          rawLand && isPlayableLandType(rawLand) ? rawLand : 'blue';
        return (
          <span
            key={i}
            className={`cw-land-dot cw-land-dot--${landType}`}
            title={LAND_META[landType].label}
          />
        );
      })}
    </span>
  );

  const renderLandSlots = (showReorderButtons: boolean) => (
    <div className="cw-lands-slots">
      {Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => {
        const rawLand = draft.lands[i];
        const landType: Exclude<LandType, 'rainbow'> =
          rawLand && isPlayableLandType(rawLand) ? rawLand : 'blue';
        const variant = landVariants[i] ?? 1;
        const imgUrl = resolveLandImageUrl(landType, draft.landIds?.[i], variant);
        const isOpen = openLandSlot === i;
        const isDragOver = dragOverLandSlot === i && dragLandSlot !== i;

        return (
          <div
            key={i}
            className={`cw-land-slot-wrap ${isDragOver ? 'is-drag-over' : ''}`}
            draggable={!isCoarsePointer}
            onDragStart={(e) => {
              setDragLandSlot(i);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(i));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverLandSlot !== i) setDragOverLandSlot(i);
            }}
            onDragLeave={() => {
              if (dragOverLandSlot === i) setDragOverLandSlot(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragLandSlot ?? Number(e.dataTransfer.getData('text/plain'));
              setDragLandSlot(null);
              setDragOverLandSlot(null);
              if (Number.isInteger(from) && from >= 0 && from < CONFIG.landsPerPlayer) {
                swapLands(from, i);
              }
            }}
            onDragEnd={() => {
              setDragLandSlot(null);
              setDragOverLandSlot(null);
            }}
          >
            <button
              type="button"
              className={`cw-land-slot ${isOpen ? 'is-active' : ''} cw-land-slot--${landType}`}
              onClick={() => {
                setActiveLandTab(landType);
                setOpenLandSlot(i);
              }}
              title={`Зона ${i + 1}: ${LAND_META[landType].label} — нажмите, чтобы выбрать землю и арт`}
            >
              {imgUrl && (
                <img
                  src={imgUrl}
                  alt={LAND_META[landType].label}
                  decoding="async"
                  draggable={false}
                  fetchPriority="high"
                />
              )}
              <span className="cw-land-slot-badge">
                {i + 1}. {LAND_META[landType].shortLabel}
              </span>
            </button>

            {showReorderButtons && (
              <div className="cw-land-slot-reorder">
                <button
                  type="button"
                  className="cw-land-step-btn cw-btn-3d btn-dark btn-sm"
                  disabled={i === 0}
                  onClick={() => swapLands(i, i - 1)}
                  aria-label={`Сдвинуть землю ${i + 1} влево`}
                  title="Сдвинуть влево"
                >
                  <IconChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="cw-land-step-btn cw-btn-3d btn-dark btn-sm"
                  disabled={i >= CONFIG.landsPerPlayer - 1}
                  onClick={() => swapLands(i, i + 1)}
                  aria-label={`Сдвинуть землю ${i + 1} вправо`}
                  title="Сдвинуть вправо"
                >
                  <IconChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const renderFilterControls = (includeSearch: boolean) => (
    <div className="cw-filters-box">
      {includeSearch && (
        <div className="cw-search-wrap">
          <IconSearch size={15} className="cw-search-icon" />
          <input
            type="search"
            className="cw-control cw-search-input"
            placeholder="Поиск карты…"
            style={{ fontSize: '16px', borderRadius: '10px' }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Поиск карты"
          />
        </div>
      )}

      <div className="cw-filter-selects-row">
        <label className="cw-filter-field">
          <span>Сортировка</span>
          <select
            className="cw-control"
            style={{ borderRadius: '10px' }}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
          >
            <option value="default">По умолчанию</option>
            <option value="cost">По стоимости</option>
            <option value="name">По алфавиту</option>
            <option value="type">По типу</option>
            <option value="attack">По атаке (убыв.)</option>
            <option value="defense">По защите (убыв.)</option>
          </select>
        </label>

        <label className="cw-filter-field">
          <span>Стоимость</span>
          <select
            className="cw-control"
            style={{ borderRadius: '10px' }}
            value={costFilter}
            onChange={(e) => setCostFilter(e.target.value as CostFilter)}
          >
            <option value="all">Любая</option>
            <option value="0">0 действий</option>
            <option value="1">1 действие</option>
            <option value="2">2 действия</option>
            <option value="3+">3+ действий</option>
          </select>
        </label>
      </div>

      <div className="cw-land-filter" role="group" aria-label="Фильтры по землям">
        <div className="cw-land-filter-head">
          <span className="cw-land-filter-title">Земли</span>
          <button
            type="button"
            className={`cw-filter-chip cw-my-lands-chip ${onlyMyLands ? 'is-active is-on' : ''}`}
            aria-pressed={onlyMyLands}
            onClick={() => setOnlyMyLands((v) => !v)}
            title="Показывать только карты, подходящие под 4 земли колоды + радугу"
          >
            {onlyMyLands && <IconCheck size={12} />}
            <span>Мои земли</span>
            {renderLandDots()}
          </button>
        </div>
        <div className="cw-filter-chips-grid">
          {LAND_FILTER_BUTTONS.map(({ type, label, color }) => {
            const active = selectedLands.includes(type);
            return (
              <button
                key={type}
                type="button"
                className={`cw-filter-chip ${active ? 'is-active is-on' : ''}`}
                aria-pressed={active}
                onClick={() => toggleLandFilter(type)}
                title={label}
              >
                <IconLandscapeDot color={color} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cw-stat-filters" role="group" aria-label="Фильтры существ по характеристикам">
        <div className="cw-stat-row">
          <span className="cw-stat-label" title="Атака существ"><IconSword size={14} /></span>
          <div className="cw-stat-chip-group" role="group" aria-label="Атака">
            {(['all', '0-2', '3-4', '5+'] as const).map((range) => (
              <button
                key={range}
                type="button"
                className={`cw-stat-chip ${atkFilter === range ? 'is-active is-on' : ''}`}
                onClick={() => setAtkFilter(range)}
                aria-pressed={atkFilter === range}
              >
                {range === 'all' ? 'Все' : range}
              </button>
            ))}
          </div>
        </div>

        <div className="cw-stat-row">
          <span className="cw-stat-label" title="Защита существ"><IconShield size={14} /></span>
          <div className="cw-stat-chip-group" role="group" aria-label="Защита">
            {(['all', '1-3', '4-6', '7+'] as const).map((range) => (
              <button
                key={range}
                type="button"
                className={`cw-stat-chip ${defFilter === range ? 'is-active is-on' : ''}`}
                onClick={() => setDefFilter(range)}
                aria-pressed={defFilter === range}
              >
                {range === 'all' ? 'Все' : range}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cw-filter-stack" role="group" aria-label="Фильтры по типу и свойствам">
        {BASE_TYPES.map((t) => {
          const active = selectedTypes.includes(t.value);
          return (
            <button
              key={t.value}
              type="button"
              className={`cw-pill ${active ? 'is-on' : ''}`}
              aria-pressed={active}
              onClick={() => toggleType(t.value)}
            >
              {t.label}
            </button>
          );
        })}

        <button
          type="button"
          className={`cw-pill ${favoritesOnly ? 'is-on' : ''}`}
          aria-pressed={favoritesOnly}
          onClick={() => setFavoritesOnly((v) => !v)}
        >
          <IconStar size={14} /> Избранные
        </button>

        <button
          type="button"
          className={`cw-pill ${floopOnly ? 'is-on' : ''}`}
          aria-pressed={floopOnly}
          onClick={() => setFloopOnly((v) => !v)}
        >
          С флюпом
        </button>

        <button
          type="button"
          className={`cw-pill ${showCompanions ? 'is-on' : ''}`}
          aria-pressed={showCompanions}
          onClick={() => setShowCompanions((v) => !v)}
        >
          Парные (2×2)
        </button>
      </div>

      <div className="cw-five-sets-box" role="group" aria-label="Фильтр 5 классических наборов">
        <button
          type="button"
          className={`cw-filter-chip cw-five-sets-toggle ${fiveSetsOnly ? 'is-active is-on' : ''}`}
          aria-pressed={fiveSetsOnly}
          onClick={() => setFiveSetsOnly((v) => !v)}
          title="Показать только карты из 5 классических наборов с ограничением копий по составу коробок"
        >
          {fiveSetsOnly && <IconCheck size={12} />}
          <span>5 наборов (лимит копий)</span>
        </button>

        {fiveSetsOnly && (
          <>
            <select
              className="cw-control cw-five-sets-select"
              aria-label="Выбор набора"
              value={fiveSetsBoxId}
              onChange={(e) => setFiveSetsBoxId(e.target.value)}
            >
              <option value="all">Все 5 наборов ({FIVE_SETS_CARD_POOL.size} карт · 400 шт.)</option>
              {fiveSetsList.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name} (80 шт.)
                </option>
              ))}
            </select>
            <p className="cw-five-sets-hint">
              Копии ограничены наличием в выбранных наборах (макс. {CONFIG.copyLimit} по правилам)
            </p>
          </>
        )}
      </div>

      <div className="cw-filter-footer">
        <span className="cw-filter-count">Найдено: {filtered.length}</span>
        {hasActiveFilters && (
          <button type="button" className="cw-reset-btn cw-btn-3d btn-paper btn-sm" onClick={resetFilters}>
            Сбросить
          </button>
        )}
      </div>
    </div>
  );

  const inspectedCount = inspectedCard ? counts.get(inspectedCard.id) ?? 0 : 0;
  const inspectedMaxCopies = inspectedCard ? getCardMaxCopies(inspectedCard.id) : CONFIG.copyLimit;
  const inspectedPoolTotal =
    inspectedCard && activePoolLimits ? (activePoolLimits.get(inspectedCard.id) ?? 0) : null;
  const inspectedFav = inspectedCard ? favorites.has(inspectedCard.id) : false;

  const renderHeroCard = (compactMobile: boolean) => (
    <button
      type="button"
      className={`cw-hero-split cw-paper-box ${compactMobile ? 'cw-hero-split--mobile' : ''}`}
      onClick={() => setHeroPickerOpen(true)}
      title={`Сменить героя (сейчас: ${hero?.name ?? 'Герой'})`}
      aria-label={`Сменить героя: ${hero?.name ?? 'Герой'}`}
    >
      <span className="cw-hero-thumb">
        {hero?.image ? (
          <img className="cw-hero-thumb-img" src={hero.image} alt="" decoding="async" draggable={false} fetchPriority="high" />
        ) : (
          <span className="cw-hero-thumb-fallback">{hero?.name ?? 'Герой'}</span>
        )}
      </span>
      <span className="cw-hero-split-info">
        <span className="cw-hero-split-head">
          <strong className="cw-hero-split-name">{hero?.name ?? 'Герой'}</strong>
          <span className="cw-hero-swap-cue" aria-hidden="true">
            <IconSwap size={13} />
          </span>
        </span>
        {hero?.text && (
          <span
            className={`cw-hero-split-text ${compactMobile ? 'cw-hero-split-text--full' : ''}`}
            title={hero.text}
          >
            {hero.text}
          </span>
        )}
      </span>
    </button>
  );

  return (
    <main className="cw-editor ui-v2" lang="ru">
      {toast && (
        <div className="cw-editor-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      {/* UNIFIED TABBED HEADER (hidden in 3-column desktop/landscape via @layer overrides) */}
      <header className="cw-mobile-header cw-felt-box cw-tabbed-only">
        <div className="cw-mobile-header-main">
          <button
            type="button"
            className="cw-mobile-back-btn cw-btn-3d btn-dark btn-sm"
            onClick={requestClose}
            title="Назад к списку колод"
            aria-label="Назад к списку колод"
          >
            <IconArrowLeft size={18} />
          </button>

          <div className="cw-mobile-topbar-meta">
            <span className="cw-mobile-topbar-title">{draft.name.trim() || 'Новая колода'}</span>
            <span className={`cw-mobile-topbar-count ${isDeckValid ? 'is-ok' : ''}`}>
              {draft.cards.length}/{CONFIG.deckSize}+
            </span>
          </div>

          <button
            type="button"
            className={`cw-mobile-save-btn cw-btn-3d ${isDeckValid ? 'btn-green' : 'btn-dark is-invalid'} btn-sm`}
            onClick={save}
            title={
              errors.length > 0
                ? `Не хватает ${Math.max(0, CONFIG.deckSize - draft.cards.length)} карт до минимума ${CONFIG.deckSize}`
                : 'Сохранить колоду'
            }
          >
            <IconCheck size={15} />
            <span>Сохранить</span>
          </button>
        </div>

        {mobileTab === 'catalog' && (
          <div className="cw-mobile-header-tools">
            <div className="cw-search-wrap cw-mobile-search">
              <IconSearch size={15} className="cw-search-icon" />
              <input
                type="search"
                className="cw-control cw-search-input"
                placeholder="Поиск карты…"
                style={{ fontSize: '16px', borderRadius: '10px' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Поиск карты"
              />
            </div>

            <button
              type="button"
              className={`cw-filter-chip cw-my-lands-chip cw-mobile-my-lands ${onlyMyLands ? 'is-active is-on' : ''}`}
              aria-pressed={onlyMyLands}
              onClick={() => setOnlyMyLands((v) => !v)}
              aria-label="Только под мои земли"
              title="Показывать только карты под 4 земли колоды + радугу"
            >
              {onlyMyLands && <IconCheck size={12} />}
              <span className="cw-my-lands-label">Мои земли</span>
              {renderLandDots()}
            </button>

            <button
              type="button"
              className={`cw-btn-3d ${activeFilterCount > 0 ? 'btn-green' : 'btn-dark'} btn-sm cw-mobile-filter-btn`}
              onClick={() => setFiltersModalOpen(true)}
              aria-label={activeFilterCount > 0 ? `Фильтры, активно ${activeFilterCount}` : 'Фильтры'}
            >
              <IconSliders size={15} />
              <span className="cw-filter-btn-label">Фильтры</span>
              {activeFilterCount > 0 && <span className="cw-filter-count-pill">{activeFilterCount}</span>}
            </button>
          </div>
        )}
      </header>

      {/* 3-COLUMN LEFT RAIL: Back + Single Clickable Hero Card + Filters (or compact triggers on short landscape) */}
      <aside className="cw-editor-col cw-editor-left ui-card cw-felt-box cw-three-col-only">
        <div className="cw-left-desktop-head">
          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm cw-left-back-btn"
            onClick={requestClose}
            title="Назад к списку колод"
          >
            <IconArrowLeft size={15} /> <span>Назад</span>
          </button>
        </div>

        <div className="cw-hero-box">
          {renderHeroCard(false)}
        </div>

        {isShortLandscape ? (
          <div className="cw-left-compact-filters">
            <div className="cw-search-wrap">
              <IconSearch size={14} className="cw-search-icon" />
              <input
                type="search"
                className="cw-control cw-search-input"
                placeholder="Поиск…"
                style={{ fontSize: '16px', borderRadius: '10px' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Поиск карты"
              />
            </div>

            <button
              type="button"
              className={`cw-btn-3d ${activeFilterCount > 0 ? 'btn-green' : 'btn-dark'} btn-sm cw-left-filter-btn`}
              onClick={() => setFiltersModalOpen(true)}
            >
              <IconSliders size={14} />
              <span>Фильтры{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>

            <button
              type="button"
              className={`cw-filter-chip cw-my-lands-chip ${onlyMyLands ? 'is-active is-on' : ''}`}
              aria-pressed={onlyMyLands}
              onClick={() => setOnlyMyLands((v) => !v)}
              title="Показывать только карты под 4 земли колоды"
            >
              {onlyMyLands && <IconCheck size={12} />}
              <span>Мои земли</span>
              {renderLandDots()}
            </button>
          </div>
        ) : (
          renderFilterControls(true)
        )}
      </aside>

      {/* CENTER COLUMN: 3-Col Top Lands + Shared Scrollable Catalog */}
      <section
        id="cw-panel-catalog"
        role={isTabbedLayout ? 'tabpanel' : undefined}
        aria-labelledby={isTabbedLayout ? 'cw-mobile-tab-catalog' : undefined}
        hidden={isTabbedLayout && mobileTab !== 'catalog'}
        className={`cw-editor-col cw-editor-center ${mobileTab === 'catalog' ? 'is-mobile-tab-active' : ''}`}
      >
        {/* 3-column-only top bar containing ONLY the 4 Land tiles */}
        <div className="cw-lands-bar ui-card cw-felt-box cw-three-col-only">
          {renderLandSlots(false)}
        </div>

        <div className="cw-catalog-scroll ui-card cw-felt-box" data-zoom-bounds ref={catalogScrollRef}>
          {filtered.length === 0 ? (
            <div className="cw-catalog-empty">
              <p>Нет карт по выбранным фильтрам</p>
              {hasActiveFilters && (
                <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={resetFilters}>
                  Сбросить фильтры
                </button>
              )}
            </div>
          ) : (
            <div className="cw-catalog-grid">
              {visibleCards.map((card, index) => (
                <CatalogCardTile
                  key={card.id}
                  card={card}
                  index={index}
                  inDeck={(counts.get(card.id) ?? 0) > 0}
                  count={counts.get(card.id) ?? 0}
                  maxCopies={getCardMaxCopies(card.id)}
                  poolTotal={activePoolLimits ? (activePoolLimits.get(card.id) ?? 0) : null}
                  favorite={favorites.has(card.id)}
                  isCoarsePointer={isCoarsePointer}
                  onAdd={addCard}
                  onInspect={setInspectedCard}
                  onToggleFavorite={toggleFavorite}
                />
              ))}
              {visibleCount < filtered.length && (
                <div
                  ref={sentinelRef}
                  className="cw-catalog-sentinel"
                  style={{ height: '32px', width: '100%', gridColumn: '1 / -1' }}
                  aria-hidden="true"
                />
              )}
            </div>
          )}
        </div>
      </section>

      {/* RIGHT COLUMN / TABBED DECK PANEL: Strict 2-Row Toolbar + Scrollable 40+ Cards / Grouped List */}
      <aside
        id="cw-panel-deck"
        role={isTabbedLayout ? 'tabpanel' : undefined}
        aria-labelledby={isTabbedLayout ? 'cw-mobile-tab-deck' : undefined}
        hidden={isTabbedLayout && mobileTab !== 'deck'}
        className={`cw-editor-col cw-editor-right ui-card cw-felt-box ${mobileTab === 'deck' ? 'is-mobile-tab-active' : ''}`}
      >
        <div className="cw-right-top">
          {/* Row 1: Deck name + Primary Save CTA */}
          <div className="cw-right-primary-row">
            <input
              type="text"
              className="cw-control cw-deck-name-input"
              placeholder="Название колоды…"
              maxLength={40}
              style={{ fontSize: '16px', borderRadius: '10px' }}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              aria-label="Название колоды"
            />
            <button
              type="button"
              className={`cw-save-btn cw-btn-3d ${isDeckValid ? 'btn-green' : 'btn-dark is-invalid'} btn-sm cw-three-col-only`}
              onClick={save}
              title={
                errors.length > 0
                  ? `Не хватает ${Math.max(0, CONFIG.deckSize - draft.cards.length)} карт до минимума ${CONFIG.deckSize}`
                  : 'Сохранить колоду'
              }
            >
              <IconCheck size={15} /> <span className="cw-save-btn-label">Сохранить</span>
            </button>
          </div>

          {/* Row 2: Compact aligned utility row */}
          <div className="cw-right-utility-row">
            <span className={`cw-deck-counter-pill ${isDeckValid ? 'is-ok' : ''}`}>
              {isDeckValid && <IconCheck size={13} />}
              <span>{draft.cards.length}/{CONFIG.deckSize}+</span>
              {unplayableCount > 0 && (
                <button
                  type="button"
                  className="cw-land-warn-btn"
                  onClick={() => showToast(`Нет подходящей земли для ${unplayableCount} карт`, 1800)}
                  title={`Нет подходящей земли для ${unplayableCount} карт`}
                  aria-label={`Предупреждение: нет подходящей земли для ${unplayableCount} карт`}
                >
                  !
                </button>
              )}
            </span>

            <div className="cw-view-mode-toggle" role="group" aria-label="Вид колоды">
              <button
                type="button"
                className={`cw-view-mode-btn ${deckViewMode === 'grid' ? 'is-active' : ''}`}
                onClick={() => setDeckViewMode('grid')}
                aria-pressed={deckViewMode === 'grid'}
                title="Сетка слотов"
                aria-label="Вид сеткой"
              >
                <IconGrid size={13} /> <span className="cw-view-mode-label">Сетка</span>
              </button>
              <button
                type="button"
                className={`cw-view-mode-btn ${deckViewMode === 'list' ? 'is-active' : ''}`}
                onClick={() => setDeckViewMode('list')}
                aria-pressed={deckViewMode === 'list'}
                title="Сгруппированный список карт"
                aria-label="Вид списком"
              >
                <IconList size={13} /> <span className="cw-view-mode-label">Список</span>
              </button>
            </div>

            <button
              type="button"
              className="cw-random-btn cw-btn-3d btn-orange btn-sm"
              onClick={handleRandomFill}
              title={isDeckFull ? 'Пересобрать колоду случайно' : 'Заполнить колоду случайными картами'}
              aria-label={isDeckFull ? 'Пересобрать колоду случайно' : 'Случайный набор'}
            >
              <IconDice size={14} /> <span className="cw-utility-btn-label">Случайный</span>
            </button>

            <button
              type="button"
              className="cw-clear-btn cw-btn-3d btn-red btn-sm"
              disabled={draft.cards.length === 0}
              onClick={() => setConfirmClear(true)}
              title="Очистить все карты из колоды"
              aria-label="Очистить колоду"
            >
              <IconTrash size={14} /> <span className="cw-utility-btn-label">Очистить</span>
            </button>
          </div>
        </div>

        {activePoolLimits && poolCheck && (poolCheck.disallowed > 0 || poolCheck.overLimit > 0) && (
          <div className="cw-pool-warning" role="status" aria-live="polite">
            <span className="cw-pool-warning__text">
              {poolCheck.disallowed > 0 ? `Вне наборов: ${poolCheck.disallowed}` : ''}
              {poolCheck.disallowed > 0 && poolCheck.overLimit > 0 ? ' · ' : ''}
              {poolCheck.overLimit > 0 ? `Сверх лимита: ${poolCheck.overLimit}` : ''}
            </span>
            <button
              type="button"
              className="cw-btn-3d btn-orange btn-sm"
              onClick={() => {
                soundEngine.playCardDiscard();
                setDraft((d) => ({ ...d, cards: trimCardsToPool(d.cards, activePoolLimits) }));
                showToast('Лишние карты убраны по лимиту наборов');
              }}
            >
              Убрать лишние
            </button>
          </div>
        )}

        <div className="cw-deck-scroll" data-zoom-bounds>
          {deckViewMode === 'grid' ? (
            <div className="cw-deck-slots-grid" aria-label="Карты в колоде">
              {deckSlots.map((slot) =>
                slot.card ? (
                  <DeckSlotCard
                    key={`${slot.index}-${slot.cardId}`}
                    card={slot.card}
                    index={slot.index}
                    isCoarsePointer={isCoarsePointer}
                    onRemove={removeCardAtIndex}
                    onInspect={setInspectedCard}
                  />
                ) : (
                  <div key={`empty-${slot.index}`} className="cw-deck-slot cw-deck-slot--empty">
                    <span>{slot.index + 1}</span>
                  </div>
                ),
              )}
            </div>
          ) : (
            <div className="cw-grouped-list" aria-label="Сгруппированные карты в колоде">
              {groupedDeck.length === 0 ? (
                <div className="cw-grouped-empty">
                  <p>В колоде пока нет карт</p>
                  <button
                    type="button"
                    className="cw-btn-3d btn-orange btn-sm"
                    onClick={handleRandomFill}
                  >
                    <IconDice size={14} /> Заполнить случайно
                  </button>
                </div>
              ) : (
                groupedDeck.map((group) => {
                  const maxCopies = getCardMaxCopies(group.card.id);
                  const isOverPool = Boolean(activePoolLimits) && group.count > maxCopies;
                  return (
                    <div key={group.card.id} className={`cw-grouped-item ${isOverPool ? 'is-over-pool' : ''}`}>
                      <button
                        type="button"
                        className="cw-grouped-inspect-btn"
                        onClick={() => setInspectedCard(group.card)}
                        title={`Осмотреть «${group.card.name}»`}
                      >
                        <span className="cw-grouped-cost" title={`Стоимость: ${group.card.cost} действий`}>
                          {group.card.cost}
                        </span>
                        <span className="cw-grouped-name">{group.card.name}</span>
                      </button>
                      <div className="cw-grouped-controls">
                        <button
                          type="button"
                          className="cw-grouped-btn cw-grouped-minus cw-btn-3d btn-red btn-sm"
                          onClick={() => removeCardAtIndex(group.indices[group.indices.length - 1]!)}
                          aria-label={`Убрать копию ${group.card.name}`}
                          title="Убрать копию"
                        >
                          −
                        </button>
                        <span className="cw-grouped-count">
                          {activePoolLimits ? `×${group.count}/${maxCopies}` : `×${group.count}`}
                        </span>
                        <button
                          type="button"
                          className="cw-grouped-btn cw-grouped-plus cw-btn-3d btn-green btn-sm"
                          disabled={group.count >= maxCopies}
                          onClick={() => addCard(group.card)}
                          aria-label={`Добавить копию ${group.card.name}`}
                          title={
                            group.count >= maxCopies
                              ? activePoolLimits && maxCopies < CONFIG.copyLimit
                                ? `В выбранных наборах только ${maxCopies} шт.`
                                : `Максимум ${maxCopies} копии`
                              : 'Добавить копию'
                          }
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </aside>

      {/* TABBED HERO & LANDS PANEL */}
      <section
        id="cw-panel-hero_lands"
        role={isTabbedLayout ? 'tabpanel' : undefined}
        aria-labelledby={isTabbedLayout ? 'cw-mobile-tab-hero_lands' : undefined}
        hidden={!isTabbedLayout || mobileTab !== 'hero_lands'}
        className={`cw-editor-col cw-mobile-hero-lands ui-card cw-felt-box cw-tabbed-only ${
          mobileTab === 'hero_lands' ? 'is-mobile-tab-active' : ''
        }`}
      >
        <div className="cw-mobile-hl-scroll">
          <div className="cw-mobile-hl-section">
            <h2 className="cw-mobile-hl-heading">Герой колоды (нажмите для смены)</h2>
            {renderHeroCard(true)}
          </div>

          <div className="cw-mobile-hl-section">
            <h2 className="cw-mobile-hl-heading">4 земли колоды (порядок зон 1–4)</h2>
            <p className="cw-mobile-hl-hint">Нажмите на землю, чтобы сменить стихию и арт, или двигайте стрелками.</p>
            {renderLandSlots(true)}
          </div>
        </div>
      </section>

      {/* TABBED BOTTOM THUMB-ZONE TABS (hidden on 3-col desktop/landscape via @layer overrides) */}
      <nav
        className="cw-mobile-bottom-nav cw-felt-box cw-tabbed-only"
        role="tablist"
        aria-label="Разделы редактора"
      >
        <button
          id="cw-mobile-tab-catalog"
          type="button"
          role="tab"
          aria-selected={mobileTab === 'catalog'}
          aria-controls="cw-panel-catalog"
          tabIndex={mobileTab === 'catalog' ? 0 : -1}
          className={`cw-mobile-tab-btn ${mobileTab === 'catalog' ? 'is-active' : ''}`}
          onClick={() => setMobileTab('catalog')}
          onKeyDown={(e) => handleMobileTabKeyDown(e, 0)}
        >
          <IconSearch size={17} />
          <span>Каталог</span>
        </button>

        <button
          id="cw-mobile-tab-deck"
          type="button"
          role="tab"
          aria-selected={mobileTab === 'deck'}
          aria-controls="cw-panel-deck"
          tabIndex={mobileTab === 'deck' ? 0 : -1}
          className={`cw-mobile-tab-btn ${mobileTab === 'deck' ? 'is-active' : ''}`}
          onClick={() => setMobileTab('deck')}
          onKeyDown={(e) => handleMobileTabKeyDown(e, 1)}
        >
          <IconCards size={17} />
          <span>Колода ({draft.cards.length})</span>
        </button>

        <button
          id="cw-mobile-tab-hero_lands"
          type="button"
          role="tab"
          aria-selected={mobileTab === 'hero_lands'}
          aria-controls="cw-panel-hero_lands"
          tabIndex={mobileTab === 'hero_lands' ? 0 : -1}
          className={`cw-mobile-tab-btn ${mobileTab === 'hero_lands' ? 'is-active' : ''}`}
          onClick={() => setMobileTab('hero_lands')}
          onKeyDown={(e) => handleMobileTabKeyDown(e, 2)}
        >
          <IconCrown size={17} />
          <span>Герой и земли</span>
        </button>
      </nav>

      {/* Mobile Filter Sheet Modal (native <dialog> focus trap + Esc) */}
      <CwDialog
        open={filtersModalOpen}
        onClose={() => setFiltersModalOpen(false)}
        className="cw-felt-box cw-dialog--filters"
        title="Фильтры каталога"
        titleId="mobile-filters-dialog-title"
      >
        <div className="cw-dialog__body cw-dialog-filters-body">
          {renderFilterControls(false)}
        </div>
        <div className="cw-dialog__actions">
          {hasActiveFilters && (
            <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={resetFilters}>
              Сбросить все
            </button>
          )}
          <button
            type="button"
            className="cw-btn-3d btn-green btn-sm"
            onClick={() => setFiltersModalOpen(false)}
          >
            Показать ({filtered.length})
          </button>
        </div>
      </CwDialog>

      {/* Card Inspect Modal (Touch long-press / Right-click / List row tap) */}
      <CwDialog
        open={inspectedCard !== null}
        onClose={() => setInspectedCard(null)}
        className="cw-felt-box cw-dialog--card-zoom"
        title={inspectedCard?.name}
        titleId="editor-card-inspect-title"
      >
        {inspectedCard && (
          <>
            <div className="cw-dialog__body">
              <div className="card-zoom-layout">
                <div className="card-zoom-art-wrap">
                  {inspectedCard.image ? (
                    <img
                      src={inspectedCard.image}
                      alt={inspectedCard.name}
                      className="card-zoom-art"
                      decoding="async"
                      draggable={false}
                    />
                  ) : (
                    <div className="cw-card-fallback">{inspectedCard.name}</div>
                  )}
                </div>
                <div className="card-zoom-info">
                  <div className="card-zoom-tags">
                    <span className={`card-zoom-tag land-${inspectedCard.landType}`}>
                      {LAND_META[inspectedCard.landType]?.label ?? inspectedCard.landType}
                    </span>
                    <span className="card-zoom-tag type">
                      {TYPE_LABELS[inspectedCard.type]}
                    </span>
                    <span className="card-zoom-tag cost">
                      Стоимость: {inspectedCard.cost}
                    </span>
                  </div>

                  {inspectedCard.type === 'creature' && (
                    <div className="card-zoom-stats">
                      <span className="card-zoom-stat-pill">
                        <small>Атака</small>
                        <b>{inspectedCard.attack ?? 0}</b>
                      </span>
                      <span className="card-zoom-stat-pill">
                        <small>Защита</small>
                        <b>{inspectedCard.defense ?? 0}</b>
                      </span>
                    </div>
                  )}

                  {inspectedCard.description && (
                    <div className="card-zoom-abilities">
                      <div className="card-zoom-ability">{inspectedCard.description}</div>
                    </div>
                  )}

                  <div className="card-zoom-status">
                    В колоде: <strong>{inspectedCount}</strong> / {inspectedMaxCopies}
                    {inspectedPoolTotal !== null && (
                      <span> (в выбранных наборах: {inspectedPoolTotal} шт.)</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="cw-dialog__actions">
              <button
                type="button"
                className={`cw-btn-3d ${inspectedFav ? 'btn-gold' : 'btn-dark'} btn-sm`}
                onClick={() => toggleFavorite(inspectedCard.id)}
              >
                <IconStar size={14} /> {inspectedFav ? 'В избранном' : 'В избранное'}
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-red btn-sm"
                disabled={inspectedCount === 0}
                onClick={() => removeLastCopyOfCard(inspectedCard.id)}
              >
                − Убрать
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-green btn-sm"
                disabled={inspectedCount >= inspectedMaxCopies}
                onClick={() => addCard(inspectedCard)}
              >
                + Добавить
              </button>
            </div>
          </>
        )}
      </CwDialog>

      {/* Hero Visual Picker Dialog */}
      <CwDialog
        open={heroPickerOpen}
        onClose={() => {
          soundEngine.playModalClose();
          setHeroPickerOpen(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-dialog--heroes cw-felt-box"
        title={`Выбор героя (${heroes.length})`}
        titleId="hero-picker-dialog-title"
      >
        <div className="cw-dialog__body">
          <input
            type="search"
            autoFocus={!isCoarsePointer}
            className="cw-hero-picker-search cw-control"
            placeholder="Поиск героя по имени или способности…"
            style={{ fontSize: '16px', borderRadius: '10px' }}
            value={heroSearch}
            onChange={(e) => setHeroSearch(e.target.value)}
          />
          <div className="cw-hero-picker-grid">
            {filteredHeroes.map((item) => {
              const isSelected = item.id === draft.heroId;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`cw-hero-picker-card ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => {
                    setDraft((d) => ({ ...d, heroId: item.id }));
                    setHeroPickerOpen(false);
                  }}
                  title={`${item.name}${item.text ? ` — ${item.text}` : ''}`}
                >
                  {item.image ? (
                    <img
                      src={item.image}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                    />
                  ) : (
                    <span>{item.name}</span>
                  )}
                  <span className="cw-hero-picker-card__name">{item.name}</span>
                  {item.text && (
                    <span className="cw-hero-picker-card__ability">{item.text}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </CwDialog>

      {/* Land & Art Picker Dialog */}
      <CwDialog
        open={openLandSlot !== null}
        onClose={() => {
          soundEngine.playModalClose();
          setOpenLandSlot(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-dialog--lands cw-felt-box"
        title={openLandSlot !== null ? `Земля для слота #${openLandSlot + 1}` : undefined}
        titleId="land-picker-dialog-title"
      >
        {openLandSlot !== null && (
          <>
            <div className="cw-dialog__body">
              <div className="cw-land-type-tabs" role="tablist" aria-label="Типы земель">
                {PLAYABLE_LAND_TYPES.map((type, idx) => {
                  const isActive = activeLandTab === type;
                  return (
                    <button
                      key={type}
                      id={`cw-land-tab-${type}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      tabIndex={isActive ? 0 : -1}
                      className={`cw-land-type-tab ${isActive ? 'is-active' : ''}`}
                      onClick={() => setActiveLandTab(type)}
                      onKeyDown={(e) => {
                        let nextIdx: number | null = null;
                        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % PLAYABLE_LAND_TYPES.length;
                        else if (e.key === 'ArrowLeft')
                          nextIdx = (idx - 1 + PLAYABLE_LAND_TYPES.length) % PLAYABLE_LAND_TYPES.length;
                        else if (e.key === 'Home') nextIdx = 0;
                        else if (e.key === 'End') nextIdx = PLAYABLE_LAND_TYPES.length - 1;
                        if (nextIdx === null) return;
                        e.preventDefault();
                        const nextType = PLAYABLE_LAND_TYPES[nextIdx]!;
                        setActiveLandTab(nextType);
                        document.getElementById(`cw-land-tab-${nextType}`)?.focus();
                      }}
                    >
                      {LAND_META[type].shortLabel}
                    </button>
                  );
                })}
              </div>

              <div className="cw-land-art-grid">
                {landArtsForTab.map((art) => {
                  const isSelected =
                    draft.lands[openLandSlot] === art.landType &&
                    draft.landIds?.[openLandSlot] === art.id;
                  return (
                    <button
                      key={art.id}
                      type="button"
                      className={`cw-land-art-option ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => setLandArt(openLandSlot, art.landType, art.id)}
                      title={`${art.name} (${LAND_META[art.landType].label})`}
                    >
                      <img
                        src={art.image}
                        alt={art.name}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="cw-dialog__actions">
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                disabled={openLandSlot <= 0}
                onClick={() => {
                  if (openLandSlot > 0) {
                    swapLands(openLandSlot, openLandSlot - 1);
                    setOpenLandSlot(openLandSlot - 1);
                  }
                }}
              >
                ◀ Левее
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                disabled={openLandSlot >= CONFIG.landsPerPlayer - 1}
                onClick={() => {
                  if (openLandSlot < CONFIG.landsPerPlayer - 1) {
                    swapLands(openLandSlot, openLandSlot + 1);
                    setOpenLandSlot(openLandSlot + 1);
                  }
                }}
              >
                Правее ▶
              </button>
            </div>
          </>
        )}
      </CwDialog>

      {/* Dialog: Unsaved Changes Guard on Exit */}
      <CwDialog
        open={confirmLeave}
        onClose={() => {
          soundEngine.playModalClose();
          setConfirmLeave(false);
        }}
        title="Несохранённые изменения"
        titleId="leave-editor-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">
            В колоде есть несохранённые правки. Сохранить их перед выходом?
          </p>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setConfirmLeave(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-red btn-sm"
            onClick={() => {
              setConfirmLeave(false);
              onClose();
            }}
          >
            Выйти без сохранения
          </button>
          {isDeckValid && (
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm"
              onClick={() => {
                setConfirmLeave(false);
                save();
              }}
            >
              <IconCheck size={14} /> Сохранить
            </button>
          )}
        </div>
      </CwDialog>

      {/* Dialog: Confirm Clear Deck */}
      <CwDialog
        open={confirmClear}
        onClose={() => {
          soundEngine.playModalClose();
          setConfirmClear(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Очистить колоду?"
        titleId="clear-deck-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">Все набранные карты ({draft.cards.length} шт.) будут убраны из колоды.</p>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus={!isCoarsePointer}
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setConfirmClear(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-red btn-sm"
            onClick={() => {
              setDraft((d) => ({ ...d, cards: [] }));
              setConfirmClear(false);
              showToast('Колода очищена');
            }}
          >
            Очистить
          </button>
        </div>
      </CwDialog>

      {/* Dialog: Confirm Re-roll Deck */}
      <CwDialog
        open={confirmReroll}
        onClose={() => {
          soundEngine.playModalClose();
          setConfirmReroll(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Пересобрать колоду случайно?"
        titleId="reroll-deck-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">
            В колоде уже {draft.cards.length} карт. Все текущие карты будут заменены сбалансированным случайным набором под выбранные земли.
          </p>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus={!isCoarsePointer}
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setConfirmReroll(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-orange btn-sm"
            onClick={handleRerollConfirmed}
          >
            <IconDice size={14} /> Заполнить заново
          </button>
        </div>
      </CwDialog>
    </main>
  );
}

/**
 * Hold-zoom & touch-inspect hook:
 * - On fine pointers (desktop mouse): hover/hold smoothly zooms inside `[data-zoom-bounds]`.
 * - On coarse pointers (touch): holding 400ms opens Card Inspect `<CwDialog>` so fingers never cover the zoomed card, while tapping <400ms executes the quick action (+1 / -1).
 */
function useHoldZoom<T extends HTMLElement>(
  targetScale: number,
  isCoarsePointer: boolean,
  onTouchInspect?: () => void,
) {
  const elRef = useRef<T | null>(null);
  const [origin, setOrigin] = useState('50% 50%');
  const [scale, setScale] = useState(targetScale);
  const [holdZoomed, setHoldZoomed] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const didHoldRef = useRef(false);

  const clearHoldTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearHoldTimer();
  }, [clearHoldTimer]);

  const updateZoomGeometry = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const boundedScale = computeBoundedZoomScale(el, targetScale);
    setScale(boundedScale);
    setOrigin(computeZoomOrigin(el, boundedScale));
  }, [targetScale]);

  const onMouseEnter = useCallback(() => {
    if (!isCoarsePointer) updateZoomGeometry();
  }, [isCoarsePointer, updateZoomGeometry]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      didHoldRef.current = false;
      startPosRef.current = { x: e.clientX, y: e.clientY };
      clearHoldTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        didHoldRef.current = true;
        if ((e.pointerType === 'touch' || isCoarsePointer) && onTouchInspect) {
          onTouchInspect();
          return;
        }
        updateZoomGeometry();
        setHoldZoomed(true);
      }, HOLD_ZOOM_DELAY_MS);
    },
    [clearHoldTimer, isCoarsePointer, onTouchInspect, updateZoomGeometry],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (!startPosRef.current || timerRef.current === null) return;
      const dx = e.clientX - startPosRef.current.x;
      const dy = e.clientY - startPosRef.current.y;
      if (Math.hypot(dx, dy) > HOLD_MOVE_TOLERANCE_PX) {
        clearHoldTimer();
        startPosRef.current = null;
      }
    },
    [clearHoldTimer],
  );

  const endHold = useCallback(() => {
    clearHoldTimer();
    startPosRef.current = null;
    setHoldZoomed(false);
  }, [clearHoldTimer]);

  const handleTapClick = useCallback((e: ReactMouseEvent, action: () => void) => {
    if (didHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      didHoldRef.current = false;
      return;
    }
    action();
  }, []);

  return {
    elRef,
    origin,
    scale,
    holdZoomed,
    onMouseEnter,
    onPointerDown,
    onPointerMove,
    onPointerUp: endHold,
    onPointerCancel: endHold,
    onPointerLeave: endHold,
    handleTapClick,
  };
}

interface CatalogCardTileProps {
  card: CardData;
  index?: number;
  inDeck: boolean;
  count?: number;
  maxCopies: number;
  poolTotal: number | null;
  favorite: boolean;
  isCoarsePointer: boolean;
  onAdd: (card: CardData) => void;
  onInspect: (card: CardData) => void;
  onToggleFavorite: (cardId: string) => void;
}

const CatalogCardTile = memo(
  function CatalogCardTile({
    card,
    index = 0,
    inDeck,
    count = 0,
    maxCopies,
    poolTotal,
    favorite,
    isCoarsePointer,
    onAdd,
    onInspect,
    onToggleFavorite,
  }: CatalogCardTileProps) {
    const inspectSelf = useCallback(() => onInspect(card), [card, onInspect]);
    const {
      elRef,
      origin,
      scale,
      holdZoomed,
      onMouseEnter,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      handleTapClick,
    } = useHoldZoom<HTMLDivElement>(CATALOG_ZOOM_SCALE, isCoarsePointer, inspectSelf);

    const visualStyle = {
      '--cw-zoom-scale': scale,
      '--cw-zoom-origin': origin,
    } as CSSProperties;

    const isMaxed = poolTotal !== null && count >= maxCopies;

    return (
      <div
        ref={elRef}
        className={`cw-card-tile ${inDeck ? 'is-in-deck' : ''} ${isMaxed ? 'is-maxed' : ''} ${holdZoomed ? 'is-hold-zoomed' : ''}`}
        onMouseEnter={onMouseEnter}
      >
        <div className="cw-card-visual" style={visualStyle}>
          {card.image ? (
            <img
              className="cw-card-img"
              src={card.image}
              alt={card.name}
              loading={index < 24 ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={index < 12 ? 'high' : 'auto'}
              draggable={false}
            />
          ) : (
            <div className="cw-card-fallback">
              <b>{card.name}</b>
            </div>
          )}
        </div>

        {poolTotal !== null ? (
          <span
            className={`cw-card-count-badge cw-card-count-badge--pool ${count === 0 ? 'is-zero' : ''}`}
            aria-label={`В колоде: ${count} из ${maxCopies}`}
          >
            {count}/{maxCopies}
          </span>
        ) : (
          count > 0 && (
            <span className="cw-card-count-badge" aria-label={`В колоде: ${count}`}>
              {count}
            </span>
          )
        )}

        <button
          type="button"
          className="cw-card-hit"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerLeave={onPointerLeave}
          onContextMenu={(e) => {
            e.preventDefault();
            onInspect(card);
          }}
          onKeyDown={(e) => {
            if (e.key === 'i' || e.key === 'I' || (e.shiftKey && e.key === 'Enter')) {
              e.preventDefault();
              onInspect(card);
            }
          }}
          onClick={(e) => handleTapClick(e, () => onAdd(card))}
          aria-label={`Добавить ${card.name} (I — осмотр)`}
        />

        {!isCoarsePointer && (
          <button
            type="button"
            className={`cw-card-fav ${favorite ? 'is-fav' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(card.id);
            }}
            aria-label={favorite ? 'Убрать из избранного' : 'В избранное'}
            title={favorite ? 'В избранном' : 'Добавить в избранное'}
          >
            <IconStar size={12} />
          </button>
        )}

        {isCoarsePointer && favorite && (
          <span className="cw-card-fav cw-card-fav--indicator is-fav" aria-hidden="true">
            <IconStar size={11} />
          </span>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.card.id === next.card.id &&
    prev.inDeck === next.inDeck &&
    prev.count === next.count &&
    prev.maxCopies === next.maxCopies &&
    prev.poolTotal === next.poolTotal &&
    prev.favorite === next.favorite &&
    prev.isCoarsePointer === next.isCoarsePointer &&
    prev.onAdd === next.onAdd &&
    prev.onInspect === next.onInspect &&
    prev.onToggleFavorite === next.onToggleFavorite,
);

interface DeckSlotCardProps {
  card: CardData;
  index: number;
  isCoarsePointer: boolean;
  onRemove: (index: number) => void;
  onInspect: (card: CardData) => void;
}

const DeckSlotCard = memo(
  function DeckSlotCard({ card, index, isCoarsePointer, onRemove, onInspect }: DeckSlotCardProps) {
    const inspectSelf = useCallback(() => onInspect(card), [card, onInspect]);
    const {
      elRef,
      origin,
      scale,
      holdZoomed,
      onMouseEnter,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      handleTapClick,
    } = useHoldZoom<HTMLButtonElement>(DECK_ZOOM_SCALE, isCoarsePointer, inspectSelf);

    const visualStyle = {
      '--cw-zoom-scale': scale,
      '--cw-zoom-origin': origin,
    } as CSSProperties;

    return (
      <button
        ref={elRef}
        type="button"
        className={`cw-deck-slot cw-deck-slot--filled ${holdZoomed ? 'is-hold-zoomed' : ''}`}
        onMouseEnter={onMouseEnter}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onContextMenu={(e) => {
          e.preventDefault();
          onInspect(card);
        }}
        onKeyDown={(e) => {
          if (e.key === 'i' || e.key === 'I' || (e.shiftKey && e.key === 'Enter')) {
            e.preventDefault();
            onInspect(card);
          }
        }}
        onClick={(e) => handleTapClick(e, () => onRemove(index))}
        aria-label={`Убрать ${card.name} (I — осмотр)`}
      >
        <div className="cw-card-visual" style={visualStyle}>
          {card.image ? (
            <img
              className="cw-card-img"
              src={card.image}
              alt={card.name}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <div className="cw-card-fallback">
              <b>{card.name}</b>
            </div>
          )}
        </div>
      </button>
    );
  },
  (prev, next) =>
    prev.card.id === next.card.id &&
    prev.index === next.index &&
    prev.isCoarsePointer === next.isCoarsePointer &&
    prev.onRemove === next.onRemove &&
    prev.onInspect === next.onInspect,
);
