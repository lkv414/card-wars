import { beforeEach, describe, expect, it } from 'vitest';
import type { CardView, PlayerView } from '@card-wars/protocol';
import { setUi, useGame } from '../../store';
import { buildZoomedBoardCard, computeZoomStats, findBoardContext, zoneBuildingsOf } from './CardZoomModal';

function makeCardView(overrides: Partial<CardView> & Pick<CardView, 'instanceId' | 'cardId'>): CardView {
  return {
    damage: 0,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    burnTokens: 0,
    flipped: false,
    effAttack: 2,
    effDefense: 4,
    absorbed: [],
    muted: false,
    ...overrides,
  };
}

describe('CardZoomModal & store integration', () => {
  beforeEach(() => {
    setUi({ zoomedCard: null });
    useGame.setState({ view: null });
  });

  it('sets and clears zoomedCard via setUi', () => {
    expect(useGame.getState().ui.zoomedCard).toBeNull();

    setUi({
      zoomedCard: {
        cardId: 'corn_archer',
        instanceId: 'inst_1',
        damage: 2,
        shield: 1,
        flipped: true,
      },
    });

    expect(useGame.getState().ui.zoomedCard).toEqual({
      cardId: 'corn_archer',
      instanceId: 'inst_1',
      damage: 2,
      shield: 1,
      flipped: true,
    });

    setUi({ zoomedCard: null });
    expect(useGame.getState().ui.zoomedCard).toBeNull();
  });

  it('preserves creature damage, shield, absorbed, muted, and flipped board state in zoomedCard', () => {
    setUi({
      zoomedCard: {
        cardId: 'cool_dog',
        instanceId: 'creature_42',
        damage: 3,
        shield: 2,
        flipped: false,
        absorbed: [{ instanceId: 'abs_1', cardId: 'husker-knight-1' }],
        muted: true,
      },
    });

    const zoomed = useGame.getState().ui.zoomedCard;
    expect(zoomed?.damage).toBe(3);
    expect(zoomed?.shield).toBe(2);
    expect(zoomed?.flipped).toBe(false);
    expect(zoomed?.absorbed).toEqual([{ instanceId: 'abs_1', cardId: 'husker-knight-1' }]);
    expect(zoomed?.muted).toBe(true);

    setUi({
      zoomedCard: {
        ...zoomed!,
        flipped: true,
      },
    });
    expect(useGame.getState().ui.zoomedCard?.flipped).toBe(true);
  });

  it('resolves absorbed creatures and multi-building zone stacks from PlayerView', () => {
    const creature = makeCardView({
      instanceId: 'c1',
      cardId: 'precious-corn-goblin-4c6f6a7',
      absorbed: [{ instanceId: 'abs-1', cardId: 'pig-095f4f8' }],
      effAttack: 4,
      effDefense: 6,
    });
    const b1 = makeCardView({ instanceId: 'b1', cardId: 'corn-fortress-8345ef9', flipped: false });
    const b2 = makeCardView({ instanceId: 'b2', cardId: 'living-tower-6b8a397', flipped: true });

    const view = {
      order: ['p1'],
      me: 'p1',
      players: {
        p1: {
          id: 'p1',
          nickname: 'Finn',
          heroId: 'bmo-f0dc351',
          lives: 25,
          maxLives: 25,
          actions: 2,
          burnTokens: 0,
          connected: true,
          lands: [{ type: 'corn', frozen: false, flipped: false, iceTokens: 0 }],
          zones: [{ creature, building: b1, buildings: [b1, b2] }],
          deckCount: 30,
          handCount: 5,
          discard: [],
          companion: null,
          surrendered: false,
          eliminated: false,
          teamId: null,
          battleReady: false,
          mulliganDecision: 'keep',
          heroAbilityUsesThisTurn: 0,
          heroOncePerGameUsed: false,
        },
      },
    } as unknown as PlayerView;

    const creatureCtx = findBoardContext(view, 'c1');
    expect(creatureCtx?.card.absorbed).toEqual([{ instanceId: 'abs-1', cardId: 'pig-095f4f8' }]);

    const b2Ctx = findBoardContext(view, 'b2');
    expect(b2Ctx?.card.instanceId).toBe('b2');
    expect(zoneBuildingsOf(b2Ctx!.zone!).map((b) => b.instanceId)).toEqual(['b1', 'b2']);

    setUi({ zoomedCard: buildZoomedBoardCard(b2Ctx!.card) });
    expect(useGame.getState().ui.zoomedCard?.instanceId).toBe('b2');
    expect(useGame.getState().ui.zoomedCard?.flipped).toBe(true);
  });

  it('computes aura/turn-buff delta from effAttack even when permanent bonusAttack is 0', () => {
    const auraCreature = makeCardView({
      instanceId: 'sw-1',
      cardId: 'sandworm-warrior-0d6a6d3',
      bonusAttack: 0,
      bonusDefense: 0,
      effAttack: 2,
      effDefense: 7,
    });
    expect(computeZoomStats(1, 7, auraCreature, {})).toEqual({
      effAtk: 2,
      effDef: 7,
      bonusAtk: 1,
      bonusDef: 0,
    });
  });
});
