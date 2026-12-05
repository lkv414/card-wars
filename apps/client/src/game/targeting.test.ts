import { describe, expect, it } from 'vitest';
import type { PlayerView } from '@card-wars/protocol';
import { cards } from '@card-wars/content';
import { pick, selectActiveAsk, startForActive, startForPending, validTargets } from './targeting';

function makeMockView(players: string[], me: string = players[0]!): PlayerView {
  return {
    gameId: 'test-game',
    status: 'running',
    round: 1,
    turn: 1,
    activePlayer: me,
    activePlayers: [me],
    priorityPlayer: me,
    phase: 'main',
    mode: 'ffa',
    order: players,
    me,
    players: Object.fromEntries(
      players.map((pid) => [
        pid,
        {
          id: pid,
          nickname: `Player ${pid}`,
          heroId: 'finn',
          lives: 25,
          actions: 2,
          maxActions: 2,
          deckCount: 30,
          discard: [],
          lands: [],
          zones: [],
          companion: null,
          battleReady: false,
          eliminated: false,
        },
      ]),
    ),
    myHand: [],
    winner: null,
    castSpells: [],
    events: [],
  } as unknown as PlayerView;
}

describe('Targeting for Firm Handshake (Крепкое рукопожатие)', () => {
  it('creates targeting state from pending effect_step of Firm Handshake', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const state = startForPending(view, {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      askCount: 1,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    });

    expect(state).not.toBeNull();
    expect(state!.mode).toBe('pending');
    expect(state!.asks).toHaveLength(1);
    expect(state!.asks[0]!.kind).toBe('opponent_player');
  });

  it('computes valid opponent player targets excluding self', () => {
    const view = makeMockView(['p1', 'p2', 'p3'], 'p1');
    const state = startForPending(view, {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    })!;

    const targets = validTargets(view, state.asks[0]!, state.sourceInstanceId, state.collected);
    expect(targets).toEqual([
      { kind: 'player', playerId: 'p2' },
      { kind: 'player', playerId: 'p3' },
    ]);
  });

  it('accepts chosen opponent player and emits resolve_choice command', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const state = startForPending(view, {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    })!;

    const result = pick(view, state, { kind: 'player', playerId: 'p2' });
    expect(result.accepted).toBe(true);
    expect(result.command).toEqual({
      type: 'resolve_choice',
      player: 'p1',
      answer: { targets: [{ kind: 'player', playerId: 'p2' }] },
    });
  });

  it('rejects self when opponent_player is requested', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const state = startForPending(view, {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    })!;

    const result = pick(view, state, { kind: 'player', playerId: 'p1' });
    expect(result.accepted).toBe(false);
  });

  it('supports any_player target kind including self', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const targets = validTargets(view, { kind: 'any_player' }, null, []);
    expect(targets).toEqual([
      { kind: 'player', playerId: 'p1' },
      { kind: 'player', playerId: 'p2' },
    ]);
  });

  it('excludes eliminated players from opponent_player and any_player', () => {
    const view = makeMockView(['p1', 'p2', 'p3'], 'p1');
    view.players.p2!.eliminated = true;
    expect(validTargets(view, { kind: 'opponent_player' }, null, [])).toEqual([
      { kind: 'player', playerId: 'p3' },
    ]);
    expect(validTargets(view, { kind: 'any_player' }, null, [])).toEqual([
      { kind: 'player', playerId: 'p1' },
      { kind: 'player', playerId: 'p3' },
    ]);
  });

  it('filters own_hand_card by nameContains, landType, and already collected ids', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const pumpkinCard = cards.find((c) => c.name.toLowerCase().includes('тыква'))!;
    const otherCard = cards.find((c) => !c.name.toLowerCase().includes('тыква') && c.landType !== pumpkinCard.landType)!;
    view.myHand = [
      { instanceId: 'h1', cardId: pumpkinCard.id },
      { instanceId: 'h2', cardId: otherCard.id },
    ];

    // discardFromHandName on tykvovik-peredovik-120493e propagates filter.nameContains
    const state = startForActive(view, 'floop', 'c1', 'tykvovik-peredovik-120493e')!;
    expect(state.asks[0]!.filter?.nameContains).toBe('тыква');
    expect(validTargets(view, state.asks[0]!, state.sourceInstanceId, [])).toEqual([
      { kind: 'card', instanceId: 'h1' },
    ]);

    // landType filter on hand cards
    expect(
      validTargets(view, { kind: 'own_hand_card', filter: { landType: otherCard.landType } }, null, []),
    ).toEqual([{ kind: 'card', instanceId: 'h2' }]);

    // collected ids are excluded
    expect(
      validTargets(view, { kind: 'own_hand_card' }, null, [{ kind: 'card', instanceId: 'h1' }]),
    ).toEqual([{ kind: 'card', instanceId: 'h2' }]);
  });

  it('includes companions in visible_card targets', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const companionCard = cards.find((c) => c.type === 'companion')!;
    view.players.p2!.companion = {
      instanceId: 'comp-1',
      cardId: companionCard.id,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      flipped: false,
      effAttack: 0,
      effDefense: 0,
    };
    expect(validTargets(view, { kind: 'visible_card' }, null, [])).toEqual([
      { kind: 'card', instanceId: 'comp-1' },
    ]);
  });

  it('removes 100-item cap on amount validTargets', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const targets = validTargets(view, { kind: 'amount', min: 0, max: 120 }, null, []);
    expect(targets).toHaveLength(121);
    expect(targets[120]).toEqual({ kind: 'amount', value: 120 });
  });

  it('startForActive play_card only inspects on_cast (not on_enters_play) and preserves unfreezeWith', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const etbWithTargets = cards.find(
      (c) =>
        c.type === 'creature' &&
        c.abilities?.some((a) => a.trigger === 'on_enters_play' && (a.targets?.length ?? 0) > 0) &&
        !c.abilities?.some((a) => a.trigger === 'on_cast'),
    );
    expect(etbWithTargets).toBeDefined();
    expect(startForActive(view, 'play_card', 'h-etb', etbWithTargets!.id, 0)).toBeNull();

    const spellWithTargets = cards.find(
      (c) =>
        c.type === 'spell' &&
        c.abilities?.some((a) => a.trigger === 'on_cast' && !a.optional && !Array.isArray(a.effect) && (a.targets?.length ?? 0) > 0),
    );
    expect(spellWithTargets).toBeDefined();
    const activeSpell = startForActive(view, 'play_card', 'h-spell', spellWithTargets!.id, 1, 'h-unfreeze');
    expect(activeSpell).not.toBeNull();
    expect(activeSpell!.base).toEqual({
      type: 'play_card',
      player: 'p1',
      instanceId: 'h-spell',
      zone: 1,
      unfreezeWith: 'h-unfreeze',
    });
  });

  it('selectActiveAsk resolves pending ask for me, null for opponent/optional, and active targeting', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    view.pending = {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      askCount: 1,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    };
    expect(selectActiveAsk(view, null)?.kind).toBe('opponent_player');

    view.pending.kind = 'optional';
    expect(selectActiveAsk(view, null)).toBeNull();

    view.pending = {
      player: 'p2',
      kind: 'effect_step',
      askIndex: 0,
      askCount: 1,
      cardId: 'firm-handshake-975645a',
      abilityIndex: 0,
    };
    expect(selectActiveAsk(view, null)).toBeNull();

    view.pending = null;
    const active = startForActive(view, 'floop', 'c1', 'tykvovik-peredovik-120493e')!;
    expect(selectActiveAsk(view, active)?.kind).toBe('own_hand_card');
  });

  it('filters out occupied own zones for Abracadaniel play_revealed creature destination', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const rainbowCreature = cards.find((c) => c.type === 'creature' && c.landType === 'rainbow')!;
    view.players.p1!.heroId = 'abracadaniel-8760145';
    view.players.p1!.lands = [
      { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
    ];
    view.players.p1!.zones = [
      { creature: { instanceId: 'c0', cardId: rainbowCreature.id, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, effAttack: 1, effDefense: 2, flipped: false, burnTokens: 0 }, building: null },
      { creature: null, building: null },
      { creature: null, building: null },
      { creature: { instanceId: 'c3', cardId: rainbowCreature.id, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, effAttack: 1, effDefense: 2, flipped: false, burnTokens: 0 }, building: null },
    ];
    view.revealed = { p1: [{ instanceId: 'rev1', cardId: rainbowCreature.id }] };
    view.pending = {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      askCount: 1,
      abilityIndex: 0,
    };

    const ask = selectActiveAsk(view, null)!;
    const targets = validTargets(view, ask, null, []);
    expect(targets).toEqual([
      { kind: 'landscape', player: 'p1', zone: 1 },
      { kind: 'landscape', player: 'p1', zone: 2 },
    ]);
  });
});
