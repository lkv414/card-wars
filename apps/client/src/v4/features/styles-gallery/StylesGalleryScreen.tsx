import { ArrowLeft, Check } from 'lucide-react';
import { soundEngine } from '../../../sound/SoundEngine';
import { useSettingsStore, type ThemeId } from '../../stores';
import { THEME_PACKS, type ThemePack } from '../../themes';
import { Button, Panel } from '../../shared/ui';

export interface StylesGalleryScreenProps {
  onBack: () => void;
}

function ThemePreviewArt({ pack }: { pack: ThemePack }) {
  const { surface, panel, accent, accentAlt, style } = pack.preview;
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
          borderColor: 'rgba(255,255,255,0.16)',
        }}
      >
        <div className="h-2 w-14 rounded-full" style={{ backgroundColor: accentAlt, opacity: 0.7 }} />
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
  const setTheme = useSettingsStore((s) => s.setTheme);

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
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {THEME_PACKS.map((pack) => {
              const isReady = pack.status === 'ready';
              const isActive = isReady && activeThemeId === pack.id;

              return (
                <Panel
                  key={pack.id}
                  padding="md"
                  className="flex flex-col gap-3 min-w-0"
                >
                  <ThemePreviewArt pack={pack} />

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
