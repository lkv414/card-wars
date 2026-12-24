import {
  SandboxServerMessageSchema,
  type Command,
  type GameEvent,
  type SandboxClientMessage,
  type SandboxLayout,
  type SandboxMechanicMeta,
} from '@card-wars/protocol';
import { emitEmote, patchConnection, pushEvents, setConnectionSink, showHint, triggerTomato } from '../store';

export interface SandboxStateCallbacks {
  onReady: (layout: SandboxLayout, mechanics: SandboxMechanicMeta[]) => void;
  onStatus: (status: 'connecting' | 'connected' | 'closed') => void;
  onWireLog: (entry: { dir: 'in' | 'out'; summary: string; at: number }) => void;
  onEvents: (events: GameEvent[]) => void;
}

/**
 * Thin WebSocket client for the strictly local `/ws-sandbox` server endpoint.
 * Wires the shared store connection sink so real `<Scene />` and `<Hud />`
 * send authentic `ClientCommand` messages straight into `packages/domain`.
 */
export class SandboxConnection {
  private ws: WebSocket | null = null;
  private closedByUser = false;

  constructor(
    private sessionId: string,
    private callbacks: SandboxStateCallbacks,
  ) {}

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
        showHint('Соединение со стендом потеряно (проверьте wrangler dev)');
      }
    };

    setConnectionSink({
      sendCommand: (command: Command) => {
        if (command.type === 'time_expired') return;
        this.send({ t: 'command', command });
      },
      lobbyCommand: () => {
        // Lobby commands are unused in sandbox.
      },
      hurry: () => {},
      sendTomato: (target: string) => this.send({ t: 'tomato', target }),
      sendEmote: (kind: 'phrase' | 'dice', text?: string) =>
        this.send({ t: 'emote', kind, ...(text ? { text } : {}) }),
    });
  }

  close(): void {
    this.closedByUser = true;
    this.ws?.close();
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
        patchConnection({
          you: { playerId: 'p1', token: 'sandbox', isHost: true },
          status: 'match',
          error: null,
        });
        this.callbacks.onReady(msg.layout, msg.mechanics);
        this.callbacks.onWireLog({ dir: 'in', summary: `ready:${msg.layout} (${msg.mechanics.length} мех.)`, at: Date.now() });
        return;
      case 'snapshot':
        patchConnection({
          view: msg.view,
          timer: msg.timer,
          status: 'match',
          error: null,
        });
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `snapshot h=${msg.view.myHand.length} d=${msg.view.players.p1?.deckCount ?? 0} g=${msg.view.players.p1?.discard.length ?? 0}${msg.view.myPeek.length ? ` peek=${msg.view.myPeek.length}` : ''}${msg.view.pending ? ` pending=${msg.view.pending.askKind ?? msg.view.pending.kind}` : ''}`,
          at: Date.now(),
        });
        return;
      case 'events':
        pushEvents(msg.events);
        this.callbacks.onEvents(msg.events);
        this.callbacks.onWireLog({
          dir: 'in',
          summary: `events: ${msg.events.map((e) => e.type).join(', ')}`,
          at: Date.now(),
        });
        return;
      case 'error':
        showHint(msg.message);
        this.callbacks.onWireLog({ dir: 'in', summary: `error:${msg.code ?? ''} ${msg.message}`, at: Date.now() });
        return;
      case 'tomato':
        triggerTomato(msg.from, msg.target);
        return;
      case 'emote':
        if (msg.kind === 'dice') {
          emitEmote(msg.from, `Кубик d6: ${msg.value ?? 1}`);
        } else if (msg.text) {
          emitEmote(msg.from, msg.text);
        }
        return;
      default:
        return;
    }
  }
}
