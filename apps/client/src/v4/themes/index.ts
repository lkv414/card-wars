export { ThemeProvider } from './ThemeProvider';
export { THEME_PACKS, getThemePack } from './registry';
export {
  CUSTOM_ACCENT_PRESETS,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_CUSTOM_THEME,
  deriveAccentTokens,
  deriveCustomThemeVars,
  normalizeHexColor,
  type CustomAccentPreset,
  type CustomThemeConfig,
  type CustomThemeMode,
  type DerivedAccentTokens,
} from './custom-slate/accentColor';
export { buildCustomSlateCssVars } from './custom-slate';
export type { ActiveThemeId, SceneThemeId, ThemePack, ThemePackId, ThemePreviewPalette } from './types';
