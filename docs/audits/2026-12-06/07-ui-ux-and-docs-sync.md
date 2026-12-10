# Аудит UI/UX, 3D-сцены, доступности (a11y) и синхронизации UI-документации

**Дата:** 2026-12-06  
**Область:** `apps/client/src/` (`App.tsx`, `RulesDialog.tsx`, `CwDialog.tsx`, `decks/*`, `game/lobby/Lobby.tsx`, `game/hud/*`, `game/scene/*`, `pwa/*`, `styles/*.css`, `store.ts`) и `packages/protocol/src/index.ts` в сравнении с `docs/UI.md`, `docs/UI-3D.md`, `docs/COMMANDS.md`, а также правилами скиллов `web-interface-guidelines`, `threejs-camera`, `threejs-controls`.  
**Исключения по скоупу:** специфика лобби 2×2 (где помечена как future/будущая) не аудировалась; `.archive/` не открывался.

---

## 1. Расхождения документации (`docs/UI.md`, `docs/UI-3D.md`, `docs/COMMANDS.md`) с реальным интерфейсом

### 1.1 Главное меню (`docs/UI.md` § «Подключение», «Главное меню» vs `App.tsx`, `RulesDialog.tsx`)

| # | Что написано в документации | Что реально рендерит сайт | Источник в коде |
|---|---|---|---|
| D1 | `docs/UI.md:33`: на главном меню перечислены `переключатели настроек (звук, музыка, тряска камеры, качество 3D HD/SD), кнопка ? (краткий гид)`. | На главном меню нет встроенных переключателей и нет кнопки `?`. Вместо них в подвале (`main-menu-foot-row`) находятся кнопки **«Правила»** (открывает `RulesDialog` с 4 вкладками), **«Настройки»** (открывает `CwDialog`) и условная `PwaInstallButton` («Установить игру»). В модалке настроек качество графики названо **«Высокое» / «Низкое»** (а не `HD`/`SD`), и есть ползунок **«Громкость эффектов: N%»**. | `apps/client/src/App.tsx:258-407`, `apps/client/src/components/RulesDialog.tsx:13-18`, `apps/client/src/pwa/PwaInstallPrompt.tsx:64-80` |
| D2 | `docs/UI.md:33, 90` и `docs/COMMANDS.md:17-18`: кнопки называются **«Создать лобби»** / **«Присоединиться по коду»** и **«Войти по коду»**. | В `MainMenu` кнопки/блоки называются **«Создать битву»**, блок **«Войти по коду комнаты»** с кнопкой **«Войти»**, **«Быстрый спарринг с ботом»** и **«Гримуар колод (Каталог)»**. | `apps/client/src/App.tsx:182-253` |

### 1.2 Экран всех колод и редактор (`docs/UI.md` § «Редактор колод» vs `DecksScreen.tsx`, `DeckPreview.tsx`, `DeckEditor.tsx`)

| # | Что написано в документации | Что реально рендерит сайт | Источник в коде |
|---|---|---|---|
| D3 | `docs/UI.md:47-49`: карточка колоды показывает `герой, 4 выбранные земли ... и мини-сетку всех 40 карт колоды`; описаны действия выбора, дублирования, удаления, редактирования и кнопка «Код». | В `DecksScreen` на каждой карточке есть также кнопка **«Ссылка»** (`copyShareLink`, копирует `/decks?deck=...`), не упомянутая в списке действий карточки. В `DeckPreview` между землями и сеткой карт дополнительно выводятся **счётчики типов карт** (существа / заклинания / строения) и **4-столбцовая гистограмма кривой маны (`0 / 1 / 2 / 3+`)**, а сетка отображает все `deck.cards.length` карт (и >40). | `apps/client/src/decks/DecksScreen.tsx:345-369`, `apps/client/src/decks/DeckPreview.tsx:39-57, 138-176` |
| D4 | `docs/UI.md:67, 75`: осмотр карты в каталоге по наведению / удержанию 400 мс (на тач — модалка); в правой панели на ПК по умолчанию сетка, в мобильной — без уточнения режима по умолчанию. | На десктопе в каталоге и в сетке колоды работает также **ПКМ (`onContextMenu`)** для открытия модального окна осмотра (`inspectedCard`), а в режиме «Список» — клик по строке карты. При переключении в табовую раскладку (`TABBED_LAYOUT_MQ`) `deckViewMode` по умолчанию инициализируется как **`'list'`**, а не `'grid'`; в режиме сетки рендерятся также пустые пронумерованные слоты до `CONFIG.deckSize` (40). | `apps/client/src/decks/DeckEditor.tsx:282-287, 655-661, 1329-1334, 1352-1357, 2047-2050, 2130-2133` |
| D5 | `docs/UI.md:57, 63`: режим компактных фильтров с кнопкой «Фильтры» описан как поведение при `повернутом телефоне в альбомной ориентации (max-height: 540px)`. | Медиа-запрос `SHORT_LANDSCAPE_MQ` (`(min-width: 680.02px) and (orientation: landscape) and (max-height: 540px)`) срабатывает при **любом** широком альбомном окне высотой `<= 540px` (включая уменьшенное окно десктопного браузера). | `apps/client/src/decks/DeckEditor.tsx:60, 1124-1160` |

### 1.3 Лобби (`docs/UI.md` § «Лобби», `docs/COMMANDS.md` § «Лобби» vs `Lobby.tsx`)

| # | Что написано в документации | Что реально рендерит сайт | Источник в коде |
|---|---|---|---|
| D6 | `docs/UI.md:109` и `docs/COMMANDS.md:26`: пересадка игроков — `drag & drop, клик-обмен, стрелки` (`UI.md`) / `drag & drop` (`COMMANDS.md`). | В `Lobby.tsx` есть **drag & drop** и **двухшаговый клик-обмен** (`Пересадить` → `Сюда` / `Пересадить сюда`), но **стрелок пересадки нет**. `COMMANDS.md` не упоминает клик-обмен. | `apps/client/src/game/lobby/Lobby.tsx:307-324, 533-577` |
| D7 | `docs/UI.md:105`: при клике на строку колоды `всплывает поповер с превью колоды`. | Вместо поповера открывается **модальное окно `CwDialog`** (`.cw-lobby-deck-dialog`); старые классы `.lobby-player-popover` в `layout.css` не используются. | `apps/client/src/game/lobby/Lobby.tsx:721-747`, `apps/client/src/styles/layout.css:2420` |
| D8 | `docs/UI.md:106, 110`: кнопка редактирования колоды в карточке игрока — **«Редактировать»**; кнопка готовности — **«Готов»**. | В `Lobby.tsx` кнопка называется **«Изменить»** (при отсутствии валидных колод — **«Случайная»** и **«Собрать»**), кнопка готовности — **«В бой! (Готов)»** / **«Вы готовы»**, кнопка старта — **«Начать матч!»**. | `apps/client/src/game/lobby/Lobby.tsx:413-455, 688, 700` |
| D9 | `docs/COMMANDS.md:37`: `Боты: ... колода — пресет.` | Хост может выбрать для бота в выпадающем списке либо **любую из 7 стихий земель** (генерируется случайная колода под эту землю), либо **любую из собственных валидных колод** хоста. | `apps/client/src/game/lobby/Lobby.tsx:465-495` |

### 1.4 Игровой экран, HUD и 3D-сцена (`docs/UI.md`, `docs/UI-3D.md`, `docs/COMMANDS.md` vs `Hud*`, `DiegeticHud.tsx`, `Scene.tsx`, `CardMesh.tsx`, `Land.tsx`, `PlayerBoard.tsx`, `textures.ts`)

| # | Что написано в документации | Что реально рендерит сайт | Источник в коде |
|---|---|---|---|
| D10 | `docs/UI.md:169, 180` и `docs/COMMANDS.md:66`: `при отключении игрока отображается баннер с обратным отсчётом 60 секунд («Пауза: ожидание возврата»)`. | В `HudSidebar.tsx` показывается лишь статичная плашка **`Игра на паузе (игрок отключился)`** без обратного отсчёта 60 с; на канвасе (`Hud.tsx`) баннера нет, а в `TimerInfoSchema` нет поля времени паузы реконнекта. | `apps/client/src/game/hud/HudSidebar.tsx:555-561`, `packages/protocol/src/index.ts:318-322` |
| D11 | `docs/UI.md:162`: в списке игроков — `бейджи офлайн/сдался`. | Для выбывшего или сдавшегося игрока выводится только **иконка черепа** (`.badge-dead` с `title="Сдался"` / `"Выбыл"`), текстового бейджа `сдался` нет. | `apps/client/src/game/hud/HudSidebar.tsx:790-793` |
| D12 | `docs/UI.md:186`: на экране результатов — `Кнопка «Скачать журнал (.txt)»`. | Надпись на кнопке в `MatchFinishOverlay` — **«Сургучная печать (.txt)»** (текст «Скачать сургучную летопись матча» есть только в `title`). | `apps/client/src/game/hud/DiegeticHud.tsx:167-173` |
| D13 | `docs/UI.md:150-152`: на canvas-заглушке карты нарисованы `справа от урона — ячейка бонусного урона`, `справа от хп — ячейка бонусного хп`, `слева от хп — щит`; `docs/UI-3D.md:96`: `Щит — ячейка карты (слева от хп) с числом щита`. | `cardTexture` рисует только базовые стоимость, атаку (круг снизу слева) и защиту (круг снизу справа) без ячеек бонусов и щита. Живые статы и ожог выводятся в 3D-плашке `LiveStatsStrip` по низу-центру карты, а щит — **круглой синей меткой `ShieldBadge` в верхнем левом углу** (`[-CARD_W / 2 + 10, 7, -CARD_H / 2 + 14]`), а не слева от ХП. | `apps/client/src/game/scene/textures.ts:154-205`, `apps/client/src/game/scene/CardMesh.tsx:795-803, 866-888` |
| D14 | `docs/UI-3D.md:94, 97`: `<FrostToken />` отделён от `счётчика ледяных жетонов (land.iceTokens)`; на карточке и в `CardZoomModal` отображаются `ледяные жетоны на землях (iceTokens)`. | Поле `land.iceTokens` **нигде не отображается** ни в `Land.tsx` / `CardMesh.tsx`, ни в `CardZoomModal.tsx` — рендерится только булев оверлей мороза и один `<FrostToken />` при `land.frozen === true`. | `apps/client/src/game/scene/Land.tsx:27-30, 133-138`, `apps/client/src/game/scene/PlayerBoard.tsx:63-98`, `apps/client/src/game/hud/CardZoomModal.tsx:35-252` |
| D15 | `docs/UI-3D.md:84` и скиллы `threejs-camera`, `threejs-controls`: `Якорь (LookAt): Центр стола (0, 0, 0)`; `FOV: 45–50`, `near: 1, far: 2000`; `Переключатель режимов [камеры] находится в верхней панели HUD` (`threejs-camera:25`). | `Canvas` использует `fov: 43, near: 20, far: 4500`; `cameraOrbitFor` и `interpolateCameraPose` задают ненулевой `lookOffset` (`24` в 1×1, `105` в FFA 3–4, `15` в 2×2 стенке, `85/295` в слое `combat`), то есть камера смотрит **не в `(0, 0, 0)`**. Переключателя режимов камеры в HUD нет (что верно отмечено в `UI-3D.md:150`, но противоречит `threejs-camera:25`). В `CameraRig` кроме `WASD`/`Space`/`F`/`H`/`V` работают также **клавиши-стрелки (`ArrowUp/Down/Left/Right`)**, не указанные в `UI-3D.md:84` и `RulesDialog.tsx:170`. | `apps/client/src/game/scene/Scene.tsx:57, 384-403`, `apps/client/src/game/scene/layout.ts:494-505`, `apps/client/src/game/scene/cameraSnap.ts:133, 184-195` |
| D16 | `docs/UI-3D.md:182`: `InstancedMesh для стопок, рук и жетонов`. | `instancedMesh` используется только для `DeckPile` и `OpponentHand`; 3D-рука (`HandCard`), `DamagePile` и `LivesTokens` рендерятся отдельными `<mesh>` на каждый объект. | `apps/client/src/game/scene/PlayerBoard.tsx:219, 475, 498`, `apps/client/src/game/scene/Hand.tsx:783`, `apps/client/src/game/scene/DamagePile.tsx:250, 264` |
| D17 | `docs/UI.md:173`: при перетаскивании на занятую зону — `предложение замены`; `docs/UI-3D.md:142`: для сброса с поля — запасной вариант `правый нижний угол экрана`. | При отпускании карты над занятой зоной диалога-подтверждения «предложения замены» нет — сразу отправляется `play_card` (или открывается таргетинг). При этом для правого нижнего угла (`inCorner`) на сцене нет никакой визуальной подсказки/подсветки зоны сброса, в отличие от стопки сброса. | `apps/client/src/game/scene/Hand.tsx:175-176, 253-259` |
| D18 | `RulesDialog.tsx:168, 170` (вкладка «Управление» в самом приложении): `короткий клик или правая кнопка мыши` для осмотра карты/героя; про камеру указаны только `свайп, клавиши WASD или клик по игроку...; клавиша H`. | Короткий клик **по карте в 3D-руке** не открывает осмотр (`Hand.tsx:756` — только ПКМ или зажатие 450 мс); короткий тап работает только для карт на столе и стенда героя. В справке также пропущены стрелки, `Space`, `F`, `V` и зум колесом мыши. | `apps/client/src/components/RulesDialog.tsx:168-170`, `apps/client/src/game/scene/Hand.tsx:682-693, 756-758` |

---

## 2. Баги UI / UX / Доступности (a11y) / Мобильной версии / 3D-камеры

### Критичные и высокие (High)

1. **Контраст ниже WCAG AA в лобби у статуса ожидания (`.lobby-seal-stamp.is-waiting`) — `3.18:1`**  
   - **Где:** `apps/client/src/styles/layout.css:2613-2617` + `apps/client/src/styles/overrides.css:311-318`, `Lobby.tsx:335-337`.  
   - **Причина:** `layout.css` задаёт тёмно-зелёный фон `rgba(36, 51, 38, 0.72)` и золотой текст `var(--cw-gold)`, но `@layer overrides` (имеющий приоритет над `@layer layout`) переопределяет цвет текста `.lobby-seal-stamp.is-waiting` на почти чёрный `#16100b` без замены фона.  
   - **Результат:** на бежевой карточке (`#f5ebd1`) получается текст `#16100b` на фоне `rgba(36, 51, 38, 0.72)` (результирующий фон `#5f664b`), контраст **`3.18:1`** при норме WCAG AA `4.5:1` для текста `12px`.

2. **Камера в `watchMode` (`V`) сбрасывается на старого игрока в конце анимации хода**  
   - **Где:** `apps/client/src/game/scene/Scene.tsx:431, 513-524`.  
   - **Причина:** при смене активного игрока в `watchMode` эффект (`Scene.tsx:431`) берёт `activePid` в обход `resolveTargetPlayer` и запускает анимацию перехода. Однако в `useFrame` при `t >= 1` (`Scene.tsx:514`) вызывается `resolveTargetPlayer(view, cameraMode, cameraSnap)` **без учёта `watchMode`**, а `cameraSnap` со времени включения `V` остаётся равным `player_<предыдущий_игрок>`. В момент завершения анимации камера рывком перепрыгивает обратно к старому игроку.

3. **Клавиша `F` в `CameraRig` не переключает камеру из режима `follow` в фиксированный режим**  
   - **Где:** `apps/client/src/game/scene/Scene.tsx:392-394`, `apps/client/src/store.ts:248-250`, `apps/client/src/game/scene/cameraSnap.ts:84-85`.  
   - **Причина:** `F` вызывает `setCameraMode(cur === 'follow' ? 'manual' : 'follow')`, что перезаписывает `cameraSnap = 'manual'`. В `resolveTargetPlayer(view, 'manual', 'manual')` ветка доходит до фолбэка `view.activePlayers[0] ?? view.me`, что полностью совпадает с поведением `follow`.

4. **Ложная инструкция разморозки при отключённом «Упрощённом сбросе»**  
   - **Где:** `apps/client/src/game/hud/AnchoredPromptLayer.tsx:755-760` vs `CardMesh.tsx:329-337`, `Hand.tsx:222`.  
   - **Причина:** при входе в `unfreezeMode` подсказка всегда пишет *«Выберите карту из руки или своё существо/строение с другой зоны…»*, даже когда `view.simplifiedDiscard === false` («По правилам»), где выбор карт с поля заблокирован.

5. **Мобильный экран-заглушка `.diegetic-orientation-gate` сбрасывается при каждом рематче/обновлении и нарушает a11y модальных окон**  
   - **Где:** `apps/client/src/game/hud/DiegeticHud.tsx:23-42`, `apps/client/src/styles/layout.css:4081-4138`.  
   - **Причины:**  
     - Состояние `dismissed` хранится только в локальном `useState(false)` и не сохраняется в `sessionStorage`/`localStorage` — после рематча (`lobby` → `match` пересоздаёт `<Hud>`) или `F5` полноэкранный блок `z-index: 300` появляется снова.  
     - Заглушка реализована обычным `<div>`, а не `<CwDialog>`/`role="dialog"`: фокус не переводится внутрь при показе, нет focus trap (по `Tab` можно уйти в элементы под оверлеем), `Escape` не закрывает окно.

6. **Невидимые для экрана, но доступные по `Tab` элементы закрытого мобильного сайдбара и отсутствие focus trap в мобильном меню/эмоциях/`IosInstallModal`**  
   - **Где:** `apps/client/src/game/hud/HudSidebar.tsx:458-472, 998-1031`, `apps/client/src/styles/layout.css:4859-4883`, `apps/client/src/pwa/IosInstallModal.tsx:9-42`.  
   - **Причины:**  
     - На `<= 768px` закрытый `.hud-sidebar` скрывается лишь через `transform: translateX(100%); pointer-events: none;` (без `visibility: hidden` или `inert`), поэтому все его кнопки остаются в последовательности `Tab`.  
     - Открытие мобильной панели (`mobileDrawerOpen`) и поповера эмоций (`emotesOpen`) не переводит фокус внутрь, не запирает `Tab` и при закрытии по `Escape` не возвращает фокус на кнопку-триггер.  
     - `IosInstallModal` использует `<div role="dialog">` без focus trap и без возврата фокуса на триггер.

---

### Средние (Medium)

7. **Нарушение минимальных зон касания (`< 44×44 px`) на мобильных и планшетах**  
   - **Кнопка копирования ссылки в лобби (`.lobby-code-copy-btn`):** `overrides.css:149-156` (`@layer overrides`) задаёт `height: 28px; min-height: 28px`, что перебивает `@media (hover: none), (pointer: coarse)` из `layout.css:5031` (`@layer layout`). Итоговая высота на телефоне — **28 px**.  
   - **Кликабельная строка колоды в лобби (`.lobby-player__deck.clickable`):** реализована как `<div role="button">` (`Lobby.tsx:365-385`), поэтому правило `button:not(...)` (`layout.css:5020`) на неё не действует — высота остаётся **~24 px**.  
   - **Кнопки в `DeckEditor` при таче / узкой панели:** в `layout.css:5020-5030` из правила `min-height: 44px` явно исключены `.cw-view-mode-btn` (остаётся `40×40px`, а при `@container (inline-size < 325px)` сжимается до `26×26px` по `layout.css:2003-2007`), `.cw-my-lands-chip` (в модалке фильтров остаётся ~`26px`), `.cw-random-btn`/`.cw-clear-btn` при `<325px` (`min-height: 30px`, `layout.css:2010-2015`). В коротком ландшафте (`max-height: 540px`, `layout.css:5052-5084`) псевдоэлемент `::after { inset: -7px -5px }` на кнопках `26×26px` и `30×30px` расширяет хитбокс только до `36×40px` и `40×44px` (`< 44px`).  
   - **Планшеты с тач-экраном (`> 768px`, напр. iPad):** медиа-правила `hud-prompts.css:706-748` и `hud-sidebar-hero.css:306-345` ограничены `max-width: 768px`, а `layout.css:5020` ограничен `.ui-v2`. В результате в HUD на планшетах кнопки `.cw-showcase-zoom-btn` (`30×30px`), `.cw-step-toggle-btn` (`34px`), `.cw-spectator-card-btn` (`30px`), `.hud-quality-toggle`, `.hud-hero-inspect-btn` (`26×26px`) остаются меньше `44×44px`.  
   - **Десктоп: кнопка `?` (`.hud-quality-toggle.mini`):** в `HudSidebar.tsx:506` находится вне `.ui-v2`, поэтому имеет только `padding: 3px 8px; font-size: 11px` (`layout.css:2901`) — высота ~`22px` (`< 24px`).

8. **Дополнительные нарушения контрастности текста (WCAG AA `< 4.5:1`)**  
   - `.hud-player-row.active-turn .player-hero` (`layout.css:3257-3260, 3294-3296`): текст `--cw-sage-muted` (`#cfe0c8`, `10px`) на фоне `#4d704a` — контраст **`4.06:1`**.  
   - `.main-menu-version` (`layout.css:295-299`): `--cw-sage-muted` с `opacity: 0.78` (`11px`) на `--cw-felt` (`#456043`) — контраст **`3.77:1`**.

9. **Инпуты с `font-size < 16px` на планшетах (`> 768px`) — риск автозума iOS Safari**  
   - `.cw-word-setup-input` (`hud-prompts.css:146`) и `.cw-stepper-input` (`hud-prompts.css:315`) имеют `font-size: 14px` и увеличиваются до `16px` только внутри `@media (max-width: 768px)` (`hud-prompts.css:725-728`).  
   - `.lobby-my-deck-bar__row select` (`overrides.css:363`) имеет `font-size: 13px` на всех разрешениях.

10. **Пауза при отключении игрока не адаптирована для свёрнутого сайдбара и мобильного HUD**  
    - **Где:** `apps/client/src/game/hud/HudSidebar.tsx:555-561`, `apps/client/src/styles/layout.css:2783-2797`.  
    - **Причина:** секция `{timer?.paused && <div className="hud-sidebar-section">...}` не скрывается при `.collapsed` (`layout.css:2783` скрывает только именованные секции) и сжимается в 52px-колонку на ПК, а на мобильном (когда боковая панель закрыта) игрок не видит сообщения о паузе вообще.

11. **Проблемы клавиатурной доступности и фокуса в `DeckEditor`**  
    - **Невидимая кнопка избранного в фокусе:** `.cw-card-fav` (`layout.css:1782, 1796-1800`) имеет `opacity: 0` и становится видимой только на `:hover`, `.is-hold-zoomed` или `.is-fav` — `:focus-visible` отсутствует, поэтому при переходе `Tab` на не-избранную карту кнопка остаётся прозрачной.  
    - **Нет клавиатурного осмотра карт:** в сетках каталога и колоды (`DeckEditor.tsx:2039-2154`) `onInspect` привязан только к `onContextMenu` и удержанию указателя 400 мс — с клавиатуры осмотреть карту в режиме сетки нельзя.  
    - **Табы стихий в пикере земель (`DeckEditor.tsx:1662-1678`):** использованы `role="tablist"` / `role="tab"`, но без `ArrowLeft`/`ArrowRight` и без `tabIndex={isActive ? 0 : -1}` (в отличие от `RulesDialog.tsx:27-60`).  
    - **Потеря стилей в пикере героев:** в `DeckEditor.tsx:1639` указан класс `cw-hero-picker-name`, тогда как в `kit.css:322` описан `cw-hero-picker-card__name`; также текст способности героя в карточках пикера не рендерится (только в `title`).

12. **Ошибки и конфликты оверлеев/контролов в `Lobby`, `Hud` и `DeckPreview`**  
    - **Селект колоды бота (`Lobby.tsx:468`):** неуправляемый `<select defaultValue="">` не сбрасывается и не показывает текущую тему бота; повторный выбор той же темы для перегенерации не вызывает `onChange`.  
    - **Наложение тоста в лобби:** в `Lobby.tsx:239-243` `saveNotice` использует `.cw-editor-toast`, который на широких экранах (`layout.css:891-898`) фиксируется в `top: 14px; right: 14px` и перекрывает `.lobby-code-pill` в верхней панели лобби.  
    - **Подсказки и ошибки в одном красном баннере:** `showHint` (`store.ts:368`) пишет в `state.error`, поэтому даже информационное сообщение «Отправлено напоминание игроку…» (`HudSidebar.tsx:907`) в `Hud.tsx:294` рендерится красной плашкой `.hud-error` без `role="status"` / `role="alert"`.  
    - **Индикатор выбывшего игрока только иконкой:** `.badge-dead` (`HudSidebar.tsx:791-793`) содержит только `<IconSkull />` и `title` без видимого текста или `aria-label` (нарушение `web-interface-guidelines` §5 и недоступно на тач-устройствах).  
    - **Случайный зум при скролле на телефоне в `DeckPreview`:** `HOLD_DELAY_MS = 180` (`DeckPreview.tsx:9`) срабатывает слишком быстро при прокрутке мини-сетки из 10 колонок на мобильных экранах.

---

## 3. Сводная приоритезация исправлений

1. **P0 (UX/3D-логика и доступность):** починить `watchMode` на завершении перехода в `Scene.tsx:514` и клавишу `F` (`Scene.tsx:394`); исправить контраст `.lobby-seal-stamp.is-waiting` (`3.18:1` → `>= 4.5:1`); убрать доступность по `Tab` для закрытого мобильного сайдбара (`visibility: hidden` / `inert`); исправить ложный текст про сброс с поля в `AnchoredPromptLayer.tsx:758-759` при `simplifiedDiscard === false`.
2. **P1 (Мобильный UX и a11y):** сохранять выбор `OrientationGate` в `sessionStorage` + обернуть в `<CwDialog>` / `role="dialog"` с focus trap; дотянуть до `>= 44×44 px` `.lobby-code-copy-btn`, `.lobby-player__deck.clickable`, кнопки `DeckEditor` (`.cw-view-mode-btn`, `.cw-my-lands-chip`) и планшетные (`> 768px`) кнопки HUD; поднять `font-size` до `16px` на `.cw-word-setup-input`, `.cw-stepper-input` и селекте в лобби; добавить focus trap/возврат фокуса в `IosInstallModal`, `emotesOpen` и мобильный drawer; починить показ паузы реконнекта при свёрнутом/мобильном HUD (и при желании выводить 60-с таймер из сервера).
3. **P2 (Синхронизация документации и мелкий UX):** синхронизировать `docs/UI.md`, `docs/UI-3D.md`, `docs/COMMANDS.md` и `RulesDialog.tsx` («Управление») с актуальным UI, камерой и `CardTexture`/`ShieldBadge`/`iceTokens`; поправить контраст `.active-turn .player-hero` (`4.06:1`) и `.main-menu-version` (`3.77:1`); исправить `:focus-visible` на `.cw-card-fav`, клавиатурный осмотр в `DeckEditor`, `cw-hero-picker-card__name`, селект бота в `Lobby`, разделение `hint`/`error` тостов и текстовый/ARIA-индикатор `.badge-dead`.
