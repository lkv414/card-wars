# Аудит дизайна (Google Stitch) и архитектуры (EGM + TRIZ) — Card Wars v3

Дата: **2026-12-19** · Базовый коммит: `b90f3222` (ветка `v3`, `v3.1.161`).
Аудит выполнен в read-only режиме по фактическому коду репозитория, реальным скриншотам мобильного аудита Galaxy A55 (`docs/audits/2026-12-11-mobile-a55/screens/`) и интерактивному проекту в Google Stitch.

---

## Часть 1. Дизайн-аудит в Google Stitch

- **Проект Stitch:** https://stitch.google.com/projects/17031380064209557896 (`Card Wars v3 — Design Audit`)
- **Артефакты на холсте (7 шт.):**
  1. `DESIGN.md` — дизайн-система «Войлок + Бумага + Чернила» (`--cw-*` токены, `Balsamiq Sans`, `.cw-felt-box`, `.cw-paper-box`, `.cw-btn-3d`, брейкпоинты и контракт `@layer`).
  2. `screens/01-main-menu.html` — Главное меню (`1280×800`).
  3. `screens/02-lobby-desktop.html` — Лобби (`1280×800`).
  4. `screens/03-decks-screen.html` — Колоды и Официальные наборы (`1280×860`).
  5. `screens/04-deck-editor.html` — 3-колоночный Редактор колод с лимитом «5 наборов» (`1440×900`).
  6. `screens/05-ingame-hud.html` — Игровой HUD + 3D-поле (`1280×720`).
  7. `screens/06-mobile-pain-points.html` — Мобильные дефекты (Samsung Galaxy A55: `360×800` и `800×360`).
- **Ревью Stitch Design Agent:** выполнено на русском языке без перегенерации экранов; **8 комментариев-пинов** закреплены на карточках `01`, `02`, `03`, `04`, `05`, `06`.

### Приоритизированные UI/UX-находки

#### P0 — Критические блокеры геймплея, вёрстки и читаемости
1. **Конфликт CSS `@layer` ломает `position` и цвета у `.cw-felt-box`-оверлеев** (`apps/client/src/styles.css:2`, `apps/client/src/styles/kit.css:11`, `apps/client/src/styles/layout.css:3762,4032,4360,5219,5235`).
   - Порядок `@layer tokens, base, layout, kit, overrides;` позволяет `.cw-felt-box { position: relative; background-color: var(--cw-felt); }` перебивать `position: fixed/absolute` из `layout.css`.
   - Панель муллигана на `800×360` (`Hud.tsx:425`) уезжает вверх на `y = -52px` (видно `11px` из `44px`); поповер эмоций проваливается в поток сайдбара; баннер паузы теряет `position: absolute`.
2. **Горизонтальный выход за экран в мобильном Лобби (MW-01)** (`apps/client/src/styles/overrides.css:611,728`, `apps/client/src/styles/base.css:8`).
   - `.lobby-shell` использует `1fr` вместо `minmax(0, 1fr)`, а селекты настроек не имеют `min-width: 0`. На `360×800` срезаны «1/4 игроков», копирование кода и «Изменить»; на `800×360` контент уходит до `x = 922px` (`body { overflow-x: clip }` маскирует обрезку).
3. **Провал WCAG-контраста в поповере «Реплики и эмоции» (1.46:1, MW-06)** (`apps/client/src/styles/layout.css:3762-3792`).
   - Тёмно-коричневый заголовок `#3b2921` на тёмно-зелёном фоне `#456043`; на `800×360` видны только 2–3 реплики из 10 без индикатора скролла.
   - **Направление:** перевести мобильные эмоции на 2-колоночный `position: fixed` bottom-sheet (или светлую бумагу `--cw-paper` с `--cw-ink`) и кнопкой закрытия `44×44px`.
4. **Отсутствие постоянных HP и AP при свёрнутом мобильном рейле `52px`** (`apps/client/src/game/hud/HudSidebar.tsx`).
   - В альбомной ориентации базовые ресурсы скрываются за свёрнутой панелью. **Направление:** закрепить компактный бейдж `HP / AP` прямо вверху рейла `52px`.

#### P1 — Эргономика, визуальная иерархия и информационный запах
5. **`.cw-ink-title` (кремовый текст с толстой обводкой) на светлой бумаге `.cw-paper-box`** (`kit.css:79-90`, `DecksScreen.tsx:357,409,480`, `Lobby.tsx:647,701`) — внутри `.cw-paper-box` заменить на чистый `--cw-ink` без `text-shadow`.
6. **Выцветшие заблокированные 3D-кнопки** («Войти», «Начать матч!», «Импортировать») — заменить `opacity: 0.48; grayscale(0.45)` на стиль «состаренного пергамента» с контрастом `>= 4.5:1`.
7. **Схлопнувшаяся кривая маны в `DeckPreview`** (`DeckPreview.tsx:160-170`, `layout.css:943-955`) — все 4 столбца (`7 / 20 / 12 / 1`) рендерятся полосками `2px`; задать отдельный трек `height: 28px` (мин. `4px` для ненулевых значений).
8. **Мелкие тач-таргеты (`< 44×44px`) и срез тулбара в Редакторе и Сайдбаре (800×360, MW-03/04/05)** (`DeckEditor.tsx:1352`, `layout.css:1993,5058,5185`) — «Сетка/Список» `26×26px`, кнопки сайдбара `34×34px`, обрезка «Очистить» справа на `9px`, усечение подписей до `ос...` и `И...`.
9. **Отсутствие индикатора активной колоды в Главном меню** (`App.tsx:154-274`) — добавить компактный бумажный бейдж выбранного героя/колоды перед «Создать битву».
10. **Дублирование кода комнаты «1360» в Лобби** (`Lobby.tsx:227,642`) — одновременно в топбаре и заголовке сайдбара.
11. **Непоследовательность полей ввода в Редакторе** (`04-deck-editor.html`) — поиск, селекты и название колоды на тёмном войлоке вместо светлых бумажных бланков остальных экранов.

#### P2 — Цельность эстетики, типографика и пустые состояния
12. **Тёмно-угольные 3D-плашки на столе** («Колода», «Сброс», «HP») — перевести на крафтовые `--cw-felt`/`--cw-paper` с `tabular-nums`.
13. **Гейт ориентации (MW-14)** (`DiegeticHud.tsx:78`, `layout.css:4304`) перекрывается правым рейлом HUD на портрете.
14. **Мелкий шрифт `10–11.5px`** в журнале боя, пояснении «5 наборов» и мини-картах — поднять до `>= 12px`; добавить `scroll-padding-top` в журнал.
15. **Пустые заглушки и микро-сетка превью** — 6 колонок микрокарт на `< 480px` уменьшить до 4, добавить скелетоны/метки земель; на `360px` укоротить «Быстрый спарринг с ботом» до «Спарринг с ботом».

---

## Часть 2. Архитектурный аудит (EGM + TRIZ)

Все критичные `file:line` и числовые метрики повторно проверены напрямую по файлам репозитория. Устаревшие замечания из `docs/audits/06-architecture-improvements.md` (разделение ключей DO `meta`/`sessions`/`match`/`journal`, `journalDelta`, лимиты WS, разбиение `handlers-expansion.ts` на `expansion/`) отсеяны как уже исправленные.

### 1. Статус конвенций `AGENTS.md`

| # | Конвенция | Статус | Ключевое доказательство |
|---|---|---|---|
| 1 | `domain` чистый (только Immer) | **PASS** | `packages/domain/package.json:12` |
| 2 | Нет хардкода карт и героев | **FAIL** | 368/382 механик (96,3%) — однокартовые; inline-проверки в `damage.ts`, `turn.ts`, `play.ts`, `bot.ts`, `store.ts:678-691` |
| 3 | Константы правил только из `CONFIG` | **FAIL** | `landRequirementPerCard` игнорируется в `play.ts:263`, но используется в `bot.ts:1621+`; `MAX_JOURNAL_LINES=500` и тюнинг DO вне `CONFIG` |
| 4 | Скрытие информации | **PARTIAL** | `viewFor` изолирует руку/колоду, но `broadcast()` шлёт всем `allSockets()` без auth (`room.ts:1345-1347`), `GameEventWireSchema` — `.passthrough()`, `peekReorder` не чистит `peeks` |
| 5 | Тонкий UI | **FAIL** | 4× дубли геометрии зон, 3× легальности целей, `CardMesh.tsx:138-147,434-467`, `CombatForecast.tsx:12-66,225-288`, `store.ts:545-691` |
| 6 | Английский код / русский контент | **FAIL** | Русские UI-строки и regex-правила по тексту карт (`/тыкв/i`, `/глаз/i`, `/пирог/i`) внутри `domain` |
| 7 | `zod` только на границе | **PASS** | Нулевые импорты `zod` вне `packages/protocol` |

### 2. Верифицированные P0-блокеры (12 шт.)

1. **Прослушка неавторизованных WebSocket и DoS сокетами** (`apps/server/src/room.ts:270-279,1328-1347,1420-1428`; `apps/server/src/index.ts:21-31,85-89`). `broadcast()` вызывал `this.allSockets()` вместо `authenticatedSockets()`; в `fetch` не было проверки `Origin`, лимита unauth-сокетов и дедлайна `join`; неавторизованные сокеты переживали очистку комнаты.
2. **Чит валидации колоды: сервер и `domain` принимают `4× 'rainbow'` земли** (`apps/server/src/deck.ts:2,26-28`; `packages/domain/src/match/create.ts:85-90` vs `apps/client/src/decks.ts:135-137`).
3. **3× дублирование таргетинга и 4× геометрии зон → баги линий и фильтров** (`zones.ts:74-103`, `bot.ts:145-185,235-900`, `targeting.ts:104-143,220-270,700-856`, `CombatForecast.tsx:12-66,225-288`).
4. **Обход запрета абилок героя в 1-м раунде (1v1 и 2v2) + расхождение на клиенте** (`hero.ts:38-45` vs `floop.ts:59-70`, `combat.ts:83-88`, `CardMesh.tsx:138-147`).
5. **Вечный софт-лок муллигана при `disconnect_loss` в FFA 3–4** (`apply.ts:126-160`, `mulligan.ts:42-48`).
6. **2v2-баг `patient_saint_pimm_ice_win` и потеря `on_draw`-триггеров в `startPlayerTurn`** (`turn.ts:86-98,135-150`).
7. **Рассинхрон `armedFreePlays` в `viewFor`** (`packages/application/src/view.ts:187-207` vs `play.ts:58-85`).
8. **Гонка `disposeAllTextures()` навсегда ломает сканы между матчами** (`textures.ts:37-83,236-251,294-307,570-635`).
9. **Мутации Zustand/`setState` внутри `useFrame` + сброс анимации руки + пропущенный `invalidate()`** (`CardMesh.tsx:328-340`, `AnimLayer.tsx:559-561,611-615`, `Hand.tsx:140-141,485-503,806-815`).
10. **Мёртвые слушатели событий в `Hud.tsx` и потеря вторых абилок в `HudSidebar.tsx`** (`Hud.tsx:51-71`, `HudSidebar.tsx:114`).
11. **Утечка `@card-wars/content` (860 КБ raw `cards.json`) в бандл Главного меню + 3,36 МБ лишних JSON в `dist/content/`** (`App.tsx:4`, `store.ts:2,678-691`, `apps/client/vite.config.ts:91-100`).
12. **Коллизия `prebuild` в CI/`deploy.bat` + два расходящихся `wrangler.jsonc`** (`.github/workflows/ci.yml:21-25`, `apps/client/package.json:6`, `wrangler.jsonc` vs `apps/server/wrangler.jsonc`).

### 3. Ключевые P1 и P2

- **P1:**
  - Эрозия `AGENTS.md` #2: 368/382 однокартовых механик, 28 мёртвых хэндлеров, ~20 side-tables в `MatchState`.
  - Отказоустойчивость DO `Room`: `rematch` без `requireHost`, `broadcast`/`serializeAttachment` до `persist()`, гонка `load()`, баг паузы/резюма в disconnect-alarm, отсутствие `'ping'`, auto-reconnect и `journalSeq` resync на клиенте.
  - Баги `destroySelf`, `lethal_save`, `peekReorder`; `time_expired` доступен в клиентском `CommandSchema`; `GameEventWireSchema` — `.passthrough()`.
  - Русские строки и regex по тексту карт в `domain` (`AGENTS.md` #6).
  - 3D-производительность: `SourceAnchorBridge` (reflow каждый кадр), `raycast={NO_RAYCAST}` на группах, неинстансированные жетоны, необщие материалы рубашек, O(853) `catalog.find` в `textures.ts:133`.
  - `DeckEditor.tsx` (2 341 LOC, 33 `useState`, 14 `useMemo`, 24 `useCallback`, 7 `<CwDialog>`): O(853) фильтр и `sessionStorage` на каждый кейстрок, 4× `getBoundingClientRect()` в `useHoldZoom`.
  - CSS-монолит (8 691 LOC / 203 КБ, инверсия `@layer`, 70 дублей селекторов, 76 мёртвых классов в `layout.css`, 0 CSS code-splitting).
  - 2 853 LOC legacy golden-тестов покрывают 0 живых карт; в CI нет проверки свежести `generated/*.json`, `ab.mechanic`, Playwright, `eslint-plugin-react-hooks` и `no-restricted-imports`.
  - Дрейф `docs/{CONFIG,TECH,COMMANDS,UI,UI-3D}.md`.
- **P2:**
  - Инверсия слоёв (`application` 402 LOC vs `room.ts` 1 484 LOC и `store.ts` 691 LOC); дубли `requireActiveMain` (4×) и `additionalCost` (4×); `MAX_JOURNAL_LINES=500` вне `CONFIG`.
  - `WeakMap` rate-buckets сбрасываются при гибернации; боты без fallback после `BOT_MAX_RETRIES`; утечка `error.message`; `nickname` без `.trim()`; `afterEffects` в 2v2 (`deaths.ts:280-290`); неточности `journal.ts:76-78,109-110`.
  - Мёртвый код (`layout.ts`, `DeckEditor.tsx:429-431`, `PlayerBoard.tsx:81-89`, `Scene.tsx:70-76`), устаревший `docs/STRUCTURE.md`, перенос строки в `docs/OFFICIAL_DECKS.md:538-539`, 972-й объект `kind: "other"` в `docs/CARDS.md:88`.

### 4. TRIZ-прорывы

| Системный тупик | TRIZ-паттерн | Решение |
|---|---|---|
| **A. 8 691 LOC CSS + 2 341 LOC `DeckEditor`** | Inversion + Segmentation | Инверсия `@layer tokens, base, kit, layout, overrides;` + route-CSS в lazy-чанках + распил `DeckEditor` на 5 компонентов и `useDeckEditorFilters` (`useDeferredValue`). |
| **B. 860 КБ `cards.json` + 3,36 МБ JSON + 4× дубли правил** | Preliminary Action + Extraction | Считать `validTargets`, `canFloop`, `isFirstRoundRestricted`, `tokenRemoval` и боевой прогноз на сервере в `viewFor`; резать каталог на `client-lite` и `server-full`; в `dist/content/` копировать только картинки. |
| **C. 368/382 однокартовых хэндлеров + ~20 side-tables** | Segmentation + Intermediary | Свернуть ~20 side-tables в `ActiveEffect[]` (единый `expires`) + scoped `counters` + `instance.flags` + декларативные хуки. |
| **D. Гонки DO `Room` и гибернация** | Beforehand Cushioning + Intermediary | Единая транзакционная обёртка (`load → mutate → persist → broadcast(authenticatedSockets) → scheduleAlarm`) + `LobbyService` в `application` + клиентский heartbeat/auto-reconnect с `journalSeq` resync. |

### 5. Дорожная карта

- **Волна 0 (горячие P0, выполнена 2026-12-19):** безопасность WS в `index.ts`/`room.ts`, запрет `'rainbow'` в стартовых землях, единый `isFirstRoundRestricted`, `disconnect_loss` в муллигане, `patient_saint_pimm_ice_win` 2v2 + возобновляемый `startPlayerTurn`, `armedFreePlays` в `viewFor`, `cacheGeneration` в `textures.ts`, уборка `setState`/мутаций из `useFrame` + `Hand.tsx`, фикс событий в `Hud.tsx`/`HudSidebar.tsx`, уборка `prebuild` и синхронизация корневого `wrangler.jsonc` для Cloudflare Workers Builds, вынос `quality.ts`, фильтрация `.json` в `vite.config.ts`, точечные мобильные P0-фиксы в `overrides.css`.
- **Волна 1 (консолидация, выполнена 2026-12-24):** единый `validateDeckRules` (`@card-wars/domain/deck`, без утечки `immer` в клиент); строгий `ClientCommandSchema` (без `time_expired`/`disconnect_loss`) и строгий `GameEventWireSchema` (37 событий, без `.passthrough()`); серверный расчёт `zone.facing`, `card.canFloop`/`floopBlockReason`, `firstRoundRestricted`, `canAttackThisTurn`, `combatForecast` и приватного `pending.validTargets` в `viewFor` с упрощением `CombatForecast`, `CardMesh`, `targeting.ts` и `bot.ts`; инверсия `@layer tokens, base, kit, layout, overrides;` + WCAG/UX-правки Stitch (контраст эмоций и disabled-кнопок, `.cw-ink-title` на бумаге, кривая маны, HP/AP в рейле 52px, бейдж активной колоды в меню, без дубля кода комнаты, бумажные инпуты в редакторе, `OrientationGate` `z-index: 400`, шрифты `>= 12px`, 4 колонки микрокарт `< 480px`, короткая кнопка бота); декомпозиция `DeckEditor.tsx` (2 341 → ~380 строк + 7 модулей в `decks/editor/` + `useDeferredValue` + debounce `sessionStorage`); усиление CI (`eslint-plugin-react-hooks`, `no-restricted-imports`, `catalog:check`, Playwright `visual-a11y` job).
- **Волна 2 (стратегия, 1–2 недели):** `client-lite`/`server-full` контент-пайплайн; перенос текстовых трейтов в данные; консолидация `MatchState` и удаление 28 мёртвых хэндлеров; `LobbyService` + reconnect; инстансинг 3D-жетонов; полная синхронизация `docs/`.
- **Запланировано после Волны 1 (doc-first):** [Интерактивный стенд механик](../../MECHANICS-SANDBOX.md) и [Лаборатория дизайна](../../DESIGN-LAB.md) с обязательным использованием Context7 MCP.
