import { CANDY_KINGDOM_THEME } from './candy-kingdom';
import { CUSTOM_SLATE_THEME } from './custom-slate';
import { GRAPHITE_SLATE_THEME } from './graphite-slate';
import { HOLOGRAM_OOO_THEME } from './hologram-ooo';
import { LICH_SHADOW_THEME } from './lich-shadow';
import type { ActiveThemeId, ThemePack, ThemePackId } from './types';

export const THEME_PACKS: ThemePack[] = [
  GRAPHITE_SLATE_THEME,
  CUSTOM_SLATE_THEME,
  HOLOGRAM_OOO_THEME,
  CANDY_KINGDOM_THEME,
  LICH_SHADOW_THEME,
];

export function getThemePack(id: ThemePackId | ActiveThemeId): ThemePack {
  return THEME_PACKS.find((t) => t.id === id) ?? GRAPHITE_SLATE_THEME;
}
