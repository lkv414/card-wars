# ТЗ: Перенос способностей, флюпов и игровых выборов в 3D-сцену (Card Wars v3)

> **Статус:** Одобрено (Вариант 2 — разморозка земли сбросом карты с руки ИЛИ своего существа/строения со стола).  
> **Порядок реализации:** По правилу `Doc-first` (`AGENTS.md`) изменения зафиксированы в `docs/RULES.md`, `docs/COMMANDS.md`, `docs/UI.md` и `docs/UI-3D.md`. Код разбит на M0 (фундамент) → параллельно M1, M2, M3.

---

## 1. Цель и архитектурные принципы

Полностью убрать верхний игровой баннер `.pending-banner` и разрозненные текстовые модалки (`UnfreezeDialog`, `DirectUnfreezeDialog`, `DiscardBrowserDialog`) из [Hud.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/hud/Hud.tsx) и [HudSidebar.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/hud/HudSidebar.tsx), перенеся все 25 типов целей (`TargetAskKind` в [types.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/packages/domain/src/mechanics/types.ts#L58-L107)), опциональные триггеры, добор/сброс, распределение урона и разморозку внутрь **3D-сцены** и **контекстных элементов у источника**.

### Обязательные ограничения (`AGENTS.md`, `r3f-best-practices`, `ui-ux-pro-max`)
1. **Тонкий UI и единая точка истины:** клиент не вычисляет законность ходов и не дублирует правила домена; логика определения активного вопроса сводится в один общий хелпер `selectActiveAsk(view, targeting)` в [targeting.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/targeting.ts).
2. **Без `@react-three/drei`:** проекция координат источника из 3D на экран выполняется через `THREE.Vector3.project(camera)` с переиспользуемыми scratch-векторами и прямым обновлением `transform: translate3d(...)` через DOM `ref` (ноль `setState` в `useFrame`).
3. **`frameloop="demand"` и управление памятью:**
   - Никаких бесконечных 60fps-анимаций пульсации в режиме ожидания выбора — только конечный входной твин (`<= 300 мс`) / смена состояния + `invalidate()`;
   - Кэши canvas-текстур (`liveStatsCache`, `shieldBadgeCache` в [CardMesh.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/CardMesh.tsx#L497-L566) и новые бейджи) очищаются в `disposeAllTextures()` ([textures.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/textures.ts));
   - Декоративные 3D-элементы не участвуют в рейкасте (`raycast={NO_RAYCAST}`).
4. **Доступность (`ui-ux-pro-max`):** видимый `focus-visible` контур (`>= 2px`), ловушка фокуса и `Escape` в витрине карт, корректная работа поверх/под `<CwDialog>` (`CardZoomModal`), минимальная высота тач-кнопок `>= 44px` на мобильных экранах.
5. **Язык:** весь UI — русский; идентификаторы и комментарии — английский.

---

## 2. Результаты аудита текущей 3D-сцены (`3dviz-pro-max` & `egm`)

| # | Где сейчас | Проблема | Решение в ТЗ |
|---|------------|----------|--------------|
| A1 | [Land.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/Land.tsx#L132-L137) + [PlayerBoard.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/PlayerBoard.tsx#L46-L50) | На замороженной земле сейчас **два дублирующихся жетона**: цилиндр без текстуры в `Land.tsx` (смешивающий `iceTokens` и `frozen`) + `<FrostToken />` с `frostTexture()` в `PlayerBoard.tsx` по центру зоны существ (`frostLocalZ = -74`), где его перекрывает хитбокс карты существа. | Оставить `Land.tsx` только для счётчика ледяных жетонов (`land.iceTokens > 0`), а для `land.frozen` оставить **один** интерактивный `<FrostToken />`, смещённый в свободный угол тайла (`[-LAND_W / 2 + 18, 7, -LAND_H / 2 + 18]`) с увеличенным хитбоксом и `stopPropagation()`. |
| A2 | [PlayerBoard.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/PlayerBoard.tsx#L235-L332) + `#L465` | Надпись `FloatingLabel` (`y=34`) наползает на нижний край портрета героя (`y=56, h=80`) и обрезается на 22 символах (теряя `♥HP` и статус хода); красное кольцо цели `z=7` резковато; нет индикации ожидания решения соперника (`view.pending`). | Поднять/разнести по высоте подставку, портрет и табличку (увеличив лимит текста до ~32 символов / 2 строк); добавить мягкий обод цели и отображение статуса `«Думает…»` прямо в `FloatingLabel` стенда соперника. |
| A3 | [CardMesh.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/CardMesh.tsx#L354-L363) | При активном `targeting` (и будущем `damage_distribution`) блокируется `startHold` — на мобильных устройствах без ПКМ игрок не может зажать свою карту, чтобы посмотреть её `effDefense` или текст. | Разрешить долгий тап `450 мс` для открытия `CardZoomModal` даже во время `targeting` / `damage_distribution` (короткий тап выбирает цель / `+1` урона). |
| A4 | [Hud.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/hud/Hud.tsx) + [Scene.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/Scene.tsx#L300) | Все выборы + `tomatoMode` + `wordSetup` сидят в верхнем `.pending-banner`; `Hand.tsx` и `Land.tsx` не вызывают `markCardPointerDown()`, из-за чего тап/драг по приподнятой руке перехватывает `CameraRig`. | Удалить `.pending-banner` (включая томатный баннер); разнести UX по Блокам 1–5; добавить `markCardPointerDown()` + блокировку лишнего перетаскивания в режимах выбора. |

---

## 3. Функциональные блоки ТЗ

### Блок 1. Контекстный 3D-якорь решений (`SourceAnchorBridge` + `AnchoredPromptLayer`)

**Назначение:** заменить верхний `.pending-banner` для подтверждений, веток, небольших чисел, статуса таргетинга и режима помидора.

1. **Проекция 3D→экран (`SourceAnchorBridge` в [Scene.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/Scene.tsx)):**
   - В [layout.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/layout.ts) добавляется единая функция `worldOfInstance(view, instanceId)`, которая ищет карту по всем `view.order` игрокам в `zones[z].creature`, `zones[z].building` и `companion` (`worldOfCompanion`), возвращая мировые координаты с якорем по высоте (`y = 40`).
   - Приоритет определения 3D-точки якоря:
     1. Если есть `sourceInstanceId` (`targeting.sourceInstanceId` или `view.pending.instanceId`) и он найден через `worldOfInstance` → якорь на этой карте;
     2. Если `sourceInstanceId === null` (активная/триггерная способность героя `pending.player === view.me` или `targeting.base?.type === 'hero_ability'`) → `worldOfHero(view, view.me)` (`y = 108` над портретом);
     3. В остальных случаях (источник в руке, сбросе или `castSpells`) — **нижний безопасный фолбэк над 3D-рукой**.
   - **Защита от выхода за экран / за камеру / перекрытия HUD:**
     - Используется размер 3D-вьюпорта `useThree().size` (без области правой боковой панели на десктопе).
     - Если точка за камерой (`projected.z > 1 || projected.z < -1`) или выходит за безопасные границы экрана — автоматический переход на **нижний безопасный фолбэк**.
     - На мобильных (`<= 768px`) нижний безопасный отступ строго выше нижней панели и кнопки руки (`bottom >= 120px`, если рука открыта; `bottom >= 72px`, если свёрнута), ширина `min(340px, calc(100vw - 24px))`.
   - Пересчёт позиции запускается в `useLayoutEffect` (при смене `view`, `targeting`, `size`, `cameraSnap`) и в `useFrame` (когда активна анимация камеры), мутируя `transform: translate3d(...)` DOM-контейнера через единый зарегистрированный `anchorRef` (0 React re-renders).

2. **Содержимое `AnchoredPromptLayer` (строго по правилам домена [dispatch.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/packages/domain/src/mechanics/dispatch.ts#L489-L566)):**
   - **Подтверждение триггера (`view.pending?.kind === 'optional'`):** название карты/героя, краткий текст способности и кнопки **«Применить»** (`{ proceed: true }`) и **«Пропустить»** (`{ proceed: false }`).
   - **Выбор ветки (`choose_option` без `myPeek`, `heal_or_damage`):** ряд компактных кнопок-пилюль (через общий словарь `OPTION_LABELS`) + только «Отмена» (если `targeting.mode === 'active'`). *Примечание:* кнопка **«Пропустить» НЕ рендерится** для `view.pending.kind === 'target' | 'effect_step'`, так как домен отклоняет пустой выбор ошибкой `target_required`.
   - **Выбор числа (`amount`):**
     - если `max - min <= 6` (небольшой выбор, например «1 или 2 урона») — **компактные кнопки-пилюли цифр** прямо у источника;
     - если диапазон шире — компактный степпер `−` / `[значение]` / `+` + «ОК» (заменяя `min..100` ограничение в `targeting.ts`).
   - **Статус выбора цели на столе** (существа, строения, земли, игроки): название источника, *«Выберите цель (1/2)»* и кнопка **«Отмена»** (для `active`). **`renderPlayerTargetButtons()` полностью удаляется** — игроки выбираются только кликом по 3D-стендам на столе.
   - **Режим помидора (`tomatoMode`):** переносится из `.pending-banner` в компактную нижнюю пилюлю (*«Нажмите на 3D-стенд соперника» + «Выйти»*).
   - **Слово героя (`wordSetup` в начале матча):** независимый компактный оверлей у своего 3D-стенда героя (с фолбэком над рукой на мобильных/при перекрытии), чтобы не конфликтовать с одновременным `pending`.

3. **Ожидание соперника и публично вскрытые карты (`view.pending.player !== view.me`):**
   - Верхний баннер не показывается.
   - Индикация решения соперника отображается **прямо в 3D** в `FloatingLabel` над его `HeroStand` (`«… · Думает»`) и выделением строки этого игрока в `HudSidebar` (по `view.pending.player === pid`, независимо от `activePlayers`).
   - Если при этом у кого-то публично вскрыты карты (`Object.values(view.revealed).flat()`), остальные игроки видят компактный неблокирующий чип/превью вскрытых карт в углу или над столом, чтобы не терять информацию о «Газах Огра» и аналогах.

---

### Блок 2. Единая полноэкранная 3D-витрина выбора карт (`CardShowcaseOverlay`)

**Назначение:** одна общая визуальная витрина карт (крупные сканы, фокус-ловушка, `z-index: 120`), полностью заменяющая и текстовые кнопки в баннере, и старый `DiscardBrowserDialog`.

1. **Когда открывается автоматически:**
   - **Своя рука (`own_hand_card`):** выбор карты из руки (в т.ч. «возьми 3 карты и сбрось/выбери», доп. цены `discardFromHand`, `discardFromHandName` с фильтрацией в `targeting.ts` по `nameContains`/`landType` и исключением уже выбранных `collected` карт при множественном сбросе).
   - **Подсмотренные / открытые карты:**
     - `peek_card` (`charlie_card_22` и т.п.) и **любой момент, когда `view.myPeek.length > 0 && view.pending?.player === view.me`** (включая `resolve_peek` с `choose_option`: `keep` / `discard`! При `choose_option` витрина показывает карты из `view.myPeek` и кнопки `Оставить` / `Сбросить` в нижней панели);
     - `revealed_card` (карты из `view.revealed`).
   - **Выбор из сброса (`own_discard_card`, `any_discard_card`):** карты, прошедшие `filter`, с группировкой по игрокам; не подходящие по фильтру карты скрываются (в отличие от руки, где не подходящие под фильтр при `discardFromHandName` показываются приглушёнными/некликабельными для сохранения контекста руки).
   - **Режим просмотра сброса (клик по 3D-стопке сброса):** заменяет `DiscardBrowserDialog` — та же витрина в режиме просмотра с кликом для `CardZoomModal`.
2. **Особый случай `visible_card` (поле + компаньон + сброс):**
   - В `targeting.ts` дополняется поиск по `p.companion`.
   - Так как цели `visible_card` находятся и на 3D-столе, витрина не блокирует стол автоматически: карты на 3D-столе подсвечиваются для клика, а в `AnchoredPromptLayer` (если среди валидных целей есть карты в сбросе) появляется кнопка **«Выбрать из сброса»**, открывающая `CardShowcaseOverlay` со списком валидных карт сброса.
3. **Интерактивность и мобильный режим (`ui-ux-pro-max`):**
   - Кнопка **«Посмотреть стол»** (`ui.showcaseMinimized`): временно сворачивает витрину в компактную верхнюю/нижнюю пилюлю (`z-index: 46`) для оценки поля, не отменяя выбор; авто-сбрасывается при смене/завершении `pending` или `targeting`.
   - Взаимодействие с `CardZoomModal` (`<CwDialog>`): витрина **не** использует `<dialog>.showModal()`, а её обработчик `Escape` и фокус-ловушка **приостанавливаются**, пока открыт `ui.zoomedCard !== null` (при закрытии `CardZoomModal` фокус возвращается в витрину). На тач-экранах долгий тап `450 мс` открывает `CardZoomModal` и подавляет `onClick`.
   - Адаптив для landscape-телефонов (`max-height: 500px`): высота карт `clamp(130px, 44dvh, 260px)`, горизонтальный ряд/скролл с шапкой и кнопками `<= 44px`.

---

### Блок 3. Инкрементальное распределение урона по 3D-существам (`damage_distribution`)

**Назначение:** заменить `<input type="number">` в `Hud.tsx` на пошаговые клики прямо по 3D-существам.

1. **Протокол и тонкий клиент (M0):**
   - Доменный обработчик `distribute_damage` ([effects.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/packages/domain/src/mechanics/effects.ts#L691-L770)) всегда принимает **итоговый урон по каждой цели** (`>= inst.damage` в режиме `add`), а `effect.among` может быть не только «свои существа», при этом `effect.amount` может вычисляться динамически и `cap` может быть `'none'`.
   - Чтобы UI оставался тонким и точным: `PendingChoiceViewSchema` в `packages/protocol/src/index.ts` и `viewFor()` в `packages/application/src/view.ts` расширяются опциональным полем `damageDistribution?: { mode: 'reassign' | 'add'; targetIds: string[]; totalToAdd?: number; allowLethal: boolean }` (вычисляемым в домене через единый хелпер для `distribute_damage` / `redistribute_damage`).
2. **UI-состояние и визуал (`CardMesh.tsx` + `AnchoredPromptLayer`):**
   - В `UiState` добавляется `damageDraft: Record<string, number> | null`, который **всегда хранит итоговый черновой урон** карты (для `reassign` и `add` стартует с `creature.damage`).
   - **Не мутировать `DamagePile`** на неподтверждённых кликах (чтобы не дёргать физику падения/улёта жетонов). Черновой урон и дельта (`+Δ`) отрисовываются в существующем `LiveStatsStrip` ([CardMesh.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/CardMesh.tsx#L535-L575)) в формате с подсветкой добавленного/снятого урона; сама карта подсвечивается в 3D.
   - **Управление:**
     - **ЛКМ / короткий тап** по валидному 3D-существу → `+1` к его черновому урону (с проверкой потолка `allowLethal ? Infinity : effDefense - 1` и бюджета пула).
     - **ПКМ** на десктопе по существу в этом режиме → `−1` (до `min`: `0` при `reassign`, `creature.damage` при `add`), подавляя `CardZoomModal` (осмотр остаётся через долгий тап на тач-устройствах).
     - В `AnchoredPromptLayer`: переключатель режима тапа **`+1` / `−1`** (для удобного уменьшения на телефонах без ПКМ), счётчик остатка («Осталось: N» / «Добавлено: X / Y»), кнопка **«Сброс»** и кнопка **«Подтвердить»**.

---

### Блок 4. Разморозка земли в 3D через жетон мороза

**Назначение:** заменить `UnfreezeDialog`, `DirectUnfreezeDialog` и `ui.unfreezePrompt` единым 3D-сценарием.

1. **Единый интерактивный `<FrostToken>`:**
   - В `Land.tsx` остаётся **только** индикация `land.iceTokens > 0` (ледяные жетоны механик без привязки к снятию мороза).
   - При `land.frozen` в [PlayerBoard.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/PlayerBoard.tsx) / [Land.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/Land.tsx) рендерится **один** `<FrostToken />` (`FROST_D = 25.5`, `frostTexture()`) в свободном углу тайла (`[-LAND_W / 2 + 18, 7, -LAND_H / 2 + 18]`), не перекрываемом существом, с достаточным невидимым тач-хитбоксом и `e.stopPropagation()` + `markCardPointerDown()`.
   - В состоянии `myMain && !me.battleReady && !view.pending && view.myHand.length > 0` жетон подсвечивается и кликабелен.
2. **Единое состояние `ui.unfreezeMode: { zone: number; playInstanceId?: string } | null` (вместо `unfreezePrompt`):**
   - Клик по `<FrostToken>` ставит `unfreezeMode = { zone }` (при условии `myMain && !me.battleReady && !view.pending && view.myHand.length > 0`).
   - Перетаскивание существа/строения (`isSlotCard`, заклинания мороз не проверяют!) на замороженную землю ставит `unfreezeMode = { zone, playInstanceId }` только если `view.myHand.length >= 2` (если карта последняя — показывается существующая подсказка *«нужна другая карта в руке для сброса»*).
   - Вход в `unfreezeMode` автоматически раскрывает руку (`handCollapsed: false`) и сбрасывает `selectedHand`, `hoveredHand`, `dragging`, `holdingFloop`, `targeting`. Режим автоматически выходит при `Escape`, `!myMain`, `view.pending !== null` или разморозке `zone`.
   - Пока активен `unfreezeMode`:
     - Подсвечивается замороженная земля и её жетон;
     - В 3D-руке ([Hand.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/Hand.tsx)) все допустимые для сброса карты (кроме `playInstanceId`) приподнимаются и подсвечиваются голубым контуром, а драг-розыгрыш карт временно отключается (работает либо клик по карте в 3D-руке, либо перетаскивание карты в стопку сброса / на целевой жетон мороза; клик по самой `playInstanceId` заблокирован);
     - В `AnchoredPromptLayer` над рукой отображается подсказка *«Сбросьте карту из руки, чтобы снять мороз с зоны N»* + кнопка **«Отмена»**.
     - При выборе карты `chosenId`:
       - если `!playInstanceId` → отправка `discard_from_hand { player: view.me, instanceId: chosenId, unfreezeZone: zone }`;
       - если `playInstanceId` задан → вызов `startForActive(view, 'play_card', playInstanceId, played.cardId, zone)` с сохранением `unfreezeWith: chosenId` в `TargetingState.base` (чтобы карты с `additionalCost` / `on_cast` целями не падали с `target_required`), а если целей нет — сразу отправка `play_card { ..., unfreezeWith: chosenId }`.
   - Также удаляется мёртвый `selectedHand`-обработчик в `Land.tsx:74-97`.

---

### Блок 5. Портрет героя в `HudSidebar` и 3D-стенд игрока

1. **Протокол готовности героя (M0):**
   - Добавить в `PlayerPublicViewSchema` (`packages/protocol/src/index.ts`) и `viewFor()` (`packages/application/src/view.ts`) актуальные поля `heroAbilityUsesThisTurn: number` и `heroOncePerGameUsed: boolean` (без фиктивной проверки 1-го раунда, которой в [hero.ts](file:///c:/Users/dankk/OneDrive/Документы/card-wars/packages/domain/src/match/hero.ts) нет).
2. **Карточка героя в [HudSidebar.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/hud/HudSidebar.tsx) (M3):**
   - В верхней статусной секции отображается **портрет героя** (`heroImageOf(me.heroId)`), его имя, описание способности и бейдж статуса/стоимости (для активного героя: «Готово −N д.» / «Использовано» / «Мало действий»; для пассивного — без кнопки запуска).
   - **Клик по портрету активного героя** проверяет `myMain && !me.battleReady && !view.pending && me.actions >= heroCost` и запускает `startForActive(view, 'hero_ability', null, me.heroId)` (или сразу команду `hero_ability`), **автоматически закрывая мобильный drawer (`setMobileDrawerOpen(false)`)**.
   - **ПКМ / кнопка лупы** на портрете открывает `CardZoomModal` героя. Отдельная кнопка «Способность героя» в секции «Действия хода» удаляется. При свёрнутой десктопной панели (`.hud-sidebar.collapsed`) остаётся компактный кликабельный мини-аватар героя, чтобы способность не пропадала.
3. **3D-стенд игрока в [PlayerBoard.tsx](file:///c:/Users/dankk/OneDrive/Документы/card-wars/apps/client/src/game/scene/PlayerBoard.tsx) (M2):**
   - Исправляется пересечение портрета и таблички `FloatingLabel`, добавляется индикатор ожидания решения соперника (`«Думает»`), цели `opponent_player` / `any_player` и томаты выбираются исключительно кликом по 3D-стендам на столе.

---

## 4. Контракты и разбиение на Swarm-модули (ноль пересечений файлов в M1–M3)

| Этап / Воркер | Владение файлами | Задачи |
|---------------|------------------|--------|
| **M0: Фундамент + Доки** *(выполняется первым)* | `docs/UI.md`, `docs/UI-3D.md` *(+ `RULES.md`/`COMMANDS.md` при расширении разморозки)*, `packages/protocol/src/index.ts`, `packages/application/src/view.ts`, `packages/domain/` *(damageDistribution view helper + опц. правило разморозки)*, `apps/client/src/store.ts`, `apps/client/src/game/targeting.ts`, `apps/client/src/game/scene/layout.ts`, `apps/client/src/styles.css` | 1. Обновить `docs/UI.md` и `docs/UI-3D.md`.<br>2. Расширить `PendingChoiceViewSchema` (`damageDistribution`) и `PlayerPublicViewSchema` (`heroAbilityUsesThisTurn`, `heroOncePerGameUsed`).<br>3. Заменить `unfreezePrompt` в `UiState` на `unfreezeMode: { zone: number; playInstanceId?: string } | null`, добавить `damageDraft: Record<string, number> | null`, `damageInputStep: 1 | -1`, `showcaseMinimized: boolean`, `anchorSlotRef` (ref-мост для `SourceAnchorBridge`).<br>4. В `targeting.ts`: добавить `selectActiveAsk(view, targeting)`, поправить фильтры (`nameContains`, `landType`, `alive` игроков, исключение `collected` в `own_hand_card`, `companion` в `visible_card`, `on_cast` в `startForActive`, снять лимит `amount <= 100`).<br>5. В `layout.ts`: добавить `worldOfInstance(view, instanceId)`.<br>6. В `styles.css`: подключить новые пустые слои `@import './styles/hud-prompts.css';` и `@import './styles/hud-sidebar-hero.css';`. |
| **M1: Якорь, Витрина и Чистка HUD** *(после M0)* | `apps/client/src/game/scene/Scene.tsx`, `apps/client/src/game/scene/SourceAnchorBridge.tsx` *(новый)*, `apps/client/src/game/hud/AnchoredPromptLayer.tsx` *(новый)*, `apps/client/src/game/hud/CardShowcaseOverlay.tsx` *(новый)*, `apps/client/src/game/hud/Hud.tsx`, `apps/client/src/styles/hud-prompts.css` *(новый)*, `apps/client/src/styles/layout.css` | 1. Реализовать `SourceAnchorBridge` и `AnchoredPromptLayer` (вкл. `optional`, `choose_option`, `heal_or_damage`, `amount`, `damage_distribution`-панель, `unfreezeMode`-подсказку, `tomatoMode`, `wordSetup` и неблокирующий чип `revealed` для зрителей).<br>2. Реализовать `CardShowcaseOverlay` (рука, `myPeek` для `peek_card` и `choose_option`, `revealed_card`, сбросы, просмотр стопки сброса вместо `DiscardBrowserDialog`, режим сворачивания к столу и безопасный `Escape` с `CardZoomModal`).<br>3. Удалить `.pending-banner`, `UnfreezeDialog`, `renderPlayerTargetButtons`, форму `<input>` и старые CSS-правила `.pending-banner`/`.unfreeze-dialog` из `layout.css`.<br>4. Добавить `markCardPointerDown`? Нет — `Scene.tsx` уже читает `isRecentCardPointerDown()`. |
| **M2: 3D-сцена (`Land`, `CardMesh`, `Hand`, `PlayerBoard`, `textures`)** *(после M0)* | `apps/client/src/game/scene/Land.tsx`, `apps/client/src/game/scene/CardMesh.tsx`, `apps/client/src/game/scene/Hand.tsx`, `apps/client/src/game/scene/PlayerBoard.tsx`, `apps/client/src/game/scene/textures.ts` | 1. Разделить `iceTokens` (`Land.tsx`) и единый интерактивный `<FrostToken />` в свободном углу тайла (`PlayerBoard.tsx`/`CardMesh.tsx`).<br>2. В `Hand.tsx`: визуальная подсветка и подъём карт при `unfreezeMode`, блок клика по `playInstanceId`, поддержка `startForActive` с `unfreezeWith`, вызов `markCardPointerDown()` и отключение лишнего драга в режимах выбора.<br>3. В `CardMesh.tsx`: клики `+1` / ПКМ `-1` (и с учётом `damageInputStep`) для `damage_distribution`, отображение дельты в `LiveStatsStrip`, разрешение долгого тапа `450 мс` для осмотра даже при `targeting`, вызов `markCardPointerDown()` в `Land.tsx` + удаление мёртвого `selectedHand` блока.<br>4. В `PlayerBoard.tsx`: рефактор `HeroStand` (разнесение `FloatingLabel`, бейдж `«Думает»`, улучшенный контур цели).<br>5. В `textures.ts`: очистка `liveStatsCache` и `shieldBadgeCache` при выходе из матча. |
| **M3: Герой в сайдбаре** *(после M0)* | `apps/client/src/game/hud/HudSidebar.tsx`, `apps/client/src/styles/hud-sidebar-hero.css` *(новый)* | 1. Визуальная карточка-портрет героя + текст/стоимость/готовность способности + клик-активация (с закрытием мобильного drawer) + мини-аватар в свёрнутой панели.<br>2. Удалить кнопку «Способность героя», кнопку «Разморозить» и `DirectUnfreezeDialog`.<br>3. Подсветить строку игрока, от которого ожидается решение (`view.pending?.player === pid`). |

---

## 5. Проверка и критерии приёмки

1. **Автоматические проверки:** `pnpm -r typecheck`, `pnpm eslint .`, `pnpm -r test` (плюс новые unit-тесты на `targeting.ts`, `layout.ts` `worldOfInstance`, `viewFor` новые поля и логику `damageDraft`), `pnpm -r build`.
2. **Живая проверка в браузере (1v1 + 2v2 / мобильный landscape):**
   - Ни при каком сценарии не появляется верхний `.pending-banner`.
   - `optional` триггер → кнопки у 3D-источника («Применить» / «Пропустить»).
   - Обязательный `target` / `effect_step` → нет незаконной кнопки «Пропустить»; только «Отмена» для `active`.
   - Заклинание добора и выбора (`own_hand_card`) → полноэкранная витрина с фильтрацией, `Escape` поверх `CardZoomModal` не закрывает оба окна сразу.
   - `peek_deck_top` + `resolve_peek` (`myPeek` с `choose_option`) → витрина с открытой картой и кнопками `Оставить` / `Сбросить`.
   - `visible_card` → выбор карт на 3D-столе + кнопка перехода в сбросы.
   - `damage_distribution` (`reassign` и `add`) → пошаговые клики по 3D-существам, дельта в `LiveStatsStrip`, `-1`, «Сброс», «Подтвердить».
   - Заморозка → клик по 3D-жетону мороза в углу тайла → подсветка 3D-руки → сброс (или перетаскивание карты на замороженную землю → выбор другой карты → `startForActive`).
   - Герой → портрет и описание в `HudSidebar`, запуск способности кликом по портрету, выбор игрока кликом по 3D-стенду.

---

## 6. Принятое решение по разморозке (Doc-first)

Владельцем выбран **Вариант 2**: снять мороз с замороженной земли можно сбросом **либо** карты с руки (`discard_from_hand { unfreezeZone }` / `play_card { unfreezeWith }`), **либо** своего существа/строения с другой зоны поля (`discard_from_field { unfreezeZone }` / `play_card { unfreezeWith }`, при этом нельзя разморозить зону пожертвованием карты, стоящей на этой же зоне). Изменения отражены в [RULES.md](./RULES.md), [COMMANDS.md](./COMMANDS.md), [UI.md](./UI.md) и [UI-3D.md](./UI-3D.md).
