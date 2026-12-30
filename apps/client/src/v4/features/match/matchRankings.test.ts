import { describe, expect, it } from 'vitest';
import type { PlayerPublicView, PlayerView } from '@card-wars/protocol';
import { computeMatchRankings } from './MatchFinishOverlayV4';

function makePlayer(id: string, nickname: string, eliminated: boolean, lives: number, teamId: string | null = null): PlayerPublicView {
  return {
    id,
    nickname,
    heroId: 'billy-eebb206',
    lives,
    maxLives: 25,
    actions: 0,
    burnTokens: 0,
    connected: true,
    lands: [],
    zones: [],
    deckCount: 10,
    handCount: 0,
    discard: [],
    companion: null,
    surrendered: false,
    eliminated,
    teamId,
    battleReady: false,
    mulliganDecision: null,
    canMulligan: false,
    freeDrawsRemaining: 0,
    heroAbilityUsesThisTurn: 0,
    heroOncePerGameUsed: false,
  };
}

function makeView(overrides: Partial<PlayerView>): PlayerView {
  return {
    status: 'finished',
    phase: 'main',
    mode: 'ffa',
    teamVariant: null,
    anyLand: false,
    simplifiedDiscard: false,
    lethalExceedsDefense: false,
    firstRoundRestricted: false,
    canAttackThisTurn: true,
    combatForecast: [],
    teams: null,
    turn: 12,
    round: 4,
    activePlayers: [],
    activePlayer: 'p1',
    order: ['p1', 'p2', 'p3', 'p4'],
    me: 'p2',
    players: {
      p1: makePlayer('p1', 'Алиса', true, 0),
      p2: makePlayer('p2', 'Боб', true, 0),
      p3: makePlayer('p3', 'Чарли', false, 11),
      p4: makePlayer('p4', 'Дина', true, 0),
    },
    myHand: [],
    playableFreeIds: [],
    castSpells: [],
    revealed: {},
    myPeek: [],
    pending: null,
    eliminationOrder: ['p4', 'p1', 'p2'],
    winners: ['p3'],
    finishReason: 'elimination',
    journal: [],
    myWord: null,
    ...overrides,
  };
}

describe('computeMatchRankings', () => {
  it('ranks 4-player FFA from winner (1st) through last eliminated (2nd) to first eliminated (4th)', () => {
    const view = makeView({});
    const rankings = computeMatchRankings(view);
    expect(rankings.map((r) => ({ id: r.playerId, place: r.place, isWinner: r.isWinner, isMe: r.isMe }))).toEqual([
      { id: 'p3', place: 1, isWinner: true, isMe: false },
      { id: 'p2', place: 2, isWinner: false, isMe: true },
      { id: 'p1', place: 3, isWinner: false, isMe: false },
      { id: 'p4', place: 4, isWinner: false, isMe: false },
    ]);
  });

  it('assigns shared 1st and 2nd place in 2v2 teams mode', () => {
    const view = makeView({
      mode: 'teams',
      winners: ['p1', 'p3'],
      eliminationOrder: ['p2', 'p4'],
      players: {
        p1: makePlayer('p1', 'Алиса', false, 15, 't1'),
        p2: makePlayer('p2', 'Боб', true, 0, 't2'),
        p3: makePlayer('p3', 'Чарли', false, 15, 't1'),
        p4: makePlayer('p4', 'Дина', true, 0, 't2'),
      },
    });
    const rankings = computeMatchRankings(view);
    expect(rankings.map((r) => ({ id: r.playerId, place: r.place }))).toEqual([
      { id: 'p1', place: 1 },
      { id: 'p3', place: 1 },
      { id: 'p4', place: 2 },
      { id: 'p2', place: 2 },
    ]);
  });
});
