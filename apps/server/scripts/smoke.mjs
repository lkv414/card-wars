// Stage-5 smoke: a full scripted match over real WebSockets against wrangler dev.
// Two connections act as the "two browser tabs" (docs/TECH.md, этапы 2/5):
// lobby → ready → start → match → pause/reconnect → finish.
import { cards } from '@card-wars/content';
import { PROTOCOL_VERSION } from './protocol-version.mjs';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:8787';
const WS_BASE = BASE.replace('http', 'ws');

function connect(code, name) {
  const ws = new WebSocket(`${WS_BASE}/ws?code=${code}`);
  const queue = [];
  const waiters = [];
  let journal = [];
  let pongs = 0;
  ws.addEventListener('message', (event) => {
    if (String(event.data) === 'pong') {
      pongs++;
      for (const waiter of waiters.splice(0)) waiter();
      return;
    }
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
  async function wait(predicate, label, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = queue.findIndex(predicate);
      if (index >= 0) return queue.splice(index, 1)[0];
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`timeout waiting: ${label}; have: ${queue.map((m) => m.t).join(',')}`);
      }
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
  async function waitPong(timeoutMs = 5_000) {
    const startPongs = pongs;
    ws.send('ping');
    const deadline = Date.now() + timeoutMs;
    while (pongs === startPongs) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timeout waiting: pong');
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
  function send(message) {
    ws.send(JSON.stringify(message));
  }
  return { ws, ready, wait, waitPong, send, name };
}

const assert = (condition, label) => {
  if (!condition) throw new Error(`FAIL: ${label}`);
  console.log(`  ok — ${label}`);
};

let code = process.env.SMOKE_CODE ?? String(Math.floor(1000 + Math.random() * 9000));
let a;
let joinedA;
for (let attempt = 0; attempt < 4; attempt++) {
  a = connect(code, 'Вкладка A');
  await a.ready;
  a.send({ t: 'join', code, nickname: 'Бимо', protocolVersion: PROTOCOL_VERSION, create: true });
  const msg = await a.wait((m) => m.t === 'joined' || m.t === 'error', 'A joined');
  if (msg.t === 'joined') {
    joinedA = msg;
    break;
  }
  if (msg.code === 'room_exists' && !process.env.SMOKE_CODE) {
    try { a.ws.close(); } catch { /* ignore */ }
    code = String(Math.floor(1000 + Math.random() * 9000));
    continue;
  }
  throw new Error(`FAIL: A join rejected: ${msg.message}`);
}
if (!joinedA) throw new Error('FAIL: could not create unique smoke room');

console.log(`Комната ${code}`);
await a.waitPong();
assert(true, 'heartbeat ping -> pong');

const b = connect(code, 'Вкладка B');
await b.ready;

assert(joinedA.you.isHost === true, 'первый вошедший — хост');
assert(joinedA.room.slots.filter(Boolean).length === 1, 'в лобби один слот');

b.send({ t: 'join', code, nickname: 'Билли', protocolVersion: PROTOCOL_VERSION });
const joinedB = await b.wait((m) => m.t === 'joined', 'B joined');
assert(joinedB.you.isHost === false, 'второй — не хост');
const lobbyA = await a.wait(
  (m) => m.t === 'lobby' && m.room.slots.filter(Boolean).length === 2,
  'A видит обоих в лобби',
);
assert(lobbyA.room.slots.filter(Boolean).every((s) => s.deck !== null), 'колоды по умолчанию видны');

a.send({ t: 'lobby_command', command: { type: 'ready', ready: true } });
b.send({ t: 'lobby_command', command: { type: 'ready', ready: true } });
await a.wait(
  (m) => m.t === 'lobby' && m.room.slots.filter(Boolean).every((s) => s.ready),
  'все готовы',
);
a.send({ t: 'lobby_command', command: { type: 'start' } });

const snapA1 = await a.wait((m) => m.t === 'snapshot' && m.view.status === 'running', 'снапшот старта матча у A');
const snapB1 = await b.wait((m) => m.t === 'snapshot' && m.view.status === 'running', 'снапшот старта матча у B');
assert(snapB1.view.players[joinedA.you.playerId].handCount === 5, 'рука A = 5 (только счётчик)');
assert(snapA1.view.mode === 'ffa' && snapA1.view.activePlayers.length === 1, 'режим FFA, один активный');
assert(snapA1.view.turn === 1 && snapA1.view.activePlayer === joinedA.you.playerId, 'первый ход у A');
assert(snapA1.view.players[joinedA.you.playerId].freeDrawsRemaining === 1, 'доступен ручной бесплатный добор у A');
assert(snapA1.view.players[joinedA.you.playerId].canMulligan === true, 'доступен опциональный муллиган у A');
assert(snapA1.view.journal.length > 0, 'журнал заполнен');

// утечка: id карт руки A не встречаются в виде B
const jsonB = JSON.stringify(snapB1);
for (const card of snapA1.view.myHand) {
  assert(!jsonB.includes(card.instanceId), `карта ${card.instanceId} руки A не утекла к B`);
}

const findPlayableCreature = (hand) =>
  hand.find((c) => {
    const meta = cards.find((x) => x.id === c.cardId);
    const effCost = c.effectiveCost ?? meta?.cost ?? 99;
    if (meta?.type !== 'creature' || effCost > 2) return false;
    return !meta.abilities?.some(
      (ab) => ab.trigger === 'on_enters_play' && (ab.optional || (ab.targets?.length ?? 0) > 0),
    );
  });

// Ручной бесплатный добор в начале хода (0 ОД)
a.send({ t: 'command', command: { type: 'draw_free', player: joinedA.you.playerId } });
const snapA2 = await a.wait(
  (m) => m.t === 'snapshot' && m.view.players[joinedA.you.playerId].freeDrawsRemaining === 0,
  'бесплатный добор выполнен (A)',
);
assert(snapA2.view.players[joinedA.you.playerId].handCount === 6, 'в руке A стало 6 карт');
assert(snapA2.view.players[joinedA.you.playerId].actions === 2, 'ОД не списано за бесплатный добор');

// A играет доступное существо (или здание/доп. карту, если рука полностью из заклинаний после муллигана)
const handCard = findPlayableCreature(snapA2.view.myHand);
if (handCard) {
  const meta = cards.find((x) => x.id === handCard.cardId);
  const itsCost = handCard.effectiveCost ?? meta.cost;
  a.send({ t: 'command', command: { type: 'play_card', player: joinedA.you.playerId, instanceId: handCard.instanceId, zone: 0 } });
  const snapA3 = await a.wait((m) => m.t === 'snapshot' && m.view.players[joinedA.you.playerId].zones[0].creature, 'существо в зоне 1');
  assert(snapA3.view.players[joinedA.you.playerId].actions === 2 - itsCost, 'действие списано');
} else {
  a.send({ t: 'command', command: { type: 'draw_extra', player: joinedA.you.playerId } });
  const snapA3 = await a.wait((m) => m.t === 'snapshot' && m.view.players[joinedA.you.playerId].actions === 1, 'доп. карта взята');
  assert(snapA3.view.players[joinedA.you.playerId].actions === 1, 'действие списано на добор');
}

// B пытается послать команду за A — отклон
b.send({ t: 'command', command: { type: 'go_battle', player: joinedA.you.playerId } });
await b.wait((m) => m.t === 'error' && m.message.includes('другого игрока'), 'команда за другого отклонена');

// A пытается послать серверную команду time_expired — отклон
a.send({ t: 'command', command: { type: 'time_expired', player: joinedA.you.playerId } });
await a.wait((m) => m.t === 'error' && m.code === 'forbidden_command', 'клиентский time_expired отклонён');

// A заканчивает ход → ход B; A жмёт «Поторопить» на таймер B
a.send({ t: 'command', command: { type: 'go_battle', player: joinedA.you.playerId } });
const snapB2 = await b.wait((m) => m.t === 'snapshot' && m.view.activePlayer === joinedB.you.playerId, 'ход перешёл к B');
assert(snapB2.view.turn === 2, 'ход 2');
a.send({ t: 'hurry', player: joinedA.you.playerId, target: joinedB.you.playerId });
const timerMsg = await a.wait(
  (m) => m.t === 'timer' && m.timer.timers.some((t) => t.player === joinedB.you.playerId && t.running),
  'таймер B запущен',
);
const firstRemaining = timerMsg.timer.timers.find((t) => t.player === joinedB.you.playerId).remainingMs;
assert(firstRemaining > 80_000, `таймер ~90 с (${Math.round(firstRemaining / 1000)} с)`);

// спам «Поторопить» ускоряет
a.send({ t: 'hurry', player: joinedA.you.playerId, target: joinedB.you.playerId });
const timer2 = await a.wait(
  (m) =>
    m.t === 'timer' &&
    m.timer.timers.some((t) => t.player === joinedB.you.playerId && t.running),
  'повторное ускорение',
);
const secondRemaining = timer2.timer.timers.find((t) => t.player === joinedB.you.playerId).remainingMs;
assert(secondRemaining <= firstRemaining, 'остаток не сброшен');

// обрыв B: партия на паузу, реконнект по токену — пауза снята
b.ws.close();
const pausedSnap = await a.wait((m) => m.t === 'snapshot' && m.timer?.paused === true, 'пауза при обрыве');
assert(pausedSnap.view.players[joinedB.you.playerId].connected === false, 'B помечен отключённым');
const b2 = connect(code, 'Вкладка B (возврат)');
await b2.ready;
b2.send({ t: 'join', code, nickname: 'Билли', token: joinedB.you.token, protocolVersion: PROTOCOL_VERSION });
await b2.wait((m) => m.t === 'joined', 'B переподключился по токену');
const resumedA = await a.wait((m) => m.t === 'snapshot' && m.timer?.paused === false, 'пауза снята после возврата');
assert(resumedA.view.players[joinedB.you.playerId].connected === true, 'B снова на связи');

// B сдаётся → конец партии
b2.send({ t: 'command', command: { type: 'surrender', player: joinedB.you.playerId } });
const finA = await a.wait((m) => m.t === 'snapshot' && m.view.status === 'finished', 'партия завершена (A)');
assert(finA.view.winners.includes(joinedA.you.playerId), 'победитель — A');
assert(finA.view.finishReason === 'surrender', 'причина — сдача');
await b2.wait((m) => m.t === 'snapshot' && m.view.status === 'finished', 'партия завершена (B)');

try { a.ws.close(); } catch { /* ignore */ }
try { b2.ws.close(); } catch { /* ignore */ }
console.log('\nSMOKE PASS — лобби и партия в «двух вкладках» сыграны полностью');
process.exit(0);
