# Интерактивный стенд тестирования механик (UI/UX Sandbox)

Спецификация локального полностекового стенда для проверки движковых механик Card Wars v3. Обновлено по принципу doc-first перед реализацией.

## 1. Обязательный рабочий процесс (Context7)

При проектировании и разработке стенда, а также при любых изменениях библиотек/фреймворков (React 19, React Three Fiber, Three.js, Zod v4, Vite, Playwright, ESLint 9 и др.), **всегда использовать Context7 MCP** (`context7_context7`: `resolve-library-id` → `query-docs`) для получения актуальной документации и API вместо опоры на устаревшие предположения.

## 2. Доступность и границы безопасности (strictly local-only)

- Маршрут `/sandbox` и WebSocket-эндпоинт `/ws-sandbox?session=<id>` работают **строго локально** (`localhost` / `127.0.0.1` в `wrangler dev` / `vite dev`).
- На продакшн-домене Cloudflare Workers (`card-wars.lkv414.workers.dev`):
  - клиентский роут `/sandbox` выполняет редирект `history.replaceState(null, '', '/')` обратно в Главное меню;
  - серверный Worker отвечает `404 Not found` на любые запросы к `/ws-sandbox`;
  - внутри `Room` Durable Object действует защита в глубину (`isLocalHostname` проверка).
- Вход для разработчика: прямой URL `/sandbox`, скрытый раздел внутри диалога «Настройки» Главного меню (отображается только на `localhost`/`127.0.0.1`) и быстрый переключатель в шапке на `/design-lab`.
- Модуль загружается через `lazy(...)` и не увеличивает стартовый бандл Главного меню.

## 3. Полностековая архитектура

Стенд прогоняет настоящую интеграционную цепочку без отдельной «поддельной» логики на клиенте:

```
Client (/sandbox, lazy)
  ↔ WebSocket /ws-sandbox?session=<id> (SandboxClientMessageSchema / SandboxServerMessageSchema)
  ↔ apps/server Worker (local-host gate)
  ↔ Room Durable Object (изолированный инстанс sandbox-<id>, без миграций DO)
  ↔ apps/server/src/sandbox.ts (динамический сборщик фикстур + реестр ~30+ механик)
  ↔ packages/domain (чистый движок: applyCommand + runSandboxAbility)
  ↔ packages/application (viewFor: персональный снапшот, myPeek только владельцу)
  ↔ Client Scene + AnimLayer + Hud + AnchoredPromptLayer + CardShowcaseOverlay
```

- `apps/client` не импортирует `@card-wars/domain` и `immer`.
- Ноль хардкода ID карт: все фикстуры выбираются динамически из `catalog` по типу, характеристикам и свойствам (`creature`, `building`, `spell`, `companion`, `rumble`, `absorb`).
- Все константы правил берутся только из `CONFIG`.
- В продакшн-схемах `ClientMessageSchema` / `ServerMessageSchema` не появляется отладочных команд — для стенда выделены отдельные строгие схемы `SandboxClientMessageSchema` и `SandboxServerMessageSchema` в `@card-wars/protocol`.

## 4. Компоновка экрана (Zero-Scroll)

- Корневой контейнер — `100dvh`, `overflow: hidden` (`overflowX <= 1px`, `overflowY <= 1px`).
- **Левая/основная часть — живой предзаполненный 3D-игровой стол:**
  - Поддержка переключения раскладки: `1v1`, `FFA 4`, `2v2 Стена`, `2v2 Соседи`.
  - Кнопки быстрого управления: сброс стола, `+3 действия`, снятие зависшего выбора, возврат в меню, переход в `/design-lab`.
  - Предзаполнены: здоровые/раненые/щитованные/подожжённые/флюпнутые существа, стек поглощения (`absorbed`), несколько строений в одной зоне, разные типы земель (включая замороженные с жетонами мороза и перевёрнутые), компаньон, рука, непустая колода, сброс.
- **Правая панель (~320px на десктопе, выдвижная на мобильных/узких экранах):**
  - Поиск/фильтр по механикам (прокрутка разрешена **только** внутри `.sandbox-list-scroll`).
  - Закреплённый эталонный сценарий сверху: **«3 с верха колоды → 1 в сброс, 2 в руку»**.
  - Категоризированный список (~30–34 примитивов движка):
    1. **Колода и просмотр:** `peek_top3_discard1` (эталон), `peek_top1_keep_or_discard`, `reveal_top3_pick_hand`, `reveal_top3_to_deck_top`, `draw_2_cards`.
    2. **Выбор целей на столе:** `damage_opponent_creature`, `heal_own_creature`, `buff_any_creature`, `destroy_opponent_building`, `bounce_own_creature`, `damage_creature_or_player`, `target_opponent_player`, `move_own_creature`, `swap_two_creatures`.
    3. **Урон и жетоны:** `distribute_damage_add`, `redistribute_damage_own`, `remove_tokens_up_to_n`, `remove_tokens_exact_k`, `burn_creature`, `grant_shield`.
    4. **Земли и статусы:** `freeze_land`, `flip_land`, `set_land_type`, `freeze_creature`, `ready_creature`.
    5. **Выборы и модалки:** `optional_draw_2`, `choose_option_branch`, `choose_amount_draw`, `heal_or_damage_ask`.
    6. **Рука, сброс и бой:** `discard_from_hand_pick`, `play_from_discard`, `banish_visible_card`, `coin_flip_demo`, `lane_strike_all_demo`.
  - Сворачиваемая лента последних реальных событий `GameEvent`, пришедших от сервера.

## 5. Эталонная 3D-анимация (`peek_top3_discard1`)

Улучшение разделяется со всеми настоящими матчами (`AnimLayer.tsx` + `CardShowcaseOverlay.tsx`):
1. При запуске `peek_top3_discard1` сервер через чистую операцию `peek_deck_top(3)` открывает приватное окно `myPeek` (видимое **только владельцу**) и ставит `effect_step` на `resolve_peek_discard_draw`.
2. В 3D-сцене `AnimLayer` вылетают 3 карты из 3D-колоды (`deckAt`) веером к камере (`peekFanWorldPos`), после чего `CardShowcaseOverlay` плавно раскрывается со staggered-анимацией (`transform` + `opacity`, с учётом `prefers-reduced-motion`).
3. Игрок кликает по 1 карте для сброса → уходит реальная команда `resolve_choice`.
4. На ответе сервера (`card_discarded` + `card_drawn` без утечки ID в `card_drawn`):
   - **1 выбранная карта** летит с позиции веера к 3D-стопке сброса (`discardAt`);
   - **2 оставшиеся карты** летят с позиции веера в руку (`handWorldPos`).

## 6. Что НЕ входит в область стенда

- Мультиплеер внутри стенда (одиночный отладочный стол).
- Изменение баланса и правил карт.
- Доступность на продакшн-деплое Cloudflare Workers.
