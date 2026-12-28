import type {
  Command,
  GameEvent,
  LobbyCommand,
  LobbyView,
  PlayerView,
  TimerInfo,
} from '@card-wars/protocol';

export type TransportMode = 'online' | 'offline';

export type MatchTransportEvent =
  | { t: 'joined'; you: { playerId: string; token: string; isHost: boolean }; room: LobbyView }
  | { t: 'lobby'; room: LobbyView }
  | { t: 'snapshot'; view: PlayerView; timer: TimerInfo | null; journalDelta?: string[] }
  | { t: 'timer'; timer: TimerInfo }
  | { t: 'events'; events: GameEvent[] }
  | { t: 'tomato'; from: string; target: string }
  | { t: 'emote'; from: string; kind: 'phrase' | 'dice'; text?: string; value?: number }
  | { t: 'error'; code?: string; message: string }
  | { t: 'closed'; reason?: string };

export type MatchTransportListener = (event: MatchTransportEvent) => void;

export interface MatchTransport {
  readonly mode: TransportMode;
  connect(): void;
  close(): void;
  sendCommand(command: Command): void;
  sendLobbyCommand(command: LobbyCommand): void;
  hurry(target: string): void;
  sendTomato(target: string): void;
  sendEmote(kind: 'phrase' | 'dice', text?: string): void;
  onEvent(listener: MatchTransportListener): () => void;
}
