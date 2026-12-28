# Card Wars v4

Цифровая реализация настольной карточной игры **Card Wars (Adventure Time)** для 2–4 игроков: онлайн в браузере (1v1, FFA 2–4, 2v2 `neighbors` / `wall`) и офлайн-режим против ИИ-ботов в Web Worker.

- **Версия:** `v4.0.x` (активная ветка `v4`, протокол `PROTOCOL_VERSION = 3`)
- **Каталог контента:** **798 карт**, **74 героя**, **28 земель** (всего **901 объект** с рубашкой)
- **Правила колоды:** `>= 40` карт, максимум **3 копии** одной карты (`CONFIG.copyLimit = 3`), **7 физических типов земель** (`corn`, `blue`, `good`, `ice`, `sand`, `swamp`, `lava`)

---

## Возможности

- **Игровой стол 3D + 2D:** сцена на React Three Fiber / Three.js (`BattleSceneV4`, `TableTheme3D`, `DiegeticChoiceLayer3D`) и 2D-рука в стиле UNO (`UnoHand2D`) с перестановкой карт перетаскиванием и жестами на поле (свайп по карте — флюп, тап/ПКМ — осмотр, перенос в сброс — сброс).
- **Мгновенный старт и ручной добор:** матч начинается сразу без блокирующего экрана (`instantStart: true`), опциональный муллиган доступен в 1-м раунде до первого действия; бесплатную карту в начале хода игрок берёт сам кликом по колоде (`manualFreeDraw: true`, `draw_free`).
- **Офлайн-PWA и игра с ботами:** `/bots` запускает движок игры и ИИ-ботов (1.5-ply beam search + квантизованная `int8` нейросеть PPO+Value) локально в Web Worker с автосохранением в IndexedDB.
- **Профиль и синхронизация без регистрации:** локальный CRDT-профиль и статистика в IndexedDB (`idb-keyval`), сквозная (E2E) синхронизация между устройствами по QR / 8-символьному коду через `ProfileSync` Durable Object.
- **Темы оформления (`/styles`):** `Graphite Slate` (по умолчанию), `Custom Slate` (настраиваемые светлая/тёмная база + 3 цвета), `Hologram Ooo` (голографическая 3D-арена).
- **Редактор колод (`/decks`):** виртуализированный каталог (`@tanstack/react-virtual`), фильтр по 5 физическим наборам, умная сборка (`smartDeck`), 4-колоночный просмотр карт в порядке добавления, WebP-миниатюры + LQIP размытие.

---

## Архитектура и стек

Монорепозиторий на **pnpm workspaces**:

- `packages/domain` — чистая игровая логика (без I/O, сети, UI и `Math.random`; сидированный RNG; `immer` в тестах/типах).
- `packages/application` — персональный вид состояния (`viewFor`) и журнал матча.
- `packages/protocol` — схемы сообщений и команд на **Zod v4** + общие константы `CONFIG`.
- `packages/content` — сгенерированный каталог карт/героев/земель, 16 официальных колод (`officialDecks`), валидация.
- `apps/server` — **Cloudflare Worker** + два SQLite **Durable Objects**:
  - `Room` (`/ws`, локальный `/ws-sandbox`) — авторитетное состояние матча, таймеры, гибернация WebSocket, серверные боты.
  - `ProfileSync` (`/api/sync/:slotId`, `/api/pair`) — E2E-зашифрованная синхронизация профилей в реальном времени (шардирование по слотам, `writeToken`, WebSocket push).
- `apps/client` — **React 19**, **Vite**, **Tailwind CSS v4**, **Radix UI**, **Wouter**, **Zustand** (разделённые сторы), **Motion**, **Lucide React**, **TanStack Virtual**, **idb-keyval**, **qrcode**, **@react-three/fiber** + **Three.js**, **sharp** (WebP-миниатюры).

---

## Быстрый старт и команды

На Windows:

```bat
start.bat    :: установка (при первом запуске), генерация миниатюр, wrangler dev (8787) + Vite HMR (5173)
deploy.bat   :: проверка входа Cloudflare, bump версии, сборка, деплой
```

Основные команды:

```powershell
pnpm install                                    # установка зависимостей
pnpm lint                                       # ESLint (flat config defineConfig)
pnpm run catalog:check                          # проверка актуальности каталога content/
pnpm typecheck                                  # проверка типов во всех 6 пакетах
pnpm test                                       # unit и property-тесты (Vitest)
pnpm build                                      # сборка всех пакетов и клиента (+ build:thumbs)
pnpm --filter @card-wars/client build:thumbs    # генерация WebP-миниатюр и LQIP
pnpm --filter @card-wars/client test:e2e        # визуальный и a11y аудит (Playwright + axe-core)
pnpm --filter @card-wars/server dev             # локальный Worker + DO (wrangler.jsonc в корне)
pnpm --filter @card-wars/server smoke:ci        # e2e-смоук (smoke.mjs + bots-smoke.mjs)
pnpm --filter @card-wars/server deploy          # деплой Worker + DO + статики
```

---

## Деплой и CI

- Единый конфиг Cloudflare Workers: [`wrangler.jsonc`](wrangler.jsonc) в корне репозитория (`ROOM`, `PROFILE_SYNC`, статические `ASSETS` из `apps/client/dist`, `upload_source_maps: true`).
- Автодеплой настроен через **Cloudflare Workers Builds** из ветки `v4`.
- GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): `version:sync`, `lint`, `catalog:check`, `typecheck`, `test`, `build`, `smoke:ci` и Playwright/axe `visual-a11y`.
