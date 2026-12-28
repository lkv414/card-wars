import { GRAPHITE_SLATE_THEME } from '../graphite-slate';
import type { ThemePack } from '../types';
import {
  DEFAULT_CUSTOM_THEME,
  deriveCustomThemeVars,
} from './accentColor';

export const CUSTOM_SLATE_THEME: ThemePack = {
  id: 'custom-slate',
  name: 'Свой стиль',
  tagline: 'Светлая / тёмная · свои цвета',
  description: 'Выберите тему, основной цвет кнопок, акцент и фон. Изменения применяются без лагов при подтверждении цвета.',
  status: 'ready',
  capabilities: ['Светлая / тёмная', '3 своих цвета', 'Автоконтраст'],
  preview: {
    ...GRAPHITE_SLATE_THEME.preview,
    accent: DEFAULT_CUSTOM_THEME.primary,
    accentAlt: DEFAULT_CUSTOM_THEME.accent,
  },
  cssVars: deriveCustomThemeVars(DEFAULT_CUSTOM_THEME),
  sceneTheme: 'graphite-slate',
  soundProfile: 'tabletop',
};
