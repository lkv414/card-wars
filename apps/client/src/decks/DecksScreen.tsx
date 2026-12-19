import { useCallback, useEffect, useRef, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import {
  OFFICIAL_SAVED_DECKS,
  decodeDeckCode,
  encodeDeckCode,
  generateRandomDeck,
  getSelectedDeckId,
  heroName,
  isOfficialDeckId,
  loadDecks,
  newDeck,
  officialPresetToSavedDeck,
  saveDecks,
  setSelectedDeckId,
  validateSavedDeck,
  type SavedDeck,
} from '../decks';
import { OFFICIAL_SETS, heroes, officialDecks } from '@card-wars/content';
import { PLAYABLE_LAND_TYPES } from './landImages';
import { DeckEditor, clearEditorDraft, countUnplayableCards, loadEditorDraft } from './DeckEditor';
import { DeckPreview } from './DeckPreview';
import { soundEngine } from '../sound/SoundEngine';
import { CwDialog } from '../components/CwDialog';
import { IconArrowLeft, IconCheck } from '../components/Icons';

export function DecksScreen({ onBack }: { onBack: () => void }) {
  const [decks, setDecks] = useState<SavedDeck[]>(() => loadDecks());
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

  const persist = (next: SavedDeck[]) => {
    setDecks(next);
    saveDecks(next);
  };

  const saveDeck = (deck: SavedDeck) => {
    const exists = decks.some((d) => d.id === deck.id);
    persist(exists ? decks.map((d) => (d.id === deck.id ? deck : d)) : [...decks, deck]);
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
    setEditing(newDeck());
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
    };
    persist([...decks, deck]);
    setSelectedId(deck.id);
    setSelectedDeckId(deck.id);
    showSuccess(`Создана колода «${deck.name}»`);
  };

  const duplicateDeck = (deck: SavedDeck) => {
    soundEngine.playButtonClick();
    const copy: SavedDeck = {
      ...deck,
      id: `deck-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: `${deck.name} (копия)`,
      lands: [...deck.lands],
      ...(deck.landIds ? { landIds: [...deck.landIds] } : {}),
      cards: [...deck.cards],
    };
    persist([...decks, copy]);
    showSuccess(`Создана копия «${copy.name}»`);
  };

  const copyOfficialToMyDecks = (deck: SavedDeck) => {
    soundEngine.playDeckSave();
    const copy: SavedDeck = {
      ...deck,
      id: newDeck().id,
      name: deck.name,
      lands: [...deck.lands],
      cards: [...deck.cards],
    };
    persist([...decks, copy]);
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

  const confirmDelete = () => {
    if (!deletingDeck) return;
    soundEngine.playCardDiscard();
    const next = decks.filter((d) => d.id !== deletingDeck.id);
    persist(next);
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
    persist([...decks, result.deck]);
    setSelectedId(result.deck.id);
    setSelectedDeckId(result.deck.id);
    setImportCode('');
    soundEngine.playDeckSave();
    showSuccess(`Импортирована колода «${result.deck.name}»`);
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

  return (
    <main className="decks-page ui-v2">
      <header className="decks-header">
        <button type="button" className="cw-btn-3d btn-dark btn-sm" onClick={onBack}>
          <IconArrowLeft size={15} /> В меню
        </button>
        <div className="decks-title">
          <h1 className="cw-ink-title">Колоды</h1>
        </div>
        <div className="decks-header-actions">
          <button type="button" className="cw-btn-3d btn-purple btn-sm" onClick={createRandomDeck}>
            + Случайная колода
          </button>
          <button type="button" className="cw-btn-3d btn-green btn-sm" onClick={createDeck}>
            + Создать колоду
          </button>
        </div>
      </header>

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
          Мои колоды ({decks.length})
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
          }}
        >
          Официальные наборы ({OFFICIAL_SAVED_DECKS.length})
        </button>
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
        <>
          <section className="decks-import-bar cw-paper-box" aria-label="Импорт колоды по коду">
            <h2 className="cw-ink-title">Импорт по коду</h2>
            <div className="join-row">
              <input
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
            </div>
          </section>

          {decks.length === 0 ? (
            <div className="decks-empty cw-felt-box">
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
            </div>
          ) : (
            <div className="decks-grid">
              {decks.map((deck) => {
                const active = selectedId === deck.id;
                const isComplete = deck.cards.length >= CONFIG.deckSize;
                return (
                  <article key={deck.id} className={`deck-card cw-paper-box ${active ? 'active' : ''}`}>
                    <div className="deck-card-top">
                      <h3 className="deck-name cw-ink-title">{deck.name}</h3>
                      <span className="deck-hero-label">{heroName(deck.heroId)}</span>
                    </div>
                    <DeckPreview deck={deck} compact />
                    <div className="deck-actions">
                      <button
                        type="button"
                        className={`cw-btn-3d ${active ? 'btn-gold' : 'btn-green'} btn-sm`}
                        onClick={() => makeActive(deck)}
                        disabled={active || !isComplete}
                      >
                        {active ? <><IconCheck size={14} /> Выбрана</> : !isComplete ? `${deck.cards.length}/${CONFIG.deckSize}` : 'Выбрать'}
                      </button>
                      <button type="button" className="cw-btn-3d btn-blue btn-sm" onClick={() => setEditing(deck)}>
                        Открыть
                      </button>
                      <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={() => duplicateDeck(deck)}>
                        Копия
                      </button>
                      <button type="button" className="cw-btn-3d btn-purple btn-sm" onClick={() => void copyCode(deck)}>
                        Код
                      </button>
                      <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={() => void copyShareLink(deck)}>
                        Ссылка
                      </button>
                      <button type="button" className="cw-btn-3d btn-red btn-sm" onClick={() => setDeletingDeck(deck)}>
                        Удалить
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <section className="official-decks-panel" aria-label="Официальные наборы">
          <div className="official-scope-bar" role="group" aria-label="Фильтр официальных наборов">
            <button
              type="button"
              className={`cw-pill ${officialScope === 'all' ? 'is-on' : ''}`}
              aria-pressed={officialScope === 'all'}
              onClick={() => setOfficialScope('all')}
            >
              Все наборы (8)
            </button>
            <button
              type="button"
              className={`cw-pill ${officialScope === 'five' ? 'is-on' : ''}`}
              aria-pressed={officialScope === 'five'}
              onClick={() => setOfficialScope('five')}
            >
              5 классических наборов
            </button>
          </div>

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
                      <DeckPreview deck={savedDeck} compact />
                      <div className="deck-actions">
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
                          className="cw-btn-3d btn-blue btn-sm"
                          onClick={() => copyOfficialToMyDecks(savedDeck)}
                        >
                          В мои колоды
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
      )}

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
    </main>
  );
}
