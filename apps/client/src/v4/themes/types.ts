import type { ComponentType } from 'react';
import type { SoundProfile } from '../../sound/SoundEngine';
import type { Quality } from '../stores/settingsStore';

export type SceneThemeId = 'graphite-slate' | 'hologram-ooo' | 'candy-kingdom' | 'lich-shadow';
export type ActiveThemeId =
  | 'graphite-slate'
  | 'hologram-ooo'
  | 'custom-slate'
  | 'candy-kingdom'
  | 'lich-shadow';
export type ThemePackId = ActiveThemeId;

export interface ThemePreviewPalette {
  surface: string;
  panel: string;
  accent: string;
  accentAlt: string;
  style: 'slate' | 'hologram' | 'candy' | 'lich';
}

export interface ThemePack {
  id: ThemePackId;
  name: string;
  tagline: string;
  description: string;
  status: 'ready' | 'coming-soon';
  capabilities: string[];
  preview: ThemePreviewPalette;
  cssVars: Record<string, string>;
  sceneTheme: SceneThemeId;
  soundProfile: SoundProfile;
  loadAppBackdrop?: () => Promise<{ default: ComponentType<{ quality: Quality }> }>;
}
