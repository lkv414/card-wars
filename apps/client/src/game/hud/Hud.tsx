import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { catalog } from '@card-wars/content';
import type { TargetChoice } from '@card-wars/protocol';
import {
  cancelLaneCloseUp,
  isPossumDiscardPending,
  sendCommand,
  setUi,
  toggleHandCollapsed,
  useGame,
} from '../../store';
import { pick, resolveTokenRemovalSpec, selectActiveAsk, startForPending } from '../targeting';
import { CardZoomModal } from './CardZoomModal';
import { MatchFinishOverlay, OrientationGate } from './DiegeticHud';
import { soundEngine } from '../../sound/SoundEngine';
import { IconChat } from '../../components/Icons';
import {
  AnchoredPromptLayer,
  SHOWCASE_ASK_KINDS,
  findBoardCardStats,
} from './AnchoredPromptLayer';
import { CardShowcaseOverlay } from './CardShowcaseOverlay';

/** HUD поверх 3D-канваса (docs/UI.md «Панель игрока»): всё кнопочное — DOM. */
export function Hud({ code }: { code: string }) {
  const view = useGame((s) => s.view)!;
  const error = useGame((s) => s.error);
  const hint = useGame((s) => s.hint);
  const timer = useGame((s) => s.timer);
  const handCollapsed = useGame((s) => s.ui.handCollapsed);
  const targeting = useGame((st) => st.ui.targeting);
  const activeEmote = useGame((st) => st.ui.activeEmote);
  const tomatoSplats = useGame((st) => st.ui.tomatoSplats);
  const unfreezeMode = useGame((st) => st.ui.unfreezeMode);
  const eventsLog = useGame((st) => st.eventsLog);
  const me = view.players[view.me]!;

  const [triggerToast, setTriggerToast] = useState<string | null>(null);
  const [visibleDiscardOpen, setVisibleDiscardOpen] = useState(false);
  const [possumShowcaseOpen, setPossumShowcaseOpen] = useState(false);
  const lastEventCountRef = useRef(eventsLog.length);
  const lastTokenRemovalKeyRef = useRef('');

  useEffect(() => {
    if (eventsLog.length <= lastEventCountRef.current) {
      lastEventCountRef.current = eventsLog.length;
      return;
    }
    const fresh = eventsLog.slice(lastEventCountRef.current);
    lastEventCountRef.current = eventsLog.length;
    const interesting = fresh.find(
      (ev) =>
        ev.type === 'hero_ability_used' ||
        ev.type === 'spell_cast' ||
        ev.type === 'floop_used' ||
        ev.type === 'cards_revealed',
    );
    if (!interesting) return;
    let label = '';
    if (interesting.type === 'hero_ability_used') {
      const playerId = String(interesting.player ?? '');
      const players = useGame.getState().view?.players;
      const hid = String(interesting.heroId ?? players?.[playerId]?.heroId ?? '');
      const hero = catalog.getHero(hid);
      label = `Герой: ${hero?.name ?? hid}`;
    } else if (interesting.type === 'spell_cast') {
      const cid = String(interesting.cardId ?? '');
      const card = catalog.getCard(cid);
      label = `Заклинание: ${card?.name ?? cid}`;
    } else if (interesting.type === 'floop_used') {
      const cid = String(interesting.cardId ?? '');
      const card = catalog.getCard(cid);
      label = `Флюп: ${card?.name ?? cid}`;
    } else if (interesting.type === 'cards_revealed') {
      const rawIds = interesting.cardIds;
      const cardIds = Array.isArray(rawIds) ? rawIds.filter((x): x is string => typeof x === 'string') : [];
      const names = cardIds.map((cid) => catalog.getCard(cid)?.name ?? cid).filter(Boolean);
      if (names.length > 0) {
        label = `Раскрыто: ${names.join(', ')}`;
      }
    }
    if (!label) return;
    setTriggerToast(label);
    const id = window.setTimeout(() => setTriggerToast(null), 2000);
    return () => window.clearTimeout(id);
  }, [eventsLog]);

  // Sync pending -> targeting cleanly on (pending.player, askIndex, kind, instanceId)
  const pendingPlayer = view.pending?.player ?? null;
  const pendingAskIndex = view.pending?.askIndex ?? null;
  const pendingKind = view.pending?.kind ?? null;
  const pendingInstanceId = view.pending?.instanceId ?? null;
  const pendingCardId = view.pending?.cardId ?? null;
  const pendingAbilityIndex = view.pending?.abilityIndex ?? null;

  useEffect(() => {
    const ui = useGame.getState().ui;
    if (
      view.pending &&
      view.pending.player === view.me &&
      (view.pending.kind === 'target' || view.pending.kind === 'effect_step')
    ) {
      const next = startForPending(view, view.pending);
      const cur = ui.targeting;
      const samePending =
        cur?.mode === 'pending' &&
        cur.sourceInstanceId === (view.pending.instanceId ?? null) &&
        cur.askIndex === (view.pending.askIndex ?? 0) &&
        cur.label === (next?.label ?? '');
      if (next && !samePending) {
        setUi({ targeting: next });
      } else if (!next && cur?.mode === 'pending') {
        setUi({ targeting: null });
      }
    } else if (ui.targeting?.mode === 'pending') {
      setUi({ targeting: null });
    }
  }, [
    view,
    pendingPlayer,
    pendingAskIndex,
    pendingKind,
    pendingInstanceId,
    pendingCardId,
    pendingAbilityIndex,
  ]);

  const activeAsk = useMemo(() => selectActiveAsk(view, targeting), [view, targeting]);

  // Auto-reset showcaseMinimized & visibleDiscardOpen on pending/targeting step changes
  const targetingKey = targeting
    ? `${targeting.mode}:${targeting.askIndex}:${targeting.sourceInstanceId ?? ''}`
    : '';
  useEffect(() => {
    setVisibleDiscardOpen(false);
    setPossumShowcaseOpen(false);
    if (useGame.getState().ui.showcaseMinimized) {
      setUi({ showcaseMinimized: false });
    }
  }, [pendingPlayer, pendingAskIndex, pendingKind, pendingInstanceId, targetingKey]);

  // Keep damageDraft initialized/cleared in sync with damage_distribution ask
  const activeAskKind = activeAsk?.kind ?? null;
  const distTargetKey = (view.pending?.damageDistribution?.targetIds ?? []).join(',');
  useEffect(() => {
    const ui = useGame.getState().ui;
    if (activeAskKind !== 'damage_distribution') {
      if (ui.damageDraft !== null || ui.damageInputStep !== 1) {
        setUi({ damageDraft: null, damageInputStep: 1 });
      }
      return;
    }
    const targetIds =
      view.pending?.damageDistribution?.targetIds ??
      me.zones.flatMap((z) => (z.creature ? [z.creature.instanceId] : []));
    const cur = ui.damageDraft;
    const isStale =
      cur === null ||
      Object.keys(cur).length !== targetIds.length ||
      targetIds.some((id) => cur[id] === undefined);
    if (isStale) {
      const initial: Record<string, number> = {};
      for (const id of targetIds) {
        const card = findBoardCardStats(view, id);
        if (card) initial[id] = card.damage;
      }
      setUi({ damageDraft: initial, damageInputStep: 1 });
    }
  }, [activeAskKind, distTargetKey, view, me.zones]);

  // Keep tokenRemovalDraft & laneCloseUp in sync with token_removal ask
  const tokenRemovalSourceId = view.pending?.player === view.me
    ? (view.pending.instanceId ?? null)
    : (targeting?.sourceInstanceId ?? null);
  const tokenRemovalCollected = useMemo(
    () => (!view.pending && targeting?.mode === 'active' ? targeting.collected : []),
    [view.pending, targeting],
  );
  const tokenRemovalSpec = useMemo(
    () =>
      activeAskKind === 'token_removal'
        ? resolveTokenRemovalSpec(view, activeAsk, tokenRemovalSourceId, tokenRemovalCollected)
        : null,
    [activeAskKind, view, activeAsk, tokenRemovalSourceId, tokenRemovalCollected],
  );
  const tokenRemovalKey = activeAskKind === 'token_removal'
    ? `${pendingPlayer ?? ''}:${pendingAskIndex ?? ''}:${pendingInstanceId ?? ''}:${targetingKey}`
    : '';

  useEffect(() => {
    const ui = useGame.getState().ui;
    if (activeAskKind !== 'token_removal' || !tokenRemovalSpec) {
      lastTokenRemovalKeyRef.current = '';
      if (ui.tokenRemovalDraft !== null || ui.laneCloseUp !== null) {
        setUi({ tokenRemovalDraft: null, laneCloseUp: null });
      }
      return;
    }

    const hasPlayerTarget = tokenRemovalSpec.targets.some((t) => t.kind === 'player');
    const laneMap = new Map<string, { playerId: string; zone: number }>();
    for (const t of tokenRemovalSpec.targets) {
      if (t.zone !== undefined) {
        laneMap.set(`${t.playerId}:${t.zone}`, { playerId: t.playerId, zone: t.zone });
      }
    }
    const autoLane = !hasPlayerTarget && laneMap.size === 1 ? [...laneMap.values()][0]! : null;

    if (tokenRemovalKey !== lastTokenRemovalKeyRef.current) {
      lastTokenRemovalKeyRef.current = tokenRemovalKey;
      setUi({
        tokenRemovalDraft: {
          removals: [],
          mode: tokenRemovalSpec.mode,
          tokenTypes: tokenRemovalSpec.tokenTypes,
          min: tokenRemovalSpec.min,
          max: tokenRemovalSpec.max,
        },
        laneCloseUp: autoLane,
      });
    } else if (ui.tokenRemovalDraft === null) {
      setUi({
        tokenRemovalDraft: {
          removals: [],
          mode: tokenRemovalSpec.mode,
          tokenTypes: tokenRemovalSpec.tokenTypes,
          min: tokenRemovalSpec.min,
          max: tokenRemovalSpec.max,
        },
      });
    }
  }, [activeAskKind, tokenRemovalKey, tokenRemovalSpec]);

  const laneCloseUpActive = useGame((s) => s.ui.laneCloseUp !== null);
  useEffect(() => {
    if (!laneCloseUpActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const ui = useGame.getState().ui;
      if (ui.zoomedCard !== null || ui.discardModalPlayer !== null) return;
      e.preventDefault();
      cancelLaneCloseUp();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [laneCloseUpActive]);
  // Auto-exit unfreezeMode when phase/pending/frozen state invalidates it, or on Escape
  const myMain =
    view.status === 'running' &&
    view.phase === 'main' &&
    view.activePlayers.includes(view.me) &&
    !me.battleReady;
  const unfreezeZoneFrozen = unfreezeMode ? Boolean(me.lands[unfreezeMode.zone]?.frozen) : false;

  useEffect(() => {
    if (!unfreezeMode) return;
    if (!myMain || view.pending !== null || !unfreezeZoneFrozen) {
      setUi({ unfreezeMode: null });
    }
  }, [unfreezeMode, myMain, view.pending, unfreezeZoneFrozen]);

  useEffect(() => {
    if (!unfreezeMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const ui = useGame.getState().ui;
      if (ui.zoomedCard !== null || ui.discardModalPlayer !== null) return;
      e.preventDefault();
      setUi({ unfreezeMode: null });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [unfreezeMode]);

  const targetingPick = useCallback(
    (candidate: TargetChoice) => {
      const ui = useGame.getState().ui;
      if (!ui.targeting) {
        if (view.pending?.player === view.me) {
          soundEngine.playCardSelect();
          sendCommand({ type: 'resolve_choice', player: view.me, answer: { targets: [candidate] } });
        }
        return;
      }
      const result = pick(view, ui.targeting, candidate);
      if (!result.accepted) {
        soundEngine.playError();
        return;
      }
      soundEngine.playCardSelect();
      if (result.command) {
        sendCommand(result.command);
        setUi({ targeting: result.nextState ?? null });
      } else if (result.nextState) {
        setUi({ targeting: result.nextState });
      }
    },
    [view],
  );

  const submitChoice = useCallback(
    (candidate: TargetChoice) => {
      if (useGame.getState().ui.targeting) {
        targetingPick(candidate);
        return;
      }
      if (view.pending?.player === view.me) {
        soundEngine.playCardSelect();
        sendCommand({ type: 'resolve_choice', player: view.me, answer: { targets: [candidate] } });
      }
    },
    [targetingPick, view.me, view.pending?.player],
  );

  const possumDiscard = isPossumDiscardPending(view);
  const showcaseOwned =
    (view.pending?.player === view.me && view.myPeek.length > 0) ||
    (!possumDiscard && SHOWCASE_ASK_KINDS.has(activeAsk?.kind ?? '')) ||
    (possumDiscard && possumShowcaseOpen) ||
    (activeAsk?.kind === 'visible_card' && visibleDiscardOpen);

  return (
    <div className="hud hud-viewport-overlay">
      {/* Tomato Splatter Screen Overlay */}
      {tomatoSplats.length > 0 && (
        <div className="cw-tomato-splat-layer" aria-hidden="true">
          {tomatoSplats.map((sp) => (
            <svg
              key={sp.id}
              className="cw-tomato-splat"
              viewBox="0 0 120 120"
              style={{
                left: `${sp.x}%`,
                top: `${sp.y}%`,
                transform: `translate(-50%, -50%) rotate(${sp.rot}deg) scale(${sp.scale})`,
              }}
            >
              <path
                d="M60 12 C69 22, 84 10, 92 26 C100 40, 114 38, 108 56 C103 72, 115 86, 98 96 C82 105, 75 116, 58 108 C42 100, 26 112, 20 94 C14 78, 4 70, 14 54 C24 38, 14 22, 32 18 C46 14, 52 4, 60 12 Z"
                fill="#d92626"
                fillOpacity="0.86"
                stroke="#7f1d1d"
                strokeWidth="3"
              />
              <circle cx="18" cy="24" r="5" fill="#e53e3e" fillOpacity="0.85" />
              <circle cx="102" cy="98" r="6" fill="#e53e3e" fillOpacity="0.85" />
              <circle cx="96" cy="22" r="4" fill="#dc2626" fillOpacity="0.85" />
              <ellipse cx="48" cy="46" rx="7" ry="4" fill="#fca5a5" fillOpacity="0.55" />
            </svg>
          ))}
        </div>
      )}

      {/* Comic speech bubble for taunts / emotes */}
      {activeEmote && (
        <div className="hud-emote-bubble" role="status" aria-live="polite">
          <span className="hud-emote-emoji">{activeEmote.emoji || <IconChat size={16} />}</span>
          <div className="hud-emote-text-group">
            <span className="hud-emote-sender">{activeEmote.sender}</span>
            <span className="hud-emote-message">«{activeEmote.text}»</span>
          </div>
        </div>
      )}

      {triggerToast && (
        <div
          className="hud-trigger-toast cw-felt-box"
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 55,
            padding: '6px 14px',
            fontSize: 13,
            fontWeight: 700,
            pointerEvents: 'none',
          }}
        >
          {triggerToast}
        </div>
      )}

      {timer?.paused && (
        <div className="hud-pause-banner cw-felt-box" role="status" aria-live="polite">
          <b>Игра на паузе:</b> ожидание возврата отключённого игрока
        </div>
      )}

      {error && (
        <div className="error-line hud-error" role="alert">
          {error.message}
        </div>
      )}
      {hint && (
        <div className="hud-hint" role="status" aria-live="polite">
          {hint}
        </div>
      )}

      <AnchoredPromptLayer
        view={view}
        activeAsk={activeAsk}
        targeting={targeting}
        showcaseActive={showcaseOwned}
        onSubmitChoice={submitChoice}
        onOpenVisibleDiscard={() => setVisibleDiscardOpen(true)}
        onOpenPossumHand={() => setPossumShowcaseOpen(true)}
      />

      <CardShowcaseOverlay
        view={view}
        activeAsk={activeAsk}
        targeting={targeting}
        visibleDiscardOpen={visibleDiscardOpen}
        onCloseVisibleDiscard={() => setVisibleDiscardOpen(false)}
        possumShowcaseOpen={possumShowcaseOpen}
        onClosePossumShowcase={() => setPossumShowcaseOpen(false)}
        onSubmitChoice={submitChoice}
      />

      {view.status === 'finished' && <MatchFinishOverlay view={view} code={code} />}

      {view.status === 'mulligan' && (
        <div className="hud-mobile-mulligan-bar cw-felt-box" role="region" aria-label="Стартовая рука">
          {me.mulliganDecision ? (
            <span className="hint">
              Выбрано: <b>{me.mulliganDecision === 'keep' ? 'Оставить' : 'Перемешать'}</b> · ждём остальных...
            </span>
          ) : (
            <>
              <button
                className="cw-btn-3d btn-green btn-sm"
                onClick={() => {
                  soundEngine.playCardSelect();
                  sendCommand({ type: 'keep_hand', player: view.me });
                }}
              >
                Оставить
              </button>
              <button
                className="cw-btn-3d btn-orange btn-sm"
                onClick={() => {
                  soundEngine.playCardDraw();
                  sendCommand({ type: 'mulligan', player: view.me });
                }}
              >
                Перемешать
              </button>
            </>
          )}
        </div>
      )}

      {/* Кнопка сворачивания/разворачивания руки */}
      {view.status === 'running' && view.myHand.length > 0 && (
        <div className={`hud-hand-control-overlay ${handCollapsed ? 'is-collapsed' : ''}`}>
          <button
            className={`hud-hand-toggle-btn cw-btn-3d btn-paper btn-sm ${handCollapsed ? 'collapsed' : ''}`}
            onClick={() => {
              soundEngine.playButtonClick();
              toggleHandCollapsed();
            }}
            title="Скрыть/показать карты руки (H)"
          >
            <span className="btn-icon">{handCollapsed ? '▲' : '▼'}</span>
            <span className="btn-text">{handCollapsed ? `Рука (${view.myHand.length})` : 'Свернуть'}</span>
          </button>
        </div>
      )}

      <OrientationGate />
      <CardZoomModal />
    </div>
  );
}
