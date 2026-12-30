import { DurableObject } from 'cloudflare:workers';
import {
  applyCommand,
  createMatch,
  type Command as DomainCommand,
  type GameEvent,
  type MatchState,
} from '@card-wars/domain';
import { journalLines, viewFor } from '@card-wars/application';
import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  SandboxClientMessageSchema,
  type BotDifficulty,
  type LobbyCommand,
  type LobbyMode,
  type LobbyView,
  type SandboxLayout,
  type TimerInfo,
} from '@card-wars/protocol';
import {
  SANDBOX_MECHANICS_META,
  buildSandboxMatch,
  passTurnBackToP1,
  triggerSandboxMechanic,
} from './sandbox';
import { catalog, deckPresets } from '@card-wars/content';
import { CONFIG as config } from '@card-wars/protocol';
import {
  advance,
  deadlineMs,
  expired,
  hurry as hurryTimer,
  pause as pauseTimer,
  resume as resumeTimer,
  stoppedTimer,
  type TurnTimerState,
} from './timer';
import { chooseBotCandidatesForDifficulty, decideBotCandidates } from './bot';
import { presetDeck, validateDeck, type DeckSetup } from './deck';
import { buildBotDeckForDifficulty } from './bot-deck-builder';

// Room Durable Object: one instance per room code (docs/TECH.md «Сервер»).
// Lobby (docs/NETWORK.md «Комнаты и лобби») → match → results. Everything lives
// in storage; hibernation-safe through alarms (timers, bots, reconnect waits).

type RoomPhase = 'lobby' | 'match' | 'finished';

interface Session {
  playerId: string;
  nickname: string;
  token: string;
  connected: boolean;
  isBot: boolean;
  botDeckManual?: boolean;
  botDifficulty?: BotDifficulty;
  seat: number;
  ready: boolean;
  deck: DeckSetup | null;
  disconnectedAt: number | null;
}

interface RoomState {
  /** Bumped when the persisted shape changes; incompatible rooms start fresh. */
  version: number;
  phase: RoomPhase;
  hostId: string | null;
  sessions: Session[];
  nextPlayerNum: number;
  nextBotNum: number;
  botDeckNonce?: number;
  mode: LobbyMode;
  hidden: boolean;
  anyLand: boolean;
  simplifiedDiscard?: boolean;
  lethalExceedsDefense?: boolean;
  match: MatchState | null;
  journal: string[];
  journalSeq: number;
  /** Turn timers of the current active players (one in FFA, two in 2v2). */
  timers: Record<string, TurnTimerState>;
  /** Separate timer slot when a pending choice awaits a player (may be inactive). */
  pendingTimer: { player: string; timer: TurnTimerState } | null;
  paused: boolean;
  reconnectDeadlineMs: number | null;
  botActionAt: number | null;
  botRetryCount: number;
  lobbyCleanupAt: number | null;
  soloCleanupAt: number | null;
  finishedCleanupAt: number | null;
  finishedHardCleanupAt: number | null;
}

interface RoomMeta {
  version: number;
  phase: RoomPhase;
  hostId: string | null;
  nextPlayerNum: number;
  nextBotNum: number;
  botDeckNonce?: number;
  mode: LobbyMode;
  hidden: boolean;
  anyLand: boolean;
  simplifiedDiscard?: boolean;
  lethalExceedsDefense?: boolean;
  journalSeq: number;
  timers: Record<string, TurnTimerState>;
  pendingTimer?: { player: string; timer: TurnTimerState } | null;
  paused: boolean;
  reconnectDeadlineMs: number | null;
  botActionAt: number | null;
  botRetryCount?: number;
  lobbyCleanupAt: number | null;
  soloCleanupAt?: number | null;
  finishedCleanupAt: number | null;
  finishedHardCleanupAt?: number | null;
}

interface WsAttachment {
  playerId: string;
  token: string;
  sandbox?: boolean;
  spectator?: boolean;
}

const domainDeps = { config, catalog };
const BOT_ACTION_DELAY_MS = 900;
const BOT_MAX_RETRIES = 5;
const FINISHED_TTL_MS = 10 * 60 * 1000;
const FINISHED_HARD_TTL_MS = 30 * 60 * 1000;
const SOLO_ABANDON_TTL_MS = 30 * 60 * 1000;
const MAX_WS_MESSAGE_BYTES = 16_384;
const WS_RATE_CAPACITY = 25;
const WS_RATE_REFILL_PER_MS = 25 / 1000;
const TOMATO_COOLDOWN_MS = 250;
const EMOTE_COOLDOWN_MS = 600;
const MAX_UNAUTH_SOCKETS = 8;
const UNAUTH_JOIN_TTL_MS = 15_000;

function freshState(): RoomState {
  return {
    version: 2,
    phase: 'lobby',
    hostId: null,
    sessions: [],
    nextPlayerNum: 1,
    nextBotNum: 1,
    botDeckNonce: crypto.getRandomValues(new Uint32Array(1))[0]!,
    mode: { kind: 'ffa' },
    hidden: false,
    anyLand: false,
    simplifiedDiscard: false,
    lethalExceedsDefense: false,
    match: null,
    journal: [],
    journalSeq: 0,
    timers: {},
    pendingTimer: null,
    paused: false,
    reconnectDeadlineMs: null,
    botActionAt: null,
    botRetryCount: 0,
    lobbyCleanupAt: null,
    soloCleanupAt: null,
    finishedCleanupAt: null,
    finishedHardCleanupAt: null,
  };
}

export class Room extends DurableObject {
  private state: RoomState | null = null;
  private rateBuckets = new WeakMap<WebSocket, { tokens: number; lastMs: number; lastTomatoMs: number; lastEmoteMs: number }>();
  private opQueue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (typeof this.ctx.setWebSocketAutoResponse === 'function' && typeof WebSocketRequestResponsePair !== 'undefined') {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(fn, fn);
    this.opQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private allowWsMessage(ws: WebSocket, now: number): { allowed: boolean; bucket: { tokens: number; lastMs: number; lastTomatoMs: number; lastEmoteMs: number } } {
    let bucket = this.rateBuckets.get(ws);
    if (!bucket) {
      bucket = { tokens: WS_RATE_CAPACITY, lastMs: now, lastTomatoMs: 0, lastEmoteMs: 0 };
      this.rateBuckets.set(ws, bucket);
    }
    const elapsed = Math.max(0, now - bucket.lastMs);
    bucket.tokens = Math.min(WS_RATE_CAPACITY, bucket.tokens + elapsed * WS_RATE_REFILL_PER_MS);
    bucket.lastMs = now;
    if (bucket.tokens < 1) return { allowed: false, bucket };
    bucket.tokens -= 1;
    return { allowed: true, bucket };
  }
  private loaded = false;
  private loadPromise: Promise<RoomState> | null = null;
  private sandboxLoaded = false;
  private sandboxLayout: SandboxLayout = '1v1';
  private sandboxMatch: MatchState | null = null;
  private sandboxJournal: string[] = [];

  private async ensureSandboxLoaded(): Promise<MatchState> {
    if (!this.sandboxLoaded) {
      const [layout, match, journal] = await Promise.all([
        this.ctx.storage.get<SandboxLayout>('sandbox_layout'),
        this.ctx.storage.get<MatchState>('sandbox_match'),
        this.ctx.storage.get<string[]>('sandbox_journal'),
      ]);
      if (layout) this.sandboxLayout = layout;
      if (match) this.sandboxMatch = match;
      if (journal) this.sandboxJournal = journal;
      this.sandboxLoaded = true;
    }
    if (!this.sandboxMatch) {
      this.sandboxMatch = buildSandboxMatch(this.sandboxLayout, domainDeps);
      this.sandboxJournal = [`Стенд механик инициализирован (${this.sandboxLayout})`];
      await this.persistSandbox();
    }
    return this.sandboxMatch;
  }

  private async persistSandbox(): Promise<void> {
    await this.ctx.storage.put({
      sandbox_layout: this.sandboxLayout,
      sandbox_match: this.sandboxMatch,
      sandbox_journal: this.sandboxJournal,
    });
  }

  private async load(): Promise<RoomState> {
    if (this.loaded && this.state) return this.state;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const meta = await this.ctx.storage.get<RoomMeta>('meta');
        if (meta && meta.version === 2) {
          const [sessions, match, journal] = await Promise.all([
            this.ctx.storage.get<Session[]>('sessions'),
            this.ctx.storage.get<MatchState | null>('match'),
            this.ctx.storage.get<string[]>('journal'),
          ]);
          this.state = {
            ...meta,
            pendingTimer: meta.pendingTimer ?? null,
            botRetryCount: meta.botRetryCount ?? 0,
            soloCleanupAt: meta.soloCleanupAt ?? null,
            finishedHardCleanupAt: meta.finishedHardCleanupAt ?? null,
            sessions: sessions ?? [],
            match: match ?? null,
            journal: journal ?? [],
          };
          this.loaded = true;
        } else {
          // Migrate v1 monolithic 'room' key or start fresh
          const legacy = await this.ctx.storage.get<RoomState>('room');
          if (legacy && legacy.version === 1) {
            const now = Date.now();
            this.state = {
              ...legacy,
              version: 2,
              journalSeq: legacy.journal?.length ?? 0,
              pendingTimer: null,
              botRetryCount: 0,
              soloCleanupAt: null,
              finishedCleanupAt: legacy.phase === 'finished' ? now + FINISHED_TTL_MS : null,
              finishedHardCleanupAt: legacy.phase === 'finished' ? now + FINISHED_HARD_TTL_MS : null,
            };
            await this.ctx.storage.delete('room');
          } else {
            this.state = freshState();
          }
          this.loaded = true;
          await this.persist({ meta: true, sessions: true, match: true, journal: true });
        }
        return this.state!;
      } finally {
        this.loadPromise = null;
      }
    })();
    return this.loadPromise;
  }

  private async persist(
    parts: { meta?: boolean; sessions?: boolean; match?: boolean; journal?: boolean } = {
      meta: true,
      sessions: true,
      match: true,
      journal: true,
    },
  ): Promise<void> {
    const s = this.state!;
    const batch: Record<string, unknown> = {};
    if (parts.meta) {
      batch.meta = {
        version: s.version,
        phase: s.phase,
        hostId: s.hostId,
        nextPlayerNum: s.nextPlayerNum,
        nextBotNum: s.nextBotNum,
        botDeckNonce: s.botDeckNonce ?? 0,
        mode: s.mode,
        hidden: s.hidden,
        anyLand: s.anyLand,
        simplifiedDiscard: Boolean(s.simplifiedDiscard),
        lethalExceedsDefense: Boolean(s.lethalExceedsDefense),
        journalSeq: s.journalSeq,
        timers: s.timers,
        pendingTimer: s.pendingTimer,
        paused: s.paused,
        reconnectDeadlineMs: s.reconnectDeadlineMs,
        botActionAt: s.botActionAt,
        botRetryCount: s.botRetryCount,
        lobbyCleanupAt: s.lobbyCleanupAt,
        soloCleanupAt: s.soloCleanupAt,
        finishedCleanupAt: s.finishedCleanupAt,
        finishedHardCleanupAt: s.finishedHardCleanupAt,
      } satisfies RoomMeta;
    }
    if (parts.sessions) batch.sessions = s.sessions;
    if (parts.match) batch.match = s.match;
    if (parts.journal) batch.journal = s.journal;
    if (Object.keys(batch).length > 0) {
      try {
        await this.ctx.storage.put(batch);
      } catch (error) {
        // Prevent in-memory cache from diverging from SQLite on write failure.
        this.loaded = false;
        this.state = null;
        throw error;
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/ws-sandbox') {
      if (reqUrl.hostname !== '127.0.0.1' && reqUrl.hostname !== 'localhost') {
        return new Response('Not found', { status: 404 });
      }
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ playerId: 'p1', token: 'sandbox', sandbox: true } satisfies WsAttachment);
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      const match = await this.ensureSandboxLoaded();
      this.sendTo(pair[1], {
        t: 'sandbox_ready',
        layout: this.sandboxLayout,
        mechanics: SANDBOX_MECHANICS_META,
      });
      this.sendTo(pair[1], {
        t: 'snapshot',
        view: viewFor(domainDeps, match, 'p1', { journal: this.sandboxJournal }),
        timer: null,
      });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    const upgrade = request.headers.get('Upgrade');
    if (upgrade !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const now = Date.now();
    this.pruneExpiredUnauthSockets(now);
    const unauthCount = this.allSockets().length - this.authenticatedSockets().length;
    if (unauthCount >= MAX_UNAUTH_SOCKETS) {
      return new Response('Too many pending connections', { status: 429 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    try {
      (pair[1] as WebSocket & { serializeAttachment?: (v: unknown) => void }).serializeAttachment?.({ pendingSince: now });
    } catch {
      // ignore mock socket attachment errors
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.enqueue(() => this.handleWebSocketMessage(ws, message));
  }

  private async handleWebSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    if (message === 'ping') {
      // Auto-response handles this in Workers runtime; direct reply covers non-hibernation mocks.
      if (ws.readyState === WebSocket.OPEN) ws.send('pong');
      return;
    }
    if (message.length > MAX_WS_MESSAGE_BYTES) {
      this.sendTo(ws, { t: 'error', code: 'message_too_large', message: 'Сообщение слишком большое' });
      return;
    }
    const now = Date.now();
    const rate = this.allowWsMessage(ws, now);
    if (!rate.allowed) {
      this.sendTo(ws, { t: 'error', code: 'rate_limited', message: 'Слишком много запросов' });
      return;
    }

    if (this.attachmentOf(ws)?.sandbox) {
      await this.handleSandboxMessage(ws, message);
      return;
    }

    const state = await this.load();
    let raw: unknown;
    try {
      raw = JSON.parse(message);
    } catch {
      this.sendTo(ws, { t: 'error', message: 'Некорректное сообщение' });
      return;
    }
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as { t?: unknown }).t === 'command' &&
      typeof (raw as { command?: { type?: unknown } }).command?.type === 'string' &&
      ((raw as { command: { type: string } }).command.type === 'time_expired' ||
        (raw as { command: { type: string } }).command.type === 'disconnect_loss')
    ) {
      this.sendTo(ws, {
        t: 'error',
        code: 'forbidden_command',
        message: 'Команда запрещена клиенту',
      });
      return;
    }
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) {
      this.sendTo(ws, { t: 'error', message: 'Некорректное сообщение' });
      return;
    }
    const msg = parsed.data;
    try {
      switch (msg.t) {
        case 'join':
          await this.handleJoin(
            ws,
            state,
            msg.nickname,
            msg.token,
            msg.protocolVersion,
            msg.create ?? false,
            msg.spectate ?? false,
          );
          return;
        case 'lobby_command':
          await this.handleLobbyCommand(state, ws, msg.command);
          return;
        case 'command':
          await this.handleCommand(state, ws, msg.command as DomainCommand);
          return;
        case 'hurry':
          await this.handleHurry(state, ws, msg.player, msg.target);
          return;
        case 'tomato': {
          if (now - rate.bucket.lastTomatoMs < TOMATO_COOLDOWN_MS) return;
          rate.bucket.lastTomatoMs = now;
          const sender = this.attachmentOf(ws);
          if (!sender || !state.match) return;
          if (!state.match.players[sender.playerId] || !state.match.players[msg.target]) return;
          if (sender.playerId === msg.target) return;
          this.broadcast({ t: 'tomato', from: sender.playerId, target: msg.target });
          return;
        }
        case 'emote': {
          if (now - rate.bucket.lastEmoteMs < EMOTE_COOLDOWN_MS) return;
          rate.bucket.lastEmoteMs = now;
          const sender = this.attachmentOf(ws);
          if (!sender || !state.match) return;
          if (!state.match.players[sender.playerId]) return;
          if (msg.kind === 'dice') {
            const roll = (crypto.getRandomValues(new Uint32Array(1))[0]! % 6) + 1;
            this.broadcast({ t: 'emote', from: sender.playerId, kind: 'dice', value: roll });
          } else if (msg.text) {
            this.broadcast({ t: 'emote', from: sender.playerId, kind: 'phrase', text: msg.text });
          }
          return;
        }
      }
    } catch (error) {
      this.sendTo(ws, { t: 'error', message: error instanceof Error ? error.message : 'Ошибка сервера' });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.enqueue(() => this.handleWebSocketClose(ws));
  }

  private async handleWebSocketClose(ws: WebSocket): Promise<void> {
    const att = this.attachmentOf(ws);
    if (att?.sandbox || att?.spectator) return;
    const state = await this.load();
    const attachment = att;
    if (!attachment) return;
    // If another live tab already superseded this socket for the same player, do not mark disconnected.
    if (this.socketsFor(attachment.playerId).some((other) => other !== ws)) return;

    const session = this.sessionOf(state, attachment.playerId);
    if (!session || !session.connected) return;

    const now = Date.now();
    session.connected = false;
    session.disconnectedAt = now;

    if (state.phase === 'match' && state.match) {
      const player = state.match.players[session.playerId];
      const aliveHumanCount = state.sessions.filter(
        (s) => !s.isBot && !state.match!.players[s.playerId]?.eliminated,
      ).length;
      // Выбывший игрок или соло-матч против ботов не запускают 60s таймер автопоражения.
      if (player && !player.eliminated) {
        if (!state.paused) {
          state.paused = true;
          for (const pid of Object.keys(state.timers)) {
            state.timers[pid] = pauseTimer(state.timers[pid]!, now);
          }
          if (state.pendingTimer) {
            state.pendingTimer.timer = pauseTimer(state.pendingTimer.timer, now);
          }
        }
        if (aliveHumanCount > 1 && state.reconnectDeadlineMs === null) {
          state.reconnectDeadlineMs = now + config.reconnectWaitSeconds * 1000;
        } else if (aliveHumanCount <= 1) {
          state.soloCleanupAt = now + SOLO_ABANDON_TTL_MS;
        }
        this.scheduleBots(state, now);
      }
      await this.persist({ meta: true, sessions: true });
      await this.scheduleAlarm(state, now);
      this.broadcastSnapshots(state, state.journalSeq);
      return;
    }

    this.ensureHost(state);
    this.updateLobbyCleanup(state, now);
    await this.persist({ meta: true, sessions: true });
    await this.scheduleAlarm(state, now);
    this.broadcastLobbyInfo(state);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    await this.enqueue(() => this.handleAlarm());
  }

  private async handleAlarm(): Promise<void> {
    const state = await this.load();
    const now = Date.now();
    this.pruneExpiredUnauthSockets(now);
    const prevJournalSeq = state.journalSeq;
    let changed = false;
    let metaDirty = false;
    let sessionsDirty = false;
    let matchDirty = false;
    let journalDirty = false;

    if (state.finishedCleanupAt !== null && now >= state.finishedCleanupAt) {
      const hardExpired = state.finishedHardCleanupAt !== null && now >= state.finishedHardCleanupAt;
      if (this.authenticatedSockets().length === 0 || hardExpired) {
        this.closeAllSockets(4000, 'room_expired');
        await this.ctx.storage.deleteAll();
        this.state = freshState();
        await this.ctx.storage.deleteAlarm();
        return;
      }
      state.finishedCleanupAt = now + FINISHED_TTL_MS;
      metaDirty = true;
    }

    if (state.soloCleanupAt !== null && now >= state.soloCleanupAt && this.authenticatedSockets().length === 0) {
      this.closeAllSockets(4000, 'room_expired');
      await this.ctx.storage.deleteAll();
      this.state = freshState();
      await this.ctx.storage.deleteAlarm();
      return;
    }

    if (state.lobbyCleanupAt !== null && now >= state.lobbyCleanupAt) {
      const cleaned = this.cleanupLobbySessions(state, now);
      if (cleaned) {
        if (state.phase === 'lobby' && state.sessions.length === 0 && this.authenticatedSockets().length === 0) {
          this.closeAllSockets(4000, 'room_expired');
          await this.ctx.storage.deleteAll();
          this.state = freshState();
          await this.ctx.storage.deleteAlarm();
          return;
        }
        changed = true;
        sessionsDirty = true;
        metaDirty = true;
      }
    }

    if (state.reconnectDeadlineMs !== null && now >= state.reconnectDeadlineMs) {
      const gone = state.sessions
        .filter((s) => !s.isBot && !s.connected && !(state.match?.players[s.playerId]?.eliminated))
        .sort((a, b) => (a.disconnectedAt ?? 0) - (b.disconnectedAt ?? 0))[0];
      state.reconnectDeadlineMs = null;
      state.paused = false;
      metaDirty = true;
      if (gone && state.match && state.phase === 'match') {
        const before = state.match;
        const res = applyCommand(
          before,
          { type: 'disconnect_loss', player: gone.playerId },
          domainDeps,
        );
        if (res.ok) {
          state.botRetryCount = 0;
          this.applyResult(state, res.state, res.events, now);
          this.refreshTimersAfterAction(state, before, res.state, gone.playerId, now);
          this.broadcastEvents(res.events, state);
          matchDirty = true;
          journalDirty = true;
        }
      }
      if (state.phase === 'match' && state.match) {
        const stillDisconnected = state.sessions
          .filter((s) => !s.isBot && !s.connected && !state.match!.players[s.playerId]?.eliminated)
          .sort((a, b) => (a.disconnectedAt ?? 0) - (b.disconnectedAt ?? 0));
        if (stillDisconnected.length > 0) {
          state.paused = true;
          const limit = config.reconnectWaitSeconds * 1000;
          state.reconnectDeadlineMs = (stillDisconnected[0]!.disconnectedAt ?? now) + limit;
        }
      }
      changed = true;
    }

    if (state.phase === 'match' && state.match && !state.paused) {
      if (state.match.pending) {
        if (
          state.pendingTimer &&
          state.pendingTimer.player === state.match.pending.player &&
          state.pendingTimer.timer.running &&
          expired(state.pendingTimer.timer, now)
        ) {
          const before = state.match;
          const pid = state.pendingTimer.player;
          state.pendingTimer = null;
          const res = applyCommand(before, { type: 'time_expired', player: pid }, domainDeps);
          if (res.ok) {
            state.botRetryCount = 0;
            this.applyResult(state, res.state, res.events, now);
            this.refreshTimersAfterAction(state, before, res.state, pid, now);
            this.broadcastEvents(res.events, state);
            matchDirty = true;
            journalDirty = true;
          }
          metaDirty = true;
          changed = true;
        }
      } else {
        // Turn timer(s) expired — automatic battle per active player.
        for (const [pid, timer] of Object.entries(state.timers)) {
          if (!timer.running || !expired(timer, now)) continue;
          const before = state.match;
          const res = applyCommand(before, { type: 'time_expired', player: pid }, domainDeps);
          if (res.ok) {
            state.botRetryCount = 0;
            this.applyResult(state, res.state, res.events, now);
            this.refreshTimersAfterAction(state, before, res.state, pid, now);
            this.broadcastEvents(res.events, state);
            matchDirty = true;
            journalDirty = true;
          } else {
            delete state.timers[pid];
          }
          metaDirty = true;
          changed = true;
          break; // one timer per alarm; re-schedule immediately
        }
      }

      if (state.phase === 'match' && state.botActionAt !== null && now >= state.botActionAt) {
        state.botActionAt = null;
        metaDirty = true;
        if (this.performBotAction(state, now)) {
          state.botRetryCount = 0;
          changed = true;
          matchDirty = true;
          journalDirty = true;
        } else if (this.botsNeedAction(state)) {
          state.botRetryCount += 1;
          console.error(
            JSON.stringify({
              event: 'bot_action_failed',
              room: this.ctx.id.name ?? null,
              retries: state.botRetryCount,
              status: state.match?.status ?? null,
              pending: state.match?.pending?.player ?? null,
            }),
          );
        }
      }
      const prevBotAt = state.botActionAt;
      this.scheduleBots(state, now);
      if (state.botActionAt !== prevBotAt) metaDirty = true;
    }

    if (metaDirty || sessionsDirty || matchDirty || journalDirty) {
      await this.persist({ meta: metaDirty, sessions: sessionsDirty, match: matchDirty, journal: journalDirty });
    }
    if (changed) {
      if (state.phase === 'lobby') {
        this.broadcastLobbyInfo(state);
      } else {
        this.broadcastSnapshots(state, prevJournalSeq);
      }
    }
    await this.scheduleAlarm(state, Date.now());
  }

  // --- join & lobby ---

  private async handleSandboxMessage(ws: WebSocket, rawText: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(rawText);
    } catch {
      this.sendTo(ws, { t: 'error', message: 'Некорректное сообщение стенда' });
      return;
    }
    const parsed = SandboxClientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.sendTo(ws, { t: 'error', message: 'Некорректная команда стенда' });
      return;
    }
    const curMatch = await this.ensureSandboxLoaded();
    const msg = parsed.data;
    switch (msg.t) {
      case 'sandbox_reset': {
        this.sandboxLayout = msg.layout ?? this.sandboxLayout;
        this.sandboxMatch = buildSandboxMatch(this.sandboxLayout, domainDeps);
        this.sandboxJournal = [`Стол сброшен (${this.sandboxLayout})`];
        await this.persistSandbox();
        this.sendTo(ws, {
          t: 'sandbox_ready',
          layout: this.sandboxLayout,
          mechanics: SANDBOX_MECHANICS_META,
        });
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'sandbox_trigger': {
        const res = triggerSandboxMechanic(curMatch, msg.mechanicId, domainDeps);
        if (!res.ok) {
          this.sendTo(ws, { t: 'error', code: res.rejected.code, message: res.rejected.message });
          return;
        }
        this.sandboxMatch = res.state;
        const lines = journalLines(domainDeps, this.sandboxMatch, res.events);
        this.sandboxJournal = [...this.sandboxJournal, `[mech:${msg.mechanicId}]`, ...lines].slice(-200);
        await this.persistSandbox();
        if (res.events.length > 0) this.sendTo(ws, { t: 'events', events: res.events });
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'sandbox_actions': {
        const p1 = curMatch.players.p1;
        if (p1) {
          this.sandboxMatch = {
            ...curMatch,
            players: { ...curMatch.players, p1: { ...p1, actions: msg.actions } },
          };
          await this.persistSandbox();
        }
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch!, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'sandbox_clear_pending': {
        const nextPeeks = { ...curMatch.peeks };
        const nextRevealed = { ...curMatch.revealed };
        delete nextPeeks.p1;
        delete nextRevealed.p1;
        this.sandboxMatch = {
          ...curMatch,
          pending: null,
          peeks: nextPeeks,
          revealed: nextRevealed,
        };
        await this.persistSandbox();
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'sandbox_pass_to_me': {
        this.sandboxMatch = passTurnBackToP1(curMatch, domainDeps);
        await this.persistSandbox();
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'command': {
        const res = applyCommand(curMatch, msg.command as DomainCommand, domainDeps);
        if (!res.ok) {
          this.sendTo(ws, { t: 'error', code: res.rejected.code, message: res.rejected.message });
          return;
        }
        this.sandboxMatch = res.state;
        const lines = journalLines(domainDeps, this.sandboxMatch, res.events);
        this.sandboxJournal = [...this.sandboxJournal, ...lines].slice(-200);
        await this.persistSandbox();
        if (res.events.length > 0) this.sendTo(ws, { t: 'events', events: res.events });
        this.sendTo(ws, {
          t: 'snapshot',
          view: viewFor(domainDeps, this.sandboxMatch, 'p1', { journal: this.sandboxJournal }),
          timer: null,
        });
        return;
      }
      case 'tomato': {
        this.sendTo(ws, { t: 'tomato', from: 'p1', target: msg.target });
        return;
      }
      case 'emote': {
        if (msg.kind === 'dice') {
          const roll = (crypto.getRandomValues(new Uint32Array(1))[0]! % 6) + 1;
          this.sendTo(ws, { t: 'emote', from: 'p1', kind: 'dice', value: roll });
        } else if (msg.text) {
          this.sendTo(ws, { t: 'emote', from: 'p1', kind: 'phrase', text: msg.text });
        }
        return;
      }
    }
  }

  private async handleJoin(
    ws: WebSocket,
    state: RoomState,
    nickname: string,
    token: string | undefined,
    protocolVersion: number,
    create: boolean,
    spectate = false,
  ): Promise<void> {
    if (protocolVersion !== PROTOCOL_VERSION) {
      this.sendTo(ws, { t: 'error', message: 'Версия протокола устарела — обновите страницу' });
      return;
    }
    if (this.attachmentOf(ws)) {
      this.sendTo(ws, { t: 'error', message: 'Вы уже вошли в комнату' });
      return;
    }

    const now = Date.now();
    if (
      state.phase === 'finished' &&
      state.finishedCleanupAt !== null &&
      now >= state.finishedCleanupAt &&
      this.authenticatedSockets().length === 0
    ) {
      await this.ctx.storage.deleteAll();
      this.state = freshState();
      state = this.state;
    }

    let session = token
      ? state.sessions.find((s) => s.token === token && !s.isBot)
      : undefined;
    const isReconnect = Boolean(session);

    if (!session) {
      this.cleanupLobbySessions(state, now);
      if (create && state.sessions.length > 0) {
        this.sendTo(ws, { t: 'error', code: 'room_exists', message: 'Код комнаты уже занят' });
        return;
      }
    }

    if (session) {
      // Close superseded sockets for the same player so closing an old tab won't trigger disconnect pause.
      for (const oldWs of this.socketsFor(session.playerId)) {
        if (oldWs !== ws) {
          try { oldWs.close(4001, 'superseded'); } catch { /* ignore */ }
        }
      }
      session.connected = true;
      session.disconnectedAt = null;
      state.soloCleanupAt = null;
      if (session.nickname !== nickname) session.nickname = nickname;
    } else {
      if (state.phase === 'finished') {
        this.sendTo(ws, { t: 'error', message: 'Матч уже завершён' });
        return;
      }
      if (spectate || state.phase === 'match') {
        const specId = `spec-${crypto.randomUUID().slice(0, 6)}`;
        ws.serializeAttachment({ playerId: specId, token: '', spectator: true } satisfies WsAttachment);
        this.sendTo(ws, {
          t: 'joined',
          you: { playerId: specId, token: '', isHost: false, spectator: true },
          room: this.lobbyViewFor(state, ''),
        });
        if (state.match) {
          this.sendSpectatorSnapshotTo(ws, state);
        }
        return;
      }
      let seat = this.freeSeat(state);
      if (seat === null) {
        this.evictOldestDisconnected(state);
        seat = this.freeSeat(state);
      }
      if (seat === null) {
        this.sendTo(ws, { t: 'error', message: 'Комната заполнена' });
        return;
      }
      const playerId = `p${state.nextPlayerNum++}`;
      session = {
        playerId,
        nickname,
        token: crypto.randomUUID(),
        connected: true,
        isBot: false,
        seat,
        ready: false,
        deck: presetDeck(deckPresets[seat % deckPresets.length]!),
        disconnectedAt: null,
      };
      state.sessions.push(session);
      if (!state.hostId) state.hostId = playerId;
      this.refreshAutoBotDecks(state);
    }

    ws.serializeAttachment({ playerId: session.playerId, token: session.token } satisfies WsAttachment);
    if (state.match && isReconnect) {
      await this.maybeResume(state);
    }
    this.updateLobbyCleanup(state, now);
    await this.persist({ meta: true, sessions: true });
    await this.scheduleAlarm(state, now);

    this.sendTo(ws, {
      t: 'joined',
      you: {
        playerId: session.playerId,
        token: session.token,
        isHost: state.hostId === session.playerId,
      },
      room: this.lobbyViewFor(state, session.playerId),
    });

    if (state.match) {
      this.sendSnapshotTo(ws, state, session.playerId);
      for (const other of state.sessions) {
        if (other.isBot || !other.connected || other.playerId === session.playerId) continue;
        for (const sock of this.socketsFor(other.playerId)) {
          this.sendSnapshotTo(sock, state, other.playerId, state.journalSeq);
        }
      }
    }
    this.broadcastLobbyInfo(state);
  }

  private async handleLobbyCommand(
    state: RoomState,
    ws: WebSocket,
    command: LobbyCommand,
  ): Promise<void> {
    const attachment = this.attachmentOf(ws);
    if (!attachment) {
      this.sendTo(ws, { t: 'error', message: 'Сначала войдите в комнату' });
      return;
    }
    if (attachment.spectator) {
      this.sendTo(ws, {
        t: 'error',
        code: 'forbidden_command',
        message: 'Наблюдатель не может совершать действия',
      });
      return;
    }
    const session = this.sessionOf(state, attachment.playerId);
    if (!session || session.isBot) {
      this.sendTo(ws, { t: 'error', message: 'Вы не участник лобби' });
      return;
    }
    if (command.type === 'rematch') {
      if (state.phase !== 'finished') {
        this.sendTo(ws, { t: 'error', message: 'Реванш доступен только после завершения матча' });
        return;
      }
      state.phase = 'lobby';
      state.match = null;
      state.journal = [];
      state.journalSeq = 0;
      state.timers = {};
      state.pendingTimer = null;
      state.paused = false;
      state.reconnectDeadlineMs = null;
      state.botActionAt = null;
      state.botRetryCount = 0;
      state.botDeckNonce = crypto.getRandomValues(new Uint32Array(1))[0]!;
      state.soloCleanupAt = null;
      state.finishedCleanupAt = null;
      state.finishedHardCleanupAt = null;
      for (const s of state.sessions) {
        if (!s.isBot) s.ready = false;
      }
      this.refreshAutoBotDecks(state);
      this.updateLobbyCleanup(state, Date.now());
      await this.persist({ meta: true, sessions: true, match: true, journal: true });
      await this.scheduleAlarm(state, Date.now());
      this.broadcastLobbyInfo(state);
      return;
    }
    if (state.phase !== 'lobby') {
      this.sendTo(ws, { t: 'error', message: 'Лобби уже закрыто' });
      return;
    }

    switch (command.type) {
      case 'ready':
        session.ready = command.ready;
        break;
      case 'set_deck': {
        const validated = validateDeck(command.deck, domainDeps);
        if (!validated.ok) {
          this.sendTo(ws, { t: 'error', message: validated.error });
          return;
        }
        session.deck = validated.deck;
        session.ready = false;
        this.refreshAutoBotDecks(state);
        break;
      }
      case 'set_mode':
        this.requireHost(state, session);
        state.mode = command.mode;
        this.refreshAutoBotDecks(state);
        break;
      case 'set_hidden':
        this.requireHost(state, session);
        state.hidden = command.hidden;
        break;
      case 'set_any_land':
        this.requireHost(state, session);
        state.anyLand = command.anyLand;
        break;
      case 'set_simplified_discard':
        this.requireHost(state, session);
        state.simplifiedDiscard = command.simplifiedDiscard;
        break;
      case 'set_lethal_rule':
        this.requireHost(state, session);
        state.lethalExceedsDefense = command.lethalExceedsDefense;
        break;
      case 'add_bot':
        this.requireHost(state, session);
        this.addBot(state);
        break;
      case 'remove_bot': {
        this.requireHost(state, session);
        const target = this.sessionOf(state, command.player);
        if (!target?.isBot) throw new Error('Это не бот');
        this.removeSession(state, target.playerId);
        break;
      }
      case 'set_bot_deck': {
        this.requireHost(state, session);
        const target = this.sessionOf(state, command.player);
        if (!target?.isBot) throw new Error('Это не бот');
        const validated = validateDeck(command.deck, domainDeps);
        if (!validated.ok) {
          this.sendTo(ws, { t: 'error', message: validated.error });
          return;
        }
        target.deck = validated.deck;
        target.botDeckManual = true;
        break;
      }
      case 'set_bot_difficulty': {
        this.requireHost(state, session);
        const target = this.sessionOf(state, command.player);
        if (!target?.isBot) throw new Error('Это не бот');
        target.botDifficulty = command.difficulty;
        if (!target.botDeckManual) {
          state.botDeckNonce = crypto.getRandomValues(new Uint32Array(1))[0]!;
          this.refreshAutoBotDecks(state);
        }
        break;
      }
      case 'kick': {
        this.requireHost(state, session);
        if (command.player === session.playerId) throw new Error('Нельзя кикнуть себя');
        const target = this.sessionOf(state, command.player);
        if (!target) throw new Error('Игрок не найден');
        this.removeSession(state, target.playerId);
        break;
      }
      case 'transfer_host': {
        this.requireHost(state, session);
        const target = this.sessionOf(state, command.player);
        if (!target || target.isBot) throw new Error('Хостом может стать только игрок');
        if (!target.connected) throw new Error('Игрок не в сети');
        state.hostId = target.playerId;
        break;
      }
      case 'move_player':
        this.requireHost(state, session);
        this.movePlayer(state, command.player, command.seat);
        this.refreshAutoBotDecks(state);
        break;
      case 'start': {
        this.requireHost(state, session);
        this.startMatch(state);
        this.scheduleBots(state, Date.now());
        await this.persist();
        this.broadcastLobbyInfo(state);
        this.broadcastSnapshots(state);
        await this.scheduleAlarm(state, Date.now());
        return;
      }
      case 'leave':
        this.removeSession(state, session.playerId);
        break;
    }

    this.updateLobbyCleanup(state, Date.now());
    await this.persist({ meta: true, sessions: true });
    await this.scheduleAlarm(state, Date.now());
    this.broadcastLobbyInfo(state);
  }

  private startMatch(state: RoomState): void {
    const seated = [...state.sessions].sort((a, b) => a.seat - b.seat);
    if (seated.length < config.minPlayers) throw new Error(`Нужно минимум ${config.minPlayers} игрока`);
    if (!seated.every((s) => s.isBot || s.connected)) throw new Error('Не все игроки в сети');
    if (!seated.every((s) => s.ready || s.isBot)) throw new Error('Не все игроки готовы');
    if (state.mode.kind === 'teams' && seated.length !== config.teamSize * 2) {
      throw new Error(`Для 2 на 2 нужно ровно ${config.teamSize * 2} игрока`);
    }
    for (const s of seated) {
      if (!s.deck) throw new Error(`У игрока ${s.nickname} не выбрана колода`);
    }

    const mode = state.mode;
    const entropy = crypto.getRandomValues(new Uint32Array(4));
    const { state: match, events } = createMatch(domainDeps, {
      players: seated.map((s) => ({
        id: s.playerId,
        nickname: s.nickname,
        heroId: s.deck!.heroId,
        deck: [...s.deck!.cards],
        lands: [...s.deck!.lands],
      })),
      seed: entropy[0]!,
      seedEntropy: [entropy[1]!, entropy[2]!, entropy[3]!],
      mode: mode.kind === 'teams' ? 'teams' : 'ffa',
      teamVariant: mode.kind === 'teams' ? mode.variant : null,
      anyLand: Boolean(state.anyLand),
      simplifiedDiscard: Boolean(state.simplifiedDiscard),
      lethalExceedsDefense: Boolean(state.lethalExceedsDefense),
      instantStart: true,
      manualFreeDraw: true,
      is31DayMonth: (() => {
        const d = new Date();
        return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() === 31;
      })(),
    });

    state.match = match;
    state.phase = 'match';
    state.timers = {};
    state.pendingTimer = null;
    state.paused = false;
    state.reconnectDeadlineMs = null;
    state.botActionAt = null;
    state.botRetryCount = 0;
    state.lobbyCleanupAt = null;
    state.soloCleanupAt = null;
    state.finishedCleanupAt = null;
    state.finishedHardCleanupAt = null;
    this.appendJournal(state, this.stamp(journalLines(domainDeps, match, events)));
  }

  private enemyDecksForBot(state: RoomState, bot: Session): DeckSetup[] {
    if (state.mode.kind === 'teams') {
      const botTeam =
        state.mode.variant === 'neighbors' ? bot.seat % 2 : bot.seat < 2 ? 0 : 1;
      const teamOpps = state.sessions
        .filter((s) => {
          if (s.playerId === bot.playerId || !s.deck) return false;
          const sTeam =
            state.mode.kind === 'teams' && state.mode.variant === 'neighbors'
              ? s.seat % 2
              : s.seat < 2
                ? 0
                : 1;
          return sTeam !== botTeam;
        })
        .sort((a, b) => Number(a.isBot) - Number(b.isBot))
        .map((s) => s.deck!);
      if (teamOpps.length > 0) return teamOpps;
    }
    const humanOpps = state.sessions
      .filter((s) => !s.isBot && s.deck && s.playerId !== bot.playerId)
      .map((s) => s.deck!);
    if (humanOpps.length > 0) return humanOpps;
    return state.sessions
      .filter((s) => s.playerId !== bot.playerId && s.deck)
      .map((s) => s.deck!);
  }

  private hashSeed(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  private refreshAutoBotDecks(state: RoomState): void {
    if (state.phase !== 'lobby') return;
    const nonce = state.botDeckNonce ?? 0;
    for (const s of state.sessions) {
      if (!s.isBot || s.botDeckManual) continue;
      const difficulty: BotDifficulty = s.botDifficulty ?? 'master';
      const opps = this.enemyDecksForBot(state, s);
      const sig = opps.map((d) => `${d.heroId}:${d.lands.join(',')}:${d.cards.slice(0, 12).join(',')}`).join('|');
      const seed = this.hashSeed(`${nonce}:${difficulty}:${s.playerId}:${s.seat}:${state.mode.kind}:${sig}`);
      s.deck = buildBotDeckForDifficulty(difficulty, opps, domainDeps, seed);
    }
  }

  private chooseBotCandidates(
    match: MatchState,
    botId: string,
    view: ReturnType<typeof viewFor>,
    difficulty: BotDifficulty,
  ) {
    return chooseBotCandidatesForDifficulty(match, botId, view, { catalog, config }, difficulty);
  }

  private addBot(state: RoomState): void {
    this.cleanupLobbySessions(state, Date.now());
    const seat = this.freeSeat(state);
    if (seat === null) throw new Error('Нет свободных мест');
    const num = state.nextBotNum++;
    const bot: Session = {
      playerId: `bot${num}`,
      nickname: `Бот ${num}`,
      token: crypto.randomUUID(),
      connected: true,
      isBot: true,
      botDeckManual: false,
      botDifficulty: 'master',
      seat,
      ready: true,
      deck: presetDeck(deckPresets[seat % deckPresets.length]!),
      disconnectedAt: null,
    };
    state.sessions.push(bot);
    this.refreshAutoBotDecks(state);
  }

  private movePlayer(state: RoomState, playerId: string, seat: number): void {
    if (!Number.isInteger(seat) || seat < 0 || seat >= config.maxPlayers) {
      throw new Error('Неверный слот');
    }
    const target = this.sessionOf(state, playerId);
    if (!target) throw new Error('Игрок не найден');
    if (target.seat === seat) return;
    const occupant = state.sessions.find((s) => s.seat === seat);
    if (occupant) occupant.seat = target.seat;
    target.seat = seat;
  }

  private removeSession(state: RoomState, playerId: string): void {
    const sockets = this.socketsFor(playerId);
    state.sessions = state.sessions.filter((s) => s.playerId !== playerId);
    this.ensureHost(state);
    this.updateLobbyCleanup(state, Date.now());
    for (const ws of sockets) {
      this.sendTo(ws, { t: 'error', message: 'Вы вышли из комнаты' });
      ws.close(4000, 'removed');
    }
  }

  private freeSeat(state: RoomState): number | null {
    const used = new Set(state.sessions.map((s) => s.seat));
    for (let seat = 0; seat < config.maxPlayers; seat++) {
      if (!used.has(seat)) return seat;
    }
    return null;
  }

  private cleanupLobbySessions(state: RoomState, now: number): boolean {
    if (state.phase !== 'lobby') {
      state.lobbyCleanupAt = null;
      return false;
    }
    const limit = config.reconnectWaitSeconds * 1000;
    const before = state.sessions.length;
    state.sessions = state.sessions.filter(
      (s) => s.isBot || s.connected || s.disconnectedAt === null || now - s.disconnectedAt < limit,
    );
    // If no humans remain in the lobby, clear leftover bots so the room code is released.
    if (!state.sessions.some((s) => !s.isBot) && state.sessions.length > 0) {
      state.sessions = [];
      state.nextPlayerNum = 1;
      state.nextBotNum = 1;
    }
    this.ensureHost(state);
    this.updateLobbyCleanup(state, now);
    return state.sessions.length !== before;
  }

  private evictOldestDisconnected(state: RoomState): void {
    const gone = state.sessions
      .filter((s) => !s.isBot && !s.connected && s.disconnectedAt !== null)
      .sort((a, b) => (a.disconnectedAt ?? 0) - (b.disconnectedAt ?? 0))[0];
    if (gone) this.removeSession(state, gone.playerId);
  }

  private updateLobbyCleanup(state: RoomState, now: number): void {
    void now;
    if (state.phase !== 'lobby') {
      state.lobbyCleanupAt = null;
      return;
    }
    const limit = config.reconnectWaitSeconds * 1000;
    const deadlines = state.sessions
      .filter((s) => !s.isBot && !s.connected && s.disconnectedAt !== null)
      .map((s) => s.disconnectedAt! + limit);
    state.lobbyCleanupAt = deadlines.length > 0 ? Math.min(...deadlines) : null;
  }

  private ensureHost(state: RoomState): void {
    if (state.hostId && state.sessions.some((s) => s.playerId === state.hostId && !s.isBot)) {
      return;
    }
    const next =
      state.sessions
        .filter((s) => !s.isBot)
        .sort((a, b) => a.seat - b.seat)
        .find((s) => s.connected) ?? state.sessions.filter((s) => !s.isBot)[0];
    state.hostId = next?.playerId ?? null;
  }

  private requireHost(state: RoomState, session: Session): void {
    if (state.hostId !== session.playerId) throw new Error('Только хост может это сделать');
  }

  // --- match commands ---

  private async handleCommand(
    state: RoomState,
    ws: WebSocket,
    command: DomainCommand,
  ): Promise<void> {
    if (state.phase !== 'match' || !state.match) {
      this.sendTo(ws, { t: 'error', message: 'Матч не идёт' });
      return;
    }
    const attachment = this.attachmentOf(ws);
    if (!attachment) {
      this.sendTo(ws, { t: 'error', message: 'Сначала войдите в комнату' });
      return;
    }
    if (attachment.spectator) {
      this.sendTo(ws, {
        t: 'error',
        code: 'forbidden_command',
        message: 'Наблюдатель не может совершать действия',
      });
      return;
    }
    const session = this.sessionOf(state, attachment.playerId);
    if (!session || session.isBot) {
      this.sendTo(ws, { t: 'error', message: 'Вы не участник партии' });
      return;
    }
    if (command.type === 'time_expired' || (command as { type: string }).type === 'disconnect_loss') {
      this.sendTo(ws, { t: 'error', code: 'forbidden_command', message: 'Команда доступна только серверу' });
      return;
    }
    if (command.player !== attachment.playerId) {
      this.sendTo(ws, { t: 'error', message: 'Нельзя посылать команды за другого игрока' });
      return;
    }
    if (state.paused) {
      this.sendTo(ws, { t: 'error', message: 'Партия на паузе — ожидание игрока' });
      return;
    }

    const before = state.match;
    const result = applyCommand(before, command, domainDeps);
    if (!result.ok) {
      this.sendTo(ws, { t: 'error', code: result.rejected.code, message: result.rejected.message });
      return;
    }

    const now = Date.now();
    const prevJournalSeq = state.journalSeq;
    state.botRetryCount = 0;
    this.applyResult(state, result.state, result.events, now);
    this.refreshTimersAfterAction(state, before, result.state, command.player, now);
    this.scheduleBots(state, now);
    await this.persist({ meta: true, match: true, journal: state.journalSeq !== prevJournalSeq || result.events.length > 0 });

    await this.scheduleAlarm(state, now);
    this.broadcastEvents(result.events, state);
    this.broadcastSnapshots(state, prevJournalSeq);
  }

  private async handleHurry(
    state: RoomState,
    ws: WebSocket,
    player: string,
    target: string,
  ): Promise<void> {
    if (state.phase !== 'match' || !state.match || state.paused) return;
    if (state.match.status !== 'running') return;
    const attachment = this.attachmentOf(ws);
    if (!attachment || player !== attachment.playerId) return;
    if (target === attachment.playerId) return; // «Поторопить» — только чужой ход/выбор
    const targetPlayer = state.match.players[target];
    if (!targetPlayer || targetPlayer.eliminated) return;

    const now = Date.now();
    if (state.match.pending) {
      if (state.match.pending.player !== target) return;
      const current =
        state.pendingTimer?.player === target ? state.pendingTimer.timer : stoppedTimer();
      state.pendingTimer = { player: target, timer: hurryTimer(current, now, config).state };
    } else {
      if (!state.match.activePlayers.includes(target) || targetPlayer.battleReady) return;
      const current = state.timers[target] ?? stoppedTimer();
      state.timers[target] = hurryTimer(current, now, config).state;
    }
    await this.persist({ meta: true });
    await this.scheduleAlarm(state, now);
    this.broadcastTimer(state);
  }

  private refreshTimersAfterAction(
    state: RoomState,
    before: MatchState,
    after: MatchState,
    playerId: string,
    now: number,
  ): void {
    const activeChanged =
      before.activePlayers.length !== after.activePlayers.length ||
      before.activePlayers.some((pid, i) => pid !== after.activePlayers[i]);
    if (before.turn !== after.turn || activeChanged || after.status === 'finished') {
      state.timers = {};
      state.pendingTimer = null;
      return;
    }
    if (before.pending && !after.pending) {
      state.pendingTimer = null;
      for (const pid of Object.keys(state.timers)) {
        if (after.players[pid]?.battleReady) {
          delete state.timers[pid];
        } else {
          state.timers[pid] = resumeTimer(state.timers[pid]!, now);
        }
      }
    } else if (!before.pending && after.pending) {
      for (const pid of Object.keys(state.timers)) {
        state.timers[pid] = pauseTimer(state.timers[pid]!, now);
      }
      if (state.pendingTimer && state.pendingTimer.player !== after.pending.player) {
        state.pendingTimer = null;
      }
    } else if (before.pending && after.pending && before.pending.player !== after.pending.player) {
      state.pendingTimer = null;
    }
    if (after.players[playerId]?.battleReady) {
      delete state.timers[playerId];
    }
  }

  private static readonly MAX_JOURNAL_LINES = 2000;

  private appendJournal(state: RoomState, lines: string[]): void {
    if (lines.length === 0) return;
    state.journal.push(...lines);
    state.journalSeq += lines.length;
    if (state.journal.length > Room.MAX_JOURNAL_LINES) {
      state.journal = state.journal.slice(-Room.MAX_JOURNAL_LINES);
    }
  }

  private applyResult(state: RoomState, match: MatchState, events: GameEvent[], now = Date.now()): void {
    state.match = match;
    this.appendJournal(state, this.stamp(journalLines(domainDeps, match, events)));
    if (match.status === 'finished') {
      state.phase = 'finished';
      state.timers = {};
      state.pendingTimer = null;
      state.paused = false;
      state.reconnectDeadlineMs = null;
      state.botActionAt = null;
      state.botRetryCount = 0;
      state.lobbyCleanupAt = null;
      state.soloCleanupAt = null;
      state.finishedCleanupAt = now + FINISHED_TTL_MS;
      state.finishedHardCleanupAt = now + FINISHED_HARD_TTL_MS;
    }
  }

  private stamp(lines: string[]): string[] {
    const time = new Date().toISOString().slice(11, 19);
    return lines.map((line) => `${time} — ${line}`);
  }

  // --- bots ---

  private botsNeedAction(state: RoomState): boolean {
    if (!state.match || state.phase !== 'match' || state.paused) return false;
    if (state.match.status === 'mulligan') {
      return state.sessions.some(
        (s) => s.isBot && state.match!.mulliganDecisions[s.playerId] === undefined,
      );
    }
    if (state.match.status !== 'running') return false;
    if (state.match.pending) {
      return Boolean(this.sessionOf(state, state.match.pending.player)?.isBot);
    }
    const needsWord = state.sessions.some((s) => {
      if (!s.isBot) return false;
      const p = state.match!.players[s.playerId];
      if (!p || p.eliminated) return false;
      return Boolean(catalog.getHero(p.heroId)?.wordSetup) && !state.match!.chosenWord[s.playerId];
    });
    if (needsWord) return true;
    return state.match.activePlayers.some((pid) => {
      const session = this.sessionOf(state, pid);
      return Boolean(session?.isBot) && !state.match!.players[pid]!.battleReady;
    });
  }

  private scheduleBots(state: RoomState, now: number): void {
    if (!this.botsNeedAction(state) || state.botRetryCount >= BOT_MAX_RETRIES) {
      state.botActionAt = null;
      return;
    }
    if (state.botActionAt === null || state.botActionAt <= now) {
      const delay =
        state.botRetryCount > 0
          ? BOT_ACTION_DELAY_MS * Math.pow(2, Math.min(state.botRetryCount, 5))
          : BOT_ACTION_DELAY_MS;
      state.botActionAt = now + delay;
    }
  }

  private performBotAction(state: RoomState, now = Date.now()): boolean {
    const match = state.match;
    if (!match || state.phase !== 'match') return false;
    const before = match;

    let botId: string | null = null;
    let candidates: DomainCommand[] = [];
    let fallback: DomainCommand | null = null;

    if (match.status === 'mulligan') {
      const bot = state.sessions.find(
        (s) => s.isBot && match.mulliganDecisions[s.playerId] === undefined,
      );
      if (!bot) return false;
      botId = bot.playerId;
      const view = viewFor(domainDeps, match, botId, {
        journal: state.journal,
        connected: this.connectedMap(state),
      });
      candidates = decideBotCandidates(view, { catalog, config }) as DomainCommand[];
      fallback = { type: 'keep_hand', player: botId };
    } else if (match.status === 'running') {
      const pendingOwner = match.pending?.player;
      if (pendingOwner) {
        if (!this.sessionOf(state, pendingOwner)?.isBot) return false;
        botId = pendingOwner;
        const view = viewFor(domainDeps, match, botId, {
          journal: state.journal,
          connected: this.connectedMap(state),
        });
        const difficulty = this.sessionOf(state, botId)?.botDifficulty ?? 'master';
        candidates = this.chooseBotCandidates(match, botId, view, difficulty) as DomainCommand[];
        fallback = { type: 'time_expired', player: botId };
      } else {
        const wordBot = state.sessions.find((s) => {
          if (!s.isBot) return false;
          const p = match.players[s.playerId];
          return Boolean(p && !p.eliminated && catalog.getHero(p.heroId)?.wordSetup && !match.chosenWord[s.playerId]);
        });
        if (wordBot) {
          botId = wordBot.playerId;
          const view = viewFor(domainDeps, match, botId, {
            journal: state.journal,
            connected: this.connectedMap(state),
          });
          candidates = decideBotCandidates(view, { catalog, config }) as DomainCommand[];
        } else {
          for (const pid of match.activePlayers) {
            const session = this.sessionOf(state, pid);
            if (!session?.isBot || match.players[pid]!.battleReady) continue;
            botId = pid;
            const view = viewFor(domainDeps, match, pid, {
              journal: state.journal,
              connected: this.connectedMap(state),
            });
            candidates = this.chooseBotCandidates(match, pid, view, session.botDifficulty ?? 'master') as DomainCommand[];
            fallback = { type: 'go_battle', player: pid };
            break;
          }
        }
      }
    }
    if (!botId) return false;

    const toTry = fallback ? [...candidates, fallback] : candidates;
    let applied: ReturnType<typeof applyCommand> | null = null;
    try {
      for (const candidate of toTry) {
        const res = applyCommand(before, candidate, domainDeps);
        if (res.ok) {
          applied = res;
          break;
        }
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'bot_action_exception',
          botId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (fallback) {
        try {
          const res = applyCommand(before, fallback, domainDeps);
          if (res.ok) applied = res;
        } catch {
          // leave failed so retry/backoff runs
        }
      }
    }
    if (!applied || !applied.ok) return false;

    this.applyResult(state, applied.state, applied.events, now);
    this.refreshTimersAfterAction(state, before, applied.state, botId, now);
    this.broadcastEvents(applied.events, state);
    return true;
  }

  // --- helpers ---

  private lobbyViewFor(state: RoomState, viewerId: string): LobbyView {
    const slots: Array<LobbyView['slots'][number]> = Array.from(
      { length: config.maxPlayers },
      () => null,
    );
    for (const s of state.sessions) {
      if (s.seat < 0 || s.seat >= config.maxPlayers) continue;
      const showDeck = !state.hidden || s.playerId === viewerId;
      slots[s.seat] = {
        id: s.playerId,
        nickname: s.nickname,
        connected: s.connected,
        ready: s.isBot || s.ready,
        isBot: s.isBot,
        ...(s.isBot ? { botDifficulty: s.botDifficulty ?? 'master' } : {}),
        deck:
          showDeck && s.deck
            ? {
                heroId: s.deck.heroId,
                lands: [...s.deck.lands],
                ...(s.deck.landIds ? { landIds: [...s.deck.landIds] } : {}),
                cards: [...s.deck.cards],
              }
            : null,
      };
    }
    return {
      code: this.ctx.id.name ?? '----',
      host: state.hostId,
      mode: state.mode,
      hidden: state.hidden,
      anyLand: Boolean(state.anyLand),
      simplifiedDiscard: Boolean(state.simplifiedDiscard),
      lethalExceedsDefense: Boolean(state.lethalExceedsDefense),
      slots,
      minPlayers: config.minPlayers,
      maxPlayers: config.maxPlayers,
      started: state.phase !== 'lobby',
    };
  }

  private sessionOf(state: RoomState, playerId: string): Session | undefined {
    return state.sessions.find((s) => s.playerId === playerId);
  }

  private connectedMap(state: RoomState): Record<string, boolean> {
    return Object.fromEntries(state.sessions.map((s) => [s.playerId, s.connected]));
  }

  private attachmentOf(ws: WebSocket): WsAttachment | null {
    try {
      const raw = (ws as WebSocket & { deserializeAttachment?: () => unknown }).deserializeAttachment?.();
      if (
        raw &&
        typeof raw === 'object' &&
        typeof (raw as WsAttachment).playerId === 'string' &&
        (raw as WsAttachment).playerId.length > 0
      ) {
        return raw as WsAttachment;
      }
      return null;
    } catch {
      return null;
    }
  }

  private pruneExpiredUnauthSockets(now: number): void {
    for (const ws of this.allSockets()) {
      if (this.attachmentOf(ws)) continue;
      let pendingSince: number | undefined;
      try {
        const raw = (ws as WebSocket & { deserializeAttachment?: () => unknown }).deserializeAttachment?.();
        if (raw && typeof raw === 'object' && typeof (raw as { pendingSince?: unknown }).pendingSince === 'number') {
          pendingSince = (raw as { pendingSince: number }).pendingSince;
        }
      } catch {
        // ignore mock socket errors
      }
      if (pendingSince !== undefined && now - pendingSince >= UNAUTH_JOIN_TTL_MS) {
        try { ws.close(4008, 'join_timeout'); } catch { /* ignore */ }
      }
    }
  }

  private closeAllSockets(code: number, reason: string): void {
    for (const ws of this.allSockets()) {
      try { ws.close(code, reason); } catch { /* ignore */ }
    }
  }

  private socketsFor(playerId: string): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => this.attachmentOf(ws)?.playerId === playerId && ws.readyState === WebSocket.OPEN);
  }

  private allSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private authenticatedSockets(): WebSocket[] {
    return this.allSockets().filter((ws) => Boolean(this.attachmentOf(ws)?.playerId));
  }

  private sendTo(ws: WebSocket, message: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      try { ws.close(1011, 'send failed'); } catch { /* ignore */ }
    }
  }

  private broadcast(message: unknown): void {
    for (const ws of this.authenticatedSockets()) this.sendTo(ws, message);
  }

  private spectatorSockets(): WebSocket[] {
    return this.allSockets().filter((ws) => this.attachmentOf(ws)?.spectator === true);
  }

  private broadcastLobbyInfo(state: RoomState): void {
    for (const session of state.sessions) {
      if (session.isBot || !session.connected) continue;
      const message = { t: 'lobby', room: this.lobbyViewFor(state, session.playerId) };
      for (const ws of this.socketsFor(session.playerId)) this.sendTo(ws, message);
    }
    const specLobby = { t: 'lobby', room: this.lobbyViewFor(state, '') };
    for (const ws of this.spectatorSockets()) this.sendTo(ws, specLobby);
  }

  private timerInfo(state: RoomState, now: number): TimerInfo {
    const timers = Object.entries(state.timers).map(([player, timer]) => {
      const frozen = state.paused || Boolean(state.match?.pending);
      const remaining = frozen ? timer.remainingMs : advance(timer, now).remainingMs;
      return {
        player,
        running: timer.running,
        remainingMs: Math.max(0, remaining),
      };
    });
    if (state.match?.pending && state.pendingTimer && state.pendingTimer.player === state.match.pending.player) {
      const pt = state.pendingTimer.timer;
      const remaining = state.paused ? pt.remainingMs : advance(pt, now).remainingMs;
      const idx = timers.findIndex((t) => t.player === state.pendingTimer!.player);
      const slot = {
        player: state.pendingTimer.player,
        running: pt.running,
        remainingMs: Math.max(0, remaining),
      };
      if (idx >= 0) timers[idx] = slot;
      else timers.push(slot);
    }
    return { paused: state.paused, serverNowMs: now, timers };
  }

  private sendSnapshotTo(ws: WebSocket, state: RoomState, playerId: string, prevJournalSeq?: number): void {
    if (!state.match) return;
    const landIds: Record<string, (string | null)[]> = {};
    for (const s of state.sessions) {
      if (s.deck?.landIds) landIds[s.playerId] = s.deck.landIds;
    }
    const deltaCount = prevJournalSeq !== undefined ? state.journalSeq - prevJournalSeq : -1;
    const isDelta =
      prevJournalSeq !== undefined &&
      deltaCount >= 0 &&
      deltaCount <= state.journal.length;
    const journalDelta = isDelta
      ? (deltaCount === 0 ? [] : state.journal.slice(-deltaCount))
      : undefined;
    const view = viewFor(domainDeps, state.match, playerId, {
      journal: isDelta ? [] : state.journal,
      connected: this.connectedMap(state),
      landIds,
    });
    this.sendTo(ws, {
      t: 'snapshot',
      view,
      timer: this.timerInfo(state, Date.now()),
      journalSeq: state.journalSeq,
      ...(journalDelta !== undefined ? { journalDelta } : {}),
    });
  }

  private sendSpectatorSnapshotTo(ws: WebSocket, state: RoomState, prevJournalSeq?: number): void {
    if (!state.match) return;
    const povId = state.match.order[0];
    if (!povId) return;
    const landIds: Record<string, (string | null)[]> = {};
    for (const s of state.sessions) {
      if (s.deck?.landIds) landIds[s.playerId] = s.deck.landIds;
    }
    const deltaCount = prevJournalSeq !== undefined ? state.journalSeq - prevJournalSeq : -1;
    const isDelta =
      prevJournalSeq !== undefined &&
      deltaCount >= 0 &&
      deltaCount <= state.journal.length;
    const journalDelta = isDelta
      ? (deltaCount === 0 ? [] : state.journal.slice(-deltaCount))
      : undefined;
    const view = viewFor(domainDeps, state.match, povId, {
      journal: isDelta ? [] : state.journal,
      connected: this.connectedMap(state),
      landIds,
    });
    const scrubbed = {
      ...view,
      myHand: [],
      playableFreeIds: [],
      pending: view.pending ? { ...view.pending, validTargets: undefined } : null,
      isSpectator: true,
    };
    this.sendTo(ws, {
      t: 'snapshot',
      view: scrubbed,
      timer: this.timerInfo(state, Date.now()),
      journalSeq: state.journalSeq,
      ...(journalDelta !== undefined ? { journalDelta } : {}),
    });
  }

  private broadcastSnapshots(state: RoomState, prevJournalSeq?: number): void {
    if (!state.match) return;
    for (const session of state.sessions) {
      if (session.isBot || !session.connected) continue;
      for (const ws of this.socketsFor(session.playerId)) {
        this.sendSnapshotTo(ws, state, session.playerId, prevJournalSeq);
      }
    }
    for (const ws of this.spectatorSockets()) {
      this.sendSpectatorSnapshotTo(ws, state, prevJournalSeq);
    }
  }

  private broadcastEvents(events: GameEvent[], state: RoomState): void {
    void state;
    if (events.length === 0) return;
    this.broadcast({ t: 'events', events });
  }

  private broadcastTimer(state: RoomState): void {
    this.broadcast({ t: 'timer', timer: this.timerInfo(state, Date.now()) });
  }

  private async maybeResume(state: RoomState): Promise<void> {
    if (!state.match || state.phase !== 'match' || !state.paused) return;
    const anyoneDisconnected = state.sessions.some(
      (s) => !s.isBot && !s.connected && !state.match!.players[s.playerId]?.eliminated,
    );
    if (anyoneDisconnected) return;
    const now = Date.now();
    state.paused = false;
    state.reconnectDeadlineMs = null;
    state.soloCleanupAt = null;
    if (!state.match.pending) {
      for (const pid of Object.keys(state.timers)) {
        state.timers[pid] = resumeTimer(state.timers[pid]!, now);
      }
    }
    if (state.pendingTimer) {
      state.pendingTimer.timer = resumeTimer(state.pendingTimer.timer, now);
    }
    this.scheduleBots(state, now);
  }

  /** Keep a single alarm at the nearest deadline. */
  private async scheduleAlarm(state: RoomState, now: number): Promise<void> {
    const deadlines: number[] = [];
    if (state.finishedCleanupAt !== null) deadlines.push(state.finishedCleanupAt);
    if (state.soloCleanupAt !== null) deadlines.push(state.soloCleanupAt);
    if (state.lobbyCleanupAt !== null) deadlines.push(state.lobbyCleanupAt);
    if (state.reconnectDeadlineMs !== null) deadlines.push(state.reconnectDeadlineMs);
    if (state.botActionAt !== null && state.phase === 'match' && !state.paused) {
      deadlines.push(state.botActionAt);
    }
    if (state.phase === 'match' && !state.paused) {
      if (state.match?.pending) {
        if (state.pendingTimer && state.pendingTimer.player === state.match.pending.player) {
          const deadline = deadlineMs(state.pendingTimer.timer, now);
          if (deadline !== null) deadlines.push(deadline + 50);
        }
      } else {
        for (const timer of Object.values(state.timers)) {
          const deadline = deadlineMs(timer, now);
          if (deadline !== null) deadlines.push(deadline + 50);
        }
      }
    }
    if (deadlines.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.min(...deadlines);
    const existing = await this.ctx.storage.getAlarm();
    if (existing !== next) await this.ctx.storage.setAlarm(next);
  }
}

const inputSchema = ClientMessageSchema;
