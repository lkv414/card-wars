import { useEffect, useRef, useState } from 'react';
import type { PlayerView } from '@card-wars/protocol';
import { heroImageOf, heroNameOf } from './names';
import { downloadJournal } from './HudSidebar';
import { sendLobbyCommand } from '../../store';
import { soundEngine } from '../../sound/SoundEngine';
import {
  IconCrown,
  IconFlag,
  IconHeart,
  IconHome,
  IconRefresh,
  IconScroll,
  IconStar,
  IconSword,
  IconUsers,
} from '../../components/Icons';

/**
 * Strictly mandatory Orientation Shield for any device held in portrait mode during a 3D match.
 * Blocks interaction and keyboard focus behind it until rotated to Landscape.
 */
export function OrientationGate() {
  const gateRef = useRef<HTMLDivElement>(null);
  const [isPortrait, setIsPortrait] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(orientation: portrait)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(orientation: portrait)');
    const update = () => setIsPortrait(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!isPortrait) return;
    const arena = document.querySelector<HTMLElement>('.game-3d-main');
    const sidebar = document.querySelector<HTMLElement>('.game-sidebar.hud-sidebar');
    const siblings: HTMLElement[] = [];
    if (arena) {
      for (const child of Array.from(arena.children)) {
        if (child instanceof HTMLElement && !child.classList.contains('hud')) {
          siblings.push(child);
        }
      }
      const hudEl = arena.querySelector<HTMLElement>('.hud');
      if (hudEl) {
        for (const child of Array.from(hudEl.children)) {
          if (child instanceof HTMLElement && !child.classList.contains('diegetic-orientation-gate')) {
            siblings.push(child);
          }
        }
      }
    }
    if (sidebar) siblings.push(sidebar);

    for (const el of siblings) el.inert = true;
    requestAnimationFrame(() => gateRef.current?.focus());

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        gateRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      for (const el of siblings) el.inert = false;
    };
  }, [isPortrait]);

  return (
    <div
      ref={gateRef}
      className="diegetic-orientation-gate"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cw-orientation-gate-title"
      aria-hidden={!isPortrait}
      tabIndex={isPortrait ? -1 : undefined}
    >
      <div className="gate-content">
        <div className="gate-icon" aria-hidden="true"><IconRefresh size={36} /></div>
        <h2 id="cw-orientation-gate-title">Поверните устройство горизонтально</h2>
        <p>
          Игровой стол Card Wars рассчитан только на альбомную ориентацию. Переверните экран,
          чтобы продолжить матч.
        </p>
      </div>
    </div>
  );
}

function won(view: PlayerView): boolean {
  if (view.winners?.includes(view.me)) return true;
  const teamId = view.players[view.me]?.teamId;
  if (!teamId) return false;
  const team = view.teams?.[teamId];
  return Boolean(team && team.playerIds.some((pid) => view.winners?.includes(pid)));
}

/**
 * Triumphant Victory / Comedic Defeat Splash Screen (Stage 4.3).
 * Replaces the plain text overlay with Adventure Time / Ooo style rewards & celebration.
 */
export function MatchFinishOverlay({
  view,
  code,
}: {
  view: PlayerView;
  code: string;
}) {
  const me = view.players[view.me]!;
  const heroImage = heroImageOf(me.heroId);
  const heroName = heroNameOf(me.heroId);
  const hasWon = won(view);
  const isDraw = view.winners?.length === 0;

  useEffect(() => {
    if (hasWon) {
      soundEngine.playVictoryFanfare();
    } else if (!isDraw) {
      soundEngine.playDefeatSound();
    }
  }, [hasWon, isDraw]);

  const finishText =
    view.finishReason === 'surrender'
      ? hasWon
        ? 'Капитуляция соперника'
        : 'Вы сдались'
      : view.finishReason === 'disconnect'
        ? 'Обрыв соединения'
        : 'Жизни исчерпаны в честном бою';

  const mvpId = view.winners?.[0] ?? Object.keys(view.players)[0];
  const mvp = mvpId ? view.players[mvpId] : null;
  const mvpHeroName = mvp ? heroNameOf(mvp.heroId) : '';

  return (
    <div className="diegetic-finish-backdrop">
      <div className={`diegetic-finish-card cw-felt-box ${hasWon ? 'is-victory' : isDraw ? 'is-draw' : 'is-defeat'}`}>
        {/* Banner with icon */}
        <div className="finish-banner">
          <div className="finish-symbol">
            {hasWon ? <IconCrown size={36} /> : isDraw ? <IconUsers size={36} /> : <IconFlag size={36} />}
          </div>
          <h1 className="finish-title cw-ink-title">
            {hasWon ? 'ТРИУМФ И ПОБЕДА!' : isDraw ? 'НИЧЬЯ!' : 'ПОРАЖЕНИЕ...'}
          </h1>
          <p className="finish-subtitle">{finishText}</p>
        </div>

        {/* MVP Banner */}
        {mvp && (
          <div className="finish-mvp-banner">
            <span className="mvp-star"><IconStar size={16} /></span>
            <span className="mvp-text">
              MVP матча: <b>{mvp.nickname}</b> ({mvpHeroName})
            </span>
          </div>
        )}

        {/* Hero Medallion */}
        <div className="finish-hero-medallion">
          {heroImage ? (
            <img src={heroImage} alt={heroName} className="finish-hero-img" />
          ) : (
            <span className="finish-hero-fallback"><IconCrown size={28} /></span>
          )}
          <span className="finish-hero-name">{heroName}</span>
          <span className="finish-hero-hp"><IconHeart size={14} /> {me.lives} HP</span>
        </div>

        {/* 2v2 Teams summary */}
        {view.mode === 'teams' && view.teams && (
          <div className="finish-teams-summary">
            <span className="team-win-lbl">Победители:</span>
            <span className="team-win-names">
              {Object.values(view.teams)
                .filter((team) => team.playerIds.some((pid) => view.winners?.includes(pid)))
                .map((team) => team.playerIds.map((pid) => view.players[pid]?.nickname ?? pid).join(' и '))
                .join('; ') || '—'}
            </span>
          </div>
        )}

        {/* Round & turn stats */}
        <div className="finish-stats-row cw-paper-box">
          <div className="stat-pill">
            <span className="stat-label">Раундов:</span>
            <span className="stat-val">{view.round}</span>
          </div>
          <div className="stat-pill">
            <span className="stat-label">Всего ходов:</span>
            <span className="stat-val">{view.turn}</span>
          </div>
          <div className="stat-pill">
            <span className="stat-label">Событий в летописи:</span>
            <span className="stat-val">{view.journal.length}</span>
          </div>
        </div>

        {/* Actions */}
        <div className="finish-actions">
          <button
            className="finish-rematch-btn cw-btn-3d btn-green"
            onClick={() => {
              soundEngine.playGong();
              sendLobbyCommand({ type: 'rematch' });
            }}
            title="Вернуться всей комнатой в лобби для новой партии"
          >
            <IconSword size={16} /> Реванш
          </button>
          <button
            className="finish-journal-btn cw-btn-3d btn-gold"
            style={{ whiteSpace: 'nowrap' }}
            onClick={downloadJournal(view.journal, code)}
            title="Скачать сургучную летопись матча"
          >
            <IconScroll size={16} /> Сургучная печать (.txt)
          </button>
          <button
            className="finish-menu-btn cw-btn-3d btn-blue"
            onClick={() => {
              soundEngine.playButtonClick();
              location.href = '/';
            }}
          >
            <IconHome size={16} /> В главное меню
          </button>
        </div>
      </div>
    </div>
  );
}
