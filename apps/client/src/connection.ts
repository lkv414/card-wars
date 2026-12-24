import { PROTOCOL_VERSION, ServerMessageSchema } from '@card-wars/protocol';
import type { ClientMessage, Command, LobbyCommand } from '@card-wars/protocol';
import { emitEmote, patchConnection, pushEvents, setConnectionSink, showHint, triggerTomato, useGame } from './store';
import { makeRoomCode } from './roomCode';

const REJECT_RU: Record<string, string> = {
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

// Thin WebSocket client: sends commands, replaces the whole view on every
// snapshot (docs/TECH.md «Протокол»). No game logic lives here.

export class GameConnection {
  private ws: WebSocket | null = null;
  private closedByUser = false;

  constructor(
    private code: string,
    private nickname: string,
    private create = false,
  ) {}

  connect(): void {
    const token = sessionStorage.getItem(`cw-token-${this.code}`) ?? undefined;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?code=${this.code}`);
    this.ws = ws;
    ws.onopen = () => {
      this.send({
        t: 'join',
        code: this.code,
        nickname: this.nickname,
        token,
        protocolVersion: PROTOCOL_VERSION,
        ...(this.create ? { create: true } : {}),
      });
    };
    ws.onmessage = (event) => this.handle(String(event.data));
    ws.onclose = () => {
      if (!this.closedByUser) {
        patchConnection({ status: 'closed', error: { message: 'Соединение потеряно' } });
      }
    };
    setConnectionSink({
      sendCommand: (command: Command) => {
        if (command.type === 'time_expired') return;
        this.send({ t: 'command', command });
      },
      lobbyCommand: (command: LobbyCommand) => this.send({ t: 'lobby_command', command }),
      hurry: (target: string) => this.send({ t: 'hurry', player: this.safePlayerId(), target }),
      sendTomato: (target: string) => this.send({ t: 'tomato', target }),
      sendEmote: (kind: 'phrase' | 'dice', text?: string) => this.send({ t: 'emote', kind, ...(text ? { text } : {}) }),
    });
  }

  close(): void {
    this.closedByUser = true;
    this.ws?.close();
  }

  private safePlayerId(): string {
    return useGame.getState().you?.playerId ?? '';
  }

  send(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private handle(raw: string): void {
    if (raw === 'pong') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    // zod — только на границе (docs/TECH.md): серверные сообщения валидируются.
    const result = ServerMessageSchema.safeParse(parsed);
    if (!result.success) { console.error('[Protocol] Server message validation error:', result.error); return; }
    const message = result.data;
    switch (message.t) {
      case 'joined':
        sessionStorage.setItem(`cw-token-${this.code}`, message.you.token);
        if (this.create) {
          this.create = false;
          history.replaceState(null, '', `/play/${this.code}`);
        }
        patchConnection({
          you: message.you,
          lobby: message.room,
          status: message.room.started ? 'match' : 'lobby',
          error: null,
        });
        return;
      case 'lobby':
        patchConnection({
          lobby: message.room,
          status: message.room.started ? 'match' : 'lobby',
          error: null,
          ...(!message.room.started ? { view: null, timer: null, eventsLog: [] } : {}),
        });
        return;
      case 'snapshot': {
        const prevJournal = useGame.getState().view?.journal ?? [];
        const nextView =
          message.journalDelta !== undefined
            ? { ...message.view, journal: [...prevJournal, ...message.journalDelta].slice(-500) }
            : message.view;
        patchConnection({ view: nextView, timer: message.timer, status: 'match', error: null });
        return;
      }
      case 'timer':
        patchConnection({ timer: message.timer });
        return;
      case 'error': {
        if (message.code === 'room_exists' && this.create) {
          this.create = false;
          location.replace(`/play/${makeRoomCode()}?create=1`);
          return;
        }
        const localized = (message.code && REJECT_RU[message.code]) || message.message;
        showHint(localized);
        return;
      }
      case 'events':
        pushEvents(message.events);
        return;
      case 'tomato':
        triggerTomato(message.from, message.target);
        return;
      case 'emote': {
        if (message.kind === 'dice') {
          const nick = useGame.getState().view?.players[message.from]?.nickname ?? message.from;
          emitEmote(message.from, `Кубик d6: ${message.value ?? 1}`);
          showHint(`${nick} выбросил на d6: ${message.value ?? 1}`);
        } else if (message.text) {
          emitEmote(message.from, message.text);
        }
        return;
      }
      case 'finished':
        return; // финал виден через снапшот
    }
  }
}
