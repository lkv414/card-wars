import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUSTOM_ACCENT,
  deriveAccentTokens,
  deriveCustomThemeVars,
  normalizeHexColor,
} from './accentColor';

const HEX_RE = /^#[0-9A-F]{6}$/;

describe('accentColor', () => {
  it('normalizes short, full, and invalid hex inputs', () => {
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(normalizeHexColor('3a86c8')).toBe('#3A86C8');
    expect(normalizeHexColor('not-a-color')).toBe(DEFAULT_CUSTOM_ACCENT);
  });

  it('picks dark ink for bright accents and ivory ink for deep accents', () => {
    expect(deriveAccentTokens('#FACC15').onPrimary).toBe('#141210');
    expect(deriveAccentTokens('#6EE7B7').onPrimary).toBe('#141210');
    expect(deriveAccentTokens('#1D4ED8').onPrimary).toBe('#FFFDF9');
    expect(deriveAccentTokens('#C64D22').onPrimary).toBe('#FFFDF9');
  });

  it('derives valid distinct hover and focus hex colors', () => {
    const tokens = deriveAccentTokens('#3A86C8');
    expect(tokens.primary).toMatch(HEX_RE);
    expect(tokens.primaryHover).toMatch(HEX_RE);
    expect(tokens.focus).toMatch(HEX_RE);
    expect(tokens.primaryHover).not.toBe(tokens.primary);
  });

  it('builds complete dark and light custom theme variables', () => {
    const darkVars = deriveCustomThemeVars({
      mode: 'dark',
      primary: '#2E9E76',
      accent: '#6CD4AE',
      background: '#1C2220',
    });
    expect(darkVars['--cw-surface']).toBe('#1C2220');
    expect(darkVars['--cw-primary']).toBe('#2E9E76');
    expect(darkVars['--cw-text']).toBe('#F5F0E6');
    expect(darkVars['--cw-card-rim']).toBe('#6CD4AE');

    const lightVars = deriveCustomThemeVars({
      mode: 'light',
      primary: '#3A86C8',
      accent: '#1D4ED8',
      background: '#F4F1EA',
    });
    expect(lightVars['--cw-surface']).toBe('#F4F1EA');
    expect(lightVars['--cw-text']).toBe('#181614');
    expect(lightVars['--cw-card-rim']).toBe('#1D4ED8');

    // White background forces dark ink even if user left mode toggle on 'dark'
    const whiteBgDarkMode = deriveCustomThemeVars({
      mode: 'dark',
      primary: '#3A86C8',
      accent: '#76B7EE',
      background: '#FFFFFF',
    });
    expect(whiteBgDarkMode['--cw-text']).toBe('#181614');
    expect(whiteBgDarkMode['--cw-surface-container']).not.toBe('#FFFFFF');

    // Black background forces light ivory ink even if user left mode toggle on 'light'
    const blackBgLightMode = deriveCustomThemeVars({
      mode: 'light',
      primary: '#3A86C8',
      accent: '#1D4ED8',
      background: '#0F0F0F',
    });
    expect(blackBgLightMode['--cw-text']).toBe('#F5F0E6');
  });
});
