export type FieldGestureAction = 'inspect' | 'floop' | 'discard' | 'none';
export type FieldDragPreview = 'floop' | 'discard' | null;

export interface FieldPointerUpInput {
  dx: number;
  dy: number;
  durationMs: number;
  button: number;
  canFloop: boolean;
  canDiscard: boolean;
  overDiscard: boolean;
}

export const FIELD_TAP_MAX_DIST = 14;
export const FIELD_TAP_MAX_MS = 450;
export const FIELD_SWIPE_MIN_DIST = 28;
export const FIELD_HORIZONTAL_RATIO = 1.35;

/**
 * Pure Scheme-1 physical gesture classifier for cards on the 3D board:
 * - right click -> inspect
 * - drag over discard pile (when legal) -> discard
 * - horizontal swipe on own ready floopable card -> floop
 * - short tap -> inspect
 */
export function classifyFieldPointerUp(input: FieldPointerUpInput): FieldGestureAction {
  if (input.button === 2) return 'inspect';
  const dist = Math.hypot(input.dx, input.dy);
  if (input.overDiscard && input.canDiscard && dist >= FIELD_SWIPE_MIN_DIST) {
    return 'discard';
  }
  if (
    input.canFloop &&
    Math.abs(input.dx) >= FIELD_SWIPE_MIN_DIST &&
    Math.abs(input.dx) > Math.abs(input.dy) * FIELD_HORIZONTAL_RATIO
  ) {
    return 'floop';
  }
  if (dist < FIELD_TAP_MAX_DIST && input.durationMs < FIELD_TAP_MAX_MS) {
    return 'inspect';
  }
  return 'none';
}

/** Live visual tilt/lift feedback while dragging a card on the field. */
export function resolveFieldDragPreview(
  dx: number,
  dy: number,
  canFloop: boolean,
  canDiscard: boolean,
  overDiscard: boolean,
): FieldDragPreview {
  const dist = Math.hypot(dx, dy);
  if (dist < FIELD_TAP_MAX_DIST) return null;
  if (overDiscard && canDiscard && dist >= FIELD_SWIPE_MIN_DIST) {
    return 'discard';
  }
  if (
    canFloop &&
    Math.abs(dx) >= FIELD_SWIPE_MIN_DIST * 0.7 &&
    Math.abs(dx) > Math.abs(dy) * FIELD_HORIZONTAL_RATIO
  ) {
    return 'floop';
  }
  return null;
}
