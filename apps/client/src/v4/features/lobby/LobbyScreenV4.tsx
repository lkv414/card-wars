import { useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG, type BotDifficulty, type LobbyMode, type LobbySlot } from '@card-wars/protocol';
import { catalog, heroes, type LandType } from '@card-wars/content';

const BOT_DIFFICULTY_LABELS: Record<BotDifficulty, string> = {
  novice: 'Новичок',
  standard: 'Стандарт',
  master: 'Мастер',
};
import { ArrowLeft, Bot, Check, Copy, Edit3, Eye, Layers, Plus, Swords, Trash2 } from 'lucide-react';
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

  const [mobileTab, setMobileTab] = useState<'players' | 'settings'>('players');
  const [deckPickerTarget, setDeckPickerTarget] = useState<
    | { kind: 'self' }
    | { kind: 'bot'; playerId: string; nickname: string }
    | null
  >(null);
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

  const renderSeatTile = (slot: LobbySlot | null, seatIdx: number) => {
    if (!slot) {
      return (
        <Panel
          key={`empty-${seatIdx}`}
          padding="sm"
          className="cw-lobby-tile overflow-hidden flex flex-col items-center justify-center gap-2 border-dashed bg-cw-surface-input/60"
        >
          <span className="text-xs font-bold text-cw-text-muted">Место {seatIdx + 1}</span>
          {isHost && (
            <Button
              variant="secondary"
              size="sm"
              className="cw-compact-btn"
              onClick={() => {
                soundEngine.playButtonClick();
                sendLobbyCommand({ type: 'add_bot' });
              }}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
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
        className={`cw-lobby-tile overflow-hidden flex flex-col justify-between gap-1.5 min-w-0 ${
          isMe ? 'border-cw-primary' : ''
        }`}
      >
        <div className="flex items-start gap-2 min-w-0 shrink-0">
          <CardImage
            src={hero?.image}
            alt={hero?.name ?? slot.nickname}
            quality="thumb"
            className="h-12 w-9 lg:h-16 lg:w-12 shrink-0 rounded-md border border-cw-border"
            fallback={
              <div className="text-xs font-bold text-cw-text-muted">
                {hideEnemy ? '?' : slot.nickname.slice(0, 2)}
              </div>
            }
          />
          <div className="min-w-0 flex-1 flex flex-col gap-0.5 lg:gap-1">
            <div className="flex items-center justify-between gap-1.5 min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span className="font-display text-xs lg:text-sm font-bold text-cw-text truncate">
                  {slot.nickname}
                </span>
                {isMe && (
                  <span className="text-[10px] lg:text-[11px] font-bold text-cw-text-muted shrink-0">(вы)</span>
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

            <div className="flex items-center gap-1 min-w-0">
              {slot.isBot && (
                <Bot className="h-3 w-3 shrink-0 text-cw-text-muted" aria-hidden="true" />
              )}
              <span className="text-[11px] lg:text-xs font-semibold text-cw-text-secondary truncate">
                {hideEnemy ? 'Состав скрыт' : hero?.name ?? 'Герой не выбран'}
              </span>
              {slot.isBot && !isHost && (
                <span className="shrink-0 rounded-sm bg-cw-surface-input px-1 py-0.5 text-[9px] font-bold text-cw-text-muted">
                  {BOT_DIFFICULTY_LABELS[slot.botDifficulty ?? 'master']}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 flex-nowrap overflow-hidden h-4 lg:h-5">
              {!hideEnemy && slot.deck && (
                <>
                  {slot.deck.lands.map((lt, idx) => {
                    const art = resolveLandImageUrl(lt as LandType, slot.deck?.landIds?.[idx]);
                    return (
                      <CardImage
                        key={`${slot.id}-l-${idx}`}
                        src={art ?? undefined}
                        alt={lt}
                        quality="thumb"
                        className="h-3.5 w-5 lg:h-4 lg:w-6 shrink-0 rounded-[3px] border border-cw-border"
                      />
                    );
                  })}
                  <span className="text-[10px] font-bold text-cw-text-muted cw-tabular ml-0.5 truncate">
                    {slot.deck.cards.length} карт
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {!hideEnemy && deckSummary ? (
          <p
            title={deckSummary.line}
            className="cw-lobby-summary m-0 shrink-0 overflow-hidden line-clamp-2 rounded-md bg-cw-surface-input px-2 py-1 text-[11px] font-semibold text-cw-text-secondary cw-tabular leading-[14px]"
          >
            {deckSummary.line}
          </p>
        ) : (
          <div className="cw-lobby-summary shrink-0" />
        )}

        <div className="flex h-6 lg:h-7 shrink-0 items-center justify-end gap-1 overflow-hidden">
          {isHost && slot.isBot && (
            <select
              aria-label={`Сложность бота ${slot.nickname}`}
              value={slot.botDifficulty ?? 'master'}
              onChange={(e) => {
                soundEngine.playButtonClick();
                sendLobbyCommand({
                  type: 'set_bot_difficulty',
                  player: slot.id,
                  difficulty: e.target.value as BotDifficulty,
                });
              }}
              className="mr-auto h-6 lg:h-7 rounded-sm border border-cw-border bg-cw-surface-input px-1 text-[10px] lg:text-[11px] font-bold text-cw-text"
            >
              <option value="novice">Новичок</option>
              <option value="standard">Стандарт</option>
              <option value="master">Мастер</option>
            </select>
          )}
          {isHost && slot.isBot && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 lg:h-7 px-1.5 lg:px-2 text-[11px] lg:text-xs"
              onClick={() =>
                setDeckPickerTarget({
                  kind: 'bot',
                  playerId: slot.id,
                  nickname: slot.nickname,
                })
              }
            >
              <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Колода
            </Button>
          )}
          {!hideEnemy && slot.deck && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 lg:h-7 px-1.5 lg:px-2 text-[11px] lg:text-xs"
              onClick={() => setPreviewSlot(slot)}
            >
              <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">Предпросмотр</span>
              <span className="lg:hidden">Обзор</span>
            </Button>
          )}
          {isHost && slot.isBot && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Убрать бота ${slot.nickname}`}
              title="Убрать бота"
              className="h-6 lg:h-7 px-1.5"
              onClick={() => sendLobbyCommand({ type: 'remove_bot', player: slot.id })}
            >
              <Trash2 className="h-3.5 w-3.5 text-cw-danger shrink-0" aria-hidden="true" />
            </Button>
          )}
        </div>
      </Panel>
    );
  };

  const settingsForm = isHost ? (
    <div className="flex flex-col gap-2 text-xs font-bold text-cw-text-secondary">
      <label className="flex flex-col gap-1">
        <span className="text-cw-text-muted">Режим</span>
        <select
          value={modeValue}
          onChange={(e) => setMode(e.target.value)}
          className="cw-compact-input h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2 text-xs font-bold text-cw-text"
        >
          <option value="ffa">Каждый сам за себя (2–4)</option>
          <option value="teams:neighbors">2 на 2: соседи</option>
          <option value="teams:wall">2 на 2: стенка на стенку</option>
        </select>
      </label>

      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="truncate">Скрывать составы</span>
        <Switch
          checked={lobby.hidden}
          onCheckedChange={(hidden) => sendLobbyCommand({ type: 'set_hidden', hidden })}
        />
      </label>

      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="truncate">Свободное размещение</span>
        <Switch
          checked={lobby.anyLand}
          onCheckedChange={(anyLand) => sendLobbyCommand({ type: 'set_any_land', anyLand })}
        />
      </label>

      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="truncate">Упрощённый сброс</span>
        <Switch
          checked={lobby.simplifiedDiscard}
          onCheckedChange={(simplifiedDiscard) =>
            sendLobbyCommand({ type: 'set_simplified_discard', simplifiedDiscard })
          }
        />
      </label>

      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="truncate">Гибель при уроне &gt; ЗАЩ</span>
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
  );

  const selectedDeckCard = (
    <div className="flex flex-col gap-1.5 pt-2 border-t border-cw-border">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-bold text-cw-text-muted truncate">Ваша колода</span>
        <div className="flex gap-1 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setDeckPickerTarget({ kind: 'self' })}
          >
            Сменить
          </Button>
          {selectedDeck && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Изменить колоду"
              className="h-7 px-1.5"
              onClick={() => setEditing(selectedDeck)}
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {selectedDeck && (
        <div className="flex items-center gap-2 rounded-md bg-cw-surface-input p-1.5">
          <CardImage
            src={selectedHero?.image}
            alt={selectedHero?.name ?? selectedDeck.heroId}
            quality="thumb"
            className="h-11 w-8 lg:h-14 lg:w-10 shrink-0 rounded-sm"
          />
          <div className="min-w-0 flex-1">
            <div className="text-xs lg:text-sm font-bold text-cw-text truncate">{selectedDeck.name}</div>
            {selectedSummary && (
              <div className="cw-short-hide text-[11px] font-semibold text-cw-text-secondary cw-tabular leading-snug mt-0.5 line-clamp-2">
                {selectedSummary.line}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const actionButtons = (
    <div className="flex flex-col gap-1.5 shrink-0">
      <div className="cw-lobby-cta-row">
        {!isOffline && (
          <Button
            variant={meSlot?.ready ? 'secondary' : 'primary'}
            size="md"
            fullWidth
            className="cw-compact-btn"
            onClick={() => {
              soundEngine.playButtonClick();
              sendLobbyCommand({ type: 'ready', ready: !meSlot?.ready });
            }}
          >
            {meSlot?.ready ? 'Не готов' : 'Готов'}
          </Button>
        )}

        {isHost && (
          <Button
            variant="primary"
            size="md"
            fullWidth
            className="cw-compact-btn"
            disabled={!canStart}
            onClick={() => {
              if (isOffline && !meSlot?.ready) {
                sendLobbyCommand({ type: 'ready', ready: true });
              }
              soundEngine.playGong();
              sendLobbyCommand({ type: 'start' });
            }}
          >
            <Swords className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">В бой</span>
          </Button>
        )}
      </div>

      {startHint && (
        <p className="text-[10px] lg:text-xs font-semibold text-cw-text-muted m-0 text-center truncate">
          {startHint}
        </p>
      )}
    </div>
  );

  return (
    <main className="cw-lobby-shell h-[100dvh] w-full overflow-hidden flex flex-col px-2.5 py-2 sm:px-4 sm:py-3">
      <div className="mx-auto flex h-full w-full max-w-[1280px] flex-col gap-2 lg:gap-3 min-h-0">
        {/* Compact 1-row top bar */}
        <header className="flex items-center justify-between gap-2 shrink-0 min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Button
              variant="secondary"
              size="sm"
              className="cw-compact-btn shrink-0"
              onClick={() => {
                sendLobbyCommand({ type: 'leave' });
                disconnect();
                onLeave();
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Выйти
            </Button>
            <span className="rounded-sm bg-cw-surface-container border border-cw-border px-2 py-1 text-[11px] lg:text-xs font-bold text-cw-text cw-tabular shrink-0">
              {occupied.length}/{lobby.maxPlayers}
              <span className="hidden sm:inline"> игроков</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isOffline ? (
              <span className="rounded-sm bg-cw-surface-container border border-cw-border px-2.5 py-1 text-[11px] lg:text-xs font-bold text-cw-text-secondary">
                Офлайн
              </span>
            ) : (
              <div className="flex items-center gap-1 rounded-sm bg-cw-surface-container border border-cw-border pl-2 pr-0.5 py-0.5">
                <span className="hidden sm:inline text-[11px] font-semibold text-cw-text-muted">Код:</span>
                <span className="font-display text-xs lg:text-sm font-bold text-cw-text cw-tabular">
                  {lobby.code}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Скопировать код комнаты"
                  className="h-7 px-1.5 text-xs"
                  onClick={() => void handleCopyCode()}
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-cw-success" /> : <Copy className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">{copied ? 'Готово' : 'Копия'}</span>
                </Button>
              </div>
            )}
          </div>
        </header>

        {error && (
          <div className="shrink-0 rounded-md border border-cw-danger/50 bg-cw-danger/15 px-3 py-1.5 text-xs font-bold text-cw-text">
            {error.message}
          </div>
        )}

        {/* Desktop & mobile landscape: 2x2 grid (4 squares) on left + compact pinned right panel */}
        <div className="cw-lobby-desktop flex-1 min-h-0">
          <div className="cw-lobby-seats cw-scroll content-start h-full min-h-0 pr-0.5">
            {lobby.slots.map((slot, seatIdx) => renderSeatTile(slot, seatIdx))}
          </div>

          <Panel
            padding="md"
            className="cw-lobby-right flex flex-col gap-2.5 h-full min-h-0 overflow-hidden"
          >
            <div className="cw-scroll flex-1 min-h-0 flex flex-col gap-2.5 pr-0.5">
              <h2 className="font-display text-sm lg:text-base font-bold text-cw-text m-0 shrink-0">
                Настройки матча
              </h2>
              {settingsForm}
              {selectedDeckCard}
            </div>

            <div className="shrink-0 pt-2 border-t border-cw-border">
              {actionButtons}
            </div>
          </Panel>
        </div>

        {/* Mobile portrait: tabbed players / settings + pinned bottom dock (zero overlap) */}
        <div className="cw-lobby-mobile flex-col gap-2 flex-1 min-h-0">
          <div className="grid grid-cols-2 gap-1 rounded-md border border-cw-border bg-cw-surface-input p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setMobileTab('players')}
              className={`rounded-sm px-2 py-1.5 text-xs font-bold cursor-pointer ${
                mobileTab === 'players'
                  ? 'bg-cw-secondary text-cw-text'
                  : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              Игроки ({occupied.length}/{lobby.maxPlayers})
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('settings')}
              className={`rounded-sm px-2 py-1.5 text-xs font-bold cursor-pointer ${
                mobileTab === 'settings'
                  ? 'bg-cw-secondary text-cw-text'
                  : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              Настройки
            </button>
          </div>

          <div className="cw-scroll flex-1 min-h-0 pr-0.5">
            {mobileTab === 'players' ? (
              <div className="flex flex-col gap-2 pb-1">
                {lobby.slots.map((slot, seatIdx) => renderSeatTile(slot, seatIdx))}
              </div>
            ) : (
              <Panel padding="sm" className="flex flex-col gap-3">
                <h2 className="font-display text-sm font-bold text-cw-text m-0">Настройки матча</h2>
                {settingsForm}
              </Panel>
            )}
          </div>

          <Panel padding="sm" className="shrink-0 flex flex-col gap-2">
            {selectedDeck && (
              <div className="flex items-center gap-2 rounded-md bg-cw-surface-input p-1.5">
                <CardImage
                  src={selectedHero?.image}
                  alt={selectedHero?.name ?? selectedDeck.heroId}
                  quality="thumb"
                  className="h-10 w-7 shrink-0 rounded-sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-cw-text truncate">{selectedDeck.name}</div>
                  <div className="text-[10px] font-semibold text-cw-text-muted truncate">
                    {selectedHero?.name ?? selectedDeck.heroId} · {selectedDeck.cards.length} карт
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs shrink-0"
                  onClick={() => setDeckPickerTarget({ kind: 'self' })}
                >
                  Сменить
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Изменить колоду"
                  className="h-7 px-1.5 shrink-0"
                  onClick={() => setEditing(selectedDeck)}
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            )}
            {actionButtons}
          </Panel>
        </div>
      </div>

      {/* Deck picker modal (for self or selected bot) with full composition line */}
      <Dialog
        open={deckPickerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeckPickerTarget(null);
        }}
        title={
          deckPickerTarget?.kind === 'bot'
            ? `Колода — ${deckPickerTarget.nickname}`
            : 'Выбор колоды'
        }
        className="w-[min(94vw,760px)]"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {allSelectableDecks.map((d) => {
            const hero = catalog.getHero(d.heroId);
            const sum = computeDeckSummary(d.cards);
            const targetBotDeck =
              deckPickerTarget?.kind === 'bot'
                ? lobby.slots.find((s) => s?.id === deckPickerTarget.playerId)?.deck ?? null
                : null;
            const active =
              deckPickerTarget?.kind === 'bot'
                ? Boolean(
                    targetBotDeck &&
                      targetBotDeck.heroId === d.heroId &&
                      targetBotDeck.cards.length === d.cards.length &&
                      targetBotDeck.cards.every((cid, idx) => cid === d.cards[idx]),
                  )
                : selectedDeck?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  soundEngine.playCardSelect();
                  if (deckPickerTarget?.kind === 'bot') {
                    sendLobbyCommand({
                      type: 'set_bot_deck',
                      player: deckPickerTarget.playerId,
                      deck: toLobbyDeck(d),
                    });
                    pushToast(
                      `Колода «${d.name}» выбрана для ${deckPickerTarget.nickname}`,
                      'success',
                    );
                  } else {
                    setSelectedDeckId(d.id);
                  }
                  setDeckPickerTarget(null);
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
