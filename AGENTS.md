# AGENTS.md — Card Wars v4

Цифровая реализация настольной карточной игры Card Wars (Adventure Time), 2–4 игрока, онлайн в браузере (1v1, FFA 2–4, 2v2 `neighbors`/`wall`) и офлайн против ботов в Web Worker. 3D-поле + 2D-интерфейс.

## Ключевые правила и конвенции (нарушать нельзя)

1. **`domain` — чистый**: ноль I/O, ноль ссылок на UI/сеть/БД; никаких `Math.random` — RNG только через порт, сид хранится в состоянии матча.
2. **Никакого хардкода карт** и их эффектов: карты читаются только из данных (`packages/content`). Ссылка на конкретную карту в коде правил = ошибка.
3. **Константы правил — только из `CONFIG`** (`packages/protocol/src/config.ts` и `packages/domain/src/config.ts`): констант-дублей в коде нет (`deckSize >= 40`, `copyLimit = 3`, `startingLives = 25`, 7 физических типов земель).
4. **Скрытие информации**: чужая рука/колода не покидают сервер (или worker). Персональный вид строит только `viewFor`. События не содержат скрытых данных.
5. **UI тонкий**: presentation не решает законность действий и не мутирует состояние матча; анимации — только по событиям. Исключение по границе импортов — адаптер офлайн-воркера `apps/client/src/v4/transport/LocalMatchEngine.ts`, который законно исполняет `@card-wars/domain` и `@card-wars/application` внутри Web Worker.
6. **Языки**: идентификаторы, комментарии в коде и сообщения коммитов — английский; строки интерфейса и игровой контент — русский.
7. **`zod` только на границе** (`packages/protocol` и адаптеры сервера/клиента), не внутри `domain`.
8. **Clean-room**: не подглядывать в `.archive/`.

## Технологический стек

- **Монорепо:** TypeScript (strict), pnpm workspaces — `packages/{domain,application,protocol,content}` + `apps/{server,client}`.
- **Сервер:** Cloudflare Workers + 2 SQLite Durable Objects (`Room` — матчи, таймеры, боты; `ProfileSync` — шардированная E2E-синхронизация профилей по слотам + pairing), единый [`wrangler.jsonc`](wrangler.jsonc) в корне.
- **Клиент (`apps/client/src/v4/`):** React 19, Vite, Tailwind CSS v4, Radix UI (`dialog`, `popover`, `switch`, `tabs`), Wouter, Zustand (split stores), Motion, Lucide React, TanStack Virtual, `idb-keyval` (CRDT-профиль и автосейв), `qrcode`, WebP-миниатюры (`sharp`), React Three Fiber + Three.js (`BattleSceneV4` + 2D `UnoHand2D` + `DiegeticChoiceLayer3D`).
- **Тесты и CI:** Vitest (+ `fast-check`), Playwright + `@axe-core/playwright`, GitHub Actions (`version:sync`, `lint`, `catalog:check`, `typecheck`, `test`, `build`, `smoke:ci`, `visual-a11y`).

## Актуальные игровые особенности v4

- `instantStart: true` (в `Room.startMatch` и `LocalMatchEngine`): матч стартует сразу в `running` без блокирующего экрана муллигана; опциональный муллиган доступен в раунде 1 до первого действия (`canMulligan`).
- `manualFreeDraw: true`: бесплатная карта в начале хода не выдаётся автоматически; игрок добирает её сам командой `draw_free` (0 ОД), затем дополнительные карты стоят 1 ОД (`draw_extra`).
- В `tools/` лежат локальные чекпоинты и отчёты KOTH/обучения ботов (в `.gitignore`) — не удалять и не добавлять в git.

## Команды

```powershell
start.bat                                       # Windows: установка + build:thumbs + wrangler dev (8787) + Vite HMR (5173)
deploy.bat                                      # Windows: проверка входа Cloudflare + bump версии + сборка + deploy
pnpm lint                                       # ESLint
pnpm run catalog:check                          # проверка каталога content/
pnpm typecheck                                  # проверка типов всех пакетов
pnpm test                                       # все тесты Vitest
pnpm build                                      # сборка всех пакетов и клиента
pnpm --filter @card-wars/client build:thumbs    # генерация WebP-миниатюр и LQIP
pnpm --filter @card-wars/client test:e2e        # Playwright + axe-core
pnpm --filter @card-wars/server dev             # локальный Worker + DO (-c ../../wrangler.jsonc)
pnpm --filter @card-wars/server smoke:ci        # e2e-смоук (smoke.mjs + bots-smoke.mjs)
pnpm --filter @card-wars/server deploy          # деплой (-c ../../wrangler.jsonc)
```

## Контент

- Каталог карт вшит в проект (`packages/content`); источник правды — папка [`content/`](content) (798 карт, 74 героя, 28 земель, всего 901 объект; сборка — `pnpm --filter @card-wars/content generate`).
- Готовые колоды: 16 официальных наборов (`officialDecks` в `packages/content`).
