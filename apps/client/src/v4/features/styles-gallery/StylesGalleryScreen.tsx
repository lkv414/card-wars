import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Moon, Sun } from 'lucide-react';
import { soundEngine } from '../../../sound/SoundEngine';
import { useSettingsStore, type ThemeId } from '../../stores';
import {
  CUSTOM_ACCENT_PRESETS,
  THEME_PACKS,
  normalizeHexColor,
  type CustomThemeConfig,
  type ThemePack,
} from '../../themes';
import { Button, Input, Panel } from '../../shared/ui';

export interface StylesGalleryScreenProps {
  onBack: () => void;
}

/**
 * Native color picker that commits on release (DOM `change` event) instead of
 * every drag pixel, keeping full-page theme styling silky smooth with zero lag.
 */
function DeferredColorField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (hex: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const handleCommit = () => {
      const next = normalizeHexColor(el.value, value);
      setDraft(next);
      commitRef.current(next);
    };
    el.addEventListener('change', handleCommit);
    return () => {
      el.removeEventListener('change', handleCommit);
    };
  }, [value]);

  return (
    <div className="flex flex-col gap-1 min-w-0">
      <span className="text-[11px] font-bold text-cw-text-muted">{label}</span>
      <div className="flex items-center gap-1.5">
        <label
          title={`Выбрать цвет: ${label}`}
          className="relative h-8 w-8 shrink-0 cursor-pointer rounded-md border border-cw-border-strong overflow-hidden"
          style={{ backgroundColor: draft }}
        >
          <input
            ref={inputRef}
            type="color"
            aria-label={label}
            defaultValue={value}
            onInput={(e) => {
              // Update only local swatch preview while dragging — zero global CSS thrashing
              setDraft((e.target as HTMLInputElement).value.toUpperCase());
            }}
            className="absolute inset-0 opacity-0 cursor-pointer h-full w-full"
          />
        </label>
        <Input
          aria-label={`HEX-код: ${label}`}
          value={draft}
          maxLength={7}
          onChange={(e) => {
            const val = e.target.value;
            setDraft(val);
            if (/^#?[0-9a-f]{6}$/i.test(val.trim())) {
              onCommit(normalizeHexColor(val, value));
            }
          }}
          onBlur={() => setDraft(value)}
          className="h-8 w-full min-w-[78px] px-2 font-mono text-xs"
        />
      </div>
    </div>
  );
}

function ThemePreviewArt({
  pack,
  customOverride,
}: {
  pack: ThemePack;
  customOverride?: CustomThemeConfig;
}) {
  const surface = customOverride?.background ?? pack.preview.surface;
  const panel = customOverride
    ? customOverride.mode === 'light'
      ? '#FFFFFF'
      : '#2E2B28'
    : pack.preview.panel;
  const accent = customOverride?.primary ?? pack.preview.accent;
  const accentAlt = customOverride?.accent ?? pack.preview.accentAlt;
  const style = pack.preview.style;

  return (
    <div
      className="relative h-36 sm:h-40 w-full overflow-hidden rounded-lg border border-cw-border"
      style={{ backgroundColor: surface }}
    >
      {style === 'hologram' && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-2/3 opacity-70"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(92,234,217,0.32) 1px, transparent 1px), linear-gradient(to bottom, rgba(92,234,217,0.32) 1px, transparent 1px)',
            backgroundSize: '20px 20px',
            transform: 'perspective(180px) rotateX(55deg)',
            transformOrigin: '50% 100%',
          }}
        />
      )}
      {style === 'candy' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-45"
          style={{
            backgroundImage:
              'repeating-linear-gradient(-45deg, rgba(217,70,130,0.12) 0px, rgba(217,70,130,0.12) 14px, transparent 14px, transparent 28px)',
          }}
        />
      )}
      {style === 'lich' && (
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-60"
          style={{
            backgroundImage:
              'radial-gradient(circle at 28% 52%, rgba(92,184,59,0.28) 0%, transparent 56%), radial-gradient(circle at 78% 48%, rgba(132,223,92,0.16) 0%, transparent 52%)',
          }}
        />
      )}

      {/* Mini tabletop cards */}
      <div className="absolute left-5 top-1/2 -translate-y-1/2 flex items-center">
        {[-12, -2, 10].map((deg, idx) => (
          <div
            key={idx}
            className="h-20 w-14 -mr-5 rounded-md border shadow-md"
            style={{
              backgroundColor: idx === 1 ? accent : panel,
              borderColor: accentAlt,
              transform: `rotate(${deg}deg) translateY(${idx === 1 ? -4 : 2}px)`,
            }}
          />
        ))}
      </div>

      {/* Mini right command block preview */}
      <div
        className="absolute right-4 top-1/2 -translate-y-1/2 flex h-24 w-28 flex-col justify-between rounded-md border p-2.5"
        style={{
          backgroundColor: panel,
          borderColor: customOverride?.mode === 'light' ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.16)',
        }}
      >
        <div className="h-2 w-14 rounded-full" style={{ backgroundColor: accentAlt, opacity: 0.78 }} />
        <div className="h-5 w-full rounded-sm" style={{ backgroundColor: accent }} />
        <div className="flex gap-1.5">
          <div className="h-3 flex-1 rounded-sm" style={{ backgroundColor: accentAlt, opacity: 0.25 }} />
          <div className="h-3 flex-1 rounded-sm" style={{ backgroundColor: accentAlt, opacity: 0.25 }} />
        </div>
      </div>
    </div>
  );
}

export function StylesGalleryScreen({ onBack }: StylesGalleryScreenProps) {
  const activeThemeId = useSettingsStore((s) => s.themeId);
  const customTheme = useSettingsStore((s) => s.customTheme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const setCustomTheme = useSettingsStore((s) => s.setCustomTheme);

  const updateCustom = (patch: Partial<CustomThemeConfig>) => {
    setCustomTheme(patch);
    if (activeThemeId !== 'custom-slate') {
      setTheme('custom-slate');
    }
  };

  return (
    <main className="h-[100dvh] w-full overflow-hidden flex flex-col px-4 py-4 sm:px-8 sm:py-6">
      <div className="mx-auto flex h-full w-full max-w-[1200px] flex-col gap-5 min-h-0">
        <header className="flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                soundEngine.playButtonClick();
                onBack();
              }}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Назад
            </Button>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-cw-text m-0">Стили</h1>
          </div>
        </header>

        <div className="cw-scroll flex-1 min-h-0 pr-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-2">
            {THEME_PACKS.map((pack) => {
              const isReady = pack.status === 'ready';
              const isActive = isReady && activeThemeId === pack.id;
              const isCustom = pack.id === 'custom-slate';

              return (
                <Panel
                  key={pack.id}
                  padding="md"
                  className="flex flex-col gap-3 min-w-0"
                >
                  <ThemePreviewArt
                    pack={pack}
                    customOverride={isCustom ? customTheme : undefined}
                  />

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="font-display text-lg font-bold text-cw-text m-0 truncate">
                        {pack.name}
                      </h2>
                      <p className="text-xs font-semibold text-cw-text-muted m-0 mt-0.5">
                        {pack.tagline}
                      </p>
                    </div>

                    {isReady ? (
                      isActive ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-cw-surface-input border border-cw-border-strong px-3 py-1.5 text-xs font-bold text-cw-text">
                          <Check className="h-3.5 w-3.5 text-cw-success" aria-hidden="true" />
                          Активен
                        </span>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            setTheme(pack.id as ThemeId);
                            soundEngine.playCardSelect();
                          }}
                        >
                          Выбрать
                        </Button>
                      )
                    ) : (
                      <span className="shrink-0 rounded-sm bg-cw-surface-input px-3 py-1.5 text-xs font-bold text-cw-text-muted">
                        Скоро
                      </span>
                    )}
                  </div>

                  <p className="text-sm text-cw-text-secondary m-0 leading-relaxed">
                    {pack.description}
                  </p>

                  {isCustom && (
                    <div className="flex flex-col gap-3 rounded-lg border border-cw-border bg-cw-surface-input p-3">
                      {/* Light / Dark toggle + quick presets */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex rounded-md border border-cw-border bg-cw-surface-container p-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              updateCustom({ mode: 'dark' });
                              soundEngine.playCardSelect();
                            }}
                            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-bold cursor-pointer ${
                              customTheme.mode === 'dark'
                                ? 'bg-cw-primary text-cw-on-primary'
                                : 'text-cw-text-secondary hover:text-cw-text'
                            }`}
                          >
                            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                            Тёмная
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              updateCustom({ mode: 'light' });
                              soundEngine.playCardSelect();
                            }}
                            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-bold cursor-pointer ${
                              customTheme.mode === 'light'
                                ? 'bg-cw-primary text-cw-on-primary'
                                : 'text-cw-text-secondary hover:text-cw-text'
                            }`}
                          >
                            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                            Светлая
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {CUSTOM_ACCENT_PRESETS.map((preset) => {
                            const selected = customTheme.primary === preset.primary;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                aria-label={`Пресет ${preset.label}`}
                                title={preset.label}
                                onClick={() => {
                                  updateCustom({ primary: preset.primary, accent: preset.accent });
                                  soundEngine.playCardSelect();
                                }}
                                style={{ backgroundColor: preset.primary }}
                                className={`h-6 w-6 rounded-full cursor-pointer transition-transform hover:scale-110 ${
                                  selected
                                    ? 'ring-2 ring-cw-text ring-offset-2 ring-offset-cw-surface-input'
                                    : 'border border-white/25'
                                }`}
                              />
                            );
                          })}
                        </div>
                      </div>

                      {/* Deferred pickers: Primary, Accent, Background (commits on release — zero drag lag!) */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <DeferredColorField
                          label="Основной"
                          value={customTheme.primary}
                          onCommit={(primary) => updateCustom({ primary })}
                        />
                        <DeferredColorField
                          label="Акцент"
                          value={customTheme.accent}
                          onCommit={(accent) => updateCustom({ accent })}
                        />
                        <DeferredColorField
                          label="Фон"
                          value={customTheme.background}
                          onCommit={(background) => updateCustom({ background })}
                        />
                      </div>
                      <span className="text-[11px] text-cw-text-muted">
                        Цвет применится после выбора и закрытия палитры — без подвисаний.
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    {pack.capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="rounded-sm bg-cw-surface-input px-2 py-0.5 text-xs font-semibold text-cw-text-muted"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </Panel>
              );
            })}
          </div>
        </div>

        <footer className="shrink-0 text-xs font-semibold text-cw-text-muted">
          Выбор стиля сохраняется отдельно на каждом устройстве
        </footer>
      </div>
    </main>
  );
}
