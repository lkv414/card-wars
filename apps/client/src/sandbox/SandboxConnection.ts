import {
  SandboxServerMessageSchema,
  type Command,
  type GameEvent,
  type LobbyCommand,
  type SandboxClientMessage,
  type SandboxLayout,
  type SandboxMechanicMeta,
} from '@card-wars/protocol';
import type { MatchTransport, MatchTransportEvent, MatchTransportListener } from '../v4/transport';

export interface SandboxStateCallbacks {
  onReady: (layout: SandboxLayout, mechanics: SandboxMechanicMeta[]) => void;
  onStatus: (status: 'connecting' | 'connected' | 'closed') => void;
  onWireLog: (entry: { dir: 'in' | 'out'; summary: string; at: number }) => void;
  onEvents: (events: GameEvent[]) => void;
}

/**
 * `MatchTransport` adapter for the strictly local `/ws-sandbox` server endpoint.
 * Lets `<MatchScreenV4 />` send authentic `ClientCommand` messages straight into `packages/domain`.
 */
export class SandboxConnection implements MatchTransport {
  readonly mode = 'online' as const;
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private listeners = new Set<MatchTransportListener>();

  constructor(
    private sessionId: string,
    private callbacks: SandboxStateCallbacks,
  ) {}

  onEvent(listener: MatchTransportListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: MatchTransportEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  connect(): void {
    this.callbacks.onStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws-sandbox?session=${encodeURIComponent(this.sessionId)}`);
    this.ws = ws;

    ws.onopen = () => {
      this.callbacks.onStatus('connected');
    };
    ws.onmessage = (event) => this.handle(String(event.data));
    ws.onclose = () => {
      if (!this.closedByUser) {
        this.callbacks.onStatus('closed');
        this.emit({ t: 'closed', reason: 'Соединение со стендом потеряно (проверьте wrangler dev)' });
      }
    };
  }

  close(): void {
    this.closedByUser = true;
    this.ws?.close();
    this.ws = null;
  }

  sendCommand(command: Command): void {
    if (command.type === 'time_expired') return;
    this.send({ t: 'command', command });
  }

  sendLobbyCommand(_command: LobbyCommand): void {
    // Unused in sandbox
  }

  hurry(_target: string): void {}

  sendTomato(target: string): void {
    this.send({ t: 'tomato', target });
  }

  sendEmote(kind: 'phrase' | 'dice', text?: string): void {
    this.send({ t: 'emote', kind, ...(text ? { text } : {}) });
  }

  reset(layout?: SandboxLayout): void {
    this.send({ t: 'sandbox_reset', ...(layout ? { layout } : {}) });
  }

  trigger(mechanicId: string): void {
    this.send({ t: 'sandbox_trigger', mechanicId });
  }

  setActions(actions: number): void {
    this.send({ t: 'sandbox_actions', actions: Math.max(0, Math.min(20, Math.round(actions))) });
  }

  clearPending(): void {
    this.send({ t: 'sandbox_clear_pending' });
  }

  passTurnToMe(): void {
    this.send({ t: 'sandbox_pass_to_me' });
  }

  private send(message: SandboxClientMessage): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(message));
    const summary =
      message.t === 'command'
        ? `cmd:${message.command.type}`
        : message.t === 'sandbox_trigger'
          ? `trigger:${message.mechanicId}`
          : message.t === 'sandbox_reset'
            ? `reset:${message.layout ?? 'current'}`
            : message.t;
    this.callbacks.onWireLog({ dir: 'out', summary, at: Date.now() });
  }

  private handle(raw: string): void {
    if (raw === 'pong') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const result = SandboxServerMessageSchema.safeParse(parsed);
    if (!result.success) {
      console.error('[Sandbox] Invalid server message:', result.error);
      return;
    }
    const msg = result.data;
    switch (msg.t) {
      case 'sandbox_ready':
        this.emit({
          t: 'joined',
          you: { playerId: 'p1', token: 'sandbox', isHost: true },
          room: {
            code: 'SANDBOX',
            host: 'p1',
            mode: { kind: 'ffa' },
            hidden: false,
            anyLand: false,
            simplifiedDiscard: false,
            lethalExceedsDefense: false,
            slots: [],
            minPlayers: 2,
            maxPlayers: 4,
            started: true,
          },
        });
        this.callbacks.onReady(msg.layout, msg.mechanics);
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `ready:${msg.layout} (${msg.mechanics.length} мех.)`,
          at: Date.now(),
        });
        return;
      case 'snapshot':
        this.emit({ t: 'snapshot', view: msg.view, timer: msg.timer });
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `snapshot h=${msg.view.myHand.length} d=${msg.view.players.p1?.deckCount ?? 0} g=${msg.view.players.p1?.discard.length ?? 0}${msg.view.myPeek.length ? ` peek=${msg.view.myPeek.length}` : ''}${msg.view.pending ? ` pending=${msg.view.pending.askKind ?? msg.view.pending.kind}` : ''}`,
          at: Date.now(),
        });
        return;
      case 'events':
        this.emit({ t: 'events', events: msg.events });
        this.callbacks.onEvents(msg.events);
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `events: ${msg.events.map((e) => e.type).join(', ')}`,
          at: Date.now(),
        });
        return;
      case 'error':
        this.emit({ t: 'error', code: msg.code, message: msg.message });
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `error:${msg.code ?? ''} ${msg.message}`,
          at: Date.now(),
        });
        return;
      case 'tomato':
        this.emit({ t: 'tomato', from: msg.from, target: msg.target });
        return;
      case 'emote':
        this.emit({
          t: 'emote',
          from: msg.from,
          kind: msg.kind,
          ...(msg.text ? { text: msg.text } : {}),
          ...(msg.value !== undefined ? { value: msg.value } : {}),
        });
        return;
      default:
        return;
    }
  }
}
