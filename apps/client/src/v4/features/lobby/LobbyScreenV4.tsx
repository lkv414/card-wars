import { useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG, type LobbyMode, type LobbySlot } from '@card-wars/protocol';
import { catalog, heroes, type LandType } from '@card-wars/content';
import { ArrowLeft, Bot, Check, Copy, Edit3, Eye, Plus, Swords, Trash2 } from 'lucide-react';
import {
  OFFICIAL_SAVED_DECKS,
  toLobbyDeck,
  validateSavedDeck,
  type SavedDeck,
} from '../../../decks';
import { resolveLandImageUrl } from '../../../decks/landImages';
import { soundEngine } from '../../../sound/SoundEngine';
import { pushToast, useConnectionStore, useProfileStore } from '../../stores';
import { CardDetailDialog, type CardDetailTarget } from '../../shared/components';
import { CardImage } from '../../shared/media';
import { Button, Dialog, Panel, Switch } from '../../shared/ui';
import { computeDeckSummary } from '../decks/deckSummary';
import { DeckEditorV4 } from '../deck-editor/DeckEditorV4';

export interface LobbyScreenV4Props {
  onLeave: () => void;
}

export function LobbyScreenV4({ onLeave }: LobbyScreenV4Props) {
  const mode = useConnectionStore((s) => s.mode);
  const you = useConnectionStore((s) => s.you);
  const lobby = useConnectionStore((s) => s.lobby);
  const error = useConnectionStore((s) => s.error);
  const sendLobbyCommand = useConnectionStore((s) => s.sendLobbyCommand);
  const disconnect = useConnectionStore((s) => s.disconnect);

  const profile = useProfileStore((s) => s.profile);
  const isOnline = useProfileStore((s) => s.isOnline);
  const setSelectedDeckId = useProfileStore((s) => s.setSelectedDeckId);
  const upsertDeck = useProfileStore((s) => s.upsertDeck);

  const [deckPickerOpen, setDeckPickerOpen] = useState(false);
  const [previewSlot, setPreviewSlot] = useState<LobbySlot | null>(null);
  const [inspectedCard, setInspectedCard] = useState<CardDetailTarget | null>(null);
  const [editing, setEditing] = useState<SavedDeck | null>(null);
  const [copied, setCopied] = useState(false);
  const lastDeckSigRef = useRef<string | null>(null);

  const userDecks = useMemo(
    () =>
      Object.values(profile.decks)
        .filter((d) => !d.deletedAt)
        .filter((d) => validateSavedDeck(d).length === 0),
    [profile.decks],
  );
  const allSelectableDecks = useMemo(
    () => [...userDecks, ...OFFICIAL_SAVED_DECKS],
    [userDecks],
  );
  const selectedDeck = useMemo(
    () =>
      allSelectableDecks.find((d) => d.id === profile.selectedDeckId.value) ??
      allSelectableDecks[0] ??
      null,
    [allSelectableDecks, profile.selectedDeckId.value],
  );

  // Keep lobby server/worker synchronized with the player's selected deck
  useEffect(() => {
    if (!you || !lobby || lobby.started || !selectedDeck) return;
    const sig = `${you.playerId}:${selectedDeck.id}:${selectedDeck.cards.length}:${selectedDeck.heroId}:${selectedDeck.lands.join(',')}:${selectedDeck.cards[0] ?? ''}`;
    if (lastDeckSigRef.current === sig) return;
    lastDeckSigRef.current = sig;
    sendLobbyCommand({ type: 'set_deck', deck: toLobbyDeck(selectedDeck) });
  }, [you, lobby, selectedDeck, sendLobbyCommand]);

  if (editing) {
    return (
      <DeckEditorV4
        deck={editing}
        onSave={(saved) => {
          upsertDeck(saved);
          setSelectedDeckId(saved.id);
          lastDeckSigRef.current = null;
          setEditing(null);
          soundEngine.playDeckSave();
        }}
        onClose={() => setEditing(null)}
      />
    );
  }

  if (!lobby || !you) {
    return (
      <main className="h-[100dvh] w-full flex items-center justify-center p-4">
        <Panel padding="lg" className="max-w-md w-full flex flex-col items-center gap-3 text-center">
          <h1 className="font-display text-xl font-bold text-cw-text m-0">
            {error ? 'Не удалось подключиться' : 'Подключение к лобби...'}
          </h1>
          {error && <p className="text-sm text-cw-danger m-0">{error.message}</p>}
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              disconnect();
              onLeave();
            }}
          >
            В главное меню
          </Button>
        </Panel>
      </main>
    );
  }

  const occupied = lobby.slots.filter((s): s is LobbySlot => s !== null);
  const isHost = lobby.host === you.playerId;
  const meSlot = lobby.slots.find((s) => s?.id === you.playerId) ?? null;
  const isOffline = mode === 'offline' || !isOnline;

  const allReady = occupied.length > 0 && occupied.every((s) => s.ready);
  const enoughPlayers = occupied.length >= lobby.minPlayers;
  const teamsReady = lobby.mode.kind !== 'teams' || occupied.length === CONFIG.teamSize * 2;
  const canStart = isHost && (isOffline ? enoughPlayers && teamsReady : allReady && enoughPlayers && teamsReady);

  const startHint = !isHost
    ? 'Ожидаем запуска хостом'
    : !enoughPlayers
      ? 'Нужно минимум 2 игрока (добавьте бота)'
      : !teamsReady
        ? 'Для режима 2×2 нужно ровно 4 игрока'
        : !isOffline && !allReady
          ? 'Не все игроки нажали «Готов»'
          : null;

  const modeValue = lobby.mode.kind === 'teams' ? `teams:${lobby.mode.variant}` : 'ffa';
  const setMode = (value: string) => {
    const next: LobbyMode =
      value === 'ffa'
        ? { kind: 'ffa' }
        : { kind: 'teams', variant: value === 'teams:wall' ? 'wall' : 'neighbors' };
    sendLobbyCommand({ type: 'set_mode', mode: next });
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(lobby.code);
      setCopied(true);
      pushToast(`Код комнаты ${lobby.code} скопирован`, 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast('Не удалось скопировать код', 'error');
    }
  };

  const selectedSummary = selectedDeck ? computeDeckSummary(selectedDeck.cards) : null;
  const selectedHero = selectedDeck ? catalog.getHero(selectedDeck.heroId) ?? heroes[0] : undefined;

  return (
    <main className="h-[100dvh] w-full overflow-hidden flex flex-col px-3 py-3 sm:px-6 sm:py-4">
      <div className="mx-auto flex h-full w-full max-w-[1280px] flex-col gap-3 min-h-0">
        {/* Top bar */}
        <header className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                sendLobbyCommand({ type: 'leave' });
                disconnect();
                onLeave();
              }}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Выйти
            </Button>
            <span className="rounded-sm bg-cw-surface-container border border-cw-border px-3 py-1.5 text-xs font-bold text-cw-text cw-tabular">
              {occupied.length}/{lobby.maxPlayers} игроков
            </span>
          </div>

          <div className="flex items-center gap-2">
            {isOffline ? (
              <span className="rounded-sm bg-cw-surface-container border border-cw-border px-3 py-1.5 text-xs font-bold text-cw-text-secondary">
                Не в сети (игра с ботами)
              </span>
            ) : (
              <div className="flex items-center gap-1.5 rounded-sm bg-cw-surface-container border border-cw-border pl-3 pr-1 py-1">
                <span className="text-xs font-semibold text-cw-text-muted">Код:</span>
                <span className="font-display text-sm font-bold text-cw-text cw-tabular">
                  {lobby.code}
                </span>
                <Button variant="ghost" size="sm" onClick={() => void handleCopyCode()}>
                  {copied ? <Check className="h-3.5 w-3.5 text-cw-success" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Готово' : 'Копия'}
                </Button>
              </div>
            )}
          </div>
        </header>

        {error && (
          <div className="shrink-0 rounded-md border border-cw-danger/50 bg-cw-danger/15 px-3 py-2 text-xs font-bold text-cw-text">
            {error.message}
          </div>
        )}

        {/* Main zero-scroll split */}
        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_360px] gap-4">
          {/* Compact 2x2 Arena seats with deck preview */}
          <div className="cw-scroll grid grid-cols-1 sm:grid-cols-2 auto-rows-min content-start gap-3 min-h-0 flex-1 pr-1">
            {lobby.slots.map((slot, seatIdx) => {
              if (!slot) {
                return (
                  <Panel
                    key={`empty-${seatIdx}`}
                    padding="sm"
                    className="flex min-h-[112px] flex-col items-center justify-center gap-2 border-dashed bg-cw-surface-input/60"
                  >
                    <span className="text-xs font-bold text-cw-text-muted">
                      Место {seatIdx + 1}
                    </span>
                    {isHost && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          soundEngine.playButtonClick();
                          sendLobbyCommand({ type: 'add_bot' });
                        }}
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        Добавить бота
                      </Button>
                    )}
                  </Panel>
                );
              }

              const isMe = slot.id === you.playerId;
              const hideEnemy = lobby.hidden && !isMe;
              const hero = slot.deck && !hideEnemy ? catalog.getHero(slot.deck.heroId) : undefined;
              const deckSummary =
                slot.deck && !hideEnemy ? computeDeckSummary(slot.deck.cards) : null;

              return (
                <Panel
                  key={slot.id}
                  padding="sm"
                  className={`flex flex-col gap-2 min-w-0 ${
                    isMe ? 'border-cw-primary' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <CardImage
                      src={hero?.image}
                      alt={hero?.name ?? slot.nickname}
                      quality="thumb"
                      className="h-16 w-12 shrink-0 rounded-md border border-cw-border"
                      fallback={
                        <div className="text-xs font-bold text-cw-text-muted">
                          {hideEnemy ? '?' : slot.nickname.slice(0, 2)}
                        </div>
                      }
                    />
                    <div className="min-w-0 flex-1 flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-display text-sm font-bold text-cw-text truncate">
                            {slot.nickname}
                          </span>
                          {isMe && (
                            <span className="text-[11px] font-bold text-cw-text-muted shrink-0">(вы)</span>
                          )}
                        </div>
                        <span
                          className={`shrink-0 rounded-sm px-1.5 py-0.5 text-[10px] font-bold ${
                            slot.ready || slot.isBot
                              ? 'bg-cw-success/20 text-cw-success'
                              : 'bg-cw-surface-input text-cw-text-muted'
                          }`}
                        >
                          {slot.ready || slot.isBot ? 'Готов' : 'Ждём'}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 min-w-0">
                        {slot.isBot && (
                          <Bot className="h-3 w-3 shrink-0 text-cw-text-muted" aria-hidden="true" />
                        )}
                        <span className="text-xs font-semibold text-cw-text-secondary truncate">
                          {hideEnemy ? 'Состав скрыт' : hero?.name ?? 'Герой не выбран'}
                        </span>
                      </div>

                      {!hideEnemy && slot.deck && (
                        <div className="flex items-center gap-1 flex-wrap pt-0.5">
                          {slot.deck.lands.map((lt, idx) => {
                            const art = resolveLandImageUrl(lt as LandType, slot.deck?.landIds?.[idx]);
                            return (
                              <CardImage
                                key={`${slot.id}-l-${idx}`}
                                src={art ?? undefined}
                                alt={lt}
                                quality="thumb"
                                className="h-4 w-6 rounded-[3px] border border-cw-border"
                              />
                            );
                          })}
                          <span className="text-[10px] font-bold text-cw-text-muted cw-tabular ml-0.5">
                            {slot.deck.cards.length} карт
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {!hideEnemy && deckSummary && (
                    <p className="m-0 rounded-md bg-cw-surface-input px-2 py-1 text-[11px] font-semibold text-cw-text-secondary cw-tabular leading-snug">
                      {deckSummary.line}
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    {!hideEnemy && slot.deck && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => setPreviewSlot(slot)}
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        Предпросмотр
                      </Button>
                    )}
                    {isHost && slot.isBot && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => sendLobbyCommand({ type: 'remove_bot', player: slot.id })}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-cw-danger" aria-hidden="true" />
                        Убрать
                      </Button>
                    )}
                  </div>
                </Panel>
              );
            })}
          </div>

          {/* Right unified settings & deck panel */}
          <Panel padding="md" className="flex flex-col gap-3 shrink-0 lg:h-full cw-scroll">
            <h2 className="font-display text-base font-bold text-cw-text m-0">Настройки матча</h2>

            {isHost ? (
              <div className="flex flex-col gap-2.5 text-xs font-bold text-cw-text-secondary">
                <label className="flex flex-col gap-1">
                  <span className="text-cw-text-muted">Режим</span>
                  <select
                    value={modeValue}
                    onChange={(e) => setMode(e.target.value)}
                    className="h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2.5 text-xs font-bold text-cw-text"
                  >
                    <option value="ffa">Каждый сам за себя (2–4)</option>
                    <option value="teams:neighbors">2 на 2: соседи</option>
                    <option value="teams:wall">2 на 2: стенка на стенку</option>
                  </select>
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span>Скрывать составы игроков</span>
                  <Switch
                    checked={lobby.hidden}
                    onCheckedChange={(hidden) => sendLobbyCommand({ type: 'set_hidden', hidden })}
                  />
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span>Свободное размещение</span>
                  <Switch
                    checked={lobby.anyLand}
                    onCheckedChange={(anyLand) => sendLobbyCommand({ type: 'set_any_land', anyLand })}
                  />
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span>Упрощённый сброс</span>
                  <Switch
                    checked={lobby.simplifiedDiscard}
                    onCheckedChange={(simplifiedDiscard) =>
                      sendLobbyCommand({ type: 'set_simplified_discard', simplifiedDiscard })
                    }
                  />
                </label>

                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span>Гибель при уроне &gt; ЗАЩ</span>
                  <Switch
                    checked={lobby.lethalExceedsDefense}
                    onCheckedChange={(lethalExceedsDefense) =>
                      sendLobbyCommand({ type: 'set_lethal_rule', lethalExceedsDefense })
                    }
                  />
                </label>
              </div>
            ) : (
              <div className="flex flex-col gap-1 text-xs font-semibold text-cw-text-secondary">
                <span>
                  Режим: {lobby.mode.kind === 'ffa' ? 'Каждый сам за себя' : lobby.mode.variant === 'wall' ? '2×2 стенка' : '2×2 соседи'}
                </span>
                <span>Размещение: {lobby.anyLand ? 'свободное' : 'по правилам'}</span>
                <span>Сброс: {lobby.simplifiedDiscard ? 'упрощённый' : 'по правилам'}</span>
                <span>Гибель: {lobby.lethalExceedsDefense ? 'урон > ЗАЩ' : 'урон ≥ ЗАЩ'}</span>
              </div>
            )}

            {/* Selected Deck box */}
            <div className="flex flex-col gap-2 pt-3 border-t border-cw-border">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-cw-text-muted">Ваша колода</span>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setDeckPickerOpen(true)}>
                    Сменить
                  </Button>
                  {selectedDeck && (
                    <Button variant="ghost" size="sm" onClick={() => setEditing(selectedDeck)}>
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>

              {selectedDeck && (
                <div className="flex items-center gap-2.5 rounded-md bg-cw-surface-input p-2">
                  <CardImage
                    src={selectedHero?.image}
                    alt={selectedHero?.name ?? selectedDeck.heroId}
                    quality="thumb"
                    className="h-14 w-10 shrink-0 rounded-sm"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-cw-text truncate">{selectedDeck.name}</div>
                    {selectedSummary && (
                      <div className="text-[11px] font-semibold text-cw-text-secondary cw-tabular leading-snug mt-0.5">
                        {selectedSummary.line}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-auto flex flex-col gap-2 pt-3 border-t border-cw-border">
              {!isOffline && (
                <Button
                  variant={meSlot?.ready ? 'secondary' : 'primary'}
                  size="md"
                  fullWidth
                  onClick={() => {
                    soundEngine.playButtonClick();
                    sendLobbyCommand({ type: 'ready', ready: !meSlot?.ready });
                  }}
                >
                  {meSlot?.ready ? 'Отменить готовность' : 'Готов'}
                </Button>
              )}

              {isHost && (
                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  disabled={!canStart}
                  onClick={() => {
                    if (isOffline && !meSlot?.ready) {
                      sendLobbyCommand({ type: 'ready', ready: true });
                    }
                    soundEngine.playGong();
                    sendLobbyCommand({ type: 'start' });
                  }}
                >
                  <Swords className="h-5 w-5" aria-hidden="true" />
                  Начать битву
                </Button>
              )}

              {startHint && (
                <p className="text-xs font-semibold text-cw-text-muted m-0 text-center">
                  {startHint}
                </p>
              )}
            </div>
          </Panel>
        </div>
      </div>

      {/* Deck picker modal with full composition line */}
      <Dialog
        open={deckPickerOpen}
        onOpenChange={setDeckPickerOpen}
        title="Выбор колоды"
        className="w-[min(94vw,760px)]"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {allSelectableDecks.map((d) => {
            const hero = catalog.getHero(d.heroId);
            const sum = computeDeckSummary(d.cards);
            const active = selectedDeck?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  soundEngine.playCardSelect();
                  setSelectedDeckId(d.id);
                  setDeckPickerOpen(false);
                }}
                className={`flex flex-col gap-2 rounded-lg border p-2.5 text-left cursor-pointer ${
                  active
                    ? 'border-cw-primary bg-cw-surface-elevated'
                    : 'border-cw-border bg-cw-surface-input hover:border-cw-border-strong'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <CardImage
                    src={hero?.image}
                    alt={hero?.name ?? d.heroId}
                    quality="thumb"
                    className="h-12 w-9 shrink-0 rounded-sm"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-cw-text truncate">{d.name}</div>
                    <div className="text-xs text-cw-text-muted truncate">{hero?.name ?? d.heroId}</div>
                  </div>
                </div>
                <div className="text-[11px] font-semibold text-cw-text-secondary cw-tabular leading-snug">
                  {sum.line}
                </div>
              </button>
            );
          })}
        </div>
      </Dialog>

      {/* Player deck preview dialog */}
      <Dialog
        open={Boolean(previewSlot?.deck)}
        onOpenChange={(open) => {
          if (!open) setPreviewSlot(null);
        }}
        title={previewSlot ? `Колода — ${previewSlot.nickname}` : 'Предпросмотр колоды'}
        className="w-[min(94vw,860px)]"
      >
        {previewSlot?.deck && (() => {
          const hero = catalog.getHero(previewSlot.deck.heroId);
          const sum = computeDeckSummary(previewSlot.deck.cards);
          const grouped = [...previewSlot.deck.cards.reduce((m, cid) => {
            m.set(cid, (m.get(cid) ?? 0) + 1);
            return m;
          }, new Map<string, number>()).entries()]
            .map(([cardId, qty]) => ({ cardId, qty, card: catalog.getCard(cardId) }))
            .sort((a, b) => (a.card?.cost ?? 0) - (b.card?.cost ?? 0) || (a.card?.name ?? a.cardId).localeCompare(b.card?.name ?? b.cardId, 'ru'));

          return (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3 rounded-lg bg-cw-surface-input p-2.5">
                <button
                  type="button"
                  onClick={() => setInspectedCard({ cardId: previewSlot.deck!.heroId, isHero: true })}
                  className="shrink-0 overflow-hidden rounded-md border border-cw-border cursor-pointer hover:border-cw-focus"
                  title="Увеличить героя"
                >
                  <CardImage
                    src={hero?.image}
                    alt={hero?.name ?? previewSlot.deck.heroId}
                    quality="thumb"
                    className="h-16 w-12"
                  />
                </button>
                <div className="min-w-0 flex-1 flex flex-col gap-1">
                  <div className="text-sm font-bold text-cw-text truncate">
                    {hero?.name ?? previewSlot.deck.heroId}
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    {previewSlot.deck.lands.map((lt, idx) => (
                      <CardImage
                        key={`pv-l-${idx}`}
                        src={resolveLandImageUrl(lt as LandType, previewSlot.deck?.landIds?.[idx]) ?? undefined}
                        alt={lt}
                        quality="thumb"
                        className="h-5 w-8 rounded-sm border border-cw-border"
                      />
                    ))}
                  </div>
                  <div className="text-[11px] font-bold text-cw-text-secondary cw-tabular">
                    {sum.line}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
                {grouped.map(({ cardId, qty, card }) => (
                  <button
                    key={cardId}
                    type="button"
                    onClick={() => setInspectedCard({ cardId })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setInspectedCard({ cardId });
                    }}
                    className="relative overflow-hidden rounded-md border border-cw-border bg-cw-surface-input hover:border-cw-focus cursor-pointer"
                  >
                    <CardImage
                      src={card?.image}
                      alt={card?.name ?? cardId}
                      quality="thumb"
                      className="w-full aspect-[63/89]"
                    />
                    <span className="absolute bottom-1 right-1 rounded-sm bg-cw-surface/92 px-1.5 py-0.5 text-[10px] font-bold text-cw-text cw-tabular">
                      ×{qty}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
      </Dialog>

      <CardDetailDialog target={inspectedCard} onClose={() => setInspectedCard(null)} />
    </main>
  );
}
