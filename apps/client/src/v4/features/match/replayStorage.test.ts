import type { PlayerView } from '@card-wars/protocol';
import { describe, expect, it } from 'vitest';
import { captureReplayFrame } from './replayStorage';

describe('captureReplayFrame', () => {
  it('captures public board state and strips private hand contents', () => {
    const mockView = {
      status: 'running',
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
      turn: 3,
      round: 2,
      activePlayers: ['p1'],
      activePlayer: 'p1',
      order: ['p1', 'p2'],
      me: 'p1',
      players: {
        p1: {
          nickname: 'Финн',
          heroId: 'hero-1',
          lives: 21,
          maxLives: 25,
          actions: 2,
          handCount: 4,
          deckCount: 32,
          discard: [
            { instanceId: 'd1', cardId: 'a' },
            { instanceId: 'd2', cardId: 'b' },
            { instanceId: 'd3', cardId: 'c' },
          ],
          burnTokens: 0,
          connected: true,
          eliminated: false,
          battleReady: false,
          mulliganDecision: null,
          companion: null,
          lands: [
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'blue', frozen: true, flipped: false, iceTokens: 1 },
          ],
          zones: [
            {
              creature: {
                instanceId: 'c1',
                cardId: 'corn-knight',
                effAttack: 4,
                effDefense: 6,
                damage: 2,
                flipped: true,
                shield: 1,
                bonusAttack: 0,
                bonusDefense: 0,
                burnTokens: 0,
              },
              building: {
                instanceId: 'b1',
                cardId: 'corn-silo',
                flipped: false,
              },
            },
            { creature: null, building: null },
          ],
        },
        p2: {
          nickname: 'Джейк',
          heroId: 'hero-2',
          lives: 25,
          maxLives: 25,
          actions: 0,
          handCount: 5,
          deckCount: 35,
          discard: [],
          burnTokens: 0,
          connected: true,
          eliminated: false,
          battleReady: false,
          mulliganDecision: null,
          companion: null,
          lands: [
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
          ],
          zones: [{ creature: null, building: null }],
        },
      },
      myHand: [{ instanceId: 'secret-1', cardId: 'secret-card' }],
      playableFreeIds: ['secret-1'],
      castSpells: [],
      revealed: {},
      pending: null,
      winners: null,
      finishReason: null,
      journal: ['Старт матча', 'Финн сыграл Кукурузный рыцарь'],
    } as unknown as PlayerView;

    const frame = captureReplayFrame(mockView);
    expect(frame.turn).toBe(3);
    expect(frame.round).toBe(2);
    expect(frame.phase).toBe('main');
    expect(frame.lastLog).toBe('Финн сыграл Кукурузный рыцарь');
    expect(frame.players[0]?.zones[0]?.creature).toEqual({
      cardId: 'corn-knight',
      attack: 4,
      defense: 6,
      damage: 2,
      flipped: true,
      shield: 1,
    });
    expect(frame.players[0]?.zones[0]?.buildingCardId).toBe('corn-silo');
    expect(frame.players[0]?.zones[1]?.frozen).toBe(true);
    expect(JSON.stringify(frame)).not.toContain('secret-card');
  });
});
