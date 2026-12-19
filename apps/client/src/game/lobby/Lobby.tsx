import { useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG, type LobbyMode, type LobbySlot } from '@card-wars/protocol';
import {
  OFFICIAL_SAVED_DECKS,
  generateRandomDeck,
  getHero,
  getSelectedDeckId,
  heroName,
  isOfficialDeckId,
  loadDecks,
  newDeck,
  saveDecks,
  setSelectedDeckId,
  toLobbyDeck,
  validateSavedDeck,
  type SavedDeck,
} from '../../decks';
import { LAND_META, PLAYABLE_LAND_TYPES } from '../../decks/landImages';
import { heroes, officialDecks } from '@card-wars/content';
import { DeckEditor, clearEditorDraft, countUnplayableCards, loadEditorDraft } from '../../decks/DeckEditor';
import { DeckPreview } from '../../decks/DeckPreview';
import { sendLobbyCommand, useGame } from '../../store';
import { soundEngine } from '../../sound/SoundEngine';
import { CwDialog } from '../../components/CwDialog';
import {
  IconArrowLeft,
  IconBot,
  IconCheck,
  IconClose,
  IconCopy,
  IconCrown,
  IconEye,
  IconShield,
  IconSwap,
  IconSword,
  IconUsers,
} from '../../components/Icons';

const LOBBY_EDITOR_DRAFT_KEY = 'cw-lobby-editor-draft';

/** Лобби (docs/UI.md «Лобби»): код, колода, игроки, настройки хоста, боты. */
export function Lobby({ code }: { code: string }) {
  const lobby = useGame((s) => s.lobby);
  const you = useGame((s) => s.you);
  const view = useGame((s) => s.view);
  const error = useGame((s) => s.error);
  const [decks, setDecks] = useState<SavedDeck[]>(() => loadDecks());
  const [selectedId, setSelectedId] = useState<string | null>(() => getSelectedDeckId());
  const [editing, setEditing] = useState<SavedDeck | null>(() => loadEditorDraft(LOBBY_EDITOR_DRAFT_KEY));
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);
  const [previewSeat, setPreviewSeat] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const saveNoticeTimerRef = useRef<number | null>(null);
  const sent = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (saveNoticeTimerRef.current !== null) window.clearTimeout(saveNoticeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (error) soundEngine.playError();
  }, [error]);

  const validDecks = useMemo(() => decks.filter((deck) => validateSavedDeck(deck).length === 0), [decks]);
  const allSelectableDecks = useMemo(
    () => [...validDecks, ...OFFICIAL_SAVED_DECKS],
    [validDecks],
  );
  const officialSetNameById = useMemo(
    () => new Map(officialDecks.map((d) => [d.id, d.setName])),
    [],
  );
  const selected =
    allSelectableDecks.find((deck) => deck.id === selectedId) ?? validDecks[0] ?? null;
  const quickBotAdded = useRef(false);

  useEffect(() => {
    if (!lobby || !you || lobby.started || quickBotAdded.current) return;
    if (lobby.host !== you.playerId) return;
    if (!new URLSearchParams(location.search).has('quickbot')) return;
    const occupied = lobby.slots.filter(Boolean).length;
    if (occupied === 1) {
      quickBotAdded.current = true;
      sendLobbyCommand({ type: 'add_bot' });
    }
  }, [lobby, you]);

  useEffect(() => {
    if (!you || !selected || !lobby || lobby.started) return;
    const signature = `${you.playerId}:${selected.id}:${JSON.stringify(selected.cards)}:${selected.lands.join(',')}:${selected.landIds?.join(',') ?? ''}`;
    if (sent.current === signature) return;
    sent.current = signature;
    sendLobbyCommand({ type: 'set_deck', deck: toLobbyDeck(selected) });
  }, [you, selected, lobby]);

  if (!lobby || !you) {
    return (
      <main className="main-menu ui-v2">
        <div className="main-menu-content">
          <div className="main-menu-panel cw-felt-box">
            <h1>{error ? 'Не удалось войти' : 'Подключение…'}</h1>
            <p className={error ? 'lobby-error' : 'main-menu-subtitle'}>
              {error?.message ?? 'Подключаемся к лобби'}
            </p>
            {error && (
              <button type="button" className="cw-btn-3d btn-dark btn-lg" onClick={() => (location.href = '/')}>
                В меню
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }
  if (view) return null;
  if (lobby.started) {
    return (
      <main className="main-menu ui-v2">
        <div className="main-menu-content">
          <div className="main-menu-panel cw-felt-box">
            <h1>Матч начинается…</h1>
          </div>
        </div>
      </main>
    );
  }

  const occupied = lobby.slots.filter((slot): slot is LobbySlot => slot !== null);
  const isHost = lobby.host === you.playerId;
  const meSlot = lobby.slots.find((slot) => slot?.id === you.playerId) ?? null;
  const allReady = occupied.length > 0 && occupied.every((slot) => slot.ready);
  const enoughPlayers = occupied.length >= lobby.minPlayers;
  const teamsReady = lobby.mode.kind !== 'teams' || occupied.length === CONFIG.teamSize * 2;
  const allConnected = occupied.every((slot) => slot.isBot || slot.connected);
  const canStart = isHost && allReady && enoughPlayers && teamsReady && allConnected;

  const setMode = (value: string) => {
    soundEngine.playButtonClick();
    const mode: LobbyMode =
      value === 'ffa'
        ? { kind: 'ffa' }
        : { kind: 'teams', variant: value === 'teams:wall' ? 'wall' : 'neighbors' };
    sendLobbyCommand({ type: 'set_mode', mode });
  };

  const modeValue = lobby.mode.kind === 'teams' ? `teams:${lobby.mode.variant}` : 'ffa';
  const modeLabel =
    lobby.mode.kind === 'teams'
      ? lobby.mode.variant === 'wall'
        ? '2 на 2 — стенка на стенку'
        : '2 на 2 — соседи'
      : 'каждый сам за себя';

  const chooseDeck = (id: string) => {
    soundEngine.playCardDraw();
    setSelectedId(id);
    setSelectedDeckId(id);
  };

  const saveEdited = (deck: SavedDeck) => {
    const next = decks.some((d) => d.id === deck.id)
      ? decks.map((d) => (d.id === deck.id ? deck : d))
      : [...decks, deck];
    setDecks(next);
    saveDecks(next);
    chooseDeck(deck.id);
    clearEditorDraft(LOBBY_EDITOR_DRAFT_KEY);
    setEditing(null);
    const unplayableCount = countUnplayableCards(deck.cards, deck.lands);
    if (saveNoticeTimerRef.current !== null) {
      window.clearTimeout(saveNoticeTimerRef.current);
      saveNoticeTimerRef.current = null;
    }
    if (unplayableCount > 0) {
      setSaveNotice(`Колода «${deck.name}» сохранена · Нет подходящей земли для ${unplayableCount} карт`);
      saveNoticeTimerRef.current = window.setTimeout(() => {
        setSaveNotice(null);
        saveNoticeTimerRef.current = null;
      }, 2200);
    } else {
      setSaveNotice(null);
    }
  };

  const move = (playerId: string, seat: number) => {
    if (seat < 0 || seat >= CONFIG.maxPlayers) return;
    soundEngine.playCardPlay();
    sendLobbyCommand({ type: 'move_player', player: playerId, seat });
  };

  if (editing) {
    return (
      <DeckEditor
        deck={editing}
        storageKey={LOBBY_EDITOR_DRAFT_KEY}
        onSave={saveEdited}
        onClose={() => {
          clearEditorDraft(LOBBY_EDITOR_DRAFT_KEY);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <main className="lobby-room ui-v2">
      <div className="lobby-shell">
        <div className="lobby-topbar">
          <button
            type="button"
            className="cw-btn-3d btn-dark lobby-topbar-pill"
            onClick={() => {
              sendLobbyCommand({ type: 'leave' });
              location.href = '/';
            }}
          >
            <IconArrowLeft size={15} /> Выйти из лобби
          </button>

          <span className="lobby-topbar-status cw-felt-box lobby-topbar-pill">
            {occupied.length}/{lobby.maxPlayers} игроков
          </span>

          <div className="lobby-code-pill cw-felt-box lobby-topbar-pill">
            <span className="lobby-code-pill__label">Код:</span>
            <strong className="lobby-code-pill__val">{code}</strong>
            <button
              type="button"
              className="cw-btn-3d btn-gold lobby-code-copy-btn"
              title="Скопировать ссылку"
              aria-label="Скопировать ссылку"
              onClick={() => {
                soundEngine.playButtonClick();
                navigator.clipboard?.writeText(`${location.origin}/play/${code}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            </button>
          </div>
        </div>

        {/* LEFT COLUMN: Mode-Aware Arena */}
        <div className="lobby-main-col">
          {error && <div className="lobby-error">{error.message}</div>}
          {saveNotice && (
            <div className="lobby-save-notice" role="status" aria-live="polite">
              {saveNotice}
            </div>
          )}

          <section
            className={`lobby-arena cw-felt-box lobby-arena--${
              lobby.mode.kind === 'teams' ? lobby.mode.variant : 'ffa'
            }`}
            aria-label="Рассадка игроков"
          >
            {/* Center battle map explaining who fights whom */}
            <div className="lobby-battle-map cw-paper-box">
              {lobby.mode.kind === 'ffa' ? (
                <>
                  <span className="lobby-battle-map__badge"><IconSword size={14} /> Каждый сам за себя</span>
                  <p className="lobby-battle-map__desc">
                    {occupied.length <= 2
                      ? 'Дуэль 1 на 1: игроки стоят лицом друг к другу'
                      : 'Угловые места: левое крыло бьёт соседа слева, правое бьёт соседа справа'}
                  </p>
                </>
              ) : lobby.mode.variant === 'neighbors' ? (
                <>
                  <span className="lobby-battle-map__badge"><IconUsers size={14} /> 2 на 2: Соседи</span>
                  <p className="lobby-battle-map__desc">
                    Союзник сидит <strong>напротив</strong> (#1 ↔ #3 и #2 ↔ #4), противники слева и справа
                  </p>
                </>
              ) : (
                <>
                  <span className="lobby-battle-map__badge"><IconShield size={14} /> 2 на 2: Стенка на стенку</span>
                  <p className="lobby-battle-map__desc">
                    Союзник <strong>рядом</strong> (#1 + #2 снизу против #3 + #4 сверху): общий ряд из 8 зон
                  </p>
                </>
              )}
            </div>

            <ul
              className={`lobby-players__list lobby-players__list--${
                lobby.mode.kind === 'teams' ? lobby.mode.variant : 'ffa'
              }`}
            >
              {lobby.slots.map((slot, seat) => {
                const isMe = slot?.id === you.playerId;
                const isSeatSelected = selectedSeat === seat;
                const hero = slot?.deck ? getHero(slot.deck.heroId) : null;
                const teamTag =
                  lobby.mode.kind === 'teams'
                    ? lobby.mode.variant === 'wall'
                      ? seat < 2
                        ? 'A'
                        : 'B'
                      : seat % 2 === 0
                        ? 'A'
                        : 'B'
                    : null;

                return (
                  <li
                    key={`${seat}-${slot?.id ?? 'empty'}`}
                    className={`lobby-player lobby-seat-${seat} ${slot ? '' : 'lobby-player--empty'} ${
                      isMe ? 'lobby-player--me' : ''
                    } ${teamTag ? `lobby-player--team-${teamTag}` : ''} ${
                      isSeatSelected ? 'is-selected-seat' : ''
                    }`}
                    draggable={isHost && Boolean(slot)}
                    onDragStart={(e) => {
                      if ((e.target as HTMLElement).closest('select, button, input')) {
                        e.preventDefault();
                        return;
                      }
                      setPreviewSeat(null);
                      if (slot) e.dataTransfer.setData('text/plain', slot.id);
                    }}
                    onDragOver={(e) => {
                      if (isHost) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      if (!isHost) return;
                      e.preventDefault();
                      const playerId = e.dataTransfer.getData('text/plain');
                      if (playerId) move(playerId, seat);
                    }}
                  >
                    <div className="lobby-player-head">
                      <div className="lobby-seat-badge" title={`Место за столом №${seat + 1}`}>
                        #{seat + 1}
                      </div>
                      {teamTag && (
                        <span className={`lobby-team-pill lobby-team-pill--${teamTag}`}>
                          Команда {teamTag}
                        </span>
                      )}
                      <span className={`lobby-seal-stamp ${slot ? (slot.ready ? 'is-ready' : 'is-waiting') : 'is-empty'}`}>
                        {slot ? (slot.ready ? <><IconCheck size={12} /> Готов</> : 'Ждёт') : 'Свободно'}
                      </span>
                    </div>

                    <div className="lobby-player-main">
                      <div className="lobby-player__avatar">
                        {hero?.image ? (
                          <img src={hero.image} alt={hero.name} className="lobby-hero-avatar-img" />
                        ) : (
                          <div className={`lobby-hero-avatar-fallback ${slot ? 'is-occupied' : 'is-empty'}`}>
                            {slot ? (slot.isBot ? <IconBot size={20} /> : <IconSword size={20} />) : <IconUsers size={20} />}
                          </div>
                        )}
                      </div>

                      <div className="lobby-player__info">
                        <div className="lobby-player__name">
                          {slot?.id === lobby.host && (
                            <span className="host-mark" title="Хост">
                              <IconCrown size={14} />
                            </span>
                          )}
                          <span>{slot?.nickname ?? 'Свободное место'}</span>
                          {isMe && <span className="you-mark">(вы)</span>}
                          {slot?.isBot && <span className="bot-mark">бот</span>}
                          {slot && !slot.connected && !slot.isBot && (
                            <span className="offline-mark">офлайн</span>
                          )}
                        </div>
                        {slot?.deck ? (
                          <button
                            type="button"
                            className="lobby-player__deck ok clickable"
                            onClick={(e) => {
                              e.stopPropagation();
                              soundEngine.playCardDraw();
                              setPreviewSeat((cur) => (cur === seat ? null : seat));
                            }}
                            title="Нажмите для просмотра колоды"
                          >
                            {heroName(slot.deck.heroId)} · {slot.deck.cards.length} карт <IconEye size={13} />
                          </button>
                        ) : (
                          <div className="lobby-player__deck">
                            {slot ? 'колода скрыта' : 'Перетащите игрока сюда'}
                          </div>
                        )}
                      </div>
                    </div>

                    {isMe && (
                      <div
                        className="lobby-my-deck-bar"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="lobby-my-deck-bar__row">
                          <select
                            aria-label="Выбор колоды"
                            value={selected?.id ?? ''}
                            onChange={(e) => {
                              if (e.target.value) chooseDeck(e.target.value);
                            }}
                          >
                            {!selected && (
                              <option value="">Временная колода комнаты…</option>
                            )}
                            {validDecks.length > 0 && (
                              <optgroup label="Мои колоды">
                                {validDecks.map((deck) => (
                                  <option key={deck.id} value={deck.id}>
                                    {deck.name} · {heroName(deck.heroId)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label={`Официальные наборы (${OFFICIAL_SAVED_DECKS.length})`}>
                              {OFFICIAL_SAVED_DECKS.map((deck) => (
                                <option key={deck.id} value={deck.id}>
                                  {deck.name} · {officialSetNameById.get(deck.id) ?? heroName(deck.heroId)}
                                </option>
                              ))}
                            </optgroup>
                          </select>
                          {selected ? (
                            <button
                              type="button"
                              className="cw-btn-3d btn-blue btn-sm"
                              onClick={() => {
                                if (isOfficialDeckId(selected.id)) {
                                  setEditing({
                                    ...selected,
                                    id: newDeck().id,
                                    name: `${selected.name} (изм.)`,
                                    lands: [...selected.lands],
                                    cards: [...selected.cards],
                                  });
                                } else {
                                  setEditing(selected);
                                }
                              }}
                            >
                              Изменить
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="cw-btn-3d btn-purple btn-sm"
                                onClick={() => {
                                  soundEngine.playCardDraw();
                                  const rndHero = heroes[Math.floor(Math.random() * heroes.length)]?.id ?? '';
                                  const rndLand = PLAYABLE_LAND_TYPES[Math.floor(Math.random() * PLAYABLE_LAND_TYPES.length)]!;
                                  const lands = [rndLand, rndLand, rndLand, rndLand];
                                  sendLobbyCommand({
                                    type: 'set_deck',
                                    deck: {
                                      heroId: rndHero,
                                      lands,
                                      cards: generateRandomDeck(rndHero, lands),
                                    },
                                  });
                                }}
                                title="Собрать случайную временную колоду для этого матча"
                              >
                                Случайная
                              </button>
                              <button
                                type="button"
                                className="cw-btn-3d btn-green btn-sm"
                                onClick={() => setEditing(newDeck())}
                              >
                                Собрать
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    {isHost && slot && (
                      <div className="lobby-row-actions">
                        {slot.id !== you.playerId &&
                          (slot.isBot ? (
                            <>
                              <select
                                aria-label={`Колода для ${slot.nickname}`}
                                className="lobby-bot-deck-select"
                                value=""
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (!val) return;
                                  soundEngine.playCardSelect();
                                  const custom = allSelectableDecks.find((d) => d.id === val);
                                  if (custom) {
                                    sendLobbyCommand({ type: 'set_bot_deck', player: slot.id, deck: toLobbyDeck(custom) });
                                    return;
                                  }
                                  const lt = val as (typeof PLAYABLE_LAND_TYPES)[number];
                                  const heroId = slot.deck?.heroId ?? heroes[0]?.id ?? '';
                                  const lands = [lt, lt, lt, lt];
                                  sendLobbyCommand({
                                    type: 'set_bot_deck',
                                    player: slot.id,
                                    deck: { heroId, lands, cards: generateRandomDeck(heroId, lands) },
                                  });
                                }}
                              >
                                <option value="">
                                  {slot.deck?.lands[0]
                                    ? `Тема: ${LAND_META[slot.deck.lands[0] as keyof typeof LAND_META]?.shortLabel ?? slot.deck.lands[0]}`
                                    : 'Тема бота…'}
                                </option>
                                {PLAYABLE_LAND_TYPES.map((lt) => (
                                  <option key={lt} value={lt}>{LAND_META[lt].shortLabel}</option>
                                ))}
                                {validDecks.length > 0 && (
                                  <optgroup label="Мои колоды">
                                    {validDecks.map((d) => (
                                      <option key={d.id} value={d.id}>{d.name}</option>
                                    ))}
                                  </optgroup>
                                )}
                                <optgroup label="Официальные наборы">
                                  {OFFICIAL_SAVED_DECKS.map((d) => (
                                    <option key={d.id} value={d.id}>
                                      {d.name} · {officialSetNameById.get(d.id) ?? heroName(d.heroId)}
                                    </option>
                                  ))}
                                </optgroup>
                              </select>
                              <button
                                type="button"
                                className="cw-btn-3d btn-red btn-sm"
                                onClick={() => {
                                  soundEngine.playButtonClick();
                                  sendLobbyCommand({ type: 'remove_bot', player: slot.id });
                                }}
                              >
                                Убрать
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="cw-btn-3d btn-red btn-sm"
                                onClick={() => {
                                  soundEngine.playButtonClick();
                                  sendLobbyCommand({ type: 'kick', player: slot.id });
                                }}
                              >
                                Кикнуть
                              </button>
                              {slot.connected && (
                                <button
                                  type="button"
                                  className="cw-btn-3d btn-purple btn-sm"
                                  onClick={() => {
                                    soundEngine.playButtonClick();
                                    sendLobbyCommand({ type: 'transfer_host', player: slot.id });
                                  }}
                                >
                                  Хост
                                </button>
                              )}
                            </>
                          ))}
                        {selectedSeat !== null && selectedSeat !== seat ? (
                          <button
                            type="button"
                            className="cw-btn-3d btn-orange btn-sm"
                            onClick={() => {
                              soundEngine.playButtonClick();
                              const source = lobby.slots[selectedSeat];
                              if (source) move(source.id, seat);
                              setSelectedSeat(null);
                            }}
                            title="Поменять местами с выбранным"
                          >
                            <IconSwap size={13} /> Сюда
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={`cw-btn-3d ${isSeatSelected ? 'btn-red' : 'btn-orange'} btn-sm`}
                            onClick={() => {
                              soundEngine.playButtonClick();
                              setSelectedSeat((cur) => (cur === seat ? null : seat));
                            }}
                            title="Выбрать игрока для пересадки"
                            aria-label="Выбрать для пересадки"
                          >
                            {isSeatSelected ? <><IconClose size={13} /> Отмена</> : <><IconSwap size={13} /> Пересадить</>}
                          </button>
                        )}
                      </div>
                    )}

                    {isHost && !slot && selectedSeat !== null && (
                      <button
                        type="button"
                        className="cw-btn-3d btn-orange btn-sm"
                        onClick={() => {
                          soundEngine.playButtonClick();
                          const source = lobby.slots[selectedSeat];
                          if (source) move(source.id, seat);
                          setSelectedSeat(null);
                        }}
                      >
                        <IconSwap size={13} /> Пересадить сюда
                      </button>
                    )}

                    {isHost && !slot && selectedSeat === null && (
                      <button
                        type="button"
                        className="cw-btn-3d btn-blue btn-sm"
                        onClick={() => {
                          soundEngine.playButtonClick();
                          sendLobbyCommand({ type: 'add_bot' });
                        }}
                      >
                        + Бот
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {/* RIGHT SIDEBAR: Settings & Match Launch */}
        <aside className="lobby-sidebar cw-felt-box">
          <div className="lobby-sidebar-head">
            <h1 className="cw-ink-title">Лобби (комната {code})</h1>
          </div>

          {isHost ? (
            <section className="lobby-settings cw-paper-box">
              <h2 className="cw-ink-title">Настройки матча</h2>
              <label className="field">
                <span className="field-label">Режим</span>
                <select value={modeValue} onChange={(e) => setMode(e.target.value)}>
                  <option value="ffa">Каждый сам за себя (от 2 до 4)</option>
                  <option value="teams:neighbors">2 на 2: соседи</option>
                  <option value="teams:wall">2 на 2: стенка на стенку</option>
                </select>
              </label>
              <label className="filter-check">
                <input
                  type="checkbox"
                  checked={lobby.hidden}
                  onChange={(e) => {
                    soundEngine.playButtonClick();
                    sendLobbyCommand({ type: 'set_hidden', hidden: e.target.checked });
                  }}
                />
                Скрывать составы игроков
              </label>
              <label className="lobby-mode-field">
                <span>Размещение на землях</span>
                <select
                  className="cw-select"
                  value={lobby.anyLand ? 'free' : 'rules'}
                  onChange={(e) => {
                    soundEngine.playButtonClick();
                    sendLobbyCommand({ type: 'set_any_land', anyLand: e.target.value === 'free' });
                  }}
                >
                  <option value="rules">По правилам (земли по стоимости)</option>
                  <option value="free">Свободное размещение (любые земли)</option>
                </select>
              </label>
              <label className="lobby-mode-field">
                <span>Правила сброса и разморозки</span>
                <select
                  className="cw-select"
                  value={lobby.simplifiedDiscard ? 'simplified' : 'rules'}
                  onChange={(e) => {
                    soundEngine.playButtonClick();
                    sendLobbyCommand({
                      type: 'set_simplified_discard',
                      simplifiedDiscard: e.target.value === 'simplified',
                    });
                  }}
                >
                  <option value="rules">Сброс по правилам (как в оригинале)</option>
                  <option value="simplified">Упрощённый сброс (с поля и руки)</option>
                </select>
              </label>
            </section>
          ) : (
            <section className="lobby-settings cw-paper-box">
              <h2 className="cw-ink-title">Параметры матча</h2>
              <p className="lobby-mode-summary">
                <strong>Режим:</strong> {modeLabel}
              </p>
              <p className="lobby-mode-summary">
                <strong>Составы:</strong> {lobby.hidden ? 'скрыты' : 'видны'}
              </p>
              <p className="lobby-mode-summary">
                <strong>Размещение:</strong> {lobby.anyLand ? 'свободное' : 'по правилам'}
              </p>
              <p className="lobby-mode-summary">
                <strong>Сброс:</strong> {lobby.simplifiedDiscard ? 'упрощённый' : 'по правилам'}
              </p>
            </section>
          )}

          <div className="lobby-sidebar-actions">
            <button
              type="button"
              className={`cw-btn-3d ${meSlot?.ready ? 'btn-green done' : 'btn-orange'} btn-lg btn-block`}
              disabled={!meSlot || (!meSlot.deck && validDecks.length === 0)}
              onClick={() => {
                const next = !meSlot?.ready;
                if (next) soundEngine.playGong();
                else soundEngine.playButtonClick();
                sendLobbyCommand({ type: 'ready', ready: next });
              }}
            >
              {meSlot?.ready ? <><IconCheck size={16} /> Вы готовы</> : 'В бой! (Готов)'}
            </button>
            {isHost && (
              <button
                type="button"
                className="cw-btn-3d btn-red btn-lg btn-block"
                disabled={!canStart}
                onClick={() => {
                  soundEngine.playGong();
                  sendLobbyCommand({ type: 'start' });
                }}
              >
                <IconSword size={18} /> Начать матч!
              </button>
            )}
          </div>

          {isHost && !canStart && (
            <p className="lobby-hint">
              {!enoughPlayers
                ? `Нужно минимум ${lobby.minPlayers} игрока`
                : !allConnected
                  ? 'Не все игроки в сети'
                  : !allReady
                    ? 'Все должны быть готовы'
                    : !teamsReady
                      ? `Для 2 на 2 нужно ровно ${CONFIG.teamSize * 2} игрока`
                      : ''}
            </p>
          )}
        </aside>
      </div>

      <CwDialog
        open={previewSeat !== null && Boolean(lobby.slots[previewSeat]?.deck)}
        onClose={() => {
          soundEngine.playModalClose();
          setPreviewSeat(null);
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-lobby-deck-dialog cw-felt-box"
        titleId="cw-lobby-deck-title"
        title={
          previewSeat !== null && lobby.slots[previewSeat]?.deck ? (
            <>
              Колода: {lobby.slots[previewSeat]!.nickname}
              <span className="cw-lobby-deck-sub" style={{ display: 'block', fontSize: 12, fontWeight: 500 }}>
                {heroName(lobby.slots[previewSeat]!.deck!.heroId)} ·{' '}
                {lobby.slots[previewSeat]!.deck!.cards.length} карт (мин. {CONFIG.deckSize})
              </span>
            </>
          ) : undefined
        }
      >
        {previewSeat !== null && lobby.slots[previewSeat]?.deck && (
          <div className="cw-lobby-deck-dialog__body cw-paper-box" data-zoom-bounds>
            <DeckPreview deck={lobby.slots[previewSeat]!.deck!} />
          </div>
        )}
      </CwDialog>
    </main>
  );
}
