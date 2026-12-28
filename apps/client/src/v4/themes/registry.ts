import { CUSTOM_SLATE_THEME } from './custom-slate';
import { GRAPHITE_SLATE_THEME } from './graphite-slate';
import { HOLOGRAM_OOO_THEME } from './hologram-ooo';
import type { ActiveThemeId, ThemePack, ThemePackId } from './types';

const CANDY_PREVIEW_PACK: ThemePack = {
  id: 'candy-kingdom',
  name: 'Конфетное королевство',
  tagline: 'Скоро',
  description: 'Светлая пастельная палитра, мягкие формы и конфетное оформление арены.',
  status: 'coming-soon',
  capabilities: ['Светлая тема', '3D декор'],
  preview: {
    surface: '#F6E8EE',
    panel: '#FFF6FA',
    accent: '#D95D8F',
    accentAlt: '#4A2B38',
    style: 'candy',
  },
  cssVars: {},
  hudVariant: 'slate',
  sceneTheme: 'graphite-slate',
  soundProfile: 'tabletop',
};

const LICH_PREVIEW_PACK: ThemePack = {
  id: 'lich-shadow',
  name: 'Тень Лича',
  tagline: 'Скоро',
  description: 'Тёмная обсидиановая арена, холодные изумрудные руны и мрачный эмбиент.',
  status: 'coming-soon',
  capabilities: ['Тёмный мир', 'Свой эмбиент'],
  preview: {
    surface: '#111412',
    panel: '#181E1A',
    accent: '#6EBD46',
    accentAlt: '#D9E5D5',
    style: 'lich',
  },
  cssVars: {},
  hudVariant: 'hologram',
  sceneTheme: 'hologram-ooo',
  soundProfile: 'hologram',
};

export const THEME_PACKS: ThemePack[] = [
  GRAPHITE_SLATE_THEME,
  CUSTOM_SLATE_THEME,
  HOLOGRAM_OOO_THEME,
  CANDY_PREVIEW_PACK,
  LICH_PREVIEW_PACK,
];

export function getThemePack(id: ThemePackId | ActiveThemeId): ThemePack {
  return THEME_PACKS.find((t) => t.id === id) ?? GRAPHITE_SLATE_THEME;
}
