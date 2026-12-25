import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardView, PlayerView } from '@card-wars/protocol';
import { cards } from '@card-wars/content';
import {
  pick,
  resolveTokenRemovalSpec,
  selectActiveAsk,
  startForActive,
  startForPending,
  validTargets,
} from './targeting';
import {
  cancelLaneCloseUp,
  confirmTokenRemovalDraft,
  draftedTokenRemovalCount,
  isPossumDiscardPending,
  setConnectionSink,
  setLaneCloseUp,
  setUi,
  stepTokenRemovalDraft,
  totalDraftedRemovals,
  useGame,
} from '../store';

function makeCardView(overrides: Partial<CardView> & Pick<CardView, 'instanceId' | 'cardId'>): CardView {
  return {
    damage: 0,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    burnTokens: 0,
    flipped: false,
    effAttack: 1,
    effDefense: 2,
    absorbed: [],
    muted: false,
    ...overrides,
  };
}

function makeMockView(players: string[], me: string = players[0]!): PlayerView {
  return {
    status: 'running',
    phase: 'main',
    mode: 'ffa',
    teamVariant: null,
    anyLand: false,
    simplifiedDiscard: false,
    lethalExceedsDefense: false,
    firstRoundRestricted: true,
    canAttackThisTurn: false,
    combatForecast: [],
    teams: null,
    turn: 1,
    round: 1,
    activePlayers: [me],
    activePlayer: me,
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
          maxLives: 25,
          actions: 2,
          burnTokens: 0,
          connected: true,
          lands: [
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
          ],
          zones: [
            { creature: null, building: null, buildings: [] },
            { creature: null, building: null, buildings: [] },
            { creature: null, building: null, buildings: [] },
            { creature: null, building: null, buildings: [] },
          ],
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
      ]),
    ),
    myHand: [],
    playableFreeIds: [],
    castSpells: [],
    revealed: {},
    myPeek: [],
    pending: null,
    winners: null,
    finishReason: null,
    journal: [],
    myWord: null,
  };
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
    view.players.p2!.companion = makeCardView({
      instanceId: 'comp-1',
      cardId: companionCard.id,
      effAttack: 0,
      effDefense: 0,
    });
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
      {
        creature: makeCardView({ instanceId: 'c0', cardId: rainbowCreature.id }),
        building: null,
        buildings: [],
      },
      { creature: null, building: null, buildings: [] },
      { creature: null, building: null, buildings: [] },
      {
        creature: makeCardView({ instanceId: 'c3', cardId: rainbowCreature.id }),
        building: null,
        buildings: [],
      },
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

  it('supports lane_landscape targets across own and mirrored opponent lane with filter', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const pigCard = cards.find((c) => c.id === 'cute-pig-d95997b')!;
    view.players.p1!.lands[0]!.type = 'good';
    view.players.p2!.lands[3]!.type = 'good'; // mirrored zone for p1 zone 0 in 1v1
    view.players.p1!.zones[0]!.creature = makeCardView({ instanceId: 'pig-1', cardId: pigCard.id });

    const state = startForActive(view, 'floop', 'pig-1', pigCard.id)!;
    expect(state.asks[0]!.kind).toBe('lane_landscape');
    expect(validTargets(view, state.asks[0]!, state.sourceInstanceId, [])).toEqual([
      { kind: 'landscape', player: 'p1', zone: 0 },
      { kind: 'landscape', player: 'p2', zone: 3 },
    ]);

    view.players.p2!.lands[3]!.flipped = true;
    expect(validTargets(view, state.asks[0]!, state.sourceInstanceId, [])).toEqual([
      { kind: 'landscape', player: 'p1', zone: 0 },
    ]);
  });

  it('supports creature_or_player excluding eliminated players', () => {
    const view = makeMockView(['p1', 'p2', 'p3'], 'p1');
    const creature = cards.find((c) => c.type === 'creature')!;
    view.players.p2!.eliminated = true;
    view.players.p3!.zones[1]!.creature = makeCardView({ instanceId: 'c-p3', cardId: creature.id });

    const targets = validTargets(view, { kind: 'creature_or_player' }, null, []);
    expect(targets).toEqual([
      { kind: 'player', playerId: 'p1' },
      { kind: 'player', playerId: 'p3' },
      { kind: 'creature', instanceId: 'c-p3' },
    ]);
  });

  it('includes all stacked zone.buildings[] in own_building and visible_card', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const b1 = cards.find((c) => c.type === 'building')!;
    const b2 = cards.find((c) => c.type === 'building' && c.id !== b1.id)!;
    const b1View = makeCardView({ instanceId: 'b1', cardId: b1.id });
    const b2View = makeCardView({ instanceId: 'b2', cardId: b2.id });
    view.players.p1!.zones[0] = { creature: null, building: b1View, buildings: [b1View, b2View] };

    expect(validTargets(view, { kind: 'own_building' }, null, [])).toEqual([
      { kind: 'creature', instanceId: 'b1' },
      { kind: 'creature', instanceId: 'b2' },
    ]);
    expect(validTargets(view, { kind: 'visible_card' }, null, [])).toEqual([
      { kind: 'card', instanceId: 'b1' },
      { kind: 'card', instanceId: 'b2' },
    ]);
  });

  it('resolves and validates active token_removal (up_to_n and exact_k)', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const creature = cards.find((c) => c.type === 'creature')!;
    view.players.p1!.lands[0]!.iceTokens = 2;
    view.players.p1!.lands[0]!.frozen = true;
    view.players.p2!.zones[0]!.creature = makeCardView({
      instanceId: 'opp-c',
      cardId: creature.id,
      burnTokens: 1,
    });

    // Frostbitten (up_to_n ice removal on own lands)
    const frostState = startForActive(view, 'play_card', 'h-frost', 'frostbitten-98c4682')!;
    expect(frostState.asks[0]!.kind).toBe('token_removal');
    const frostSpec = resolveTokenRemovalSpec(view, frostState.asks[0]!, frostState.sourceInstanceId, []);
    expect(frostSpec?.mode).toBe('up_to_n');
    expect(frostSpec?.targets).toEqual([
      { kind: 'land', playerId: 'p1', zone: 0, available: { ice: 2 } },
    ]);
    const validPick = pick(view, frostState, {
      kind: 'token_removal',
      removals: [{ kind: 'land', playerId: 'p1', zone: 0, token: 'ice', count: 2 }],
    });
    expect(validPick.accepted).toBe(true);
    expect(validPick.command).toEqual({
      type: 'play_card',
      player: 'p1',
      instanceId: 'h-frost',
      targets: [{ kind: 'token_removal', removals: [{ kind: 'land', playerId: 'p1', zone: 0, token: 'ice', count: 2 }] }],
    });
    const overPick = pick(view, frostState, {
      kind: 'token_removal',
      removals: [{ kind: 'land', playerId: 'p1', zone: 0, token: 'ice', count: 3 }],
    });
    expect(overPick.accepted).toBe(false);
  });
});

describe('Store tokenRemovalDraft, laneCloseUp & isPossumDiscardPending', () => {
  const sendSpy = vi.fn();

  beforeEach(() => {
    sendSpy.mockReset();
    setConnectionSink({ sendCommand: sendSpy });
    useGame.setState((s) => ({
      view: null,
      ui: {
        ...s.ui,
        targeting: null,
        laneCloseUp: null,
        tokenRemovalDraft: null,
      },
    }));
  });

  it('auto-commits exact_k token removal on reaching max and clears laneCloseUp', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const creature = cards.find((c) => c.type === 'creature')!;
    view.players.p2!.zones[1]!.creature = makeCardView({
      instanceId: 'opp-burn',
      cardId: creature.id,
      burnTokens: 2,
    });
    const active = startForActive(view, 'floop', 'flam-1', 'flamingo-fire-keeper-2563c92')!;
    useGame.setState({ view });
    setUi({ targeting: active, laneCloseUp: { playerId: 'p2', zone: 1 } });

    const ok = stepTokenRemovalDraft({ kind: 'creature', instanceId: 'opp-burn' }, 'burn');
    expect(ok).toBe(true);
    expect(useGame.getState().ui.tokenRemovalDraft).toBeNull();
    expect(useGame.getState().ui.laneCloseUp).toBeNull();
    // Flamingo has a second ask (opponent_player), so targeting advances to askIndex 1
    expect(useGame.getState().ui.targeting?.askIndex).toBe(1);
    expect(useGame.getState().ui.targeting?.collected).toEqual([
      {
        kind: 'token_removal',
        removals: [{ kind: 'creature', instanceId: 'opp-burn', playerId: 'p2', zone: 1, token: 'burn', count: 1 }],
      },
    ]);
  });

  it('tracks up_to_n removals incrementally and dispatches via confirmTokenRemovalDraft', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const creature = cards.find((c) => c.type === 'creature')!;
    view.players.p1!.zones[0]!.creature = makeCardView({
      instanceId: 'own-c',
      cardId: creature.id,
      damage: 3,
    });
    view.pending = {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 1,
      askCount: 2,
      cardId: 'miss-vampiya-42fcb3d',
      abilityIndex: 0,
      askKind: 'token_removal',
      tokenRemoval: {
        mode: 'up_to_n',
        tokenTypes: ['damage'],
        min: 0,
        max: 3,
        label: 'Сними до 3 урона',
        targets: [{ kind: 'creature', instanceId: 'own-c', playerId: 'p1', zone: 0, available: { damage: 3 } }],
      },
    };
    const pendingState = startForPending(view, view.pending)!;
    useGame.setState({ view });
    setUi({ targeting: pendingState });
    setLaneCloseUp({ playerId: 'p1', zone: 0 });

    expect(stepTokenRemovalDraft({ kind: 'creature', instanceId: 'own-c' }, 'damage')).toBe(true);
    expect(draftedTokenRemovalCount(useGame.getState().ui.tokenRemovalDraft, { kind: 'creature', instanceId: 'own-c' }, 'damage')).toBe(1);
    expect(totalDraftedRemovals(useGame.getState().ui.tokenRemovalDraft)).toBe(1);
    expect(sendSpy).not.toHaveBeenCalled();

    expect(confirmTokenRemovalDraft()).toBe(true);
    expect(sendSpy).toHaveBeenCalledWith({
      type: 'resolve_choice',
      player: 'p1',
      answer: {
        targets: [
          {
            kind: 'token_removal',
            removals: [{ kind: 'creature', instanceId: 'own-c', playerId: 'p1', zone: 0, token: 'damage', count: 1 }],
          },
        ],
      },
    });
    expect(useGame.getState().ui.laneCloseUp).toBeNull();
    expect(useGame.getState().ui.tokenRemovalDraft).toBeNull();
  });

  it('cancelLaneCloseUp clears active targeting and draft', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    const active = startForActive(view, 'play_card', 'h-frost', 'frostbitten-98c4682')!;
    useGame.setState({ view });
    setUi({ targeting: active, laneCloseUp: { playerId: 'p1', zone: 0 } });
    cancelLaneCloseUp();
    expect(useGame.getState().ui.laneCloseUp).toBeNull();
    expect(useGame.getState().ui.targeting).toBeNull();
  });

  it('isPossumDiscardPending detects discard_to_return_self only at own_hand_card step', () => {
    const view = makeMockView(['p1', 'p2'], 'p1');
    expect(isPossumDiscardPending(view)).toBe(false);

    view.pending = {
      player: 'p1',
      kind: 'optional',
      cardId: 'unbearable-possum-664503a',
      abilityIndex: 0,
    };
    expect(isPossumDiscardPending(view)).toBe(false);

    view.pending = {
      player: 'p1',
      kind: 'effect_step',
      askIndex: 0,
      askCount: 1,
      cardId: 'unbearable-possum-664503a',
      abilityIndex: 0,
      askKind: 'own_hand_card',
    };
    expect(isPossumDiscardPending(view)).toBe(true);
  });
});
