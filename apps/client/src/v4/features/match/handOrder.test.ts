import { describe, expect, it } from 'vitest';
import { moveHandCard, orderHandCards } from './handOrder';

describe('handOrder', () => {
  const cards = (ids: string[]) => ids.map((instanceId) => ({ instanceId }));

  it('moves the 6th card to the first position', () => {
    const initial = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    const moved = moveHandCard(initial, 'c6', 0);
    expect(moved).toEqual(['c6', 'c1', 'c2', 'c3', 'c4', 'c5']);
    expect(orderHandCards(cards(initial), moved).map((c) => c.instanceId)).toEqual(moved);
  });

  it('preserves custom order across card removal and drawing new cards', () => {
    const saved = ['c6', 'c1', 'c2', 'c3', 'c4', 'c5'];
    const afterPlayAndDraw = cards(['c1', 'c3', 'c4', 'c5', 'c6', 'c7']);
    expect(orderHandCards(afterPlayAndDraw, saved).map((c) => c.instanceId)).toEqual([
      'c6',
      'c1',
      'c3',
      'c4',
      'c5',
      'c7',
    ]);
  });

  it('clamps out-of-bounds target indices safely', () => {
    const initial = ['a', 'b', 'c'];
    expect(moveHandCard(initial, 'a', 99)).toEqual(['b', 'c', 'a']);
    expect(moveHandCard(initial, 'c', -5)).toEqual(['c', 'a', 'b']);
    expect(moveHandCard(initial, 'missing', 1)).toEqual(['a', 'b', 'c']);
  });
});
