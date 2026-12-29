import { useDeferredValue, useMemo, useState } from 'react';
import {
  buildSetCardPool,
  cards as allCards,
  catalog,
  heroes,
  type LandType,
} from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { ArrowLeft, Check, Crown, Layers, Search } from 'lucide-react';
import { getEffectiveCopyLimit, trimCardsToPool, type SavedDeck } from '../../../decks';
import { buildSmartDeck, loadSmartDeckData } from '../../../decks/smartDeck';
import { soundEngine } from '../../../sound/SoundEngine';
import { pushToast, useProfileStore } from '../../stores';
import { CardDetailDialog, type CardDetailTarget } from '../../shared/components';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '../../shared/ui';
import { exportDeckAsPng } from '../decks/deckExportPng';
import { countUnplayableCards } from '../decks/deckSummary';
import { DeckEditorCatalog } from './DeckEditorCatalog';
import { DeckEditorDeckPanel } from './DeckEditorDeckPanel';
import { DeckEditorFilters } from './DeckEditorFilters';
import {
  countActiveFilters,
  filterAndSortCatalogCards,
  type AtkFilterKey,
  type BaseCardType,
  type CostFilterKey,
  type DeckEditorFilterCriteria,
  type DefFilterKey,
  type MechanicFilterKey,
  type SortKey,
} from './deckEditorFiltersLogic';
import { DeckEditorModals } from './DeckEditorModals';

export interface DeckEditorV4Props {
  deck: SavedDeck;
  onSave: (deck: SavedDeck) => void;
  onClose: () => void;
}

function serialize(d: SavedDeck): string {
  return JSON.stringify({
    name: d.name.trim(),
    heroId: d.heroId,
    lands: d.lands,
    landIds: d.landIds ?? [],
    cards: d.cards,
  });
}

export function DeckEditorV4({ deck, onSave, onClose }: DeckEditorV4Props) {
  const favorites = useProfileStore((s) => s.profile.favorites);
  const toggleFavorite = useProfileStore((s) => s.toggleFavorite);

  const initialSig = useMemo(() => serialize(deck), [deck]);
  const [draft, setDraft] = useState<SavedDeck>(() => ({
    ...deck,
    lands: deck.lands.map((l) => (l === 'rainbow' ? 'blue' : l)),
    landIds: Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => deck.landIds?.[i] ?? null),
    cards: [...deck.cards],
  }));

  const [mobileTab, setMobileTab] = useState<'catalog' | 'deck' | 'filters'>('catalog');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [onlyMyLands, setOnlyMyLands] = useState(true);
  const [setsFilterOpen, setSetsFilterOpen] = useState(false);
  const [selectedSets, setSelectedSets] = useState<string[]>([]);
  const [selectedLands, setSelectedLands] = useState<LandType[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<BaseCardType[]>([]);
  const [costFilter, setCostFilter] = useState<CostFilterKey>('all');
  const [atkFilter, setAtkFilter] = useState<AtkFilterKey>('all');
  const [defFilter, setDefFilter] = useState<DefFilterKey>('all');
  const [floopOnly, setFloopOnly] = useState(false);
  const [onlyInDeck, setOnlyInDeck] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [mechanicFilter, setMechanicFilter] = useState<MechanicFilterKey>('all');
  const [sortBy, setSortBy] = useState<SortKey>('default');

  const [heroPickerOpen, setHeroPickerOpen] = useState(false);
  const [openLandSlot, setOpenLandSlot] = useState<number | null>(null);
  const [smartFillOpen, setSmartFillOpen] = useState(false);
  const [smartFillLock, setSmartFillLock] = useState(false);
  const [smartFillBusy, setSmartFillBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [inspected, setInspected] = useState<CardDetailTarget | null>(null);

  const hero = catalog.getHero(draft.heroId) ?? heroes[0]!;
  const isDirty = serialize(draft) !== initialSig;
  const isValid = draft.cards.length >= CONFIG.deckSize;

  const favoriteSet = useMemo(() => {
    const set = new Set<string>();
    for (const [id, v] of Object.entries(favorites)) {
      if (v.value) set.add(id);
    }
    return set;
  }, [favorites]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const cid of draft.cards) {
      map.set(cid, (map.get(cid) ?? 0) + 1);
    }
    return map;
  }, [draft.cards]);

  const activePoolLimits = useMemo(
    () => (selectedSets.length > 0 ? buildSetCardPool(selectedSets) : null),
    [selectedSets],
  );

  const filterCriteria: DeckEditorFilterCriteria = useMemo(
    () => ({
      search: deferredSearch,
      onlyMyLands,
      selectedSets,
      selectedLands,
      selectedTypes,
      costFilter,
      atkFilter,
      defFilter,
      floopOnly,
      onlyInDeck,
      onlyFavorites,
      mechanicFilter,
      sortBy,
    }),
    [
      deferredSearch,
      onlyMyLands,
      selectedSets,
      selectedLands,
      selectedTypes,
      costFilter,
      atkFilter,
      defFilter,
      floopOnly,
      onlyInDeck,
      onlyFavorites,
      mechanicFilter,
      sortBy,
    ],
  );

  const filteredCards = useMemo(
    () =>
      filterAndSortCatalogCards(allCards, filterCriteria, {
        deckLands: draft.lands,
        activePoolLimits,
        deckCounts: counts,
        favoriteSet,
      }),
    [filterCriteria, draft.lands, activePoolLimits, counts, favoriteSet],
  );

  const activeFilterCount = useMemo(
    () => countActiveFilters({ ...filterCriteria, search }),
    [filterCriteria, search],
  );

  const unplayableCount = useMemo(
    () => countUnplayableCards(draft.cards, draft.lands),
    [draft.cards, draft.lands],
  );

  const addCard = (cardId: string) => {
    const qty = counts.get(cardId) ?? 0;
    const maxCopies = getEffectiveCopyLimit(cardId, activePoolLimits);
    if (qty >= maxCopies) return;
    soundEngine.playCardSelect();
    setDraft((d) => ({ ...d, cards: [...d.cards, cardId] }));
  };

  const handleTrimToPool = () => {
    if (!activePoolLimits) return;
    soundEngine.playButtonClick();
    setDraft((d) => ({ ...d, cards: trimCardsToPool(d.cards, activePoolLimits) }));
  };

  const removeOne = (cardId: string) => {
    setDraft((d) => {
      const idx = d.cards.lastIndexOf(cardId);
      if (idx < 0) return d;
      const next = d.cards.slice();
      next.splice(idx, 1);
      return { ...d, cards: next };
    });
  };

  const removeAt = (index: number) => {
    setDraft((d) => {
      if (index < 0 || index >= d.cards.length) return d;
      const next = d.cards.slice();
      next.splice(index, 1);
      return { ...d, cards: next };
    });
  };

  const swapLands = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= draft.lands.length || fromIdx === toIdx) return;
    setDraft((d) => {
      const lands = [...d.lands];
      const landIds = Array.from({ length: lands.length }, (_, i) => d.landIds?.[i] ?? null);
      [lands[fromIdx], lands[toIdx]] = [lands[toIdx]!, lands[fromIdx]!];
      [landIds[fromIdx], landIds[toIdx]] = [landIds[toIdx]!, landIds[fromIdx]!];
      return { ...d, lands, landIds };
    });
  };

  const setLand = (slotIndex: number, type: Exclude<LandType, 'rainbow'>, artId: string | null) => {
    setDraft((d) => {
      const lands = [...d.lands];
      const landIds = Array.from({ length: lands.length }, (_, i) => d.landIds?.[i] ?? null);
      lands[slotIndex] = type;
      landIds[slotIndex] = artId;
      return { ...d, lands, landIds };
    });
  };

  const handleSmartFill = async () => {
    setSmartFillBusy(true);
    try {
      const data = await loadSmartDeckData();
      const result = buildSmartDeck({
        data,
        seedCards: draft.cards,
        heroId: draft.heroId,
        lands: draft.lands,
        lockHeroAndLands: smartFillLock,
        poolLimits: activePoolLimits,
      });
      setDraft((d) => ({
        ...d,
        heroId: result.heroId,
        lands: result.lands,
        cards: result.cards,
      }));
      soundEngine.playCardDraw();
      setSmartFillOpen(false);
    } finally {
      setSmartFillBusy(false);
    }
  };

  const requestClose = () => {
    if (isDirty) setConfirmLeaveOpen(true);
    else onClose();
  };

  const handleSave = () => {
    onSave({
      ...draft,
      name: draft.name.trim() || 'Новая колода',
    });
  };

  const handleExportPng = async () => {
    if (draft.cards.length === 0 || exportBusy) return;
    setExportBusy(true);
    try {
      await exportDeckAsPng(draft);
      pushToast('Картинка колоды сохранена', 'success');
    } catch {
      pushToast('Не удалось экспортировать колоду в PNG', 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const handleSetsFilterOpenChange = (open: boolean) => {
    setSetsFilterOpen(open);
    if (!open) setSelectedSets([]);
  };

  const toggleSet = (setId: string) => {
    setSelectedSets((prev) =>
      prev.includes(setId) ? prev.filter((id) => id !== setId) : [...prev, setId],
    );
  };

  const selectSets = (ids: readonly string[]) => {
    setSelectedSets([...ids]);
  };

  const toggleLand = (lt: LandType) => {
    setSelectedLands((prev) =>
      prev.includes(lt) ? prev.filter((item) => item !== lt) : [...prev, lt],
    );
  };

  const toggleType = (t: BaseCardType) => {
    setSelectedTypes((prev) =>
      prev.includes(t) ? prev.filter((item) => item !== t) : [...prev, t],
    );
  };

  const resetFilters = () => {
    setSearch('');
    setOnlyMyLands(true);
    setSetsFilterOpen(false);
    setSelectedSets([]);
    setSelectedLands([]);
    setSelectedTypes([]);
    setCostFilter('all');
    setAtkFilter('all');
    setDefFilter('all');
    setFloopOnly(false);
    setOnlyInDeck(false);
    setOnlyFavorites(false);
    setMechanicFilter('all');
    setSortBy('default');
  };

  return (
    <main className="cw-editor-shell h-[100dvh] w-full overflow-hidden flex flex-col px-2 py-2 sm:px-3 sm:py-3">
      {/* Compact mobile portrait header */}
      <header className="cw-editor-mobile items-center justify-between gap-2 pb-2 shrink-0">
        <Button variant="secondary" size="sm" onClick={requestClose} aria-label="Назад">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1 text-center">
          <div className="font-display text-sm font-bold text-cw-text truncate">
            {draft.name.trim() || 'Новая колода'}
          </div>
          <div className="text-[11px] font-bold text-cw-text-muted cw-tabular">
            {draft.cards.length}/{CONFIG.deckSize}+
          </div>
        </div>
        <Button variant="primary" size="sm" onClick={handleSave}>
          <Check className="h-4 w-4" aria-hidden="true" />
          Сохранить
        </Button>
      </header>

      {/* Desktop & mobile landscape 3-column workspace (same layout as v3) */}
      <div className="cw-editor-desktop flex-1 min-h-0 max-w-[1600px] w-full mx-auto">
        <DeckEditorFilters
          hero={hero}
          search={search}
          onlyMyLands={onlyMyLands}
          setsFilterOpen={setsFilterOpen}
          selectedSets={selectedSets}
          selectedLands={selectedLands}
          selectedTypes={selectedTypes}
          costFilter={costFilter}
          atkFilter={atkFilter}
          defFilter={defFilter}
          floopOnly={floopOnly}
          onlyInDeck={onlyInDeck}
          onlyFavorites={onlyFavorites}
          mechanicFilter={mechanicFilter}
          sortBy={sortBy}
          activeFilterCount={activeFilterCount}
          onBack={requestClose}
          onOpenHeroPicker={() => setHeroPickerOpen(true)}
          onInspectHero={(heroId) => setInspected({ cardId: heroId, isHero: true })}
          onSearchChange={setSearch}
          onOnlyMyLandsChange={setOnlyMyLands}
          onSetsFilterOpenChange={handleSetsFilterOpenChange}
          onToggleSet={toggleSet}
          onSelectSets={selectSets}
          onToggleLand={toggleLand}
          onClearLands={() => setSelectedLands([])}
          onToggleType={toggleType}
          onClearTypes={() => setSelectedTypes([])}
          onCostFilterChange={setCostFilter}
          onAtkFilterChange={setAtkFilter}
          onDefFilterChange={setDefFilter}
          onFloopOnlyChange={setFloopOnly}
          onOnlyInDeckChange={setOnlyInDeck}
          onOnlyFavoritesChange={setOnlyFavorites}
          onMechanicFilterChange={setMechanicFilter}
          onSortChange={setSortBy}
          onReset={resetFilters}
        />

        <DeckEditorCatalog
          lands={draft.lands}
          landIds={draft.landIds}
          cards={filteredCards}
          counts={counts}
          favoriteSet={favoriteSet}
          physicalPoolLimits={activePoolLimits}
          onOpenLandSlot={setOpenLandSlot}
          onSwapLands={swapLands}
          onAddCard={addCard}
          onInspectCard={(cardId) => setInspected({ cardId })}
          onToggleFavorite={toggleFavorite}
        />

        <DeckEditorDeckPanel
          name={draft.name}
          cardsList={draft.cards}
          lands={draft.lands}
          unplayableCount={unplayableCount}
          isValid={isValid}
          physicalPoolLimits={activePoolLimits}
          exportBusy={exportBusy}
          onExportPng={() => void handleExportPng()}
          onTrimToPool={handleTrimToPool}
          onNameChange={(name) => setDraft((d) => ({ ...d, name }))}
          onAddCard={addCard}
          onRemoveOne={removeOne}
          onRemoveAt={removeAt}
          onInspectCard={(cardId) => setInspected({ cardId })}
          onOpenSmartFill={() => setSmartFillOpen(true)}
          onOpenClearConfirm={() => setConfirmClearOpen(true)}
          onSave={handleSave}
        />
      </div>

      {/* Mobile portrait tabbed workspace */}
      <Tabs
        value={mobileTab}
        onValueChange={(v) => setMobileTab(v as 'catalog' | 'deck' | 'filters')}
        className="cw-editor-mobile flex-col gap-2 flex-1 min-h-0"
      >
        <TabsContent value="catalog" className="min-h-0 flex-1 flex flex-col">
          <DeckEditorCatalog
            lands={draft.lands}
            landIds={draft.landIds}
            cards={filteredCards}
            counts={counts}
            favoriteSet={favoriteSet}
            physicalPoolLimits={activePoolLimits}
            onOpenLandSlot={setOpenLandSlot}
            onSwapLands={swapLands}
            onAddCard={addCard}
            onInspectCard={(cardId) => setInspected({ cardId })}
            onToggleFavorite={toggleFavorite}
          />
        </TabsContent>
        <TabsContent value="deck" className="min-h-0 flex-1 flex flex-col">
          <DeckEditorDeckPanel
            name={draft.name}
            cardsList={draft.cards}
            lands={draft.lands}
            unplayableCount={unplayableCount}
            isValid={isValid}
            physicalPoolLimits={activePoolLimits}
            exportBusy={exportBusy}
            onExportPng={() => void handleExportPng()}
            onTrimToPool={handleTrimToPool}
            onNameChange={(name) => setDraft((d) => ({ ...d, name }))}
            onAddCard={addCard}
            onRemoveOne={removeOne}
            onRemoveAt={removeAt}
            onInspectCard={(cardId) => setInspected({ cardId })}
            onOpenSmartFill={() => setSmartFillOpen(true)}
            onOpenClearConfirm={() => setConfirmClearOpen(true)}
            onSave={handleSave}
          />
        </TabsContent>
        <TabsContent value="filters" className="min-h-0 flex-1 flex flex-col">
          <DeckEditorFilters
            hero={hero}
            search={search}
            onlyMyLands={onlyMyLands}
            setsFilterOpen={setsFilterOpen}
            selectedSets={selectedSets}
            selectedLands={selectedLands}
            selectedTypes={selectedTypes}
            costFilter={costFilter}
            atkFilter={atkFilter}
            defFilter={defFilter}
            floopOnly={floopOnly}
            onlyInDeck={onlyInDeck}
            onlyFavorites={onlyFavorites}
            mechanicFilter={mechanicFilter}
            sortBy={sortBy}
            activeFilterCount={activeFilterCount}
            onOpenHeroPicker={() => setHeroPickerOpen(true)}
            onInspectHero={(heroId) => setInspected({ cardId: heroId, isHero: true })}
            onSearchChange={setSearch}
            onOnlyMyLandsChange={setOnlyMyLands}
            onSetsFilterOpenChange={handleSetsFilterOpenChange}
            onToggleSet={toggleSet}
            onSelectSets={selectSets}
            onToggleLand={toggleLand}
            onClearLands={() => setSelectedLands([])}
            onToggleType={toggleType}
            onClearTypes={() => setSelectedTypes([])}
            onCostFilterChange={setCostFilter}
            onAtkFilterChange={setAtkFilter}
            onDefFilterChange={setDefFilter}
            onFloopOnlyChange={setFloopOnly}
            onOnlyInDeckChange={setOnlyInDeck}
            onOnlyFavoritesChange={setOnlyFavorites}
            onMechanicFilterChange={setMechanicFilter}
            onSortChange={setSortBy}
            onReset={resetFilters}
          />
        </TabsContent>

        <TabsList className="grid grid-cols-3 w-full shrink-0">
          <TabsTrigger value="catalog">
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Каталог
          </TabsTrigger>
          <TabsTrigger value="deck" className="cw-tabular">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Колода ({draft.cards.length})
          </TabsTrigger>
          <TabsTrigger value="filters" className="cw-tabular">
            <Crown className="h-3.5 w-3.5" aria-hidden="true" />
            {activeFilterCount > 0 ? `Фильтры (${activeFilterCount})` : 'Фильтры'}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <DeckEditorModals
        heroPickerOpen={heroPickerOpen}
        currentHeroId={draft.heroId}
        onCloseHeroPicker={() => setHeroPickerOpen(false)}
        onSelectHero={(heroId) => setDraft((d) => ({ ...d, heroId }))}
        onInspectHero={(heroId) => setInspected({ cardId: heroId, isHero: true })}
        openLandSlot={openLandSlot}
        currentLands={draft.lands}
        currentLandIds={draft.landIds}
        onCloseLandPicker={() => setOpenLandSlot(null)}
        onSelectLand={setLand}
        smartFillOpen={smartFillOpen}
        smartFillLockLands={smartFillLock}
        smartFillBusy={smartFillBusy}
        selectedSetsCount={selectedSets.length}
        onToggleSmartFillLock={setSmartFillLock}
        onCloseSmartFill={() => setSmartFillOpen(false)}
        onConfirmSmartFill={() => void handleSmartFill()}
        confirmClearOpen={confirmClearOpen}
        onCloseClear={() => setConfirmClearOpen(false)}
        onConfirmClear={() => {
          setDraft((d) => ({ ...d, cards: [] }));
          setConfirmClearOpen(false);
        }}
        confirmLeaveOpen={confirmLeaveOpen}
        onCloseLeave={() => setConfirmLeaveOpen(false)}
        onConfirmLeave={() => {
          setConfirmLeaveOpen(false);
          onClose();
        }}
        onSaveAndLeave={() => {
          setConfirmLeaveOpen(false);
          handleSave();
        }}
      />

      <CardDetailDialog target={inspected} onClose={() => setInspected(null)} />
    </main>
  );
}
