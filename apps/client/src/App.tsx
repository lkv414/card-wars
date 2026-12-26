import { Suspense, lazy, useEffect, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import { makeRoomCode } from './roomCode';
import { setQuality, useQuality } from './quality';
import { PwaInstallButton, PwaInstallPrompt } from './pwa';
import { soundEngine } from './sound/SoundEngine';
import { CwDialog } from './components/CwDialog';
import { RulesDialog } from './components/RulesDialog';
import { useFullscreen } from './components/useFullscreen';
import { IconBook, IconBot, IconMusic, IconScroll, IconSettings, IconSword, IconVolumeOff, IconVolumeOn } from './components/Icons';
import './styles/fonts.css';
import './styles.css';

import { APP_VERSION } from './version';
import { isLocalDevHost } from './sandbox/devGate';

const GameShell = lazy(() => import('./game/GameShell').then((m) => ({ default: m.GameShell })));
const DecksScreen = lazy(() => import('./decks/DecksScreen').then((m) => ({ default: m.DecksScreen })));
const MockScene = lazy(() => import('./game/debug/MockScene').then((m) => ({ default: m.MockScene })));
const MechanicsSandbox = lazy(() => import('./sandbox/MechanicsSandbox').then((m) => ({ default: m.MechanicsSandbox })));
const DesignLab = lazy(() => import('./design-lab/DesignLab').then((m) => ({ default: m.DesignLab })));

export const preloadDecksScreen = () => {
  import('./decks/DecksScreen').catch(() => {});
};

type Screen = 'menu' | 'decks' | 'sandbox' | 'design-lab';

function routeFromLocation(): { screen: Screen; code: string | null } {
  const match = /^\/play\/(\d+)$/.exec(location.pathname);
  if (match?.[1]) return { screen: 'menu', code: match[1] };
  if (location.pathname === '/decks' || new URLSearchParams(location.search).has('deck')) {
    return { screen: 'decks', code: null };
  }
  if (location.pathname === '/sandbox' || location.pathname === '/design-lab') {
    if (isLocalDevHost()) {
      return { screen: location.pathname === '/sandbox' ? 'sandbox' : 'design-lab', code: null };
    }
    // Strictly local-only routes redirect cleanly back to Main Menu in production.
    history.replaceState(null, '', '/');
    return { screen: 'menu', code: null };
  }
  return { screen: 'menu', code: null };
}

export function App() {
  const quality = useQuality((s) => s.quality);
  const [nickname, setNickname] = useState(() => localStorage.getItem('cw-nickname') ?? '');
  const [codeInput, setCodeInput] = useState('');
  const [screen, setScreen] = useState<Screen>(() => routeFromLocation().screen);
  const [activeCode, setActiveCode] = useState<string | null>(() => routeFromLocation().code);

  useEffect(() => {
    document.documentElement.dataset.quality = quality;
  }, [quality]);

  useEffect(() => {
    if (activeCode || typeof window === 'undefined' || !window.screen) return;
    const orient = window.screen.orientation as { unlock?: () => void } | undefined;
    try {
      orient?.unlock?.();
    } catch {
      // ignore unsupported unlock
    }
  }, [activeCode]);

  useEffect(() => {
    const onPopState = () => {
      const next = routeFromLocation();
      setScreen(next.screen);
      setActiveCode(next.code);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // ?scene=1 — dev preview of the 3D scene with a mock snapshot, without a server.
  if (new URLSearchParams(location.search).has('scene')) {
    return (
      <Suspense fallback={null}>
        <MockScene />
      </Suspense>
    );
  }

  if (activeCode) {
    return nickname.trim() ? (
      <Suspense fallback={null}>
        <GameShell key={activeCode} code={activeCode} nickname={nickname.trim()} />
      </Suspense>
    ) : (
      <NicknameScreen
        code={activeCode}
        onDone={(nick) => {
          localStorage.setItem('cw-nickname', nick);
          setNickname(nick);
        }}
      />
    );
  }

  if (screen === 'sandbox') {
    return (
      <Suspense fallback={null}>
        <MechanicsSandbox
          onBack={() => {
            history.pushState(null, '', '/');
            setScreen('menu');
          }}
          onOpenDesignLab={() => {
            history.pushState(null, '', '/design-lab');
            setScreen('design-lab');
          }}
        />
      </Suspense>
    );
  }

  if (screen === 'design-lab') {
    return (
      <Suspense fallback={null}>
        <DesignLab
          onBack={() => {
            history.pushState(null, '', '/');
            setScreen('menu');
          }}
          onOpenSandbox={() => {
            history.pushState(null, '', '/sandbox');
            setScreen('sandbox');
          }}
        />
      </Suspense>
    );
  }

  if (screen === 'decks') {
    return (
      <Suspense
        fallback={
          <main className="decks-page ui-v2" style={{ height: '100dvh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <header className="decks-header">
              <div className="decks-title">
                <span className="eyebrow">Колоды</span>
                <h1>Колоды</h1>
              </div>
            </header>
            <p className="decks-subtitle" style={{ opacity: 0.6 }}>Загрузка…</p>
          </main>
        }
      >
        <DecksScreen
          onBack={() => {
            history.pushState(null, '', '/');
            setScreen('menu');
          }}
        />
      </Suspense>
    );
  }

  const enter = (code: string, create = false, quickbot = false) => {
    if (nickname.trim()) localStorage.setItem('cw-nickname', nickname.trim());
    const qs = [create ? 'create=1' : '', quickbot ? 'quickbot=1' : ''].filter(Boolean).join('&');
    history.pushState(null, '', `/play/${code}${qs ? `?${qs}` : ''}`);
    setActiveCode(code);
  };

  return (
    <>
      <MainMenu
        nickname={nickname}
        onNickname={setNickname}
        codeInput={codeInput}
        onCodeInput={setCodeInput}
        onEnter={enter}
        onDecks={() => {
          history.pushState(null, '', '/decks');
          setScreen('decks');
        }}
        onOpenSandbox={() => {
          history.pushState(null, '', '/sandbox');
          setScreen('sandbox');
        }}
        onOpenDesignLab={() => {
          history.pushState(null, '', '/design-lab');
          setScreen('design-lab');
        }}
      />
      <PwaInstallPrompt />
    </>
  );
}

const OFFICIAL_DECK_LABELS: Record<string, string> = {
  'official-finn': 'Финн (набор)',
  'official-jake': 'Джейк (набор)',
  'official-bmo': 'Бимо (набор)',
  'official-rainicorn': 'Леди Ливнерог (набор)',
  'official-bubblegum': 'Бубльгум (набор)',
  'official-lsp': 'Принцесса Пупырка (набор)',
  'official-ice-king': 'Снежный Король (набор)',
  'official-marceline': 'Марселин (набор)',
  'official-lemongrab': 'Лимонохват (набор)',
  'official-gunter': 'Гантер (набор)',
};

/** Lightweight localStorage reader for Main Menu — avoids pulling @card-wars/content into entry chunk. */
function readActiveDeckSummary(): { name: string; count: number | null } {
  try {
    const selectedId = localStorage.getItem('cw-selected-deck');
    if (selectedId) {
      const rawDecks = localStorage.getItem('cw-decks-v1');
      if (rawDecks) {
        const parsed = JSON.parse(rawDecks) as Array<{ id?: unknown; name?: unknown; cards?: unknown }>;
        if (Array.isArray(parsed)) {
          const found = parsed.find((d) => d?.id === selectedId);
          if (found && typeof found.name === 'string') {
            const count = Array.isArray(found.cards) ? found.cards.length : null;
            return { name: found.name, count };
          }
        }
      }
      if (OFFICIAL_DECK_LABELS[selectedId]) {
        return { name: OFFICIAL_DECK_LABELS[selectedId], count: 40 };
      }
      if (selectedId.startsWith('official-')) {
        return { name: 'Официальная колода', count: 40 };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { name: 'Бимо (по умолчанию)', count: 40 };
}

function MainMenu({
  nickname,
  onNickname,
  codeInput,
  onCodeInput,
  onEnter,
  onDecks,
  onOpenSandbox,
  onOpenDesignLab,
}: {
  nickname: string;
  onNickname: (value: string) => void;
  codeInput: string;
  onCodeInput: (value: string) => void;
  onEnter: (code: string, create?: boolean, quickbot?: boolean) => void;
  onDecks: () => void;
  onOpenSandbox: () => void;
  onOpenDesignLab: () => void;
}) {
  const quality = useQuality((s) => s.quality);
  const fullscreen = useFullscreen();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [muted, setMuted] = useState(() => soundEngine.getSettings().muted);
  const [volume, setVolume] = useState(() => Math.round(soundEngine.getSettings().volume * 100));
  const [music, setMusic] = useState(() => soundEngine.isMusicEnabled());
  const [shake, setShake] = useState(() => soundEngine.isShakeEnabled());
  const [activeDeck] = useState(() => readActiveDeckSummary());

  return (
    <main className="main-menu ui-v2 treehouse-menu">
      <div className="main-menu-content">
        <div className="main-menu-panel cw-felt-box">
          <div className="menu-header-sign">
            <h1 className="menu-title-logo">CARD WARS</h1>
            <p className="main-menu-subtitle">«Я флопаю свинку!», сразитесь за звание крутого парня</p>
          </div>

          <div className="main-menu-form cw-paper-box">
            <label className="field menu-field-nick">
              <span className="field-label">Ваш ник</span>
              <input
                id="menu-nickname"
                name="nickname"
                placeholder="Введите ник"
                maxLength={20}
                value={nickname}
                onChange={(e) => onNickname(e.target.value)}
              />
            </label>

            <button
              type="button"
              className="menu-active-deck-badge"
              onClick={() => {
                soundEngine.playButtonClick();
                onDecks();
              }}
              title="Открыть колоды и сменить активную колоду"
            >
              <IconBook size={15} />
              <span className="menu-active-deck-label">Колода:</span>
              <strong className="menu-active-deck-name">{activeDeck.name}</strong>
              {activeDeck.count !== null && (
                <span className="menu-active-deck-count">{activeDeck.count} карт</span>
              )}
            </button>

            <button
              type="button"
              className="cw-btn-3d btn-green btn-lg btn-block menu-btn-create"
              disabled={!nickname.trim()}
              onClick={() => {
                soundEngine.playGong();
                onEnter(makeRoomCode(), true);
              }}
            >
              <IconSword size={18} /> Создать битву
            </button>

            <button
              type="button"
              className="cw-btn-3d btn-purple btn-lg btn-block menu-btn-bot"
              disabled={!nickname.trim()}
              onClick={() => {
                soundEngine.playGong();
                onEnter(makeRoomCode(), true, true);
              }}
            >
              <IconBot size={18} />
              <span className="bot-btn-full">Быстрый спарринг с ботом</span>
              <span className="bot-btn-short">Спарринг с ботом</span>
            </button>

            <div className="join-block">
              <span className="field-label">Войти по коду комнаты</span>
              <div className="join-row">
                <input
                  id="menu-room-code"
                  name="roomCode"
                  className="code-input"
                  placeholder={'•'.repeat(CONFIG.lobbyCodeDigits)}
                  inputMode="numeric"
                  maxLength={CONFIG.lobbyCodeDigits}
                  value={codeInput}
                  onChange={(e) => onCodeInput(e.target.value.replace(/\D/g, ''))}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      codeInput.length === CONFIG.lobbyCodeDigits &&
                      nickname.trim()
                    ) {
                      soundEngine.playButtonClick();
                      onEnter(codeInput);
                    }
                  }}
                />
                <button
                  type="button"
                  className="cw-btn-3d btn-orange"
                  disabled={codeInput.length !== CONFIG.lobbyCodeDigits || !nickname.trim()}
                  onClick={() => {
                    soundEngine.playButtonClick();
                    onEnter(codeInput);
                  }}
                >
                  Войти
                </button>
              </div>
            </div>

            <button
              type="button"
              className="cw-btn-3d btn-blue btn-lg btn-block menu-btn-decks"
              onClick={() => {
                soundEngine.playCardDraw();
                onDecks();
              }}
              onMouseEnter={preloadDecksScreen}
              onFocus={preloadDecksScreen}
              onTouchStart={preloadDecksScreen}
            >
              <IconBook size={18} />
              <span className="decks-btn-full">Гримуар колод (Каталог)</span>
              <span className="decks-btn-short">Гримуар колод</span>
            </button>
          </div>

          <div className="main-menu-foot">
            <div className="main-menu-foot-row">
              <button
                type="button"
                className="cw-btn-3d btn-paper btn-sm"
                onClick={() => {
                  soundEngine.playButtonClick();
                  setRulesOpen(true);
                }}
              >
                <IconScroll size={15} /> Правила
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-paper btn-sm"
                onClick={() => {
                  soundEngine.playButtonClick();
                  setSettingsOpen(true);
                }}
              >
                <IconSettings size={15} /> Настройки
              </button>
              <PwaInstallButton />
              {fullscreen.supported && (
                <button
                  type="button"
                  className="cw-btn-3d btn-paper btn-sm cw-fs-toggle-btn"
                  aria-pressed={fullscreen.isFullscreen}
                  aria-label={fullscreen.isFullscreen ? 'Выйти из полного экрана' : 'Полный экран'}
                  title={fullscreen.isFullscreen ? 'Выйти из полного экрана' : 'Полный экран'}
                  onClick={() => {
                    soundEngine.playButtonClick();
                    fullscreen.toggle();
                  }}
                >
                  {fullscreen.isFullscreen ? '✕' : '⛶'}
                </button>
              )}
            </div>
            <span className="main-menu-version">Версия {APP_VERSION}</span>
          </div>
        </div>
      </div>

      <RulesDialog
        open={rulesOpen}
        onClose={() => {
          soundEngine.playButtonClick();
          setRulesOpen(false);
        }}
      />

      <CwDialog
        open={settingsOpen}
        onClose={() => {
          soundEngine.playButtonClick();
          setSettingsOpen(false);
        }}
        className="cw-settings-dialog cw-felt-box"
        titleId="cw-settings-title"
        title={<><IconSettings size={18} /> Настройки</>}
      >

        <div className="cw-settings-body cw-paper-box">
          <div className="cw-setting-row">
            <div className="cw-setting-info">
              <strong>Звуковые эффекты</strong>
              <span>Щелчки, удары и флюп карт</span>
            </div>
            <button
              type="button"
              className={`cw-btn-3d ${muted ? 'btn-dark' : 'btn-green'} btn-sm`}
              onClick={() => {
                const next = !muted;
                soundEngine.setMuted(next);
                setMuted(next);
                if (!next) soundEngine.playButtonClick();
              }}
            >
              {muted ? <><IconVolumeOff size={15} /> Выкл</> : <><IconVolumeOn size={15} /> Вкл</>}
            </button>
          </div>

          <label className="cw-setting-slider-row">
            <span>Громкость эффектов: {volume}%</span>
            <input
              id="settings-sfx-volume"
              name="sfxVolume"
              type="range"
              min={0}
              max={100}
              value={volume}
              disabled={muted}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                soundEngine.setVolume(v / 100);
              }}
            />
          </label>

          <div className="cw-setting-row">
            <div className="cw-setting-info">
              <strong>Музыка</strong>
              <span>Фоновая мелодия Земель Ууу</span>
            </div>
            <button
              type="button"
              className={`cw-btn-3d ${music ? 'btn-green' : 'btn-dark'} btn-sm`}
              onClick={() => {
                const next = soundEngine.toggleMusic();
                setMusic(next);
                if (next) soundEngine.playButtonClick();
              }}
            >
              {music ? <><IconMusic size={15} /> Вкл</> : <><IconVolumeOff size={15} /> Выкл</>}
            </button>
          </div>

          <div className="cw-setting-row">
            <div className="cw-setting-info">
              <strong>Качество графики 3D</strong>
              <span>Тени и сглаживание на столе</span>
            </div>
            <button
              type="button"
              className={`cw-btn-3d ${quality === 'high' ? 'btn-blue' : 'btn-paper'} btn-sm`}
              onClick={() => {
                soundEngine.playButtonClick();
                setQuality(quality === 'high' ? 'low' : 'high');
              }}
            >
              {quality === 'high' ? 'Высокое' : 'Низкое'}
            </button>
          </div>

          <div className="cw-setting-row">
            <div className="cw-setting-info">
              <strong>Тряска камеры</strong>
              <span>Отдача при сильных ударах и броске помидора</span>
            </div>
            <button
              type="button"
              className={`cw-btn-3d ${shake ? 'btn-green' : 'btn-dark'} btn-sm`}
              onClick={() => {
                const next = !shake;
                soundEngine.setShakeEnabled(next);
                setShake(next);
                soundEngine.playButtonClick();
              }}
            >
              {shake ? 'Вкл' : 'Выкл'}
            </button>
          </div>

          {isLocalDevHost() && (
            <div className="cw-setting-row">
              <div className="cw-setting-info">
                <strong>Локальные dev-инструменты</strong>
                <span>Доступны только на localhost / 127.0.0.1</span>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="cw-btn-3d btn-blue btn-sm"
                  onClick={() => {
                    soundEngine.playButtonClick();
                    setSettingsOpen(false);
                    onOpenSandbox();
                  }}
                >
                  Стенд механик
                </button>
                <button
                  type="button"
                  className="cw-btn-3d btn-purple btn-sm"
                  onClick={() => {
                    soundEngine.playButtonClick();
                    setSettingsOpen(false);
                    onOpenDesignLab();
                  }}
                >
                  Дизайн-лаб
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="cw-settings-foot">
          <button
            type="button"
            className="cw-btn-3d btn-green btn-block"
            onClick={() => {
              soundEngine.playButtonClick();
              setSettingsOpen(false);
            }}
          >
            Готово
          </button>
        </div>
      </CwDialog>
    </main>
  );
}

function NicknameScreen({ code, onDone }: { code: string; onDone: (nick: string) => void }) {
  const [nick, setNick] = useState('');
  return (
    <main className="main-menu ui-v2 treehouse-menu">
      <div className="main-menu-content">
        <div className="main-menu-panel cw-felt-box">
          <div className="menu-header-sign">
            <h1 className="menu-title-logo">Card Wars</h1>
            <p className="main-menu-subtitle">Комната {code}: представьтесь, чтобы занять место за столом</p>
          </div>
          <div className="main-menu-form cw-paper-box">
            <label className="field">
              <span className="field-label">Ваш ник</span>
              <input
                id="join-nickname"
                name="nickname"
                autoFocus
                placeholder="Введите ник"
                maxLength={20}
                value={nick}
                onChange={(e) => setNick(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && nick.trim()) {
                    soundEngine.playGong();
                    onDone(nick.trim());
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="cw-btn-3d btn-green btn-lg btn-block"
              disabled={!nick.trim()}
              onClick={() => {
                soundEngine.playGong();
                onDone(nick.trim());
              }}
            >
              <IconSword size={18} /> Занять место
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
