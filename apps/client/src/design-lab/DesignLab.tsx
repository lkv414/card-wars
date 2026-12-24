import { useEffect, useMemo, useRef, useState } from 'react';
import { wcagContrast } from './contrast';
import { CONTRAST_PAIRS, DEFAULT_TOKEN_VALUES, TOKEN_CONTROLS, type TokenControlDef } from './tokenCatalog';
import './design-lab.css';

const PRESETS_KEY = 'cw-design-lab-presets-v1';

interface SavedPreset {
  name: string;
  tokens: Record<string, string>;
}

type StageTab = 'kit' | 'menu' | 'lobby' | 'hud';
type ViewportPreset = 'fluid' | '360x800' | '800x360';

function readStoredPresets(): SavedPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SavedPreset =>
        Boolean(p) &&
        typeof p === 'object' &&
        typeof (p as SavedPreset).name === 'string' &&
        typeof (p as SavedPreset).tokens === 'object',
    );
  } catch {
    return [];
  }
}

function readCurrentRootTokens(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const def of TOKEN_CONTROLS) {
    const cur = styles.getPropertyValue(def.name).trim();
    out[def.name] = cur || def.defaultValue;
  }
  return out;
}

function parsePx(value: string, fallback: number): number {
  const m = /^-?\d+(?:\.\d+)?/.exec(value.trim());
  return m ? Math.round(Number(m[0])) : fallback;
}

export function DesignLab({
  onBack,
  onOpenSandbox,
}: {
  onBack: () => void;
  onOpenSandbox: () => void;
}) {
  const [tokens, setTokens] = useState<Record<string, string>>(() => ({
    ...DEFAULT_TOKEN_VALUES,
    ...readCurrentRootTokens(),
  }));
  const [tab, setTab] = useState<StageTab>('kit');
  const [viewport, setViewport] = useState<ViewportPreset>('fluid');
  const [presets, setPresets] = useState<SavedPreset[]>(() => readStoredPresets());
  const [presetName, setPresetName] = useState('');
  const [selectedPreset, setSelectedPreset] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [diskWritable, setDiskWritable] = useState(false);
  const [keepPreview, setKeepPreview] = useState(false);
  const keepPreviewRef = useRef(false);
  keepPreviewRef.current = keepPreview;

  useEffect(() => {
    let cancelled = false;
    fetch('/__dev/tokens')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; writable?: boolean; tokens?: Record<string, string> } | null) => {
        if (cancelled || !data?.ok || !data.writable) return;
        setDiskWritable(true);
        if (data.tokens) {
          setTokens((prev) => {
            const next = { ...prev };
            for (const def of TOKEN_CONTROLS) {
              if (data.tokens?.[def.name]) next[def.name] = data.tokens[def.name]!;
            }
            return next;
          });
        }
      })
      .catch(() => {
        if (!cancelled) setDiskWritable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Apply edits directly to :root custom properties in real time.
  useEffect(() => {
    const root = document.documentElement;
    for (const def of TOKEN_CONTROLS) {
      const val = tokens[def.name];
      if (val) root.style.setProperty(def.name, val);
    }
  }, [tokens]);

  // Restore clean :root overrides on unmount unless user opted to keep preview.
  useEffect(() => {
    return () => {
      if (keepPreviewRef.current) return;
      const root = document.documentElement;
      for (const def of TOKEN_CONTROLS) {
        root.style.removeProperty(def.name);
      }
    };
  }, []);

  const flash = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => {
      setStatusMsg((cur) => (cur === msg ? null : cur));
    }, 2800);
  };

  const groups = useMemo(() => {
    const map = new Map<TokenControlDef['group'], TokenControlDef[]>();
    for (const def of TOKEN_CONTROLS) {
      const list = map.get(def.group) ?? [];
      list.push(def);
      map.set(def.group, list);
    }
    return [...map.entries()];
  }, []);

  const contrastRows = useMemo(
    () =>
      CONTRAST_PAIRS.map((pair) => {
        const fg = tokens[pair.fg] ?? '#000000';
        const bg = tokens[pair.bg] ?? '#ffffff';
        const result = wcagContrast(fg, bg);
        return { ...pair, fg, bg, result };
      }),
    [tokens],
  );

  const exportCss = () => {
    const lines = TOKEN_CONTROLS.map((d) => `  ${d.name}: ${tokens[d.name] ?? d.defaultValue};`);
    return `:root {\n${lines.join('\n')}\n}`;
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(`${label} скопирован`);
    } catch {
      flash('Не удалось скопировать (проверьте права буфера)');
    }
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    const next = [...presets.filter((p) => p.name !== name), { name, tokens: { ...tokens } }];
    setPresets(next);
    setSelectedPreset(name);
    setPresetName('');
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
      flash(`Пресет «${name}» сохранён`);
    } catch {
      flash('Ошибка записи localStorage');
    }
  };

  const applyToDisk = async () => {
    try {
      const res = await fetch('/__dev/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokens }),
      });
      const data = (await res.json()) as { ok?: boolean; updated?: string[]; error?: string };
      if (data.ok) {
        flash(`tokens.css обновлён (${data.updated?.length ?? 0} токенов)`);
      } else {
        flash(data.error ?? 'Ошибка сохранения');
      }
    } catch {
      flash('Vite dev middleware недоступен');
    }
  };

  const stageSizeClass =
    viewport === '360x800'
      ? 'dlab-frame is-mobile-portrait'
      : viewport === '800x360'
        ? 'dlab-frame is-mobile-landscape'
        : 'dlab-frame is-fluid';

  return (
    <div className="dlab-shell ui-v2">
      <header className="dlab-topbar">
        <div className="dlab-topbar-group">
          <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={onBack}>
            ← Меню
          </button>
          <button type="button" className="cw-btn-3d btn-blue btn-sm" onClick={onOpenSandbox}>
            Стенд механик
          </button>
          <h1 className="dlab-heading">Лаборатория дизайна</h1>
        </div>

        <div className="dlab-topbar-group">
          <label className="dlab-sr-only" htmlFor="dlab-preset-select">
            Загрузить пресет
          </label>
          <select
            id="dlab-preset-select"
            name="presetSelect"
            className="dlab-select"
            value={selectedPreset}
            onChange={(e) => {
              const name = e.target.value;
              setSelectedPreset(name);
              const found = presets.find((p) => p.name === name);
              if (found) {
                setTokens((prev) => ({ ...prev, ...found.tokens }));
                flash(`Загружен пресет «${name}»`);
              }
            }}
          >
            <option value="">Пресеты ({presets.length})</option>
            {presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="cw-btn-3d btn-dark btn-sm"
            onClick={() => {
              setTokens({ ...DEFAULT_TOKEN_VALUES });
              setSelectedPreset('');
              flash('Сброшено к значениям по умолчанию');
            }}
          >
            Сброс
          </button>
          <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={() => copyText(exportCss(), 'CSS')}>
            CSS
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-paper btn-sm"
            onClick={() => copyText(JSON.stringify(tokens, null, 2), 'JSON')}
          >
            JSON
          </button>
          <button
            type="button"
            className="cw-btn-3d btn-green btn-sm"
            disabled={!diskWritable}
            title={
              diskWritable
                ? 'Записать изменённые значения напрямую в apps/client/src/styles/tokens.css'
                : 'Запись на диск активна в режиме vite dev (http://127.0.0.1:5173/design-lab)'
            }
            onClick={applyToDisk}
          >
            {diskWritable ? 'Сохранить в tokens.css' : 'Только экспорт'}
          </button>
        </div>
      </header>

      {statusMsg && <div className="dlab-toast" role="status">{statusMsg}</div>}

      <div className="dlab-body">
        <aside className="dlab-sidebar cw-felt-box" aria-label="Редактор токенов CSS">
          <div className="dlab-preset-save">
            <label className="dlab-sr-only" htmlFor="dlab-preset-name">
              Название нового пресета
            </label>
            <input
              id="dlab-preset-name"
              name="presetName"
              className="dlab-input"
              placeholder="Имя пресета…"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') savePreset();
              }}
            />
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm"
              disabled={!presetName.trim()}
              onClick={savePreset}
            >
              Сохранить
            </button>
          </div>

          <label className="dlab-keep-toggle">
            <input
              id="dlab-keep-preview"
              name="keepPreview"
              type="checkbox"
              checked={keepPreview}
              onChange={(e) => setKeepPreview(e.target.checked)}
            />
            <span>Оставить предпросмотр при выходе</span>
          </label>

          <div className="dlab-controls-scroll">
            <section className="dlab-section cw-paper-box">
              <h2 className="dlab-section-title">Контраст WCAG AA</h2>
              <ul className="dlab-contrast-list">
                {contrastRows.map((row) => {
                  const badge = !row.result
                    ? '—'
                    : row.result.aaNormal
                      ? 'AA'
                      : row.result.aaLarge
                        ? 'Крупн.'
                        : 'Низк.';
                  const cls = !row.result
                    ? ''
                    : row.result.aaNormal
                      ? 'is-pass'
                      : row.result.aaLarge
                        ? 'is-warn'
                        : 'is-fail';
                  return (
                    <li key={row.label} className="dlab-contrast-row">
                      <span className="dlab-contrast-swatch" style={{ background: row.bg, color: row.fg }}>
                        Аа
                      </span>
                      <span className="dlab-contrast-label">{row.label}</span>
                      <span className="dlab-contrast-ratio">{row.result ? `${row.result.ratio}:1` : 'n/a'}</span>
                      <span className={`dlab-contrast-badge ${cls}`}>{badge}</span>
                    </li>
                  );
                })}
              </ul>
            </section>

            {groups.map(([groupName, defs]) => (
              <section key={groupName} className="dlab-section cw-paper-box">
                <h2 className="dlab-section-title">{groupName}</h2>
                <div className="dlab-token-grid">
                  {defs.map((def) => {
                    const value = tokens[def.name] ?? def.defaultValue;
                    const inputId = `dlab-tok-${def.name.replace(/^-+/, '')}`;
                    if (def.kind === 'color') {
                      const hexOk = /^#[0-9a-f]{6}$/i.test(value);
                      return (
                        <div key={def.name} className="dlab-token-row">
                          <label htmlFor={inputId} className="dlab-token-label">
                            {def.label}
                            <code>{def.name}</code>
                          </label>
                          <div className="dlab-color-control">
                            <input
                              id={`${inputId}-pick`}
                              name={`${def.name}-pick`}
                              type="color"
                              aria-label={`${def.label} цвет`}
                              value={hexOk ? value : def.defaultValue}
                              onChange={(e) => setTokens((prev) => ({ ...prev, [def.name]: e.target.value }))}
                            />
                            <input
                              id={inputId}
                              name={def.name}
                              type="text"
                              className="dlab-hex-input"
                              value={value}
                              onChange={(e) => setTokens((prev) => ({ ...prev, [def.name]: e.target.value }))}
                            />
                          </div>
                        </div>
                      );
                    }
                    const num = parsePx(value, parsePx(def.defaultValue, 8));
                    return (
                      <div key={def.name} className="dlab-token-row">
                        <label htmlFor={inputId} className="dlab-token-label">
                          {def.label}
                          <code>{num}px</code>
                        </label>
                        <input
                          id={inputId}
                          name={def.name}
                          type="range"
                          min={def.min ?? 0}
                          max={def.max ?? 40}
                          value={num}
                          onChange={(e) => setTokens((prev) => ({ ...prev, [def.name]: `${e.target.value}px` }))}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </aside>

        <main className="dlab-stage">
          <div className="dlab-stage-bar">
            <div className="dlab-tabs" role="tablist" aria-label="Предпросмотр">
              {([
                ['kit', 'Craft Kit'],
                ['menu', 'Меню'],
                ['lobby', 'Лобби'],
                ['hud', 'HUD и промпты'],
              ] as Array<[StageTab, string]>).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`cw-btn-3d btn-sm ${tab === id ? 'btn-green' : 'btn-dark'}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="dlab-viewports" role="group" aria-label="Размер экрана">
              {([
                ['fluid', 'Полная ширина'],
                ['360x800', '360×800'],
                ['800x360', '800×360'],
              ] as Array<[ViewportPreset, string]>).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`cw-btn-3d btn-sm ${viewport === id ? 'btn-blue' : 'btn-paper'}`}
                  onClick={() => setViewport(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="dlab-canvas-well">
            <div className={stageSizeClass}>
              {tab === 'kit' && (
                <div className="dlab-showcase">
                  <div className="cw-felt-box dlab-card-pad">
                    <h2 className="cw-ink-title" style={{ color: 'var(--cw-cream)', margin: '0 0 8px' }}>
                      Контейнер войлока (.cw-felt-box)
                    </h2>
                    <p style={{ color: 'var(--cw-sage-muted)', margin: '0 0 12px', fontSize: 14 }}>
                      Основная обложка меню, лобби и карточек управления.
                    </p>
                    <div className="dlab-btn-row">
                      <button type="button" className="cw-btn-3d btn-green">Создать</button>
                      <button type="button" className="cw-btn-3d btn-blue">Колоды</button>
                      <button type="button" className="cw-btn-3d btn-orange">Войти</button>
                      <button type="button" className="cw-btn-3d btn-red">Сброс</button>
                      <button type="button" className="cw-btn-3d btn-purple">Бот</button>
                      <button type="button" className="cw-btn-3d btn-dark">Отмена</button>
                      <button type="button" className="cw-btn-3d btn-paper">Правила</button>
                      <button type="button" className="cw-btn-3d btn-green" disabled>Неактивна</button>
                    </div>
                  </div>

                  <div className="cw-paper-box dlab-card-pad">
                    <h2 style={{ color: 'var(--cw-ink)', margin: '0 0 8px', fontSize: 20 }}>
                      Бумажная панель (.cw-paper-box)
                    </h2>
                    <p style={{ color: 'var(--cw-ink-muted)', margin: '0 0 12px', fontSize: 14 }}>
                      Проверка читаемости форм, подписей и статусных бейджей.
                    </p>
                    <div className="dlab-form-row">
                      <label className="field">
                        <span className="field-label">Никнейм</span>
                        <input id="dlab-demo-nick" name="demoNick" defaultValue="Финн" />
                      </label>
                      <label className="field">
                        <span className="field-label">Код комнаты</span>
                        <input id="dlab-demo-code" name="demoCode" defaultValue="4821" />
                      </label>
                    </div>
                    <div className="dlab-mana-demo">
                      {[18, 42, 68, 35, 16].map((h, i) => (
                        <div key={i} className="dlab-mana-col">
                          <div className="dlab-mana-bar" style={{ height: `${h}px` }} />
                          <span>{i}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'menu' && (
                <div className="dlab-preview-menu">
                  <div className="main-menu-panel cw-felt-box dlab-menu-card">
                    <div className="menu-header-sign">
                      <h2 className="menu-title-logo">CARD WARS</h2>
                      <p className="main-menu-subtitle">«Я флопаю свинку!» — тест контраста и пропорций</p>
                    </div>
                    <div className="main-menu-form cw-paper-box">
                      <label className="field">
                        <span className="field-label">Ваш ник</span>
                        <input id="dlab-menu-nick" name="menuDemoNick" defaultValue="Бимо" />
                      </label>
                      <button type="button" className="cw-btn-3d btn-green btn-block">Создать битву</button>
                      <button type="button" className="cw-btn-3d btn-purple btn-block">Спарринг с ботом</button>
                      <button type="button" className="cw-btn-3d btn-blue btn-block">Гримуар колод</button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'lobby' && (
                <div className="dlab-showcase">
                  <div className="cw-felt-box dlab-card-pad">
                    <h2 style={{ color: 'var(--cw-cream)', margin: '0 0 8px', fontSize: 20 }}>
                      Лобби · Код 4821
                    </h2>
                    <div className="dlab-lobby-seats">
                      {['Финн (Хост)', 'Джейк (Бот)', 'Свободно', 'Свободно'].map((seat, i) => (
                        <div key={i} className="cw-paper-box dlab-seat-card">
                          <strong>{seat}</strong>
                          <span>{i < 2 ? 'Готов · 40 карт' : 'Ожидание игрока'}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'hud' && (
                <div className="dlab-showcase">
                  <div className="cw-felt-box dlab-card-pad">
                    <h2 style={{ color: 'var(--cw-gold)', margin: '0 0 6px', fontSize: 18 }}>
                      «3 с верха колоды → 1 в сброс»
                    </h2>
                    <p style={{ color: 'var(--cw-cream)', margin: '0 0 12px', fontSize: 13 }}>
                      Выберите 1 карту, чтобы отправить в сброс. Остальные 2 уйдут в руку.
                    </p>
                    <div className="dlab-cards-row">
                      {['Кукуруза', 'Лёд', 'Болото'].map((land, i) => (
                        <div key={land} className="cw-paper-box dlab-mini-card">
                          <span className="dlab-mini-cost">{i + 1}</span>
                          <strong>Карта #{i + 1}</strong>
                          <span>{land}</span>
                        </div>
                      ))}
                    </div>
                    <div className="dlab-btn-row" style={{ marginTop: 12 }}>
                      <button type="button" className="cw-btn-3d btn-green btn-sm">Применить</button>
                      <button type="button" className="cw-btn-3d btn-dark btn-sm">Пропустить</button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
