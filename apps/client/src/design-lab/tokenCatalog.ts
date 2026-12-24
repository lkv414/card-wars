export type TokenInputKind = 'color' | 'px';

export interface TokenControlDef {
  name: string;
  label: string;
  group: 'Поверхности' | 'Текст и чернила' | 'Кнопки и акценты' | 'Геометрия и отступы';
  kind: TokenInputKind;
  defaultValue: string;
  min?: number;
  max?: number;
}

export const TOKEN_CONTROLS: TokenControlDef[] = [
  // Поверхности
  { name: '--cw-bg-canvas', label: 'Фон (Canvas)', group: 'Поверхности', kind: 'color', defaultValue: '#243326' },
  { name: '--cw-bg-felt-deep', label: 'Глубокий войлок', group: 'Поверхности', kind: 'color', defaultValue: '#344a35' },
  { name: '--cw-felt', label: 'Войлок (Felt)', group: 'Поверхности', kind: 'color', defaultValue: '#456043' },
  { name: '--cw-felt-hover', label: 'Войлок (Hover)', group: 'Поверхности', kind: 'color', defaultValue: '#4f6d4c' },
  { name: '--cw-paper', label: 'Бумага (Paper)', group: 'Поверхности', kind: 'color', defaultValue: '#f5ebd1' },
  { name: '--cw-paper-dark', label: 'Тёмная бумага', group: 'Поверхности', kind: 'color', defaultValue: '#dfd0ae' },
  { name: '--cw-paper-bright', label: 'Светлая бумага', group: 'Поверхности', kind: 'color', defaultValue: '#faf5e6' },

  // Текст и чернила
  { name: '--cw-ink', label: 'Чернила (Ink)', group: 'Текст и чернила', kind: 'color', defaultValue: '#3b2921' },
  { name: '--cw-ink-muted', label: 'Приглуш. чернила', group: 'Текст и чернила', kind: 'color', defaultValue: '#6b5344' },
  { name: '--cw-cream', label: 'Крем (на войлоке)', group: 'Текст и чернила', kind: 'color', defaultValue: '#fff5dc' },
  { name: '--cw-sage-muted', label: 'Шалфей (подписи)', group: 'Текст и чернила', kind: 'color', defaultValue: '#cfe0c8' },

  // Кнопки и акценты
  { name: '--cw-green', label: 'Зелёный', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#256e32' },
  { name: '--cw-blue', label: 'Синий', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#1c5ba3' },
  { name: '--cw-red', label: 'Красный', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#b92b22' },
  { name: '--cw-orange', label: 'Оранжевый', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#a84b00' },
  { name: '--cw-purple', label: 'Фиолетовый', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#8054bf' },
  { name: '--cw-gold', label: 'Золото', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#ffd65c' },
  { name: '--cw-dark', label: 'Тёмный', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#3f5244' },
  { name: '--ui-accent', label: 'Акцент', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#45ad54' },
  { name: '--cw-btn-green-bg', label: 'Фон кн. Зелёной', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#256e32' },
  { name: '--cw-btn-blue-bg', label: 'Фон кн. Синей', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#1c5ba3' },
  { name: '--cw-btn-red-bg', label: 'Фон кн. Красной', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#b92b22' },
  { name: '--cw-btn-orange-bg', label: 'Фон кн. Оранж.', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#e07b16' },
  { name: '--cw-btn-dark-bg', label: 'Фон кн. Тёмной', group: 'Кнопки и акценты', kind: 'color', defaultValue: '#28362c' },

  // Геометрия и отступы
  { name: '--ui-radius-sm', label: 'Радиус SM', group: 'Геометрия и отступы', kind: 'px', defaultValue: '8px', min: 2, max: 18 },
  { name: '--ui-radius', label: 'Радиус', group: 'Геометрия и отступы', kind: 'px', defaultValue: '12px', min: 4, max: 24 },
  { name: '--ui-radius-lg', label: 'Радиус LG', group: 'Геометрия и отступы', kind: 'px', defaultValue: '18px', min: 6, max: 32 },
  { name: '--space-1', label: 'Отступ 1', group: 'Геометрия и отступы', kind: 'px', defaultValue: '4px', min: 2, max: 10 },
  { name: '--space-2', label: 'Отступ 2', group: 'Геометрия и отступы', kind: 'px', defaultValue: '8px', min: 4, max: 16 },
  { name: '--space-3', label: 'Отступ 3', group: 'Геометрия и отступы', kind: 'px', defaultValue: '16px', min: 8, max: 28 },
  { name: '--space-4', label: 'Отступ 4', group: 'Геометрия и отступы', kind: 'px', defaultValue: '24px', min: 12, max: 40 },
];

export const DEFAULT_TOKEN_VALUES: Record<string, string> = Object.fromEntries(
  TOKEN_CONTROLS.map((t) => [t.name, t.defaultValue]),
);

export const CONTRAST_PAIRS: Array<{ label: string; fg: string; bg: string; isLarge?: boolean }> = [
  { label: 'Чернила на бумаге', fg: '--cw-ink', bg: '--cw-paper' },
  { label: 'Приглуш. на бумаге', fg: '--cw-ink-muted', bg: '--cw-paper' },
  { label: 'Крем на войлоке', fg: '--cw-cream', bg: '--cw-felt' },
  { label: 'Шалфей на войлоке', fg: '--cw-sage-muted', bg: '--cw-felt' },
  { label: 'Крем на тёмн. фоне', fg: '--cw-cream', bg: '--cw-bg-canvas' },
  { label: 'Крем на Зелёной кн.', fg: '--cw-cream', bg: '--cw-btn-green-bg' },
  { label: 'Крем на Синей кн.', fg: '--cw-cream', bg: '--cw-btn-blue-bg' },
  { label: 'Крем на Красной кн.', fg: '--cw-cream', bg: '--cw-btn-red-bg' },
  { label: 'Крем на Оранж. кн.', fg: '--cw-cream', bg: '--cw-orange' },
];
