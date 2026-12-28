import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import type { TargetChoice } from '@card-wars/protocol';
import { soundEngine } from '../../../sound/SoundEngine';
import { CardDetailDialog, RulesDialogV4, SettingsDialog } from '../../shared/components';
import { Button } from '../../shared/ui';
import {
  subscribeTransportEvents,
  useConnectionStore,
  useMatchUiStore,
} from '../../stores';
import { CardRibbonOverlay } from './CardRibbonOverlay';
import { DiscardViewerDialog } from './DiscardViewerDialog';
import { MatchFinishOverlayV4 } from './MatchFinishOverlayV4';
import { MatchSidebarV4 } from './MatchSidebarV4';
import { OrientationGateV4 } from './OrientationGateV4';
import { BattleSceneV4 } from './scene/BattleSceneV4';
import { UnoHand2D } from './UnoHand2D';
import { useMatchController } from './useMatchController';
import { useMatchStatsTracker } from './useMatchStatsTracker';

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
  const patchUi = useMatchUiStore((s) => s.patch);
  const addEmote = useMatchUiStore((s) => s.addEmote);

  const [handCollapsed, setHandCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  const controller = useMatchController();
  useMatchStatsTracker();

  // Auto-collapse right sidebar on compact mobile landscape viewports
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.innerWidth < 960 || window.innerHeight < 520) {
      patchUi({ sidebarCollapsed: true });
    }
  }, [patchUi]);

  // Listen for live emote / tomato transport events
  useEffect(() => {
    const unsub = subscribeTransportEvents((ev) => {
      if (ev.t === 'emote') {
        const senderName =
          useConnectionStore.getState().view?.players[ev.from]?.nickname ?? ev.from;
        const text = ev.kind === 'dice' ? `Выбросил d6: ${ev.value ?? '?'}` : (ev.text ?? '');
        if (text) {
          addEmote(senderName, text);
          soundEngine.playEmote();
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

  const statusText = tomatoMode
    ? 'Выберите соперника в списке справа, чтобы бросить томат'
    : unfreezeMode
      ? 'Выберите карту в руке для сброса, чтобы разморозить землю'
      : controller.activeAsk
        ? (controller.activeAsk.label ?? targeting?.label ?? 'Выберите цель на столе')
        : view.pending?.player === view.me && view.pending.kind === 'optional'
          ? 'Подтвердите действие над картой (Да / Нет)'
          : view.pending && view.pending.player !== view.me
            ? `Ожидание выбора игрока ${view.players[view.pending.player]?.nickname ?? ''}...`
            : null;

  const canRematch = Boolean(mode === 'offline' || you?.isHost);

  return (
    <div className="relative flex h-dvh w-dvw overflow-hidden bg-cw-surface text-cw-text select-none">
      {/* Left main column: Zone 1 (3D Table) + Zone 3 (Dedicated Hand Tray) */}
      <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {/* Zone 1: 3D Arena centered inside open rectangle (excludes sidebar & hand tray) */}
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <BattleSceneV4
            view={view}
            activeAsk={controller.activeAsk}
            sourceInstanceId={controller.effectiveSourceId}
            validCandidates={controller.validCandidates}
            tokenRemovalSpec={controller.tokenRemovalSpec}
            damageDistSpec={controller.damageDistSpec}
            canDiscardField={controller.canDiscardFieldCard}
            isMainPhase={controller.isMainPhase}
            onInspect={controller.inspectCard}
            onFloop={controller.floopFieldCard}
            onDiscardField={controller.discardFieldCard}
            onPickTarget={(c: TargetChoice) => controller.pickTarget(c)}
            onToggleToken={controller.toggleTokenDraft}
            onResolveOptional={controller.resolveOptional}
            onAdjustDamage={controller.adjustDamageDraft}
            onToggleHand={toggleHand}
          />

          {/* Top minimal floating status & diegetic confirm pills centered over Zone 1 */}
          <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex flex-col items-center gap-1.5 px-3">
            {statusText && (
              <div className="pointer-events-auto flex max-w-[min(90%,560px)] items-center gap-2 rounded-full border border-cw-border-strong bg-cw-surface-container/92 px-3.5 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel backdrop-blur-xs">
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
              <div className="rounded-lg border border-cw-border-strong bg-cw-surface-elevated/95 px-3 py-1.5 text-xs font-bold text-cw-text shadow-cw-panel">
                <span className="text-cw-primary">{activeEmote.sender}:</span> {activeEmote.text}
              </div>
            )}
          </div>
        </div>

        {/* Zone 3: Dedicated bottom hand tray (overflow-visible lets hovered card magnify upward!) */}
        {view.status === 'running' && view.myHand.length > 0 && (
          <div className="relative z-30 shrink-0 overflow-visible">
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
        onGoBattle={controller.goBattle}
        onDrawExtra={controller.drawExtra}
        onHeroAbility={controller.activateHeroAbility}
        onSurrender={controller.surrender}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenRules={() => setRulesOpen(true)}
        onInspectHero={(heroId) => controller.inspectCard({ cardId: heroId, isHero: true })}
      />

      {/* Lightweight ribbon ONLY for non-board picks & mulligan */}
      <CardRibbonOverlay
        view={view}
        activeAsk={controller.activeAsk}
        validCandidates={controller.validCandidates}
        onKeepHand={controller.keepHand}
        onMulligan={controller.mulligan}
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

      {/* Match finish summary */}
      <MatchFinishOverlayV4
        view={view}
        canRematch={canRematch}
        onRematch={controller.rematch}
        onExitToMenu={onExitToMenu}
      />

      {/* Portrait orientation gate for 3D match */}
      <OrientationGateV4 />
    </div>
  );
}
