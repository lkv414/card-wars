import { create } from 'zustand';
import { soundEngine } from '../../sound/SoundEngine';
import {
  DEFAULT_CUSTOM_THEME,
  normalizeHexColor,
  type CustomThemeConfig,
} from '../themes/custom-slate/accentColor';

export type Quality = 'low' | 'high';
export type ThemeId =
  | 'graphite-slate'
  | 'hologram-ooo'
  | 'custom-slate'
  | 'candy-kingdom'
  | 'lich-shadow';

const THEME_STORAGE_KEY = 'cw-v4-theme';
const CUSTOM_ACCENT_STORAGE_KEY = 'cw-v4-custom-accent';
const CUSTOM_THEME_STORAGE_KEY = 'cw-v4-custom-theme';

function readInitialTheme(): ThemeId {
  try {
    const val = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (
      val === 'hologram-ooo' ||
      val === 'graphite-slate' ||
      val === 'custom-slate' ||
      val === 'candy-kingdom' ||
      val === 'lich-shadow'
    ) {
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return 'graphite-slate';
}

function readInitialCustomTheme(): CustomThemeConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CUSTOM_THEME_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CustomThemeConfig>;
        return {
          mode: parsed.mode === 'light' ? 'light' : 'dark',
          primary: normalizeHexColor(parsed.primary ?? '', DEFAULT_CUSTOM_THEME.primary),
          accent: normalizeHexColor(parsed.accent ?? '', DEFAULT_CUSTOM_THEME.accent),
          background: normalizeHexColor(
            parsed.background ?? '',
            parsed.mode === 'light' ? '#F4F1EA' : DEFAULT_CUSTOM_THEME.background,
          ),
        };
      }
      const legacyAccent = localStorage.getItem(CUSTOM_ACCENT_STORAGE_KEY);
      if (legacyAccent) {
        return {
          ...DEFAULT_CUSTOM_THEME,
          primary: normalizeHexColor(legacyAccent, DEFAULT_CUSTOM_THEME.primary),
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_CUSTOM_THEME };
}

function readInitialQuality(): Quality {
  try {
    const val = typeof localStorage !== 'undefined' ? localStorage.getItem('cw-quality') : null;
    if (val === 'low' || val === 'high') return val;
  } catch {
    // ignore storage errors
  }
  return 'high';
}

export interface SettingsStore {
  themeId: ThemeId;
  customTheme: CustomThemeConfig;
  quality: Quality;
  muted: boolean;
  volume: number;
  musicVolume: number;
  music: boolean;
  shake: boolean;
  haptics: boolean;
  setTheme: (themeId: ThemeId) => void;
  setCustomTheme: (patch: Partial<CustomThemeConfig>) => void;
  setQuality: (quality: Quality) => void;
  setMuted: (muted: boolean) => void;
  setVolume: (volumePercent: number) => void;
  setMusicVolume: (volumePercent: number) => void;
  toggleMusic: () => void;
  setShake: (shake: boolean) => void;
  setHaptics: (haptics: boolean) => void;
}

const initialSound = soundEngine.getSettings();

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  themeId: readInitialTheme(),
  customTheme: readInitialCustomTheme(),
  quality: readInitialQuality(),
  muted: initialSound.muted,
  volume: Math.round(initialSound.volume * 100),
  musicVolume: Math.round(initialSound.musicVolume * 100),
  music: soundEngine.isMusicEnabled(),
  shake: soundEngine.isShakeEnabled(),
  haptics: soundEngine.isHapticsEnabled(),

  setTheme: (themeId) => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(THEME_STORAGE_KEY, themeId);
    } catch {
      // ignore storage errors
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = themeId;
    }
    set({ themeId });
  },

  setCustomTheme: (patch) => {
    const prev = get().customTheme;
    const nextMode = patch.mode ?? prev.mode;
    const next: CustomThemeConfig = {
      mode: nextMode,
      primary: patch.primary ? normalizeHexColor(patch.primary, prev.primary) : prev.primary,
      accent: patch.accent ? normalizeHexColor(patch.accent, prev.accent) : prev.accent,
      background: patch.background
        ? normalizeHexColor(patch.background, prev.background)
        : patch.mode && patch.mode !== prev.mode
          ? (patch.mode === 'light' ? '#F4F1EA' : '#22201E')
          : prev.background,
    };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CUSTOM_THEME_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // ignore storage errors
    }
    set({ customTheme: next });
  },

  setQuality: (quality) => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('cw-quality', quality);
    } catch {
      // ignore storage errors
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.quality = quality;
    }
    set({ quality });
  },

  setMuted: (muted) => {
    soundEngine.setMuted(muted);
    set({ muted });
  },

  setVolume: (volumePercent) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    soundEngine.setVolume(clamped / 100);
    set({ volume: clamped });
  },

  setMusicVolume: (volumePercent) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    soundEngine.setMusicVolume(clamped / 100);
    set({ musicVolume: clamped });
  },

  toggleMusic: () => {
    const next = soundEngine.toggleMusic();
    set({ music: next });
  },

  setShake: (shake) => {
    soundEngine.setShakeEnabled(shake);
    set({ shake });
  },

  setHaptics: (haptics) => {
    soundEngine.setHapticsEnabled(haptics);
    set({ haptics });
  },
}));
