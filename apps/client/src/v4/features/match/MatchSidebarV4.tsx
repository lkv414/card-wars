import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  Dices,
  Download,
  Flag,
  Flame,
  Heart,
  Keyboard,
  Layers,
  Maximize2,
  MessageSquare,
  RotateCcw,
  ScrollText,
  Settings,
  Sparkles,
  Swords,
  Timer,
  Users,
  Zap,
} from 'lucide-react';
import { catalog } from '@card-wars/content';
import type { PlayerView, TimerInfo } from '@card-wars/protocol';
import { soundEngine } from '../../../sound/SoundEngine';
import { CardImage } from '../../shared/media';
import { Button, Dialog, Popover, cn } from '../../shared/ui';
import { useConnectionStore, useMatchUiStore } from '../../stores';

const QUICK_PHRASES = ['Привет!', 'Отличный ход!', 'Упс...', 'Поторопись!', 'Круто!', 'Сдавайся!'];

const PHASE_LABELS: Record<PlayerView['phase'], string> = {
  draw: 'Добор',
  main: 'Основная',
  combat: 'Бой',
};

function formatClock(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export interface MatchSidebarV4Props {
  view: PlayerView;
  timer: TimerInfo | null;
  isMyTurn: boolean;
  isMainPhase: boolean;
  isSpectator?: boolean;
  onGoBattle: () => void;
  onDrawFree: () => void;
  onDrawExtra: () => void;
  onMulligan: () => void;
  onHeroAbility: () => void;
  onSurrender: () => void;
  onOpenSettings: () => void;
  onOpenRules: () => void;
  onOpenShortcuts?: () => void;
  onInspectHero: (heroId: string) => void;
}

/**
 * Compact collapsible right-side match sidebar (228px expanded / 52px collapsed icon rail).
 * Single terracotta primary CTA (`В бой`), clean phase/timer, hero vitals, players roster,
 * inline journal, Radix Popover emotes, and Radix confirm dialog for surrender.
 */
export function MatchSidebarV4({
  view,
  timer,
  isMyTurn,
  isMainPhase,
  isSpectator = false,
  onGoBattle,
  onDrawFree,
  onDrawExtra,
  onMulligan,
  onHeroAbility,
  onSurrender,
  onOpenSettings,
  onOpenRules,
  onOpenShortcuts,
  onInspectHero,
}: MatchSidebarV4Props) {
  const sidebarCollapsed = useMatchUiStore((s) => s.sidebarCollapsed);
  const journalOpen = useMatchUiStore((s) => s.journalOpen);
  const cameraMode = useMatchUiStore((s) => s.cameraMode);
  const tomatoMode = useMatchUiStore((s) => s.tomatoMode);
  const toggleSidebar = useMatchUiStore((s) => s.toggleSidebar);
  const setCameraSnap = useMatchUiStore((s) => s.setCameraSnap);
  const patchUi = useMatchUiStore((s) => s.patch);

  const hurry = useConnectionStore((s) => s.hurry);
  const sendEmote = useConnectionStore((s) => s.sendEmote);
  const sendTomato = useConnectionStore((s) => s.sendTomato);

  const [surrenderOpen, setSurrenderOpen] = useState(false);
  const [emotesOpen, setEmotesOpen] = useState(false);
  const [journalDialogOpen, setJournalDialogOpen] = useState(false);
  const [journalCopied, setJournalCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastFuseSecRef = useRef<number | null>(null);
  const journalScrollRef = useRef<HTMLDivElement>(null);
  const journalDialogScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!journalOpen) return;
    const el = journalScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [journalOpen, view.journal.length]);

  useEffect(() => {
    if (!journalDialogOpen) return;
    const el = journalDialogScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [journalDialogOpen, view.journal.length]);

  const copyJournal = () => {
    if (view.journal.length === 0) return;
    void navigator.clipboard?.writeText(view.journal.join('\n')).then(() => {
      setJournalCopied(true);
      window.setTimeout(() => setJournalCopied(false), 1800);
    });
  };

  // Tick timer display locally every second while timer is running
  useEffect(() => {
    if (!timer || timer.paused) return;
    const id = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(id);
  }, [timer]);

  const activePid = view.activePlayer || view.activePlayers[0] || view.me;
  const activeSlot = timer?.timers.find((t) => t.player === activePid);
  const remainingMs = activeSlot
    ? activeSlot.running && timer
      ? activeSlot.remainingMs - Math.max(0, nowMs - timer.serverNowMs)
      : activeSlot.remainingMs
    : null;

  // Fuse tick SFX during the last 15 seconds of the local player's turn
  useEffect(() => {
    if (!isMyTurn || !timer || timer.paused || remainingMs === null || remainingMs <= 0 || remainingMs > 15000) {
      lastFuseSecRef.current = null;
      return;
    }
    const sec = Math.ceil(remainingMs / 1000);
    if (sec !== lastFuseSecRef.current) {
      lastFuseSecRef.current = sec;
      soundEngine.playFuseTick(sec <= 5);
    }
  }, [isMyTurn, timer, remainingMs]);

  const me = view.players[view.me];
  const myHero = me ? catalog.getHero(me.heroId) : undefined;
  const hasActiveHeroAbility = myHero?.ability?.kind === 'active';
  const heroAbilityCost = myHero?.ability?.cost ?? 0;
  const canUseHeroAbility = Boolean(
    isMainPhase && hasActiveHeroAbility && me && me.actions >= heroAbilityCost,
  );
  const hasFreeDraw = Boolean(
    isMainPhase && me && (me.freeDrawsRemaining ?? 0) > 0 && me.deckCount > 0,
  );
  const canDrawExtra = Boolean(isMainPhase && me && me.actions >= 1 && me.deckCount > 0);
  const canMulligan = Boolean(me?.canMulligan);
  const hpPercent = me && me.maxLives > 0 ? Math.max(0, Math.min(100, (me.lives / me.maxLives) * 100)) : 0;

  const downloadJournal = () => {
    const content = view.journal.join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `card-wars-journal-r${view.round}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (sidebarCollapsed) {
    return (
      <aside className="relative z-30 flex h-full w-[52px] shrink-0 flex-col items-center justify-between overflow-y-auto border-l border-cw-border/25 bg-cw-surface-container/96 py-1.5 lg:py-2.5 gap-1.5">
        <div className="flex flex-col items-center gap-1.5 lg:gap-2">
          <button
            type="button"
            aria-label="Развернуть панель"
            onClick={toggleSidebar}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-cw-border bg-cw-secondary text-cw-text hover:bg-cw-secondary-hover cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Мой стол"
            onClick={() => setCameraSnap(cameraMode === 'top' ? 'self' : 'top')}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-cw-border bg-cw-surface-input text-cw-text-secondary hover:text-cw-text cursor-pointer"
          >
            <Layers className="h-4 w-4" aria-hidden="true" />
          </button>

          {me && (
            <div className="flex flex-col items-center rounded-md bg-cw-surface-input px-1.5 py-1.5 text-[11px] font-bold cw-tabular">
              <Heart className="h-3.5 w-3.5 text-cw-danger" aria-hidden="true" />
              <span>{me.lives}</span>
            </div>
          )}
          {me && (
            <div className="flex flex-col items-center rounded-md bg-cw-surface-input px-1.5 py-1.5 text-[11px] font-bold cw-tabular">
              <Zap className="h-3.5 w-3.5 text-cw-warning" aria-hidden="true" />
              <span>{me.actions}</span>
            </div>
          )}
        </div>

        <div className="flex flex-col items-center gap-2">
          {canMulligan && (
            <button
              type="button"
              aria-label="Пересдать руку"
              title="Пересдать руку"
              onClick={onMulligan}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-cw-border bg-cw-secondary text-cw-text hover:bg-cw-secondary-hover cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label="В бой"
            disabled={!isMainPhase}
            onClick={onGoBattle}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-cw-primary text-cw-on-primary disabled:opacity-40 hover:bg-cw-primary-hover cursor-pointer"
          >
            <Swords className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Настройки"
            onClick={onOpenSettings}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <>
      <aside className="cw-match-sidebar relative z-30 flex h-full w-[228px] shrink-0 flex-col gap-2.5 overflow-hidden border-l border-cw-border/25 bg-cw-surface-container/96 p-2.5 text-cw-text">
        {/* Top bar: collapse + phase + timer */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="text-[11px] font-bold text-cw-text-muted truncate">
              {`Раунд ${Math.max(1, view.round)} · ${PHASE_LABELS[view.phase]}`}
            </div>
            {remainingMs !== null && (
              <div
                className={cn(
                  'inline-flex items-center gap-1 text-xs font-bold cw-tabular',
                  remainingMs < 15000 ? 'text-cw-danger' : 'text-cw-text',
                )}
              >
                <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                {formatClock(remainingMs)}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {onOpenShortcuts && (
              <button
                type="button"
                aria-label="Горячие клавиши"
                title="Горячие клавиши (?)"
                onClick={onOpenShortcuts}
                className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-cw-border bg-cw-surface-input text-cw-text-muted hover:text-cw-text cursor-pointer"
              >
                <Keyboard className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              aria-label="Свернуть панель"
              onClick={toggleSidebar}
              className="inline-flex h-7 w-7 lg:h-8 lg:w-8 shrink-0 items-center justify-center rounded-md border border-cw-border bg-cw-secondary text-cw-text-secondary hover:text-cw-text cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable middle section: camera, hero, players, hurry, journal */}
        <div className="cw-scroll flex-1 min-h-0 flex flex-col gap-2 pr-0.5">
          {/* Camera quick buttons */}
          <div className="grid grid-cols-3 gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setCameraSnap('follow')}
              className={cn(
                'rounded-sm px-1 py-1 text-[10px] font-bold cursor-pointer border truncate',
                cameraMode === 'follow'
                  ? 'border-cw-primary bg-cw-secondary text-cw-text'
                  : 'border-cw-border bg-cw-surface-input text-cw-text-muted hover:text-cw-text',
              )}
            >
              За ходом
            </button>
            <button
              type="button"
              onClick={() => setCameraSnap('self')}
              className={cn(
                'rounded-sm px-1 py-1 text-[10px] font-bold cursor-pointer border truncate',
                cameraMode === 'self'
                  ? 'border-cw-primary bg-cw-secondary text-cw-text'
                  : 'border-cw-border bg-cw-surface-input text-cw-text-muted hover:text-cw-text',
              )}
            >
              Мой стол
            </button>
            <button
              type="button"
              onClick={() => setCameraSnap('top')}
              className={cn(
                'rounded-sm px-1 py-1 text-[10px] font-bold cursor-pointer border truncate',
                cameraMode === 'top'
                  ? 'border-cw-primary bg-cw-secondary text-cw-text'
                  : 'border-cw-border bg-cw-surface-input text-cw-text-muted hover:text-cw-text',
              )}
            >
              Сверху
            </button>
          </div>

          {/* My Hero block */}
          {me && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-cw-border/30 bg-cw-surface-input p-1.5 lg:p-2 shrink-0">
              <button
                type="button"
                onClick={() => onInspectHero(me.heroId)}
                className="flex items-center gap-2 text-left cursor-pointer"
              >
                <div className="h-9 w-7 lg:h-11 lg:w-9 shrink-0 overflow-hidden rounded border border-cw-border">
                  <CardImage
                    src={catalog.getHero(me.heroId)?.image}
                    alt={catalog.getHero(me.heroId)?.name ?? me.heroId}
                    quality="thumb"
                    className="h-full w-full"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-bold text-cw-text">
                    {catalog.getHero(me.heroId)?.name ?? me.heroId}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <div className="h-1.5 lg:h-2 flex-1 overflow-hidden rounded-full bg-cw-surface-container">
                      <div
                        className="h-full bg-cw-danger transition-[transform] duration-200 origin-left"
                        style={{ transform: `scaleX(${hpPercent / 100})` }}
                      />
                    </div>
                    <span className="text-[11px] font-bold text-cw-text cw-tabular">
                      {me.lives}/{me.maxLives}
                    </span>
                  </div>
                </div>
              </button>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {Array.from({ length: Math.max(me.actions, 2) }).map((_, i) => (
                    <span
                      key={i}
                      className={cn(
                        'inline-block h-2.5 w-2.5 lg:h-3 lg:w-3 rotate-45 rounded-[2px] border',
                        i < me.actions
                          ? 'border-cw-warning bg-cw-warning'
                          : 'border-cw-border bg-transparent',
                      )}
                    />
                  ))}
                  <span className="ml-1 text-[10px] lg:text-[11px] font-bold text-cw-text-secondary cw-tabular">
                    {me.actions} ОД
                  </span>
                </div>
                {me.burnTokens > 0 && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-cw-danger/20 px-1.5 py-0.5 text-[10px] font-bold text-cw-danger cw-tabular">
                    <Flame className="h-3 w-3" aria-hidden="true" />
                    {me.burnTokens}
                  </span>
                )}
              </div>

              {hasActiveHeroAbility && (
                <Button
                  variant="secondary"
                  size="sm"
                  fullWidth
                  disabled={!canUseHeroAbility}
                  onClick={onHeroAbility}
                  className="cw-compact-btn h-7 lg:h-8 text-xs"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Герой ({heroAbilityCost} ОД)
                </Button>
              )}
            </div>
          )}

          {/* Players roster */}
          <div className="flex flex-col gap-1 shrink-0">
            <div className="flex items-center gap-1 px-0.5 text-[10px] font-bold uppercase tracking-wide text-cw-text-muted">
              <Users className="h-3 w-3" aria-hidden="true" />
              Игроки
            </div>
            {view.order.map((pid) => {
              const p = view.players[pid];
              if (!p) return null;
              const active = view.activePlayers.includes(pid);
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => {
                    if (tomatoMode && pid !== view.me) {
                      soundEngine.playTomatoThrow();
                      sendTomato(pid);
                      patchUi({ tomatoMode: false });
                    } else {
                      setCameraSnap(pid === view.me ? 'self' : `player_${pid}`);
                    }
                  }}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-md border px-2 py-1 lg:py-1.5 text-left text-xs cursor-pointer transition-colors',
                    active
                      ? 'border-cw-primary/60 bg-cw-secondary'
                      : 'border-cw-border bg-cw-surface-input/70 hover:bg-cw-secondary/70',
                    p.eliminated && 'opacity-45 line-through',
                    tomatoMode && pid !== view.me && 'ring-1 ring-cw-danger',
                  )}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        active ? 'bg-cw-primary' : p.connected ? 'bg-cw-success' : 'bg-cw-text-muted',
                      )}
                    />
                    <span className="truncate font-bold text-cw-text">{p.nickname}</span>
                  </div>
                  <span className="shrink-0 font-bold text-cw-text-secondary cw-tabular">
                    {p.lives}♥ · {p.handCount}
                  </span>
                </button>
              );
            })}
          </div>

          {!isSpectator && canMulligan && (
            <Button
              variant="secondary"
              size="sm"
              fullWidth
              className="cw-compact-btn shrink-0"
              onClick={onMulligan}
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Пересдать руку
            </Button>
          )}

          {!isSpectator && !isMyTurn && activePid !== view.me && (
            <Button
              variant="ghost"
              size="sm"
              fullWidth
              className="cw-compact-btn shrink-0"
              onClick={() => hurry(activePid)}
            >
              Поторопить
            </Button>
          )}

          {/* Expandable inline journal */}
          {journalOpen && (
            <div
              ref={journalScrollRef}
              className="cw-scroll min-h-[84px] flex-1 rounded-md border border-cw-border bg-cw-surface-input p-2 text-[11px] leading-snug text-cw-text-secondary"
            >
              <div className="mb-1 flex items-center justify-between gap-1">
                <span className="font-bold text-cw-text">
                  Журнал ({view.journal.length})
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-label="Открыть весь журнал"
                    title="Открыть весь журнал"
                    onClick={() => setJournalDialogOpen(true)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-cw-secondary text-cw-text-muted hover:text-cw-text cursor-pointer"
                  >
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Скачать журнал"
                    title="Скачать журнал"
                    onClick={downloadJournal}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-cw-secondary text-cw-text-muted hover:text-cw-text cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
              {view.journal.length === 0 ? (
                <p className="m-0 text-cw-text-muted">Событий пока нет</p>
              ) : (
                <ul className="m-0 flex flex-col gap-1 pl-0 list-none">
                  {view.journal.map((line, i) => {
                    const isTurnHeader = line.includes('── Ход ');
                    return (
                      <li
                        key={i}
                        className={cn(
                          'border-b border-cw-border/40 pb-1 last:border-b-0 break-words',
                          isTurnHeader && 'font-bold text-cw-primary pt-1',
                        )}
                      >
                        {line}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Pinned bottom dock: Primary/Secondary Actions + 5-icon utility rail */}
        <div className="shrink-0 flex flex-col gap-1.5 border-t border-cw-border pt-1.5">
          {!isSpectator && (
            <div className="cw-match-actions flex flex-col gap-1.5">
              <div
                onMouseEnter={() => patchUi({ combatForecastHover: true })}
                onMouseLeave={() => patchUi({ combatForecastHover: false })}
                className="min-w-0"
              >
                <Button
                  variant="primary"
                  size="md"
                  fullWidth
                  disabled={!isMainPhase}
                  className="cw-compact-btn"
                  onClick={onGoBattle}
                >
                  <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  В бой
                </Button>
              </div>
              {hasFreeDraw ? (
                <Button
                  variant="secondary"
                  size="sm"
                  fullWidth
                  title="Взять бесплатную карту из колоды"
                  className="cw-compact-btn px-2 border-cw-success text-cw-success"
                  onClick={onDrawFree}
                >
                  <span className="cw-short-hide">Добор (0 ОД)</span>
                  <span className="hidden [@media(orientation:landscape)_and_(max-height:540px)]:inline">
                    +1 беспл.
                  </span>
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  fullWidth
                  disabled={!canDrawExtra}
                  title="Добор (−1 ОД)"
                  className="cw-compact-btn px-2"
                  onClick={onDrawExtra}
                >
                  <span className="cw-short-hide">Добор (−1 ОД)</span>
                  <span className="hidden [@media(orientation:landscape)_and_(max-height:540px)]:inline">
                    +1 карта
                  </span>
                </Button>
              )}
            </div>
          )}

          {/* Bottom utility rail — always visible */}
          <div className="grid grid-cols-5 gap-1">
            <button
              type="button"
              aria-label="Журнал"
              title="Журнал"
              onClick={() => patchUi({ journalOpen: !journalOpen })}
              className={cn(
                'cw-match-rail-btn inline-flex h-8 items-center justify-center rounded-md cursor-pointer',
                journalOpen
                  ? 'bg-cw-secondary text-cw-text'
                  : 'text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text',
              )}
            >
              <ScrollText className="h-4 w-4" aria-hidden="true" />
            </button>

            <Popover
              open={emotesOpen}
              onOpenChange={setEmotesOpen}
              side="left"
              align="end"
              trigger={
                <button
                  type="button"
                  aria-label="Эмоции"
                  title="Эмоции"
                  className="cw-match-rail-btn inline-flex h-8 items-center justify-center rounded-md text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
                >
                  <MessageSquare className="h-4 w-4" aria-hidden="true" />
                </button>
              }
            >
              <div className="flex w-52 flex-col gap-2">
                <div className="text-xs font-bold text-cw-text">Эмоции</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {QUICK_PHRASES.map((phrase) => (
                    <button
                      key={phrase}
                      type="button"
                      onClick={() => {
                        sendEmote('phrase', phrase);
                        setEmotesOpen(false);
                      }}
                      className="rounded-md border border-cw-border bg-cw-surface-input px-2 py-1 text-[11px] font-bold text-cw-text hover:bg-cw-secondary cursor-pointer"
                    >
                      {phrase}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1.5 pt-1 border-t border-cw-border">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1 h-8 text-xs"
                    onClick={() => {
                      sendEmote('dice');
                      setEmotesOpen(false);
                    }}
                  >
                    <Dices className="h-3.5 w-3.5" aria-hidden="true" />
                    d6
                  </Button>
                  <Button
                    variant={tomatoMode ? 'primary' : 'secondary'}
                    size="sm"
                    className="flex-1 h-8 text-xs"
                    onClick={() => {
                      patchUi({ tomatoMode: !tomatoMode });
                      setEmotesOpen(false);
                    }}
                  >
                    <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                    Томат
                  </Button>
                </div>
              </div>
            </Popover>

            <button
              type="button"
              aria-label="Правила"
              title="Правила"
              onClick={onOpenRules}
              className="cw-match-rail-btn inline-flex h-8 items-center justify-center rounded-md text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
            >
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label="Настройки"
              title="Настройки"
              onClick={onOpenSettings}
              className="cw-match-rail-btn inline-flex h-8 items-center justify-center rounded-md text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label={isSpectator ? 'Выйти' : 'Сдаться'}
              title={isSpectator ? 'Выйти' : 'Сдаться'}
              onClick={() => (isSpectator ? onSurrender() : setSurrenderOpen(true))}
              className="cw-match-rail-btn inline-flex h-8 items-center justify-center rounded-md text-cw-danger hover:bg-cw-danger/15 cursor-pointer"
            >
              <Flag className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      <Dialog
        open={journalDialogOpen}
        onOpenChange={setJournalDialogOpen}
        title={`Журнал партии (${view.journal.length})`}
        className="w-[min(94vw,760px)]"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={copyJournal} disabled={view.journal.length === 0}>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {journalCopied ? 'Скопировано' : 'Копировать'}
            </Button>
            <Button variant="secondary" size="sm" onClick={downloadJournal} disabled={view.journal.length === 0}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Скачать
            </Button>
            <Button variant="primary" size="sm" onClick={() => setJournalDialogOpen(false)}>
              Закрыть
            </Button>
          </>
        }
      >
        <div
          ref={journalDialogScrollRef}
          className="cw-scroll max-h-[65dvh] rounded-md border border-cw-border bg-cw-surface-input p-3 text-xs leading-relaxed text-cw-text-secondary"
        >
          {view.journal.length === 0 ? (
            <p className="m-0 text-cw-text-muted">Событий пока нет</p>
          ) : (
            <ul className="m-0 flex flex-col gap-1.5 pl-0 list-none">
              {view.journal.map((line, i) => {
                const isTurnHeader = line.includes('── Ход ');
                return (
                  <li
                    key={i}
                    className={cn(
                      'border-b border-cw-border/40 pb-1.5 last:border-b-0 break-words',
                      isTurnHeader && 'font-bold text-cw-primary pt-2 first:pt-0',
                    )}
                  >
                    {line}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Dialog>

      <Dialog
        open={surrenderOpen}
        onOpenChange={setSurrenderOpen}
        title="Сдаться в партии?"
        className="w-[min(92vw,380px)]"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setSurrenderOpen(false)}>
              Отмена
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setSurrenderOpen(false);
                onSurrender();
              }}
            >
              Сдаться
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm text-cw-text-secondary">
          Партия будет завершена как поражение. Вы уверены?
        </p>
      </Dialog>
    </>
  );
}
