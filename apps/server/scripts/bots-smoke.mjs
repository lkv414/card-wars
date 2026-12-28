// Stage-5 smoke: 2v2 «стенка» with three server bots. The human host keeps
// their hand and ends every own turn; bots must act through the same API.
import { PROTOCOL_VERSION } from './protocol-version.mjs';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:8787';
const WS_BASE = BASE.replace('http', 'ws');

function openClient(code) {
  const ws = new WebSocket(`${WS_BASE}/ws?code=${code}`);
  const queue = [];
  const waiters = [];
  let journal = [];
  ws.addEventListener('message', (event) => {
    if (String(event.data) === 'pong') return;
    const message = JSON.parse(String(event.data));
    if (message.t === 'snapshot') {
      if (message.journalDelta !== undefined) {
        journal = [...journal, ...message.journalDelta].slice(-500);
        message.view.journal = journal;
      } else {
        journal = [...(message.view.journal ?? [])];
      }
    }
    queue.push(message);
    for (const waiter of waiters.splice(0)) waiter();
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const send = (message) => ws.send(JSON.stringify(message));
  async function wait(predicate, label, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = queue.findIndex(predicate);
      if (index >= 0) return queue.splice(index, 1)[0];
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timeout: ${label}`);
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(finish);
          if (idx >= 0) waiters.splice(idx, 1);
          finish();
        }, Math.min(remaining, 200));
        waiters.push(finish);
      });
    }
  }
  return { ws, queue, ready, send, wait };
}

const assert = (condition, label) => {
  if (!condition) throw new Error(`FAIL: ${label}`);
  console.log(`  ok — ${label}`);
};

let code = process.env.SMOKE_CODE ?? String(Math.floor(1000 + Math.random() * 9000));
let client;
let joined;
for (let attempt = 0; attempt < 4; attempt++) {
  client = openClient(code);
  await client.ready;
  client.send({ t: 'join', code, nickname: 'Хост', protocolVersion: PROTOCOL_VERSION, create: true });
  const msg = await client.wait((m) => m.t === 'joined' || m.t === 'error', 'joined');
  if (msg.t === 'joined') {
    joined = msg;
    break;
  }
  if (msg.code === 'room_exists' && !process.env.SMOKE_CODE) {
    try { client.ws.close(); } catch { /* ignore */ }
    code = String(Math.floor(1000 + Math.random() * 9000));
    continue;
  }
  throw new Error(`FAIL: join rejected: ${msg.message}`);
}
if (!joined) throw new Error('FAIL: could not create unique bots smoke room');

const { ws, queue, send, wait } = client;
const me = joined.you.playerId;
console.log(`Комната ${code}, хост ${me}`);

for (let i = 0; i < 3; i++) send({ t: 'lobby_command', command: { type: 'add_bot' } });
send({ t: 'lobby_command', command: { type: 'set_mode', mode: { kind: 'teams', variant: 'wall' } } });
send({ t: 'lobby_command', command: { type: 'ready', ready: true } });
const lobby = await wait(
  (m) => m.t === 'lobby' && m.room.slots.filter(Boolean).length === 4 && m.room.slots.filter(Boolean).every((s) => s.ready),
  'lobby full & ready',
);
assert(lobby.room.mode.kind === 'teams' && lobby.room.mode.variant === 'wall', '2 на 2 «стенка»');
assert(lobby.room.slots.filter(Boolean).filter((s) => s.isBot).length === 3, 'три бота в слотах');

send({ t: 'lobby_command', command: { type: 'start' } });
let latest = null;
let endedTurns = 0;
let lastTurn = -1;
const deadline = Date.now() + 25_000;

while (Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (queue.length === 0) continue;
  let snapshot = null;
  while (queue.length > 0) {
    const item = queue.shift();
    if (item && item.t === 'snapshot') snapshot = item;
  }
  if (!snapshot) continue;
  latest = snapshot.view;
  if (latest.turn !== lastTurn) {
    lastTurn = latest.turn;
    const info = latest.order.map((pid) => {
      const p = latest.players[pid];
      return `${p.nickname}:${p.actions}a${p.battleReady ? 'R' : ''}${p.eliminated ? 'X' : ''}`;
    });
    console.log(`  [turn ${latest.turn}] active=${latest.activePlayers.join(',')} | ${info.join(' | ')}`);
  }

  if (latest.status === 'running' && latest.activePlayers.includes(me) && latest.phase === 'main') {
    const mine = latest.players[me];
    if (mine.freeDrawsRemaining > 0) {
      send({ t: 'command', command: { type: 'draw_free', player: me } });
    } else if (!mine.battleReady) {
      endedTurns++;
      send({ t: 'command', command: { type: 'go_battle', player: me } });
    }
  }
  if (latest.turn >= 4 || latest.status === 'finished') break;
}

assert(Boolean(latest), 'получен снапшот партии');
assert(latest.mode === 'teams' && latest.teamVariant === 'wall', 'режим 2 на 2 «стенка»');
assert(latest.activePlayers.length === 2, 'в ход команды активны двое');
assert(latest.status === 'running' || latest.status === 'finished', 'партия идёт');
assert(latest.turn >= 3, `сыграно ходов: ${latest.turn}`);
assert(latest.journal.some((line) => line.includes('Бот')), 'боты фигурируют в журнале');
assert(endedTurns >= 1, 'хост завершал свои ходы');

const botCreatures = Object.values(latest.players)
  .filter((p) => p.id !== me)
  .flatMap((p) => p.zones)
  .filter((zone) => zone.creature).length;
console.log(`  ботовых существ на поле: ${botCreatures}; ходов: ${latest.turn}`);
assert(latest.journal.some((line) => line.includes('готов к бою')), 'боты жмут готовность');

try { ws.close(); } catch { /* ignore */ }
console.log('\nBOTS SMOKE PASS — 2 на 2 с ботами идёт, боты действуют через сервер');
process.exit(0);
