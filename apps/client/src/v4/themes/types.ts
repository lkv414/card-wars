import type { ComponentType } from 'react';
import type { Quality } from '../../quality';

export type ThemePackId = 'graphite-slate' | 'hologram-ooo' | 'candy-kingdom' | 'lich-shadow';
export type ActiveThemeId = 'graphite-slate' | 'hologram-ooo';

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
  hudVariant: 'slate' | 'hologram';
  sceneTheme: ActiveThemeId;
  soundProfile: 'tabletop' | 'hologram';
  loadAppBackdrop?: () => Promise<{ default: ComponentType<{ quality: Quality }> }>;
}
