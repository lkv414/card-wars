import type { GameEvent } from '@card-wars/protocol';
import { describe, expect, it } from 'vitest';
import { computeMatchSummaryStats } from './matchSummaryStats';

function startEvent(): GameEvent {
  return {
    type: 'match_started',
    players: [
      { id: 'p1', nickname: 'A', heroId: 'h1' },
      { id: 'p2', nickname: 'B', heroId: 'h2' },
    ],
    firstPlayer: 'p1',
    mode: 'ffa',
    teamVariant: null,
    teams: null,
  };
}

describe('computeMatchSummaryStats', () => {
  it('counts cards played, spells, floops, hero damage, destroys, and MVP card', () => {
    const events: GameEvent[] = [
      startEvent(),
      { type: 'card_played', player: 'p1', instanceId: 'i1', cardId: 'card-a', zone: 0, slot: 'creature', replacedInstanceId: null },
      { type: 'floop_used', player: 'p1', instanceId: 'i1', cardId: 'card-a', paidActions: 0 },
      { type: 'spell_cast', player: 'p1', instanceId: 'i2', cardId: 'spell-x' },
      { type: 'companion_played', player: 'p1', instanceId: 'i3', cardId: 'comp-y', replacedInstanceId: null },
      { type: 'damage_dealt', sourceInstanceId: 'i1', targetInstanceId: null, targetPlayer: 'p2', amount: 5, absorbedByShield: 0, toTarget: 5 },
      { type: 'damage_dealt', sourceInstanceId: 'i9', targetInstanceId: null, targetPlayer: 'p1', amount: 4, absorbedByShield: 0, toTarget: 4 },
      { type: 'creature_destroyed', instanceId: 'i8', cardId: 'enemy-1' },
      { type: 'creature_destroyed', instanceId: 'i1', cardId: 'card-a' },
    ];

    expect(computeMatchSummaryStats(events, 'p1')).toEqual({
      myCardsPlayed: 3,
      mySpellsCast: 1,
      myFloops: 1,
      enemyHeroDamage: 5,
      creaturesDestroyed: 2,
      mvpCardId: 'card-a',
      mvpCardUses: 2,
    });
  });

  it('ignores events prior to the latest match_started on rematch', () => {
    const events: GameEvent[] = [
      startEvent(),
      { type: 'spell_cast', player: 'p1', instanceId: 'old', cardId: 'old-spell' },
      { type: 'damage_dealt', sourceInstanceId: null, targetInstanceId: null, targetPlayer: 'p2', amount: 12, absorbedByShield: 0, toTarget: 12 },
      { type: 'creature_destroyed', instanceId: 'old-c', cardId: 'c' },
      startEvent(),
      { type: 'card_played', player: 'p1', instanceId: 'new-1', cardId: 'fresh-card', zone: 1, slot: 'creature', replacedInstanceId: null },
    ];

    expect(computeMatchSummaryStats(events, 'p1')).toEqual({
      myCardsPlayed: 1,
      mySpellsCast: 0,
      myFloops: 0,
      enemyHeroDamage: 0,
      creaturesDestroyed: 0,
      mvpCardId: 'fresh-card',
      mvpCardUses: 1,
    });
  });
});
