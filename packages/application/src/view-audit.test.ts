import { describe, expect, it } from 'vitest';
declare const structuredClone: <T>(value: T) => T;
import { applyCommand, createMatch, type CardCatalog, type CardData, type DomainDeps, type HeroData } from '@card-wars/domain';
import { PlayerViewSchema } from '@card-wars/protocol';
import { viewFor } from './view';

const CARDS: CardData[] = [
  { id: 'c-corn', name: 'Кукуруза', type: 'creature', cost: 1, landType: 'corn', attack: 2, defense: 6 },
  { id: 'c-free', name: 'Бесплатка', type: 'creature', cost: 0, landType: 'swamp', attack: 1, defense: 4 },
  { id: 'b-lumber', name: 'Лесоруб', type: 'building', cost: 1, landType: 'corn', abilities: [{ kind: 'passive', mechanic: 'allow_extra_building_on_lane', text: 'Можно ещё строение' }] },
  { id: 'b-plain', name: 'Башня', type: 'building', cost: 1, landType: 'corn' },
  {
    id: 's-frost',
    name: 'Мороз',
    type: 'spell',
    cost: 0,
    landType: 'ice',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        optional: true,
        targets: [
          {
            kind: 'token_removal',
            tokenRemoval: { mode: 'up_to_n', tokenTypes: ['ice'], min: 0, max: 99, targetRef: { kind: 'each_own_land_and_hero' } },
            label: 'Убери жетоны мороза',
          },
        ],
        mechanic: 'frostbitten_token_heal',
        text: 'Убери жетоны мороза',
      },
    ],
  },
];

const HEROES: HeroData[] = [{ id: 'h1', name: 'Герой', text: '' }];

const EXTRA_CARDS: CardData[] = Array.from({ length: 14 }, (_, i) => ({
  id: `c-pad-${i}`,
  name: `Существо ${i}`,
  type: 'creature' as const,
  cost: 1,
  landType: 'corn' as const,
  attack: 1,
  defense: 4,
}));

const catalog: CardCatalog = {
  getCard: (id) => CARDS.find((c) => c.id === id) ?? EXTRA_CARDS.find((c) => c.id === id),
  getHero: (id) => HEROES.find((h) => h.id === id),
};

const deps: DomainDeps = {
  catalog,
  config: {
    startingLives: 25,
    teamStartingLives: 40,
    teamSize: 2,
    minPlayers: 2,
    maxPlayers: 4,
    deckSize: 40,
    startingHandSize: 5,
    mulliganCount: 1,
    actionsPerTurn: 2,
    landsPerPlayer: 4,
    landRequirementPerCard: 1,
    freeDrawsPerTurn: 1,
    extraDrawCost: 1,
    companionMaxInPlay: 1,
    copyLimit: 3,
  },
};

function makeDeck(): string[] {
  const deck: string[] = [];
  for (let c = 0; c < 3; c += 1) {
    for (const card of EXTRA_CARDS) {
      if (deck.length < 39) deck.push(card.id);
    }
  }
  deck.push('c-free');
  return deck;
}

describe('viewFor Stage 2 schema fields', () => {
  it('exposes buildings[], absorbed[], muted, playableFreeIds, and pending tokenRemoval/askKind cleanly', () => {
    const setup = {
      players: [
        { id: 'p1', nickname: 'P1', heroId: 'h1', deck: makeDeck(), lands: ['corn', 'corn', 'ice', 'swamp'] as ('corn' | 'ice' | 'swamp')[] },
        { id: 'p2', nickname: 'P2', heroId: 'h1', deck: makeDeck(), lands: ['corn', 'corn', 'ice', 'swamp'] as ('corn' | 'ice' | 'swamp')[] },
      ],
      seed: 1,
    };
    let { state } = createMatch(deps, setup);
    const k1 = applyCommand(state, { type: 'keep_hand', player: 'p1' }, deps);
    if (!k1.ok) throw new Error('keep1 failed');
    state = k1.state;
    const k2 = applyCommand(state, { type: 'keep_hand', player: 'p2' }, deps);
    if (!k2.ok) throw new Error('keep2 failed');
    state = k2.state;

    const d = structuredClone(state);
    d.instances['abs1'] = { id: 'abs1', cardId: 'c-corn', controller: 'p1', owner: 'p1', location: 'removed', zone: null, slot: null, flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: 1 };
    d.instances['top1'] = { id: 'top1', cardId: 'c-corn', controller: 'p1', owner: 'p1', location: 'field', zone: 0, slot: 'creature', flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: 1, absorbed: ['abs1'] };
    d.instances['b1'] = { id: 'b1', cardId: 'b-lumber', controller: 'p1', owner: 'p1', location: 'field', zone: 0, slot: 'building', flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: 1 };
    d.instances['b2'] = { id: 'b2', cardId: 'b-plain', controller: 'p1', owner: 'p1', location: 'field', zone: 0, slot: 'building', flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: 1 };
    d.players['p1']!.zones[0]!.creature = 'top1';
    d.players['p1']!.zones[0]!.building = 'b1';
    d.players['p1']!.zones[0]!.buildings = ['b1', 'b2'];
    d.players['p1']!.lands[2]!.iceTokens = 2;
    d.players['p1']!.lands[2]!.frozen = true;
    d.instances['sp-frost'] = { id: 'sp-frost', cardId: 's-frost', controller: 'p1', owner: 'p1', location: 'hand', zone: null, slot: null, flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: null };
    d.instances['free1'] = { id: 'free1', cardId: 'c-free', controller: 'p1', owner: 'p1', location: 'hand', zone: null, slot: null, flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, playedTurn: null };
    d.players['p1']!.hand.push('sp-frost', 'free1');
    state = d;

    const cast = applyCommand(state, { type: 'play_card', player: 'p1', instanceId: 'sp-frost' }, deps);
    if (!cast.ok) throw new Error(cast.rejected.message);
    state = cast.state;
    // Optional choice first -> proceed: true -> token_removal ask
    const acc = applyCommand(state, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps);
    if (!acc.ok) throw new Error(acc.rejected.message);
    state = acc.state;

    const view = viewFor(deps, state, 'p1');
    const parsed = PlayerViewSchema.parse(view);
    expect(parsed.players['p1']!.zones[0]!.buildings.map((b) => b.instanceId)).toEqual(['b1', 'b2']);
    expect(parsed.players['p1']!.zones[0]!.creature!.absorbed).toEqual([{ instanceId: 'abs1', cardId: 'c-corn' }]);
    expect(parsed.playableFreeIds.length).toBeGreaterThan(0);
    expect(parsed.pending?.askKind).toBe('token_removal');
    expect(parsed.pending?.askLabel).toBe('Убери жетоны мороза');
    expect(parsed.pending?.tokenRemoval?.mode).toBe('up_to_n');
    expect(parsed.pending?.tokenRemoval?.targets).toHaveLength(1);
  });
});
