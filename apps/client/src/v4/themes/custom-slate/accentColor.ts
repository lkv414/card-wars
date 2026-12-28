export type CustomThemeMode = 'dark' | 'light';

export interface CustomThemeConfig {
  mode: CustomThemeMode;
  primary: string;
  accent: string;
  background: string;
}

export const DEFAULT_CUSTOM_ACCENT = '#3A86C8';

export const DEFAULT_CUSTOM_THEME: CustomThemeConfig = {
  mode: 'dark',
  primary: '#3A86C8',
  accent: '#76B7EE',
  background: '#22201E',
};

export interface CustomAccentPreset {
  id: string;
  label: string;
  primary: string;
  accent: string;
}

export const CUSTOM_ACCENT_PRESETS: CustomAccentPreset[] = [
  { id: 'cobalt', label: 'Кобальт', primary: '#3A86C8', accent: '#76B7EE' },
  { id: 'emerald', label: 'Изумруд', primary: '#2E9E76', accent: '#6CD4AE' },
  { id: 'amethyst', label: 'Аметист', primary: '#8B63D2', accent: '#BCA0F0' },
  { id: 'ruby', label: 'Рубин', primary: '#D64550', accent: '#F28A92' },
  { id: 'amber', label: 'Янтарь', primary: '#D99326', accent: '#F3C167' },
  { id: 'rose', label: 'Роза', primary: '#D95D8F', accent: '#F29CC0' },
  { id: 'teal', label: 'Бирюза', primary: '#1FB6A6', accent: '#5CEAD9' },
  { id: 'terracotta', label: 'Терракота', primary: '#C64D22', accent: '#EE8B5E' },
];

export interface DerivedAccentTokens {
  primary: string;
  primaryHover: string;
  onPrimary: string;
  focus: string;
}

const HEX_SHORT_RE = /^#?([0-9a-f]{3})$/i;
const HEX_FULL_RE = /^#?([0-9a-f]{6})$/i;

export function normalizeHexColor(input: string, fallback: string = DEFAULT_CUSTOM_ACCENT): string {
  const trimmed = input.trim();
  const shortMatch = HEX_SHORT_RE.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1]!;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullMatch = HEX_FULL_RE.exec(trimmed);
  if (fullMatch) {
    return `#${fullMatch[1]!.toUpperCase()}`;
  }
  return fallback.toUpperCase();
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex).slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const [hi, lo] = lumA >= lumB ? [lumA, lumB] : [lumB, lumA];
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function shiftLightness(hex: string, deltaL: number): string {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  const nextL = Math.max(0.03, Math.min(0.98, l + deltaL));
  return rgbToHex(...hslToRgb(h, s, nextL));
}

function pickInk(bgHex: string, darkInk = '#181614', lightInk = '#F5F0E6'): string {
  const lum = relativeLuminance(...hexToRgb(bgHex));
  const darkLum = relativeLuminance(...hexToRgb(darkInk));
  const lightLum = relativeLuminance(...hexToRgb(lightInk));
  return contrastRatio(lum, darkLum) > contrastRatio(lum, lightLum) ? darkInk : lightInk;
}

/** Computes accessible hover, text-contrast, and focus-ring tokens from an accent hex color. */
export function deriveAccentTokens(inputHex: string): DerivedAccentTokens {
  const primary = normalizeHexColor(inputHex);
  const [r, g, b] = hexToRgb(primary);
  const onPrimary = pickInk(primary, '#141210', '#FFFDF9');
  const [h, s, l] = rgbToHsl(r, g, b);
  const hoverL = l > 0.78 ? Math.max(0.15, l - 0.08) : Math.min(0.95, l + 0.08);
  const primaryHover = rgbToHex(...hslToRgb(h, s, hoverL));
  const focusS = Math.max(0.45, Math.min(0.92, s));
  const focusL = Math.max(0.58, Math.min(0.78, l));
  const focus = rgbToHex(...hslToRgb(h, focusS, focusL));
  return { primary, primaryHover, onPrimary, focus };
}

/**
 * Builds a full accessible CSS variable map from CustomThemeConfig.
 * Automatically switches text, borders, panel elevation, and focus contrast based on the
 * actual luminance of `background` so text NEVER blends into white or black backgrounds.
 */
export function deriveCustomThemeVars(config: CustomThemeConfig): Record<string, string> {
  const primary = normalizeHexColor(config.primary, DEFAULT_CUSTOM_THEME.primary);
  const accent = normalizeHexColor(config.accent, DEFAULT_CUSTOM_THEME.accent);
  const fallbackBg = config.mode === 'light' ? '#F4F1EA' : '#22201E';
  const bg = normalizeHexColor(config.background, fallbackBg);

  const bgLum = relativeLuminance(...hexToRgb(bg));
  const effectiveIsLight = bgLum > 0.36;

  const primaryTokens = deriveAccentTokens(primary);
  const [ar, ag, ab] = hexToRgb(accent);
  const [ah, as, al] = rgbToHsl(ar, ag, ab);
  const focus = effectiveIsLight
    ? rgbToHex(...hslToRgb(ah, Math.max(0.45, Math.min(0.92, as)), Math.max(0.28, Math.min(0.5, al))))
    : rgbToHex(...hslToRgb(ah, Math.max(0.45, Math.min(0.92, as)), Math.max(0.6, Math.min(0.8, al))));

  if (effectiveIsLight) {
    const [, , bl] = rgbToHsl(...hexToRgb(bg));
    // Pure white backgrounds step subtly downward so panels remain clearly separated
    const surfaceContainer = bl > 0.94 ? shiftLightness(bg, -0.045) : shiftLightness(bg, 0.045);
    const surfaceElevated = bl > 0.94 ? '#FFFFFF' : shiftLightness(bg, 0.08);
    const surfaceInput = bl > 0.94 ? shiftLightness(bg, -0.075) : shiftLightness(bg, -0.045);
    const secondary = bl > 0.94 ? shiftLightness(bg, -0.1) : shiftLightness(bg, -0.085);
    const secondaryHover = bl > 0.94 ? shiftLightness(bg, -0.16) : shiftLightness(bg, -0.135);
    const text = '#181614';
    return {
      '--cw-surface': bg,
      '--cw-surface-container': surfaceContainer,
      '--cw-surface-elevated': surfaceElevated,
      '--cw-surface-input': surfaceInput,
      '--cw-primary': primaryTokens.primary,
      '--cw-primary-hover': primaryTokens.primaryHover,
      '--cw-on-primary': primaryTokens.onPrimary,
      '--cw-secondary': secondary,
      '--cw-secondary-hover': secondaryHover,
      '--cw-on-secondary': text,
      '--cw-text': text,
      '--cw-text-secondary': '#3E3832',
      '--cw-text-muted': '#5E554B',
      '--cw-border': 'rgba(24, 22, 20, 0.16)',
      '--cw-border-strong': 'rgba(24, 22, 20, 0.30)',
      '--cw-card-rim': accent,
      '--cw-focus': focus,
      '--cw-backdrop-scrim': 'rgba(20, 18, 16, 0.56)',
      '--scrollbar-thumb': '#AEA598',
      '--scrollbar-track': surfaceInput,
    };
  }

  const surfaceContainer = shiftLightness(bg, 0.045);
  const surfaceElevated = shiftLightness(bg, 0.08);
  const surfaceInput = shiftLightness(bg, -0.035);
  const secondary = shiftLightness(bg, 0.09);
  const secondaryHover = shiftLightness(bg, 0.14);
  const text = '#F5F0E6';
  return {
    '--cw-surface': bg,
    '--cw-surface-container': surfaceContainer,
    '--cw-surface-elevated': surfaceElevated,
    '--cw-surface-input': surfaceInput,
    '--cw-primary': primaryTokens.primary,
    '--cw-primary-hover': primaryTokens.primaryHover,
    '--cw-on-primary': primaryTokens.onPrimary,
    '--cw-secondary': secondary,
    '--cw-secondary-hover': secondaryHover,
    '--cw-on-secondary': text,
    '--cw-text': text,
    '--cw-text-secondary': '#CFC8BC',
    '--cw-text-muted': '#A69F93',
    '--cw-border': 'rgba(245, 240, 230, 0.14)',
    '--cw-border-strong': 'rgba(245, 240, 230, 0.28)',
    '--cw-card-rim': accent,
    '--cw-focus': focus,
    '--cw-backdrop-scrim': 'rgba(14, 12, 10, 0.72)',
    '--scrollbar-thumb': shiftLightness(bg, 0.18),
    '--scrollbar-track': surfaceInput,
  };
}
