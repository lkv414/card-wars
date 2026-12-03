# Техническое задание: стабилизация, полная реализация механик и полировка Card Wars v3

> Утверждено владельцем проекта (2026-12-04). Документ фиксирует объём, архитектурные решения, пошаговые спринты и критерии готовности для доведения Card Wars v3 до цельного релизного состояния.

---

## 1. Цель и рамки

- **Для кого:** новые и постоянные игроки в Card Wars v3 (десктоп, мобильные браузеры и PWA).
- **Цель:** устранить критические блокировки (невозможный старт без сохранённой колоды, сломанный реванш, дедлоки ботов и муллигана, неработающие карты/герои в 3D), довести до 100% покрытие каталога карт и героев, навести порядок в 3D-сцене, UI/UX, чистом CSS, сетевом протоколе и хранении данных Durable Object.
- **Стек и конвенции (`AGENTS.md`):**
  - TypeScript strict, pnpm workspaces (`domain`, `application`, `protocol`, `content`, `server`, `client`).
  - `domain` остаётся чистым (только Immer, сидированный RNG через порт, константы только из `CONFIG`, ноль хардкода карт).
  - DOM-UI на чистом модульном CSS (без Tailwind CSS / shadcn/ui) в крафтовой эстетике «войлок + бумага»; 3D на React Three Fiber + Three.js (без `@react-three/drei`).
  - Интерфейс и игровой контент — только на русском языке.

### Что НЕ входит
- Переезд на Tailwind CSS / shadcn/ui.
- Регистрация, аккаунты, профили, ладдер/рейтинг, глобальная статистика матчей.
- Донат, магазин или платная косметика.
- Добавление новых карт/героев/земель сверх существующего каталога (`853 / 74 / 44`).
- Замена процедурного Web Audio в `SoundEngine` на внешние mp3/wav-треки.

---

## 2. Согласованные продуктовые и технические решения

1. **Вход новичка и колоды в лобби:**
   - В `loadDecks()` убирается фильтр по подстрокам `'бимо'`/`'билли'`, удаляющий пользовательские колоды.
   - В лобби разрешена готовность с серверной **«Временной колодой комнаты»** (`slot.deck !== null`) и добавлена кнопка **«Быстрая случайная колода»** (без автоматического засорения личного Гримуара).
   - В главном меню добавляется кнопка **«Быстрый спарринг с ботом»**.
   - Хост в лобби может выбирать колоду/тему для добавленных ботов.
2. **Реванш и жизненный цикл комнат:**
   - Кнопка **«Реванш»** на экране финала возвращает всю комнату (людей, ботов, настройки) в то же лобби (`lobby`) по WebSocket без перезагрузки страницы.
   - На завершённые комнаты (`phase === 'finished'`) ставится TTL-очистка через `alarm()` с освобождением 4-значного кода комнаты.
   - На финальном экране исправляется инвертированный текст сдачи для проигравшего (`!hasWon` → `'Вы сдались'`).
3. **3D-сцена (`UI-3D.md`):**
   - **Подключается `BackdropManager`** (сменяющиеся фоны Земель Ууу в режиме `HD`).
   - **Удаляется `CardCustomMaterial`** и все мёртвые ветки `ShaderMaterial` из `CardMesh.tsx` и `Hand.tsx` (карты остаются без фойл-бликов).
   - Плоские 2D-биллборды пикника на столе (`TableMesh.tsx`) заменяются на простые low-poly 3D-объекты с точным контактом к столешнице (`y = -4`) и контактным затенением.
   - Исправляется порядок кадров `CameraRig` → `Hand`, сброс позы при затухании `cameraTrauma` до `0`, учёт `prefers-reduced-motion`, zero-allocation в `useFrame`, `InstancedMesh` для жетонов урона/жизней, `SRGBColorSpace` в `StatusRibbon`, `webglcontextlost`/`webglcontextrestored` и `O(1)`-поиск по каталогу.
4. **Мобильный режим и доступность:**
   - `OrientationGate` становится **закрываемым** (кнопка «Продолжить вертикально» + ограничение CSS на `(pointer: coarse)`), чтобы портретный режим и нижняя панель работали на телефонах.
   - Убирается `maximum-scale=1.0, user-scalable=no` из `index.html`.
   - Муллиган доступен поверх мобильного HUD без необходимости открывать скрытую боковую шторку.
   - Короткий тап по карте на поле (вне драга и таргетинга) открывает `CardZoomModal` даже в свой главный ход.
5. **Полная реализация каталога (`853` карты / `74` героя):**
   - В работу включены устранение краша `crust-crusher-32c9376`, пустой активки `blacksmith-7fbf96a`, легаси-ID (`haystack-046ac0b`, `homeschooling-2ad57d7`, `pukhlyy-pingvin-acc7a53`), а также **полная доработка всех 45 пустых пассивок, ~174 шаблонных заглушек в `handlers-expansion.ts` / `handlers-audit.ts` и 49 недостающих героев (`heroes.json`)**.
   - В каталоге на этапе сборки (`tools/build-catalog.mjs`) добавляются механические теги и признак готовности `hasAbility`, а также жёсткая валидация схем (запрет пустых активных способностей и несуществующих `cardIds`).

---

## 3. План по спринтам

### Спринт 0 — Документация и ТЗ (Doc-first)
- Создать настоящее ТЗ (`docs/TZ-V3-POLISH.md`).
- Синхронизировать с фактом и целевым состоянием: `docs/README.md`, `docs/STRUCTURE.md`, `docs/UI.md`, `docs/UI-3D.md`, `docs/TECH.md`, `docs/COMMANDS.md`, `docs/RULES.md`, `docs/OPEN_QUESTIONS.md`.
- Очистить противоречия в `.agents/skills/{threejs-controls,r3f-best-practices,threejs-textures}/SKILL.md` (убрать `@react-three/drei` `OrbitControls`, обновить счётчики каталога до `853 / 74 / 44`).

### Спринт 1 — Критическая стабильность, сервер, боты, базовый домен и SW
- **Сервер (`apps/server`):**
  - Исправить `botsNeedAction` (учитывать `match.pending?.player`) и `performBotAction` (убрать безусловный `time_expired` для ботов, чтобы работал `resolvePendingForBot`; не входить в 900ms-цикл alarm, когда `pending` ждёт человека).
  - Исправить `bot.ts`: `{ kind: 'creature' }` для строений, учёт линии/соседства/фильтров/поляризации целей (`any_creature`), `wordSetup` в границах `min..max`, `hero_ability`, снятие глобального бана на round-1 floop в `2v2 neighbors`, не отменять весь ход при одном отказе; добавить выбор колоды ботам в лобби.
  - Добавить команду `rematch` в протокол и `Room` + TTL-очистку завершённых комнат; починить обрыв в `mulligan`, закрытие дублирующих вкладок с тем же токеном, корректный расчёт `reconnectDeadlineMs` при множественных обрывах и отсутствие авто-поражения в соло-матче против ботов.
  - Обернуть `ws.send()` в `try/catch`; перевести DO `Room` с монолитного ключа `'room'` на сегментированные SQLite-таблицы (`ctx.storage.sql`) и дельта-стриминг журнала (`journalDelta` + `journalSeq`).
  - Починить `apps/server/src/index.ts` (отдавать `404` вместо `200` JS на отсутствующие чанки) и `sw.js` (не кэшировать `no-store`, `.catch()` на `cache.put`, LRU-лимит для `card-wars-content-v1`); убрать 3-секундный сброс из `index.html` в пользу `vite:preloadError`.
- **Домен и протокол (`packages/domain`, `packages/application`, `packages/protocol`):**
  - Исправить `afterEffects` (ограниченный фикс-пойнт после `drainTriggers` + вызов на ветке исчезнувшего источника в `resolvePending`).
  - Единый примитив `destroyInstance` (вместо разрозненных `killInstance` без `enqueueLeavePlay`/`on_death`), `noteDiscard` во всех ветках `handlers-audit.ts`, проверка `ability.conditions` *до* списания цены в `hero.ts`, фикс `armFreePlay` в `play.ts`, замена захардкоженных `zones[z]` и `4` на `opponentZoneFor` и `zones.length`.
  - Устранить утечку скрытых `instanceId` в `hand_revealed` и `cards_revealed`; исправить `journal.ts` (`hand_revealed` и `card_returned`); пробросить `burnTokens` в `CardViewSchema` / `PlayerPublicViewSchema` и `viewFor`.
  - Починить краш `crust-crusher-32c9376` (`damage_redirect.from`), `blacksmith-7fbf96a`, `honeycomb-hideaway-1544402`, `homeschooling-2ad57d7` и легаси-ID (`haystack-046ac0b`, `pukhlyy-pingvin-acc7a53`), добавить валидацию схем в `tools/build-catalog.mjs`.
  - Добавить юнит/интеграционные тесты на `Room` DO и расширить `view.test.ts` на Fog of War по всем типам событий.

### Спринт 2 — Полная играбельность 3D + Mobile + UI/UX + продуктовые фичи
- **Геймплейные мосты клиента (`apps/client/src/game/`):**
  - Подключить `hero_ability` (кнопка в `HudSidebar` + клик/осмотр `HeroStand` в `PlayerBoard` + просмотр героев в `CardZoomModal`).
  - Подключить `play_card` с `targets` и `additionalCost` в `targeting.ts` и `Hand.tsx`; разрешить клик по строениям (`own_building` / `opponent_building` / `any_building`) в `CardMesh.tsx`; снять блокировку камеры во время `ui.targeting`; синхронизировать `targeting.ts` и `CombatForecast.tsx` с доменом (вкл. 1-й круг `2v2 neighbors`).
  - Вернуть запасной сброс в правый нижний угол (над нижней панелью) на мобильных, сделать кнопку «Разморозить» доступной напрямую, показывать живые `effAttack`, `effDefense`, `bonusAttack`, `bonusDefense`, число `shield`, `iceTokens`, `burnTokens`, мини-превью карт в `discardPickers` / `myPeek` / `revealed` и браузер стопки сброса по клику на `DiscardPile`.
  - Добавить баннер 60s паузы при разрыве связи, бейджи «офлайн»/«сдался», русские тексты для всех `RejectCode`, авто-скрытие ошибок сервера, закрываемый `OrientationGate`, мобильный муллиган поверх сцены и тап-инспект карт на поле.
  - Сделать сетевые эмоции и бросок кубика d6 через WebSocket; добавить кнопку `?` (правила и горячие клавиши), 2-секундный мини-баннер причины срабатывания триггеров, анимации `card_moved`/`bonus_changed`/`shield_changed`/`dice_rolled`/`hero_ability_used` и подсказку цены/Грохота при перетаскивании.
- **3D-сцена (`apps/client/src/game/scene/`):**
  - Подключить `BackdropManager` в режиме `HD`; удалить `CardCustomMaterial` и мёртвые ветки `ShaderMaterial`.
  - Заменить плоские биллборды в `TableMesh.tsx` на low-poly 3D-пропы с контактом к столу; поправить порядок `<CameraRig />` перед `<SceneContent />`, затухание `cameraTrauma`, `prefers-reduced-motion`, zero-alloc в `useFrame`, `LoopController`, `webglcontextlost`/`restored`, `SRGBColorSpace` в `StatusRibbon`, очистку всех текстур в `disposeAllTextures()`, `InstancedMesh` жетонов, `O(1)` `catalog.getCard`/`getHero` и shadow-frustum.
- **UI/CSS и редактор (`apps/client/src/decks/`, `App.tsx`, `styles.css`, `SoundEngine.ts`):**
  - Расчистить `styles.css` (убрать 122 `--cw-c-*`, дубли `@layer overrides` и `prefers-reduced-motion`, старые `.btn-primary`/`.cw-modal-backdrop`), разбить по модулям, поправить контраст, ввести `<CwDialog>`, заменить `⬇ .txt` на `IconDownload`, локально захостить `Balsamiq Sans`, стандартизировать `LAND_META`, вывести `shakeEnabled` в настройки.
  - Починить `loadDecks()`, добавить «Временную колоду» и «Быструю случайную колоду» в лобби, «Быстрый спарринг с ботом» в меню, `React.lazy` для `GameShell`/`DeckEditor`/`DomGame`, `cards-lite` сплит и виртуализацию / `loading="lazy"` + `IntersectionObserver` в `DeckEditor`.
  - Добавить теги/диагностику земель в редакторе, умную `generateRandomDeck(heroId)`, компактные коды `v:3` (по 7-hex суффиксу) и импорт по `?deck=...`.
  - В `SoundEngine.ts` проверять `ctx.state === 'running'`, обрабатывать `'interrupted'` и `visibilitychange`, кэшировать шумовой `AudioBuffer`.

### Спринт 3 — Полная реализация всех карт и героев (45 + 174 + 49) и финальная приёмка
- Декомпозировать `handlers-expansion.ts` (4414 строк) на модули по семействам механик (`primitives.ts` + тематические подмодули).
- Реализовать недостающие подсистемы движка: `burn_creature`/`burn_player`/`on_burn`, `start_of_next_turn`, стопку заметок (`Research Notes`), монетку с перебросом (`coinflip`), зону тайм-аута (`Time Out`), голосование/уловку (`Vote`), расширенную фильтрацию скидок, сосуществование/лимиты на зоне там, где требуют карты.
- Заменить все **45 пустых пассивок** и **~174 шаблонных заглушек** на точные реализации по тексту карт, а также реализовать способности **всех 49 недостающих героев** (`heroes.json`).
- Написать golden-тесты на реальном каноническом каталоге для каждой реализованной группы карт и героев, прогнать `pnpm typecheck`, `pnpm lint`, `pnpm -r test` и e2e-смоуки (`smoke`, `smoke:bots`).

---

## 4. Критерии приёмки
- `pnpm typecheck`, `pnpm lint`, `pnpm -r test` проходят с кодом `0` (включая тесты `Room` DO, `Fog of War` и канонические тесты каталога).
- `docs/` полностью соответствует фактическому поведению кода без расхождений.
- Ни один из критических пользовательских сценариев (новичок без колоды → матч, игра за любого героя с активкой, таргетные заклинания/строения, мобильный портрет и муллиган, реванш, игра с ботами) не имеет тупиков или заглушек.
