import { describe, expect, it } from 'vitest';
import { classifyFieldPointerUp, resolveFieldDragPreview } from './fieldGestures';

describe('fieldGestures', () => {
  it('inspects on short tap', () => {
    expect(
      classifyFieldPointerUp({
        dx: 3,
        dy: -4,
        durationMs: 140,
        button: 0,
        canFloop: true,
        canDiscard: false,
        overDiscard: false,
      }),
    ).toBe('inspect');
  });

  it('always inspects on right-click regardless of movement', () => {
    expect(
      classifyFieldPointerUp({
        dx: 80,
        dy: 0,
        durationMs: 300,
        button: 2,
        canFloop: true,
        canDiscard: true,
        overDiscard: true,
      }),
    ).toBe('inspect');
  });

  it('floops on horizontal swipe when card can floop', () => {
    expect(
      classifyFieldPointerUp({
        dx: 46,
        dy: 8,
        durationMs: 220,
        button: 0,
        canFloop: true,
        canDiscard: false,
        overDiscard: false,
      }),
    ).toBe('floop');
    expect(
      classifyFieldPointerUp({
        dx: -42,
        dy: 5,
        durationMs: 200,
        button: 0,
        canFloop: true,
        canDiscard: false,
        overDiscard: false,
      }),
    ).toBe('floop');
  });

  it('does not floop when blocked', () => {
    expect(
      classifyFieldPointerUp({
        dx: 55,
        dy: 2,
        durationMs: 220,
        button: 0,
        canFloop: false,
        canDiscard: false,
        overDiscard: false,
      }),
    ).toBe('none');
  });

  it('discards when dragged onto discard pile and allowed', () => {
    expect(
      classifyFieldPointerUp({
        dx: 90,
        dy: -30,
        durationMs: 350,
        button: 0,
        canFloop: true,
        canDiscard: true,
        overDiscard: true,
      }),
    ).toBe('discard');
  });

  it('ignores discard drop when discarding is illegal', () => {
    expect(
      classifyFieldPointerUp({
        dx: 10,
        dy: -65,
        durationMs: 320,
        button: 0,
        canFloop: false,
        canDiscard: false,
        overDiscard: true,
      }),
    ).toBe('none');
  });

  it('returns none on vertical drag without discard target', () => {
    expect(
      classifyFieldPointerUp({
        dx: 4,
        dy: -50,
        durationMs: 280,
        button: 0,
        canFloop: true,
        canDiscard: false,
        overDiscard: false,
      }),
    ).toBe('none');
  });

  it('previews floop and discard states accurately', () => {
    expect(resolveFieldDragPreview(26, 2, true, false, false)).toBe('floop');
    expect(resolveFieldDragPreview(60, -25, true, true, true)).toBe('discard');
    expect(resolveFieldDragPreview(4, 4, true, true, false)).toBeNull();
  });
});
