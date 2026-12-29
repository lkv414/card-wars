import '@fontsource/rubik/600.css';
import '@fontsource/rubik/700.css';
import '@fontsource/rubik/800.css';
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/600.css';
import '@fontsource/nunito/700.css';
import './styles/theme.css';

import { Suspense, lazy, useEffect, useMemo } from 'react';
import { Redirect, Route, Switch, useLocation, useParams } from 'wouter';
import { PwaInstallPrompt } from '../pwa';
import { makeRoomCode } from '../roomCode';
import { isLocalDevHost } from '../sandbox/devGate';
import { MainMenuScreen } from './features/menu/MainMenuScreen';
import { LobbyScreenV4 } from './features/lobby';
import { ProfileSyncScreen } from './features/profile-sync/ProfileSyncScreen';
import { StylesGalleryScreen } from './features/styles-gallery/StylesGalleryScreen';
import { Button, Panel } from './shared/ui';
import { ToastViewport } from './shared/ui/ToastViewport';
import { useConnectionStore, useMatchUiStore, useProfileStore } from './stores';
import { ThemeProvider } from './themes';

const MatchScreenV4 = lazy(() =>
  import('./features/match/MatchScreenV4').then((m) => ({ default: m.MatchScreenV4 })),
);
const DecksScreenV4 = lazy(() =>
  import('./features/decks/DecksScreenV4').then((m) => ({ default: m.DecksScreenV4 })),
);
const MechanicsSandbox = lazy(() =>
  import('../sandbox/MechanicsSandbox').then((m) => ({ default: m.MechanicsSandbox })),
);
const MockScene = lazy(() =>
  import('../game/debug/MockScene').then((m) => ({ default: m.MockScene })),
);

function ScreenFallback({ label = 'Загрузка...' }: { label?: string }) {
  return (
    <div className="flex h-dvh w-dvw items-center justify-center bg-cw-surface text-sm font-bold text-cw-text-secondary">
      {label}
    </div>
  );
}

function OnlineSessionRoute({ onExit }: { onExit: () => void }) {
  const params = useParams<{ code: string }>();
  const code = params.code ?? '';
  const status = useConnectionStore((s) => s.status);
  const view = useConnectionStore((s) => s.view);
  const error = useConnectionStore((s) => s.error);
  const connectOnline = useConnectionStore((s) => s.connectOnline);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const nickname = useProfileStore((s) => s.profile.nickname.value);

  useEffect(() => {
    if (status === 'idle' && code) {
      const shouldCreate = new URLSearchParams(window.location.search).get('create') === '1';
      connectOnline(code, nickname, shouldCreate);
    }
  }, [code, connectOnline, nickname, status]);

  const leave = () => {
    disconnect();
    onExit();
  };

  if (status === 'match' && view) {
    return (
      <Suspense fallback={<ScreenFallback label="Загрузка 3D-стола..." />}>
        <MatchScreenV4 onExitToMenu={leave} />
      </Suspense>
    );
  }

  if (status === 'closed') {
    return (
      <div className="flex h-dvh w-dvw items-center justify-center p-4">
        <Panel className="flex w-full max-w-sm flex-col items-center gap-4 p-6 text-center">
          <h2 className="m-0 font-display text-xl font-bold text-cw-text">Соединение прервано</h2>
          <p className="m-0 text-sm text-cw-text-secondary">
            {error?.message ?? 'Не удалось подключиться к комнате.'}
          </p>
          <div className="flex w-full gap-2">
            <Button
              variant="primary"
              size="md"
              className="flex-1"
              onClick={() => connectOnline(code, nickname, false)}
            >
              Повторить
            </Button>
            <Button variant="secondary" size="md" className="flex-1" onClick={leave}>
              В меню
            </Button>
          </div>
        </Panel>
      </div>
    );
  }

  return <LobbyScreenV4 onLeave={leave} />;
}

function OfflineSessionRoute({ onExit }: { onExit: () => void }) {
  const status = useConnectionStore((s) => s.status);
  const view = useConnectionStore((s) => s.view);
  const connectOffline = useConnectionStore((s) => s.connectOffline);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const nickname = useProfileStore((s) => s.profile.nickname.value);

  useEffect(() => {
    if (status === 'idle') {
      connectOffline({ nickname, autoAddBot: true });
    }
  }, [connectOffline, nickname, status]);

  const leave = () => {
    disconnect();
    onExit();
  };

  if (status === 'match' && view) {
    return (
      <Suspense fallback={<ScreenFallback label="Загрузка 3D-стола..." />}>
        <MatchScreenV4 onExitToMenu={leave} />
      </Suspense>
    );
  }

  return <LobbyScreenV4 onLeave={leave} />;
}

export function AppV4() {
  const [, setLocation] = useLocation();
  const hydrate = useProfileStore((s) => s.hydrate);
  const setOnline = useProfileStore((s) => s.setOnline);
  const nickname = useProfileStore((s) => s.profile.nickname.value);
  const connectOnline = useConnectionStore((s) => s.connectOnline);
  const connectOffline = useConnectionStore((s) => s.connectOffline);
  const connStatus = useConnectionStore((s) => s.status);

  const isMockScene = useMemo(() => {
    if (typeof location === 'undefined') return false;
    return new URLSearchParams(location.search).get('scene') === '1';
  }, []);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    const preventNativeDrag = (event: DragEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      event.preventDefault();
    };
    window.addEventListener('dragstart', preventNativeDrag);
    return () => {
      window.removeEventListener('dragstart', preventNativeDrag);
    };
  }, []);

  useEffect(() => {
    const syncOnline = () => setOnline(navigator.onLine);
    const syncOnVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine && useProfileStore.getState().profile.syncKey) {
        void useProfileStore.getState().syncNow();
      }
    };
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    document.addEventListener('visibilitychange', syncOnVisible);
    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
      document.removeEventListener('visibilitychange', syncOnVisible);
    };
  }, [setOnline]);

  if (isMockScene) {
    return (
      <ThemeProvider>
        <Suspense fallback={<ScreenFallback label="Загрузка мок-сцены..." />}>
          <MockScene />
        </Suspense>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <Switch>
        <Route path="/">
          <MainMenuScreen
            onCreateOnline={() => {
              const code = makeRoomCode();
              connectOnline(code, nickname, true);
              setLocation(`/play/${code}`);
            }}
            onJoinOnline={(code) => {
              connectOnline(code, nickname, false);
              setLocation(`/play/${code}`);
            }}
            onStartBots={() => {
              useMatchUiStore.getState().setTutorialActive(false);
              connectOffline({ nickname, autoAddBot: true });
              setLocation('/bots');
            }}
            onStartTutorial={() => {
              useMatchUiStore.getState().setTutorialActive(true);
              connectOffline({ nickname, autoAddBot: true, tutorial: true });
              setLocation('/bots');
            }}
            onResumeOffline={(saved) => {
              connectOffline({ nickname, restore: saved });
              setLocation('/bots');
            }}
            onOpenDecks={() => setLocation('/decks')}
            onOpenStyles={() => setLocation('/styles')}
            onOpenProfile={() => setLocation('/profile')}
          />
        </Route>

        <Route path="/decks">
          <Suspense fallback={<ScreenFallback label="Загрузка колод..." />}>
            <DecksScreenV4 onBack={() => setLocation('/')} />
          </Suspense>
        </Route>

        <Route path="/styles">
          <StylesGalleryScreen onBack={() => setLocation('/')} />
        </Route>

        <Route path="/profile">
          <ProfileSyncScreen onBack={() => setLocation('/')} />
        </Route>

        <Route path="/play/:code">
          <OnlineSessionRoute onExit={() => setLocation('/')} />
        </Route>

        <Route path="/bots">
          <OfflineSessionRoute onExit={() => setLocation('/')} />
        </Route>

        {isLocalDevHost() && (
          <Route path="/sandbox">
            <Suspense fallback={<ScreenFallback label="Загрузка стенда..." />}>
              <MechanicsSandbox onBack={() => setLocation('/')} />
            </Suspense>
          </Route>
        )}

        <Route>
          <Redirect to="/" />
        </Route>
      </Switch>

      {connStatus !== 'match' && <PwaInstallPrompt />}
      <ToastViewport />
    </ThemeProvider>
  );
}
