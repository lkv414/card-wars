import { Suspense, lazy, useEffect, useMemo } from 'react';
import { GameConnection } from '../connection';
import { useGame } from '../store';
import { Hud } from './hud/Hud';
import { OrientationGate } from './hud/DiegeticHud';
import { HudSidebar } from './hud/HudSidebar';
import { Lobby } from './lobby/Lobby';

const Scene = lazy(() => import('./scene/Scene').then((m) => ({ default: m.Scene })));
const DomGame = lazy(() => import('./debug/DomGame').then((m) => ({ default: m.DomGame })));

/** Game screen: lobby -> 3D scene + HUD; ?debug=1 — DOM debug view. */
export function GameShell({ code, nickname }: { code: string; nickname: string }) {
  const [create] = useMemo(
    () => [new URLSearchParams(location.search).get('create') === '1'],
    [],
  );
  const conn = useMemo(() => new GameConnection(code, nickname, create), [code, nickname, create]);
  const status = useGame((s) => s.status);
  const view = useGame((s) => s.view);
  const inActiveMatch = Boolean(view) && !location.search.includes('debug=1');

  useEffect(() => {
    conn.connect();
    return () => conn.close();
  }, [conn]);

  useEffect(() => {
    if (!inActiveMatch || typeof screen === 'undefined') return;
    const orient = screen.orientation as { lock?: (o: string) => Promise<void>; unlock?: () => void } | undefined;
    orient?.lock?.('landscape')?.catch(() => {});
    return () => {
      try {
        orient?.unlock?.();
      } catch {
        // ignore unsupported unlock
      }
    };
  }, [inActiveMatch]);

  if (status === 'closed') {
    return (
      <main className="main-menu ui-v2">
        <div className="main-menu-content">
          <div className="main-menu-panel cw-felt-box">
            <span className="eyebrow">Card Wars</span>
            <h1 className="cw-ink-title">Соединение потеряно</h1>
            <p className="main-menu-subtitle">Токен сессии сохранён — перезагрузка вернёт вас в партию</p>
            <button className="cw-btn-3d btn-green btn-lg" onClick={() => location.reload()}>
              Переподключиться
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!view) {
    return <Lobby code={code} />;
  }

  if (location.search.includes('debug=1')) {
    return (
      <Suspense fallback={null}>
        <DomGame code={code} />
      </Suspense>
    );
  }

  return (
    <div className="game-3d game-fullscreen-arena">
      <div className="game-3d-main game-3d-viewport">
        <Suspense fallback={null}>
          <Scene />
        </Suspense>
        <Hud code={code} />
      </div>
      <HudSidebar code={code} />
      <OrientationGate />
    </div>
  );
}
