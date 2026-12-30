import { Component, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Keyboard, RotateCcw, X } from 'lucide-react';
import { catalog } from '@card-wars/content';
import type { TargetChoice } from '@card-wars/protocol';
import { soundEngine } from '../../../sound/SoundEngine';
import { CardDetailDialog, RulesDialogV4, SettingsDialog } from '../../shared/components';
import { CardImage } from '../../shared/media';
import { Button, Dialog } from '../../shared/ui';
import {
  subscribeTransportEvents,
  useConnectionStore,
  useMatchUiStore,
} from '../../stores';
import { CardRibbonOverlay } from './CardRibbonOverlay';
import { DiscardViewerDialog } from './DiscardViewerDialog';
import { LastActionBanner } from './LastActionBanner';
import { MatchFinishOverlayV4 } from './MatchFinishOverlayV4';
import { MatchSidebarV4 } from './MatchSidebarV4';
import { OrientationGateV4 } from './OrientationGateV4';
import { loadReplayById, type SavedReplay } from './replayStorage';
import { ReplayViewerDialog } from './ReplayViewerDialog';
import { BattleSceneV4 } from './scene/BattleSceneV4';
import { TutorialCoachOverlay } from './TutorialCoachOverlay';
import { UnoHand2D } from './UnoHand2D';
import { useMatchController } from './useMatchController';
import { useMatchReplayRecorder } from './useMatchReplayRecorder';
import { useMatchStatsTracker } from './useMatchStatsTracker';

class SceneErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; resetKey: number }
> {
  state = { hasError: false, resetKey: 0 };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('[3D Scene ErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-cw-surface p-6 text-center text-cw-text">
          <div className="text-base font-bold">Не удалось отобразить 3D-стол</div>
          <div className="max-w-md text-xs text-cw-text-secondary">
            Возможно, браузер сбросил контекст WebGL или не хватило видеопамяти.
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={() => this.setState((s) => ({ hasError: false, resetKey: s.resetKey + 1 }))}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Перезагрузить стол
          </Button>
        </div>
      );
    }
    return <div key={this.state.resetKey} className="h-full w-full">{this.props.children}</div>;
  }
}

export interface MatchScreenV4Props {
  onExitToMenu: () => void;
}

/**
 * Full v4 100dvh Match Arena shell combining the pluggable 3D tabletop,
 * 2D UNO-style hand, Scheme-1 field gestures, 3D diegetic choices,
 * and compact collapsible right sidebar.
 */
export function MatchScreenV4({ onExitToMenu }: MatchScreenV4Props) {
  const view = useConnectionStore((s) => s.view);
  const timer = useConnectionStore((s) => s.timer);
  const hint = useConnectionStore((s) => s.hint);
  const you = useConnectionStore((s) => s.you);
  const mode = useConnectionStore((s) => s.mode);

  const zoomedCard = useMatchUiStore((s) => s.zoomedCard);
  const discardModalPlayer = useMatchUiStore((s) => s.discardModalPlayer);
  const activeEmote = useMatchUiStore((s) => s.activeEmote);
  const targeting = useMatchUiStore((s) => s.targeting);
  const unfreezeMode = useMatchUiStore((s) => s.unfreezeMode);
  const tokenDraft = useMatchUiStore((s) => s.diegeticTokenDraft);
  const damageDraft = useMatchUiStore((s) => s.diegeticDamageDraft);
  const tomatoMode = useMatchUiStore((s) => s.tomatoMode);
  const fieldDragGhost = useMatchUiStore((s) => s.fieldDragGhost);
  const patchUi = useMatchUiStore((s) => s.patch);
  const addEmote = useMatchUiStore((s) => s.addEmote);

  const [handCollapsed, setHandCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [activeReplay, setActiveReplay] = useState<SavedReplay | null>(null);

  const tutorialActive = useMatchUiStore((s) => s.tutorialActive);
  const setTutorialActive = useMatchUiStore((s) => s.setTutorialActive);
  const toggleSidebar = useMatchUiStore((s) => s.toggleSidebar);
  const setCameraSnap = useMatchUiStore((s) => s.setCameraSnap);
  const toggleIsometric = useMatchUiStore((s) => s.toggleIsometric);

  const controller = useMatchController();
  const isSpectator = Boolean(you?.spectator || view?.isSpectator);
  useMatchStatsTracker();
  const latestReplayId = useMatchReplayRecorder();

  // Auto-collapse right sidebar on compact mobile landscape viewports
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.innerWidth < 960 || window.innerHeight < 520) {
      patchUi({ sidebarCollapsed: true });
    }
  }, [patchUi]);

  // Adaptive background music mood tied to match phase & hero HP
  const myLives = view ? (view.players[view.me]?.lives ?? 25) : 25;
  const matchStatus = view?.status ?? null;
  const matchPhase = view?.phase ?? null;
  useEffect(() => {
    if (matchStatus === 'running') {
      if (matchPhase === 'combat') soundEngine.setMusicMood('combat');
      else if (myLives <= 8) soundEngine.setMusicMood('tense');
      else soundEngine.setMusicMood('calm');
    } else {
      soundEngine.setMusicMood('menu');
    }
  }, [matchStatus, matchPhase, myLives]);

  useEffect(() => {
    return () => {
      soundEngine.setMusicMood('menu');
    };
  }, []);

  // PC keyboard shortcuts for fast match control
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (zoomedCard) {
          patchUi({ zoomedCard: null });
          return;
        }
        if (discardModalPlayer) {
          patchUi({ discardModalPlayer: null });
          return;
        }
        if (tomatoMode) {
          patchUi({ tomatoMode: false });
          return;
        }
        if (targeting?.mode === 'active' || unfreezeMode) {
          controller.cancelTargeting();
          return;
        }
        return;
      }

      if (settingsOpen || rulesOpen || matchStatus !== 'running') return;

      if (e.key === '?' || (e.code === 'Slash' && e.shiftKey)) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (shortcutsOpen) return;

      if (!isSpectator && e.code === 'Space' && controller.isMainPhase) {
        e.preventDefault();
        controller.goBattle();
      } else if (!isSpectator && e.code === 'KeyD' && controller.isMainPhase && view) {
        const localPlayer = view.players[view.me];
        if (!localPlayer || localPlayer.deckCount <= 0) return;
        e.preventDefault();
        if ((localPlayer.freeDrawsRemaining ?? 0) > 0) controller.drawFree();
        else if (localPlayer.actions >= 1) controller.drawExtra();
      } else if (e.code === 'Digit1') {
        setCameraSnap('follow');
      } else if (e.code === 'Digit2') {
        setCameraSnap('self');
      } else if (e.code === 'Digit3') {
        setCameraSnap('top');
      } else if (e.code === 'Digit4') {
        toggleIsometric();
      } else if (e.code === 'Tab') {
        e.preventDefault();
        toggleSidebar();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    controller,
    discardModalPlayer,
    isSpectator,
    matchStatus,
    patchUi,
    rulesOpen,
    setCameraSnap,
    toggleIsometric,
    settingsOpen,
    shortcutsOpen,
    targeting,
    toggleSidebar,
    tomatoMode,
    unfreezeMode,
    view,
    zoomedCard,
  ]);

  // Listen for live emote / tomato transport events
  useEffect(() => {
    const unsub = subscribeTransportEvents((ev) => {
      if (ev.t === 'emote') {
        const senderName =
          useConnectionStore.getState().view?.players[ev.from]?.nickname ?? ev.from;
        const text = ev.kind === 'dice' ? `Выбросил d6: ${ev.value ?? '?'}` : (ev.text ?? '');
        if (text) {
          addEmote(senderName, text);
          if (ev.kind === 'dice') soundEngine.playDiceRoll();
          else soundEngine.playEmote();
        }
      } else if (ev.t === 'tomato') {
        const senderName =
          useConnectionStore.getState().view?.players[ev.from]?.nickname ?? ev.from;
        const targetName =
          useConnectionStore.getState().view?.players[ev.target]?.nickname ?? ev.target;
        addEmote(senderName, `Бросил томат в ${targetName}!`);
        soundEngine.playTomatoSplat();
      }
    });
    return () => {
      unsub?.();
    };
  }, [addEmote]);

  const toggleHand = useCallback(() => {
    setHandCollapsed((prev) => !prev);
  }, []);

  const validHandIds = useMemo(() => {
    const set = new Set<string>();
    if (controller.activeAsk?.kind === 'own_hand_card') {
      for (const c of controller.validCandidates) {
        if (c.kind === 'card') set.add(c.instanceId);
      }
    }
    return set;
  }, [controller.activeAsk?.kind, controller.validCandidates]);

  if (!view) {
    return (
      <div className="flex h-dvh w-dvw items-center justify-center bg-cw-surface text-cw-text">
        <p className="m-0 text-sm text-cw-text-secondary">Загрузка стола...</p>
      </div>
    );
  }

  const totalTokenDraft = tokenDraft.reduce((sum, item) => sum + item.count, 0);
  const totalDamageDraft = damageDraft
    ? Object.values(damageDraft).reduce((sum, val) => sum + val, 0)
    : 0;
  const isShortViewport = typeof window !== 'undefined' && window.innerHeight < 560;
  const showHand =
    !isSpectator && (view.status === 'running' || view.status === 'mulligan') && view.myHand.length > 0;
  const handInsetPx = !showHand ? 0 : handCollapsed ? 36 : isShortViewport ? 122 : 162;
  const me = view.players[view.me];

  const statusText = tomatoMode
    ? 'Выберите соперника в списке справа, чтобы бросить томат'
    : unfreezeMode
      ? `Земля ${unfreezeMode.zone + 1} заморожена — выберите карту в руке${view.simplifiedDiscard ? ' или на поле' : ''} для снятия мороза`
      : view.status === 'mulligan' && me?.mulliganDecision !== null
        ? 'Ожидание остальных игроков...'
        : controller.activeAsk
          ? (controller.activeAsk.label ?? targeting?.label ?? 'Выберите цель на столе')
          : view.pending?.player === view.me && view.pending.kind === 'optional'
            ? 'Подтвердите действие над картой (Да / Нет)'
            : view.pending && view.pending.player !== view.me
              ? `Ожидание выбора игрока ${view.players[view.pending.player]?.nickname ?? ''}...`
              : null;

  const isEliminatedWatching = Boolean(!isSpectator && view.status === 'running' && me?.eliminated);
  const canRematch = Boolean(mode === 'offline' || you?.isHost);

  return (
    <div className="relative flex h-dvh w-dvw overflow-hidden bg-cw-surface text-cw-text select-none">
      {/* Left main column: full-bleed 3D table centered above the transparent hand via camera viewOffset */}
      <div className="relative h-full min-w-0 flex-1 overflow-hidden">
        <SceneErrorBoundary>
          <BattleSceneV4
            view={view}
            activeAsk={controller.activeAsk}
            sourceInstanceId={controller.effectiveSourceId}
            validCandidates={controller.validCandidates}
            tokenRemovalSpec={controller.tokenRemovalSpec}
            damageDistSpec={controller.damageDistSpec}
            canDiscardField={controller.canDiscardFieldCard}
            isMainPhase={controller.isMainPhase}
            unfreezeZone={unfreezeMode?.zone ?? null}
            onRequestUnfreeze={controller.startUnfreezeLand}
            onInspect={controller.inspectCard}
            onFloop={controller.floopFieldCard}
            onDiscardField={controller.discardFieldCard}
            onDiscardBlocked={controller.notifyDiscardBlocked}
            onDrawFree={controller.drawFree}
            onDrawExtra={controller.drawExtra}
            onPickTarget={(c: TargetChoice) => controller.pickTarget(c)}
            onToggleToken={controller.toggleTokenDraft}
            onResolveOptional={controller.resolveOptional}
            onAdjustDamage={controller.adjustDamageDraft}
            onToggleHand={toggleHand}
            bottomInsetPx={handInsetPx}
          />
        </SceneErrorBoundary>

        {/* Top minimal floating status & diegetic confirm pills centered over the play area */}
        <LastActionBanner view={view} onInspect={controller.inspectCard} />
        <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex flex-col items-center gap-1.5 px-3">
          {isSpectator && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-cw-primary/60 bg-cw-surface-container/92 px-3.5 py-1 text-xs font-bold text-cw-text shadow-cw-panel backdrop-blur-xs">
              <span>Режим наблюдателя</span>
              <button
                type="button"
                onClick={onExitToMenu}
                className="rounded-full bg-cw-secondary px-2 py-0.5 text-[11px] font-bold text-cw-text hover:bg-cw-secondary-hover cursor-pointer"
              >
                Выйти
              </button>
            </div>
          )}
          {isEliminatedWatching && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-cw-danger/60 bg-cw-surface-container/92 px-3.5 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel backdrop-blur-xs">
              <span>Вы выбыли — матч продолжается</span>
              <Button variant="primary" size="sm" className="h-6 px-2.5 text-[11px]" onClick={onExitToMenu}>
                В меню
              </Button>
            </div>
          )}
          {statusText && (
            <div className="pointer-events-auto flex max-w-[min(90%,560px)] items-center gap-2 rounded-full border border-cw-border/40 bg-cw-surface-container/88 px-3.5 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel backdrop-blur-xs">
              <span className="truncate">{statusText}</span>
              {(targeting?.mode === 'active' || unfreezeMode || tomatoMode) && (
                <button
                  type="button"
                  aria-label="Отменить"
                  onClick={() => {
                    if (tomatoMode) patchUi({ tomatoMode: false });
                    else controller.cancelTargeting();
                  }}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cw-secondary text-cw-text-secondary hover:text-cw-text cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {(controller.activeAsk?.kind === 'opponent_player' ||
            controller.activeAsk?.kind === 'any_player') && (
            <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-cw-focus/60 bg-cw-surface-container/92 px-2.5 py-1.5 shadow-cw-panel backdrop-blur-xs">
              {controller.validCandidates
                .filter((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player')
                .map((c) => {
                  const targetPlayer = view.players[c.playerId];
                  if (!targetPlayer) return null;
                  return (
                    <Button
                      key={c.playerId}
                      variant="primary"
                      size="sm"
                      className="h-7 px-2.5 text-xs font-bold"
                      onClick={() => controller.pickTarget(c)}
                    >
                      <span className="max-w-[140px] truncate">{targetPlayer.nickname}</span>
                      <span className="cw-tabular opacity-85">({targetPlayer.lives} HP)</span>
                    </Button>
                  );
                })}
            </div>
          )}

          {/* Token removal confirm pill */}
          {controller.tokenRemovalSpec && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-cw-focus bg-cw-surface-container/95 px-3 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel">
              <span className="cw-tabular">
                Снято: {totalTokenDraft} / {controller.tokenRemovalSpec.min}–{controller.tokenRemovalSpec.max}
              </span>
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={controller.resetTokenDraft}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Сбросить
              </Button>
              <Button variant="primary" size="sm" className="h-7 px-2.5" onClick={controller.confirmTokenDraft}>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Готово
              </Button>
            </div>
          )}

          {/* Damage distribution confirm pill */}
          {controller.damageDistSpec && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-cw-focus bg-cw-surface-container/95 px-3 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel">
              <span className="cw-tabular">
                {controller.damageDistSpec.mode === 'add' && controller.damageDistSpec.totalToAdd !== undefined
                  ? `Урон: ${totalDamageDraft} / ${controller.damageDistSpec.totalToAdd}`
                  : `Всего урона: ${totalDamageDraft}`}
              </span>
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={controller.resetDamageDraft}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Сбросить
              </Button>
              <Button variant="primary" size="sm" className="h-7 px-2.5" onClick={controller.confirmDamageDraft}>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Готово
              </Button>
            </div>
          )}

          {/* Hint / Emote toasts */}
          {hint && (
            <div className="rounded-lg border border-cw-warning/60 bg-cw-surface-elevated/95 px-3 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel">
              {hint}
            </div>
          )}
          {activeEmote && (
            <div className="rounded-lg border border-cw-border/50 bg-cw-surface-elevated/95 px-3 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel">
              <span className="text-cw-primary">{activeEmote.sender}:</span> {activeEmote.text}
            </div>
          )}
        </div>

        {/* Seamless transparent hand overlay centered under the table */}
        {tutorialActive && view.status === 'running' && !isSpectator && (
          <TutorialCoachOverlay view={view} onDismiss={() => setTutorialActive(false)} />
        )}
        {showHand && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 overflow-visible">
            <UnoHand2D
              view={view}
              collapsed={handCollapsed}
              onToggleCollapsed={toggleHand}
              isMainPhase={controller.isMainPhase}
              canDiscardHand={controller.canDiscardHandCard}
              pickHandMode={controller.activeAsk?.kind === 'own_hand_card'}
              unfreezeActive={unfreezeMode !== null}
              validHandIds={validHandIds}
              onPlayCard={controller.playHandCard}
              onDiscardCard={controller.discardHandCard}
              onInspect={controller.inspectCard}
            />
          </div>
        )}
      </div>

      {/* Zone 2: Dedicated right sidebar column */}
      <MatchSidebarV4
        view={view}
        timer={timer}
        isMyTurn={controller.isMyTurn}
        isMainPhase={controller.isMainPhase}
        isSpectator={isSpectator}
        onGoBattle={controller.goBattle}
        onDrawFree={controller.drawFree}
        onDrawExtra={controller.drawExtra}
        onMulligan={controller.mulligan}
        onHeroAbility={controller.activateHeroAbility}
        onSurrender={isSpectator ? onExitToMenu : controller.surrender}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenRules={() => setRulesOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onInspectHero={(heroId) => controller.inspectCard({ cardId: heroId, isHero: true })}
      />

      {/* Lightweight ribbon ONLY for non-board picks & rare fallbacks */}
      <CardRibbonOverlay
        view={view}
        activeAsk={controller.activeAsk}
        validCandidates={controller.validCandidates}
        onPickTarget={controller.pickTarget}
        onChooseWord={controller.chooseWord}
        onInspect={controller.inspectCard}
      />

      {/* Discard pile viewer */}
      <DiscardViewerDialog
        view={view}
        playerId={discardModalPlayer}
        onClose={() => patchUi({ discardModalPlayer: null })}
        onInspect={controller.inspectCard}
      />

      {/* Card detail inspect dialog */}
      <CardDetailDialog
        target={zoomedCard}
        onClose={() => patchUi({ zoomedCard: null })}
      />

      {/* Settings & Rules */}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <RulesDialogV4 open={rulesOpen} onOpenChange={setRulesOpen} defaultTab="gestures" />

      {/* PC Keyboard shortcuts dialog */}
      <Dialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        title="Горячие клавиши"
        className="w-[min(92vw,380px)]"
        footer={
          <Button variant="primary" size="sm" onClick={() => setShortcutsOpen(false)}>
            Понятно
          </Button>
        }
      >
        <div className="flex flex-col gap-2 text-xs text-cw-text-secondary">
          {[
            ['Space', 'Перейти в бой'],
            ['D', 'Добрать карту (бесплатно / −1 ОД)'],
            ['1 / 2 / 3', 'Камера: за ходом / стол / сверху'],
            ['Tab', 'Свернуть / развернуть панель'],
            ['Esc', 'Отменить выбор или закрыть окно'],
            ['ПКМ', 'Увеличить карту или героя'],
            ['?', 'Открыть / скрыть эту шпаргалку'],
          ].map(([key, label]) => (
            <div key={key} className="flex items-center justify-between gap-3 border-b border-cw-border/50 pb-1.5 last:border-b-0 last:pb-0">
              <span className="inline-flex items-center gap-1 rounded border border-cw-border-strong bg-cw-surface-input px-2 py-0.5 font-mono text-[11px] font-bold text-cw-text">
                <Keyboard className="h-3 w-3 text-cw-text-muted" aria-hidden="true" />
                {key}
              </span>
              <span className="text-right font-semibold">{label}</span>
            </div>
          ))}
        </div>
      </Dialog>

      {/* Match finish summary */}
      <MatchFinishOverlayV4
        view={view}
        canRematch={canRematch && !isSpectator}
        onRematch={controller.rematch}
        onOpenReplay={
          latestReplayId
            ? () => {
                void loadReplayById(latestReplayId).then((rep) => {
                  if (rep) setActiveReplay(rep);
                });
              }
            : undefined
        }
        onExitToMenu={onExitToMenu}
      />

      <ReplayViewerDialog replay={activeReplay} onClose={() => setActiveReplay(null)} />

      {/* Floating ghost when dragging a card from the 3D board toward discard */}
      {fieldDragGhost && (() => {
        const meta = catalog.getCard(fieldDragGhost.cardId);
        return (
          <div
            className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2"
            style={{ left: fieldDragGhost.x, top: fieldDragGhost.y }}
          >
            <div
              className="relative w-20 aspect-[63/89] rounded-lg border-2 overflow-hidden shadow-2xl"
              style={{
                borderColor: fieldDragGhost.overDiscard
                  ? fieldDragGhost.allowed
                    ? '#ef4444'
                    : '#f59e0b'
                  : '#EE8B5E',
              }}
            >
              <CardImage
                src={meta?.image}
                alt={meta?.name ?? fieldDragGhost.cardId}
                quality="thumb"
                className="h-full w-full"
              />
            </div>
            {fieldDragGhost.overDiscard && (
              <div
                className="mt-1 rounded-md px-2 py-0.5 text-center text-[10px] font-bold text-cw-text shadow-md whitespace-nowrap"
                style={{ backgroundColor: fieldDragGhost.allowed ? '#991b1b' : '#92400e' }}
              >
                {fieldDragGhost.allowed ? 'В сброс' : 'Нужен «Упрощённый сброс»'}
              </div>
            )}
          </div>
        );
      })()}

      {/* Portrait orientation gate for 3D match */}
      <OrientationGateV4 />
    </div>
  );
}
