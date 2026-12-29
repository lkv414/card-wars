import type { Command, LobbyCommand } from '@card-wars/protocol';
import { clearOfflineMatchState, saveOfflineMatchState } from '../profile/storage';
import type { OfflineMatchAutosave } from './LocalMatchEngine';
import type { WorkerInbound, WorkerOutbound } from './localMatch.worker';
import type { MatchTransport, MatchTransportEvent, MatchTransportListener } from './types';

export class LocalBotWorkerTransport implements MatchTransport {
  readonly mode = 'offline' as const;
  private worker: Worker | null = null;
  private listeners = new Set<MatchTransportListener>();

  constructor(
    private options: {
      nickname: string;
      autoAddBot?: boolean;
      tutorial?: boolean;
      code?: string;
      restore?: OfflineMatchAutosave | null;
    },
  ) {}

  onEvent(listener: MatchTransportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: MatchTransportEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private post(msg: WorkerInbound): void {
    this.worker?.postMessage(msg);
  }

  connect(): void {
    this.terminateWorker();
    const worker = new Worker(new URL('./localMatch.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;

    worker.onmessage = (e: MessageEvent<WorkerOutbound>) => {
      const msg = e.data;
      if (msg.t === 'autosave') {
        if (msg.saved) void saveOfflineMatchState(msg.saved);
        else void clearOfflineMatchState();
        return;
      }
      this.emit(msg.event);
    };

    worker.onmessageerror = () => {
      this.emit({ t: 'error', message: 'Ошибка чтения сообщения от локального движка ботов' });
    };

    worker.onerror = (err) => {
      this.emit({ t: 'error', message: err.message || 'Ошибка локального движка ботов' });
      this.terminateWorker();
      this.emit({ t: 'closed', reason: 'Локальный движок остановлен из-за ошибки' });
    };

    if (this.options.restore) {
      this.post({ t: 'restore', saved: this.options.restore });
    } else {
      this.post({
        t: 'init',
        nickname: this.options.nickname,
        autoAddBot: this.options.autoAddBot,
        tutorial: this.options.tutorial,
        code: this.options.code,
      });
    }
  }

  private terminateWorker(): void {
    if (!this.worker) return;
    const w = this.worker;
    this.worker = null;
    w.onmessage = null;
    w.onmessageerror = null;
    w.onerror = null;
    try {
      w.postMessage({ t: 'close' } satisfies WorkerInbound);
    } catch {
      // ignore closed worker
    }
    w.terminate();
  }

  close(): void {
    this.terminateWorker();
    this.listeners.clear();
  }

  sendCommand(command: Command): void {
    this.post({ t: 'command', command });
  }

  sendLobbyCommand(command: LobbyCommand): void {
    this.post({ t: 'lobby_command', command });
  }

  hurry(): void {
    // Bots act automatically with natural delay
  }

  sendTomato(target: string): void {
    this.post({ t: 'tomato', target });
  }

  sendEmote(kind: 'phrase' | 'dice', text?: string): void {
    this.post({ t: 'emote', kind, ...(text ? { text } : {}) });
  }
}
