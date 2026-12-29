import type { Command, LobbyCommand } from '@card-wars/protocol';
import { LocalMatchEngine, type OfflineMatchAutosave } from './LocalMatchEngine';
import type { MatchTransportEvent } from './types';

export type WorkerInbound =
  | { t: 'init'; nickname: string; autoAddBot?: boolean; tutorial?: boolean; code?: string }
  | { t: 'restore'; saved: OfflineMatchAutosave }
  | { t: 'command'; command: Command }
  | { t: 'lobby_command'; command: LobbyCommand }
  | { t: 'emote'; kind: 'phrase' | 'dice'; text?: string }
  | { t: 'tomato'; target: string }
  | { t: 'close' };

export type WorkerOutbound =
  | { t: 'event'; event: MatchTransportEvent }
  | { t: 'autosave'; saved: OfflineMatchAutosave | null };

const BOT_STEP_DELAY_MS = 450;

let engine: LocalMatchEngine | null = null;
let botTimer: ReturnType<typeof setTimeout> | null = null;

function post(msg: WorkerOutbound): void {
  self.postMessage(msg);
}

function clearBotTimer(): void {
  if (botTimer !== null) {
    clearTimeout(botTimer);
    botTimer = null;
  }
}

function scheduleBotLoop(): void {
  clearBotTimer();
  if (!engine || !engine.hasPendingBotAction()) return;
  botTimer = setTimeout(() => {
    botTimer = null;
    if (!engine) return;
    const acted = engine.stepBot();
    if (acted && engine.hasPendingBotAction()) {
      scheduleBotLoop();
    }
  }, BOT_STEP_DELAY_MS);
}

self.onmessage = (e: MessageEvent<WorkerInbound>) => {
  const msg = e.data;
  switch (msg.t) {
    case 'init': {
      clearBotTimer();
      engine = new LocalMatchEngine(
        msg.nickname,
        (event) => post({ t: 'event', event }),
        (saved) => post({ t: 'autosave', saved }),
        msg.code ?? '0000',
      );
      engine.startSession(msg.autoAddBot, msg.tutorial);
      scheduleBotLoop();
      return;
    }
    case 'restore': {
      clearBotTimer();
      engine = new LocalMatchEngine(
        'Игрок',
        (event) => post({ t: 'event', event }),
        (saved) => post({ t: 'autosave', saved }),
      );
      if (engine.restoreAutosave(msg.saved)) {
        scheduleBotLoop();
      } else {
        post({ t: 'event', event: { t: 'error', message: 'Не удалось восстановить сохранённую партию' } });
      }
      return;
    }
    case 'lobby_command': {
      engine?.handleLobbyCommand(msg.command);
      scheduleBotLoop();
      return;
    }
    case 'command': {
      engine?.handleCommand(msg.command);
      scheduleBotLoop();
      return;
    }
    case 'emote': {
      if (msg.kind === 'dice') {
        const value = 1 + Math.floor(Math.random() * 6);
        post({ t: 'event', event: { t: 'emote', from: 'local-host', kind: 'dice', value } });
      } else if (msg.text) {
        post({ t: 'event', event: { t: 'emote', from: 'local-host', kind: 'phrase', text: msg.text } });
      }
      return;
    }
    case 'tomato': {
      post({ t: 'event', event: { t: 'tomato', from: 'local-host', target: msg.target } });
      return;
    }
    case 'close': {
      clearBotTimer();
      engine = null;
      return;
    }
  }
};
