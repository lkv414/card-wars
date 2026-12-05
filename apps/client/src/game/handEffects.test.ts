import { describe, expect, it } from 'vitest';
import { resolveDragHoverVisual, resolveHandCardVisual } from './handEffects';

describe('handEffects', () => {
  it('prioritizes free play over partial discount and adds frozen bypass badge alongside', () => {
    const freeAndFrozen = resolveHandCardVisual({
      instanceId: 'h1',
      cardId: 'c1',
      baseCost: 2,
      effectiveCost: 0,
      frozenBypassZones: [1],
      effectReasons: [
        { kind: 'free', label: 'Бесплатный розыгрыш' },
        { kind: 'frozen_bypass', label: 'Без сброса' },
      ],
    });
    expect(freeAndFrozen.primaryKind).toBe('free');
    expect(freeAndFrozen.costBadgeText).toBe('0⚡');
    expect(freeAndFrozen.hasFrozenBypass).toBe(true);
    expect(freeAndFrozen.frozenBadgeText).toBe('❄');
  });

  it('shows rumble minimum cost when replaceable creatures exist', () => {
    const rumble = resolveHandCardVisual({
      instanceId: 'h2',
      cardId: 'c2',
      baseCost: 3,
      effectiveCost: 3,
      rumbleZones: [
        { zone: 0, cost: 2 },
        { zone: 1, cost: 1 },
      ],
      effectReasons: [{ kind: 'rumble', label: 'Грохот' }],
    });
    expect(rumble.primaryKind).toBe('rumble');
    expect(rumble.costBadgeText).toBe('от 1⚡');
    expect(rumble.rumbleMinCost).toBe(1);
  });

  it('resolves dynamic rumble replacement cost and frozen bypass during zone hover', () => {
    const rumbleCard = {
      instanceId: 'h3',
      cardId: 'c3',
      baseCost: 3,
      effectiveCost: 3,
      rumbleZones: [
        { zone: 0, cost: 2 },
        { zone: 2, cost: 0 },
      ],
      frozenBypassZones: [2],
      effectReasons: [],
    };

    const hoverEmpty = resolveDragHoverVisual(rumbleCard, 3, 1, false);
    expect(hoverEmpty.badgeKind).toBe('rumble');
    expect(hoverEmpty.badgeText).toBe('от 0⚡');
    expect(hoverEmpty.zoneLabel).toBeNull();

    const hoverFreeRumble = resolveDragHoverVisual(rumbleCard, 3, 2, true);
    expect(hoverFreeRumble.borderKind).toBe('free');
    expect(hoverFreeRumble.badgeText).toBe('0⚡');
    expect(hoverFreeRumble.frozenBadgeText).toBe('❄');
    expect(hoverFreeRumble.zoneLabel).toBe('Грохот: 0⚡');

    const frozenOnly = resolveDragHoverVisual(
      {
        instanceId: 'h4',
        cardId: 'c4',
        baseCost: 1,
        effectiveCost: 1,
        frozenBypassZones: [1],
      },
      1,
      1,
      true,
    );
    expect(frozenOnly.borderKind).toBe('frozen_bypass');
    expect(frozenOnly.badgeText).toBe('❄');
    expect(frozenOnly.zoneLabel).toBe('Без сброса ❄');
  });
});
