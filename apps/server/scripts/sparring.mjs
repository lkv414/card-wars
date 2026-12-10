// Sparring client for visual checks: joins the room, marks itself ready,
// keeps its hand and ends its turns automatically. The actual game logic and
// bot opponents live on the server (docs/NETWORK.md «Боты»).
import { PROTOCOL_VERSION } from './protocol-version.mjs';

const CODE = process.argv[2] ?? '3141';
const RAW_BASE = process.env.SMOKE_BASE ?? 'ws://127.0.0.1:8787/ws';
const WS_URL = RAW_BASE.startsWith('http')
  ? `${RAW_BASE.replace(/^http/, 'ws').replace(/\/$/, '')}/ws`
  : RAW_BASE;

const ws = new WebSocket(`${WS_URL}?code=${CODE}`);
const queue = [];
const waiters = [];
ws.addEventListener('message', (event) => {
  if (String(event.data) === 'pong') return;
  queue.push(JSON.parse(String(event.data)));
  for (const waiter of waiters.splice(0)) waiter();
});
const send = (message) => ws.send(JSON.stringify(message));

async function wait(predicate, label, timeoutMs = 240_000) {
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
      }, Math.min(remaining, 250));
      waiters.push(finish);
    });
  }
}

const you = await new Promise((resolve, reject) => {
  ws.addEventListener('open', () =>
    send({ t: 'join', code: CODE, nickname: 'Спарринг-бот', protocolVersion: PROTOCOL_VERSION }),
  );
  ws.addEventListener('error', reject);
  wait((m) => m.t === 'joined' || m.t === 'error', 'joined').then((m) => {
    if (m.t === 'error') reject(new Error(m.message));
    else resolve(m.you);
  }, reject);
});

console.log(`bot joined room ${CODE} as ${you.playerId} (host=${you.isHost}); waiting for a partner…`);
await wait(
  (m) => m.t === 'lobby' && m.room.slots.filter(Boolean).length >= 2,
  'partner',
);
send({ t: 'lobby_command', command: { type: 'ready', ready: true } });
console.log('partner found; ready. Waiting for the host to start…');

let keptHand = false;
let mainTicks = 0;
const loop = setInterval(() => {
  const snapshot = [...queue].reverse().find((m) => m.t === 'snapshot');
  if (!snapshot) return;

  if (snapshot.view.status === 'mulligan' && !keptHand) {
    keptHand = true;
    send({ t: 'command', command: { type: 'keep_hand', player: you.playerId } });
    console.log('kept hand');
    return;
  }
  if (snapshot.view.status !== 'running') return;

  if (snapshot.view.pending?.player === you.playerId && snapshot.view.pending.kind === 'optional') {
    send({ t: 'command', command: { type: 'resolve_choice', player: you.playerId, answer: { proceed: false } } });
    return;
  }

  if (snapshot.view.activePlayers.includes(you.playerId) && snapshot.view.phase === 'main') {
    mainTicks++;
    if (mainTicks >= 2) {
      mainTicks = 0;
      send({ t: 'command', command: { type: 'go_battle', player: you.playerId } });
    }
  } else {
    mainTicks = 0;
  }
}, 900);

setTimeout(() => {
  clearInterval(loop);
  try { ws.close(); } catch { /* ignore */ }
  process.exit(0);
}, 600_000);
