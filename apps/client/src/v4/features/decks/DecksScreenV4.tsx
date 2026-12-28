import { useEffect, useMemo, useState } from 'react';
import { OFFICIAL_SETS, catalog, heroes, officialDecks } from '@card-wars/content';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Copy,
  Download,
  Edit3,
  Eye,
  FolderPlus,
  Link2,
  Lock,
  Package,
  Plus,
  Shuffle,
  Square,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  OFFICIAL_SAVED_DECKS,
  decodeDeckCode,
  encodeDeckCode,
  generateRandomDeck,
  isOfficialDeckId,
  newChest,
  newDeck,
  validateSavedDeck,
  type DeckChest,
  type SavedDeck,
} from '../../../decks';
import { PLAYABLE_LAND_TYPES, resolveLandImageUrl } from '../../../decks/landImages';
import { soundEngine } from '../../../sound/SoundEngine';
import { useProfileStore } from '../../stores';
import { CardDetailDialog, type CardDetailTarget } from '../../shared/components';
import { CardImage } from '../../shared/media';
import {
  Button,
  Dialog,
  Input,
  Panel,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../shared/ui';
import { DeckEditorV4 } from '../deck-editor/DeckEditorV4';
import { computeDeckSummary } from './deckSummary';

type ChestFilter = 'all' | 'none' | string;

export interface DecksScreenV4Props {
  onBack: () => void;
}

export function DecksScreenV4({ onBack }: DecksScreenV4Props) {
  const profile = useProfileStore((s) => s.profile);
  const setSelectedDeckId = useProfileStore((s) => s.setSelectedDeckId);
  const upsertDeck = useProfileStore((s) => s.upsertDeck);
  const deleteDeck = useProfileStore((s) => s.deleteDeck);
  const upsertChest = useProfileStore((s) => s.upsertChest);
  const deleteChest = useProfileStore((s) => s.deleteChest);

  const decks = useMemo(
    () => Object.values(profile.decks).filter((d) => !d.deletedAt),
    [profile.decks],
  );
  const chests = useMemo(
    () => Object.values(profile.chests).filter((c) => !c.deletedAt),
    [profile.chests],
  );
  const selectedId = profile.selectedDeckId.value;

  const [tab, setTab] = useState<'my' | 'official'>(() =>
    isOfficialDeckId(selectedId) ? 'official' : 'my',
  );
  const [officialScope, setOfficialScope] = useState<'all' | 'five'>('all');
  const [chestFilter, setChestFilter] = useState<ChestFilter>('all');
  const [editing, setEditing] = useState<SavedDeck | null>(null);
  const [inspectDeck, setInspectDeck] = useState<SavedDeck | null>(null);
  const [inspectedCard, setInspectedCard] = useState<CardDetailTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Import dialog
  const [importOpen, setImportOpen] = useState(false);
  const [importCode, setImportCode] = useState('');

  // Chest create/rename dialog
  const [chestDialog, setChestDialog] = useState<
    { kind: 'create' } | { kind: 'rename'; chest: DeckChest } | null
  >(null);
  const [chestName, setChestName] = useState('');

  // Multi-select decks
  const [selectMode, setSelectMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [moveTargetChest, setMoveTargetChest] = useState<string>('none');

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((cur) => (cur === msg ? null : cur));
    }, 2800);
  };

  // Handle ?deck=<code> share link automatically on mount
  useEffect(() => {
    const code = new URLSearchParams(location.search).get('deck');
    if (!code) return;
    const decoded = decodeDeckCode(code);
    if (decoded.ok) {
      const created: SavedDeck = { ...decoded.deck, id: newDeck().id };
      upsertDeck(created);
      setSelectedDeckId(created.id);
      flash(`Импортирована колода «${created.name}»`);
    } else {
      flash(decoded.error);
    }
    history.replaceState(null, '', '/decks');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const chestById = useMemo(() => new Map(chests.map((c) => [c.id, c])), [chests]);
  const effectiveFilter: ChestFilter =
    chestFilter === 'all' || chestFilter === 'none' || chestById.has(chestFilter)
      ? chestFilter
      : 'all';

  const visibleDecks = useMemo(() => {
    if (effectiveFilter === 'all') return decks;
    if (effectiveFilter === 'none') {
      return decks.filter((d) => !d.chestId || !chestById.has(d.chestId));
    }
    return decks.filter((d) => d.chestId === effectiveFilter);
  }, [decks, effectiveFilter, chestById]);

  const chestCounts = useMemo(() => {
    let unassigned = 0;
    const byId = new Map<string, number>();
    for (const d of decks) {
      if (!d.chestId || !chestById.has(d.chestId)) unassigned += 1;
      else byId.set(d.chestId, (byId.get(d.chestId) ?? 0) + 1);
    }
    return { unassigned, byId };
  }, [decks, chestById]);

  const officialSetMeta = useMemo(
    () => new Map(OFFICIAL_SETS.map((s) => [s.id, s])),
    [],
  );
  const officialList = useMemo(() => {
    const ids = officialDecks
      .filter((d) => {
        if (officialScope === 'all') return true;
        return Boolean(officialSetMeta.get(d.setId)?.inFiveSets);
      })
      .map((d) => d.id);
    const idSet = new Set(ids);
    return OFFICIAL_SAVED_DECKS.filter((d) => idSet.has(d.id));
  }, [officialScope, officialSetMeta]);

  const activeChestForNew =
    effectiveFilter !== 'all' && effectiveFilter !== 'none' ? effectiveFilter : undefined;

  if (editing) {
    return (
      <DeckEditorV4
        deck={editing}
        onSave={(saved) => {
          upsertDeck(saved);
          setSelectedDeckId(saved.id);
          setEditing(null);
          soundEngine.playDeckSave();
          flash(`Колода «${saved.name}» сохранена`);
        }}
        onClose={() => setEditing(null)}
      />
    );
  }

  const handleCreateRandom = () => {
    soundEngine.playCardDraw();
    const hero = heroes[Math.floor(Math.random() * heroes.length)]!;
    const lt = PLAYABLE_LAND_TYPES[Math.floor(Math.random() * PLAYABLE_LAND_TYPES.length)]!;
    const lands = [lt, lt, lt, lt];
    const deck: SavedDeck = {
      ...newDeck(),
      name: `Случайная (${hero.name})`,
      heroId: hero.id,
      lands,
      cards: generateRandomDeck(hero.id, lands),
      ...(activeChestForNew ? { chestId: activeChestForNew } : {}),
    };
    upsertDeck(deck);
    setSelectedDeckId(deck.id);
    flash(`Создана «${deck.name}»`);
  };

  const handleCopyShareLink = async (deck: SavedDeck) => {
    const errs = validateSavedDeck(deck);
    if (errs.length > 0) {
      flash(`Ссылка недоступна: ${errs[0]}`);
      return;
    }
    const url = `${location.origin}/decks?deck=${encodeURIComponent(encodeDeckCode(deck))}`;
    try {
      await navigator.clipboard.writeText(url);
      flash('Ссылка на колоду скопирована');
    } catch {
      flash('Не удалось скопировать ссылку');
    }
  };

  const handleImportSubmit = () => {
    const raw = importCode.trim();
    const maybeParam = (() => {
      try {
        const u = new URL(raw);
        return u.searchParams.get('deck') ?? raw;
      } catch {
        return raw;
      }
    })();
    const res = decodeDeckCode(maybeParam);
    if (!res.ok) {
      soundEngine.playError();
      flash(res.error);
      return;
    }
    const imported: SavedDeck = {
      ...res.deck,
      id: newDeck().id,
      ...(activeChestForNew ? { chestId: activeChestForNew } : {}),
    };
    upsertDeck(imported);
    setSelectedDeckId(imported.id);
    setImportCode('');
    setImportOpen(false);
    flash(`Импортирована колода «${imported.name}»`);
  };

  const handleSaveChest = () => {
    const name = chestName.trim().slice(0, 32);
    if (!name || !chestDialog) return;
    if (chestDialog.kind === 'create') {
      const created = newChest(name);
      upsertChest(created);
      setChestFilter(created.id);
      flash(`Сундук «${name}» создан`);
    } else {
      upsertChest({ ...chestDialog.chest, name });
      flash(`Сундук переименован в «${name}»`);
    }
    setChestDialog(null);
    setChestName('');
  };

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkMove = () => {
    const target = moveTargetChest === 'none' ? null : moveTargetChest;
    let moved = 0;
    for (const id of checkedIds) {
      const deck = profile.decks[id];
      if (!deck || deck.deletedAt || deck.locked) continue;
      upsertDeck({ ...deck, chestId: target });
      moved += 1;
    }
    setCheckedIds(new Set());
    setSelectMode(false);
    flash(`Перемещено колод: ${moved}`);
  };

  const handleBulkDelete = () => {
    let removed = 0;
    for (const id of checkedIds) {
      const deck = profile.decks[id];
      if (!deck || deck.deletedAt || deck.locked) continue;
      deleteDeck(id);
      removed += 1;
    }
    setCheckedIds(new Set());
    setSelectMode(false);
    flash(`Удалено колод: ${removed}`);
  };

  const renderDeckCard = (deck: SavedDeck, readOnly: boolean, extraLabel?: string) => {
    const hero = catalog.getHero(deck.heroId) ?? heroes[0];
    const summary = computeDeckSummary(deck.cards);
    const errs = validateSavedDeck(deck);
    const isActive = selectedId === deck.id;
    const isChecked = checkedIds.has(deck.id);

    return (
      <Panel
        key={deck.id}
        padding="sm"
        className={`flex flex-col gap-2 min-w-0 ${isActive ? 'border-cw-primary' : ''} ${
          isChecked ? 'ring-2 ring-cw-focus' : ''
        }`}
      >
        <div className="flex items-start gap-3 min-w-0">
          {selectMode && !readOnly && (
            <button
              type="button"
              onClick={() => toggleCheck(deck.id)}
              aria-label={`Выбрать колоду ${deck.name}`}
              className="mt-1 shrink-0 text-cw-text-secondary hover:text-cw-text cursor-pointer"
            >
              {isChecked ? (
                <CheckSquare className="h-5 w-5 text-cw-primary" aria-hidden="true" />
              ) : (
                <Square className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          )}

          <CardImage
            src={hero?.image}
            alt={hero?.name ?? deck.heroId}
            quality="thumb"
            className="h-16 w-12 shrink-0 rounded-md border border-cw-border"
          />

          <div className="flex flex-1 flex-col gap-1.5 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-cw-text m-0 truncate">
                  {deck.name}
                </h3>
                <p className="text-xs font-semibold text-cw-text-muted m-0 truncate">
                  {extraLabel ? `${extraLabel} | ${hero?.name ?? ''}` : hero?.name ?? deck.heroId}
                </p>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => upsertDeck({ ...deck, locked: !deck.locked })}
                  aria-label={deck.locked ? 'Разблокировать колоду' : 'Защитить колоду замочком'}
                  title={deck.locked ? 'Защищена от удаления' : 'Защитить замочком'}
                  className="shrink-0 rounded-sm p-1.5 text-cw-text-muted hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
                >
                  {deck.locked ? (
                    <Lock className="h-4 w-4 text-cw-warning" aria-hidden="true" />
                  ) : (
                    <Unlock className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {deck.lands.map((lt, idx) => {
                const art = resolveLandImageUrl(lt, deck.landIds?.[idx]);
                return (
                  <CardImage
                    key={`${deck.id}-land-${idx}`}
                    src={art ?? undefined}
                    alt={lt}
                    quality="thumb"
                    className="h-6 w-9 rounded-sm border border-cw-border"
                  />
                );
              })}
              <span className="text-xs font-bold text-cw-text-secondary cw-tabular ml-1">
                {summary.total} карт
              </span>
              {errs.length > 0 && (
                <span className="text-xs font-bold text-cw-danger">{errs[0]}</span>
              )}
            </div>
          </div>
        </div>

        {/* Exact requested composition + average cost + curve summary line */}
        <p className="m-0 rounded-md bg-cw-surface-input px-2.5 py-1.5 text-[11px] font-bold text-cw-text-secondary cw-tabular leading-snug">
          {summary.line}
        </p>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {isActive ? (
            <span className="inline-flex items-center gap-1 rounded-sm bg-cw-surface-input border border-cw-border-strong px-2.5 py-1.5 text-xs font-bold text-cw-text">
              <Check className="h-3.5 w-3.5 text-cw-success" aria-hidden="true" />
              Активна
            </span>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={errs.length > 0}
              onClick={() => {
                soundEngine.playCardSelect();
                setSelectedDeckId(deck.id);
                flash(`Выбрана колода «${deck.name}»`);
              }}
            >
              Выбрать
            </Button>
          )}

          {!readOnly ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                soundEngine.playButtonClick();
                setEditing(deck);
              }}
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              Изменить
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const copy: SavedDeck = {
                  ...deck,
                  id: newDeck().id,
                  lands: [...deck.lands],
                  cards: [...deck.cards],
                  ...(activeChestForNew ? { chestId: activeChestForNew } : {}),
                };
                upsertDeck(copy);
                setSelectedDeckId(copy.id);
                soundEngine.playDeckSave();
                flash(`Скопирована «${copy.name}»`);
              }}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              В мои
            </Button>
          )}

          <Button variant="ghost" size="sm" onClick={() => setInspectDeck(deck)}>
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Состав
          </Button>

          {!readOnly && (
            <>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Скопировать ссылку"
                onClick={() => void handleCopyShareLink(deck)}
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Дублировать колоду"
                onClick={() => {
                  const copy: SavedDeck = {
                    ...deck,
                    id: newDeck().id,
                    name: `${deck.name} (копия)`,
                    lands: [...deck.lands],
                    cards: [...deck.cards],
                    locked: false,
                  };
                  upsertDeck(copy);
                  flash(`Создана копия «${copy.name}»`);
                }}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              {!deck.locked && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Удалить колоду"
                  onClick={() => {
                    deleteDeck(deck.id);
                    flash(`Колода «${deck.name}» удалена`);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 text-cw-danger" aria-hidden="true" />
                </Button>
              )}
            </>
          )}
        </div>
      </Panel>
    );
  };

  return (
    <main className="h-[100dvh] w-full overflow-hidden flex flex-col px-4 py-3 sm:px-6 sm:py-4">
      <div className="mx-auto flex h-full w-full max-w-[1440px] flex-col gap-3 min-h-0">
        <header className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                soundEngine.playButtonClick();
                onBack();
              }}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Назад
            </Button>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-cw-text m-0 truncate">
              Мои колоды
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                soundEngine.playButtonClick();
                const created = newDeck();
                setEditing(activeChestForNew ? { ...created, chestId: activeChestForNew } : created);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Новая колода
            </Button>
            <Button variant="secondary" size="sm" onClick={handleCreateRandom}>
              <Shuffle className="h-4 w-4" aria-hidden="true" />
              Случайная
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Импорт
            </Button>
          </div>
        </header>

        {notice && (
          <div
            role="status"
            aria-live="polite"
            className="shrink-0 rounded-md border border-cw-border-strong bg-cw-surface-elevated px-3 py-1.5 text-xs font-bold text-cw-text"
          >
            {notice}
          </div>
        )}

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as 'my' | 'official')}
          className="flex flex-col gap-3 flex-1 min-h-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <TabsList>
              <TabsTrigger value="my">Мои ({decks.length})</TabsTrigger>
              <TabsTrigger value="official">Официальные ({OFFICIAL_SAVED_DECKS.length})</TabsTrigger>
            </TabsList>

            {tab === 'my' && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant={selectMode ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => {
                    setSelectMode((v) => !v);
                    setCheckedIds(new Set());
                  }}
                >
                  {selectMode ? 'Готово' : 'Выбрать несколько'}
                </Button>
                {selectMode && checkedIds.size > 0 && (
                  <>
                    <select
                      aria-label="Целевой сундук"
                      value={moveTargetChest}
                      onChange={(e) => setMoveTargetChest(e.target.value)}
                      className="h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2 text-xs font-bold text-cw-text"
                    >
                      <option value="none">Без сундука</option>
                      {chests.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <Button variant="secondary" size="sm" onClick={handleBulkMove}>
                      Перенести ({checkedIds.size})
                    </Button>
                    <Button variant="danger" size="sm" onClick={handleBulkDelete}>
                      Удалить
                    </Button>
                  </>
                )}
              </div>
            )}

            {tab === 'official' && (
              <div className="flex items-center gap-1">
                <Button
                  variant={officialScope === 'all' ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setOfficialScope('all')}
                >
                  Все наборы
                </Button>
                <Button
                  variant={officialScope === 'five' ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setOfficialScope('five')}
                >
                  Базовые 5
                </Button>
              </div>
            )}
          </div>

          <TabsContent value="my" className="min-h-0 flex-1 flex flex-col lg:grid lg:grid-cols-[240px_minmax(0,1fr)] gap-4">
            {/* Chests sidebar (horizontal scrollable bar on mobile, vertical rail on desktop) */}
            <Panel padding="sm" className="flex lg:flex-col gap-2 shrink-0 overflow-x-auto lg:overflow-x-hidden lg:overflow-y-auto cw-scroll">
              <div className="hidden lg:flex items-center justify-between gap-2 px-1 pb-1">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-cw-text-muted">
                  <Package className="h-4 w-4" aria-hidden="true" />
                  Сундуки
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Новый сундук"
                  onClick={() => {
                    setChestName('');
                    setChestDialog({ kind: 'create' });
                  }}
                >
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>

              <button
                type="button"
                onClick={() => setChestFilter('all')}
                className={`flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap ${
                  effectiveFilter === 'all'
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                <span>Все колоды</span>
                <span className="cw-tabular">{decks.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setChestFilter('none')}
                className={`flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap ${
                  effectiveFilter === 'none'
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                <span>Без сундука</span>
                <span className="cw-tabular">{chestCounts.unassigned}</span>
              </button>

              {chests.map((chest) => {
                const count = chestCounts.byId.get(chest.id) ?? 0;
                const active = effectiveFilter === chest.id;
                return (
                  <div
                    key={chest.id}
                    className={`flex shrink-0 items-center justify-between gap-1 rounded-md px-2 py-1.5 ${
                      active ? 'bg-cw-primary text-cw-on-primary' : 'bg-cw-surface-input text-cw-text-secondary'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setChestFilter(chest.id)}
                      className="flex flex-1 items-center justify-between gap-2 text-left text-xs font-bold cursor-pointer min-w-0 whitespace-nowrap"
                    >
                      <span className="truncate max-w-[110px]">{chest.name}</span>
                      <span className="cw-tabular">{count}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={chest.locked ? 'Открыть замок сундука' : 'Закрыть сундук замочком'}
                      onClick={() => upsertChest({ ...chest, locked: !chest.locked })}
                      className="hidden lg:inline-flex p-1 opacity-80 hover:opacity-100 cursor-pointer"
                    >
                      {chest.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                    </button>
                    {!chest.locked && (
                      <button
                        type="button"
                        aria-label="Удалить сундук"
                        onClick={() => deleteChest(chest.id)}
                        className="hidden lg:inline-flex p-1 opacity-80 hover:opacity-100 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setChestName('');
                  setChestDialog({ kind: 'create' });
                }}
                className="lg:hidden shrink-0 inline-flex items-center gap-1 rounded-md border border-dashed border-cw-border px-3 py-2 text-xs font-bold text-cw-text-muted cursor-pointer whitespace-nowrap"
              >
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Сундук
              </button>
            </Panel>

            <div className="cw-scroll flex-1 min-h-0 pr-1">
              {visibleDecks.length === 0 ? (
                <Panel padding="lg" className="text-center text-sm text-cw-text-muted">
                  В этом сундуке пока нет колод. Создайте новую или перенесите существующую.
                </Panel>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3 pb-2">
                  {visibleDecks.map((d) => renderDeckCard(d, false))}
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="official" className="cw-scroll flex-1 min-h-0 pr-1">
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3 pb-2">
              {officialList.map((d) => {
                const raw = officialDecks.find((o) => o.id === d.id);
                return renderDeckCard(d, true, raw?.setName);
              })}
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* Import code dialog */}
      <Dialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title="Импорт колоды по коду или ссылке"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setImportOpen(false)}>
              Отмена
            </Button>
            <Button variant="primary" size="sm" onClick={handleImportSubmit} disabled={!importCode.trim()}>
              Импортировать
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-2">
          <span className="text-xs font-bold text-cw-text-muted">Вставьте код колоды или ссылку</span>
          <Input
            value={importCode}
            onChange={(e) => setImportCode(e.target.value)}
            placeholder="https://.../decks?deck=..."
          />
        </label>
      </Dialog>

      {/* Create / Rename Chest dialog */}
      <Dialog
        open={Boolean(chestDialog)}
        onOpenChange={(open) => {
          if (!open) setChestDialog(null);
        }}
        title={chestDialog?.kind === 'rename' ? 'Переименовать сундук' : 'Новый сундук'}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setChestDialog(null)}>
              Отмена
            </Button>
            <Button variant="primary" size="sm" onClick={handleSaveChest} disabled={!chestName.trim()}>
              Сохранить
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-2">
          <span className="text-xs font-bold text-cw-text-muted">Название сундука</span>
          <Input
            maxLength={32}
            value={chestName}
            onChange={(e) => setChestName(e.target.value)}
            placeholder="Например: Турнирные"
          />
        </label>
      </Dialog>

      {/* Deck Composition modal */}
      <Dialog
        open={Boolean(inspectDeck)}
        onOpenChange={(open) => {
          if (!open) setInspectDeck(null);
        }}
        title={inspectDeck?.name ?? 'Состав колоды'}
        description={inspectDeck ? computeDeckSummary(inspectDeck.cards).line : undefined}
        className="w-[min(94vw,860px)]"
      >
        {inspectDeck && (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
            {[...new Set(inspectDeck.cards)].map((cardId) => {
              const card = catalog.getCard(cardId);
              const qty = inspectDeck.cards.filter((x) => x === cardId).length;
              return (
                <button
                  key={cardId}
                  type="button"
                  onClick={() => setInspectedCard({ cardId })}
                  className="relative rounded-md overflow-hidden border border-cw-border bg-cw-surface-input cursor-pointer hover:border-cw-focus transition-colors"
                >
                  <CardImage
                    src={card?.image}
                    alt={card?.name ?? cardId}
                    quality="thumb"
                    className="w-full aspect-[63/89]"
                  />
                  <span className="absolute bottom-1 right-1 rounded-sm bg-cw-surface/90 px-1.5 py-0.5 text-[11px] font-bold text-cw-text cw-tabular">
                    ×{qty}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Dialog>

      <CardDetailDialog target={inspectedCard} onClose={() => setInspectedCard(null)} />
    </main>
  );
}
