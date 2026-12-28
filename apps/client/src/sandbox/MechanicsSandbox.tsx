import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameEvent, SandboxLayout, SandboxMechanicMeta } from '@card-wars/protocol';
import { ArrowLeft, PanelRightClose, PanelRightOpen, Plus, RotateCcw } from 'lucide-react';
import { MatchScreenV4 } from '../v4/features/match';
import { Button, Input, cn } from '../v4/shared/ui';
import { useConnectionStore, useMatchUiStore } from '../v4/stores';
import { SandboxConnection } from './SandboxConnection';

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

export function MechanicsSandbox({ onBack }: { onBack: () => void }) {
  const view = useConnectionStore((s) => s.view);
  const [connStatus, setConnStatus] = useState<'connecting' | 'connected' | 'closed'>('connecting');
  const [layout, setLayout] = useState<SandboxLayout>('1v1');
  const [mechanics, setMechanics] = useState<SandboxMechanicMeta[]>([]);
  const [query, setQuery] = useState('');
  const [activeMechId, setActiveMechId] = useState<string | null>(null);
  const [wireLog, setWireLog] = useState<WireLogEntry[]>([]);
  const [eventsCount, setEventsCount] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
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
    useMatchUiStore.getState().resetInteraction();
    useConnectionStore.getState().connectCustomTransport(conn);
    return () => {
      useConnectionStore.getState().disconnect();
      useMatchUiStore.getState().resetInteraction();
    };
  }, [conn]);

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

  const p1 = view?.players.p1;

  return (
    <div className="relative h-dvh w-dvw overflow-hidden bg-cw-surface text-cw-text">
      {view ? (
        <MatchScreenV4 onExitToMenu={onBack} />
      ) : (
        <div className="flex h-full w-full items-center justify-center p-6">
          <div className="flex max-w-sm flex-col gap-3 rounded-xl border border-cw-border-strong bg-cw-surface-container p-5 text-center shadow-cw-panel">
            <h2 className="m-0 font-display text-lg font-bold">
              {connStatus === 'closed' ? 'Стенд не подключён' : 'Подключение к стенду...'}
            </h2>
            <p className="m-0 text-sm text-cw-text-secondary">
              {connStatus === 'closed'
                ? 'Запустите локальный wrangler dev на порту 8787 и обновите страницу.'
                : 'Ожидание ответа от /ws-sandbox'}
            </p>
            <div className="flex justify-center gap-2 pt-1">
              {connStatus === 'closed' && (
                <Button variant="primary" size="sm" onClick={() => location.reload()}>
                  Повторить
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={onBack}>
                В меню
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Compact floating top-left dev bar */}
      <div className="fixed left-2 top-2 z-40 flex flex-wrap items-center gap-1.5 rounded-lg border border-cw-border-strong bg-cw-surface-container/92 p-1.5 shadow-cw-panel backdrop-blur-xs">
        <Button variant="secondary" size="sm" className="h-7 px-2 text-xs" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Меню
        </Button>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-bold',
            connStatus === 'connected'
              ? 'bg-cw-success/20 text-cw-success'
              : connStatus === 'closed'
                ? 'bg-cw-danger/20 text-cw-danger'
                : 'bg-cw-warning/20 text-cw-warning',
          )}
        >
          {connStatus === 'connected' ? 'LIVE' : connStatus === 'closed' ? 'OFF' : '...'}
        </span>

        {LAYOUTS.map((l) => (
          <Button
            key={l.id}
            variant={layout === l.id ? 'primary' : 'ghost'}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              setActiveMechId(null);
              conn.reset(l.id);
            }}
          >
            {l.label}
          </Button>
        ))}

        <Button
          variant="secondary"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => {
            setActiveMechId(null);
            useMatchUiStore.getState().resetInteraction();
            conn.reset(layout);
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Сброс
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => conn.setActions((p1?.actions ?? 0) + 3)}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />3 ОД
        </Button>
        <Button
          variant={drawerOpen ? 'primary' : 'secondary'}
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => setDrawerOpen((v) => !v)}
        >
          {drawerOpen ? <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" /> : <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />}
          Механики ({mechanics.length})
        </Button>
      </div>

      {/* Collapsible mechanics list drawer */}
      {drawerOpen && (
        <aside className="fixed bottom-2 left-2 top-14 z-40 flex w-[min(92vw,320px)] flex-col gap-2.5 rounded-xl border border-cw-border-strong bg-cw-surface-container/96 p-3 shadow-cw-panel backdrop-blur-xs">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск механики..."
            className="h-9 text-xs"
          />
          <div className="cw-scroll flex-1 min-h-0 flex flex-col gap-2 pr-1">
            {grouped.map(([category, items]) => (
              <div key={category} className="flex flex-col gap-1">
                <div className="text-[10px] font-bold uppercase tracking-wide text-cw-text-muted">
                  {category} ({items.length})
                </div>
                {items.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setActiveMechId(m.id);
                      useMatchUiStore.getState().resetInteraction();
                      conn.trigger(m.id);
                    }}
                    className={cn(
                      'rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer',
                      activeMechId === m.id
                        ? 'border-cw-primary bg-cw-secondary'
                        : 'border-cw-border bg-cw-surface-input hover:bg-cw-secondary/70',
                    )}
                  >
                    <div className="text-xs font-bold text-cw-text">{m.title}</div>
                    <div className="mt-0.5 text-[11px] text-cw-text-muted line-clamp-2">{m.description}</div>
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="border-t border-cw-border pt-2">
            <div className="text-[10px] font-bold text-cw-text-muted mb-1">
              WS лог ({eventsCount} событий)
            </div>
            <div className="cw-scroll max-h-24 text-[10px] text-cw-text-secondary font-mono">
              {wireLog.map((row) => (
                <div key={row.id} className="truncate">
                  {row.dir === 'out' ? '→ ' : '← '}
                  {row.summary}
                </div>
              ))}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
