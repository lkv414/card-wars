import { describe, expect, it } from 'vitest';
import {
  ClientCommandSchema,
  ClientMessageSchema,
  CommandSchema,
  GameEventWireSchema,
  PlayerViewSchema,
  PROTOCOL_VERSION,
  ServerMessageSchema,
} from './index';

describe('protocol schemas', () => {
  it('разбирает корректные команды', () => {
    const cmd = CommandSchema.parse({
      type: 'play_card',
      player: 'p1',
      instanceId: 'p1#0',
      zone: 2,
      unfreezeWith: 'p1#1',
    });
    expect(cmd.type).toBe('play_card');

    const unfreezeField = CommandSchema.parse({
      type: 'discard_from_field',
      player: 'p1',
      instanceId: 'p1#2',
      unfreezeZone: 1,
    });
    expect(unfreezeField.type).toBe('discard_from_field');
    if (unfreezeField.type === 'discard_from_field') {
      expect(unfreezeField.unfreezeZone).toBe(1);
    }
  });

  it('отклоняет неизвестные команды', () => {
    expect(
      CommandSchema.safeParse({ type: 'hack', player: 'p1' }).success,
    ).toBe(false);
    // disconnect_loss — серверная команда, из сети приходить не может
    expect(
      CommandSchema.safeParse({ type: 'disconnect_loss', player: 'p1' }).success,
    ).toBe(false);
    // time_expired — серверный переход по таймеру, клиент не может отправлять его по WS
    expect(
      ClientCommandSchema.safeParse({ type: 'time_expired', player: 'p1' }).success,
    ).toBe(false);
    expect(
      ClientMessageSchema.safeParse({
        t: 'command',
        command: { type: 'time_expired', player: 'p1' },
      }).success,
    ).toBe(false);
    expect(
      ClientMessageSchema.safeParse({
        t: 'command',
        command: { type: 'disconnect_loss', player: 'p1' },
      }).success,
    ).toBe(false);
    // строгая схема событий отклоняет лишние/скрытые поля
    expect(
      GameEventWireSchema.safeParse({
        type: 'card_drawn',
        player: 'p1',
        count: 1,
        cardIds: ['secret-card'],
      }).success,
    ).toBe(false);
  });

  it('разбирает join и отклоняет пустой ник', () => {
    expect(
      ClientMessageSchema.safeParse({
        t: 'join',
        code: '1234',
        nickname: 'Финн',
        protocolVersion: PROTOCOL_VERSION,
      }).success,
    ).toBe(true);
    expect(
      ClientMessageSchema.safeParse({
        t: 'join',
        code: '1234',
        nickname: '',
        protocolVersion: PROTOCOL_VERSION,
      }).success,
    ).toBe(false);
  });

  it('разбирает серверный снапшот и события', () => {
    const view = PlayerViewSchema.parse({
      status: 'running',
      phase: 'main',
      mode: 'ffa',
      teamVariant: null,
      teams: null,
      turn: 1,
      round: 1,
      activePlayers: ['p1'],
      activePlayer: 'p1',
      order: ['p1', 'p2'],
      me: 'p1',
      players: {},
      myHand: [],
      castSpells: [],
      revealed: {},
      pending: null,
      winners: null,
      finishReason: null,
      journal: [],
    });
    expect(view.me).toBe('p1');

    const lobby = ClientMessageSchema.safeParse({
      t: 'lobby_command',
      command: { type: 'set_mode', mode: { kind: 'teams', variant: 'wall' } },
    });
    expect(lobby.success).toBe(true);
    const msg = ServerMessageSchema.safeParse({
      t: 'events',
      events: [{ type: 'turn_started', player: 'p1', turn: 1, round: 1 }],
    });
    expect(msg.success).toBe(true);
  });
});
