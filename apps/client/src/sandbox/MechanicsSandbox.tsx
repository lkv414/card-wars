import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { GameEvent, SandboxLayout, SandboxMechanicMeta } from '@card-wars/protocol';
import { setUi, useGame } from '../store';
import { Hud } from '../game/hud/Hud';
import { SandboxConnection } from './SandboxConnection';
import './sandbox.css';

const Scene = lazy(() => import('../game/scene/Scene').then((m) => ({ default: m.Scene })));

const LAYOUTS: Array<{ id: SandboxLayout; label: string }> = [
  { id: '1v1', label: '1v1' },
  { id: 'ffa4', label: 'FFA 4' },
  { id: '2v2_wall', label: '2v2 Стена' },
  { id: '2v2_neighbors', label: '2v2 Соседи' },
];

interface WireLogEntry {
  id: number;
  dir: 'in' | 'out';
  summary: string;
  at: number;
}

export function MechanicsSandbox({
  onBack,
  onOpenDesignLab,
}: {
  onBack: () => void;
  onOpenDesignLab: () => void;
}) {
  const view = useGame((s) => s.view);
  const [connStatus, setConnStatus] = useState<'connecting' | 'connected' | 'closed'>('connecting');
  const [layout, setLayout] = useState<SandboxLayout>('1v1');
  const [mechanics, setMechanics] = useState<SandboxMechanicMeta[]>([]);
  const [query, setQuery] = useState('');
  const [activeMechId, setActiveMechId] = useState<string | null>(null);
  const [wireLog, setWireLog] = useState<WireLogEntry[]>([]);
  const [eventsCount, setEventsCount] = useState(0);
  const [logOpen, setLogOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 820,
  );
  const logSeqRef = useRef(1);

  const sessionId = useMemo(() => {
    try {
      const existing = sessionStorage.getItem('cw-sandbox-session');
      if (existing) return existing;
      const next = `s-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('cw-sandbox-session', next);
      return next;
    } catch {
      return 'default';
    }
  }, []);

  const conn = useMemo(
    () =>
      new SandboxConnection(sessionId, {
        onReady: (nextLayout, nextMechanics) => {
          setLayout(nextLayout);
          setMechanics(nextMechanics);
        },
        onStatus: setConnStatus,
        onWireLog: (entry) => {
          const id = logSeqRef.current++;
          setWireLog((prev) => [{ id, ...entry }, ...prev].slice(0, 24));
        },
        onEvents: (events: GameEvent[]) => {
          setEventsCount((c) => c + events.length);
        },
      }),
    [sessionId],
  );

  useEffect(() => {
    setUi({ targeting: null, tokenRemovalDraft: null, damageDraft: null, showcaseMinimized: false });
    conn.connect();
    return () => {
      conn.close();
      setUi({ targeting: null, tokenRemovalDraft: null, damageDraft: null, showcaseMinimized: false });
    };
  }, [conn]);

  const featured = useMemo(() => mechanics.find((m) => m.featured) ?? null, [mechanics]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, SandboxMechanicMeta[]>();
    for (const m of mechanics) {
      if (
        q &&
        !m.title.toLowerCase().includes(q) &&
        !m.id.toLowerCase().includes(q) &&
        !m.category.toLowerCase().includes(q) &&
        !m.description.toLowerCase().includes(q)
      ) {
        continue;
      }
      const list = map.get(m.category) ?? [];
      list.push(m);
      map.set(m.category, list);
    }
    return [...map.entries()];
  }, [mechanics, query]);

  const runMechanic = (id: string) => {
    setActiveMechId(id);
    setUi({ targeting: null, tokenRemovalDraft: null, damageDraft: null, showcaseMinimized: false });
    conn.trigger(id);
    if (window.innerWidth < 820) {
      setDrawerOpen(false);
    }
  };

  const p1 = view?.players.p1;
  const notMyTurn = Boolean(view && !view.activePlayers.includes('p1') && !view.pending && view.status === 'running');

  return (
    <div className="sandbox-shell ui-v2">
      <div className="sandbox-stage">
        {view ? (
          <>
            <Suspense fallback={<div className="sandbox-loading">Загрузка 3D-стола…</div>}>
              <Scene />
            </Suspense>
            <Hud code="SANDBOX" />
          </>
        ) : (
          <div className="sandbox-loading">
            {connStatus === 'closed' ? (
              <div className="cw-paper-box sandbox-offline-card">
                <h2>Стенд не подключён</h2>
                <p>Запустите локальный wrangler dev на порту 8787 и обновите страницу.</p>
                <div className="sandbox-offline-actions">
                  <button type="button" className="cw-btn-3d btn-green btn-sm" onClick={() => location.reload()}>
                    Повторить
                  </button>
                  <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={onBack}>
                    В меню
                  </button>
                </div>
              </div>
            ) : (
              'Подключение к локальному серверу стенда…'
            )}
          </div>
        )}

        <header className="sandbox-topbar" aria-label="Панель стенда механик">
          <div className="sandbox-topbar-group">
            <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={onBack}>
              ← Меню
            </button>
            <button type="button" className="cw-btn-3d btn-blue btn-sm" onClick={onOpenDesignLab}>
              Дизайн-лаб
            </button>
            <span className={`sandbox-status-dot is-${connStatus}`} title={connStatus === 'connected' ? 'WebSocket подключён' : connStatus}>
              {connStatus === 'connected' ? 'LIVE' : connStatus === 'connecting' ? '…' : 'OFF'}
            </span>
          </div>

          <div className="sandbox-topbar-group sandbox-layouts" role="group" aria-label="Раскладка стола">
            {LAYOUTS.map((l) => (
              <button
                key={l.id}
                type="button"
                className={`cw-btn-3d btn-sm ${layout === l.id ? 'btn-green' : 'btn-dark'}`}
                onClick={() => {
                  setActiveMechId(null);
                  conn.reset(l.id);
                }}
              >
                {l.label}
              </button>
            ))}
          </div>

          <div className="sandbox-topbar-group">
            <button
              type="button"
              className="cw-btn-3d btn-orange btn-sm"
              onClick={() => {
                setActiveMechId(null);
                setUi({ targeting: null, tokenRemovalDraft: null, damageDraft: null, showcaseMinimized: false });
                conn.reset(layout);
              }}
            >
              Сбросить стол
            </button>
            <button
              type="button"
              className="cw-btn-3d btn-paper btn-sm"
              onClick={() => conn.setActions((p1?.actions ?? 0) + 3)}
              title="Добавить 3 действия игроку"
            >
              +3 действ.
            </button>
            {view?.pending && (
              <button
                type="button"
                className="cw-btn-3d btn-red btn-sm"
                onClick={() => {
                  setUi({ targeting: null, tokenRemovalDraft: null, damageDraft: null, showcaseMinimized: false });
                  conn.clearPending();
                }}
              >
                Снять выбор
              </button>
            )}
            {notMyTurn && (
              <button
                type="button"
                className="cw-btn-3d btn-purple btn-sm"
                onClick={() => conn.passTurnToMe()}
              >
                Вернуть ход
              </button>
            )}
            <button
              type="button"
              className="cw-btn-3d btn-paper btn-sm sandbox-drawer-toggle"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((v) => !v)}
            >
              {drawerOpen ? 'Скрыть список' : `Механики (${mechanics.length})`}
            </button>
          </div>
        </header>
      </div>

      <aside className={`sandbox-drawer cw-felt-box ${drawerOpen ? 'is-open' : 'is-closed'}`} aria-label="Список движковых механик">
        <div className="sandbox-drawer-head">
          <div>
            <h1 className="sandbox-title">Стенд механик</h1>
            <p className="sandbox-counters">
              {p1
                ? `Рука: ${view?.myHand.length ?? 0} · Колода: ${p1.deckCount} · Сброс: ${p1.discard.length} · Действ.: ${p1.actions}`
                : 'Ожидание снапшота…'}
            </p>
          </div>
          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm sandbox-drawer-close"
            aria-label="Скрыть панель механик"
            onClick={() => setDrawerOpen(false)}
          >
            ✕
          </button>
        </div>

        <div className="sandbox-search-wrap">
          <label className="sandbox-sr-only" htmlFor="sandbox-mechanic-search">
            Поиск механик
          </label>
          <input
            id="sandbox-mechanic-search"
            name="mechanicSearch"
            className="sandbox-search"
            type="search"
            placeholder="Поиск примитива или категории…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {featured && !query.trim() && (
          <div className="sandbox-featured cw-paper-box">
            <span className="sandbox-featured-tag">★ Эталонная анимация</span>
            <strong>{featured.title}</strong>
            <p>{featured.description}</p>
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm btn-block"
              onClick={() => runMechanic(featured.id)}
            >
              Запустить сейчас
            </button>
          </div>
        )}

        <div className="sandbox-list-scroll">
          {grouped.length === 0 ? (
            <p className="sandbox-empty">Ничего не найдено по запросу «{query}»</p>
          ) : (
            grouped.map(([category, items]) => (
              <section key={category} className="sandbox-category">
                <h2 className="sandbox-category-title">
                  {category} <span>{items.length}</span>
                </h2>
                <div className="sandbox-category-list">
                  {items.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`sandbox-mech-item ${activeMechId === m.id ? 'is-active' : ''}`}
                      onClick={() => runMechanic(m.id)}
                    >
                      <span className="sandbox-mech-title">{m.title}</span>
                      <span className="sandbox-mech-desc">{m.description}</span>
                    </button>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        <section className={`sandbox-log ${logOpen ? 'is-open' : ''}`} aria-label="Журнал протокола и событий">
          <button
            type="button"
            className="sandbox-log-toggle"
            onClick={() => setLogOpen((v) => !v)}
          >
            <span>Лог WS / событий ({eventsCount})</span>
            <span>{logOpen ? '▾' : '▸'}</span>
          </button>
          {logOpen && (
            <ul className="sandbox-log-list">
              {wireLog.length === 0 ? (
                <li className="sandbox-log-empty">Пока нет сообщений</li>
              ) : (
                wireLog.map((entry) => (
                  <li key={entry.id} className={`sandbox-log-row is-${entry.dir}`}>
                    <span className="sandbox-log-dir">{entry.dir === 'out' ? '→' : '←'}</span>
                    <span className="sandbox-log-text">{entry.summary}</span>
                  </li>
                ))
              )}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
