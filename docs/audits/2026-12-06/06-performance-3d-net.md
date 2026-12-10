# Аудит производительности, бандла, 3D-сцены и сети (2026-12-06)

Повторный технический аудит клиента, 3D-сцены, ассетов и серверной сериализации с проверкой актуального кода и собранных артефактов (`apps/client/dist`) относительно прошлых отчётов [`docs/audits/04-performance.md`](../04-performance.md) и [`docs/audits/05-3d-scene.md`](../05-3d-scene.md).

---

## 1. Сводка: что исправлено vs что актуально сегодня

| Прошлый ID | Статус | Текущее состояние в коде и сборке |
|---|---|---|
| `04-perf` **P1** (legacy JSON в клиенте) | ✅ Исправлено | `packages/content/src/index.ts` импортирует только `cards.json`, `heroes.json`, `lands.json`. Чанк `content-*.js` уменьшился с 1 086 КБ до **712 004 Б**. |
| `04-perf` **P2** (`content` грузится на главном меню) | ❌ **Остаётся + усугублено** | `content-BUyY5NAj.js` (712 КБ), `three-1yM3QNjb.js` (745.8 КБ), `r3f-DdxyirHa.js` (189.3 КБ) и `zod-DxAdZtJr.js` (94.1 КБ) **все** статически подключены из entry-чанка и имеют `<link rel="modulepreload">` в `apps/client/dist/index.html:48-53`. |
| `04-perf` **P3** (`DeckEditor` фоновый `new Image()` в `requestIdleCallback`) | 🟡 **Частично исправлено** | `requestIdleCallback` и фоновый `new Image()` удалены из `DeckEditor.tsx`, добавлены `loading="lazy"` (после 24-й карты) и `decoding="async"`. Однако в `DeckPreview.tsx:196` все 40+ карт колоды всё ещё имеют `loading="eager"` без `decoding="async"`. |
| `04-perf` **P4** (`ctx.storage.put('room', state)`) | 🟡 **Частично исправлено** | `apps/server/src/room.ts` разделён на 4 ключа (`meta`, `sessions`, `match`, `journal`, v2), обновляемых по dirty-флагам. Но `journal` перезаписывается целиком до 500 строк, а `match` — целиком на каждый ход. |
| `04-perf` **P5** (полный журнал в каждом `viewFor`) | 🟠 **Реализовано с 2 багами** | Добавлен `journalDelta`, но: (1) при достижении лимита 500 строк дельта в `handleCommand` ломается и шлёт `[]`; (2) в `alarm()` (ходы ботов и таймеры) дельта вообще не передаётся, и отправляется **весь журнал целиком**. |
| `04-perf` **P6** (`backdrop-filter` и `quality=low`) | ❌ **Остаётся (выросло до 8)** | Найдено 8 правил `backdrop-filter: blur(...)` в CSS; `ui.quality === 'low'` влияет только на WebGL `<Canvas>`, но не отключает `backdrop-filter`. |
| `04-perf` **P7** (`three` ~728 КБ в отдельном чанке) | ❌ **Попал в initial load** | `three-1yM3QNjb.js` (745 783 Б) больше не ленивый: он подгружается сразу на главном меню (см. §2). |
| `05-3d` **S1** (`new THREE.Vector3/Color` и `useFrame`) | 🟠 **Остаётся точечно** | `CardMesh.tsx:255` создаёт `new THREE.Vector3(...)` внутри `useFrame` при перетаскивании со стола; `DamagePile.tsx:215` аллоцирует `[...simRef.current.values()]` каждый кадр. |
| `05-3d` **S2** (общие геометрии/материалы, `InstancedMesh`) | 🟡 **Частично исправлено** | Добавлен `sharedResources.ts`, `DeckPile` и `OpponentHand` переведены на `<instancedMesh>`. Но `CardMesh`, `HandCard`, `LivesTokens` (до 80 draw calls) и `DamagePile` всё ещё создают отдельные геометрии/материалы на каждый меш. |
| `05-3d` **S3** (`shadow.mapSize`) | ✅ Исправлено | `Scene.tsx:166-180` — один `spotLight` с `shadow-mapSize={[1024, 1024]}`, включаемый только при `quality === 'high'`. |
| `05-3d` **S5** (dev-оверлей `renderer.info`) | ❌ **Остаётся** | Метрики draw calls / геометрий / текстур в UI не выводятся (только глобальные ссылки `window.__cw*` в `Scene.tsx:108-143`, без cleanup). |

---

## 2. Размеры сборки и критическая регрессия code splitting (P0/P1)

### 2.1. Фактические размеры артефактов (`apps/client/dist/assets`)

| Файл | Размер (байт) | Назначение | Грузится на главном меню? |
|---|---:|---|---|
| `three-1yM3QNjb.js` | 745 783 | Three.js | **Да** (`modulepreload` + static import) |
| `content-BUyY5NAj.js` | 712 004 | Каталог 853 карт, 74 героев, 44 земель | **Да** (`modulepreload` + static import) |
| `index-3JFnEG_S.js` | 290 436 | Entry-бандл (React app, store, меню) | **Да** |
| `r3f-DdxyirHa.js` | 189 280 | `@react-three/fiber` **+ `react` / `react-jsx-runtime`** | **Да** (`modulepreload` + static import) |
| `index-DQggs4Yg.css` | 129 059 | Все CSS-стили приложения | **Да** |
| `zod-DxAdZtJr.js` | 94 065 | Схемы `zod` | **Да** (`modulepreload` + static import) |
| `GameShell-DE5G_sGl.js` | 93 277 | Лобби, HUD, `connection.ts`, таргетинг | Ленивый (при входе в комнату) |
| `Scene-4dFCBunm.js` | 88 733 | 3D-компоненты стола | Ленивый (при старте матча) |
| `DeckPreview-BixL_R_1.js` | 54 895 | Превью колоды / `DeckEditor` | Предзагружается через 60 мс в `App.tsx:44` |
| `useLongPress-Blr6LxxM.js` | 13 091 | Общий хелпер long-press | Ленивый |
| `DecksScreen-DPiXSmI8.js` | 8 015 | Экран списка колод | Предзагружается через 60 мс в `App.tsx:44` |
| `DomGame-6ZzGD8LX.js` | 4 639 | `?debug=1` DOM-режим | Ленивый |
| `MockScene-wIzjoQqX.js` | 4 152 | `?scene=1` мок-сцена | Ленивый |

**Итого на первом экране (Главное меню):** браузер принудительно предзагружает и парсит **~2.16 МБ** (`2 160 627` байт) JS+CSS вместо минимального меню!

### 2.2. Причины (верифицировано по статическим импортам `index-3JFnEG_S.js` и `index.html:48-53`)

1. **`App.tsx:3` → `decks/landImages.ts:1` → `@card-wars/content` (712 004 Б):**
   - `App.tsx` импортирует `PRIMARY_LAND_IMAGES` только ради 7 URL для предпрогрева кеша (`App.tsx:46-49`).
   - Из-за `manualChunks` в `apps/client/vite.config.ts:129-131` весь `packages/content` склеен в один чанк `content`. Импорт 7 строк тянет в entry-чанк все 853 карты (с AST-описаниями способностей) и 74 героя.
   - Дополнительно `App.tsx:43-50` вызывает `preloadDecksScreen()` через 60 мс после монтирования, загружая чанки редактора колод даже если пользователь сразу создаёт игру.

2. **`store.ts:6` → `game/scene/cameraSnap.ts:1` → `three` (745 783 Б) + Rollup-склейка `react` в `r3f` (189 280 Б):**
   - `apps/client/src/store.ts:6` статически импортирует `parseSnapTarget` из `./game/scene/cameraSnap`.
   - `cameraSnap.ts:1` делает `import * as THREE from 'three'` и на уровне модуля создаёт `new THREE.Vector3()` (`cameraSnap.ts:148-150`), а также использует `THREE.MathUtils` (`cameraSnap.ts:175`). В результате `index-3JFnEG_S.js` напрямую импортирует `{ Vector3, MathUtils }` из `three-1yM3QNjb.js`.
   - В `vite.config.ts:121-135` выделены чанки `r3f` и `three`, но нет явного чанка для `react` / `react-dom`. Rollup поместил `react` и `react/jsx-runtime` внутрь `r3f-DdxyirHa.js`, который зависит от `three-1yM3QNjb.js`. Поэтому даже без `cameraSnap.ts` entry-чанк импортировал бы `r3f` → `three`!

3. **`App.tsx:2` / `store.ts:2-4` / `roomCode.ts:1` → `@card-wars/protocol` → `zod` (94 065 Б):**
   - Entry-бандл импортирует константу `CONFIG` из `@card-wars/protocol` (`packages/protocol/src/index.ts:3`).
   - В `packages/protocol/src/index.ts:1,15-388` вместе с `CONFIG` на верхнем уровне выполняются вызовы `z.object(...)` / `z.discriminatedUnion(...)`, которые не вырезаются tree-shaking'ом, из-за чего `zod` попадает в `<link rel="modulepreload">` главного меню.

### 2.3. Внутренний состав `@card-wars/content`

Замер UTF-8 размеров минифицированного JSON из `packages/content/src/generated/`:
- `cards.json` (853 карты): на диске `852 101 Б`, minified UTF-8 **`652 190 Б`**; без поля `abilities` — **`341 066 Б`** (экономия **311 124 Б / 47.7%**).
- `heroes.json` (74 героя): на диске `62 518 Б`, minified UTF-8 **`51 928 Б`**; без поля `ability` — **`24 916 Б`** (экономия **27 012 Б / 52.0%**).
- `lands.json` (44 земли): на диске `7 165 Б`, minified UTF-8 **`5 843 Б`**.

Также 4 разных модуля независимо строят `new Map(cards.map(...))` по 853 элементам при загрузке (`packages/content/src/index.ts:22`, `apps/client/src/decks.ts:21`, `apps/client/src/decks/DeckEditor.tsx:109`, `apps/client/src/decks/DeckPreview.tsx:7`) вместо переиспользования `catalog.getCard`.

---

## 3. Загрузка изображений и ассетов (`DeckPreview`, `DeckEditor`, `textures.ts`)

Общий объём WebP-сканов в `content/cards`: **853 файла, 229 511 958 Б (218.9 МБ)**. Service Worker (`apps/client/public/sw.js:7,140-155`) корректно ограничивает кеш `/content/` 300 записями (`MAX_CONTENT_CACHE_ENTRIES = 300`), не переполняя хранилище сразу, но текущие компоненты создают лишнюю нагрузку на сеть и главный поток:

1. **`apps/client/src/decks/DeckPreview.tsx` (P1):**
   - Строка `196`: все 40+ миниатюр карт колоды рендерятся с `loading="eager"` и **без `decoding="async"`**. При отображении списка колод (`DecksScreen`) или предпросмотра в лобби браузер немедленно ставит в очередь десятки WebP-файлов и декодирует их синхронно.
   - Строки `109` (портрет героя) и `130` (земли): также без `decoding="async"` (при `fetchPriority="high"`).

2. **`apps/client/src/decks/DeckEditor.tsx` (P2):**
   - `CatalogCardTile` (`2017-2025`) и `DeckSlotCard` (`2139-2146`) переведены на `loading="lazy"` (кроме первых 24 карт каталога) и `decoding="async"`.
   - Однако `INITIAL_CHUNK = 240` (`DeckEditor.tsx:100`), порог скролла `1600` (`496`) и `IntersectionObserver` с `rootMargin: '2400px'` (`513`) при открытии редактора сразу монтируют 240 DOM-плиток и агрессивно подгружают следующие чанки. Проверка `navigator.connection?.saveData` отсутствует.
   - Изображения слотов земель (`770`), миниатюры героя (`998`) и модалки осмотра (`1514`) не имеют `decoding="async"`.

3. **`apps/client/src/game/scene/textures.ts` (P2):**
   - `requestScan` (`59`), `heroTexture` (`237`), `cardBackTexture` (`295`), `requestLandScan` (`471`) создают `new Image()` без `img.decoding = 'async'` — декодирование 512×722 WebP + `ctx.drawImage` при массовом появлении карт в руке/на столе блокирует main thread.
   - `cardTexture()` (`133`) ищет карту линейным перебором `catalog.find((c) => c.id === cardId)` по 853 элементам вместо `contentCatalog.getCard(cardId)` (O(1) `Map`), хотя `contentCatalog` уже импортирован в строке `2`.
   - `cardTexture()` (`209`) выставляет `texture.anisotropy = 8` без ограничения по `gl.capabilities.getMaxAnisotropy()` (вопреки рекомендации `Math.min(max, 4)` из `.agents/skills/threejs-textures/SKILL.md`).
   - В кэшах `cardCache`, `tokenCache`, `spriteCache`, `heroCache` нет подсчёта ссылок или LRU-очистки в рамках длинного матча — все `CanvasTexture` живут до выхода из матча (`disposeAllTextures()` в `Scene.tsx:148`).

---

## 4. 3D-сцена: геометрии, материалы, инстансинг, draw calls и `useFrame`

### 4.1. Что сделано хорошо

- `Canvas` в `Scene.tsx:53-63`: `frameloop="demand"`, `dpr={quality === 'high' ? [1, 1.5] : 1}`, `shadows={quality === 'high'}`, один `spotLight` с `shadow-mapSize={[1024, 1024]}` (`Scene.tsx:176`).
- `NO_RAYCAST` (`raycast={null}`) применён в **49 `raycast=` пропах** по сцене (48 `raycast={NO_RAYCAST}` + 1 условный в `Land.tsx:116`, всего 60 вхождений идентификатора `NO_RAYCAST` с учётом объявления и импортов).
- `LoopController` (`Scene.tsx:553-564`) и анимационные `useFrame` запрашивают `invalidate()` только пока активны анимации/переходы/тряска.
- `SourceAnchorBridge.tsx` и `BackdropManager.tsx` используют scratch-объекты и прямую мутацию DOM/Three.js ref без `setState` и без аллокаций в `useFrame`.
- В `textures.ts` + `CardMesh.tsx:807-812` + `TableMesh.tsx:206-211` + `StatusRibbon.tsx:60-65` очистка кэшей текстур подключена к unmount сцены (`Scene.tsx:146-152`).

### 4.2. Выявленные проблемы 3D-сцены

1. **Аллокации внутри `useFrame` (P1/P2):**
   - `apps/client/src/game/scene/CardMesh.tsx:255`: при перетаскивании карты со стола (`if (draggingMe)`) каждый кадр создаётся `new THREE.Vector3(ui.ui.dragPoint!.x, DRAG_LIFT_Y, ui.ui.dragPoint!.z)` вместо переиспользования `useMemo(() => new THREE.Vector3(), [])` (как уже сделано рядом в строке `55` для `baseTarget`).
   - `apps/client/src/game/scene/DamagePile.tsx:215`: внутри `useFrame` на каждом срабатывании кадра вызывается `const now = [...simRef.current.values()]` (аллокация массива), а в строке `243` `leaving.some(...)` крутится даже когда все жетоны уже осели (`settled === true`), если сцену перерисовывает камера/рука.

2. **Отсутствие шаринга геометрий/материалов и инстансинга для карт и жетонов (P2):**
   - **`CardMesh.tsx:65, 633-640` и `Hand.tsx:547, 783-785, 835-838`:** каждая карта на столе (до 32+ в 4p) и каждая карта в руке создаёт собственный `<boxGeometry args={[CARD_W, CARD_T, CARD_H]} />`, отдельный `<planeGeometry>` хитбокса и **отдельный экземпляр** `MeshLambertMaterial` / `MeshBasicMaterial` для рубашки (`materials[3]`), хотя `cardBackTexture()` общий для всей игры. В `sharedResources.ts` вынесены только `DECK_CARD_GEO`, `OPPONENT_CARD_GEO`, `OPPONENT_EDGE_MAT`.
   - **`LivesTokens` (`PlayerBoard.tsx:487-502` + `CardMesh.tsx:699-706`):** рендерит до 20 отдельных `<TokenMesh>` на игрока — до **80 лишних draw calls**, 80 `cylinderGeometry` и 80 `meshLambertMaterial` в матче на 4 игроков, хотя используется всего 2 текстуры (`tokenTexture(1)` и `tokenTexture(3)`). Идеальный кандидат под 1–2 `<instancedMesh>` или общую геометрию/материал.
   - **`DamagePile.tsx:249-276`:** каждый жетон урона «1»/«3» (и каждый улетающий `leaving`-жетон) — отдельный `<mesh>` с собственными `<cylinderGeometry>` и `<meshLambertMaterial>`. При десятках урона на столе это десятки лишних draw calls и материалов.
   - **`Land.tsx:118, 169-175`:** 16 земель × (1 тайл + 2 `<SlotGuide>`) = 48 отдельных геометрий и материалов (при том что направляющие слотов статичны).
   - **`StatusRibbon.tsx:81-84`, `DiscardPile` (`PlayerBoard.tsx:264`), `FrostToken` (`CardMesh.tsx:726, 760`):** не переиспользуют общие `PlaneGeometry`/`BoxGeometry`/`CylinderGeometry`.

3. **Утечка ссылок в `window` при выходе из матча (`Scene.tsx:108-143`, P2):**
   - `useEffect` записывает `window.__cwScene`, `__cwCam`, `__cwGl`, `__cwSpot`, `__cwAmbient`, `__cwSetLight` в продакшен-сборке и **не очищает** их в cleanup-функции, удерживая в памяти весь граф Three.js и `WebGLRenderer` после завершения матча.

4. **CSS `backdrop-filter` не учитывает `quality='low'` (`04-perf` P6, P2):**
   - В стилях 8 правил `backdrop-filter: blur(...)` (`base.css:124`, `hud-prompts.css:412`, `overrides.css:25,383`, `layout.css:3696,3882,4245,4919`), включая полноэкранный `.cw-showcase-backdrop` (`blur(8px)` поверх WebGL-канваса). Атрибут/класс `quality` в DOM не выставляется, поэтому режим «Низкое качество (SD)» не отключает блюр на слабых мобильных GPU.

---

## 5. Сеть, снапшоты и сериализация на сервере (`room.ts`, `view.ts`, `connection.ts`)

### 5.1. Что уже улучшено

- `Room` (`apps/server/src/room.ts:151-224`) перешёл на `version: 2` хранения в Durable Object: отдельные ключи `meta`, `sessions`, `match`, `journal`.
- `handleCommand` (`room.ts:883`) обновляет только изменённые части (`meta`, `match`, `journal` — без `sessions`).
- Добавлена поддержка `journalDelta` + `journalSeq` в `packages/protocol/src/index.ts:364-368`, `room.ts:1157-1176`, `connection.ts:132-136`.

### 5.2. Подтверждённые баги и узкие места

1. **Критичный баг в `journalDelta` после 500-й строки журнала (`room.ts:879, 931-938, 1163, 1174`, P1):**
   - `Room.MAX_JOURNAL_LINES = 500`. Когда `state.journal.length` достигает `500`, `appendJournal` добавляет новые строки и обрезает массив: `state.journal = state.journal.slice(-500)` (`room.ts:936`).
   - В `handleCommand` (`room.ts:879`) сохраняется `prevJournalLen = state.journal.length` (`500`). После добавления строк `state.journal.length` снова равен `500`.
   - В `sendSnapshotTo` (`room.ts:1163, 1174`):
     ```ts
     const isDelta = prevJournalLen !== undefined && prevJournalLen <= state.journal.length; // 500 <= 500 === true
     ...
     ...(isDelta ? { journalDelta: state.journal.slice(prevJournalLen) } : {}), // slice(500) === []
     ```
   - **Итог:** начиная с 501-й записи журнала, все последующие события в живых снапшотах передаются с пустым `journalDelta: []` и теряются в клиенте! (Исправление: отслеживать `prevJournalSeq` и брать последние `added = state.journalSeq - prevJournalSeq` строк: `state.journal.slice(-added)` при `added <= state.journal.length`).

2. **`alarm()` шлёт ПОЛНЫЙ журнал (до 500 строк) при каждом действии бота или истечении таймера (`room.ts:459`, P1):**
   - В отличие от `handleCommand` (`room.ts:888`), вызов `this.broadcastSnapshots(state)` в `alarm()` (`room.ts:459`) **не передаёт `prevJournalLen` / `prevJournalSeq`**.
   - Как следствие, каждые ~900 мс при ходе бота (`BOT_ACTION_DELAY_MS = 900`) всем живым игрокам по WebSocket сериализуется и отправляется весь `state.journal` целиком (`view.journal`, до 500 строк) вместо дельты.

3. **Лишняя передача `state.journal` при расчёте хода бота (`room.ts:1003, 1015, 1027`, P2):**
   - `performBotAction()` трижды передаёт `journal: state.journal` в `viewFor(...)`, хотя `apps/server/src/bot.ts` вообще не обращается к полю `view.journal`.

4. **Перезапись полного `MatchState` и полного `journal` в DO Storage (P2):**
   - `persist()` (`room.ts:219-220`) при каждом изменении записывает целиком `match` (все 80–160 `CardInstance`, колоды и историю хода) и целиком массив `journal` (до 500 строк) единым значением. Кроме того, в `room.ts:883` условие `state.journal.length !== prevJournalLen || result.events.length > 0` перезаписывает `journal` при любых `events`, даже если они не породили строк журнала.

5. **Полные персональные снапшоты (`packages/application/src/view.ts:72-201`, P2):**
   - На каждую команду (`play_card`, `floop`, `resolve_choice`, `go_battle` и т.д.) сервер перестраивает через `viewFor()` и отправляет каждому подключённому игроку полный `PlayerView`: все `discard` массивы всех игроков (`{ instanceId, cardId }` — до 160+ объектов в 4p), все `zones`, `lands`, `myHand` (с `handCardHints`), `castSpells`, `revealed`, `teams`. На `handleJoin` (`room.ts:553-559`) повторные полные снапшоты рассылаются также всем остальным игрокам комнаты.

---

## 6. Приоритизированный план исправлений

1. **P0 — Очистить entry-бандл главного меню (убрать ~1.5+ МБ из initial load):**
   - Вынести `CONFIG` в отдельный лёгкий саб-экспорт `@card-wars/protocol/config` (без импорта `zod`), чтобы `App.tsx`, `store.ts` и `roomCode.ts` не тянули `zod` (94 КБ) на главный экран.
   - Убрать статический импорт `parseSnapTarget` из `store.ts` (перенести чистую строковую функцию в отдельный модуль без `import * as THREE` и выделить `react`/`react-dom` в явный `manualChunks: { react: ... }` в `vite.config.ts`, чтобы `index` не импортировал `r3f` → `three` 935 КБ).
   - Убрать статический импорт `PRIMARY_LAND_IMAGES` из `App.tsx` (захардкодить 7 путей или генерировать микро-манифест на сборке) и отложить `preloadDecksScreen()` на hover/focus кнопки «Гримуар колод» (без `setTimeout(..., 60)`), чтобы не грузить 712 КБ `content` на главном меню.
2. **P1 — Починить `journalDelta` на сервере (`apps/server/src/room.ts`):**
   - Заменить `prevJournalLen` на `prevJournalSeq` в `handleCommand` и `alarm()` (`broadcastSnapshots(state, prevJournalSeq)`), чтобы боты и таймеры тоже слали `journalDelta`, а после 500-й строки дельта не превращалась в `[]`. В `performBotAction` передавать `journal: []`.
3. **P1 — Разделение `@card-wars/content` на `lite` и `abilities`:**
   - Вынести `abilities` (~311 КБ в `cards.json`, ~27 КБ в `heroes.json`) в отдельный ленивый модуль для матча/таргетинга, оставив редактору колод, превью и каталогу только метаданные карт (~341 КБ до gzip). Убрать 3 дублирующие `new Map(cards.map(...))` на клиенте.
4. **P1/P2 — Оптимизировать загрузку картинок (`DeckPreview.tsx`, `DeckEditor.tsx`, `textures.ts`):**
   - В `DeckPreview.tsx:196` заменить `loading="eager"` на `loading="lazy"` (кроме первых видимых карт) и добавить `decoding="async"` на все `<img>` превью и редактора.
   - В `textures.ts` добавить `img.decoding = 'async'`, заменить `catalog.find(...)` на `contentCatalog.getCard(cardId)`, ограничить `anisotropy` через `Math.min(maxAnisotropy, 4)`, и уважать `navigator.connection?.saveData` в `DeckEditor.tsx` (уменьшить `INITIAL_CHUNK` и `rootMargin: '2400px'`).
5. **P2 — Дожать 3D-оптимизацию (`CardMesh.tsx`, `Hand.tsx`, `PlayerBoard.tsx`, `DamagePile.tsx`, `Scene.tsx`):**
   - Вынести `new THREE.Vector3()` из `CardMesh.tsx:255` (`useFrame`) и массив в `DamagePile.tsx:215` в `useMemo`/рефы; пропускать обход в `DamagePile.useFrame`, если нет ни одного активного/улетающего токена.
   - Вынести общие `CARD_BOX_GEO`, `CARD_HITBOX_GEO`, `HITBOX_MAT`, `CARD_BACK_LAMBERT_MAT`, `CARD_BACK_BASIC_MAT`, `TOKEN_GEO`, `RIBBON_GEO` в `sharedResources.ts`; перевести `LivesTokens` (до 80 draw calls) и `DamagePile` на `<instancedMesh>` или общие материалы/геометрии.
   - Убирать `window.__cw*` в cleanup (или ограничивать `import.meta.env.DEV`) и прокидывать `data-quality={quality}` на `<html>` для отключения `backdrop-filter` при `quality === 'low'`.
