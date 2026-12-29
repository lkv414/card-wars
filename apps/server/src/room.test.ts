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
  rawSent: string[] = [];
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
    this.rawSent.push(data);
    try {
      this.sent.push(JSON.parse(data) as ServerMessage);
    } catch {
      // non-JSON frame such as 'pong'
    }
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

async function joinPlayer(
  room: Room,
  ctx: ReturnType<typeof createMockCtx>['ctx'],
  nickname: string,
  code = '1234',
  create = false,
) {
  const ws = new MockWebSocket();
  ctx.acceptWebSocket(ws);
  await room.webSocketMessage(
    ws as unknown as WebSocket,
    JSON.stringify({ t: 'join', code, protocolVersion: PROTOCOL_VERSION, nickname, create }),
  );
  return ws;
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
    const ws1 = await joinPlayer(room, ctx, 'Finn', '1234', true);
    const joined = ws1.lastOf('joined');
    if (!joined) throw new Error('ws1.sent=' + JSON.stringify(ws1.sent));
    expect(joined).toBeDefined();
    expect(joined!.you.playerId).toBe('p1');

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }),
    );
    const botId = ws1.lastOf('lobby')!.room.slots.find((s) => s !== null && s.isBot)!.id;
    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({
        t: 'lobby_command',
        command: { type: 'set_bot_difficulty', player: botId, difficulty: 'novice' },
      }),
    );
    expect(
      ws1.lastOf('lobby')!.room.slots.find((s) => s?.id === botId)?.botDifficulty,
    ).toBe('novice');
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
    expect(snap!.view.status).toBe('running');
    expect(snap!.view.players.p1!.freeDrawsRemaining).toBe(1);
    expect(snap!.view.players.p1!.canMulligan).toBe(true);
    const handBeforeDraw = snap!.view.myHand.length;

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'command', command: { type: 'draw_free', player: 'p1' } }),
    );
    const afterDraw = ws1.lastOf('snapshot')!;
    expect(afterDraw.view.myHand.length).toBe(handBeforeDraw + 1);
    expect(afterDraw.view.players.p1!.freeDrawsRemaining).toBe(0);
    expect(afterDraw.view.players.p1!.actions).toBe(2);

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

  it('allows joining an active match as a read-only spectator with scrubbed hidden info', async () => {
    const { ctx } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Finn', '9999', true);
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

    const specWs = await joinPlayer(room, ctx, 'Viewer', '9999', false);
    expect(specWs.lastOf('joined')?.you.spectator).toBe(true);
    const specSnap = specWs.lastOf('snapshot');
    expect(specSnap?.view.isSpectator).toBe(true);
    expect(specSnap?.view.myHand).toEqual([]);
    expect(specSnap?.view.playableFreeIds).toEqual([]);

    await room.webSocketMessage(
      specWs as unknown as WebSocket,
      JSON.stringify({ t: 'command', command: { type: 'go_battle', player: 'p1' } }),
    );
    expect(specWs.lastOf('error')?.code).toBe('forbidden_command');

    // Closing spectator socket must not pause or affect the match.
    await room.webSocketClose(specWs as unknown as WebSocket);
    expect(ws1.lastOf('snapshot')?.view.status).toBe('running');
  });

  it('protects against superseded tab close and pauses solo-vs-bot without forfeit deadline', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Jake', '5678', true);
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

  it('rejects client-sent time_expired and answers heartbeat ping with pong', async () => {
    const { ctx } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Finn', '2222', true);
    const ws2 = await joinPlayer(room, ctx, 'Jake', '2222');

    await room.webSocketMessage(ws1 as unknown as WebSocket, 'ping');
    expect(ws1.rawSent).toContain('pong');

    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p1' } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p2' } }));

    await room.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'command', command: { type: 'time_expired', player: 'p1' } }),
    );
    const err = ws1.lastOf('error');
    expect(err).toBeDefined();
    expect(ws1.lastOf('snapshot')!.view.activePlayer).toBe('p1');
  });

  it('allows hurrying inactive pending owner in 1v1 without forwarding turn into battle', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Finn', '3333', true);
    const ws2 = await joinPlayer(room, ctx, 'Jake', '3333');

    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p1' } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p2' } }));

    // Inject a pending choice waiting on inactive p2 while p1 is active
    const match = store.get('match') as Record<string, unknown>;
    store.set('match', {
      ...match,
      pending: {
        player: 'p2',
        ask: { kind: 'optional' },
        current: { player: 'p1', instanceId: null, cardId: null, abilityIndex: 0 },
        queue: [],
      },
    });
    // Force reload on next room access by re-instantiating Room over the same ctx/store
    const room2 = new Room(ctx as never, {} as never);

    vi.useFakeTimers();
    try {
      await room2.webSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ t: 'hurry', player: 'p1', target: 'p2' }),
      );
      const timerMsg = ws1.lastOf('timer');
      expect(timerMsg?.timer.timers.some((t) => t.player === 'p2' && t.running)).toBe(true);

      // Advance past 90s so pendingTimer expires
      vi.advanceTimersByTime(100_000);
      await room2.alarm();

      const snap = ws1.lastOf('snapshot')!;
      expect(snap.view.pending).toBeNull();
      expect(snap.view.activePlayer).toBe('p1');
      expect(snap.view.turn).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('delivers non-empty journalDelta after exceeding 500 journal lines', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Finn', '4444', true);
    const ws2 = await joinPlayer(room, ctx, 'Jake', '4444');
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p1' } }));
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: 'p2' } }));

    // Fill journal to 500 lines and journalSeq = 500
    const meta = store.get('meta') as { journalSeq: number };
    meta.journalSeq = 500;
    store.set('meta', meta);
    store.set('journal', Array.from({ length: 500 }, (_, i) => `old-${i}`));

    const room2 = new Room(ctx as never, {} as never);
    const prevCount = ws1.sent.length;
    await room2.webSocketMessage(
      ws1 as unknown as WebSocket,
      JSON.stringify({ t: 'command', command: { type: 'go_battle', player: 'p1' } }),
    );
    const newSnapshots = ws1.sent.slice(prevCount).filter((m): m is Extract<ServerMessage, { t: 'snapshot' }> => m.t === 'snapshot');
    expect(newSnapshots.length).toBe(1);
    expect(newSnapshots[0]!.journalSeq).toBeGreaterThan(500);
    expect(newSnapshots[0]!.journalDelta).toBeDefined();
    expect(newSnapshots[0]!.journalDelta!.length).toBe(newSnapshots[0]!.journalSeq! - 500);
  });

  it('resumes FFA match when live players are connected even if eliminated player left', async () => {
    const { ctx } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'P1', '7777', true);
    const ws2 = await joinPlayer(room, ctx, 'P2', '7777');
    const ws3 = await joinPlayer(room, ctx, 'P3', '7777');
    const token3 = ws3.lastOf('joined')!.you.token;

    for (const ws of [ws1, ws2, ws3]) {
      await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }));
    }
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }));
    for (const [idx, ws] of [ws1, ws2, ws3].entries()) {
      await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'keep_hand', player: `p${idx + 1}` } }));
    }

    // P2 surrenders (eliminated) and disconnects -> match must stay unpaused
    await room.webSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'surrender', player: 'p2' } }));
    await room.webSocketClose(ws2 as unknown as WebSocket);
    expect(ws1.lastOf('snapshot')!.timer?.paused).toBe(false);

    // P3 disconnects -> paused, then P3 reconnects -> immediately unpaused despite P2 offline
    await room.webSocketClose(ws3 as unknown as WebSocket);
    expect(ws1.lastOf('snapshot')!.timer?.paused).toBe(true);

    const ws3b = new MockWebSocket();
    ctx.acceptWebSocket(ws3b);
    await room.webSocketMessage(
      ws3b as unknown as WebSocket,
      JSON.stringify({ t: 'join', code: '7777', protocolVersion: PROTOCOL_VERSION, nickname: 'P3', token: token3 }),
    );
    expect(ws1.lastOf('snapshot')!.timer?.paused).toBe(false);
  });

  it('cleans up bot-only lobby on expiry and rejects rematch when already in lobby', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Host', '8888', true);

    // Rematch in lobby must fail
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'rematch' } }));
    expect(ws1.lastOf('error')?.message).toContain('после завершения');

    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }));

    vi.useFakeTimers();
    try {
      ws1.close();
      await room.webSocketClose(ws1 as unknown as WebSocket);
      vi.advanceTimersByTime(70_000);
      await room.alarm();
      expect(store.size).toBe(0);

      const wsNew = await joinPlayer(room, ctx, 'NewHost', '8888', true);
      expect(wsNew.lastOf('joined')?.you.playerId).toBe('p1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not broadcast events to unauthenticated sockets and closes them on room expiry', async () => {
    const { ctx, store } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const ws1 = await joinPlayer(room, ctx, 'Host', '9999', true);
    const ws2 = await joinPlayer(room, ctx, 'Guest', '9999');
    const lurker = new MockWebSocket();
    ctx.acceptWebSocket(lurker);

    for (const ws of [ws1, ws2]) {
      await room.webSocketMessage(
        ws as unknown as WebSocket,
        JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }),
      );
    }
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'command', command: { type: 'draw_free', player: 'p1' } }));
    await room.webSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ t: 'emote', emote: 'gg' }));

    expect(ws2.lastOf('events')).toBeDefined();
    expect(lurker.lastOf('events')).toBeUndefined();
    expect(lurker.lastOf('timer')).toBeUndefined();
    expect(lurker.lastOf('emote')).toBeUndefined();

    vi.useFakeTimers();
    try {
      ws1.close();
      ws2.close();
      await room.webSocketClose(ws1 as unknown as WebSocket);
      await room.webSocketClose(ws2 as unknown as WebSocket);
      vi.advanceTimersByTime(61_000);
      await room.alarm(); // reconnect deadline expires -> match finished, schedules finishedCleanupAt (+10m)
      vi.advanceTimersByTime(11 * 60_000);
      await room.alarm(); // finished room TTL expires -> deleteAll + close all sockets
      expect(store.size).toBe(0);
      expect(lurker.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-builds counter deck for bot on add_bot, refreshes on human set_deck, and respects manual set_bot_deck', async () => {
    const { ctx } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const host = await joinPlayer(room, ctx, 'Host', '7777', true);

    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }),
    );
    const lobby1 = host.lastOf('lobby')!.room;
    const bot1 = lobby1.slots.find((s) => s?.isBot);
    expect(bot1?.deck).toBeDefined();
    expect(bot1!.deck!.cards.length).toBe(40);
    const initialBotKey = `${bot1!.deck!.heroId}|${bot1!.deck!.lands.join(',')}|${bot1!.deck!.cards.join(',')}`;

    // Human switches deck -> auto-bot adapts.
    const altPreset = deckPresets[Math.min(1, deckPresets.length - 1)]!;
    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({
        t: 'lobby_command',
        command: {
          type: 'set_deck',
          deck: { heroId: altPreset.heroId, lands: altPreset.lands, cards: altPreset.deck },
        },
      }),
    );
    const lobby2 = host.lastOf('lobby')!.room;
    const bot2 = lobby2.slots.find((s) => s?.isBot);
    expect(bot2?.deck?.cards.length).toBe(40);
    const afterChangeKey = `${bot2!.deck!.heroId}|${bot2!.deck!.lands.join(',')}|${bot2!.deck!.cards.join(',')}`;
    expect(afterChangeKey).not.toBe(initialBotKey);

    // Host manually assigns a deck to the bot -> subsequent human set_deck must preserve it.
    const manualPreset = deckPresets[0]!;
    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({
        t: 'lobby_command',
        command: {
          type: 'set_bot_deck',
          player: bot2!.id,
          deck: { heroId: manualPreset.heroId, lands: manualPreset.lands, cards: manualPreset.deck },
        },
      }),
    );
    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({
        t: 'lobby_command',
        command: {
          type: 'set_deck',
          deck: { heroId: manualPreset.heroId, lands: manualPreset.lands, cards: manualPreset.deck },
        },
      }),
    );
    const lobby3 = host.lastOf('lobby')!.room;
    const bot3 = lobby3.slots.find((s) => s?.isBot);
    expect(bot3?.deck?.heroId).toBe(manualPreset.heroId);
    expect(bot3?.deck?.cards).toEqual(manualPreset.deck);
  });

  it('propagates set_lethal_rule lobby toggle into lobby view and started match view', async () => {
    const { ctx } = createMockCtx();
    const room = new Room(ctx as never, {} as never);
    const host = await joinPlayer(room, ctx, 'Host', '4321', true);
    expect(host.lastOf('lobby')!.room.lethalExceedsDefense).toBe(false);

    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'set_lethal_rule', lethalExceedsDefense: true } }),
    );
    expect(host.lastOf('lobby')!.room.lethalExceedsDefense).toBe(true);

    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'add_bot' } }),
    );
    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'ready', ready: true } }),
    );
    await room.webSocketMessage(
      host as unknown as WebSocket,
      JSON.stringify({ t: 'lobby_command', command: { type: 'start' } }),
    );

    const snap = host.lastOf('snapshot');
    expect(snap).toBeDefined();
    expect(snap!.view.lethalExceedsDefense).toBe(true);
  });
});
