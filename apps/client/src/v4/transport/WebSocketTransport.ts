import { PROTOCOL_VERSION, ServerMessageSchema } from '@card-wars/protocol';
import type { ClientMessage, Command, LobbyCommand } from '@card-wars/protocol';
import { makeRoomCode } from '../../roomCode';
import type { MatchTransport, MatchTransportEvent, MatchTransportListener } from './types';

export const REJECT_RU: Record<string, string> = {
  match_not_running: 'Матч сейчас не идёт',
  match_finished: 'Матч уже завершён',
  not_your_turn: 'Сейчас не ваш ход',
  wrong_phase: 'Действие недоступно в эту фазу',
  card_not_in_hand: 'Карта не найдена в руке',
  card_not_in_play: 'Карта не на поле боя',
  card_has_no_floop: 'У этой карты нет активной способности',
  insufficient_actions: 'Недостаточно жетонов действий',
  land_requirement_not_met: 'Не хватает нужных земель под контролем',
  slot_mismatch: 'Карту нельзя положить в этот слот',
  land_frozen: 'Земля заморожена — сначала разморозьте её',
  zone_not_frozen: 'Эта земля не заморожена',
  unfreeze_card_invalid: 'Этой картой нельзя разморозить землю',
  already_flipped: 'Карта уже флюпнута',
  already_surrendered: 'Вы уже сдались',
  floop_forbidden_first_turn: 'В первый ход нельзя использовать Флюп',
  deck_empty: 'Колода пуста',
  free_draw_unavailable: 'Бесплатная карта в этом ходу уже взята',
  discard_not_allowed: 'Сброс доступен при включённом «Упрощённом сбросе» в лобби',
  mulligan_unavailable: 'Муллиган уже недоступен',
  invalid_card_type: 'Неподходящий тип карты',
  invalid_target: 'Недопустимая цель',
  target_required: 'Нужно выбрать цель',
  invalid_choice: 'Неверный выбор',
  choice_pending: 'Сначала завершите текущий выбор способности',
  no_pending_choice: 'Сейчас нет ожидающего выбора',
  not_your_choice: 'Сейчас выбирает другой игрок',
  ability_already_used: 'Способность уже использована в этот ход',
  hero_has_no_ability: 'У этого героя нет активной способности',
  ability_suppressed: 'Способности этой карты подавлены',
  condition_not_met: 'Условие способности не выполнено',
  spells_banned: 'Заклинания запрещены в этот ход',
};

export class WebSocketTransport implements MatchTransport {
  readonly mode = 'online' as const;
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private playerId = '';
  private listeners = new Set<MatchTransportListener>();

  constructor(
    private code: string,
    private nickname: string,
    private create = false,
  ) {}

  onEvent(listener: MatchTransportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: MatchTransportEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  connect(): void {
    const token = sessionStorage.getItem(`cw-token-${this.code}`) ?? undefined;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?code=${this.code}`);
    this.ws = ws;

    ws.onopen = () => {
      this.sendRaw({
        t: 'join',
        code: this.code,
        nickname: this.nickname,
        token,
        protocolVersion: PROTOCOL_VERSION,
        ...(this.create ? { create: true } : {}),
      });
    };

    ws.onmessage = (event) => this.handleMessage(String(event.data));
    ws.onclose = () => {
      if (!this.closedByUser) {
        this.emit({ t: 'closed', reason: 'Соединение потеряно' });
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
    this.sendRaw({ t: 'command', command });
  }

  sendLobbyCommand(command: LobbyCommand): void {
    this.sendRaw({ t: 'lobby_command', command });
  }

  hurry(target: string): void {
    this.sendRaw({ t: 'hurry', player: this.playerId, target });
  }

  sendTomato(target: string): void {
    this.sendRaw({ t: 'tomato', target });
  }

  sendEmote(kind: 'phrase' | 'dice', text?: string): void {
    this.sendRaw({ t: 'emote', kind, ...(text ? { text } : {}) });
  }

  private sendRaw(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private handleMessage(raw: string): void {
    if (raw === 'pong') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const result = ServerMessageSchema.safeParse(parsed);
    if (!result.success) {
      console.error('[Protocol] Server message validation error:', result.error);
      return;
    }
    const msg = result.data;
    switch (msg.t) {
      case 'joined':
        this.playerId = msg.you.playerId;
        sessionStorage.setItem(`cw-token-${this.code}`, msg.you.token);
        if (this.create) {
          this.create = false;
          history.replaceState(null, '', `/play/${this.code}`);
        }
        this.emit({ t: 'joined', you: msg.you, room: msg.room });
        return;
      case 'lobby':
        this.emit({ t: 'lobby', room: msg.room });
        return;
      case 'snapshot':
        this.emit({
          t: 'snapshot',
          view: msg.view,
          timer: msg.timer,
          journalDelta: msg.journalDelta,
        });
        return;
      case 'timer':
        this.emit({ t: 'timer', timer: msg.timer });
        return;
      case 'events':
        this.emit({ t: 'events', events: msg.events });
        return;
      case 'tomato':
        this.emit({ t: 'tomato', from: msg.from, target: msg.target });
        return;
      case 'emote':
        this.emit({
          t: 'emote',
          from: msg.from,
          kind: msg.kind,
          text: msg.text,
          value: msg.value,
        });
        return;
      case 'error': {
        if (msg.code === 'room_exists' && this.create) {
          this.create = false;
          location.replace(`/play/${makeRoomCode()}?create=1`);
          return;
        }
        const message = (msg.code && REJECT_RU[msg.code]) || msg.message;
        this.emit({ t: 'error', code: msg.code, message });
        return;
      }
      case 'finished':
        return;
    }
  }
}
