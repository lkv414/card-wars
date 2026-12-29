import { create } from 'zustand';
import type {
  Command,
  GameEvent,
  LobbyCommand,
  LobbyView,
  PlayerView,
  TimerInfo,
} from '@card-wars/protocol';
import {
  LocalBotWorkerTransport,
  WebSocketTransport,
  type MatchTransport,
  type OfflineMatchAutosave,
  type TransportMode,
} from '../transport';

let activeTransport: MatchTransport | null = null;
let unsubscribeTransport: (() => void) | null = null;
let hintTimer: ReturnType<typeof setTimeout> | null = null;

export interface ConnectionStore {
  mode: TransportMode | null;
  status: 'idle' | 'connecting' | 'lobby' | 'match' | 'closed';
  you: { playerId: string; token: string; isHost: boolean; spectator?: boolean } | null;
  lobby: LobbyView | null;
  view: PlayerView | null;
  timer: TimerInfo | null;
  error: { code?: string; message: string } | null;
  hint: string | null;
  eventsLog: GameEvent[];
  lastEventsSeq: number;

  connectOnline: (code: string, nickname: string, create?: boolean, spectate?: boolean) => void;
  connectOffline: (options: {
    nickname: string;
    autoAddBot?: boolean;
    tutorial?: boolean;
    code?: string;
    restore?: OfflineMatchAutosave | null;
  }) => void;
  connectCustomTransport: (transport: MatchTransport) => void;
  disconnect: () => void;
  sendCommand: (command: Command) => void;
  sendLobbyCommand: (command: LobbyCommand) => void;
  hurry: (target: string) => void;
  sendTomato: (target: string) => void;
  sendEmote: (kind: 'phrase' | 'dice', text?: string) => void;
  showHint: (message: string) => void;
}

function detach(): void {
  unsubscribeTransport?.();
  unsubscribeTransport = null;
  activeTransport?.close();
  activeTransport = null;
}

function bindTransport(
  transport: MatchTransport,
  set: (fn: (s: ConnectionStore) => Partial<ConnectionStore>) => void,
  showHint: (msg: string) => void,
): void {
  detach();
  activeTransport = transport;
  set(() => ({
    mode: transport.mode,
    status: 'connecting',
    you: null,
    lobby: null,
    view: null,
    timer: null,
    error: null,
    hint: null,
    eventsLog: [],
    lastEventsSeq: 0,
  }));

  unsubscribeTransport = transport.onEvent((event) => {
    switch (event.t) {
      case 'joined':
        set(() => ({
          you: event.you,
          lobby: event.room,
          status: event.room.started ? 'match' : 'lobby',
          error: null,
        }));
        return;
      case 'lobby':
        set(() => ({
          lobby: event.room,
          status: event.room.started ? 'match' : 'lobby',
          error: null,
          ...(!event.room.started ? { view: null, timer: null, eventsLog: [] } : {}),
        }));
        return;
      case 'snapshot':
        set((s) => {
          const prevJournal = s.view?.journal ?? [];
          const nextView =
            event.journalDelta !== undefined
              ? { ...event.view, journal: [...prevJournal, ...event.journalDelta].slice(-500) }
              : event.view;
          return {
            view: nextView,
            timer: event.timer,
            status: 'match',
            error: null,
          };
        });
        return;
      case 'timer':
        set(() => ({ timer: event.timer }));
        return;
      case 'events':
        set((s) => ({
          eventsLog: [...s.eventsLog.slice(-60), ...event.events],
          lastEventsSeq: s.lastEventsSeq + event.events.length,
        }));
        return;
      case 'error':
        set(() => ({ error: { code: event.code, message: event.message } }));
        showHint(event.message);
        return;
      case 'closed':
        set(() => ({
          status: 'closed',
          error: event.reason ? { message: event.reason } : null,
        }));
        return;
      case 'tomato':
      case 'emote':
        return; // consumed via direct listener or UI layer
    }
  });

  transport.connect();
}

export const useConnectionStore = create<ConnectionStore>((set, get) => ({
  mode: null,
  status: 'idle',
  you: null,
  lobby: null,
  view: null,
  timer: null,
  error: null,
  hint: null,
  eventsLog: [],
  lastEventsSeq: 0,

  showHint: (message) => {
    if (hintTimer) clearTimeout(hintTimer);
    set({ hint: message });
    hintTimer = setTimeout(() => {
      if (get().hint === message) {
        set({ hint: null });
      }
    }, 3200);
  },

  connectOnline: (code, nickname, create = false, spectate = false) => {
    const transport = new WebSocketTransport(code, nickname, create, spectate);
    bindTransport(transport, set, get().showHint);
  },

  connectOffline: (options) => {
    const transport = new LocalBotWorkerTransport(options);
    bindTransport(transport, set, get().showHint);
  },

  connectCustomTransport: (transport) => {
    bindTransport(transport, set, get().showHint);
  },

  disconnect: () => {
    detach();
    set({
      mode: null,
      status: 'idle',
      you: null,
      lobby: null,
      view: null,
      timer: null,
      error: null,
      hint: null,
      eventsLog: [],
    });
  },

  sendCommand: (command) => activeTransport?.sendCommand(command),
  sendLobbyCommand: (command) => activeTransport?.sendLobbyCommand(command),
  hurry: (target) => activeTransport?.hurry(target),
  sendTomato: (target) => activeTransport?.sendTomato(target),
  sendEmote: (kind, text) => activeTransport?.sendEmote(kind, text),
}));

export function subscribeTransportEvents(
  listener: Parameters<MatchTransport['onEvent']>[0],
): (() => void) | null {
  return activeTransport ? activeTransport.onEvent(listener) : null;
}
