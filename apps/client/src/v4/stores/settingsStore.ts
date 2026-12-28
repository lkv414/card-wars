import { create } from 'zustand';
import { soundEngine } from '../../sound/SoundEngine';
import { setQuality as applyGlobalQuality, type Quality } from '../../quality';

export type ThemeId = 'graphite-slate' | 'hologram-ooo';

const THEME_STORAGE_KEY = 'cw-v4-theme';

function readInitialTheme(): ThemeId {
  try {
    const val = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (val === 'hologram-ooo' || val === 'graphite-slate') return val;
  } catch {
    // ignore storage errors
  }
  return 'graphite-slate';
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
  quality: Quality;
  muted: boolean;
  volume: number;
  music: boolean;
  shake: boolean;
  setTheme: (themeId: ThemeId) => void;
  setQuality: (quality: Quality) => void;
  setMuted: (muted: boolean) => void;
  setVolume: (volumePercent: number) => void;
  toggleMusic: () => void;
  setShake: (shake: boolean) => void;
}

const initialSound = soundEngine.getSettings();

export const useSettingsStore = create<SettingsStore>((set) => ({
  themeId: readInitialTheme(),
  quality: readInitialQuality(),
  muted: initialSound.muted,
  volume: Math.round(initialSound.volume * 100),
  music: soundEngine.isMusicEnabled(),
  shake: soundEngine.isShakeEnabled(),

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

  setQuality: (quality) => {
    applyGlobalQuality(quality);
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

  toggleMusic: () => {
    const next = soundEngine.toggleMusic();
    set({ music: next });
  },

  setShake: (shake) => {
    soundEngine.setShakeEnabled(shake);
    set({ shake });
  },
}));
