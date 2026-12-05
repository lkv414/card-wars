import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import {
  applyCommand,
  createMatch,
  handCardHints,
  type CardCatalog,
  type CardData,
  type MatchState,
} from '../index';
import {
  catalog as baseCatalog,
  defaultConfig,
  forceToHand,
  handCardId,
  makeSetup,
  mustOk,
  P1,
  P2,
  refillActions,
} from './helpers';

const extraCards: CardData[] = [
  {
    id: 'frozen-self-test',
    name: 'Мёрзлый тест',
    type: 'creature',
    cost: 1,
    landType: 'ice',
    attack: 2,
    defense: 6,
    abilities: [
      {
        kind: 'passive',
        conditions: [{ kind: 'while_zone_ice_token' }],
        text: 'Входит на землю с жетоном мороза',
        mechanic: 'frozen_dead_ite_ice_land',
      },
    ],
  },
  {
    id: 'allow-frozen-aura',
    name: 'Ледяная аура',
    type: 'creature',
    cost: 1,
    landType: 'ice',
    attack: 2,
    defense: 5,
    abilities: [
      {
        kind: 'passive',
        effect: { op: 'allow_frozen_play', target: { kind: 'this_creature' }, scope: 'all' },
        text: 'Разрешает играть на замороженные земли',
      },
    ],
  },
  {
    id: 'tax-creature',
    name: 'Дорогое существо',
    type: 'creature',
    cost: 1,
    landType: 'swamp',
    attack: 3,
    defense: 5,
    abilities: [
      {
        kind: 'passive',
        effect: { op: 'cost_mod', self: true, amount: 2 },
        text: 'Стоит на 2 дороже',
      },
    ],
  },
];

const testCatalog: CardCatalog = {
  getCard: (id) => extraCards.find((c) => c.id === id) ?? baseCatalog.getCard(id),
  getHero: (id) => baseCatalog.getHero(id),
};

const deps = { config: defaultConfig, catalog: testCatalog };

function startedMatch(): MatchState {
  const { state } = createMatch(
    deps,
    makeSetup({ p1Lands: ['swamp', 'ice', 'swamp', 'rainbow'] }),
  );
  let s = mustOk(applyCommand(state, { type: 'keep_hand', player: P1 }, deps));
  s = mustOk(applyCommand(s, { type: 'keep_hand', player: P2 }, deps));
  return s;
}

describe('handCardHints', () => {
  it('detects armed free play for a card with printed cost > 0', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'big-swamp');
    const cardInstId = handCardId(s, P1, 'big-swamp');

    s = produce(s, (draft) => {
      draft.armedFreePlays.push({
        player: P1,
        landType: 'swamp',
        maxCost: 2,
        name: undefined,
        expiresTurn: draft.turn,
      });
    });

    const hints = handCardHints(s, deps, P1, cardInstId);
    expect(hints.baseCost).toBe(2);
    expect(hints.effectiveCost).toBe(0);
    expect(hints.effectReasons.some((r) => r.kind === 'free')).toBe(true);
  });

  it('keeps printed 0-cost cards without a free-play highlight when unmodified', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'cheap-rainbow');
    const cardInstId = handCardId(s, P1, 'cheap-rainbow');

    const hints = handCardHints(s, deps, P1, cardInstId);
    expect(hints.baseCost).toBe(0);
    expect(hints.effectiveCost).toBe(0);
    expect(hints.effectReasons).toEqual([]);
  });

  it('detects partial discount, discount-to-free, and cost increase', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'big-swamp');
    const bigId = handCardId(s, P1, 'big-swamp');

    const partial = produce(s, (draft) => {
      draft.discounts.push({
        player: P1,
        cardType: 'creature',
        amount: -1,
        grantedOnTurn: draft.turn,
      });
    });
    const partialHints = handCardHints(partial, deps, P1, bigId);
    expect(partialHints.baseCost).toBe(2);
    expect(partialHints.effectiveCost).toBe(1);
    expect(partialHints.effectReasons.some((r) => r.kind === 'discount')).toBe(true);

    const toZero = produce(s, (draft) => {
      draft.discounts.push({
        player: P1,
        cardType: 'creature',
        amount: -2,
        grantedOnTurn: draft.turn,
      });
    });
    const zeroHints = handCardHints(toZero, deps, P1, bigId);
    expect(zeroHints.effectiveCost).toBe(0);
    expect(zeroHints.effectReasons.some((r) => r.kind === 'free')).toBe(true);

    const sInc = forceToHand(s, P1, 'tax-creature');
    const taxId = handCardId(sInc, P1, 'tax-creature');
    const incHints = handCardHints(sInc, deps, P1, taxId);
    expect(incHints.baseCost).toBe(1);
    expect(incHints.effectiveCost).toBe(3);
    expect(incHints.effectReasons.some((r) => r.kind === 'increase')).toBe(true);
  });

  it('computes rumbleZones for own unflipped creatures and ignores flooped ones', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'big-swamp');
    const bigId = handCardId(s, P1, 'big-swamp');
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: bigId, zone: 0 }, deps));
    s = refillActions(s, P1);

    s = forceToHand(s, P1, 'vanilla-swamp');
    const floopId = handCardId(s, P1, 'vanilla-swamp');
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: floopId, zone: 1 }, deps));

    s = produce(s, (draft) => {
      draft.instances[floopId]!.flipped = true;
    });

    s = forceToHand(s, P1, 'rumble-creature');
    const rumbleId = handCardId(s, P1, 'rumble-creature');

    const hints = handCardHints(s, deps, P1, rumbleId);
    expect(hints.baseCost).toBe(3);
    expect(hints.effectiveCost).toBe(3);
    expect(hints.rumbleZones).toEqual([{ zone: 0, cost: 1 }]);
    expect(hints.effectReasons.some((r) => r.kind === 'rumble')).toBe(true);
  });

  it('detects frozenBypassZones via self mechanic and allow_frozen_play aura', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'frozen-self-test');
    const selfId = handCardId(s, P1, 'frozen-self-test');

    s = produce(s, (draft) => {
      draft.players[P1]!.lands[1]!.frozen = true;
      draft.players[P1]!.lands[1]!.iceTokens = 1;
      draft.players[P1]!.lands[2]!.frozen = true;
      draft.players[P1]!.lands[2]!.iceTokens = 0;
    });

    const selfHints = handCardHints(s, deps, P1, selfId);
    expect(selfHints.frozenBypassZones).toEqual([1]);
    expect(selfHints.effectReasons.some((r) => r.kind === 'frozen_bypass')).toBe(true);

    s = forceToHand(s, P1, 'allow-frozen-aura');
    const auraId = handCardId(s, P1, 'allow-frozen-aura');
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: auraId, zone: 0 }, deps));
    s = forceToHand(s, P1, 'vanilla-swamp');
    const vanillaId = handCardId(s, P1, 'vanilla-swamp');

    const auraHints = handCardHints(s, deps, P1, vanillaId);
    expect(auraHints.frozenBypassZones).toEqual([1, 2]);
    expect(auraHints.effectReasons.some((r) => r.kind === 'frozen_bypass')).toBe(true);
  });
});
