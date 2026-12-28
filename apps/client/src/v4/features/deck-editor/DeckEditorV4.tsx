import { useMemo, useState } from 'react';
import { FIVE_SETS_CARD_POOL, cards as allCards, catalog, heroes, type CardData, type LandType } from '@card-wars/content';

type CardType = CardData['type'];
import { CONFIG } from '@card-wars/protocol';
import { ArrowLeft, Check, Crown, Layers, Search } from 'lucide-react';
import { getEffectiveCopyLimit, trimCardsToPool, type SavedDeck } from '../../../decks';
import { buildSmartDeck, loadSmartDeckData } from '../../../decks/smartDeck';
import { soundEngine } from '../../../sound/SoundEngine';
import { useProfileStore } from '../../stores';
import { CardDetailDialog, type CardDetailTarget } from '../../shared/components';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '../../shared/ui';
import { countUnplayableCards } from '../decks/deckSummary';
import { DeckEditorCatalog } from './DeckEditorCatalog';
import { DeckEditorDeckPanel } from './DeckEditorDeckPanel';
import { DeckEditorFilters, type CostFilterKey, type SortKey } from './DeckEditorFilters';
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
  const [onlyMyLands, setOnlyMyLands] = useState(true);
  const [onlyFiveSets, setOnlyFiveSets] = useState(false);
  const [landFilter, setLandFilter] = useState<LandType | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | CardType>('all');
  const [costFilter, setCostFilter] = useState<CostFilterKey>('all');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('cost');

  const [heroPickerOpen, setHeroPickerOpen] = useState(false);
  const [openLandSlot, setOpenLandSlot] = useState<number | null>(null);
  const [smartFillOpen, setSmartFillOpen] = useState(false);
  const [smartFillLock, setSmartFillLock] = useState(false);
  const [smartFillBusy, setSmartFillBusy] = useState(false);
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

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    const myLands = new Set(draft.lands);

    const list = allCards.filter((c) => {
      if (c.type === 'companion') return false;
      if (onlyMyLands && c.landType !== 'rainbow' && !myLands.has(c.landType)) return false;
      if (onlyFiveSets && !FIVE_SETS_CARD_POOL.has(c.id)) return false;
      if (landFilter !== 'all' && c.landType !== landFilter) return false;
      if (typeFilter !== 'all' && c.type !== typeFilter) return false;
      if (onlyFavorites && !favoriteSet.has(c.id)) return false;
      if (costFilter === '0' && c.cost !== 0) return false;
      if (costFilter === '1' && c.cost !== 1) return false;
      if (costFilter === '2' && c.cost !== 2) return false;
      if (costFilter === '3+' && c.cost < 3) return false;
      if (q) {
        const hay = `${c.name} ${c.description ?? ''} ${(c.abilities ?? []).map((a) => a.text).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'ru');
      if (sortBy === 'attack') return (b.attack ?? -1) - (a.attack ?? -1) || a.cost - b.cost;
      if (sortBy === 'defense') return (b.defense ?? -1) - (a.defense ?? -1) || a.cost - b.cost;
      return a.cost - b.cost || a.name.localeCompare(b.name, 'ru');
    });

    return list;
  }, [search, onlyMyLands, onlyFiveSets, draft.lands, landFilter, typeFilter, costFilter, onlyFavorites, favoriteSet, sortBy]);

  const unplayableCount = useMemo(
    () => countUnplayableCards(draft.cards, draft.lands),
    [draft.cards, draft.lands],
  );

  const activePoolLimits = onlyFiveSets ? FIVE_SETS_CARD_POOL : null;

  const addCard = (cardId: string) => {
    const qty = counts.get(cardId) ?? 0;
    const maxCopies = getEffectiveCopyLimit(cardId, activePoolLimits);
    if (qty >= maxCopies) return;
    soundEngine.playCardSelect();
    setDraft((d) => ({ ...d, cards: [...d.cards, cardId] }));
  };

  const handleTrimToPool = () => {
    soundEngine.playButtonClick();
    setDraft((d) => ({ ...d, cards: trimCardsToPool(d.cards, FIVE_SETS_CARD_POOL) }));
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

  const resetFilters = () => {
    setSearch('');
    setOnlyMyLands(true);
    setOnlyFiveSets(false);
    setLandFilter('all');
    setTypeFilter('all');
    setCostFilter('all');
    setOnlyFavorites(false);
    setSortBy('cost');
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
          onlyFiveSets={onlyFiveSets}
          landFilter={landFilter}
          typeFilter={typeFilter}
          costFilter={costFilter}
          onlyFavorites={onlyFavorites}
          sortBy={sortBy}
          onBack={requestClose}
          onOpenHeroPicker={() => setHeroPickerOpen(true)}
          onInspectHero={(heroId) => setInspected({ cardId: heroId, isHero: true })}
          onSearchChange={setSearch}
          onOnlyMyLandsChange={setOnlyMyLands}
          onOnlyFiveSetsChange={setOnlyFiveSets}
          onLandFilterChange={setLandFilter}
          onTypeFilterChange={setTypeFilter}
          onCostFilterChange={setCostFilter}
          onOnlyFavoritesChange={setOnlyFavorites}
          onSortChange={setSortBy}
          onReset={resetFilters}
        />

        <DeckEditorCatalog
          lands={draft.lands}
          landIds={draft.landIds}
          cards={filteredCards}
          counts={counts}
          favoriteSet={favoriteSet}
          physicalPoolLimits={onlyFiveSets ? FIVE_SETS_CARD_POOL : null}
          onOpenLandSlot={setOpenLandSlot}
          onSwapLands={swapLands}
          onAddCard={addCard}
          onInspectCard={(cardId) => setInspected({ cardId })}
          onToggleFavorite={toggleFavorite}
        />

        <DeckEditorDeckPanel
          name={draft.name}
          cardsList={draft.cards}
          unplayableCount={unplayableCount}
          isValid={isValid}
          physicalPoolLimits={activePoolLimits}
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
            unplayableCount={unplayableCount}
            isValid={isValid}
            physicalPoolLimits={activePoolLimits}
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
            onlyFiveSets={onlyFiveSets}
            landFilter={landFilter}
            typeFilter={typeFilter}
            costFilter={costFilter}
            onlyFavorites={onlyFavorites}
            sortBy={sortBy}
            onOpenHeroPicker={() => setHeroPickerOpen(true)}
            onInspectHero={(heroId) => setInspected({ cardId: heroId, isHero: true })}
            onSearchChange={setSearch}
            onOnlyMyLandsChange={setOnlyMyLands}
            onOnlyFiveSetsChange={setOnlyFiveSets}
            onLandFilterChange={setLandFilter}
            onTypeFilterChange={setTypeFilter}
            onCostFilterChange={setCostFilter}
            onOnlyFavoritesChange={setOnlyFavorites}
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
          <TabsTrigger value="filters">
            <Crown className="h-3.5 w-3.5" aria-hidden="true" />
            Фильтры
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
        onlyFiveSets={onlyFiveSets}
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
