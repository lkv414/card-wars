import { describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type ServerMessage } from '@card-wars/protocol';
import { deckPresets } from '@card-wars/content';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { Room } from './room';

class MockWebSocket {
  readyState = 1; // WebSocket.OPEN
  sent: ServerMessage[] = [];
  closed = false;
  tags: string[] = [];
  private attachment: unknown = null;

  serializeAttachment(v: unknown) {
    this.attachment = v;
  }
  deserializeAttachment() {
    return this.attachment;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  lastOf<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }> | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      if (this.sent[i]!.t === t) return this.sent[i] as Extract<ServerMessage, { t: T }>;
    }
    return undefined;
  }
}

function createMockCtx(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const sockets: Array<{ ws: MockWebSocket; tags: string[] }> = [];
  let alarmAt: number | null = null;

  const storage = {
    get: async <T,>(key: string): Promise<T | undefined> => store.get(key) as T | undefined,
    put: async (keyOrMap: string | Record<string, unknown>, val?: unknown) => {
      if (typeof keyOrMap === 'string') store.set(keyOrMap, val);
      else {
        for (const [k, v] of Object.entries(keyOrMap)) store.set(k, v);
      }
    },
    delete: async (key: string) => store.delete(key),
    deleteAll: async () => store.clear(),
    getAlarm: async () => alarmAt,
    setAlarm: async (ts: number) => {
      alarmAt = ts;
    },
    deleteAlarm: async () => {
      alarmAt = null;
    },
  };

  const ctx = {
    id: { name: '1234' },
    storage,
    acceptWebSocket: (ws: MockWebSocket, tags: string[] = []) => {
      ws.tags = tags;
      sockets.push({ ws, tags });
    },
    getWebSockets: (tag?: string) =>
      sockets
        .filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag)))
        .map((s) => s.ws as unknown as WebSocket),
  };

  return { ctx, store, sockets, getAlarm: () => alarmAt };
}

describe('Room Durable Object', () => {
  it('migrates v1 monolithic room storage to split v2 keys on first load', async () => {
    const legacy = {
      version: 1,
      phase: 'lobby',
      hostId: 'p1',
      sessions: [],
      nextPlayerNum: 1,
      nextBotNum: 1,
      mode: { kind: 'ffa' },
      hidden: false,
      anyLand: false,
      simplifiedDiscard: false,
      match: null,
      journal: ['line1'],
      timers: {},
      paused: false,
      reconnectDeadlineMs: null,
      botActionAt: null,
      lobbyCleanupAt: null,
    };
    const { ctx, store } = createMockCtx({ room: legacy });
    const room = new Room(ctx as never, {} as never);

    await room.alarm();

    expect(store.has('room')).toBe(false);
    expect((store.get('meta') as { version: number; journalSeq: number }).version).toBe(2);
    expect((store.get('meta') as { journalSeq: number }).journalSeq).toBe(1);
    expect(store.get('journal')).toEqual(['line1']);
  });

  it('handles join, add_bot, set_bot_deck, start, emote, surrender, and rematch', async () => {
    const { ctx, sockets } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = new MockWebSocket();
    ctx.acceptWebSocket(ws1);

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'join', code: '1234', protocolVersion: PROTOCOL_VERSION, nickname: 'Finn', create: true }),
    );
    const joined = ws1.lastOf('joined');
    if (!joined) throw new Error('ws1.sent=' + JSON.stringify(ws1.sent));
    expect(joined).toBeDefined();
    expect(joined!.you.playerId).toBe('p1');

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }),
    );
    const botId = ws1.lastOf('lobby')!.room.slots.find((s) => s !== null && s.isBot)!.id;
    const preset = deckPresets[1] ?? deckPresets[0]!;
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({
        t: 'lobby_command',
        command: {
          type: 'set_bot_deck',
          player: botId,
          deck: { heroId: preset.heroId, lands: preset.lands, cards: preset.deck },
        },
      }),
    );
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }),
    );
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }),
    );

    const snap = ws1.lastOf('snapshot');
    expect(snap).toBeDefined();
    expect(snap!.view.status).toBe('mulligan');

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'emote', kind: 'dice' }),
    );
    const emoteMsg = ws1.lastOf('emote');
    expect(emoteMsg).toBeDefined();
    expect(emoteMsg!.kind).toBe('dice');
    expect(emoteMsg!.value).toBeGreaterThanOrEqual(1);
    expect(emoteMsg!.value).toBeLessThanOrEqual(6);

    vi.useFakeTimers();
    try {
      await room.webSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p1' } }),
      );
      vi.advanceTimersByTime(5_000);
      await room.alarm();
      expect(ws1.lastOf('snapshot')!.view.status).toBe('running');

      await room.webSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ t: 'command', command: { type: 'surrender', player: 'p1' } }),
      );
      expect(ws1.lastOf('snapshot')!.view.status).toBe('finished');

      vi.advanceTimersByTime(2_000);
      await room.webSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ t: 'lobby_command', command: { type: 'rematch' } }),
      );
    } finally {
      vi.useRealTimers();
    }
    const lobbyAfter = ws1.lastOf('lobby');
    expect(lobbyAfter).toBeDefined();
    expect(lobbyAfter!.room.slots.some((s) => s !== null && s.id === 'p1' && !s.ready)).toBe(true);
    expect(sockets.length).toBe(1);
  });

  it('protects against superseded tab close and pauses solo-vs-bot without forfeit deadline', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = new MockWebSocket();
    ctx.acceptWebSocket(ws1);

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'join', code: '5678', protocolVersion: PROTOCOL_VERSION, nickname: 'Jake', create: true }),
    );
    const token = ws1.lastOf('joined')!.you.token;

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }),
    );
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }),
    );
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }),
    );

    const ws2 = new MockWebSocket();
    ctx.acceptWebSocket(ws2);
    await room.webSocketMessage(
      ws2 as unknown as WebSocket,
      JSON.stringify({ t: 'join', code: '5678', protocolVersion: PROTOCOL_VERSION, nickname: 'Jake', token }),
    );

    await room.webSocketClose(ws1 as unknown as WebSocket);
    let meta = store.get('meta') as { paused: boolean; reconnectDeadlineMs: number | null };
    expect(meta.paused).toBe(false);

    await room.webSocketClose(ws2 as unknown as WebSocket);
    meta = store.get('meta') as { paused: boolean; reconnectDeadlineMs: number | null };
    expect(meta.paused).toBe(true);
    expect(meta.reconnectDeadlineMs).toBeNull();
  });
});
