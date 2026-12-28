import { Suspense, lazy, useEffect, useMemo, type ReactNode } from 'react';
import { soundEngine } from '../../sound/SoundEngine';
import { useSettingsStore } from '../stores/settingsStore';
import { deriveCustomThemeVars } from './custom-slate/accentColor';
import { getThemePack } from './registry';

/**
 * Applies the active ThemePack CSS variables, dataset flag, audio profile, and optional
 * lazy-loaded app backdrop behind all 2D screens without touching game logic.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const themeId = useSettingsStore((s) => s.themeId);
  const customTheme = useSettingsStore((s) => s.customTheme);
  const quality = useSettingsStore((s) => s.quality);
  const pack = useMemo(() => getThemePack(themeId), [themeId]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = pack.id;
    root.dataset.quality = quality;
    const vars = pack.id === 'custom-slate' ? deriveCustomThemeVars(customTheme) : pack.cssVars;
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value);
    }
    soundEngine.setProfile(pack.soundProfile);
  }, [customTheme, pack, quality]);

  const Backdrop = useMemo(() => {
    if (!pack.loadAppBackdrop) return null;
    return lazy(pack.loadAppBackdrop);
  }, [pack]);

  return (
    <div className="relative min-h-[100dvh] w-full text-cw-text" style={{ backgroundColor: 'var(--cw-surface)' }}>
      {Backdrop && (
        <Suspense fallback={null}>
          <Backdrop quality={quality} />
        </Suspense>
      )}
      <div className="relative z-10 min-h-[100dvh] w-full">{children}</div>
    </div>
  );
}
