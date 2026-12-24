import { LAND_TYPES, type CardData, type LandType } from '@card-wars/content';

export type SortBy = 'default' | 'cost' | 'name' | 'type' | 'attack' | 'defense';
export type CostFilter = 'all' | '0' | '1' | '2' | '3+';
export type AtkFilter = 'all' | '0-2' | '3-4' | '5+';
export type DefFilter = 'all' | '1-3' | '4-6' | '7+';
export type BaseCardType = 'creature' | 'building' | 'spell';
export type MobileTabId = 'catalog' | 'deck' | 'hero_lands';

export const TABBED_LAYOUT_MQ = '(max-width: 680px), (max-width: 1200px) and (orientation: portrait)';
export const SHORT_LANDSCAPE_MQ = '(min-width: 680.02px) and (orientation: landscape) and (max-height: 540px)';
export const COARSE_POINTER_MQ = '(hover: none), (pointer: coarse)';

export const BASE_TYPES: Array<{ value: BaseCardType; label: string }> = [
  { value: 'creature', label: 'Существа' },
  { value: 'building', label: 'Строения' },
  { value: 'spell', label: 'Заклинания' },
];

export const LAND_FILTER_BUTTONS: Array<{ type: LandType; label: string; color: string }> = [
  { type: 'corn', label: 'Кукуруза', color: '#e0a938' },
  { type: 'blue', label: 'Равнины', color: '#3b82c4' },
  { type: 'good', label: 'Добрые', color: '#e28cb8' },
  { type: 'ice', label: 'Ледяные', color: '#7cc6e8' },
  { type: 'sand', label: 'Песчаные', color: '#d4b46a' },
  { type: 'swamp', label: 'Болота', color: '#5c8c58' },
  { type: 'rainbow', label: 'Радуга', color: '#d97b54' },
  { type: 'lava', label: 'Лавовые', color: '#c94a38' },
];

export const LAND_ORDER: Record<LandType, number> = Object.fromEntries(
  LAND_TYPES.map((lt, i) => [lt, i]),
) as Record<LandType, number>;

export const TYPE_RANK: Record<CardData['type'], number> = {
  creature: 0,
  building: 1,
  spell: 2,
  companion: 3,
};

export const TYPE_LABELS: Record<CardData['type'], string> = {
  creature: 'Существо',
  building: 'Строение',
  spell: 'Заклинание',
  companion: 'Парная',
};

export const HOLD_ZOOM_DELAY_MS = 400;
export const HOLD_MOVE_TOLERANCE_PX = 10;

export function hasFloop(card: CardData): boolean {
  if (card.abilities?.some((a) => a.kind === 'active')) return true;
  if (!card.description) return false;
  return /при[её]м|флюп|floop/i.test(card.description);
}
