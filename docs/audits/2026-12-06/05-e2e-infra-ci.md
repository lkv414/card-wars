# Аудит E2E-тестирования, инфраструктуры Worker/DO и CI/CD (Card Wars v3)

Дата аудита: `2026-12-06`  
Область: CI-пайплайн (`.github/workflows/ci.yml`), E2E-смоуки (`apps/server/scripts/*`), конфигурация Cloudflare Worker + Durable Object (`apps/server/wrangler.jsonc`, `apps/server/src/index.ts`, `apps/server/src/room.ts`, `apps/server/src/timer.ts`), клиентский транспорт (`apps/client/src/connection.ts`, `apps/client/src/game/GameShell.tsx`) и протокол (`packages/protocol/src/index.ts`). Режимы 1v1 и FFA 2–4 (без специфики 2v2).

---

## Итоговый вердикт

Инфраструктурный контур проверяется **только изолированными unit-тестами с замоканным Cloudflare-рантаймом**: при запуске `pnpm.cmd --filter @card-wars/server test` (21 тест в 4 файлах) `apps/server/src/room.test.ts` подменяет `cloudflare:workers` и `ctx.storage`/`WebSocketPair` in-memory-заглушками. Реальные SQLite-хранилище Durable Object, HTTP-маршрутизация Worker, `setWebSocketAutoResponse`, настоящие будильники `alarm()` и гибернация в CI не тестируются.

На уровне сервера (`room.ts`), клиента (`connection.ts`) и протокола выявлен ряд **P0/P1 дефектов**, критичных для честности и живучести мультиплеера 1v1 / FFA 2–4:
- **P0:** клиент может отправить серверную команду `time_expired` по WebSocket и принудительно отменить чужой `pending`-выбор.
- **P0:** «Поторопить» (`hurry`) запрещён на неактивного игрока, из-за чего в 1v1 при `pending` на сопернике партия мягко блокируется (soft-lock), если тот уходит в AFK не разрывая WS.
- **P1:** обрезка журнала до `MAX_JOURNAL_LINES = 500` полностью ломает инкрементальную доставку `journalDelta` онлайн-клиентам после 500-й строки.
- **P1:** `maybeResume` не фильтрует выбывших игроков в FFA 3–4, оставляя матч на паузе после реконнекта живого игрока; клиент не шлёт heartbeat `ping`, из-за чего мёртвые соединения не детектируются; боты могут войти в бесконечный 900 мс цикл `alarm()`; брошенные соло-комнаты и лобби с ботами навсегда занимают память и 4-значные коды.

---

## 1. Почему E2E-смоуки не в CI и что мешает headless-тестам Worker + DO

### 1.1. Текущее состояние CI и тестового контура

В `.github/workflows/ci.yml:18-23` выполняются только:
1. `pnpm install --frozen-lockfile`
2. `pnpm run version:sync`
3. `pnpm lint`
4. `pnpm typecheck`
5. `pnpm test`
6. `pnpm build`

Скрипты `pnpm --filter @card-wars/server smoke` и `smoke:bots` в CI не запускаются. При этом:
- `apps/server/vitest.config.ts:4` наследует `pool: 'threads'` из `vitest.base.mjs:2-13` (обычный Node-раннер).
- `apps/server/src/room.test.ts:5-14, 46-84` делает `vi.mock('cloudflare:workers', ...)` и эмулирует `storage`, `acceptWebSocket`, `getWebSockets` через `Map` и массив.
- В `apps/server/package.json` **нет** `@cloudflare/vitest-pool-workers` (хотя пакет упомянут в `docs/TECH.md:41` и `docs/audits/03-operability.md:33`) и нет прямого скрипта сборки сервера (`build`).

### 1.2. Что конкретно мешает автоматическому запуску `smoke` / `smoke:bots` и headless Worker+DO тестов в CI

1. **Отсутствие оркестрации жизненного цикла `wrangler dev`:**
   - `apps/server/scripts/smoke.mjs:6` и `apps/server/scripts/bots-smoke.mjs:3` жёстко ожидают уже поднятый процесс на `http://127.0.0.1:8787` (`SMOKE_BASE`).
   - В `package.json` и `apps/server/package.json` нет обёртки, которая поднимает `wrangler dev` на свободном порту (с изолированным `--persist-to`), ждёт `GET /health`, запускает скрипты и гарантированно убивает дочерний процесс.
2. **Порядок сборки и жёсткая привязка `wrangler.jsonc` к `../client/dist`:**
   - В `apps/server/wrangler.jsonc:6-10` задан `"assets": { "directory": "../client/dist", "binding": "ASSETS" }`.
   - В `.github/workflows/ci.yml:22-23` `pnpm test` идёт **до** `pnpm build`. Без предварительной сборки `@card-wars/client` директория `apps/client/dist` не существует, что ломает запуск `wrangler dev` (и усложняет подключение `@cloudflare/vitest-pool-workers`).
   - Сборка клиента (`apps/client/vite.config.ts:91-100`) копирует ~1 900 ассетов из `content/` в `apps/client/dist/content`, что делает полный `client build` тяжёлой зависимостью для прогона серверных DO-тестов.
3. **Узкие места при переходе на `@cloudflare/vitest-pool-workers` / Miniflare:**
   - Все workspace-пакеты (`packages/{domain,application,protocol,content}/package.json`) экспортируют сырой `./src/index.ts` без собственного шага сборки; при использовании `vitest-pool-workers` требуется корректная настройка `wrangler.jsonc` (отдельная тестовая конфигурация без `../client/dist` или stub-директория ассетов), а также переопределение `pool` (сейчас `vitest.base.mjs:5` фиксирует `pool: 'threads'`, что несовместимо с `pool: '@cloudflare/vitest-pool-workers'` в одном конфиге).
   - Требуется точное согласование версий `vitest` (`^3.0.0`, фактически `3.2.7`) + `wrangler` (`4.158.0`) + `workerd` (`pnpm-workspace.yaml:6` уже разрешает `allowBuilds: { esbuild: true, workerd: true }`).
4. **Критичные дефекты самих смоук-скриптов (непригодны для CI в текущем виде):**
   - **Вечное зависание `wait()` при таймауте (`smoke.mjs:25-34`, `bots-smoke.mjs:21-30`):** проверка `if (Date.now() > deadline)` стоит в начале цикла, после чего выполняется `await new Promise((resolve) => waiters.push(resolve))` **без `setTimeout`-таймера на отмену ожидания**. Если сервер замолчал или не прислал ожидаемое сообщение, скрипт висит бесконечно вместо падения по `timeoutMs` (в CI это выльется в зависание job на 6 часов).
   - **Коллизии кодов комнат и грязное локальное состояние `.wrangler/state`:** `smoke.mjs:8` и `bots-smoke.mjs:5` выбирают случайный 4-значный код `1000..9999`. При этом `smoke.mjs:52` **не передаёт** `create: true` — при попадании в комнату от предыдущего прогона (`FINISHED_TTL_MS` = 10 мин, либо незавершённая комната) он упадёт с `Матч уже завершён` / `Матч уже идёт`. В `bots-smoke.mjs:37` `create: true` передаётся, но при коллизии он упадёт с `room_exists`.
   - **Флаки из-за случайной раздачи (`smoke.mjs:93-97`):** `smoke.mjs` требует, чтобы в стартовых 5 картах игрока A без муллигана обязательно нашлось существо стоимостью `<= 2`. При неблагоприятном `crypto.getRandomValues` (`room.ts:716`) тест падает на ровном месте.
   - **Рассинхрон `PROTOCOL_VERSION`:** несмотря на рекомендацию `A2` в `docs/audits/02-architecture.md:48`, `smoke.mjs:9` и `bots-smoke.mjs:6` всё ещё хардкодят `const PROTOCOL_VERSION = 3;`, а `apps/server/scripts/sparring.mjs:6` до сих пор содержит `const PROTOCOL_VERSION = 2;` (сервер его отклоняет).
   - **Неполное покрытие и отсутствие закрытия WS:** скрипты не закрывают сокеты перед `process.exit(0)`, не проверяют FFA 3–4, не проверяют срабатывание `reconnectDeadlineMs` (`disconnect_loss`) и не проверяют восстановление после гибернации DO.
5. **Побочный эффект `prebuild` в CI (`tools/bump-version.mjs`):**
   - `ci.yml:19` запускает `pnpm run version:sync` (меняет `version.ts`/`sw.js` в рабочей копии), а `pnpm build` вызывает `apps/client/package.json` `prebuild` (`bump-version.mjs auto`), который на shallow-клоне пытается выполнить `git fetch --unshallow` (`tools/bump-version.mjs:39-42`) и переписывает `package.json`, `version.ts`, `sw.js` прямо посреди CI-прогона.

---

## 2. Надёжность сервера (`room.ts` / `index.ts`), персистентность, гибернация, таймеры и рассинхроны (1v1 и FFA 2–4)

### Сводка находок

| # | Приоритет | Область | Суть проблемы и место в коде |
|---|-----------|---------|------------------------------|
| E1 | **P0** | Протокол / Домен | Клиент может прислать `time_expired` по WS и отменить чужой `pending` (`packages/protocol/src/index.ts:240`, `room.ts:274,844`, `apply.ts:152-158,292-295`) |
| E2 | **P0** | Таймеры / FFA & 1v1 | `handleHurry` запрещает торопить неактивного владельца `pending` — гарантированный soft-lock в 1v1 (`room.ts:900-901`) |
| E3 | **P1** | Синхронизация журнала | После 500-й строки `journalDelta` отдаёт `[]`, и онлайн-клиенты теряют весь новый журнал (`room.ts:879,935-937,1163,1174`, `connection.ts:131-138`) |
| E4 | **P1** | Пауза / Реконнект FFA | `maybeResume` учитывает уже выбывших игроков, оставляя матч на паузе после возврата живого игрока (`room.ts:1200`) |
| E5 | **P1** | Детекция обрывов | Клиент никогда не шлёт heartbeat `'ping'`, вопреки `docs/TECH.md:104` и `setWebSocketAutoResponse` (`room.ts:233`, `connection.ts:98`) |
| E6 | **P1** | Боты / `alarm()` | При двойном отказе команды бота `scheduleBots` ставит бесконечный 900 мс цикл будильников (`room.ts:438-449,1039-1048`) |
| E7 | **P1** | Жизненный цикл DO | Брошенные соло-комнаты, лобби с одними ботами, висячие WS и `create: true` до `cleanupLobbySessions` навсегда блокируют 4-значные коды (`room.ts:334,366,489,798`) |
| E8 | **P2** | Персистентность | `handleJoin` шлёт снапшот **до** второго `persist()`, а `handleHurry` / `handleLobbyCommand` перезаписывают весь `match` и `journal` (`room.ts:551-563,686,698,906`) |
| E9 | **P2** | Гонка `rematch` / Reconnect UX | Любой игрок может сбросить `ready` повторным `rematch`; клиент при `4001 superseded` провоцирует пинг-понг вкладок и не умеет авто-реконнект (`room.ts:581-603`, `connection.ts:68-72`) |
| E10 | **P2** | Таймер в `mulligan` / `/version` | `handleHurry` запускает фиктивный таймер в фазе `mulligan` (`room.ts:897`); `/version` не отдаёт версию приложения (`index.ts:21-25`) |

---

### Детальный разбор (с критической проверкой сценариев)

#### E1 (P0) — `time_expired` не защищён от подмены клиентом
- В `packages/protocol/src/index.ts:240` команда `{ type: 'time_expired', player: z.string() }` включена в клиентскую `CommandSchema` (`ClientMessageSchema`).
- `Room.handleCommand` (`apps/server/src/room.ts:863, 873`) проверяет только `command.player === attachment.playerId` и не запрещает клиентскую отправку `time_expired`.
- В `packages/domain/src/match/apply.ts:152-158` `time_expired` пропущен в обход проверки `choice_pending`, а в `apply.ts:292-295` при наличии `draft.pending` вызывается `skipPending(draft, ctx)` **без проверки `draft.pending.player === command.player`**.
- **Последствие:** любой клиент может в любой момент отправить `{ t: 'command', command: { type: 'time_expired', player: myId } }` и принудительно отменить чужой `pending`-выбор (или мгновенно пропустить свой ход как `timer_expired`).

#### E2 (P0) — Soft-lock в 1v1 при `pending` на неактивном игроке (`handleHurry`)
- В `apps/server/src/room.ts:897-902`:
  ```ts
  if (!state.match.activePlayers.includes(target)) return;
  if (target === attachment.playerId) return; // «Поторопить» — только чужой ход
  ```
- Если активный игрок `p1` разыгрывает карту/триггер, ставящий `match.pending.player = 'p2'` (ответ соперника), то:
  1. `p1` заблокирован в домене (`choice_pending`).
  2. `p1` не может поторопить `p2` (строка 900: `p2` не в `activePlayers`).
  3. `p1` не может поторопить себя (строка 901).
- **Последствие:** в 1v1 игра **намертво зависает**, если `p2` просто перестаёт нажимать кнопки, не закрывая вкладку. В FFA 3–4 игрок `p3` может поторопить только `p1`, после чего истечение таймера `p1` в `alarm()` (`room.ts:423`) через `skipPending` отменяет выбор `p2`, но не удаляет просроченный `state.timers['p1']`, и через 50 мс второй `alarm()` принудительно отправляет `p1` в бой (`markBattleReady`) — наказывая активного игрока за задержку соперника.

#### E3 (P1) — Потеря журнала после 500-й строки и неполный `journalDelta`
- В `room.ts:879-888` перед командой сохраняется `prevJournalLen = state.journal.length`. В `appendJournal` (`room.ts:931-938`) после добавления новых строк массив обрезается до `Room.MAX_JOURNAL_LINES = 500`.
- Когда журнал уже достиг длины 500, `prevJournalLen === 500` и после `slice(-500)` длина `state.journal.length` **снова равна 500**.
- В `sendSnapshotTo` (`room.ts:1163, 1174`) условие `prevJournalLen <= state.journal.length` (`500 <= 500`) остаётся `true`, поэтому `journalDelta: state.journal.slice(500)` всегда равно `[]`. Подключённые игроки перестают получать любые новые строки журнала до переподключения.
- Дополнительно: `alarm()` (`room.ts:459`) вызывает `broadcastSnapshots(state)` без `prevJournalLen` (на каждый шаг бота шлёт все 500 строк), а клиент (`apps/client/src/connection.ts:131-138`) вообще не сверяет приходящий `journalSeq` для обнаружения пропусков.

#### E4 (P1) — Ложная вечная пауза в FFA 3–4 (`maybeResume`) и подсчёт живых людей
- В `room.ts:327` выбывший игрок (`player.eliminated === true`), закрывший вкладку, корректно не ставит матч на паузу.
- Однако при последующем кратковременном обрыве и возврате **живого** игрока `handleJoin` вызывает `maybeResume(state)` (`room.ts:1198-1209`), где строка 1200 проверяет:
  ```ts
  const anyoneDisconnected = state.sessions.some((s) => !s.isBot && !s.connected);
  ```
  Здесь **отсутствует** проверка `!state.match.players[s.playerId]?.eliminated`. Из-за давно ушедшего выбывшего игрока матч остаётся в `paused: true` до срабатывания `reconnectDeadlineMs` (до 60 с), хотя все живые игроки уже онлайн.
- Смежный баг в `room.ts:325, 334`: `humanCount` считает всех не-ботов в `sessions`, включая уже выбывших. В матче «2 человека + бот», если один человек уже выбыл, а второй оборвался, включается 60 с таймер автопоражения в пользу бота вместо бессрочной паузы.

#### E5 (P1) — Отсутствие клиентского heartbeat `'ping'` (мёртвые WS не закрываются)
- На сервере включён Hibernation auto-response `ping -> pong` (`room.ts:233`), и `connection.ts:98` молча отбрасывает `'pong'`.
- Но в `apps/client/src/connection.ts` (и во всём `apps/client/src/`) **нет таймера отправки `'ping'`** каждые 30 с (обещанного в `docs/TECH.md:104`) и нет контроля таймаута `'pong'`.
- **Последствие:** при потере сети без чистого TCP FIN (переход на мобильный интернет, потеря Wi-Fi, спящий режим) соединение висит half-open: сервер не вызывает `webSocketClose` и не ставит матч на паузу с 60 с таймером, а клиент не знает, что отвалился.

#### E6 (P1) — Бесконечный 900 мс цикл `alarm()` при отказе команды бота
- В `room.ts:438-449` `alarm()` сбрасывает `state.botActionAt = null`, вызывает `performBotAction(state)` (`room.ts:988-1054`), а затем безусловно вызывает `this.scheduleBots(state, now)`.
- Если и `decideBotCommand`, и fallback (`go_battle` или `time_expired`) отклонены доменом (`!result.ok`, строка 1048), `performBotAction` возвращает `false`, но `botsNeedAction(state)` остаётся `true`. `scheduleBots` тут же ставит `botActionAt = now + 900` — DO просыпается каждые 900 мс бесконечно.
- В связке с `docs/audits/03-operability.md` (O1/O2: бот не отвечает на `amounts`/`damage_distribution`/`peek_card`, а при невалидном `choose_word` у нового героя может зациклиться в `mulligan`/слове) риск реального зацикливания сохраняется.

#### E7 (P1) — Перманентная утечка DO-хранилища и блокировка 4-значных кодов
1. **Брошенный матч соло-против-бота (`humanCount === 1`):** при отключении единственного человека `reconnectDeadlineMs` остаётся `null` (`room.ts:334`), `finishedCleanupAt` и `lobbyCleanupAt` равны `null`. Если игрок закрыл вкладку навсегда, DO и 4-значный код живут вечно без TTL.
2. **Лобби с ботами после ухода всех людей:** `cleanupLobbySessions` (`room.ts:798-800`) вычищает только людей (`s.isBot` остаётся). `lobbyCleanupAt` сбрасывается в `null`, но `state.sessions.length > 0` навсегда занимает код (`room_exists` / мёртвое лобби с ботами).
3. **Завершённая комната и висячие сокеты:** `room.ts:231-235` апгрейдит любой WS до проверки `join`, а `alarm()` (`room.ts:366`) откладывает `deleteAll()` ещё на `FINISHED_TTL_MS` (10 мин), если открыт хоть один сокет (даже не вошедший через `join` или оставленная вкладка с итоговым экраном).
4. **Порядок проверки `create: true` (`room.ts:489` vs `512`):** проверка `state.sessions.length > 0` при `create: true` выполняется **до** `cleanupLobbySessions`, поэтому просроченные (>60 с) отключённые сессии в лобби ложно отклоняют создание новой комнаты с кодом `room_exists`.

#### E8 (P2) — Персистентность DO: лишние перезаписи и порядок `persist` vs `send`
- **Двойная запись и отправка до `persist` в `handleJoin` (`room.ts:539, 551-563`):** в одном вызове `persist({ meta: true, sessions: true })` выполняется дважды, причём `maybeResume` и отправка снапшотов (`sendSnapshotTo`) происходят **до** второго `persist` на строке 562.
- **Полная запись состояния в `handleHurry` и `handleLobbyCommand`:** `room.ts:906` и `room.ts:686, 698` вызывают `this.persist()` без аргументов (`meta`, `sessions`, `match`, `journal` все `true`), сериализуя и записывая весь `MatchState` и до 500 строк журнала при каждом клике «Поторопить» или переключении `ready`.
- **Мутация `this.state` in-place до `persist`:** при сбое `ctx.storage.put` оперативное состояние в памяти DO (пока инстанс не выгружен) расходится с SQLite.
- **`index.ts:27-37`:** Worker передаёт любой валидный 4-значный `code` в `ROOM.getByName(code)` без защиты от WS-флуда на уровне Worker до пробуждения DO; `rateBuckets` (`WeakMap` в `room.ts:134`) ожидаемо сбрасывается при гибернации.

#### E9 (P2) — Гонка `rematch` и слабый Reconnect UX на клиенте
- **`rematch` (`room.ts:581-603`):** доступен любому игроку (без `requireHost`) и срабатывает также при `state.phase === 'lobby'`. Если двое игроков нажали «Реванш» подряд, первый вернёт комнату в лобби и успеет нажать «Готов», а запоздавший `rematch` второго снова сбросит `ready = false` всем людям.
- **Пинг-понг вкладок и отсутствие авто-реконнекта (`connection.ts:68-72`, `GameShell.tsx:26-41`):** `ws.onclose` не различает `event.code === 4001` (`superseded`) и `4000` (`removed`), везде рисуя «Соединение потеряно» с кнопкой `location.reload()`. Поскольку `sessionStorage` хранит тот же `cw-token-${code}`, перезагрузка старой вкладки выбивает новую. При кратковременном сетевом обрыве нет экспоненциального авто-реконнекта с jitter.

#### E10 (P2) — Побочные эффекты таймера в `mulligan` и пустой `/version`
- `handleHurry` (`room.ts:897`) не проверяет `state.match.status === 'running'` и `!state.match.players[target]?.battleReady`, поэтому позволяет запустить таймер уже в фазе `mulligan` (до первой боевой готовности).
- `GET /version` (`apps/server/src/index.ts:21-25`) возвращает статический `{ status: 'ok', service: 'card-wars' }` без номера версии/коммита из `package.json` / `version.ts`.

---

## 3. Конкретные рекомендации (Actionable Plan)

### Приоритет P0 (безопасность правил и устранение soft-lock)

1. **Закрыть вектор подмены `time_expired` с клиента:**
   - Убрать `time_expired` из клиентской `CommandSchema` в `packages/protocol/src/index.ts:240` (или явно отклонять `command.type === 'time_expired'` на входе `Room.handleCommand` в `apps/server/src/room.ts`).
   - В `packages/domain/src/match/apply.ts:292-295` при обработке `time_expired` в состоянии `draft.pending` проверять `draft.pending.player === command.player` (или ввести отдельную внутреннюю команду `pending_timeout` от адаптера).
2. **Устранить soft-lock при `pending` у неактивного игрока:**
   - В `Room.handleHurry` (`apps/server/src/room.ts:897-909`) разрешить торопить `state.match.pending.player`, когда `state.match.pending` активен (и `target !== attachment.playerId`), даже если `target` не входит в `activePlayers`.
   - Завести для `pending.player` отдельный (или временный) слот таймера на время ожидания ответа, который после разрешения `pending` очищается/возвращает счётчик активного игрока; запретить `handleHurry` в статусе `'mulligan'`.

### Приоритет P1 (надёжность сети, DO и перенос E2E в CI)

3. **Починить `journalDelta` при `MAX_JOURNAL_LINES = 500`:**
   - Заменить сравнение длин `prevJournalLen <= state.journal.length` на дельту по монотонному `journalSeq`: `const deltaCount = state.journalSeq - prevJournalSeq; const delta = deltaCount > 0 && deltaCount <= state.journal.length ? state.journal.slice(-deltaCount) : null;` (иначе отдавать полный срез `state.journal` без `journalDelta`).
   - Передавать `prevJournalSeq` также из `alarm()` при `performBotAction` / `time_expired` и проверять непрерывность `journalSeq` в `apps/client/src/connection.ts`.
4. **Исправить `maybeResume`, `humanCount` и утечку брошенных комнат в `room.ts`:**
   - В `maybeResume` (`room.ts:1200`) учитывать только невыбывших людей: `state.sessions.some((s) => !s.isBot && !s.connected && !state.match!.players[s.playerId]?.eliminated)`.
   - В `webSocketClose` (`room.ts:325`) считать `aliveHumanCount` (`!s.isBot && !state.match.players[s.playerId]?.eliminated`), а для брошенной соло-комнаты с ботами ставить TTL-будильник очистки (например, 15–30 минут неактивности `soloCleanupAt`), чтобы освобождать код и storage.
   - В `cleanupLobbySessions` (`room.ts:798`): если после выселения отключённых людей в лобби не осталось ни одного человека (`!state.sessions.some((s) => !s.isBot)`), очищать и ботов / сбрасывать комнату через `deleteAll()`.
   - В `handleJoin` (`room.ts:489`) вызывать `cleanupLobbySessions` **до** проверки `create && state.sessions.length > 0`, а в `alarm()` (`room.ts:366`) принудительно очищать `finished`-комнаты по истечении расширенного абсолютного TTL (например, 30 мин после завершения), даже если кто-то забыл закрыть вкладку.
5. **Включить клиентский heartbeat `ping` и защиту цикла ботов:**
   - В `apps/client/src/connection.ts` добавить интервал отправки `'ping'` каждые 25–30 с (только когда `ws.readyState === WebSocket.OPEN`) и watchdog на отсутствие `'pong'` в течение 10 с → закрывать сокет и переводить клиент в состояние реконнекта (используя `navigator.onLine` / экспоненциальный backoff с 3 попытками до экрана «Переподключиться»).
   - В `apps/server/src/room.ts:441-449`: если `performBotAction` вернул `false` при активном `botsNeedAction`, не перепланировать `botActionAt` мгновенно на бесконечный 900 мс цикл (логировать аномалию и делать ограниченный backoff / автосброс, плюс закрыть пробелы в `bot.ts` из `03-operability.md` O1/O2).
6. **Автоматизировать headless Worker+DO тесты и исправить смоуки для CI:**
   - **Быстрый шаг (для `smoke` / `smoke:bots` в CI):**
     1. Вынести `PROTOCOL_VERSION` в импорт `@card-wars/protocol` во всех скриптах (`smoke.mjs`, `bots-smoke.mjs`, `sparring.mjs`).
     2. Исправить `wait()` в `smoke.mjs` и `bots-smoke.mjs`, обернув ожидание в реальный `setTimeout(timeoutMs)` таймер, чтобы исключить вечное зависание.
     3. Генерировать уникальные коды или передавать `create: true` в `smoke.mjs`, закрывать WS перед выходом, а выбор карты в `smoke.mjs` сделать устойчивым (поддержка `mulligan` или перебор доступных карт/команд без допущения «обязательно есть существо `<= 2` в первых 5 картах»).
     4. Добавить в `.github/workflows/ci.yml` отдельный шаг **после `pnpm build`**: запуск `wrangler dev --port 8787 --ip 127.0.0.1 --persist-to <tmp>` в фоне → ожидание `/health` → `smoke` + `smoke:bots` → гарантированный `kill` процесса.
   - **Целевой шаг (без ручного `wrangler dev`, быстрые DO-тесты):**
     1. Добавить `@cloudflare/vitest-pool-workers` (или отдельный конфиг `apps/server/vitest.workers.config.ts` с тестовым `wrangler.test.jsonc` без тяжёлой зависимости на `../client/dist/content`).
     2. Покрыть реальный Worker+DO (`Room`) headless-тестами с виртуальным временем (`advanceTimers` / `runDurableObjectAlarm`):
        - 1v1 и FFA 3–4 игроков: полный цикл `join` → `start` → `disconnect_loss` (истечение 60 с `reconnectDeadlineMs`) → `finished`;
        - FFA 3 игрока: выбывание `p2`, выход `p2`, краткий реконнект `p3` (проверка мгновенного снятия паузы);
        - `pending` на неактивном игроке + `hurry`;
        - переполнение журнала >500 строк (`journalDelta`);
        - персистентность между перезапусками DO / гибернация WS (`getWebSockets` + `alarm`).

### Приоритет P2 (гигиена персистентности, UX и CI)

7. **Оптимизировать `persist()` и порядок операций в `room.ts`:**
   - В `handleHurry` писать только `{ meta: true }`, в `handleLobbyCommand` — только `{ meta: true, sessions: true }` (без `match`/`journal`), в `handleJoin` вызывать `await this.persist({ meta: true, sessions: true })` один раз **после** `maybeResume` и **до** `sendSnapshotTo` / `broadcastLobbyInfo`.
   - Ограничить `rematch` статусом `state.phase === 'finished'` (и/или ролью хоста), чтобы повторный `rematch` не сбрасывал чужой `ready`.
8. **Улучшить обработку кодов закрытия WS на клиенте и CI-сборку версии:**
   - В `apps/client/src/connection.ts:68` проверять `event.code`: при `4001` (`superseded`) показывать сообщение «Сессия перенесена в другую вкладку» без кнопки перезагрузки с тем же токеном; при `4000` (`removed`) возвращать в меню.
   - В `tools/bump-version.mjs` / `apps/client/package.json` отделить мутацию git/файлов версии (`prebuild`) от чистого CI-сценария (`CI=true`), чтобы `pnpm build` в CI не запускал `git fetch --unshallow` и не пачкал дерево после `lint`/`test`.
