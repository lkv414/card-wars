import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { CONFIG } from '@card-wars/protocol';
import { catalog, heroes, type CardData, type LandType } from '@card-wars/content';
import {
  trimCardsToPool,
  validateSavedDeck,
  type SavedDeck,
} from '../decks';
import { buildSmartDeck, loadSmartDeckData } from './smartDeck';
import { soundEngine } from '../sound/SoundEngine';
import {
  IconArrowLeft,
  IconCards,
  IconCheck,
  IconCrown,
  IconSearch,
  IconSliders,
} from '../components/Icons';
import {
  COARSE_POINTER_MQ,
  SHORT_LANDSCAPE_MQ,
  TABBED_LAYOUT_MQ,
  type AtkFilter,
  type BaseCardType,
  type CostFilter,
  type DefFilter,
  type MobileTabId,
  type SortBy,
} from './editor/types';
import { useDeckEditorFilters } from './editor/useDeckEditorFilters';
import { DeckEditorFilterSidebar, HeroSplitCard, LandDots } from './editor/DeckEditorFilterSidebar';
import { DeckEditorCatalog, LandSlotsBar } from './editor/DeckEditorCatalog';
import { DeckEditorDeckPanel } from './editor/DeckEditorDeckPanel';
import { DeckEditorDialogs } from './editor/DeckEditorDialogs';

export type { SortBy, CostFilter, AtkFilter, DefFilter, BaseCardType };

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
    description: (d.description ?? '').trim(),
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
      const description =
        typeof parsed.description === 'string' && parsed.description.trim()
          ? parsed.description.trim().slice(0, 200)
          : undefined;
      return {
        id: parsed.id,
        name: parsed.name,
        ...(description ? { description } : {}),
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

  // Debounce sessionStorage writes so fast typing doesn't synchronously serialize on every keystroke.
  const latestDraftRef = useRef(draft);
  latestDraftRef.current = draft;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(draft));
      } catch {
        // ignore storage quota errors
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [draft, storageKey]);
  useEffect(() => {
    return () => {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(latestDraftRef.current));
      } catch {
        // ignore storage quota errors
      }
    };
  }, [storageKey]);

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

  const [deckViewMode, setDeckViewMode] = useState<'grid' | 'list'>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia(TABBED_LAYOUT_MQ).matches ? 'list' : 'grid';
    }
    return 'grid';
  });

  const [heroPickerOpen, setHeroPickerOpen] = useState(false);
  const [openLandSlot, setOpenLandSlot] = useState<number | null>(null);
  const [activeLandTab, setActiveLandTab] = useState<Exclude<LandType, 'rainbow'>>('blue');
  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  const [inspectedCard, setInspectedCard] = useState<CardData | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [smartFillOpen, setSmartFillOpen] = useState(false);
  const [smartFillLock, setSmartFillLock] = useState(false);
  const [smartFillBusy, setSmartFillBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mqTabbed = window.matchMedia(TABBED_LAYOUT_MQ);
    const mqShortLandscape = window.matchMedia(SHORT_LANDSCAPE_MQ);
    const mqCoarse = window.matchMedia(COARSE_POINTER_MQ);
    const sync = () => {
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

  const filters = useDeckEditorFilters(draft.cards, draft.lands);
  const { activePoolLimits, getCardMaxCopies, poolCheck } = filters;

  const errors = validateSavedDeck(draft);
  const isDirty = serializeDraft(draft) !== initialSignature;
  const hero = catalog.getHero(draft.heroId) ?? heroes[0];
  const isDeckValid = errors.length === 0;
  const isDeckFull = draft.cards.length >= CONFIG.deckSize;

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of draft.cards) map.set(id, (map.get(id) ?? 0) + 1);
    return map;
  }, [draft.cards]);

  const unplayableCount = useMemo(
    () => countUnplayableCards(draft.cards, draft.lands),
    [draft.cards, draft.lands],
  );

  const landVariants = useMemo(() => {
    const seen = new Map<LandType, number>();
    return draft.lands.map((type) => {
      const next = (seen.get(type) ?? 0) + 1;
      seen.set(type, next);
      return next;
    });
  }, [draft.lands]);

  const requestClose = useCallback(() => {
    if (!isDirty) {
      onClose();
      return;
    }
    soundEngine.playModalOpen();
    setConfirmLeave(true);
  }, [isDirty, onClose]);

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

  const openLandPicker = useCallback((index: number, landType: Exclude<LandType, 'rainbow'>) => {
    setActiveLandTab(landType);
    setOpenLandSlot(index);
  }, []);

  const handleOpenSmartFill = useCallback(() => {
    setSmartFillOpen(true);
  }, []);

  const handleConfirmSmartFill = useCallback(async () => {
    if (smartFillBusy) return;
    setSmartFillBusy(true);
    try {
      const data = await loadSmartDeckData();
      const seedCards = draft.cards.length >= CONFIG.deckSize ? [] : draft.cards;
      const result = buildSmartDeck({
        seedCards,
        heroId: draft.heroId,
        lands: draft.lands,
        lockHeroAndLands: smartFillLock,
        poolLimits: activePoolLimits,
        data,
      });
      setDraft((d) => ({
        ...d,
        heroId: result.heroId,
        lands: result.lands,
        landIds: result.lands.map((lt, i) => (lt === d.lands[i] ? (d.landIds?.[i] ?? null) : null)),
        cards: result.cards,
      }));
      setSmartFillOpen(false);
      soundEngine.playDeckSave();
      const parts: string[] = [];
      if (seedCards.length === 0) parts.push(`Собрана колода (${result.cards.length} карт)`);
      else parts.push(`Добавлено ${result.addedCount} карт`);
      if (result.matchedComboNames.length > 0) parts.push(`комбо: ${result.matchedComboNames[0]}`);
      if (result.landsAdjusted) parts.push('земли подобраны');
      if (result.heroAdjusted) parts.push('герой подобран');
      showToast(parts.join(' · '), 2800);
    } catch {
      soundEngine.playError();
      showToast('Не удалось загрузить базу умного подбора', 2200);
    } finally {
      setSmartFillBusy(false);
    }
  }, [activePoolLimits, draft.cards, draft.heroId, draft.lands, showToast, smartFillBusy, smartFillLock]);

  const handleTrimPool = useCallback(() => {
    if (!activePoolLimits) return;
    soundEngine.playCardDiscard();
    setDraft((d) => ({ ...d, cards: trimCardsToPool(d.cards, activePoolLimits) }));
    showToast('Лишние карты убраны по лимиту наборов');
  }, [activePoolLimits, showToast]);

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
    const cleanDesc = draft.description?.trim().slice(0, 200);
    onSave({
      ...draft,
      name: draft.name.trim(),
      description: cleanDesc || undefined,
      cards: [...draft.cards],
      lands: [...draft.lands],
      landIds: Array.from({ length: draft.lands.length }, (_, i) => draft.landIds?.[i] ?? null),
    });
  }, [activePoolLimits, draft, errors, onSave, poolCheck, showToast, unplayableCount]);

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

  return (
    <main className="cw-editor ui-v2" lang="ru">
      {toast && (
        <div className="cw-editor-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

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
                id="editor-mobile-search"
                name="mobileCardSearch"
                type="search"
                className="cw-control cw-search-input"
                placeholder="Поиск карты…"
                style={{ fontSize: '16px', borderRadius: '10px' }}
                value={filters.search}
                onChange={(e) => filters.setSearch(e.target.value)}
                aria-label="Поиск карты"
              />
            </div>

            <button
              type="button"
              className={`cw-filter-chip cw-my-lands-chip cw-mobile-my-lands ${filters.onlyMyLands ? 'is-active is-on' : ''}`}
              aria-pressed={filters.onlyMyLands}
              onClick={() => filters.setOnlyMyLands((v) => !v)}
              aria-label="Только под мои земли"
              title="Показывать только карты под 4 земли колоды + радугу"
            >
              {filters.onlyMyLands && <IconCheck size={12} />}
              <span className="cw-my-lands-label">Мои земли</span>
              <LandDots lands={draft.lands} />
            </button>

            <button
              type="button"
              className={`cw-btn-3d ${filters.activeFilterCount > 0 ? 'btn-green' : 'btn-dark'} btn-sm cw-mobile-filter-btn`}
              onClick={() => setFiltersModalOpen(true)}
              aria-label={filters.activeFilterCount > 0 ? `Фильтры, активно ${filters.activeFilterCount}` : 'Фильтры'}
            >
              <IconSliders size={15} />
              <span className="cw-filter-btn-label">Фильтры</span>
              {filters.activeFilterCount > 0 && (
                <span className="cw-filter-count-pill">{filters.activeFilterCount}</span>
              )}
            </button>
          </div>
        )}
      </header>

      <DeckEditorFilterSidebar
        hero={hero}
        lands={draft.lands}
        filters={filters}
        isShortLandscape={isShortLandscape}
        onClose={requestClose}
        onOpenHeroPicker={() => setHeroPickerOpen(true)}
        onOpenFiltersModal={() => setFiltersModalOpen(true)}
      />

      <DeckEditorCatalog
        isTabbedLayout={isTabbedLayout}
        isActiveMobileTab={mobileTab === 'catalog'}
        isCoarsePointer={isCoarsePointer}
        lands={draft.lands}
        landIds={draft.landIds}
        landVariants={landVariants}
        openLandSlot={openLandSlot}
        filtered={filters.filtered}
        hasActiveFilters={filters.hasActiveFilters}
        counts={counts}
        activePoolLimits={activePoolLimits}
        favorites={filters.favorites}
        getCardMaxCopies={getCardMaxCopies}
        onResetFilters={filters.resetFilters}
        onAddCard={addCard}
        onInspectCard={setInspectedCard}
        onToggleFavorite={filters.toggleFavorite}
        onOpenLandSlot={openLandPicker}
        onSwapLands={swapLands}
      />

      <DeckEditorDeckPanel
        isTabbedLayout={isTabbedLayout}
        isActiveMobileTab={mobileTab === 'deck'}
        isCoarsePointer={isCoarsePointer}
        name={draft.name}
        description={draft.description ?? ''}
        cardsList={draft.cards}
        isDeckValid={isDeckValid}
        isDeckFull={isDeckFull}
        unplayableCount={unplayableCount}
        deckViewMode={deckViewMode}
        activePoolLimits={activePoolLimits}
        poolCheck={poolCheck}
        getCardMaxCopies={getCardMaxCopies}
        onNameChange={(name) => setDraft((d) => ({ ...d, name }))}
        onDescriptionChange={(description) => setDraft((d) => ({ ...d, description }))}
        onSave={save}
        onViewModeChange={setDeckViewMode}
        onSmartFill={handleOpenSmartFill}
        onConfirmClear={() => setConfirmClear(true)}
        onTrimPool={handleTrimPool}
        onAddCard={addCard}
        onRemoveAtIndex={removeCardAtIndex}
        onInspectCard={setInspectedCard}
        onShowToast={showToast}
      />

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
            <HeroSplitCard hero={hero} compactMobile onClick={() => setHeroPickerOpen(true)} />
          </div>
          <div className="cw-mobile-hl-section">
            <h2 className="cw-mobile-hl-heading">4 земли колоды (порядок зон 1–4)</h2>
            <p className="cw-mobile-hl-hint">Нажмите на землю, чтобы сменить стихию и арт, или двигайте стрелками.</p>
            <LandSlotsBar
              lands={draft.lands}
              landIds={draft.landIds}
              landVariants={landVariants}
              openLandSlot={openLandSlot}
              isCoarsePointer={isCoarsePointer}
              showReorderButtons
              onOpenSlot={openLandPicker}
              onSwapLands={swapLands}
            />
          </div>
        </div>
      </section>

      <nav className="cw-mobile-bottom-nav cw-felt-box cw-tabbed-only" role="tablist" aria-label="Разделы редактора">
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

      <DeckEditorDialogs
        draft={draft}
        isDeckValid={isDeckValid}
        isCoarsePointer={isCoarsePointer}
        filters={filters}
        counts={counts}
        filtersModalOpen={filtersModalOpen}
        onCloseFiltersModal={() => setFiltersModalOpen(false)}
        inspectedCard={inspectedCard}
        onCloseInspect={() => setInspectedCard(null)}
        heroPickerOpen={heroPickerOpen}
        onCloseHeroPicker={() => setHeroPickerOpen(false)}
        onSelectHero={(heroId) => setDraft((d) => ({ ...d, heroId }))}
        openLandSlot={openLandSlot}
        activeLandTab={activeLandTab}
        onChangeLandTab={setActiveLandTab}
        onCloseLandPicker={() => setOpenLandSlot(null)}
        onSelectLandArt={setLandArt}
        onSwapLands={swapLands}
        onChangeOpenLandSlot={setOpenLandSlot}
        confirmLeave={confirmLeave}
        onCloseConfirmLeave={() => setConfirmLeave(false)}
        onLeaveWithoutSaving={() => {
          setConfirmLeave(false);
          onClose();
        }}
        onSave={save}
        confirmClear={confirmClear}
        onCloseConfirmClear={() => setConfirmClear(false)}
        onConfirmClear={() => {
          setDraft((d) => ({ ...d, cards: [] }));
          setConfirmClear(false);
          showToast('Колода очищена');
        }}
        smartFillOpen={smartFillOpen}
        smartFillLock={smartFillLock}
        smartFillBusy={smartFillBusy}
        onToggleSmartFillLock={setSmartFillLock}
        onCloseSmartFill={() => setSmartFillOpen(false)}
        onConfirmSmartFill={() => { void handleConfirmSmartFill(); }}
        onAddCard={addCard}
        onRemoveLastCopy={removeLastCopyOfCard}
      />
    </main>
  );
}
