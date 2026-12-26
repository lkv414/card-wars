import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import {
  OFFICIAL_SAVED_DECKS,
  decodeDeckCode,
  deleteUnlockedChests,
  deleteUnlockedDecks,
  encodeDeckCode,
  generateRandomDeck,
  getSelectedDeckId,
  heroName,
  isOfficialDeckId,
  loadChests,
  loadDecks,
  moveDecksToChest,
  newChest,
  newDeck,
  officialPresetToSavedDeck,
  saveChests,
  saveDecks,
  setSelectedDeckId,
  toggleChestLocked,
  toggleDeckLocked,
  validateSavedDeck,
  type DeckChest,
  type SavedDeck,
} from '../decks';
import { OFFICIAL_SETS, heroes, officialDecks } from '@card-wars/content';
import { PLAYABLE_LAND_TYPES } from './landImages';
import { DeckEditor, clearEditorDraft, countUnplayableCards, loadEditorDraft } from './DeckEditor';
import { DeckPreview } from './DeckPreview';
import { soundEngine } from '../sound/SoundEngine';
import { CwDialog } from '../components/CwDialog';
import {
  IconArrowLeft,
  IconCheck,
  IconChest,
  IconClose,
  IconEdit,
  IconLock,
  IconTrash,
  IconUnlock,
} from '../components/Icons';

type ChestFilter = 'all' | 'none' | string;

export function DecksScreen({ onBack }: { onBack: () => void }) {
  const [decks, setDecks] = useState<SavedDeck[]>(() => loadDecks());
  const [chests, setChests] = useState<DeckChest[]>(() => loadChests());
  const [chestFilter, setChestFilter] = useState<ChestFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(() => getSelectedDeckId() ?? loadDecks()[0]?.id ?? null);
  const [activeTab, setActiveTab] = useState<'my' | 'official'>(() =>
    isOfficialDeckId(getSelectedDeckId()) ? 'official' : 'my',
  );
  const [officialScope, setOfficialScope] = useState<'all' | 'five'>('all');
  const [editing, setEditing] = useState<SavedDeck | null>(() => loadEditorDraft());
  const [importCode, setImportCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingDeck, setDeletingDeck] = useState<SavedDeck | null>(null);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [inspectingDeck, setInspectingDeck] = useState<{ deck: SavedDeck; readOnly: boolean } | null>(null);
  const [inspectDescDraft, setInspectDescDraft] = useState('');
  const [openMenuDeckId, setOpenMenuDeckId] = useState<string | null>(null);

  // Deck multi-select state
  const [deckSelectMode, setDeckSelectMode] = useState(false);
  const [selectedDeckIds, setSelectedDeckIds] = useState<Set<string>>(() => new Set());
  const [moveTargetChestId, setMoveTargetChestId] = useState<string>('none');
  const [bulkDeleteDecksOpen, setBulkDeleteDecksOpen] = useState(false);

  // Chest management & multi-select state
  const [chestSelectMode, setChestSelectMode] = useState(false);
  const [selectedChestIds, setSelectedChestIds] = useState<Set<string>>(() => new Set());
  const [chestDialogMode, setChestDialogMode] = useState<{ kind: 'create' } | { kind: 'rename'; chest: DeckChest } | null>(null);
  const [chestNameInput, setChestNameInput] = useState('');
  const [deletingChest, setDeletingChest] = useState<DeckChest | null>(null);
  const [bulkDeleteChestsOpen, setBulkDeleteChestsOpen] = useState(false);

  const [isCompactDecks, setIsCompactDecks] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 899px), (max-height: 540px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 899px), (max-height: 540px)');
    const sync = () => {
      setIsCompactDecks(mq.matches);
      if (!mq.matches) setImportDialogOpen(false);
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const toastTimerRef = useRef<number | null>(null);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const showSuccess = useCallback(
    (msg: string, durationMs = 3000) => {
      clearToastTimer();
      setError(null);
      setMessage(msg);
      toastTimerRef.current = window.setTimeout(() => {
        setMessage(null);
        toastTimerRef.current = null;
      }, durationMs);
    },
    [clearToastTimer],
  );

  const showError = useCallback(
    (msg: string) => {
      soundEngine.playError();
      clearToastTimer();
      setMessage(null);
      setError(msg);
      toastTimerRef.current = window.setTimeout(() => {
        setError(null);
        toastTimerRef.current = null;
      }, 3000);
    },
    [clearToastTimer],
  );

  useEffect(() => {
    return () => clearToastTimer();
  }, [clearToastTimer]);

  const persistDecks = (next: SavedDeck[]) => {
    setDecks(next);
    saveDecks(next);
  };

  const persistChests = (next: DeckChest[]) => {
    setChests(next);
    saveChests(next);
  };

  const chestById = useMemo(() => new Map(chests.map((c) => [c.id, c])), [chests]);

  // If the active chest filter points to a removed chest, fall back to 'all'.
  const effectiveChestFilter: ChestFilter =
    chestFilter === 'all' || chestFilter === 'none' || chestById.has(chestFilter) ? chestFilter : 'all';

  const activeChestForNewDeck: string | undefined =
    effectiveChestFilter !== 'all' && effectiveChestFilter !== 'none' ? effectiveChestFilter : undefined;

  const visibleDecks = useMemo(() => {
    if (effectiveChestFilter === 'all') return decks;
    if (effectiveChestFilter === 'none') {
      return decks.filter((d) => !d.chestId || !chestById.has(d.chestId));
    }
    return decks.filter((d) => d.chestId === effectiveChestFilter);
  }, [decks, effectiveChestFilter, chestById]);

  const chestCounts = useMemo(() => {
    let unassigned = 0;
    const byId = new Map<string, number>();
    for (const d of decks) {
      if (!d.chestId || !chestById.has(d.chestId)) {
        unassigned += 1;
      } else {
        byId.set(d.chestId, (byId.get(d.chestId) ?? 0) + 1);
      }
    }
    return { unassigned, byId };
  }, [decks, chestById]);

  // Prune stale selections when decks/chests change.
  useEffect(() => {
    setSelectedDeckIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(decks.map((d) => d.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [decks]);

  useEffect(() => {
    setSelectedChestIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(chests.map((c) => c.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [chests]);

  // Reset multi-select when switching tabs or when chests are emptied.
  useEffect(() => {
    if (chests.length === 0 && chestSelectMode) {
      setChestSelectMode(false);
      setSelectedChestIds(new Set());
    }
  }, [chests.length, chestSelectMode]);

  const saveDeck = (deck: SavedDeck) => {
    const exists = decks.some((d) => d.id === deck.id);
    persistDecks(exists ? decks.map((d) => (d.id === deck.id ? deck : d)) : [...decks, deck]);
    setSelectedId(deck.id);
    setSelectedDeckId(deck.id);
    clearEditorDraft();
    setEditing(null);
    soundEngine.playDeckSave();
    const unplayableCount = countUnplayableCards(deck.cards, deck.lands);
    showSuccess(
      unplayableCount > 0
        ? `Колода «${deck.name}» сохранена · Нет подходящей земли для ${unplayableCount} карт`
        : `Колода «${deck.name}» сохранена`,
      unplayableCount > 0 ? 2200 : 3000,
    );
  };

  const createDeck = () => {
    soundEngine.playButtonClick();
    clearToastTimer();
    setMessage(null);
    setError(null);
    const created = newDeck();
    setEditing(activeChestForNewDeck ? { ...created, chestId: activeChestForNewDeck } : created);
  };

  const createRandomDeck = () => {
    soundEngine.playCardDraw();
    const hero = heroes[Math.floor(Math.random() * heroes.length)];
    const lt = PLAYABLE_LAND_TYPES[Math.floor(Math.random() * PLAYABLE_LAND_TYPES.length)]!;
    const lands = [lt, lt, lt, lt];
    const deck: SavedDeck = {
      ...newDeck(),
      name: `Случайная (${hero?.name ?? 'Герой'})`,
      heroId: hero?.id ?? '',
      lands,
      cards: generateRandomDeck(hero?.id ?? '', lands),
      ...(activeChestForNewDeck ? { chestId: activeChestForNewDeck } : {}),
    };
    persistDecks([...decks, deck]);
    setSelectedId(deck.id);
    setSelectedDeckId(deck.id);
    showSuccess(`Создана колода «${deck.name}»`);
  };

  const duplicateDeck = (deck: SavedDeck) => {
    soundEngine.playButtonClick();
    const targetChest = deck.chestId && chestById.has(deck.chestId) ? deck.chestId : undefined;
    const copy: SavedDeck = {
      id: `deck-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: `${deck.name} (копия)`,
      ...(deck.description ? { description: deck.description } : {}),
      heroId: deck.heroId,
      lands: [...deck.lands],
      ...(deck.landIds ? { landIds: [...deck.landIds] } : {}),
      cards: [...deck.cards],
      ...(targetChest ? { chestId: targetChest } : {}),
    };
    persistDecks([...decks, copy]);
    showSuccess(`Создана копия «${copy.name}»`);
  };

  const copyOfficialToMyDecks = (deck: SavedDeck) => {
    soundEngine.playDeckSave();
    const copy: SavedDeck = {
      ...deck,
      id: newDeck().id,
      name: deck.name,
      ...(deck.description ? { description: deck.description } : {}),
      lands: [...deck.lands],
      cards: [...deck.cards],
      ...(activeChestForNewDeck ? { chestId: activeChestForNewDeck } : {}),
    };
    persistDecks([...decks, copy]);
    setSelectedId(copy.id);
    setSelectedDeckId(copy.id);
    showSuccess(`Колода «${copy.name}» скопирована в «Мои колоды»`);
  };

  const copyShareLink = async (deck: SavedDeck) => {
    const errors = validateSavedDeck(deck);
    if (errors.length > 0) {
      showError(`Ссылка недоступна: ${errors[0]}`);
      return;
    }
    const url = `${location.origin}/decks?deck=${encodeURIComponent(encodeDeckCode(deck))}`;
    try {
      await navigator.clipboard.writeText(url);
      soundEngine.playCardSelect();
      showSuccess('Ссылка на колоду скопирована');
    } catch {
      showError('Не удалось скопировать ссылку');
    }
  };

  useEffect(() => {
    const rawParam = new URLSearchParams(location.search).get('deck');
    if (!rawParam) return;
    history.replaceState(null, '', '/decks');
    const res = decodeDeckCode(rawParam);
    if (!res.ok) {
      showError(res.error);
      return;
    }
    setDecks((prev) => {
      const next = [...prev, res.deck];
      saveDecks(next);
      return next;
    });
    setSelectedId(res.deck.id);
    setSelectedDeckId(res.deck.id);
    soundEngine.playDeckSave();
    showSuccess(`Колода «${res.deck.name}» импортирована по ссылке`);
  }, []);

  const handleToggleDeckLock = (deck: SavedDeck) => {
    soundEngine.playButtonClick();
    const next = toggleDeckLocked(decks, deck.id);
    persistDecks(next);
    showSuccess(deck.locked ? `Замок снят с «${deck.name}»` : `Колода «${deck.name}» защищена замочком`);
  };

  const confirmDelete = () => {
    if (!deletingDeck) return;
    if (deletingDeck.locked) {
      setDeletingDeck(null);
      showError(`Колода «${deletingDeck.name}» защищена замочком`);
      return;
    }
    soundEngine.playCardDiscard();
    const next = decks.filter((d) => d.id !== deletingDeck.id);
    persistDecks(next);
    if (selectedId === deletingDeck.id) {
      const nextId = next[0]?.id ?? null;
      setSelectedId(nextId);
      if (nextId) {
        setSelectedDeckId(nextId);
      } else {
        try {
          localStorage.removeItem('cw-selected-deck');
        } catch {}
      }
    }
    const deletedName = deletingDeck.name;
    setDeletingDeck(null);
    showSuccess(`Колода «${deletedName}» удалена`);
  };

  const openEditDeck = (deck: SavedDeck) => {
    if (deck.locked) {
      showError(`Колода «${deck.name}» защищена замочком — снимите замок или сделайте копию`);
      return;
    }
    setEditing(deck);
  };

  const makeActive = (deck: SavedDeck) => {
    if (deck.cards.length < CONFIG.deckSize) {
      showError(`Нельзя выбрать неполную колоду: ${deck.cards.length}/${CONFIG.deckSize} карт`);
      return;
    }
    soundEngine.playCardSelect();
    setSelectedId(deck.id);
    setSelectedDeckId(deck.id);
    showSuccess(`Активная колода: «${deck.name}»`);
  };

  const copyCode = async (deck: SavedDeck) => {
    const errors = validateSavedDeck(deck);
    if (errors.length > 0) {
      showError(`Код недоступен: ${errors[0]}`);
      return;
    }
    const code = encodeDeckCode(deck);
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      soundEngine.playButtonClick();
      showSuccess(`Код колоды «${deck.name}» скопирован в буфер обмена`);
    } else {
      showError('Не удалось скопировать код в буфер обмена');
    }
  };

  const importDeck = () => {
    const result = decodeDeckCode(importCode);
    if (!result.ok) {
      showError(result.error);
      return;
    }
    const imported: SavedDeck = activeChestForNewDeck
      ? { ...result.deck, chestId: activeChestForNewDeck }
      : result.deck;
    persistDecks([...decks, imported]);
    setSelectedId(imported.id);
    setSelectedDeckId(imported.id);
    setImportCode('');
    setImportDialogOpen(false);
    soundEngine.playDeckSave();
    showSuccess(`Импортирована колода «${imported.name}»`);
  };

  // --- Deck multi-select actions ---
  const toggleDeckSelectMode = () => {
    soundEngine.playButtonClick();
    setDeckSelectMode((prev) => {
      if (prev) setSelectedDeckIds(new Set());
      return !prev;
    });
  };

  const toggleDeckSelected = (deckId: string) => {
    setSelectedDeckIds((prev) => {
      const next = new Set(prev);
      if (next.has(deckId)) next.delete(deckId);
      else next.add(deckId);
      return next;
    });
  };

  const allVisibleDecksSelected =
    visibleDecks.length > 0 && visibleDecks.every((d) => selectedDeckIds.has(d.id));

  const toggleSelectAllVisibleDecks = () => {
    soundEngine.playButtonClick();
    if (allVisibleDecksSelected) {
      setSelectedDeckIds((prev) => {
        const next = new Set(prev);
        for (const d of visibleDecks) next.delete(d.id);
        return next;
      });
    } else {
      setSelectedDeckIds((prev) => {
        const next = new Set(prev);
        for (const d of visibleDecks) next.add(d.id);
        return next;
      });
    }
  };

  const handleBulkMoveDecks = () => {
    if (selectedDeckIds.size === 0) return;
    const targetId = moveTargetChestId === 'none' ? null : moveTargetChestId;
    if (targetId && !chestById.has(targetId)) {
      showError('Выберите существующий сундук');
      return;
    }
    const { next, movedCount, skippedLockedCount } = moveDecksToChest(decks, selectedDeckIds, targetId);
    if (movedCount === 0 && skippedLockedCount > 0) {
      showError(`Все выбранные колоды (${skippedLockedCount}) защищены замочком`);
      return;
    }
    if (movedCount === 0) {
      showSuccess('Выбранные колоды уже находятся в этом разделе');
      return;
    }
    soundEngine.playDeckSave();
    persistDecks(next);
    setSelectedDeckIds(new Set());
    const targetLabel = targetId ? `«${chestById.get(targetId)?.name ?? 'Сундук'}»` : '«Без сундука»';
    const suffix = skippedLockedCount > 0 ? ` · Пропущено (замок): ${skippedLockedCount}` : '';
    showSuccess(`Перенесено в ${targetLabel}: ${movedCount}${suffix}`);
  };

  const selectedDeckStats = useMemo(() => {
    let lockedCount = 0;
    let unlockedCount = 0;
    for (const d of decks) {
      if (!selectedDeckIds.has(d.id)) continue;
      if (d.locked) lockedCount += 1;
      else unlockedCount += 1;
    }
    return { lockedCount, unlockedCount };
  }, [decks, selectedDeckIds]);

  const confirmBulkDeleteDecks = () => {
    const { next, deletedCount, skippedLockedCount } = deleteUnlockedDecks(decks, selectedDeckIds);
    setBulkDeleteDecksOpen(false);
    if (deletedCount === 0) {
      showError(`Выбранные колоды (${skippedLockedCount}) защищены замочком`);
      return;
    }
    soundEngine.playCardDiscard();
    persistDecks(next);
    if (selectedId && !next.some((d) => d.id === selectedId)) {
      const nextId = next[0]?.id ?? null;
      setSelectedId(nextId);
      if (nextId) {
        setSelectedDeckId(nextId);
      } else {
        try {
          localStorage.removeItem('cw-selected-deck');
        } catch {}
      }
    }
    setSelectedDeckIds(new Set());
    setDeckSelectMode(false);
    const suffix = skippedLockedCount > 0 ? ` · Пропущено (замок): ${skippedLockedCount}` : '';
    showSuccess(`Удалено колод: ${deletedCount}${suffix}`);
  };

  // --- Chest CRUD & multi-select actions ---
  const openCreateChestDialog = () => {
    soundEngine.playButtonClick();
    setChestNameInput('');
    setChestDialogMode({ kind: 'create' });
  };

  const openRenameChestDialog = (chest: DeckChest) => {
    if (chest.locked) {
      showError(`Сундук «${chest.name}» защищён замочком`);
      return;
    }
    soundEngine.playButtonClick();
    setChestNameInput(chest.name);
    setChestDialogMode({ kind: 'rename', chest });
  };

  const submitChestDialog = () => {
    if (!chestDialogMode) return;
    const trimmed = chestNameInput.trim();
    if (!trimmed) {
      showError('Введите название сундука');
      return;
    }
    if (chestDialogMode.kind === 'create') {
      const created = newChest(trimmed);
      persistChests([...chests, created]);
      setChestFilter(created.id);
      setMoveTargetChestId(created.id);
      soundEngine.playDeckSave();
      showSuccess(`Создан сундук «${created.name}»`);
    } else {
      const target = chestDialogMode.chest;
      if (target.locked) {
        showError(`Сундук «${target.name}» защищён замочком`);
        setChestDialogMode(null);
        return;
      }
      persistChests(chests.map((c) => (c.id === target.id ? { ...c, name: trimmed } : c)));
      soundEngine.playDeckSave();
      showSuccess(`Сундук переименован в «${trimmed}»`);
    }
    setChestDialogMode(null);
    setChestNameInput('');
  };

  const handleToggleChestLock = (chest: DeckChest) => {
    soundEngine.playButtonClick();
    const next = toggleChestLocked(chests, chest.id);
    persistChests(next);
    showSuccess(chest.locked ? `Замок снят с сундука «${chest.name}»` : `Сундук «${chest.name}» защищён замочком`);
  };

  const confirmDeleteChest = () => {
    if (!deletingChest) return;
    if (deletingChest.locked) {
      setDeletingChest(null);
      showError(`Сундук «${deletingChest.name}» защищён замочком`);
      return;
    }
    soundEngine.playCardDiscard();
    const { nextChests, nextDecks } = deleteUnlockedChests(chests, decks, new Set([deletingChest.id]));
    persistChests(nextChests);
    persistDecks(nextDecks);
    if (effectiveChestFilter === deletingChest.id) setChestFilter('all');
    if (moveTargetChestId === deletingChest.id) setMoveTargetChestId('none');
    const deletedName = deletingChest.name;
    setDeletingChest(null);
    showSuccess(`Сундук «${deletedName}» удалён · Колоды перенесены в «Без сундука»`);
  };

  const toggleChestSelectMode = () => {
    soundEngine.playButtonClick();
    setChestSelectMode((prev) => {
      if (prev) setSelectedChestIds(new Set());
      return !prev;
    });
  };

  const toggleChestSelected = (chestId: string) => {
    setSelectedChestIds((prev) => {
      const next = new Set(prev);
      if (next.has(chestId)) next.delete(chestId);
      else next.add(chestId);
      return next;
    });
  };

  const allChestsSelected = chests.length > 0 && chests.every((c) => selectedChestIds.has(c.id));

  const toggleSelectAllChests = () => {
    soundEngine.playButtonClick();
    if (allChestsSelected) {
      setSelectedChestIds(new Set());
    } else {
      setSelectedChestIds(new Set(chests.map((c) => c.id)));
    }
  };

  const selectedChestStats = useMemo(() => {
    let lockedCount = 0;
    let unlockedCount = 0;
    for (const c of chests) {
      if (!selectedChestIds.has(c.id)) continue;
      if (c.locked) lockedCount += 1;
      else unlockedCount += 1;
    }
    return { lockedCount, unlockedCount };
  }, [chests, selectedChestIds]);

  const confirmBulkDeleteChests = () => {
    const { nextChests, nextDecks, deletedCount, skippedLockedCount } = deleteUnlockedChests(
      chests,
      decks,
      selectedChestIds,
    );
    setBulkDeleteChestsOpen(false);
    if (deletedCount === 0) {
      showError(`Выбранные сундуки (${skippedLockedCount}) защищены замочком`);
      return;
    }
    soundEngine.playCardDiscard();
    persistChests(nextChests);
    persistDecks(nextDecks);
    if (effectiveChestFilter !== 'all' && effectiveChestFilter !== 'none' && !nextChests.some((c) => c.id === effectiveChestFilter)) {
      setChestFilter('all');
    }
    if (moveTargetChestId !== 'none' && !nextChests.some((c) => c.id === moveTargetChestId)) {
      setMoveTargetChestId('none');
    }
    setSelectedChestIds(new Set());
    setChestSelectMode(false);
    const suffix = skippedLockedCount > 0 ? ` · Пропущено (замок): ${skippedLockedCount}` : '';
    showSuccess(`Удалено сундуков: ${deletedCount}${suffix}`);
  };

  const openInspectDeck = (deck: SavedDeck, readOnly: boolean) => {
    soundEngine.playButtonClick();
    setOpenMenuDeckId(null);
    setInspectDescDraft(deck.description ?? '');
    setInspectingDeck({ deck, readOnly });
  };

  const saveInspectDescription = () => {
    if (!inspectingDeck || inspectingDeck.readOnly || inspectingDeck.deck.locked) return;
    const cleanDesc = inspectDescDraft.trim().slice(0, 200);
    const updated: SavedDeck = {
      ...inspectingDeck.deck,
      ...(cleanDesc ? { description: cleanDesc } : {}),
    };
    if (!cleanDesc) delete updated.description;
    persistDecks(decks.map((d) => (d.id === updated.id ? updated : d)));
    setInspectingDeck({ deck: updated, readOnly: false });
    soundEngine.playDeckSave();
    showSuccess('Описание колоды сохранено');
  };

  if (editing) {
    return (
      <DeckEditor
        deck={editing}
        onSave={saveDeck}
        onClose={() => {
          clearEditorDraft();
          setEditing(null);
        }}
      />
    );
  }

  const officialById = new Map(officialDecks.map((d) => [d.id, d]));
  const visibleSets = officialScope === 'five' ? OFFICIAL_SETS.filter((s) => s.inFiveSets) : OFFICIAL_SETS;
  const currentChest =
    effectiveChestFilter !== 'all' && effectiveChestFilter !== 'none'
      ? chestById.get(effectiveChestFilter) ?? null
      : null;

  return (
    <main className="decks-page ui-v2">
      <div className="decks-top-chrome">
        <header className="decks-header">
          <button type="button" className="cw-btn-3d btn-dark btn-sm decks-back-btn" onClick={onBack} aria-label="В меню">
            <IconArrowLeft size={15} /> <span className="decks-back-label">В меню</span>
          </button>
          <div className="decks-title">
            <h1 className="cw-ink-title">Колоды</h1>
          </div>
          <div className="decks-header-actions">
            <button type="button" className="cw-btn-3d btn-purple btn-sm" onClick={createRandomDeck}>
              + <span className="decks-action-full">Случайная колода</span>
              <span className="decks-action-short">Случайная</span>
            </button>
            <button type="button" className="cw-btn-3d btn-green btn-sm" onClick={createDeck}>
              + <span className="decks-action-full">Создать колоду</span>
              <span className="decks-action-short">Создать</span>
            </button>
          </div>
        </header>

        <div className="decks-toolbar-row">
          <div className="decks-mode-tabs" role="tablist" aria-label="Разделы колод">
            <button
              id="decks-tab-my"
              type="button"
              role="tab"
              aria-selected={activeTab === 'my'}
              className={`cw-pill decks-mode-tab ${activeTab === 'my' ? 'is-on' : ''}`}
              onClick={() => {
                soundEngine.playButtonClick();
                setActiveTab('my');
              }}
            >
              <span className="decks-tab-full">Мои колоды ({decks.length})</span>
              <span className="decks-tab-short">Мои ({decks.length})</span>
            </button>
            <button
              id="decks-tab-official"
              type="button"
              role="tab"
              aria-selected={activeTab === 'official'}
              className={`cw-pill decks-mode-tab ${activeTab === 'official' ? 'is-on' : ''}`}
              onClick={() => {
                soundEngine.playButtonClick();
                setActiveTab('official');
                setDeckSelectMode(false);
                setSelectedDeckIds(new Set());
              }}
            >
              <span className="decks-tab-full">Официальные наборы ({OFFICIAL_SAVED_DECKS.length})</span>
              <span className="decks-tab-short">Наборы ({OFFICIAL_SAVED_DECKS.length})</span>
            </button>
          </div>

          {activeTab === 'my' ? (
            isCompactDecks ? (
              <button
                type="button"
                className="cw-btn-3d btn-paper btn-sm decks-import-trigger"
                onClick={() => {
                  soundEngine.playButtonClick();
                  setImportDialogOpen(true);
                }}
              >
                Импорт
              </button>
            ) : (
              <section className="decks-import-inline cw-paper-box" aria-label="Импорт колоды по коду">
                <input
                  id="decks-import-code"
                  name="deckCode"
                  aria-label="Код колоды"
                  placeholder="Вставьте код колоды…"
                  style={{ fontSize: '16px' }}
                  value={importCode}
                  onChange={(e) => setImportCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && importCode.trim()) importDeck();
                  }}
                />
                <button
                  type="button"
                  className="cw-btn-3d btn-green btn-sm"
                  disabled={!importCode.trim()}
                  onClick={importDeck}
                >
                  Импортировать
                </button>
              </section>
            )
          ) : (
            <div className="official-scope-bar" role="group" aria-label="Фильтр официальных наборов">
              <button
                type="button"
                className={`cw-pill official-scope-pill ${officialScope === 'all' ? 'is-on' : ''}`}
                aria-pressed={officialScope === 'all'}
                onClick={() => setOfficialScope('all')}
              >
                Все (8)
              </button>
              <button
                type="button"
                className={`cw-pill official-scope-pill ${officialScope === 'five' ? 'is-on' : ''}`}
                aria-pressed={officialScope === 'five'}
                onClick={() => setOfficialScope('five')}
              >
                5 классических
              </button>
            </div>
          )}
        </div>
      </div>

      {message && (
        <div className="cw-toast cw-toast--success" role="status" aria-live="polite">
          {message}
        </div>
      )}
      {error && (
        <div className="cw-toast cw-toast--error" role="alert">
          {error}
        </div>
      )}

      {activeTab === 'my' ? (
        <div className="decks-workspace">
          <aside className="decks-chests-sidebar cw-felt-box" aria-label="Сундуки (хранилища колод)">
            <div className="decks-chests-head">
              <h2 className="decks-chests-title">
                <IconChest size={16} />
                <span>Сундуки</span>
              </h2>
              <div className="decks-chests-head-actions">
                {chests.length > 0 && (
                  <button
                    type="button"
                    className={`cw-pill decks-chest-mode-btn ${chestSelectMode ? 'is-on' : ''}`}
                    aria-pressed={chestSelectMode}
                    title={chestSelectMode ? 'Выйти из мультивыбора сундуков' : 'Мультивыбор сундуков'}
                    aria-label={chestSelectMode ? 'Выйти из мультивыбора сундуков' : 'Мультивыбор сундуков'}
                    onClick={toggleChestSelectMode}
                  >
                    <IconCheck size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="cw-btn-3d btn-green btn-sm decks-chest-add-btn"
                  onClick={openCreateChestDialog}
                  title="Создать сундук"
                  aria-label="Создать сундук"
                >
                  +
                </button>
              </div>
            </div>

            {chestSelectMode && chests.length > 0 && (
              <div className="decks-chests-bulk">
                <span className="decks-chests-bulk-count">Выбрано: {selectedChestIds.size}</span>
                <div className="decks-chests-bulk-actions">
                  <button
                    type="button"
                    className="cw-pill decks-chests-bulk-pill"
                    onClick={toggleSelectAllChests}
                  >
                    {allChestsSelected ? 'Снять' : 'Все'}
                  </button>
                  <button
                    type="button"
                    className="cw-btn-3d btn-red btn-sm decks-chests-bulk-del"
                    disabled={selectedChestIds.size === 0}
                    onClick={() => setBulkDeleteChestsOpen(true)}
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              </div>
            )}

            <nav className="decks-chests-list" aria-label="Фильтр по сундукам">
              <button
                type="button"
                className={`decks-chest-item ${effectiveChestFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => {
                  soundEngine.playButtonClick();
                  setChestFilter('all');
                }}
              >
                <span className="decks-chest-item-name">Все колоды</span>
                <span className="decks-chest-count">{decks.length}</span>
              </button>

              <button
                type="button"
                className={`decks-chest-item ${effectiveChestFilter === 'none' ? 'is-active' : ''}`}
                onClick={() => {
                  soundEngine.playButtonClick();
                  setChestFilter('none');
                }}
              >
                <span className="decks-chest-item-name">Без сундука</span>
                <span className="decks-chest-count">{chestCounts.unassigned}</span>
              </button>

              {chests.length > 0 && <div className="decks-chests-divider" role="separator" />}

              {chests.map((chest) => {
                const isActive = effectiveChestFilter === chest.id;
                const isChecked = selectedChestIds.has(chest.id);
                const count = chestCounts.byId.get(chest.id) ?? 0;
                return (
                  <div
                    key={chest.id}
                    className={`decks-chest-row ${isActive ? 'is-active' : ''} ${chest.locked ? 'is-locked' : ''} ${chestSelectMode && isChecked ? 'is-selected' : ''}`}
                  >
                    {chestSelectMode && (
                      <input
                        type="checkbox"
                        className="cw-select-check decks-chest-check"
                        checked={isChecked}
                        aria-label={`Выбрать сундук «${chest.name}»`}
                        onChange={() => toggleChestSelected(chest.id)}
                      />
                    )}
                    <button
                      type="button"
                      className="decks-chest-row-btn"
                      onClick={() => {
                        if (chestSelectMode) {
                          toggleChestSelected(chest.id);
                        } else {
                          soundEngine.playButtonClick();
                          setChestFilter(chest.id);
                        }
                      }}
                    >
                      <IconChest size={14} />
                      <span className="decks-chest-item-name" title={chest.name}>{chest.name}</span>
                      <span className="decks-chest-count">{count}</span>
                    </button>
                    {!chestSelectMode && (
                      <div className="decks-chest-row-actions">
                        <button
                          type="button"
                          className={`decks-icon-btn ${chest.locked ? 'is-locked' : ''}`}
                          aria-pressed={Boolean(chest.locked)}
                          aria-label={chest.locked ? `Снять замок с сундука «${chest.name}»` : `Заблокировать сундук «${chest.name}»`}
                          title={chest.locked ? 'Сундук защищён замочком — нажмите, чтобы снять' : 'Поставить замочек на сундук'}
                          onClick={() => handleToggleChestLock(chest)}
                        >
                          {chest.locked ? <IconLock size={13} /> : <IconUnlock size={13} />}
                        </button>
                        <button
                          type="button"
                          className="decks-icon-btn"
                          disabled={Boolean(chest.locked)}
                          aria-label={`Переименовать сундук «${chest.name}»`}
                          title={chest.locked ? 'Снимите замок, чтобы переименовать' : 'Переименовать сундук'}
                          onClick={() => openRenameChestDialog(chest)}
                        >
                          <IconEdit size={13} />
                        </button>
                        <button
                          type="button"
                          className="decks-icon-btn decks-icon-btn--danger"
                          disabled={Boolean(chest.locked)}
                          aria-label={`Удалить сундук «${chest.name}»`}
                          title={chest.locked ? 'Снимите замок, чтобы удалить' : 'Удалить сундук'}
                          onClick={() => setDeletingChest(chest)}
                        >
                          <IconTrash size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {chests.length === 0 && (
                <p className="decks-chests-empty-hint">
                  Нажмите «+», чтобы создать сундук для колод.
                </p>
              )}
            </nav>
          </aside>

          <section className="decks-main-pane">
            <div className="decks-list-toolbar">
              <div className="decks-current-folder">
                {currentChest ? (
                  <>
                    <IconChest size={16} />
                    <span className="decks-current-folder-name">{currentChest.name}</span>
                    {currentChest.locked && (
                      <span className="decks-locked-pill" title="Сундук защищён замочком">
                        <IconLock size={12} /> Замок
                      </span>
                    )}
                  </>
                ) : effectiveChestFilter === 'none' ? (
                  <span className="decks-current-folder-name">Без сундука</span>
                ) : (
                  <span className="decks-current-folder-name">Все колоды</span>
                )}
                <span className="decks-current-folder-count">{visibleDecks.length}</span>
              </div>

              {visibleDecks.length > 0 && (
                <button
                  type="button"
                  className={`cw-pill decks-select-toggle ${deckSelectMode ? 'is-on' : ''}`}
                  aria-pressed={deckSelectMode}
                  onClick={toggleDeckSelectMode}
                >
                  {deckSelectMode ? <><IconClose size={13} /> Отмена</> : 'Выбрать несколько'}
                </button>
              )}
            </div>

            {deckSelectMode && (
              <div className="decks-bulk-bar cw-felt-box" role="region" aria-label="Массовые действия с колодами">
                <div className="decks-bulk-bar-left">
                  <span className="decks-bulk-count">Выбрано: {selectedDeckIds.size}</span>
                  <button
                    type="button"
                    className="cw-pill decks-bulk-pill"
                    onClick={toggleSelectAllVisibleDecks}
                  >
                    {allVisibleDecksSelected ? 'Снять все' : 'Выбрать все'}
                  </button>
                </div>

                <div className="decks-bulk-bar-right">
                  <div className="decks-bulk-move">
                    <select
                      aria-label="Целевой сундук для переноса"
                      className="decks-bulk-select"
                      value={moveTargetChestId}
                      onChange={(e) => setMoveTargetChestId(e.target.value)}
                    >
                      <option value="none">Без сундука</option>
                      {chests.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="cw-btn-3d btn-blue btn-sm"
                      disabled={selectedDeckIds.size === 0}
                      onClick={handleBulkMoveDecks}
                    >
                      Перенести
                    </button>
                  </div>

                  <button
                    type="button"
                    className="cw-btn-3d btn-red btn-sm"
                    disabled={selectedDeckIds.size === 0}
                    onClick={() => setBulkDeleteDecksOpen(true)}
                  >
                    <IconTrash size={14} /> Удалить
                  </button>
                </div>
              </div>
            )}

            <div className="decks-scroll-area">
              {visibleDecks.length === 0 ? (
                <div className="decks-empty cw-felt-box">
                  {decks.length === 0 ? (
                    <>
                      <p className="decks-empty-title cw-ink-title">У вас пока нет колод</p>
                      <p className="decks-empty-hint">
                        Создайте новую колоду, импортируйте по коду или выберите готовый официальный набор.
                      </p>
                      <div className="decks-empty-actions">
                        <button type="button" className="cw-btn-3d btn-green" onClick={createDeck}>
                          + Создать колоду
                        </button>
                        <button
                          type="button"
                          className="cw-btn-3d btn-blue"
                          onClick={() => {
                            soundEngine.playButtonClick();
                            setActiveTab('official');
                          }}
                        >
                          Официальные наборы
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="decks-empty-title cw-ink-title">
                        {currentChest ? `В сундуке «${currentChest.name}» пока пусто` : 'Нет колод без сундука'}
                      </p>
                      <p className="decks-empty-hint">
                        Создайте колоду здесь или перенесите существующие через «Выбрать несколько».
                      </p>
                      <div className="decks-empty-actions">
                        <button type="button" className="cw-btn-3d btn-green" onClick={createDeck}>
                          + Создать колоду
                        </button>
                        <button
                          type="button"
                          className="cw-btn-3d btn-paper"
                          onClick={() => setChestFilter('all')}
                        >
                          Все колоды
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="decks-grid">
                  {visibleDecks.map((deck) => {
                    const active = selectedId === deck.id;
                    const isComplete = deck.cards.length >= CONFIG.deckSize;
                    const isLocked = Boolean(deck.locked);
                    const isChecked = selectedDeckIds.has(deck.id);
                    const deckChest = deck.chestId ? chestById.get(deck.chestId) : undefined;
                    return (
                      <article
                        key={deck.id}
                        className={`deck-card cw-paper-box ${active ? 'active' : ''} ${isLocked ? 'is-locked' : ''} ${deckSelectMode && isChecked ? 'is-selected' : ''}`}
                      >
                        <div
                          className={`deck-card-top ${deckSelectMode ? 'is-selectable' : ''}`}
                          onClick={deckSelectMode ? () => toggleDeckSelected(deck.id) : undefined}
                        >
                          {deckSelectMode && (
                            <input
                              type="checkbox"
                              className="cw-select-check deck-card-check"
                              checked={isChecked}
                              aria-label={`Выбрать колоду «${deck.name}»`}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleDeckSelected(deck.id)}
                            />
                          )}
                          <h3 className="deck-name cw-ink-title">{deck.name}</h3>
                          <span className="deck-hero-label">{heroName(deck.heroId)}</span>
                          <button
                            type="button"
                            className={`deck-lock-btn ${isLocked ? 'is-locked' : ''}`}
                            aria-pressed={isLocked}
                            aria-label={isLocked ? `Снять замок с колоды «${deck.name}»` : `Заблокировать колоду «${deck.name}»`}
                            title={
                              isLocked
                                ? 'Колода защищена — нельзя удалить, изменить или перенести. Нажмите, чтобы снять замок'
                                : 'Поставить замочек на колоду'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleDeckLock(deck);
                            }}
                          >
                            {isLocked ? <IconLock size={15} /> : <IconUnlock size={15} />}
                          </button>
                        </div>

                        {effectiveChestFilter === 'all' && deckChest && (
                          <div className="deck-chest-chip" title={`В сундуке «${deckChest.name}»`}>
                            <IconChest size={12} />
                            <span>{deckChest.name}</span>
                          </div>
                        )}

                        {deck.description && (
                          <p className="deck-card-note" title={deck.description}>
                            {deck.description}
                          </p>
                        )}

                        <DeckPreview deck={deck} compact summaryOnly />

                        <div className="deck-actions deck-actions--compact">
                          <button
                            type="button"
                            className={`cw-btn-3d ${active ? 'btn-gold' : 'btn-green'} btn-sm`}
                            onClick={() => makeActive(deck)}
                            disabled={active || !isComplete}
                          >
                            {active ? <><IconCheck size={14} /> Выбрана</> : !isComplete ? `${deck.cards.length}/${CONFIG.deckSize}` : 'Выбрать'}
                          </button>
                          <button
                            type="button"
                            className="cw-btn-3d btn-blue btn-sm"
                            onClick={() => openEditDeck(deck)}
                            disabled={isLocked}
                            title={isLocked ? 'Снимите замок, чтобы редактировать колоду' : 'Редактировать колоду'}
                          >
                            Ред.
                          </button>
                          <button
                            type="button"
                            className="cw-btn-3d btn-paper btn-sm"
                            onClick={() => openInspectDeck(deck, false)}
                          >
                            Состав
                          </button>
                          <button
                            type="button"
                            className={`cw-btn-3d btn-dark btn-sm deck-more-btn ${openMenuDeckId === deck.id ? 'is-open' : ''}`}
                            aria-expanded={openMenuDeckId === deck.id}
                            aria-label={`Ещё действия для колоды «${deck.name}»`}
                            title="Ещё действия"
                            onClick={() => {
                              soundEngine.playButtonClick();
                              setOpenMenuDeckId((prev) => (prev === deck.id ? null : deck.id));
                            }}
                          >
                            ⋯
                          </button>
                        </div>

                        {openMenuDeckId === deck.id && (
                          <div className="deck-actions-more" role="group" aria-label={`Дополнительные действия для колоды «${deck.name}»`}>
                            <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={() => { setOpenMenuDeckId(null); duplicateDeck(deck); }}>
                              Копия
                            </button>
                            <button type="button" className="cw-btn-3d btn-purple btn-sm" onClick={() => { setOpenMenuDeckId(null); void copyCode(deck); }}>
                              Код
                            </button>
                            <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={() => { setOpenMenuDeckId(null); void copyShareLink(deck); }}>
                              Ссылка
                            </button>
                            <button
                              type="button"
                              className="cw-btn-3d btn-red btn-sm"
                              onClick={() => { setOpenMenuDeckId(null); setDeletingDeck(deck); }}
                              disabled={isLocked}
                              title={isLocked ? 'Снимите замок, чтобы удалить колоду' : undefined}
                            >
                              Удалить
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      ) : (
        <div className="decks-scroll-area">
          <section className="official-decks-panel" aria-label="Официальные наборы">
            {visibleSets.map((set) => (
              <section key={set.id} className="official-set-section">
                <div className="official-set-heading">
                  <h2 className="cw-ink-title">{set.name}</h2>
                  {set.inFiveSets && <span className="official-set-badge">5 наборов</span>}
                </div>
                <div className="decks-grid">
                  {set.deckIds.map((deckId) => {
                    const preset = officialById.get(deckId);
                    if (!preset) return null;
                    const savedDeck = officialPresetToSavedDeck(preset);
                    const active = selectedId === savedDeck.id;
                    return (
                      <article key={savedDeck.id} className={`deck-card cw-paper-box ${active ? 'active' : ''}`}>
                        <div className="deck-card-top">
                          <h3 className="deck-name cw-ink-title">{savedDeck.name}</h3>
                          <span className="deck-hero-label">{heroName(savedDeck.heroId)}</span>
                        </div>
                        <DeckPreview deck={savedDeck} compact summaryOnly />
                        <div className="deck-actions deck-actions--compact">
                          <button
                            type="button"
                            className={`cw-btn-3d ${active ? 'btn-gold' : 'btn-green'} btn-sm`}
                            onClick={() => makeActive(savedDeck)}
                            disabled={active}
                          >
                            {active ? <><IconCheck size={14} /> Выбрана</> : 'Выбрать'}
                          </button>
                          <button
                            type="button"
                            className="cw-btn-3d btn-paper btn-sm"
                            onClick={() => openInspectDeck(savedDeck, true)}
                          >
                            Состав
                          </button>
                          <button
                            type="button"
                            className="cw-btn-3d btn-blue btn-sm"
                            onClick={() => copyOfficialToMyDecks(savedDeck)}
                          >
                            В мои
                          </button>
                          <button
                            type="button"
                            className="cw-btn-3d btn-purple btn-sm"
                            onClick={() => void copyCode(savedDeck)}
                          >
                            Код
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </section>
        </div>
      )}

      <CwDialog
        open={isCompactDecks && importDialogOpen}
        onClose={() => {
          soundEngine.playModalClose();
          setImportDialogOpen(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-settings-dialog cw-felt-box"
        title="Импорт колоды по коду"
        titleId="import-deck-dialog-title"
      >
        <div className="cw-settings-body cw-paper-box">
          <label className="field">
            <span className="field-label">Код колоды</span>
            <input
              id="decks-import-code"
              name="deckCode"
              autoFocus
              placeholder="Вставьте код колоды…"
              style={{ fontSize: '16px' }}
              value={importCode}
              onChange={(e) => setImportCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && importCode.trim()) importDeck();
              }}
            />
          </label>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setImportDialogOpen(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-green btn-sm"
            disabled={!importCode.trim()}
            onClick={importDeck}
          >
            Импортировать
          </button>
        </div>
      </CwDialog>

      <CwDialog
        open={Boolean(chestDialogMode)}
        onClose={() => {
          soundEngine.playModalClose();
          setChestDialogMode(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-settings-dialog cw-felt-box"
        title={chestDialogMode?.kind === 'rename' ? 'Переименовать сундук' : 'Новый сундук'}
        titleId="chest-dialog-title"
      >
        <div className="cw-settings-body cw-paper-box">
          <label className="field">
            <span className="field-label">Название сундука</span>
            <input
              name="chestName"
              autoFocus
              maxLength={40}
              placeholder="Например: Турнирные, Фан-колоды…"
              style={{ fontSize: '16px' }}
              value={chestNameInput}
              onChange={(e) => setChestNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && chestNameInput.trim()) submitChestDialog();
              }}
            />
          </label>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setChestDialogMode(null)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-green btn-sm"
            disabled={!chestNameInput.trim()}
            onClick={submitChestDialog}
          >
            {chestDialogMode?.kind === 'rename' ? 'Сохранить' : 'Создать'}
          </button>
        </div>
      </CwDialog>

      <CwDialog
        open={Boolean(deletingDeck)}
        onClose={() => {
          soundEngine.playModalClose();
          setDeletingDeck(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Удалить колоду?"
        titleId="delete-deck-dialog-title"
      >
        {deletingDeck && (
          <>
            <div className="cw-dialog__body">
              <p>
                Вы уверены, что хотите удалить колоду «<strong>{deletingDeck.name}</strong>»? Это действие нельзя отменить.
              </p>
            </div>
            <div className="cw-dialog__actions">
              <button
                type="button"
                autoFocus
                className="cw-btn-3d btn-dark btn-sm"
                onClick={() => setDeletingDeck(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-red btn-sm"
                onClick={confirmDelete}
              >
                Удалить
              </button>
            </div>
          </>
        )}
      </CwDialog>

      <CwDialog
        open={bulkDeleteDecksOpen}
        onClose={() => {
          soundEngine.playModalClose();
          setBulkDeleteDecksOpen(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Удалить выбранные колоды?"
        titleId="bulk-delete-decks-dialog-title"
      >
        <div className="cw-dialog__body">
          {selectedDeckStats.unlockedCount > 0 ? (
            <p>
              Будет удалено колод: <strong>{selectedDeckStats.unlockedCount}</strong>. Это действие нельзя отменить.
            </p>
          ) : (
            <p>Все выбранные колоды защищены замочком — удалять нечего.</p>
          )}
          {selectedDeckStats.lockedCount > 0 && (
            <p className="decks-dialog-note">
              Защищены замочком и будут пропущены: <strong>{selectedDeckStats.lockedCount}</strong>.
            </p>
          )}
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setBulkDeleteDecksOpen(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-red btn-sm"
            disabled={selectedDeckStats.unlockedCount === 0}
            onClick={confirmBulkDeleteDecks}
          >
            Удалить
          </button>
        </div>
      </CwDialog>

      <CwDialog
        open={Boolean(deletingChest)}
        onClose={() => {
          soundEngine.playModalClose();
          setDeletingChest(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Удалить сундук?"
        titleId="delete-chest-dialog-title"
      >
        {deletingChest && (
          <>
            <div className="cw-dialog__body">
              <p>
                Удалить сундук «<strong>{deletingChest.name}</strong>»? Колоды внутри него не удалятся, а перейдут в «Без сундука».
              </p>
            </div>
            <div className="cw-dialog__actions">
              <button
                type="button"
                autoFocus
                className="cw-btn-3d btn-dark btn-sm"
                onClick={() => setDeletingChest(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-red btn-sm"
                onClick={confirmDeleteChest}
              >
                Удалить
              </button>
            </div>
          </>
        )}
      </CwDialog>

      <CwDialog
        open={Boolean(inspectingDeck)}
        onClose={() => {
          soundEngine.playModalClose();
          setInspectingDeck(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="decks-inspect-dialog cw-felt-box"
        ariaLabel={inspectingDeck ? `Состав колоды: ${inspectingDeck.deck.name}` : 'Состав колоды'}
      >
        {inspectingDeck && (
          <div className="decks-inspect-layout">
            <aside className="decks-inspect-sidebar">
              <div className="decks-inspect-head">
                <div className="decks-inspect-title-wrap">
                  <h2 id="inspect-deck-dialog-title">{inspectingDeck.deck.name}</h2>
                  <span className="decks-inspect-hero">{heroName(inspectingDeck.deck.heroId)}</span>
                </div>
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm cw-dialog__close"
                  aria-label="Закрыть"
                  onClick={() => setInspectingDeck(null)}
                >
                  <IconClose size={14} />
                </button>
              </div>
              <DeckPreview deck={inspectingDeck.deck} compact summaryOnly />
              {!inspectingDeck.readOnly && !inspectingDeck.deck.locked ? (
                <div className="decks-inspect-desc-edit">
                  <textarea
                    id="inspect-deck-description"
                    name="inspectDeckDescription"
                    rows={2}
                    maxLength={200}
                    className="cw-control cw-deck-desc-input decks-inspect-desc-textarea"
                    placeholder="Добавьте описание колоды…"
                    style={{ fontSize: '16px', borderRadius: '8px' }}
                    value={inspectDescDraft}
                    onChange={(e) => setInspectDescDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        saveInspectDescription();
                      }
                    }}
                    aria-label="Описание колоды"
                  />
                  <button
                    type="button"
                    className="cw-btn-3d btn-green btn-sm decks-inspect-save-btn"
                    onClick={saveInspectDescription}
                  >
                    Сохранить
                  </button>
                </div>
              ) : (
                inspectingDeck.deck.description && (
                  <p className="decks-inspect-desc-readonly">{inspectingDeck.deck.description}</p>
                )
              )}
              <div className="decks-inspect-actions">
                {!inspectingDeck.readOnly && !inspectingDeck.deck.locked && (
                  <button
                    type="button"
                    className="cw-btn-3d btn-blue btn-sm"
                    onClick={() => {
                      const target = inspectingDeck.deck;
                      setInspectingDeck(null);
                      openEditDeck(target);
                    }}
                  >
                    Редактировать
                  </button>
                )}
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() => setInspectingDeck(null)}
                >
                  Закрыть
                </button>
              </div>
            </aside>
            <div className="decks-inspect-cards-pane cw-paper-box">
              <DeckPreview deck={inspectingDeck.deck} cardsOnly />
            </div>
          </div>
        )}
      </CwDialog>

      <CwDialog
        open={bulkDeleteChestsOpen}
        onClose={() => {
          soundEngine.playModalClose();
          setBulkDeleteChestsOpen(false);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Удалить выбранные сундуки?"
        titleId="bulk-delete-chests-dialog-title"
      >
        <div className="cw-dialog__body">
          {selectedChestStats.unlockedCount > 0 ? (
            <p>
              Будет удалено сундуков: <strong>{selectedChestStats.unlockedCount}</strong>. Колоды внутри них перейдут в «Без сундука».
            </p>
          ) : (
            <p>Все выбранные сундуки защищены замочком — удалять нечего.</p>
          )}
          {selectedChestStats.lockedCount > 0 && (
            <p className="decks-dialog-note">
              Защищены замочком и будут пропущены: <strong>{selectedChestStats.lockedCount}</strong>.
            </p>
          )}
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => setBulkDeleteChestsOpen(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-red btn-sm"
            disabled={selectedChestStats.unlockedCount === 0}
            onClick={confirmBulkDeleteChests}
          >
            Удалить
          </button>
        </div>
      </CwDialog>
    </main>
  );
}
