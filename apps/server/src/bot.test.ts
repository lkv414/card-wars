import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, type Command, type MatchState } from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { catalog, deckPresets } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import {
  decideBotCandidates,
  decideBotCommand,
  isBeneficialAbility,
  opponentZoneForView,
} from './bot';
import { config } from './config';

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
            ...baseView.players.p1!.zones.slice(1),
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
        cardId: 'miss-vampiya-42fcb3d',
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
