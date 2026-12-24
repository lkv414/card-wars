import { useEffect, useRef, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import type { HeroData } from '@card-wars/content';
import { catalog } from '@card-wars/content';
import { useQuality } from '../../quality';
import {
  sendCommand,
  sendEmote,
  setQuality,
  setUi,
  showHint,
  snapCameraPlayer,
  toggleTomatoMode,
  useGame,
} from '../../store';
import { startForActive } from '../targeting';
import { heroImageOf, heroNameOf } from './names';
import { soundEngine } from '../../sound/SoundEngine';
import { CwDialog } from '../../components/CwDialog';
import { RulesDialog } from '../../components/RulesDialog';
import {
  IconBolt,
  IconCards,
  IconChat,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconCrown,
  IconDice,
  IconDownload,
  IconFlag,
  IconHeart,
  IconHome,
  IconRefresh,
  IconScroll,
  IconSearch,
  IconSkull,
  IconSparkles,
  IconStar,
  IconSword,
  IconTarget,
  IconUsers,
} from '../../components/Icons';

const EMOTE_LINES = [
  { id: 'floop', label: '«Флюпни это!»', text: 'Флюпни это!' },
  { id: 'good_move', label: '«Хороший ход!»', text: 'Хороший ход!' },
  { id: 'invincible', label: '«Я непобедим!»', text: 'Я непобедим!' },
  { id: 'oops', label: '«Ой...»', text: 'Ой...' },
  { id: 'thinking', label: '«Дай подумать...»', text: 'Дай подумать...' },
  { id: 'surrender', label: '«Сдавайся!»', text: 'Сдавайся!' },
  { id: 'pancakes', label: '«Блин блинский!»', text: 'Блин блинский!' },
  { id: 'dice', label: 'Бросить кубик', text: 'бросает кубик' },
  { id: 'tomato', label: 'Помидор', text: 'бросает помидор!' },
] as const;

function renderEmoteIcon(id: (typeof EMOTE_LINES)[number]['id']) {
  switch (id) {
    case 'floop':
      return <IconRefresh size={14} />;
    case 'good_move':
      return <IconStar size={14} />;
    case 'invincible':
      return <IconCrown size={14} />;
    case 'surrender':
      return <IconSword size={14} />;
    case 'dice':
      return <IconDice size={14} />;
    case 'tomato':
      return <IconTarget size={14} />;
    default:
      return <IconChat size={14} />;
  }
}

export interface HudSidebarProps {
  code: string;
}

function phaseRu(phase: string): string {
  return phase === 'main' ? 'Основная' : phase === 'combat' ? 'Бой' : 'Добор';
}

interface HeroAbilityStatus {
  isActive: boolean;
  canActivate: boolean;
  tone: 'ready' | 'used' | 'no-actions' | 'wait' | 'passive';
  label: string;
  tooltip: string;
}

function getHeroAbilityStatus(params: {
  hero: HeroData | undefined;
  usesThisTurn: number;
  oncePerGameUsed: boolean;
  actions: number;
  myMain: boolean;
  battleReady: boolean;
  hasPending: boolean;
  matchRunning: boolean;
  eliminated: boolean;
}): HeroAbilityStatus {
  const {
    hero,
    usesThisTurn,
    oncePerGameUsed,
    actions,
    myMain,
    battleReady,
    hasPending,
    matchRunning,
    eliminated,
  } = params;
  const allAbilities = [
    ...(hero?.ability ? [hero.ability] : []),
    ...(hero?.abilities ?? []),
  ];
  const ability = allAbilities.find((a) => a.kind === 'active') ?? allAbilities[0];
  if (!ability) {
    return {
      isActive: false,
      canActivate: false,
      tone: 'passive',
      label: 'Герой',
      tooltip: 'Нажмите для осмотра карты героя',
    };
  }

  if (ability.kind !== 'active') {
    const isUsed = Boolean(
      (ability.oncePerGame && oncePerGameUsed) || (ability.oncePerTurn && usesThisTurn >= 1),
    );
    const baseLabel = ability.trigger ? 'Триггер' : 'Пассив';
    return {
      isActive: false,
      canActivate: false,
      tone: 'passive',
      label: isUsed ? `${baseLabel} · Использовано` : baseLabel,
      tooltip: ability.text
        ? `${ability.text} — нажмите для осмотра карты героя`
        : 'Нажмите для осмотра карты героя',
    };
  }

  const cost = ability.cost ?? 0;
  const costPart = cost > 0 ? `−${cost} д.` : '0 д.';
  const exhausted = Boolean(
    (ability.oncePerGame && oncePerGameUsed) ||
      (ability.oncePerTurn && usesThisTurn >= 1) ||
      (ability.maxUsesPerTurn !== undefined && usesThisTurn >= ability.maxUsesPerTurn),
  );
  if (exhausted) {
    return {
      isActive: true,
      canActivate: false,
      tone: 'used',
      label: 'Использовано',
      tooltip: ability.oncePerGame
        ? 'Способность героя уже использована в этом матче'
        : 'Способность героя уже использована в этом ходу',
    };
  }
  if (!matchRunning || eliminated) {
    return {
      isActive: true,
      canActivate: false,
      tone: 'wait',
      label: cost > 0 ? `Ожидание · ${costPart}` : 'Ожидание',
      tooltip: 'Способность доступна во время основной фазы вашего хода',
    };
  }
  if (hasPending) {
    return {
      isActive: true,
      canActivate: false,
      tone: 'wait',
      label: 'Ожидание выбора',
      tooltip: 'Сначала завершите текущий выбор',
    };
  }
  if (!myMain || battleReady) {
    return {
      isActive: true,
      canActivate: false,
      tone: 'wait',
      label: battleReady ? 'В бою' : cost > 0 ? `Ждите ход · ${costPart}` : 'Ждите ход',
      tooltip: battleReady
        ? 'Вы уже готовы к бою'
        : 'Способность доступна только в основную фазу вашего хода',
    };
  }
  if (actions < cost) {
    return {
      isActive: true,
      canActivate: false,
      tone: 'no-actions',
      label: `Мало действий (${cost} д.)`,
      tooltip: `Не хватает действий: требуется ${cost}`,
    };
  }

  const usesSuffix =
    ability.maxUsesPerTurn !== undefined && ability.maxUsesPerTurn > 1
      ? ` (${usesThisTurn}/${ability.maxUsesPerTurn})`
      : '';
  return {
    isActive: true,
    canActivate: true,
    tone: 'ready',
    label: `Готово · ${costPart}${usesSuffix}`,
    tooltip: ability.text
      ? `Применить способность героя: ${ability.text}`
      : 'Применить способность героя',
  };
}

function TimerBadge({ remainingMs, isPulsing }: { remainingMs: number; isPulsing?: boolean }) {
  const [now, setNow] = useState(Date.now());
  const anchor = useRef({ remainingMs, at: Date.now() });
  useEffect(() => {
    anchor.current = { remainingMs, at: Date.now() };
    setNow(Date.now());
  }, [remainingMs]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, anchor.current.remainingMs - (now - anchor.current.at));
  const seconds = Math.ceil(left / 1000);
  return (
    <span className={`hud-timer-badge ${left < 15_000 ? 'low' : ''} ${isPulsing ? 'timer-hurry-pulse' : ''}`}>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function downloadJournal(journal: string[], code: string): () => void {
  return () => {
    const blob = new Blob([journal.join('\r\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `card-wars-${code}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };
}

/**
 * Dedicated right-hand action sidebar (Split-Screen layout):
 * Consolidates all game HUD elements (room info, player status, roster, turn actions, history, emotes)
 * so that the 3D game arena remains 100% clean and unobstructed.
 */
export function HudSidebar({ code }: HudSidebarProps) {
  const view = useGame((s) => s.view)!;
  const journalOpen = useGame((s) => s.ui.journalOpen);
  const quality = useQuality((s) => s.quality);
  const cameraSnap = useGame((s) => s.ui.cameraSnap);
  const timer = useGame((s) => s.timer);

  const me = view.players[view.me]!;
  const myTurn = view.activePlayers.includes(view.me) && view.status === 'running';
  const myMain = myTurn && view.phase === 'main';

  const myTeam = me.teamId ? view.teams?.[me.teamId] ?? null : null;
  const is2v2 = view.mode === 'teams' && Boolean(myTeam);
  const teammateId = is2v2 ? myTeam?.playerIds.find((id) => id !== view.me) : null;
  const teammate = teammateId ? view.players[teammateId] : null;
  const teamReadyCount = (me.battleReady ? 1 : 0) + (teammate?.battleReady ? 1 : 0);

  const [isHurryPulsing, setIsHurryPulsing] = useState(false);
  const triggerHurryPulse = () => {
    setIsHurryPulsing(true);
    setTimeout(() => setIsHurryPulsing(false), 1600);
  };

  const [lastReadJournalLen, setLastReadJournalLen] = useState(() => view.journal.length);
  const unreadCount = journalOpen ? 0 : Math.max(0, view.journal.length - lastReadJournalLen);

  useEffect(() => {
    if (journalOpen) {
      setLastReadJournalLen(view.journal.length);
    }
  }, [journalOpen, view.journal.length]);

  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-height: 540px), (max-width: 768px)').matches
      : false,
  );
  const [desktopCollapsed, setDesktopCollapsed] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('cw-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [emotesOpen, setEmotesOpen] = useState(false);
  const [surrenderModalOpen, setSurrenderModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [heroImgError, setHeroImgError] = useState(false);
  const tomatoMode = useGame((st) => st.ui.tomatoMode);

  const sidebarRef = useRef<HTMLElement>(null);
  const expandBtnRef = useRef<HTMLButtonElement>(null);
  const mobileCloseBtnRef = useRef<HTMLButtonElement>(null);
  const emoteBtnRef = useRef<HTMLButtonElement>(null);
  const emotesPopoverRef = useRef<HTMLDivElement>(null);
  const lastHeroTapRef = useRef<number>(0);
  const wasDrawerOpenRef = useRef(false);
  const wasEmotesOpenRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-height: 540px), (max-width: 768px)');
    const sync = () => {
      setIsCompactViewport(mq.matches);
      if (!mq.matches) setMobileDrawerOpen(false);
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const isCollapsedStrip = isCompactViewport ? !mobileDrawerOpen : desktopCollapsed;
  const isDrawerDialog = isCompactViewport && mobileDrawerOpen;

  const toggleJournal = () => {
    soundEngine.playButtonClick();
    if (isCollapsedStrip || !journalOpen) {
      setLastReadJournalLen(view.journal.length);
      setUi({ journalOpen: true });
      if (isCompactViewport && !mobileDrawerOpen) {
        setMobileDrawerOpen(true);
      } else if (!isCompactViewport && desktopCollapsed) {
        setDesktopCollapsed(false);
      }
    } else {
      setUi({ journalOpen: false });
    }
  };

  useEffect(() => {
    setHeroImgError(false);
  }, [me.heroId]);

  const toggleDesktopCollapse = () => {
    soundEngine.playButtonClick();
    setDesktopCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('cw-sidebar-collapsed', next ? '1' : '0');
        }
      } catch {}
      return next;
    });
  };

  // Auto-open sidebar on match start mulligan if user had it collapsed
  useEffect(() => {
    if (view.status === 'mulligan' && desktopCollapsed) {
      setDesktopCollapsed(false);
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('cw-sidebar-collapsed', '0');
        }
      } catch {}
    }
  }, [view.status, desktopCollapsed]);

  // Focus management, Tab trap & inert handling for compact overlay drawer
  useEffect(() => {
    if (isDrawerDialog) {
      wasDrawerOpenRef.current = true;
      const arena = document.querySelector<HTMLElement>('.game-3d-main');
      if (arena) arena.inert = true;
      requestAnimationFrame(() => {
        mobileCloseBtnRef.current?.focus();
      });
      return () => {
        if (arena) arena.inert = false;
      };
    }
    if (wasDrawerOpenRef.current) {
      wasDrawerOpenRef.current = false;
      requestAnimationFrame(() => {
        expandBtnRef.current?.focus();
      });
    }
  }, [isDrawerDialog]);

  // Focus management for Emotes popover
  useEffect(() => {
    if (emotesOpen) {
      wasEmotesOpenRef.current = true;
      requestAnimationFrame(() => {
        const firstBtn = emotesPopoverRef.current?.querySelector<HTMLElement>('button:not(:disabled)');
        firstBtn?.focus();
      });
      return;
    }
    if (wasEmotesOpenRef.current) {
      wasEmotesOpenRef.current = false;
      requestAnimationFrame(() => {
        emoteBtnRef.current?.focus();
      });
    }
  }, [emotesOpen]);

  // Keyboard accessibility: Escape & Tab focus containment for open drawer/emotes
  useEffect(() => {
    if (!emotesOpen && !isDrawerDialog) return;
    const trapFocus = (container: HTMLElement | null, e: KeyboardEvent) => {
      if (!container || e.key !== 'Tab') return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (!container.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (emotesOpen) {
          e.preventDefault();
          e.stopPropagation();
          setEmotesOpen(false);
          return;
        }
        if (isDrawerDialog) {
          e.preventDefault();
          e.stopPropagation();
          setMobileDrawerOpen(false);
          return;
        }
      }
      if (emotesOpen) {
        trapFocus(emotesPopoverRef.current, e);
      } else if (isDrawerDialog) {
        trapFocus(sidebarRef.current, e);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [emotesOpen, isDrawerDialog]);

  const handleEmoteSelect = (item: (typeof EMOTE_LINES)[number]) => {
    if (item.id === 'tomato') {
      soundEngine.playButtonClick();
      toggleTomatoMode();
      setEmotesOpen(false);
      return;
    }
    soundEngine.playEmote();
    if (item.id === 'dice') {
      sendEmote('dice');
    } else {
      sendEmote('phrase', item.text);
    }
    setEmotesOpen(false);
  };

  const battleBtnDisabled =
    !myMain || (is2v2 && me.battleReady) || view.status !== 'running';

  const battleBtnText = (() => {
    if (view.status === 'finished') return 'Окончено';
    if (view.status === 'mulligan') return 'Муллиган';
    if (view.phase === 'combat') return 'Фаза боя';
    if (!myTurn) {
      const activeNick = view.activePlayers.map((id) => view.players[id]?.nickname ?? id).join(', ');
      return activeNick ? `Ход: ${activeNick}` : 'Ожидание';
    }
    if (is2v2) {
      return me.battleReady ? 'Готов' : 'В бой (готов)';
    }
    return 'В бой';
  })();

  const phaseLabel = phaseRu(view.phase);
  const actionsSpent = myMain && me.actions === 0 && (!is2v2 || !me.battleReady);
  const myHero = catalog.getHero(me.heroId);
  const heroName = heroNameOf(me.heroId);
  const heroImage = heroImageOf(me.heroId);
  const heroAbilityText = myHero?.ability?.text ?? myHero?.text ?? '';
  const heroStatus = getHeroAbilityStatus({
    hero: myHero,
    usesThisTurn: me.heroAbilityUsesThisTurn,
    oncePerGameUsed: me.heroOncePerGameUsed,
    actions: me.actions,
    myMain,
    battleReady: me.battleReady,
    hasPending: Boolean(view.pending),
    matchRunning: view.status === 'running',
    eliminated: me.eliminated,
  });

  const openHeroZoom = () => {
    soundEngine.playModalOpen();
    setUi({ zoomedCard: { cardId: me.heroId, isHero: true } });
  };

  const handleHeroPortraitClick = () => {
    if (!heroStatus.isActive) {
      openHeroZoom();
      return;
    }
    if (!heroStatus.canActivate) return;
    soundEngine.playButtonClick();
    const state = startForActive(view, 'hero_ability', null, me.heroId);
    if (state) {
      setUi({ targeting: state });
    } else {
      sendCommand({ type: 'hero_ability', player: view.me });
    }
    setMobileDrawerOpen(false);
  };

  const handleHeroPhotoTap = () => {
    const now = performance.now();
    if (now - lastHeroTapRef.current <= 320) {
      lastHeroTapRef.current = 0;
      openHeroZoom();
      return;
    }
    lastHeroTapRef.current = now;
    handleHeroPortraitClick();
  };

  return (
    <>
      {/* Reserve right-edge strip width so opening compact overlay drawer never resizes/shifts the 3D canvas */}
      {isDrawerDialog && <div className="hud-compact-rail-spacer" aria-hidden="true" />}

      {/* Compact/mobile slide-over backdrop */}
      {isDrawerDialog && (
        <div
          className="hud-sidebar-backdrop"
          onClick={() => setMobileDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Dedicated Right Action Sidebar (slim 52px square strip on compact screens + clean overlay drawer) */}
      <aside
        ref={sidebarRef}
        className={`game-sidebar hud-sidebar cw-sidebar-felt ${isCollapsedStrip ? 'collapsed' : ''} ${
          isCompactViewport ? 'is-compact' : ''
        } ${isDrawerDialog ? 'mobile-open' : ''}`}
        role={isDrawerDialog ? 'dialog' : undefined}
        aria-modal={isDrawerDialog ? 'true' : undefined}
        aria-label="Панель действий матча"
      >
        {/* Header: Room Code, Round/Turn, Quality HD/SD, Single Collapse/Close Button */}
        <div className="hud-sidebar-header">
          {isCollapsedStrip ? (
            <div className="hud-sidebar-collapsed-head">
              <button
                ref={expandBtnRef}
                type="button"
                className="hud-sidebar-toggle-btn is-expand-btn"
                onClick={() => {
                  if (isCompactViewport) {
                    soundEngine.playButtonClick();
                    setMobileDrawerOpen(true);
                  } else {
                    toggleDesktopCollapse();
                  }
                }}
                title="Развернуть панель"
                aria-label="Развернуть панель действий"
                aria-expanded={isCompactViewport ? mobileDrawerOpen : !desktopCollapsed}
              >
                <IconChevronLeft size={16} />
              </button>
              <div
                className="hud-collapsed-vitals"
                aria-label={`Жизни ${me.lives}, действия ${me.actions}`}
                title={`HP: ${me.lives} · Действия: ${me.actions}`}
              >
                <span className="hud-collapsed-vital is-hp">
                  <IconHeart size={11} />
                  <span>{me.lives}</span>
                </span>
                <span className="hud-collapsed-vital is-ap">
                  <IconBolt size={11} />
                  <span>{me.actions}</span>
                </span>
              </div>
            </div>
          ) : (
            <>
              <div className="hud-sidebar-header-top">
                <span className="hud-room-code" title={`Комната ${code}`}>
                  <IconHome size={14} /> {code}
                </span>
                <div className="hud-header-actions">
                  <button
                    type="button"
                    className="hud-quality-toggle mini"
                    onClick={() => {
                      soundEngine.playModalOpen();
                      setHelpModalOpen(true);
                    }}
                    title="Справка по управлению и правилам"
                    aria-label="Справка"
                  >
                    ?
                  </button>
                  <button
                    type="button"
                    className="hud-quality-toggle mini"
                    onClick={() => setQuality(quality === 'high' ? 'low' : 'high')}
                    title={`Качество графики: ${quality === 'high' ? 'высокое (HD)' : 'низкое (SD)'}`}
                    aria-label={`Качество: ${quality === 'high' ? 'HD' : 'SD'}`}
                  >
                    {quality === 'high' ? 'HD' : 'SD'}
                  </button>
                  <button
                    type="button"
                    className="hud-sidebar-toggle-btn"
                    onClick={toggleDesktopCollapse}
                    title="Свернуть панель"
                    aria-label="Свернуть панель"
                  >
                    <IconChevronRight size={16} />
                  </button>
                  <button
                    ref={mobileCloseBtnRef}
                    type="button"
                    className="hud-sidebar-mobile-close"
                    onClick={() => setMobileDrawerOpen(false)}
                    aria-label="Закрыть панель"
                  >
                    <IconClose size={15} />
                  </button>
                </div>
              </div>

              <div className="hud-sidebar-meta">
                <span className="hud-sidebar-title">
                  {view.status === 'running' ? `Круг ${view.round} · Ход ${view.turn}` : 'Матч'}
                </span>
                <span className={`hud-sidebar-phase-badge phase-${view.phase}`}>
                  {phaseLabel}
                </span>
              </div>
            </>
          )}
        </div>

        <div className="hud-sidebar-scroll">
          {timer?.paused && (
            <div className="hud-sidebar-section pause-section">
              <div className="cw-paper-box" style={{ borderColor: '#f59e0b', padding: '8px 10px', fontSize: 13 }}>
                <b>Игра на паузе</b> (игрок отключился)
              </div>
            </div>
          )}

          {/* Section: Mulligan Decision in Right Sidebar */}
          {view.status === 'mulligan' && (
            <div className="hud-sidebar-section mulligan-section">
              <div className="section-label">
                <span><IconCards size={14} /> Стартовая рука</span>
              </div>
              <div className="hud-mulligan-card cw-paper-box">
                <p className="hud-mulligan-hint">
                  {me.mulliganDecision
                    ? 'Решение принято! Ждём остальных игроков...'
                    : 'Оставить текущую руку или один раз перемешать и взять 5 новых?'}
                </p>
                <div className="hud-mulligan-actions">
                  <button
                    className="hud-mulligan-btn hud-mulligan-keep cw-btn-3d btn-green btn-sm"
                    disabled={me.mulliganDecision !== null}
                    onClick={() => {
                      soundEngine.playCardSelect();
                      sendCommand({ type: 'keep_hand', player: view.me });
                    }}
                    title="Оставить текущие 5 карт в руке"
                  >
                    <span className="btn-icon"><IconCheck size={14} /></span>
                    <span className="btn-label">Оставить</span>
                  </button>
                  <button
                    className="hud-mulligan-btn hud-mulligan-redraw cw-btn-3d btn-orange btn-sm"
                    disabled={me.mulliganDecision !== null}
                    onClick={() => {
                      soundEngine.playCardDraw();
                      sendCommand({ type: 'mulligan', player: view.me });
                    }}
                    title="Сбросить карты, перемешать колоду и взять 5 новых (один раз за матч)"
                  >
                    <span className="btn-icon"><IconRefresh size={15} /></span>
                    <span className="btn-label">Перемешать</span>
                  </button>
                </div>
                {me.mulliganDecision && (
                  <div className="hud-mulligan-chosen-badge">
                    Вы выбрали: <b>{me.mulliganDecision === 'keep' ? 'Оставить' : 'Перемешать'}</b>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Section 0: Hero Portrait + My Status (Lives, Actions, Hand) */}
          <div className="hud-sidebar-section status-section">
            <button
              type="button"
              className={`hud-hero-mini-btn ${
                heroStatus.isActive
                  ? heroStatus.canActivate
                    ? 'is-ready'
                    : 'is-inactive'
                  : 'is-passive'
              }`}
              disabled={heroStatus.isActive && !heroStatus.canActivate}
              onClick={handleHeroPortraitClick}
              onContextMenu={(e) => {
                e.preventDefault();
                openHeroZoom();
              }}
              title={`${heroName} — ${heroStatus.label}. ${heroStatus.tooltip} (ПКМ — осмотр)`}
              aria-label={`${heroName}: ${heroStatus.label}`}
            >
              {heroImage && !heroImgError ? (
                <img
                  src={heroImage}
                  alt=""
                  className="hud-hero-mini-img"
                  onError={() => setHeroImgError(true)}
                />
              ) : (
                <IconCrown size={18} />
              )}
              {heroStatus.isActive && heroStatus.canActivate && (
                <span className="hud-hero-mini-dot" aria-hidden="true" />
              )}
            </button>

            <div className="hud-status-card cw-paper-box">
              {isCompactViewport ? (
                <div className="hud-hero-compact-row">
                  <button
                    type="button"
                    className={`hud-hero-photo-btn ${
                      heroStatus.isActive && heroStatus.canActivate ? 'is-ready' : ''
                    }`}
                    onClick={handleHeroPhotoTap}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openHeroZoom();
                    }}
                    title={`${heroName} — ${heroStatus.label}. Двойное нажатие/ПКМ — карта героя`}
                    aria-label={
                      heroStatus.isActive && heroStatus.canActivate
                        ? `Герой ${heroName}: ${heroStatus.label} (нажмите для активации)`
                        : `Осмотреть карту героя ${heroName}`
                    }
                  >
                    {heroImage && !heroImgError ? (
                      <img
                        src={heroImage}
                        alt={heroName}
                        className="hud-hero-art"
                        onError={() => setHeroImgError(true)}
                      />
                    ) : (
                      <span className="hud-hero-art-fallback" aria-hidden="true">
                        <IconCrown size={22} />
                      </span>
                    )}
                    {heroStatus.isActive && heroStatus.canActivate && (
                      <span className="hud-hero-photo-dot" aria-hidden="true" />
                    )}
                  </button>
                  <div className="hud-status-metrics is-compact-col">
                    <div className="metric-pill metric-lives" title="Жизни">
                      <span className="metric-icon"><IconHeart size={13} /></span>
                      <span className="metric-val">{me.lives}</span>
                      {me.maxLives !== CONFIG.startingLives && (
                        <span className="metric-sub">/{me.maxLives}</span>
                      )}
                    </div>
                    <div className="metric-pill metric-actions" title={`Оставшиеся действия: ${me.actions}`}>
                      <span className="metric-icon"><IconBolt size={13} /></span>
                      <span className="metric-val">{me.actions}</span>
                    </div>
                    <div className="metric-pill metric-hand" title="Карт в руке">
                      <span className="metric-icon"><IconCards size={13} /></span>
                      <span className="metric-val">{me.handCount}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className="hud-hero-card"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openHeroZoom();
                    }}
                  >
                    <button
                      type="button"
                      className={`hud-hero-portrait-btn ${
                        heroStatus.isActive && heroStatus.canActivate ? 'is-ready' : ''
                      }`}
                      disabled={heroStatus.isActive && !heroStatus.canActivate}
                      onClick={handleHeroPortraitClick}
                      title={heroStatus.tooltip}
                      aria-label={
                        heroStatus.isActive
                          ? `Способность героя ${heroName}: ${heroStatus.label}`
                          : `Осмотреть героя ${heroName}`
                      }
                    >
                      <div className="hud-hero-top-row">
                        <div className="hud-hero-art-frame">
                          {heroImage && !heroImgError ? (
                            <img
                              src={heroImage}
                              alt=""
                              className="hud-hero-art"
                              onError={() => setHeroImgError(true)}
                            />
                          ) : (
                            <span className="hud-hero-art-fallback" aria-hidden="true">
                              <IconCrown size={22} />
                            </span>
                          )}
                        </div>
                        <div className="hud-hero-meta">
                          <span className="hud-hero-name">{heroName}</span>
                          <span className="hud-hero-nick">{me.nickname} (вы)</span>
                          <span className={`hud-hero-status-pill is-${heroStatus.tone}`}>
                            {heroStatus.tone === 'ready' ? (
                              <IconBolt size={11} />
                            ) : heroStatus.tone === 'used' ? (
                              <IconCheck size={11} />
                            ) : heroStatus.tone === 'passive' ? (
                              <IconSparkles size={11} />
                            ) : (
                              <IconCrown size={11} />
                            )}
                            <span>{heroStatus.label}</span>
                          </span>
                        </div>
                      </div>
                      {heroAbilityText && (
                        <div className="hud-hero-ability-desc">{heroAbilityText}</div>
                      )}
                    </button>
                    <button
                      type="button"
                      className="hud-hero-inspect-btn"
                      onClick={openHeroZoom}
                      title="Осмотреть карту героя (ПКМ)"
                      aria-label={`Осмотреть карту героя ${heroName}`}
                    >
                      <IconSearch size={13} />
                    </button>
                  </div>
                  <div className="hud-status-metrics">
                    <div className="metric-pill metric-lives" title="Жизни">
                      <span className="metric-icon"><IconHeart size={14} /></span>
                      <span className="metric-val">{me.lives}</span>
                      {me.maxLives !== CONFIG.startingLives && (
                        <span className="metric-sub">/{me.maxLives}</span>
                      )}
                    </div>
                    <div className="metric-pill metric-actions cw-coin-container" title={`Оставшиеся действия: ${me.actions}`}>
                      <div className="metric-coins" aria-hidden="true">
                        {Array.from({ length: Math.max(CONFIG.actionsPerTurn, me.actions) }).map((_, i) => (
                          <span
                            key={i}
                            className={`cw-coin-token mini ${i < me.actions ? 'coin-active' : 'coin-spent'}`}
                          >
                            <span className="coin-rim">
                              <span className="coin-core"><IconBolt size={10} /></span>
                            </span>
                          </span>
                        ))}
                      </div>
                      <span className="metric-val">{me.actions}</span>
                    </div>
                    <div className="metric-pill metric-hand" title="Карт в руке">
                      <span className="metric-icon"><IconCards size={14} /></span>
                      <span className="metric-val">{me.handCount}</span>
                    </div>
                  </div>
                </>
              )}
              {myTeam && (
                <div className="hud-team-status">
                  <span className="hint">Команда {myTeam.id === 'team-a' ? 'A' : 'B'}:</span>
                  <span className="team-lives"><IconHeart size={12} /> {myTeam.lives}/{myTeam.maxLives}</span>
                </div>
              )}
            </div>
          </div>

          {/* Section 1: Players Roster with Camera Click */}
          <div className="hud-sidebar-section players-section">
            <div className="section-label">
              <span><IconUsers size={14} /> Игроки ({view.order.length})</span>
            </div>
            <div className="hud-players-list" role="list">
              {view.order.map((pid) => {
                const p = view.players[pid]!;
                const isCurrentMe = pid === view.me;
                const isActive = view.activePlayers.includes(pid);
                const isPending = view.pending?.player === pid;
                const isFocused =
                  cameraSnap === `player_${pid}` ||
                  cameraSnap === `top_${pid}` ||
                  (isCurrentMe && (cameraSnap === 'self' || cameraSnap === 'top' || !cameraSnap));
                const playerTimer = timer?.timers.find((t) => t.player === pid && t.running);

                return (
                  <button
                    key={pid}
                    type="button"
                    className={`hud-player-row ${p.eliminated ? 'eliminated' : ''} ${
                      isActive ? 'active-turn' : ''
                    } ${isPending ? 'pending-decision' : ''} ${isFocused ? 'focused' : ''}`}
                    onClick={() => snapCameraPlayer(pid)}
                    title={`Вид от лица игрока ${p.nickname} (клик для фокуса камеры)`}
                  >
                    <div className="player-row-left">
                      <span className="player-cam-pin" aria-hidden="true">
                        <IconTarget size={14} />
                      </span>
                      <div className="player-name-block">
                        <span className="player-nickname">
                          {p.nickname} {isCurrentMe ? '(вы)' : ''}
                        </span>
                        <span className="player-hero">{heroNameOf(p.heroId)}</span>
                      </div>
                    </div>
                    <div className="player-row-right">
                      <span className="player-hp"><IconHeart size={12} /> {p.lives}</span>
                      {p.eliminated ? (
                        <span
                          className="badge badge-dead"
                          title={p.surrendered ? 'Сдался' : 'Выбыл'}
                          aria-label={p.surrendered ? 'Сдался' : 'Выбыл'}
                        >
                          <IconSkull size={12} aria-hidden="true" />
                          <span className="badge-dead-text">{p.surrendered ? 'сдался' : 'выбыл'}</span>
                        </span>
                      ) : !p.connected ? (
                        <span className="badge badge-offline" title="Отключён">офлайн</span>
                      ) : isPending ? (
                        <>
                          {playerTimer && (
                            <TimerBadge remainingMs={playerTimer.remainingMs} isPulsing={isHurryPulsing} />
                          )}
                          <span className="badge badge-pending" title="Ожидается решение игрока">
                            Решает…
                          </span>
                        </>
                      ) : isActive ? (
                        playerTimer ? (
                          <TimerBadge remainingMs={playerTimer.remainingMs} isPulsing={isHurryPulsing} />
                        ) : (
                          <span className="badge badge-turn">ходит</span>
                        )
                      ) : p.battleReady ? (
                        <span className="badge badge-ready"><IconCheck size={12} /></span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section 2: Primary Action (Combat / Turn) */}
          <div className="hud-sidebar-section primary-section">
            <button
              className={`hud-sidebar-battle-btn cw-btn-3d btn-red btn-lg btn-block ${
                myMain && (!is2v2 || !me.battleReady) ? 'active-cta' : ''
              } ${actionsSpent ? 'actions-spent' : ''}`}
              disabled={battleBtnDisabled}
              onClick={() => {
                soundEngine.playGong();
                // Extension hook: optional `attackOrder?: number[]` on `go_battle` when manual attack ordering is enabled.
                sendCommand({ type: 'go_battle', player: view.me });
              }}
              onMouseEnter={() => setUi({ combatForecastHover: true })}
              onMouseLeave={() => setUi({ combatForecastHover: false })}
              onTouchStart={() => setUi({ combatForecastHover: true })}
              onTouchEnd={() => setUi({ combatForecastHover: false })}
              aria-label={battleBtnText}
            >
              <span className="battle-icon"><IconSword size={18} /></span>
              <span className="battle-label">{battleBtnText}</span>
            </button>

            {/* Team readiness in 2v2 */}
            {is2v2 && view.status === 'running' && (
              <div className="hud-team-readiness" aria-label="Готовность команды к бою">
                <div className="team-readiness-head">
                  <span className="hint">Команда:</span>
                  <span className={teamReadyCount === 2 ? 'ready-ok' : 'hint'}>
                    {teamReadyCount}/2 готовы
                  </span>
                </div>
                <div className="team-readiness-chips">
                  <span className={`team-chip ${me.battleReady ? 'ready' : 'waiting'}`}>
                    Вы: {me.battleReady ? 'готов' : 'ждём...'}
                  </span>
                  {teammate && (
                    <span className={`team-chip ${teammate.battleReady ? 'ready' : 'waiting'}`}>
                      {teammate.nickname}:{' '}
                      {teammate.surrendered
                        ? 'сдался'
                        : teammate.eliminated
                          ? 'выбыл'
                          : teammate.battleReady
                            ? 'готов'
                            : 'ждём...'}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Turn Actions */}
          <div className="hud-sidebar-section actions-section">
            <button
              type="button"
              className="hud-sidebar-action-btn draw-btn cw-btn-3d btn-blue btn-block"
              disabled={!myMain || me.actions < CONFIG.extraDrawCost}
              aria-label={`Добор (−${CONFIG.extraDrawCost} д.)`}
              onClick={() => {
                soundEngine.playCardDraw();
                sendCommand({ type: 'draw_extra', player: view.me });
              }}
              title={
                !myMain
                  ? 'Доступно только в вашу основную фазу'
                  : me.actions < CONFIG.extraDrawCost
                  ? `Не хватает действий (нужно ${CONFIG.extraDrawCost})`
                  : `Взять карту за ${CONFIG.extraDrawCost} действие`
              }
            >
              <span className="btn-icon"><IconCards size={15} /></span>
              <span className="btn-label">Добор</span>
              <span className="btn-badge">−{CONFIG.extraDrawCost} д.</span>
            </button>

            {/* Hurry up active opponent(s) */}
            {!myTurn &&
              view.status === 'running' &&
              view.activePlayers.map((pid) => {
                const opp = view.players[pid];
                return (
                  <button
                    key={pid}
                    type="button"
                    className="hud-sidebar-action-btn hurry-btn cw-btn-3d btn-orange btn-block"
                    aria-label={`Поторопить игрока ${opp?.nickname ?? pid}`}
                    onClick={() => {
                      soundEngine.playButtonClick();
                      useGame.getState().hurry(pid);
                      triggerHurryPulse();
                      showHint(`Отправлено напоминание игроку ${opp?.nickname ?? pid}!`);
                    }}
                    title={`Поторопить игрока ${opp?.nickname ?? pid}`}
                  >
                    <span className="btn-icon"><IconBolt size={15} /></span>
                    <span className="btn-label">Поторопить</span>
                    <span className="btn-sub">{opp?.nickname ?? pid}</span>
                  </button>
                );
              })}
          </div>

          {/* Section 4: History & Emotes */}
          <div className="hud-sidebar-section utils-section">
            <button
              type="button"
              className={`hud-sidebar-action-btn journal-btn cw-btn-3d btn-paper btn-block ${journalOpen ? 'active' : ''}`}
              onClick={toggleJournal}
              title="Журнал боя и история ходов"
              aria-label={unreadCount > 0 ? `История (${unreadCount} новых)` : 'История'}
              aria-expanded={journalOpen}
            >
              <span className="btn-icon"><IconScroll size={15} /></span>
              <span className="btn-label">История</span>
              {unreadCount > 0 && <span className="btn-counter-badge">{unreadCount}</span>}
              <span className="btn-dropdown-arrow">{journalOpen ? '▲' : '▼'}</span>
            </button>

            {/* Inline expandable journal container */}
            {journalOpen && (
              <div className="hud-sidebar-journal-panel cw-paper-box" role="region" aria-label="История боя">
                <div className="journal-panel-head">
                  <span>Журнал ({view.journal.length})</span>
                  <button
                    type="button"
                    className="journal-dl-btn cw-btn-3d btn-paper btn-sm"
                    onClick={downloadJournal(view.journal, code)}
                    title="Скачать историю в текстовом файле (.txt)"
                  >
                    <IconDownload size={13} /> .txt
                  </button>
                </div>
                <div className="journal-panel-scroll">
                  {view.journal.length === 0 ? (
                    <div className="journal-empty hint">История пока пуста</div>
                  ) : (
                    view.journal.slice(-60).map((line, idx) => (
                      <div key={idx} className="journal-log-entry">
                        {line}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="emotes-container">
              <button
                ref={emoteBtnRef}
                type="button"
                className={`hud-sidebar-action-btn emote-btn cw-btn-3d btn-paper btn-block ${emotesOpen ? 'active' : ''}`}
                onClick={() => {
                  if (!emotesOpen) soundEngine.playModalOpen();
                  else soundEngine.playModalClose();
                  setEmotesOpen((v) => !v);
                }}
                title="Эмоции и реплики героя"
                aria-label="Эмоции и реплики героя"
                aria-expanded={emotesOpen}
              >
                <span className="btn-icon"><IconChat size={15} /></span>
                <span className="btn-label">Эмоции</span>
                <span className="btn-dropdown-arrow">{emotesOpen ? '▲' : '▼'}</span>
              </button>
            </div>
          </div>

          {/* Section 5: Surrender (Danger) */}
          {view.status === 'running' && (
            <div className="hud-sidebar-section danger-section">
              <button
                type="button"
                className="hud-sidebar-danger-btn cw-btn-3d btn-red btn-sm btn-block"
                onClick={() => {
                  soundEngine.playModalOpen();
                  setSurrenderModalOpen(true);
                }}
                title="Сдаться в текущей партии"
                aria-label="Сдаться"
              >
                <span className="btn-icon"><IconFlag size={14} /></span>
                <span className="btn-label">Сдаться</span>
              </button>
            </div>
          )}
        </div>

        {/* Emotes Popover rendered directly inside <aside> outside .hud-sidebar-scroll so it is never clipped */}
        {emotesOpen && (
          <div
            ref={emotesPopoverRef}
            className="hud-emotes-popover cw-felt-box"
            role="dialog"
            aria-modal="false"
            aria-label="Выбор эмоции или реплики"
          >
            <div className="emotes-popover-head">
              <span>Реплики и эмоции</span>
              <button
                type="button"
                className="emotes-close-btn cw-btn-3d btn-dark btn-sm"
                onClick={() => setEmotesOpen(false)}
                aria-label="Закрыть"
              >
                <IconClose size={14} />
              </button>
            </div>
            <div className="emotes-grid">
              {EMOTE_LINES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`emote-item-btn cw-btn-3d ${
                    item.id === 'tomato' && tomatoMode ? 'btn-red' : 'btn-paper'
                  } btn-sm`}
                  onClick={() => handleEmoteSelect(item)}
                >
                  <span className="emote-emoji">{renderEmoteIcon(item.id)}</span>
                  <span className="emote-label">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* Surrender Confirmation Modal */}
      {surrenderModalOpen && (
        <SurrenderDialog
          onConfirm={() => {
            soundEngine.playButtonClick();
            setSurrenderModalOpen(false);
            sendCommand({ type: 'surrender', player: view.me });
          }}
          onClose={() => {
            soundEngine.playModalClose();
            setSurrenderModalOpen(false);
          }}
        />
      )}

      {helpModalOpen && (
        <HelpDialog
          onClose={() => {
            soundEngine.playModalClose();
            setHelpModalOpen(false);
          }}
        />
      )}
    </>
  );
}

function HelpDialog({ onClose }: { onClose: () => void }) {
  return <RulesDialog open onClose={onClose} initialTab="controls" />;
}

function SurrenderDialog({
  onConfirm,
  onClose,
}: {
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <CwDialog
      open
      onClose={onClose}
      className="cw-felt-box surrender-dialog"
      title={<><IconFlag size={18} /> Сдаться в партии?</>}
      titleId="surrender-title"
    >
      <p className="hint">
        Вы уверены, что хотите признать поражение? Это действие необратимо: вашему герою будет
        засчитано поражение.
      </p>
      <div className="surrender-modal-actions">
        <button
          type="button"
          className="cw-btn-3d btn-red btn-sm surrender-confirm-btn"
          onClick={onConfirm}
        >
          Да, сдаться
        </button>
        <button
          type="button"
          className="cw-btn-3d btn-dark btn-sm surrender-cancel-btn"
          autoFocus
          onClick={onClose}
        >
          Отмена
        </button>
      </div>
    </CwDialog>
  );
}
