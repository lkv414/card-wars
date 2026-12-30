import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, type Command, type MatchState } from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { catalog, deckPresets, officialDecks } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import {
  ACTIVE_BOT_DATA,
  chooseBotCandidatesForDifficulty,
  decideBotCandidates,
  decideBotCommand,
  evaluateStateForBot,
  isBeneficialAbility,
  learnedBoardThreat,
  learnedCardPlayValue,
  learnedHeroCardSynergy,
  learnedPairSynergy,
  opponentZoneForView,
  planBotCandidates,
} from './bot';
import { buildBotDeckForDifficulty } from './bot-deck-builder';
import { CONFIG as config } from '@card-wars/protocol';

const deps = { config, catalog };

function newMatch(seed = 99, playerCount = 2) {
  const players = Array.from({ length: playerCount }, (_, idx) => {
    const preset = deckPresets[idx % deckPresets.length]!;
    return {
      id: `p${idx + 1}`,
      nickname: `Бот ${idx + 1}`,
      heroId: preset.heroId,
      deck: [...preset.deck],
      lands: [...preset.lands],
    };
  });
  const { state } = createMatch(deps, { players, seed });
  return state;
}

function skipMulliganAll(initial: MatchState): MatchState {
  let state = initial;
  for (const pid of state.order) {
    const res = applyCommand(state, { type: 'keep_hand', player: pid }, deps);
    expect(res.ok).toBe(true);
    if (res.ok) state = res.state;
  }
  return state;
}

describe('бот', () => {
  it('на муллигане принимает решение и не трогает чужую руку', () => {
    const state = newMatch();
    const view = viewFor(deps, state, 'p1');
    const command = decideBotCommand(view, deps);
    expect(command).not.toBeNull();
    expect(['keep_hand', 'mulligan']).toContain(command!.type);
    expect(command!.player).toBe('p1');
  });

  it('в свой ход возвращает команду своего игрока', () => {
    const state = skipMulliganAll(newMatch());
    const view = viewFor(deps, state, 'p1', { journal: [] });
    const command = decideBotCommand(view, deps);
    expect(command).not.toBeNull();
    expect(command!.player).toBe('p1');
    expect(['play_card', 'floop', 'hero_ability', 'draw_extra', 'go_battle']).toContain(command!.type);
  });

  it('не действует, когда ходит другой игрок', () => {
    const state = skipMulliganAll(newMatch());
    const view = viewFor(deps, state, 'p2', { journal: [] });
    expect(decideBotCommand(view, deps)).toBeNull();
  });

  it('отвечает на pending choice (resolve_choice), если выбор ожидает бота', () => {
    const state = skipMulliganAll(newMatch());
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const pendingView = {
      ...baseView,
      pending: {
        player: 'p1',
        kind: 'optional' as const,
      },
    };
    const command = decideBotCommand(pendingView, deps);
    expect(command).not.toBeNull();
    expect(command!.type).toBe('resolve_choice');
    if (command && command.type === 'resolve_choice') {
      expect(command.answer.proceed).toBe(true);
    }
  });

  it('отвечает на pending choice даже в чужой ход (реактивный триггер)', () => {
    const state = skipMulliganAll(newMatch());
    const p2View = viewFor(deps, state, 'p2', { journal: [] });
    const reactivePending = {
      ...p2View,
      pending: {
        player: 'p2',
        kind: 'optional' as const,
      },
    };
    const command = decideBotCommand(reactivePending, deps);
    expect(command).not.toBeNull();
    expect(command!.type).toBe('resolve_choice');
  });

  it('корректно обрабатывает disconnect_loss в фазе муллигана', () => {
    const state = newMatch();
    expect(state.status).toBe('mulligan');
    const res = applyCommand(state, { type: 'disconnect_loss', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.status).toBe('finished');
      expect(res.state.finishReason).toBe('disconnect');
      expect(res.state.winners).toEqual(['p2']);
    }
  });

  it('симулирует полную партию бот-против-бота в 1v1 без зацикливания', () => {
    let state = newMatch(101, 2);
    let steps = 0;
    while (state.status !== 'finished' && steps < 400) {
      const actor =
        state.status === 'mulligan'
          ? state.order.find((pid) => state.mulliganDecisions[pid] === undefined)!
          : state.pending
            ? state.pending.player
            : state.activePlayers.find((pid) => !state.players[pid]!.battleReady)!;
      const view = viewFor(deps, state, actor, { journal: [] });
      const candidates = decideBotCandidates(view, deps);
      expect(candidates.length).toBeGreaterThan(0);

      let applied = false;
      for (const cmd of candidates) {
        const res = applyCommand(state, cmd as Command, deps);
        if (res.ok) {
          state = res.state;
          applied = true;
          break;
        }
      }
      expect(applied).toBe(true);
      steps++;
    }
    expect(steps).toBeLessThan(400);
    expect(state.status).toBe('finished');
  });

  it('симулирует партию бот-против-бота в FFA 3 игрока без отказов', async () => {
    let state = newMatch(205, 3);
    let steps = 0;
    while (state.status !== 'finished' && steps < 600) {
      const actor =
        state.status === 'mulligan'
          ? state.order.find((pid) => state.mulliganDecisions[pid] === undefined)!
          : state.pending
            ? state.pending.player
            : state.activePlayers.find((pid) => !state.players[pid]!.battleReady)!;
      const view = viewFor(deps, state, actor, { journal: [] });
      const candidates = decideBotCandidates(view, deps);
      expect(candidates.length).toBeGreaterThan(0);

      let applied = false;
      for (const cmd of candidates) {
        const res = applyCommand(state, cmd as Command, deps);
        if (res.ok) {
          state = res.state;
          applied = true;
          break;
        }
      }
      expect(applied).toBe(true);
      steps++;
    }
    expect(steps).toBeLessThan(600);
    expect(state.status).toBe('finished');
  }, 15_000);

  it('симулирует партию бот-против-бота в FFA 4 игрока без отказов', async () => {
    let state = newMatch(206, 4);
    let steps = 0;
    while (state.status !== 'finished' && steps < 700) {
      const actor =
        state.status === 'mulligan'
          ? state.order.find((pid) => state.mulliganDecisions[pid] === undefined)!
          : state.pending
            ? state.pending.player
            : state.activePlayers.find((pid) => !state.players[pid]!.battleReady)!;
      const view = viewFor(deps, state, actor, { journal: [] });
      const candidates = decideBotCandidates(view, deps);
      expect(candidates.length).toBeGreaterThan(0);

      let applied = false;
      for (const cmd of candidates) {
        const res = applyCommand(state, cmd as Command, deps);
        if (res.ok) {
          state = res.state;
          applied = true;
          break;
        }
      }
      expect(applied).toBe(true);
      steps++;
    }
    expect(steps).toBeLessThan(700);
    expect(state.status).toBe('finished');
  }, 30_000);

  it('power-crystal-66f712a (draw_cards) выбирает себя, а не противника', () => {
    const state = skipMulliganAll(newMatch(42));
    const powerCrystal = catalog.getCard('power-crystal-66f712a')!;
    expect(isBeneficialAbility(powerCrystal.abilities![0]!)).toBe(true);

    const view = viewFor(deps, state, 'p1', { journal: [] });
    const crystalView = {
      ...view,
      myHand: [
        {
          instanceId: 'c_crystal',
          cardId: 'power-crystal-66f712a',
          baseCost: 2,
          effectiveCost: 2,
        },
      ],
      players: {
        ...view.players,
        p1: { ...view.players.p1!, actions: 2 },
      },
    };
    const cmd = decideBotCommand(crystalView, deps);
    expect(cmd?.type).toBe('play_card');
    if (cmd && cmd.type === 'play_card') {
      expect(cmd.targets).toEqual([{ kind: 'player', playerId: 'p1' }]);
    }
  });

  it('использует бесплатные флюпы (cost === 0) и строения даже при actions === 0', () => {
    const state = skipMulliganAll(newMatch(7));
    // Round 2 so floop is allowed
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const view = {
      ...baseView,
      round: 2,
      firstRoundRestricted: false,
      canAttackThisTurn: true,
      myHand: [],
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          actions: 0,
          zones: [
            {
              creature: null,
              building: {
                instanceId: 'b_wigwam',
                cardId: 'blue-wigwam-20ae970',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 0,
                effDefense: 0,
                absorbed: [],
                muted: false,
              },
              buildings: [],
            },
            {
              creature: {
                instanceId: 'c_adj',
                cardId: 'cow-f986abe',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 1,
                effDefense: 5,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...baseView.players.p1!.zones.slice(2),
          ],
        },
        p2: {
          ...baseView.players.p2!,
          zones: [
            ...baseView.players.p2!.zones.slice(0, 3),
            {
              creature: {
                instanceId: 'c_enemy',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 1,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
          ],
        },
      },
    };
    const cmd = decideBotCommand(view, deps);
    expect(cmd?.type).toBe('floop');
    if (cmd && cmd.type === 'floop') {
      expect(cmd.instanceId).toBe('b_wigwam');
    }
  });

  it('активирует способность героя БиМО при выгодной цели и не тратит карту впустую', () => {
    const state = skipMulliganAll(newMatch(15));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });

    // Empty opponent board -> BMO should NOT discard a card for nothing
    const emptyBoardView: PlayerView = {
      ...baseView,
      round: 2,
      firstRoundRestricted: false,
      canAttackThisTurn: true,
      myHand: [
        {
          instanceId: 'c_fodder',
          cardId: 'ancient-scholar-64411f9',
          baseCost: 1,
          effectiveCost: 1,
        },
      ],
      players: {
        ...baseView.players,
        p1: { ...baseView.players.p1!, heroId: 'bmo-f0dc351', actions: 0 },
      },
    };
    expect(decideBotCommand(emptyBoardView, deps)?.type).toBe('go_battle');

    // 1-HP opponent creature -> BMO discards cheapest hand card and kills it
    const killTargetView = {
      ...emptyBoardView,
      players: {
        ...emptyBoardView.players,
        p2: {
          ...emptyBoardView.players.p2!,
          zones: [
            {
              creature: {
                instanceId: 'c_1hp',
                cardId: 'ancient-scholar-64411f9',
                damage: 6,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 2,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...emptyBoardView.players.p2!.zones.slice(1),
          ],
        },
      },
    };
    const cmd = decideBotCommand(killTargetView, deps);
    expect(cmd?.type).toBe('hero_ability');
    if (cmd && cmd.type === 'hero_ability') {
      expect(cmd.targets?.some((t) => t.kind === 'creature' && t.instanceId === 'c_1hp')).toBe(true);
    }
  });

  it('корректно обрабатывает damage_distribution (reassign и add)', () => {
    const state = skipMulliganAll(newMatch(19));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const viewWithCreatures = {
      ...baseView,
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          zones: [
            {
              creature: {
                instanceId: 'c_weak',
                cardId: 'ancient-scholar-64411f9',
                damage: 1,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 1,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            {
              creature: {
                instanceId: 'c_strong',
                cardId: 'ancient-scholar-64411f9',
                damage: 2,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 5,
                effDefense: 8,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...baseView.players.p1!.zones.slice(2),
          ],
        },
      },
      pending: {
        player: 'p1',
        kind: 'target' as const,
        askIndex: 0,
        askCount: 1,
        cardId: 'patch-6f8fdd1',
        instanceId: 'spell_patch',
        abilityIndex: 0,
        damageDistribution: {
          mode: 'reassign' as const,
          targetIds: ['c_weak', 'c_strong'],
          allowLethal: false,
        },
      },
    };
    const cmd = decideBotCommand(viewWithCreatures, deps);
    expect(cmd?.type).toBe('resolve_choice');
    if (cmd && cmd.type === 'resolve_choice') {
      const amounts = cmd.answer.targets?.[0];
      expect(amounts?.kind).toBe('amounts');
      if (amounts && amounts.kind === 'amounts') {
        expect(amounts.values.reduce((a, b) => a + b, 0)).toBe(3);
        expect(amounts.values[0]).toBe(3);
        expect(amounts.values[1]).toBe(0);
      }
    }
  });

  it('враждебный landscape (cool-it-66011f3) выбирает землю соперника, а не свою 0', () => {
    const state = skipMulliganAll(newMatch(33));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const view = {
      ...baseView,
      myHand: [
        {
          instanceId: 'c_cool',
          cardId: 'cool-it-66011f3',
          baseCost: 1,
          effectiveCost: 1,
        },
      ],
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          actions: 2,
          lands: [
            { type: 'ice', frozen: false, flipped: false, iceTokens: 0 },
            ...baseView.players.p1!.lands.slice(1),
          ],
        },
        p2: {
          ...baseView.players.p2!,
          lands: [
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
          ],
          zones: [
            {
              creature: {
                instanceId: 'c_opp',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 4,
                effDefense: 5,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...baseView.players.p2!.zones.slice(1),
          ],
        },
      },
    };
    const cmd = decideBotCommand(view, deps);
    expect(cmd?.type).toBe('play_card');
    if (cmd && cmd.type === 'play_card') {
      expect(cmd.targets?.[0]).toEqual({ kind: 'landscape', player: 'p2', zone: 0 });
    }
  });

  it('вычисляет зеркальные линии FFA 3-4 через opponentZoneForView и пропускает выбывших', () => {
    const state = skipMulliganAll(newMatch(55, 4));
    const view4 = viewFor(deps, state, 'p1', { journal: [] });
    expect(opponentZoneForView(view4, 'p1', 0)).toEqual({ player: 'p4', zone: 3 });
    expect(opponentZoneForView(view4, 'p1', 1)).toEqual({ player: 'p4', zone: 2 });
    expect(opponentZoneForView(view4, 'p1', 2)).toEqual({ player: 'p2', zone: 1 });
    expect(opponentZoneForView(view4, 'p1', 3)).toEqual({ player: 'p2', zone: 0 });

    const viewElim = {
      ...view4,
      players: {
        ...view4.players,
        p4: { ...view4.players.p4!, eliminated: true },
      },
    };
    expect(opponentZoneForView(viewElim, 'p1', 0)).toEqual({ player: 'p3', zone: 3 });
  });

  it('соблюдает фильтры flipped, zoneToken, undamaged и обрабатывает Невыносимого опоссума / tokenRemoval', () => {
    const state = skipMulliganAll(newMatch(77));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });

    // mind-architect-23d8d2e requires flipped: true on own_creature
    const architectView = {
      ...baseView,
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          zones: [
            {
              creature: {
                instanceId: 'c_ready',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 1,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            {
              creature: {
                instanceId: 'c_flipped',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: true,
                effAttack: 1,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...baseView.players.p1!.zones.slice(2),
          ],
        },
      },
      pending: {
        player: 'p1',
        kind: 'target' as const,
        askIndex: 0,
        askCount: 1,
        cardId: 'mind-architect-23d8d2e',
        instanceId: 'c_arch',
        abilityIndex: 0,
      },
    };
    const archCmd = decideBotCommand(architectView, deps);
    expect(archCmd?.type).toBe('resolve_choice');
    if (archCmd && archCmd.type === 'resolve_choice') {
      expect(archCmd.answer.targets?.[0]).toEqual({ kind: 'creature', instanceId: 'c_flipped' });
    }

    // Unbearable Possum optional -> proceed true when hand has >= 2 cards
    const possumView = {
      ...baseView,
      pending: {
        player: 'p1',
        kind: 'optional' as const,
        cardId: 'unbearable-possum-664503a',
        instanceId: 'c_possum',
        abilityIndex: 0,
      },
    };
    const possumCmd = decideBotCommand(possumView, deps);
    expect(possumCmd?.type).toBe('resolve_choice');
    if (possumCmd && possumCmd.type === 'resolve_choice') {
      expect(possumCmd.answer.proceed).toBe(true);
    }

    // Synthetic tokenRemoval pending choice -> picks own negative tokens cleanly
    const tokenView = {
      ...baseView,
      pending: {
        player: 'p1',
        kind: 'target' as const,
        askIndex: 0,
        askCount: 1,
        cardId: 'frostbitten-98c4682',
        instanceId: 'c_vamp',
        abilityIndex: 0,
        tokenRemoval: {
          mode: 'up_to_n' as const,
          tokenTypes: ['damage' as const],
          min: 0,
          max: 3,
          targets: [
            {
              kind: 'creature' as const,
              instanceId: 'c_hurt',
              playerId: 'p1',
              zone: 0,
              available: { damage: 2 },
            },
          ],
        },
      },
    };
    const tokenCmd = decideBotCommand(tokenView, deps);
    expect(tokenCmd?.type).toBe('resolve_choice');
    if (tokenCmd && tokenCmd.type === 'resolve_choice') {
      const target = tokenCmd.answer.targets?.[0] as unknown as {
        kind: string;
        removals: Array<{ instanceId?: string; token: string; count: number }>;
      };
      expect(target.kind).toBe('token_removal');
      expect(target.removals).toEqual([
        { kind: 'creature', instanceId: 'c_hurt', playerId: 'p1', zone: 0, token: 'damage', count: 2 },
      ]);
    }
  });

  it('размораживает землю сбросом карты (unfreezeWith) при полной заморозке', () => {
    const state = skipMulliganAll(newMatch(88));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const frozenView = {
      ...baseView,
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          actions: 2,
          lands: baseView.players.p1!.lands.map((l) => ({ ...l, frozen: true })),
        },
      },
    };
    const cmd = decideBotCommand(frozenView, deps);
    expect(cmd).not.toBeNull();
    if (cmd && cmd.type === 'play_card' && cmd.zone !== undefined) {
      expect(typeof cmd.unfreezeWith).toBe('string');
    }
  });

  it('играет бесплатные карты (cost === 0 / playableFreeIds) даже при actions === 0', () => {
    const state = skipMulliganAll(newMatch(91));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const freeView: PlayerView = {
      ...baseView,
      anyLand: true,
      myHand: [
        {
          instanceId: 'c_free_creature',
          cardId: 'ancient-scholar-64411f9',
          baseCost: 1,
          effectiveCost: 0,
        },
      ],
      players: {
        ...baseView.players,
        p1: { ...baseView.players.p1!, actions: 0 },
      },
    };
    const cmd = decideBotCommand(freeView, deps);
    expect(cmd?.type).toBe('play_card');
    if (cmd && cmd.type === 'play_card') {
      expect(cmd.instanceId).toBe('c_free_creature');
    }
  });

  it('для lane_opponent_creature и lane_building использует зеркальную геометрию opponentZoneForView в FFA 4p', () => {
    const state = skipMulliganAll(newMatch(93, 4));
    const baseView = viewFor(deps, state, 'p1', { journal: [] });
    const ffaView: PlayerView = {
      ...baseView,
      players: {
        ...baseView.players,
        p1: {
          ...baseView.players.p1!,
          zones: [
            {
              creature: {
                instanceId: 'c_p1_z0',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 1,
                effDefense: 7,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
            ...baseView.players.p1!.zones.slice(1),
          ],
        },
        p4: {
          ...baseView.players.p4!,
          zones: [
            ...baseView.players.p4!.zones.slice(0, 3),
            {
              creature: {
                instanceId: 'c_p4_z3',
                cardId: 'ancient-scholar-64411f9',
                damage: 0,
                shield: 0,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
                flipped: false,
                effAttack: 4,
                effDefense: 5,
                absorbed: [],
                muted: false,
              },
              building: null,
              buildings: [],
            },
          ],
        },
      },
      pending: {
        player: 'p1',
        kind: 'target' as const,
        askIndex: 0,
        askCount: 1,
        cardId: 'sand-snake-735a7f3',
        instanceId: 'c_p1_z0',
        abilityIndex: 0,
      },
    };
    const cmd = decideBotCommand(ffaView, deps);
    expect(cmd?.type).toBe('resolve_choice');
    if (cmd && cmd.type === 'resolve_choice') {
      expect(cmd.answer.targets?.[0]).toEqual({ kind: 'creature', instanceId: 'c_p4_z3' });
    }
  });
});

describe('продвинутый бот и планировщик (bot-planner)', () => {
  function buildLegalDeck(extraCards: string[]): string[] {
    const counts = new Map<string, number>();
    const out: string[] = [];
    for (const cid of extraCards) {
      const c = counts.get(cid) ?? 0;
      if (c >= config.copyLimit) continue;
      counts.set(cid, c + 1);
      out.push(cid);
    }
    const pool = [...deckPresets[0]!.deck, ...deckPresets[1]!.deck];
    for (const cid of pool) {
      if (out.length >= config.deckSize) break;
      const c = counts.get(cid) ?? 0;
      if (c >= config.copyLimit) continue;
      counts.set(cid, c + 1);
      out.push(cid);
    }
    return out;
  }

  function makeCustomMatch(
    p1Hero: string,
    p1Lands: Array<'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava'>,
    p1Cards: string[],
    p2Hero = deckPresets[0]!.heroId,
    p2Lands: Array<'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava'> = ['corn', 'corn', 'corn', 'corn'],
    p2Cards?: string[],
    seed = 777,
  ): MatchState {
    const fallbackP2 = deckPresets[0]!.deck;
    const { state } = createMatch(deps, {
      players: [
        { id: 'p1', nickname: 'Бот', heroId: p1Hero, lands: p1Lands, deck: buildLegalDeck(p1Cards) },
        { id: 'p2', nickname: 'Соперник', heroId: p2Hero, lands: p2Lands, deck: p2Cards ? buildLegalDeck(p2Cards) : [...fallbackP2] },
      ],
      seed,
    });
    return structuredClone(skipMulliganAll(state));
  }

  function rep(cardId: string, n: number): string[] {
    return Array.from({ length: n }, () => cardId);
  }

  function putCardOnField(
    state: MatchState,
    pid: string,
    cardId: string,
    zone: number,
    slot: 'creature' | 'building',
    extra: Partial<MatchState['instances'][string]> = {},
  ): string {
    const id = `test_${pid}_${slot}_${zone}_${Object.keys(state.instances).length}`;
    state.instances[id] = {
      id,
      cardId,
      controller: pid,
      owner: pid,
      location: 'field',
      zone,
      slot,
      flipped: false,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      playedTurn: state.turn,
      ...extra,
    };
    const z = state.players[pid]!.zones[zone]!;
    if (slot === 'creature') z.creature = id;
    else {
      z.building = id;
      z.buildings = [id];
    }
    return id;
  }

  function setHand(state: MatchState, pid: string, cardIds: string[]): string[] {
    const p = state.players[pid]!;
    for (const oldId of p.hand) {
      delete state.instances[oldId];
    }
    p.hand = [];
    return cardIds.map((cid, idx) => {
      const id = `hand_${pid}_${idx}_${cid}`;
      state.instances[id] = {
        id,
        cardId: cid,
        controller: pid,
        owner: pid,
        location: 'hand',
        zone: null,
        slot: null,
        flipped: false,
        damage: 0,
        shield: 0,
        bonusAttack: 0,
        bonusDefense: 0,
        burnTokens: 0,
        playedTurn: null,
      };
      p.hand.push(id);
      return id;
    });
  }

  it('сортирует pending.validTargets по оценке, а не берёт первый элемент вслепую', () => {
    const state = makeCustomMatch(
      'baby-finn-and-jake-0f76fdc',
      ['swamp', 'swamp', 'corn', 'corn'],
      rep('cool-baby-4b8e6d3', 40),
    );
    const weakId = putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 0, 'creature');
    const walkerId = putCardOnField(state, 'p1', 'immortal-corn-walker-41a53c6', 2, 'creature');

    const baseView = viewFor(deps, state, 'p1');
    const pendingView: PlayerView = {
      ...baseView,
      pending: {
        player: 'p1',
        kind: 'target',
        askIndex: 0,
        askCount: 1,
        instanceId: null,
        abilityIndex: 0,
        validTargets: [
          { kind: 'creature', instanceId: weakId },
          { kind: 'creature', instanceId: walkerId },
        ],
      },
    };
    const cmd = decideBotCommand(pendingView, deps);
    expect(cmd?.type).toBe('resolve_choice');
    if (cmd && cmd.type === 'resolve_choice') {
      expect(cmd.answer.targets?.[0]).toEqual({ kind: 'creature', instanceId: walkerId });
    }
  });

  it('ставит Бессмертного маисового ходока на кукурузу, а Медведя пирата на болото', () => {
    const state = makeCustomMatch(
      'baby-finn-and-jake-0f76fdc',
      ['swamp', 'swamp', 'corn', 'corn'],
      [...rep('immortal-corn-walker-41a53c6', 3), ...rep('corn-pirate-ea12ca5', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.players.p1!.actions = 2;
    const [walkerInstId] = setHand(state, 'p1', ['immortal-corn-walker-41a53c6']);
    const view1 = viewFor(deps, state, 'p1');
    const cmd1 = decideBotCommand(view1, deps);
    expect(cmd1?.type).toBe('play_card');
    if (cmd1 && cmd1.type === 'play_card') {
      expect(cmd1.instanceId).toBe(walkerInstId);
      expect(state.players.p1!.lands[cmd1.zone!]!.type).toBe('corn');
    }

    const state2 = makeCustomMatch(
      'baby-finn-and-jake-0f76fdc',
      ['corn', 'corn', 'swamp', 'swamp'],
      [...rep('corn-pirate-ea12ca5', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state2.players.p1!.actions = 2;
    const [pirateInstId] = setHand(state2, 'p1', ['corn-pirate-ea12ca5']);
    const view2 = viewFor(deps, state2, 'p1');
    const cmd2 = decideBotCommand(view2, deps);
    expect(cmd2?.type).toBe('play_card');
    if (cmd2 && cmd2.type === 'play_card') {
      expect(cmd2.instanceId).toBe(pirateInstId);
      expect(state2.players.p1!.lands[cmd2.zone!]!.type).toBe('swamp');
    }
  });

  it('Малыши Финн и Джейк бафают +3 на x3-существо через planBotCandidates', () => {
    const state = makeCustomMatch(
      'baby-finn-and-jake-0f76fdc',
      ['swamp', 'swamp', 'corn', 'corn'],
      rep('cool-baby-4b8e6d3', 40),
    );
    state.round = 2;
    state.turn = 3;
    const weakId = putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 0, 'creature');
    const walkerId = putCardOnField(state, 'p1', 'immortal-corn-walker-41a53c6', 2, 'creature');
    setHand(state, 'p1', []);
    state.players.p1!.actions = 0;

    const goRes = applyCommand(state, { type: 'go_battle', player: 'p1' }, deps);
    expect(goRes.ok).toBe(true);
    if (!goRes.ok) return;
    if (goRes.state.pending?.player === 'p1') {
      const pView = viewFor(deps, goRes.state, 'p1');
      const planned = planBotCandidates(goRes.state, 'p1', pView, deps);
      expect(planned[0]?.type).toBe('resolve_choice');
      if (planned[0] && planned[0].type === 'resolve_choice') {
        expect(planned[0].answer.targets?.[0]).toEqual({ kind: 'creature', instanceId: walkerId });
        expect(planned[0].answer.targets?.[0]).not.toEqual({ kind: 'creature', instanceId: weakId });
      }
    }
  });

  it('ставит Гейзерную пушку на линию Тлеющего тирана, а не на пустую землю', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('geyser-cannon-c5841fb', 3), ...rep('smoldering-tyrant-1100d33', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    putCardOnField(state, 'p1', 'smoldering-tyrant-1100d33', 2, 'creature');
    setHand(state, 'p1', ['geyser-cannon-c5841fb']);
    state.players.p1!.actions = 1;

    const view = viewFor(deps, state, 'p1');
    const cmd = decideBotCommand(view, deps);
    expect(cmd?.type).toBe('play_card');
    if (cmd && cmd.type === 'play_card') {
      expect(cmd.zone).toBe(2);
    }
  });

  it('Смерть с 2 синими + 2 лавами и синим заклинанием в руке сначала переворачивает лаву', () => {
    const state = makeCustomMatch(
      'death-8c73b80',
      ['blue', 'blue', 'lava', 'lava'],
      [...rep('gnome-snot-077c28d', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 2;
    state.turn = 3;
    setHand(state, 'p1', ['gnome-snot-077c28d']);
    state.players.p1!.actions = 2;

    const baseView = viewFor(deps, state, 'p1');
    const pendingView: PlayerView = {
      ...baseView,
      pending: {
        player: 'p1',
        kind: 'target',
        askIndex: 0,
        askCount: 1,
        instanceId: null,
        abilityIndex: 0,
      },
    };
    const cmd = decideBotCommand(pendingView, deps);
    expect(cmd?.type).toBe('resolve_choice');
    if (cmd && cmd.type === 'resolve_choice') {
      const pick = cmd.answer.targets?.[0];
      expect(pick?.kind).toBe('landscape');
      if (pick && pick.kind === 'landscape') {
        expect(state.players.p1!.lands[pick.zone]!.type).toBe('lava');
      }
    }
  });

  it('находит летал Крепким рукопожатием, но отказывается от него при самоубийстве', () => {
    const lethalState = makeCustomMatch(
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('firm-handshake-975645a', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    lethalState.round = 2;
    lethalState.turn = 3;
    lethalState.players.p1!.lives = 10;
    lethalState.players.p2!.lives = 5;
    lethalState.players.p1!.actions = 2;
    const [handshakeId] = setHand(lethalState, 'p1', ['firm-handshake-975645a']);

    const lethalView = viewFor(deps, lethalState, 'p1');
    const lethalPlanned = planBotCandidates(lethalState, 'p1', lethalView, deps);
    expect(lethalPlanned[0]?.type).toBe('play_card');
    if (lethalPlanned[0] && lethalPlanned[0].type === 'play_card') {
      expect(lethalPlanned[0].instanceId).toBe(handshakeId);
    }

    const suicideState = structuredClone(lethalState);
    suicideState.players.p1!.lives = 5;
    suicideState.players.p2!.lives = 10;
    const suicideView = viewFor(deps, suicideState, 'p1');
    const suicidePlanned = planBotCandidates(suicideState, 'p1', suicideView, deps);
    // Refuses the suicidal spell; picks Death's free 4-damage flip instead of wasting the turn.
    expect(suicidePlanned[0]?.type).not.toBe('play_card');
    expect(suicidePlanned[0]?.type).toBe('hero_ability');
  });

  it('Хансон Абадир с Яростным фениксом жертвует Дэви Боунса, а не сильного бойца', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('raging-phoenix-dac392a', 3), ...rep('davy-bones-42de7e8', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 0;
    putCardOnField(state, 'p1', 'raging-phoenix-dac392a', 0, 'creature');
    const goatId = putCardOnField(state, 'p1', 'davy-bones-42de7e8', 1, 'creature');
    putCardOnField(state, 'p1', 'xylophonosaurus-6a47799', 2, 'creature');
    setHand(state, 'p1', []);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps, { timeBudgetMs: 1000 });
    expect(planned[0]?.type).toBe('hero_ability');
    if (planned[0] && planned[0].type === 'hero_ability') {
      expect(planned[0].targets?.[0]).toEqual({ kind: 'creature', instanceId: goatId });
    }
  });

  it('не подглядывает в скрытую руку соперника и колоды (anti-cheating)', () => {
    const baseState = makeCustomMatch(
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('cool-baby-4b8e6d3', 20), ...rep('firm-handshake-975645a', 10), ...rep('witch-slap-15e0096', 10)],
    );
    baseState.round = 2;
    baseState.turn = 3;
    baseState.players.p1!.actions = 2;
    setHand(baseState, 'p1', ['cool-baby-4b8e6d3', 'cow-f986abe', 'firm-handshake-975645a']);

    const mutated = structuredClone(baseState);
    // Swap every hidden deck card and opponent hand card to completely different cards
    for (const pid of mutated.order) {
      for (const instId of mutated.players[pid]!.deck) {
        mutated.instances[instId]!.cardId = 'giant-red-salamander-cb355ff';
      }
    }
    for (const instId of mutated.players.p2!.hand) {
      mutated.instances[instId]!.cardId = 'xylophonosaurus-6a47799';
    }
    mutated.rng = { s: 999_999 };

    const viewBase = viewFor(deps, baseState, 'p1');
    const viewMut = viewFor(deps, mutated, 'p1');
    const planBase = planBotCandidates(baseState, 'p1', viewBase, deps, { timeBudgetMs: 1000 });
    const planMut = planBotCandidates(mutated, 'p1', viewMut, deps, { timeBudgetMs: 1000 });

    expect(planMut[0]).toEqual(planBase[0]);
  });

  it('укладывается в бюджет производительности (20 вызовов planBotCandidates < 1000мс)', () => {
    const state = makeCustomMatch(
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('cool-baby-4b8e6d3', 10), ...rep('cow-f986abe', 10), ...rep('firm-handshake-975645a', 10), ...rep('sword-river-59e6cd9', 10)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 2;
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 0, 'creature');
    putCardOnField(state, 'p2', 'cool-baby-4b8e6d3', 1, 'creature');
    const view = viewFor(deps, state, 'p1');

    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      const res = planBotCandidates(state, 'p1', view, deps);
      expect(res.length).toBeGreaterThan(0);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1000);
  });

  it('блокирует смертельную атаку соперника на ответном ходу (1.5-ply lethal blocking)', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('davy-bones-42de7e8', 3), ...rep('cow-f986abe', 3)],
      deckPresets[0]!.heroId,
      ['corn', 'corn', 'corn', 'corn'],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.lives = 6;
    state.players.p2!.lives = 20;
    state.players.p1!.actions = 0;
    // Enemy has Immortal Corn Walker on corn in zone 0 (= 6 lethal face damage against p1 zone 3).
    putCardOnField(state, 'p2', 'immortal-corn-walker-41a53c6', 0, 'creature');
    // Davy Bones (1/4, cost 0) survives the 2-dmg retaliation during p1's combat and stays up to block p2's 6-dmg reply!
    const [blockerId] = setHand(state, 'p1', ['davy-bones-42de7e8']);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps, { timeBudgetMs: 1000 });
    expect(planned[0]?.type).toBe('play_card');
    if (planned[0] && planned[0].type === 'play_card') {
      expect(planned[0].instanceId).toBe(blockerId);
      // Must mirror p2 zone 0 → p1 zone 3 to block lethal!
      expect(planned[0].zone).toBe(3);
    }
  });

  it('приоритизирует снятие опасного пассивного движка вместо обычного существа с теми же статами', () => {
    const state = makeCustomMatch(
      'bmo-f0dc351',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('all-metal-racket-dbf0f7c', 3), ...rep('cool-baby-4b8e6d3', 3)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 0;
    // Mirror blockers so neither enemy creature has empty-lane bonus; both are effectively 1/2 remaining.
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 3, 'creature');
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 1, 'creature');
    const benignId = putCardOnField(state, 'p2', 'cool-baby-4b8e6d3', 0, 'creature', { damage: 0 });
    const engineId = putCardOnField(state, 'p2', 'rainbow-wing-eye-1de5376', 2, 'creature', { damage: 2 });
    const [racketId] = setHand(state, 'p1', ['all-metal-racket-dbf0f7c']);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps);
    expect(planned[0]?.type).toBe('play_card');
    if (planned[0] && planned[0].type === 'play_card') {
      expect(planned[0].instanceId).toBe(racketId);
      expect(planned[0].targets?.[0]).toEqual({ kind: 'creature', instanceId: engineId });
      expect(planned[0].targets?.[0]).not.toEqual({ kind: 'creature', instanceId: benignId });
    }
  });

  it('тяжёлый поздний стол (8 существ + 4 здания + ожоги): 20 вызовов planBotCandidates < 600мс', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['lava', 'lava', 'lava', 'lava'],
      [
        ...rep('erupting-colossus-1e53408', 3),
        ...rep('raging-phoenix-dac392a', 3),
        ...rep('fire-flamingo-5eb6a0d', 3),
        ...rep('fire-dog-386e256', 3),
        ...rep('davy-bones-42de7e8', 3),
        ...rep('fiery-crater-fortress-db3c606', 3),
        ...rep('geyser-cannon-c5841fb', 3),
      ],
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
    );
    state.round = 5;
    state.turn = 9;
    state.players.p1!.actions = 2;
    state.players.p1!.lives = 16;
    state.players.p2!.lives = 15;
    state.players.p2!.burnTokens = 3;

    // 8 creatures + 4 buildings + burn tokens across the entire board.
    putCardOnField(state, 'p1', 'erupting-colossus-1e53408', 0, 'creature', { burnTokens: 1 });
    putCardOnField(state, 'p1', 'raging-phoenix-dac392a', 1, 'creature', { burnTokens: 1 });
    putCardOnField(state, 'p1', 'fire-flamingo-5eb6a0d', 2, 'creature');
    putCardOnField(state, 'p1', 'davy-bones-42de7e8', 3, 'creature');
    putCardOnField(state, 'p1', 'fiery-crater-fortress-db3c606', 0, 'building');
    putCardOnField(state, 'p1', 'geyser-cannon-c5841fb', 1, 'building');

    putCardOnField(state, 'p2', 'raging-phoenix-dac392a', 0, 'creature', { burnTokens: 2 });
    putCardOnField(state, 'p2', 'fire-dog-386e256', 1, 'creature', { burnTokens: 1 });
    putCardOnField(state, 'p2', 'smoldering-tyrant-1100d33', 2, 'creature', { burnTokens: 2 });
    putCardOnField(state, 'p2', 'ash-construct-ac283f6', 3, 'creature', { burnTokens: 1 });
    putCardOnField(state, 'p2', 'flaming-huts-4c44785', 0, 'building');
    putCardOnField(state, 'p2', 'lava-canals-eca8e1b', 2, 'building');

    setHand(state, 'p1', ['fire-dog-386e256', 'pozharishche-094e6d4', 'unempty-coffin-21be9ab']);
    const view = viewFor(deps, state, 'p1');

    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      const res = planBotCandidates(state, 'p1', view, deps);
      expect(res.length).toBeGreaterThan(0);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(600);
  });

  it('загружает обученные веса bot-weights.json и поддерживает evalWeights без мутации', () => {
    expect(ACTIVE_BOT_DATA.version).toBeGreaterThanOrEqual(1);
    expect(ACTIVE_BOT_DATA.gamesSimulated).toBeGreaterThanOrEqual(1000);
    for (const val of Object.values(ACTIVE_BOT_DATA.evalWeights)) {
      expect(typeof val).toBe('number');
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeGreaterThanOrEqual(0);
    }

    expect(learnedBoardThreat('nonexistent-card-id')).toBe(0);
    expect(learnedCardPlayValue('nonexistent-card-id')).toBe(0);
    expect(learnedPairSynergy('card-a', 'card-a')).toBe(0);
    expect(learnedPairSynergy('card-a', 'card-b')).toBe(learnedPairSynergy('card-b', 'card-a'));
    expect(learnedHeroCardSynergy('nonexistent-hero', 'nonexistent-card')).toBe(0);

    const state = makeCustomMatch(
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('cool-baby-4b8e6d3', 3)],
    );
    state.players.p2!.burnTokens = 2;
    const beforeBurnWeight = ACTIVE_BOT_DATA.evalWeights.playerBurn;
    const scoreDefault = evaluateStateForBot(state, 'p1', deps);
    const scoreBoosted = evaluateStateForBot(state, 'p1', {
      ...deps,
      evalWeights: { playerBurn: beforeBurnWeight + 50 },
    });
    expect(scoreBoosted).toBeGreaterThan(scoreDefault);
    expect(ACTIVE_BOT_DATA.evalWeights.playerBurn).toBe(beforeBurnWeight);
  });

  function putCardInDiscard(state: MatchState, pid: string, cardId: string): string {
    const id = `disc_${pid}_${state.players[pid]!.discard.length}_${cardId}`;
    state.instances[id] = {
      id,
      cardId,
      controller: pid,
      owner: pid,
      location: 'discard',
      zone: null,
      slot: null,
      flipped: false,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      playedTurn: null,
    };
    state.players[pid]!.discard.push(id);
    return id;
  }

  it('не тратит заклинание возврата из сброса при пустом сбросе', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['swamp', 'swamp', 'swamp', 'swamp'],
      [...rep('snake-eye-ring-ec469e3', 3), ...rep('osharashennyy-pen-e0cf909', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 2;
    state.players.p1!.discard = [];
    setHand(state, 'p1', ['snake-eye-ring-ec469e3']);

    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    expect(cands.some((c) => c.type === 'play_card')).toBe(false);
  });

  it('видит луп возврата из сброса в том же ходу через planBotCandidates (Кольцо змееглаза + Ошарашенный пень)', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['swamp', 'swamp', 'swamp', 'swamp'],
      [...rep('snake-eye-ring-ec469e3', 3), ...rep('osharashennyy-pen-e0cf909', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 2;
    for (let i = 0; i < 4; i++) {
      putCardInDiscard(state, 'p1', 'cool-baby-4b8e6d3');
    }
    putCardInDiscard(state, 'p1', 'osharashennyy-pen-e0cf909');
    const [ringId] = setHand(state, 'p1', ['snake-eye-ring-ec469e3']);
    setHand(state, 'p2', ['cool-baby-4b8e6d3', 'cool-baby-4b8e6d3']);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps, { timeBudgetMs: 1000 });
    expect(planned[0]?.type).toBe('play_card');
    if (planned[0] && planned[0].type === 'play_card') {
      expect(planned[0].instanceId).toBe(ringId);
    }
  });

  it('приоритизирует карты получения действий (action ramp) при наличии карт на руке', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['corn', 'corn', 'corn', 'corn'],
      [...rep('corn-president-8022fdb', 3), ...rep('baby-corn-zebra-0eb9db0', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 2;
    state.turn = 3;
    state.players.p1!.actions = 1;
    // Both cost 1: only playing corn-president FIRST refunds 1 action so baby-corn-zebra can also be played!
    const [presId] = setHand(state, 'p1', ['corn-president-8022fdb', 'baby-corn-zebra-0eb9db0']);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps);
    expect(planned[0]?.type).toBe('play_card');
    if (planned[0] && planned[0].type === 'play_card') {
      expect(planned[0].instanceId).toBe(presId);
    }
  });

  it('не флюпает Велорыцаря ради дебафа -10 АТК «в этот ход» без карты разворота', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['blue', 'blue', 'blue', 'blue'],
      [...rep('uni-knight-a1de00a', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    const knightId = putCardOnField(state, 'p1', 'uni-knight-a1de00a', 0, 'creature');
    putCardOnField(state, 'p2', 'rock-drifter-46312d6', 3, 'creature');
    setHand(state, 'p1', []);

    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    expect(cands.some((c) => c.type === 'floop' && c.instanceId === knightId)).toBe(false);
    const planned = planBotCandidates(state, 'p1', view, deps);
    expect(planned[0]?.type).not.toBe('floop');
  });

  it('не жертвует здорового Ска-рпиона или Слабомумию через Смог, который смог ради +1 карты', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['swamp', 'sand', 'good', 'blue'],
      [...rep('smog-kotoryy-smog-9593bde', 3), ...rep('ska-rpion-184a6fe', 3), ...rep('dumb-mummy-86c7b27', 3), ...rep('cool-baby-4b8e6d3', 31)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 0;
    const smogId = putCardOnField(state, 'p1', 'smog-kotoryy-smog-9593bde', 0, 'creature');
    putCardOnField(state, 'p1', 'ska-rpion-184a6fe', 1, 'creature');
    putCardOnField(state, 'p1', 'dumb-mummy-86c7b27', 2, 'creature');
    setHand(state, 'p1', []);

    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    expect(cands.some((c) => c.type === 'floop' && c.instanceId === smogId)).toBe(false);
    const planned = planBotCandidates(state, 'p1', view, deps);
    expect(planned[0]?.type === 'floop' && planned[0].instanceId === smogId).toBe(false);
  });

  it('не флюпает Школу в пустой зоне', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['blue', 'blue', 'blue', 'blue'],
      [...rep('school-702ed40', 3), ...rep('dumb-mummy-86c7b27', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 0;
    const schoolId = putCardOnField(state, 'p1', 'school-702ed40', 0, 'building');
    putCardInDiscard(state, 'p1', 'dumb-mummy-86c7b27');
    setHand(state, 'p1', []);

    const view = viewFor(deps, state, 'p1');
    const cands = decideBotCandidates(view, deps);
    expect(cands.some((c) => c.type === 'floop' && c.instanceId === schoolId)).toBe(false);
  });

  it('не играет баф атаки «в этот ход» на флюпнутое существо и предпочитает готовое', () => {
    const stateFlipped = makeCustomMatch(
      'ricardio-ab40f25',
      ['swamp', 'sand', 'good', 'blue'],
      [...rep('pants-power-9079d1d', 3), ...rep('osharashennyy-pen-e0cf909', 3), ...rep('cool-baby-4b8e6d3', 34)],
      'jake-e93a01c',
      ['corn', 'swamp', 'corn', 'swamp'],
    );
    stateFlipped.round = 3;
    stateFlipped.turn = 5;
    stateFlipped.players.p1!.actions = 0;
    putCardOnField(stateFlipped, 'p1', 'osharashennyy-pen-e0cf909', 0, 'creature', { flipped: true });
    const [buffId] = setHand(stateFlipped, 'p1', ['pants-power-9079d1d']);

    const viewFlipped = viewFor(deps, stateFlipped, 'p1');
    expect(decideBotCandidates(viewFlipped, deps).some((c) => c.type === 'play_card' && c.instanceId === buffId)).toBe(false);

    // With one flipped and one ready swamp creature, Сила труселей must target the ready creature.
    const readyId = putCardOnField(stateFlipped, 'p1', 'osharashennyy-pen-e0cf909', 1, 'creature', { flipped: false });
    const viewBoth = viewFor(deps, stateFlipped, 'p1');
    const play = decideBotCandidates(viewBoth, deps).find((c) => c.type === 'play_card' && c.instanceId === buffId);
    expect(play).toBeDefined();
    if (play && play.type === 'play_card') {
      expect(play.targets?.[0]).toEqual({ kind: 'creature', instanceId: readyId });
    }
  });

  it('evaluateStateForBot не считает временный дебаф -10 АТК «в этот ход» действующим на ответном ходу соперника', () => {
    const base = makeCustomMatch(
      'ricardio-ab40f25',
      ['blue', 'blue', 'blue', 'blue'],
      [...rep('cool-baby-4b8e6d3', 40)],
    );
    base.round = 3;
    base.turn = 5;
    base.players.p1!.lives = 10;
    base.players.p2!.lives = 20;
    const enemyId = putCardOnField(base, 'p2', 'rock-drifter-46312d6', 0, 'creature');
    const debuffed = structuredClone(base);
    debuffed.turnBuffs.push({
      instanceId: enemyId,
      stat: 'attack',
      amount: -10,
      grantedOnTurn: debuffed.turn,
    });

    const baseScore = evaluateStateForBot(base, 'p1', deps);
    const debuffedScore = evaluateStateForBot(debuffed, 'p1', deps);
    expect(debuffedScore).toBe(baseScore);
  });

  it('evaluateStateForBot не засчитывает фейковый летал сквозь Батутный домик соперника', () => {
    const state = makeCustomMatch(
      'ricardio-ab40f25',
      ['blue', 'blue', 'blue', 'blue'],
      [...rep('cool-baby-4b8e6d3', 40)],
      'jake-e93a01c',
      ['sand', 'sand', 'sand', 'sand'],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.lives = 20;
    state.players.p2!.lives = 3;
    // Our 4 ATK creature attacks empty lane vs enemy at 3 HP protected by undamaged Bounce House (8 DEF).
    putCardOnField(state, 'p1', 'giant-red-salamander-cb355ff', 0, 'creature');
    putCardOnField(state, 'p2', 'bounce-house-742c381', 0, 'building');

    const score = evaluateStateForBot(state, 'p1', deps);
    expect(score).toBeLessThan(90_000);
  });

  it('evaluateStateForBot учитывает неиспользованный сейв от летала у Рикардио', () => {
    const state = makeCustomMatch(
      'jake-e93a01c',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('giant-red-salamander-cb355ff', 3), ...rep('cool-baby-4b8e6d3', 37)],
      'ricardio-ab40f25',
      ['blue', 'blue', 'blue', 'blue'],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.lives = 20;
    state.players.p2!.lives = 3;
    state.players.p2!.heroOncePerGameUsed = false;
    putCardOnField(state, 'p1', 'giant-red-salamander-cb355ff', 0, 'creature');

    const withSave = evaluateStateForBot(state, 'p1', deps);
    expect(withSave).toBeLessThan(90_000);

    const usedSave = structuredClone(state);
    usedSave.players.p2!.heroOncePerGameUsed = true;
    const withoutSave = evaluateStateForBot(usedSave, 'p1', deps);
    expect(withoutSave).toBeGreaterThanOrEqual(90_000);
  });

  it('предпочитает выставлять существо в линию напротив замороженной пустой земли врага', () => {
    const state = makeCustomMatch(
      'jake-e93a01c',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('giant-red-salamander-cb355ff', 3), ...rep('cool-baby-4b8e6d3', 37)],
      'jake-e93a01c',
      ['ice', 'ice', 'ice', 'ice'],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    // Zone 1 on p1 faces p2's zone 2 (flipped mirror in 1v1: opponentZoneFor(p1, z) = 3 - z).
    state.players.p2!.lands[2]!.frozen = true;
    state.players.p2!.lands[2]!.iceTokens = 1;
    const [attId] = setHand(state, 'p1', ['giant-red-salamander-cb355ff']);

    const view = viewFor(deps, state, 'p1');
    const plays = decideBotCandidates(view, deps).filter(
      (c): c is Extract<typeof c, { type: 'play_card' }> => c.type === 'play_card' && c.instanceId === attId,
    );
    expect(plays.length).toBeGreaterThan(0);
    expect(plays[0]!.zone).toBe(1);
  });

  it('предлагает замену существа с Поглощением даже при наличии пустой зоны', () => {
    const state = makeCustomMatch(
      'jake-e93a01c',
      ['corn', 'corn', 'corn', 'corn'],
      [...rep('corn-goblin-0afa570', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    putCardOnField(state, 'p1', 'corn-goblin-0afa570', 0, 'creature');
    const [newId] = setHand(state, 'p1', ['cool-baby-4b8e6d3']);

    const view = viewFor(deps, state, 'p1');
    const playsOnAbsorb = decideBotCandidates(view, deps).some(
      (c) => c.type === 'play_card' && c.instanceId === newId && c.zone === 0,
    );
    expect(playsOnAbsorb).toBe(true);
  });

  it('разрешает обновлять сильно побитый Батутный домик свежим Батутным домиком', () => {
    const state = makeCustomMatch(
      'jake-e93a01c',
      ['sand', 'sand', 'sand', 'sand'],
      [...rep('bounce-house-742c381', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    const bhId = putCardOnField(state, 'p1', 'bounce-house-742c381', 0, 'building');
    state.instances[bhId]!.damage = 6;
    const [freshId] = setHand(state, 'p1', ['bounce-house-742c381']);

    const view = viewFor(deps, state, 'p1');
    const canRefresh = decideBotCandidates(view, deps).some(
      (c) => c.type === 'play_card' && c.instanceId === freshId && c.zone === 0,
    );
    expect(canRefresh).toBe(true);
  });

  it('умный муллиган сбрасывает руку без ранних существ/кирпичи и оставляет ровную кривую', () => {
    const brick = makeCustomMatch(
      'jake-e93a01c',
      ['corn', 'corn', 'corn', 'corn'],
      [...rep('wandering-golem-0af756f', 3), ...rep('pie-rain-ca1d4d3', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    brick.status = 'mulligan';
    delete brick.mulliganDecisions.p1;
    setHand(brick, 'p1', [
      'wandering-golem-0af756f',
      'wandering-golem-0af756f',
      'pie-rain-ca1d4d3',
      'pie-rain-ca1d4d3',
      'pie-rain-ca1d4d3',
    ]);
    const brickView = viewFor(deps, brick, 'p1');
    expect(decideBotCandidates(brickView, deps)[0]?.type).toBe('mulligan');

    const smooth = makeCustomMatch(
      'jake-e93a01c',
      ['corn', 'corn', 'corn', 'corn'],
      [...rep('corn-goblin-0afa570', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    smooth.status = 'mulligan';
    delete smooth.mulliganDecisions.p1;
    setHand(smooth, 'p1', [
      'corn-goblin-0afa570',
      'corn-goblin-0afa570',
      'cool-baby-4b8e6d3',
      'cool-baby-4b8e6d3',
      'cool-baby-4b8e6d3',
    ]);
    const smoothView = viewFor(deps, smooth, 'p1');
    expect(decideBotCandidates(smoothView, deps)[0]?.type).toBe('keep_hand');
  });

  it('не тратит Снежную лавину (filter.zoneToken) без замороженных земель врага и без Hellbent', () => {
    const state = makeCustomMatch(
      'death-8c73b80',
      ['lava', 'lava', 'lava', 'lava'],
      [...rep('snow-avalanche-b00dd42', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    putCardOnField(state, 'p2', 'giant-red-salamander-cb355ff', 0, 'creature');
    const [avId] = setHand(state, 'p1', ['snow-avalanche-b00dd42']);

    const view = viewFor(deps, state, 'p1');
    expect(decideBotCandidates(view, deps).some((c) => c.type === 'play_card' && c.instanceId === avId)).toBe(false);
  });

  it('Stage 1: 4 зоны одного существа не вытесняют ключевой флюп/спелл из корня planBotCandidates', () => {
    const state = makeCustomMatch(
      'bmo-f0dc351',
      ['corn', 'corn', 'corn', 'corn'],
      [
        ...rep('cool-baby-4b8e6d3', 3),
        ...rep('giant-red-salamander-cb355ff', 3),
        ...rep('all-metal-racket-dbf0f7c', 3),
        ...rep('corn-president-8022fdb', 3),
      ],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 2;
    state.players.p1!.lives = 20;
    state.players.p2!.lives = 4;
    // All 4 lanes of p1 are occupied; p2 blocks lane 0 with a 1/2 creature (facing p1's 4-ATK salamander).
    // Replacing any lane with a hand creature won't give lethal — only 0-cost racket on blockerId wins immediately!
    putCardOnField(state, 'p1', 'giant-red-salamander-cb355ff', 0, 'creature');
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 1, 'creature', { flipped: true });
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 2, 'creature', { flipped: true });
    putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 3, 'creature', { flipped: true });
    const blockerId = putCardOnField(state, 'p2', 'cool-baby-4b8e6d3', 3, 'creature');
    // Put 3 creatures in hand (12 replacement variants across 4 lanes) PLUS the winning 0-cost spell.
    const [, , , racketId] = setHand(state, 'p1', [
      'cool-baby-4b8e6d3',
      'cool-baby-4b8e6d3',
      'corn-president-8022fdb',
      'all-metal-racket-dbf0f7c',
    ]);

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps, { timeBudgetMs: 1000 });
    expect(planned[0]).toMatchObject({
      type: 'play_card',
      instanceId: racketId,
      targets: [{ kind: 'creature', instanceId: blockerId }],
    });
  });

  it('Stage 1: planBotCandidates оценивает несколько целей одноцелевого заклинания', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['corn', 'corn', 'corn', 'corn'],
      [...rep('all-metal-racket-dbf0f7c', 3), ...rep('giant-red-salamander-cb355ff', 3), ...rep('cool-baby-4b8e6d3', 34)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 0;
    state.players.p1!.lives = 20;
    state.players.p2!.lives = 4;
    // Lane 0 (facing p2 lane 3) has lethal 4 ATK vs 2-HP blocker; lane 1 has non-lethal 1 ATK vs 2-HP blocker.
    putCardOnField(state, 'p1', 'giant-red-salamander-cb355ff', 0, 'creature');
    const lethalBlockerId = putCardOnField(state, 'p2', 'cool-baby-4b8e6d3', 3, 'creature');
    putCardOnField(state, 'p2', 'cool-baby-4b8e6d3', 2, 'creature');
    const [racketId] = setHand(state, 'p1', ['all-metal-racket-dbf0f7c']);

    const view = viewFor(deps, state, 'p1');
    const heuristic = decideBotCandidates(view, deps);
    const racketVariants = heuristic.filter(
      (c) => c.type === 'play_card' && c.instanceId === racketId,
    );
    expect(racketVariants.length).toBeGreaterThanOrEqual(2);

    const planned = planBotCandidates(state, 'p1', view, deps);
    expect(planned[0]).toMatchObject({
      type: 'play_card',
      instanceId: racketId,
      targets: [{ kind: 'creature', instanceId: lethalBlockerId }],
    });
  });

  it('Stage 1: planBotCandidates сравнивает proceed true/false у optional pending', () => {
    const state = makeCustomMatch(
      'hunson-abadeer-3613a3a',
      ['blue', 'blue', 'blue', 'blue'],
      [...rep('psychic-cutthroat-7cf4efc', 3), ...rep('cool-baby-4b8e6d3', 37)],
    );
    state.round = 3;
    state.turn = 5;
    state.players.p1!.actions = 0;
    // Only our own flipped creature is on the board — proceeding would deal 3 lethal damage to ourselves!
    const ownId = putCardOnField(state, 'p1', 'cool-baby-4b8e6d3', 0, 'creature', { flipped: true });
    state.pending = {
      player: 'p1',
      ask: { kind: 'optional' },
      current: {
        player: 'p1',
        instanceId: ownId,
        cardId: 'psychic-cutthroat-7cf4efc',
        abilityIndex: 0,
        trigger: 'on_enters_play',
      },
      queue: [],
    };

    const view = viewFor(deps, state, 'p1');
    const planned = planBotCandidates(state, 'p1', view, deps, { timeBudgetMs: 1000 });
    expect(planned[0]).toMatchObject({
      type: 'resolve_choice',
      player: 'p1',
      answer: { proceed: false },
    });
  });
});

describe('уровни сложности ботов (novice / standard / master)', () => {
  it('buildBotDeckForDifficulty выдаёт стартовую колоду новичку и контр-колоду мастеру', () => {
    const oppDeck = {
      heroId: officialDecks[0]!.heroId,
      lands: [...officialDecks[0]!.lands],
      cards: [...officialDecks[0]!.deck],
    };
    const noviceDeck = buildBotDeckForDifficulty('novice', [oppDeck], deps, 42);
    const matchesOfficial = officialDecks.some(
      (od) =>
        od.heroId === noviceDeck.heroId &&
        od.deck.length === noviceDeck.cards.length &&
        od.deck.every((cid, i) => cid === noviceDeck.cards[i]),
    );
    expect(matchesOfficial).toBe(true);

    const standardDeck = buildBotDeckForDifficulty('standard', [oppDeck], deps, 42);
    const standardNoOpp = buildBotDeckForDifficulty('standard', [], deps, 42);
    expect(standardDeck).toEqual(standardNoOpp);

    const masterDeck = buildBotDeckForDifficulty('master', [oppDeck], deps, 42);
    expect(masterDeck.cards.length).toBeGreaterThanOrEqual(config.deckSize);
  });

  it('novice отличается от standard и master: пропускает часть ходов и не держит идеальную кривую', () => {
    const state = newMatch(2026);
    const running = skipMulliganAll(state);
    // Give p1 a playable board and multiple choices across several rng states.
    let noviceDiffersFromStandard = 0;
    let noviceSkipsExtra = 0;
    for (let t = 1; t <= 20; t += 1) {
      const probe = structuredClone(running);
      probe.round = 2;
      probe.turn = t;
      probe.rng = { s: t * 99991, b: t * 1337, c: t * 7919, d: t * 31 };
      probe.players.p1!.actions = 1;
      probe.players.p1!.freeDrawsRemaining = 0;
      const view = viewFor(deps, probe, 'p1');
      const noviceCands = chooseBotCandidatesForDifficulty(probe, 'p1', view, deps, 'novice');
      const standardCands = chooseBotCandidatesForDifficulty(probe, 'p1', view, deps, 'standard');
      if (JSON.stringify(noviceCands[0]) !== JSON.stringify(standardCands[0])) {
        noviceDiffersFromStandard += 1;
      }
      if (noviceCands[0]?.type === 'go_battle') {
        noviceSkipsExtra += 1;
      }
    }
    expect(noviceDiffersFromStandard).toBeGreaterThan(0);
    // Also verify novice differs when it already has a creature on board with 1 action left.
    let noviceBoardSkips = 0;
    for (let t = 1; t <= 25; t += 1) {
      const probe = structuredClone(running);
      probe.round = 2;
      probe.turn = t;
      probe.rng = { s: t * 49999, b: t * 2333, c: t * 6547, d: t * 17 };
      probe.players.p1!.actions = 1;
      probe.players.p1!.freeDrawsRemaining = 0;
      const creatureId = probe.players.p1!.deck.pop()!;
      probe.instances[creatureId]!.location = 'field';
      probe.instances[creatureId]!.zone = 0;
      probe.instances[creatureId]!.slot = 'creature';
      probe.players.p1!.zones[0]!.creature = creatureId;
      const view = viewFor(deps, probe, 'p1');
      const noviceCands = chooseBotCandidatesForDifficulty(probe, 'p1', view, deps, 'novice');
      if (noviceCands[0]?.type === 'go_battle') noviceBoardSkips += 1;
    }
    expect(noviceBoardSkips + noviceSkipsExtra).toBeGreaterThan(0);
  });

  it('Issue 1.5.1: бот не зависает при перевёрнутой/убранной Ледяной земле и не блокирует Мёрзлого умертвителя', () => {
    const state = skipMulliganAll(newMatch(777));
    const probe = structuredClone(state);
    probe.round = 2;
    probe.turn = 3;
    probe.players.p1!.heroId = 'billy-eebb206';
    probe.players.p1!.lands = [
      { type: 'ice', frozen: false, flipped: true, iceTokens: 0 },
      { type: 'swamp', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'ice', frozen: false, flipped: false, iceTokens: 1 },
      { type: 'swamp', frozen: false, flipped: false, iceTokens: 0 },
    ];
    probe.players.p1!.actions = 2;
    probe.players.p1!.freeDrawsRemaining = 0;
    probe.players.p1!.hand = [];
    const instId = 'dead-ite-1';
    probe.instances[instId] = {
      id: instId,
      cardId: 'frozen-dead-ite-fa0f4ec',
      owner: 'p1',
      controller: 'p1',
      location: 'hand',
      zone: null,
      slot: null,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: null,
      enteredThisTurn: false,
    };
    probe.players.p1!.hand.push(instId);

    const view = viewFor(deps, probe, 'p1');
    const t0 = performance.now();
    const cands = planBotCandidates(probe, 'p1', view, deps, { timeBudgetMs: 250 });
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(500);
    expect(cands.length).toBeGreaterThan(0);
    const playDeadIte = cands.find((c) => c.type === 'play_card' && c.instanceId === instId);
    expect(playDeadIte).toBeDefined();
    const res = applyCommand(probe, cands[0]!, deps);
    expect(res.ok).toBe(true);
  });

  it('Issue 1.5.2: бот выбирает соперника с картами для сброса и не жертвует здоровый Ошарашенный пень впустую', () => {
    const base = skipMulliganAll(newMatch(888, 3));
    const probe = structuredClone(base);
    probe.round = 2;
    probe.turn = 4;
    probe.activePlayer = 'p1';
    probe.activePlayers = ['p1'];
    probe.players.p1!.lands = [
      { type: 'swamp', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'sand', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
      { type: 'blue', frozen: false, flipped: false, iceTokens: 0 },
    ];
    probe.players.p1!.actions = 2;
    probe.players.p1!.freeDrawsRemaining = 0;
    probe.players.p1!.hand = [];
    // Put 5 cards in p1 discard so osharashennyy-pen-e0cf909 discards 1 card
    probe.players.p1!.discard = [];
    for (let i = 0; i < 5; i++) {
      const did = `p1-disc-${i}`;
      probe.instances[did] = {
        id: did,
        cardId: 'teleport-cf2091e',
        owner: 'p1',
        controller: 'p1',
        location: 'discard',
        zone: null,
        slot: null,
        damage: 0,
        shield: 0,
        bonusAttack: 0,
        bonusDefense: 0,
        flipped: false,
        playedTurn: null,
        enteredThisTurn: false,
      };
      probe.players.p1!.discard.push(did);
    }
    // Healthy 3/3 osharashennyy-pen-e0cf909 on zone 0
    probe.instances['pen-1'] = {
      id: 'pen-1',
      cardId: 'osharashennyy-pen-e0cf909',
      owner: 'p1',
      controller: 'p1',
      location: 'field',
      zone: 0,
      slot: 'creature',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: 1,
      enteredThisTurn: false,
    };
    probe.players.p1!.zones[0]!.creature = 'pen-1';
    probe.players.p1!.zones[0]!.creatures = ['pen-1'];

    // Case A: p2 has 0 cards (low HP), p3 has 3 cards -> bot should NOT floop pen-1 blindly
    probe.players.p2!.lives = 5;
    probe.players.p2!.hand = [];
    probe.players.p3!.lives = 25;
    probe.players.p3!.hand = probe.players.p3!.deck.splice(0, 3);
    const viewA = viewFor(deps, probe, 'p1');
    const candsA = decideBotCandidates(viewA, deps);
    expect(candsA[0]?.type).not.toBe('floop');

    // Case B: if forced to pick opponent_player for osharashennyy-pen-e0cf909, picks p3 (3 cards) over p2 (0 cards)
    const pendingProbe = structuredClone(probe);
    pendingProbe.pending = {
      player: 'p1',
      queue: [],
      current: {
        player: 'p1',
        beneficiary: 'p1',
        instanceId: 'pen-1',
        cardId: 'osharashennyy-pen-e0cf909',
        abilityIndex: 0,
      },
      ask: { kind: 'target', askIndex: 0, collected: [] },
    };
    const pendingView = viewFor(deps, pendingProbe, 'p1');
    const pendingCmd = decideBotCommand(pendingView, deps);
    expect(pendingCmd?.type).toBe('resolve_choice');
    if (pendingCmd?.type === 'resolve_choice') {
      expect(pendingCmd.answer.targets?.[0]).toEqual({ kind: 'player', playerId: 'p3' });
    }

    // Case C: all opponents have 0 cards in hand -> never offers floop on pen-1
    const zeroHandProbe = structuredClone(probe);
    zeroHandProbe.players.p2!.hand = [];
    zeroHandProbe.players.p3!.hand = [];
    const viewC = viewFor(deps, zeroHandProbe, 'p1');
    const candsC = decideBotCandidates(viewC, deps);
    expect(candsC.some((c) => c.type === 'floop' && c.instanceId === 'pen-1')).toBe(false);
  });

  it('бот пропускает существ соперника с защитой Пещеры одиночества (protected: true)', () => {
    const state = skipMulliganAll(newMatch(999));
    const probe = structuredClone(state);
    probe.round = 2;
    probe.turn = 3;
    probe.players.p2!.zones[0]!.creature = 'prot-c';
    probe.players.p2!.zones[0]!.creatures = ['prot-c'];
    probe.instances['prot-c'] = {
      id: 'prot-c',
      cardId: 'cool-dog-acc282e',
      owner: 'p2',
      controller: 'p2',
      location: 'field',
      zone: 0,
      slot: 'creature',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: 1,
      enteredThisTurn: false,
    };
    probe.protections.push({ instanceId: 'prot-c' });
    const view = viewFor(deps, probe, 'p1');
    expect(view.players.p2!.zones[0]!.creature?.protected).toBe(true);
  });
});
