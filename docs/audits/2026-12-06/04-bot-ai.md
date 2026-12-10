# Аудит серверного Bot AI (Card Wars v3, 1v1 и FFA 2–4)

Дата: 2026-12-06  
Область: `apps/server/src/bot.ts`, `apps/server/src/room.ts`, `apps/server/src/bot.test.ts`, сопоставление с контрактами `packages/domain/src/`, `packages/application/src/view.ts`, `packages/protocol/src/index.ts` и каталогом `packages/content/src/generated/{cards,heroes}.json`. Тактики режима 2 на 2 исключены из аудита.

---

## Резюме

Серверный бот корректно изолирован по информации (работает строго от `PlayerView`), но на текущем уровне реализации страдает от критических пробелов в `resolvePendingForBot`, `pickTargetForAsk`, `cardPassesAskFilter`, `findFloop`, `findPlay` и `Room.performBotAction`. Наиболее тяжёлые последствия проявляются уже на стандартных пресетах (`preset-bimo`, `preset-billy`):

1. **Одноразовый fallback в `room.ts` (`go_battle` / `time_expired`)** превращает любую отклонённую команду `play_card` или `floop` в немедленный сброс всей оставшейся основной фазы бота.
2. **Бот-«Бимо» отдаёт 5 карт противнику** за 2 действия: заклинание `power-crystal-66f712a` (`Кристалл силы`, 3 копии в `preset-bimo`) имеет `any_player` + `draw_cards`, а `pickTargetForAsk` для `any_player` всегда выбирает `opponents[0]` без учёта пользы.
3. **147 из 174 активных способностей (84.5%) имеют `cost: 0`**, но `findFloop` вызывается только внутри `if (me.actions > 0)` — после розыгрыша карт за 2 действия бот уходит в бой, не используя бесплатные флюпы.
4. **47 строений с активным приёмом и 35 героев с активной способностью** (включая стартового героя `bmo-f0dc351`) ботом не используются вообще.
5. **Неполные `TargetAskKind` и фильтры**: отсутствует `damage_distribution`, игнорируются фильтры `flipped`, `zoneToken`, `undamaged`, неправильно проверяется `landType`, а `landscape` всегда выбирает собственную зону (даже для враждебных эффектов).

---

## 1. `pending` в `packages/domain` vs `resolvePendingForBot`

### Контракт домена и проекции
- `PendingChoice['ask']['kind']` (`packages/domain/src/mechanics/types.ts:794-805`) имеет 3 варианта: `'optional' | 'target' | 'effect_step'`.
- `viewFor` -> `pendingView` (`packages/application/src/view.ts:48-65`) проецирует эти 3 `kind`, добавляя `askIndex`, `cardId`, `instanceId`, `abilityIndex` и опционально `damageDistribution` (`packages/domain/src/mechanics/dispatch.ts:808-852`).
- Валидация ответа в `resolvePending` (`packages/domain/src/mechanics/dispatch.ts:622-740`):
  - Для `'optional'` ожидается `{ proceed?: boolean }` (если `proceed !== true`, способность пропускается).
  - Для `'target'` и `'effect_step'` требуется ровно 1 элемент в `answer.targets?.[0]`, соответствующий `ability.targets[askIndex]`, иначе бросается `DomainError('target_required', ...)` (`dispatch.ts:646`, `696`).

### Дефекты `resolvePendingForBot` (`apps/server/src/bot.ts:260-291`)
1. **[P0] Полностью отсутствует обработка `damage_distribution` (`bot.ts:50-230`)**.  
   В `TargetAskKind` (`types.ts:107`) есть `'damage_distribution'` (используется картой `patch-6f8fdd1` — «Заплатка»), а `PendingChoiceView` передаёт готовые параметры в `pending.damageDistribution` (`protocol/src/index.ts:110-130`). `pickTargetForAsk` не знает про `damage_distribution` и возвращает `null` (`bot.ts:229`), `resolvePendingForBot` возвращает `answer: {}`, `resolvePending` падает с `target_required`, и `room.ts:1041-1046` отменяет способность через `time_expired` (`skipPending`).
2. **[P1] Потеря `sourceZone` для заклинаний и покинувших поле существ (`bot.ts:275-281`)**.  
   `resolvePendingForBot` ищет `pending.instanceId` только в `me.zones`:
   ```ts
   const idx = me.zones.findIndex(
     (z) => z.creature?.instanceId === pending.instanceId || z.building?.instanceId === pending.instanceId,
   );
   ```
   Если `pending` вызван заклинанием (`location === 'cast'`) или триггером `on_death` / `on_leave_play` (существо уже в сбросе), `sourceZone` остаётся `null`. При этом `resolve.ts:399-407` (`laneZone`) умеет определять линию по предыдущим ответам (`choices`), но в `PendingChoiceView` массив `collected` не передаётся, а `bot.ts` не хранит контекст. Для `lane_creature`, `lane_opponent_creature`, `adjacent_creature`, `adjacent_any_creature`, `lane_building` это ведёт к `null` -> `target_required` -> `time_expired`.
3. **[P1] Безусловное согласие на `optional: true` (`bot.ts:262-268`)**.  
   При `pending.kind === 'optional'` бот всегда отвечает `{ proceed: true }`, даже если цель отсутствует/невыгодна (например, `dapper-armadillo-87ab3cd` — лечить неповреждённое существо или врага, если нет своих повреждённых).
4. **[P2] Отсутствие учёта уже собранных целей в многошаговых `effect_step` / `target` (`bot.ts:282-290`)**.  
   `PendingChoiceView` не содержит `collected`, поэтому при нескольких одинаковых `ask` (например, `cosmic-owl-8fca998` с 4×`revealed_card` или `butcher-steak-0f1adf9` с 2×`own_hand_card`) бот опирается только на текущее изменение состояния.

---

## 2. Логика выбора целей (`buildTargetsList`, `pickTargetForAsk`, `cardPassesAskFilter`, `isBeneficialAbility`)

В `packages/domain/src/mechanics/types.ts:62-111` определено **25** значений `TargetAskKind`. В `bot.ts:50-230` обработаны 24 (отсутствует `damage_distribution`), но часть обработчиков нарушает правила валидации или выбирает вредные для бота цели:

### 2.1. Несоответствия фильтрации (`cardPassesAskFilter`, `bot.ts:30-48` vs `askFilterPasses`, `resolve.ts:221-259`)
В каталоге используются 5 ключей `TargetFilter`: `ready` (через логику/другие фильтры), `zoneToken`, `flipped`, `landType`, `maxCost`, `cardType`, а в домене также поддерживаются `undamaged`, `cardIds`.
1. **[P0] Игнорируется `filter.flipped === true` (`bot.ts:30-48`)**.  
   В `resolve.ts:230` проверяется `if (filter.flipped === true && !inst.flipped) return false;`. В `bot.ts` проверяется только `filter.ready`, а `filter.flipped` не проверяется вообще. Для 5 карт каталога (`mind-architect-23d8d2e`, `cougar-claw-0a90ac8`, `pie-dude-c12cd3e`, `polezhalyy-dvor-76c53e3`, `psychic-cutthroat-7cf4efc`) бот выбирает первое попавшееся готовое существо -> `DomainError('invalid_choice')` -> отмена способности или принудительный `go_battle`.
2. **[P0] Игнорируется `filter.zoneToken` (`bot.ts:30-48`)**.  
   В `resolve.ts:233-236` проверяется наличие ледяного жетона на земле существа (`iceTokens > 0`). 3 карты (`bobsled-6bbe5b2`, `freezing-potion-26b178c`, `general-ice-cream-4ca8e40`) используют `zoneToken: true`. Бот выбирает существ без жетонов -> отказ домена -> `go_battle` / `time_expired`.
3. **[P1] Некорректная проверка `filter.landType` (`bot.ts:41`)**.  
   `bot.ts:41` пропускает карту, если совпадает `meta?.landType` **или** `view.players[pid]?.lands[zone]?.type === filter.landType`. В домене (`resolve.ts:232, 249-259`, `landTypeMatches`) проверяется только тип самой карты (и модификаторы `counts_as`), но **не** тип земли под ней. Существо другого типа на земле `filter.landType` пройдёт фильтр бота и будет отклонено доменом.
4. **[P1] Игнорируется `filter.undamaged === true`** (`resolve.ts:231` vs `bot.ts:30-48`).
5. **[P1] Неполная фильтрация в `own_hand_card`, `own_discard_card`, `any_discard_card`, `visible_card`, `revealed_card`**:
   - `own_hand_card` (`bot.ts:179-188`) и `*_discard_card` / `visible_card` (`bot.ts:206-217`) не проверяют `ask.filter?.landType` (в отличие от `resolve.ts:232`).
   - `visible_card` (`bot.ts:218-226`) при сканировании поля вообще не применяет `ask.filter` и не проверяет `companion`.
   - `revealed_card` (`bot.ts:202-205`) не применяет `ask.filter`.
6. **[P1] Не учитываются защита (`protections`) и запрет таргетинга (`targetingSuppressed`)** (`resolve.ts:55-64`).  
   В `PlayerView` нет флага защищённости, но ауры видны по картам на столе (`cave-of-solitude-6f0a699`, `cloud-tower-f7129cb`, `mint-ice-cream`). Выбор защищённого существа приводит к `invalid_choice` и досрочному `go_battle`.

### 2.2. Логика выбора цели и `isBeneficialAbility`
1. **[P0] `any_player` всегда выбирает противника (`bot.ts:60-63`)**.  
   `if (ask.kind === 'any_player' || ask.kind === 'opponent_player')` игнорирует параметр `beneficial` и `effect` способности. На `power-crystal-66f712a` (`Кристалл силы`, 3 шт. в `preset-bimo`: «Выбранный игрок берёт 5 карт», `op: 'draw_cards'`) и `axolotl-b12fdd4` (`op: 'heal'`) бот **выбирает оппонента**, даря ему карты и жизни.
2. **[P0] `landscape` всегда выбирает свою зону (`bot.ts:171-178`)**.  
   `landscape` и `own_landscape` объединены в одну ветку, которая возвращает `{ kind: 'landscape', player: view.me, zone: z }` (или `zone: 0` при несовпадении `landType`).
   - Враждебные карты с `landscape` (например, `cool-it-66011f3`, `prizrachnyy-zaychik-d6ae113`, `stealthy-avalanche-leopard-d46a0fa`, `rushing-waves-c19f5fd`, `darren-the-ancient-sleeper-a528fe7`) бьют/замораживают **свою же зону 0**.
   - Для `play_from_discard` / `play_from_hand` (`moon-harvest-67ed01a`, `resurrection-4ee6a43`, `sand-crab-sailor-0b01a21`) выбор `me.lands[0]` игнорирует занятость слота и наличие флюпнутого существа (запрещено к замене в `play.ts:477`).
   - При ненайденном `filter.landType` возвращается `zone: 0` даже когда подходящей земли нет.
3. **[P1] `isBeneficialAbility` (`bot.ts:232-241`) ошибается на механиках, динамических бафах и `draw_cards`**:
   - Проверяет только `heal`, `gain_shield`, `unflip`, `ready_creature` и числовой `stat_buff > 0`.
   - Возвращает `false` для `stat_buff` с динамическим `amount` (например, `blue-talisman-4b4882a`, `fierce-fury-f77a208`, `serenada-887e807`), `grant_protection`, `draw_cards`, `play_from_discard` и всех `mechanic`-способностей (например, `buffed_potion_heal_and_draw`, `sharp_mind_buff`, `nurse_reveal_heal`, `vampire_king_heal_redirect`). В результате `any_creature` / `any_player` применяет положительные эффекты на врага.
4. **[P1] Заклинания с `lane_*` / `adjacent_*` никогда не играются (`bot.ts:381`, `64-100`, `157-170`)**.  
   `findPlay` вызывает `buildTargetsList(..., null, ...)`. В `pickTargetForAsk` ветки `lane_creature`, `lane_opponent_creature`, `adjacent_creature`, `adjacent_any_creature`, `lane_building` сразу делают `if (sourceZone === null) return null;`. При этом домен (`resolve.ts:399-407`) позволяет таким заклинаниям брать линию из предыдущего выбора (`landscape` или `creature` в `choices`).
5. **[P1] Дублирование целей в `buildTargetsList` (`bot.ts:243-258`)**.  
   `buildTargetsList` не передаёт уже выбранные цели (`picked`) в `pickTargetForAsk`. При двух одинаковых `ask` (например, `own_hand_card` + `own_hand_card`, или `any_creature` + `any_creature` в `aeromancer-dbdf045`) возвращается один и тот же `instanceId`. В `hasLegalChoice` (`resolve.ts:169-174`) для `own_hand_card` дубликаты отсекаются, а в `swap_creatures` выбор одного существа дважды бесполезен.
6. **[P1] Неуместные дефолты для `heal_or_damage`, `choose_option`, `amount` (`bot.ts:189-197`)**:
   - `heal_or_damage` всегда возвращает `{ kind: 'mode', mode: 'damage' }` — даже для `cute-mill-c7dbc07` («Милая мельница»: цель — `this_lane_creature`, т.е. своё существо!) или если `any_creature` выбрал своё существо.
   - `choose_option` всегда берёт `ask.options?.[0] ?? 'corn'` — при смене типа земли (`chameleon-237b6d3`, `creamocracy-d657fa0`, `freedom-stack-0e2c346`, `musical-chairs-7e00c38`) всегда выбирается `'corn'`, даже если колода синяя/добрая или `'corn'` уже в игре; для `butcher-steak-0f1adf9` всегда выбирается `'discard'` (сброс 2 карт вместо уничтожения, даже при 0–1 картах в руке).
   - `amount` всегда берёт `ask.min ?? 1` — для `cat-astrophe-bf991ec` (`min: 0, max: 4`) это всегда `0` (заклинание впустую).
7. **[P2] Вредный фолбэк `any_creature` на своих существ (`bot.ts:105-107`) и `any_discard_card` на свой сброс (`bot.ts:210`)**.  
   Если у врагов нет существ, бот с `any_creature` (`deal_damage` / `destroy`) стреляет в своё существо. В `any_discard_card` свой сброс идёт первым (`me.discard`), поэтому `banish_card` (`starchy-5cd9533`) удаляет карту из собственного сброса вместо вражеского.

---

## 3. Использование флюпов (`findFloop`) и способностей героя (`hero_ability`)

1. **[P0] Бесплатные флюпы (`cost: 0`) не используются после траты действий (`bot.ts:447-458`)**.  
   В `decideBotCommand` вызов `findFloop(view, deps)` находится внутри `if (me.actions > 0)` (`bot.ts:447`). В каталоге **147 из 174** активных способностей (84.5%) имеют `cost: 0` (или `undefined`), включая 3 существ из `preset-bimo` (`ancient-scholar-64411f9`, `blago-prizrachnoe-92c8450`, `blue-goober-24bc2a4`) и 1 из `preset-billy` (`cute-8c81845`). Поскольку `findPlay` стоит перед `findFloop` и тратит оба действия на розыгрыш карт, `me.actions` падает до `0`, и бот сразу вызывает `go_battle`, не флюпнув ни одной бесплатной способности.
2. **[P0] `findFloop` полностью игнорирует строения (`bot.ts:307-324`)**.  
   Цикл проверяет только `me.zones[i]!.creature`. В каталоге **47** карт строений имеют активную способность (`kind: 'active'`), включая `blue-wigwam-20ae970` из `preset-bimo`, и `handleFloop` (`floop.ts:50`) разрешает их флюп, но бот не флюпает строения никогда.
3. **[P0] Способности героев (`hero_ability`) не используются вообще (`bot.ts`)**.  
   Команда `{ type: 'hero_ability' }` отсутствует в `bot.ts`. В каталоге **35 из 74** героев имеют активную способность, в том числе базовый герой MVP **БиМО** (`bmo-f0dc351`, `oncePerTurn: true`, `additionalCost: { discardFromHand: 1 }`, 1 урон существу).
4. **[P0] Бесконечная попытка флюпа и срыв хода при `maxUsesPerTurn` (`bot.ts:307-324` vs `floop.ts:91-99, 162-163`)**.  
   Для способностей с `maxUsesPerTurn` (4 карты в каталоге, например, `voy-0a307f8`, `dragon-foot-0a74539`, `wandering-infinity-8b1d506`) домен **не переворачивает** карту (`if (ability.maxUsesPerTurn === undefined) inst.flipped = true;` в `floop.ts:163`). `PlayerView` также не передаёт счётчик использований карт на поле. После исчерпания лимита `creature.flipped` остаётся `false`, бот снова пытается флюпнуть то же существо -> получает `DomainError('ability_already_used')` -> `room.ts:1041` принудительно завершает основную фазу командой `go_battle` (теряя все оставшиеся действия и другие флюпы).
5. **[P1] Не проверяется подавление активных способностей (`areActivesSuppressed`) и дарованные приёмы (`grant_ability` от `finn-d429d3e`)**.  
   Если на столе действует подавление (`bone-palace-dc7f2a6`, `school-702ed40`), `findFloop` всё равно шлёт `floop` -> `floop.ts:77` (`ability_suppressed`) -> `room.ts:1041` обрывает ход командой `go_battle`.
6. **[P1] Пропускаются все 32 активные способности с `additionalCost` и 7 с `conditions` (`bot.ts:314`)**.  
   Условие `!active.additionalCost && !active.conditions?.length` отсекает существенную долю карт (жертва существа/строения, сброс карты, флюп другого существа).
7. **[P2] Флюп без оценки потери атаки**.  
   Флюп существа лишает его атаки в бою (`combat.ts:53`). Бот флюпает даже сильное существо перед пустой зоной противника ради слабого эффекта.

---

## 4. Муллиган, `choose_word` и первый ход

1. **Муллиган (`shouldMulligan`, `bot.ts:410-416`)**:
   - Проверяется только `meta.cost <= 2` (`cheap < 2`). Не учитываются: наличие существ в руке (рука из 2 заклинаний по цене 1–2 и 3 дорогих карт принимается без существ), требование земель (радужные/других цветов) и `effectiveCost` (хотя на муллигане модификаторы ещё не действуют).
   - Проверка `me.mulliganDecision !== null` (`bot.ts:423`) соответствует `mulligan.ts:13`.
2. **`choose_word` (`bot.ts:435-440`)**:
   - Для 2 героев с `wordSetup` (`goose-goose-f16cabe` `1..1`, `huntress-wizard-2a62531` `3..40`) бот формирует слово `'картакартакарта'.slice(0, len)` (`'к'` для Гуся, `'карта'` для Колдуньи-охотницы).
   - `choose_word` валиден (`apply.ts:168-182`), но статичное `'карта'` почти никогда не встречается в русских названиях карт колоды, делая способность `huntress-wizard-2a62531` неэффективной (лучше выбирать частый префикс/слово из имён карт своей руки/колоды или известных карт).
   - В `room.ts:969-975` (`botsNeedAction`) неактивный бот не просыпается до своего первого хода для `choose_word`, что допустимо, если способность не срабатывает в чужой ход (но в 3–4p FFA до первого хода бота 3-й/4-й игрок ходит позже — если способность триггерится от чужих карт в раунде 1, слово ещё не выбрано!).
3. **Первый раунд (`isFirstRoundFloopForbidden`, `bot.ts:293-300`)**:
   - Логика запрета флюпа в FFA (`view.activePlayer === view.order[0]`) точно совпадает с `floop.ts:66`.
   - Однако бот не учитывает, что в FFA раунде 1 **атаковать может только последний живой игрок в порядке хода** (`combat.ts:41`, `lastAliveInOrder`). Игроки 1..(N-1) в раунде 1 не атакуют: разыгрывать на 1-м ходу временные бафы атаки (`duration: 'this_turn'`) не имеет смысла.

---

## 5. Поведение в FFA 2–4 и геометрия зон

1. **[P1] Фиксация на `opponents[0]` в FFA 3–4 (`bot.ts:19-28, 60-63, 101-118, 137-155`)**.  
   `opponentsOfView` возвращает живых противников строго в порядке посадки `view.order`.
   - Для `any_player` / `opponent_player` всегда выбирается `opponents[0]`.
   - Для `opponent_creature` / `any_creature` / `opponent_building` сканирование всегда начинается с `opponents[0]`.
   В итоге при игре на 3–4 игроков все боты фокусируют урон, сброс и ремувал на первого живого игрока в списке, игнорируя лидера по жизням/существам, угрозы напротив собственных зон и возможность добить игрока с малым количеством жизней.
2. **[P1] Слепое размещение в первую пустую зону `0..3` (`emptyZone`, `bot.ts:338-350`) и игнорирование зеркальной геометрии (`zones.ts:74-103`)**.  
   - В 1v1 зона `z` атакует зону `3 - z`; в 3–4p FFA зоны `0–1` атакуют зоны `3, 2` левого соседа, а зоны `2–3` — зоны `1, 0` правого соседа (`opponentZoneFor`, `zones.ts:98-102`).
   - Бот не учитывает встречного защитника: может поставить существо 1/2 прямо напротив 5/5 (не пробивая) вместо пустой линии, или не поставить высокого по DEF защитника напротив летальной атаки врага.
   - Не учитываются тип земли под зоной (условие `while_on_land_type`, `while_on_flipped_land`, `attack_mod: { vs: 'ownZone' }`), наличие строения на линии (`while_zone_has_building`), или замороженные земли (`unfreezeWith`).
3. **[P0] Отсутствие обработки замороженных земель и полной доски (`emptyZone`, `bot.ts:338-350`; `findPlay`, `bot.ts:352-408`)**:
   - Если все 4 зоны существ заняты, `emptyZone` возвращает `null` — бот **никогда не заменяет** слабых готовых существ, а также **игнорирует механику `rumbleZones`** (7 карт с Грохотом, где замена даёт скидку).
   - Если все 4 земли заморожены (и нет `frozenBypassZones`), бот **никогда не сбрасывает карту через `unfreezeWith`** (`play.ts:394-441`) и полностью теряет возможность играть существ.
4. **[P1] Риск досрочного `go_battle` при заблокированном розыгрыше (`play.ts:257-263, 314, 447-466`)**:
   - `findPlay` не проверяет:
     - `play_restriction` (`bone-wand-afea2ab`, `burnt-winged-eye-e3dadd7`, `danger-pants-cd3ecf4`, `extortion-e8ce2da`),
     - `while_zone_ice_token` при выборе зоны (`play.ts:450-455`),
     - запрет заклинаний (`ban_spells_next_turn`),
     - ограничение стоимости (`restrict_play` от «Няш-мяш» — не видно напрямую в `PlayerView`, но видно на поле).
   - Если `findPlay` выбрал такую карту с максимальным `score`, домен её отклонит, а `room.ts:1041` немедленно закончит ход боту через `go_battle`.
   - Примечание по `findPlay`: для заклинаний с `optional: true` (0 в текущем каталоге, но поддержано в `play.ts:325`) `bot.ts:381` передал бы `targets`, хотя `play.ts` для `optional` ожидает пустые цели. Также `findPlay` (`bot.ts:383, 399`) оценивает заклинания как `20 + cost * 10`, что выше существ за 1 действие (например, `blue-cotton-candy` за 1 действие получает score 30 против score 21 у существа 1/5 за 1 действие), заставляя бота тратить ход на бесполезное лечение при 0 урона вместо выставления существ.

---

## 6. `Room` (`apps/server/src/room.ts`): планирование и fallback на `time_expired` / `go_battle`

1. **[P0] Жёсткий однократный fallback (`room.ts:1039-1047`)**:
   ```ts
   let result = applyCommand(before, command, domainDeps);
   if (!result.ok) {
     const fallback: DomainCommand = match.pending
       ? { type: 'time_expired', player: botId }
       : { type: 'go_battle', player: botId };
     if (command.type !== fallback.type) {
       result = applyCommand(before, fallback, domainDeps);
     }
   }
   ```
   - При любой ошибке валидации `play_card` или `floop` (см. пп. 2.1, 3.4, 3.5, 5.4) бот не переходит ко второму кандидату и не сбрасывает проблемное действие — он **моментально завершает основную фазу** (`go_battle`), теряя оставшиеся действия, карты и флюпы.
   - При ошибке `resolve_choice` бот сразу жмёт `time_expired` (`skipPending`), отменяя весь оставшийся эффект способности.
2. **[P2] Fallback на фазе `mulligan` (`room.ts:1006-1008, 1041-1046`)**:
   - Если `decideBotCommand` вернёт `mulligan` для бота, у которого муллиган невозможен (теоретически, если `decideBotCommand` вызван при `mulligansUsed >= mulliganCount`), `room.ts:1041-1043` выберет `fallback = go_battle`, который также будет отклонён в статусе `'mulligan'`; корректный fallback для `mulligan` — `keep_hand`.
3. **[P2] Риск бесконечного alarm-цикла раз в 900 мс, если и `command`, и `fallback` вернут `!result.ok` (`room.ts:438-450, 1048`)**:
   - В `alarm()` при `performBotAction(state) === false` вызывается `this.scheduleBots(state, now)`. Если `botsNeedAction(state)` остаётся `true` (например, в `mulligan` при отклонённом `mulligan` и `go_battle`), `botActionAt` снова ставится на `now + 900`.
4. **Позитивно проверено**:
   - Реактивные `pending` вне своего хода (`room.ts:969-970, 1010-1020`) корректно будят бота-владельца выбора.
   - При отключении человека, если человек уже выбыл (`player.eliminated`), пауза в FFA 3–4 не ставится (`room.ts:327`), боты продолжают игру.

---

## 7. Отсутствующие тесты (`apps/server/src/bot.test.ts` и `room.test.ts`)

В `apps/server/src/bot.test.ts` всего **6 тестов** (122 строки), из которых 1 вообще тестирует домен (`disconnect_loss`), а остальные 5 проверяют только базовые ветки (`mulligan`/`keep_hand`, «какая-то команда в свой ход», `null` в чужой ход, `optional` `pending` в свой и чужой ход).

Отсутствует покрытие для:
1. **Сквозной симуляции полных матчей бот-против-бота (1v1 и FFA 3–4)** на пресетах `preset-bimo` / `preset-billy` и случайных колодах с проверкой, что ни одна команда бота не отклоняется `applyCommand` (`result.ok === true`) и партии завершаются без зацикливания.
2. **Всех `TargetAskKind` в `resolvePendingForBot` и `pickTargetForAsk`**, особенно:
   - `damage_distribution` (`patch-6f8fdd1`),
   - `choose_option`, `amount`, `heal_or_damage`,
   - `revealed_card`, `own_discard_card`, `any_discard_card`, `visible_card`,
   - `landscape` (включая враждебные эффекты и `filter.landType`),
   - `lane_creature`, `lane_opponent_creature`, `adjacent_creature`, `adjacent_any_creature`, `lane_building` (как от существ, так и от заклинаний / `pending` после смерти источника).
3. **`cardPassesAskFilter`**: `flipped: true`, `zoneToken: true`, `ready: true`, `undamaged: true`, `landType` (проверка карты, а не только земли).
4. **`isBeneficialAbility`**: `draw_cards` (`power-crystal-66f712a`), `heal`, `stat_buff` (числовой и динамический), `mechanic`-способности.
5. **`findFloop` и `hero_ability`**:
   - бесплатные флюпы (`cost === 0`) при `me.actions === 0`,
   - флюп строений (`building`),
   - активация `hero_ability` (например, `bmo-f0dc351`),
   - запрет флюпа в раунд 1 для 1-го игрока (и разрешение для 2..N игроков),
   - поведение при `maxUsesPerTurn` и подавлении абилок.
6. **`findPlay` / `emptyZone`**: замороженные земли (`unfreezeWith` / `frozenBypassZones`), `rumbleZones`, замена существа на полной доске, `play_restriction` / `while_zone_ice_token`, `choose_word` (`wordSetup`).
7. **FFA 3–4**: пропуск выбывших игроков, выбор цели среди 2–3 живых оппонентов, учёт зеркальных линий `opponentZoneFor` при размещении.
8. **`Room` bot loop (`room.test.ts`)**: тест на восстановление при отклонённой команде бота (без преждевременного `go_battle`), реактивный `pending` для бота в ход человека, ход нескольких ботов в FFA 3–4.

---

## 8. Ранжированный план исправлений

### P0 — Критические исправления (сломанные партии / потеря хода / игра на врага)
1. **Защитный цикл выбора команды в `bot.ts` + безопасный fallback в `room.ts`**:
   - В `bot.ts` вместо одного «лучшего» кандидата ранжировать список допустимых команд (`findPlayCandidates`, `findFloopCandidates`, `heroAbilityCandidates`) и проверять условия/фильтры заранее; либо прокидывать dry-run проверку через `applyCommand` (или перебирать кандидатов в `performBotAction` в `room.ts:1039`, переходя к `go_battle` только если ни одна команда не прошла, а в `mulligan` откатываясь на `keep_hand`).
2. **Исправить `any_player` и `landscape` в `pickTargetForAsk` (`bot.ts:60-63, 171-178`) + расширить `isBeneficialAbility` (`bot.ts:232-241`)**:
   - Добавить `draw_cards`, `grant_protection`, `play_from_discard`, `play_from_hand`, `play_revealed`, динамические `stat_buff` (> 0 если не дебафф) и словарь известных полезных `mechanic` в `isBeneficialAbility`.
   - При `beneficial === true` для `any_player` выбирать `view.me` (с проверкой для `draw_cards`, чтобы не сжечь свою колоду, если она почти пуста).
   - Разделить `own_landscape` (всегда своя земля; для призыва/перемещения существа или строения — предпочитать пустой слот нужного типа) и `landscape` (в зависимости от эффекта: своя пустая земля для `play_from_*`/`play_revealed`, вражеская земля с существом/жетоном/неперевёрнутая — для заморозки, переворота или урона по линии).
3. **Разблокировать бесплатные флюпы (`cost === 0`), строения и `hero_ability` (`bot.ts:302-326, 447-458`)**:
   - Вынести `findFloop` (или фазу бесплатных флюпов/способностей героя с `cost === 0`) **из-под** `if (me.actions > 0)` так, чтобы бот использовал `cost === 0` флюпы и после траты действий.
   - Сканировать в `findFloop` и `me.zones[i]!.creature`, и `me.zones[i]!.building`.
   - Добавить поддержку `hero_ability` (включая `additionalCost`, например `discardFromHand: 1` для `bmo-f0dc351`, если в руке есть лишняя/дешёвая карта и на столе есть выгодная цель).
   - Отслеживать лимиты `maxUsesPerTurn` / `oncePerTurn` (либо пробросить `abilityUseCounts` в `PlayerView` для собственных карт/ограничить на уровне просмотра, либо не повторять непереворачивающийся флюп больше `maxUsesPerTurn` в пределах одного хода).
4. **Реализовать `damage_distribution` и недостающие фильтры в `cardPassesAskFilter` (`bot.ts:30-48, 50-230`)**:
   - Поддержать `ask.kind === 'damage_distribution'` через `pending.damageDistribution`: для `mode === 'reassign'` перераспределить суммарный урон, оставляя максимальное количество целых сильных существ и не превышая `effDefense - 1` (если `!allowLethal`); для `mode === 'add'` распределить `totalToAdd` (не превышая `effDefense - 1`, если `!allowLethal`).
   - В `cardPassesAskFilter`: добавить `filter.flipped === true`, `filter.zoneToken`, `filter.undamaged === true`; исправить `filter.landType` (сверять `meta?.landType`, а не тип земли под картой); добавить `landType` в фильтры `own_hand_card` / `*_discard_card` / `visible_card` / `revealed_card`.

### P1 — Важные исправления качества игры и FFA 2–4
5. **Оценка контекста для `heal_or_damage`, `choose_option`, `amount`, `optional`, `lane_*` при заклинаниях**:
   - Для `heal_or_damage` выбирать `'heal'`, если цель — своё существо с `damage > 0`, иначе `'damage'` по вражескому существу.
   - Для `choose_option` выбирать релевантный вариант (тип земли из колоды/не присутствующий в игре, `'discard'` только если в руке ≥ 2 карт и существо ценнее 2 карт, иначе `'destroy'`, и т.д.).
   - Для `amount` различать полезные эффекты (добор за уничтожение `cat-astrophe-bf991ec` vs урон своим существам `coop-38a5fd4`).
   - Для `optional` в `resolvePendingForBot` возвращать `proceed: false`, если для последующих `targets` нет выгодной/законной цели.
   - В `buildTargetsList` отслеживать `picked` (исключать дубликаты для `own_hand_card` и парных выборов) и вычислять `inferredZone` из уже выбранного `landscape`/`creature` для последующих `lane_*` шагов.
6. **FFA 2–4 таргетинг и геометрия линий (`zones.ts` mirror + угрозы)**:
   - Реализовать в `bot.ts` вычисление визави `opponentZoneForView(view, zone)` (повторяющее `zones.ts:98-102` для FFA 2–4).
   - Ранжировать противников в `opponentsOfView` / `pickTargetForAsk` не по порядку посадки, а по угрозе / минимальным жизням (при добивании) / максимальному числу карт в руке (при сбросе); среди существ выбирать по `effAttack + (effDefense - damage)` и возможности добить.
   - При размещении существ (`findPlay`) выбирать зону с учётом: (а) угрозы летала/сильной атаки на противоположной линии, (б) пустой вражеской линии для пробития в лицо, (в) синергий типа земли/строений.
7. **Разморозка земель (`unfreezeWith`), `rumbleZones` и замена на полной доске**:
   - Использовать `card.rumbleZones` и разрешать замену дешёвого готового существа на более сильное, когда все зоны заняты.
   - При замороженных землях разрешать сброс самой слабой карты из руки (`unfreezeWith`), если на руке есть сильное существо.
8. **Учёт подавления, `play_restriction`, `while_zone_ice_token` и оценка полезности заклинаний/флюпов**:
   - Не пытаться кастовать лечение (`heal`) на полностью здоровых существ и не отдавать заклинаниям безусловный приоритет выше существ; не флюпать сильного атакера впустую, особенно когда противник открыт в этой линии.
   - Добавить проверку `while_zone_ice_token` (выбор зоны с `iceTokens > 0`) и учёт видимых на столе аур `suppress` / `restrict_play` / `protections` (или фильтрацию нелегальных кандидатов).

### P2 — Доработки и тестовая база
9. **Улучшить `shouldMulligan`, `choose_word` и учёт раунда 1**:
   - В `shouldMulligan` требовать минимум 1–2 дешёвых *разыгрываемых* существа с учётом земель.
   - Для `choose_word` выбирать самое частое слово/подстроку из видимых карт руки/пресета (или подходящее слово длиной `min..max`).
   - В раунде 1 для игроков, которые не могут атаковать (`round === 1 && !canAttack`), не тратить одноходовые бафы атаки.
10. **Построить полный набор тестов в `apps/server/src/bot.test.ts` и `room.test.ts`**:
    - Прогон полных партий бот-vs-бот (1v1 и FFA 3–4) без единого rejected-отката;
    - Unit-тесты на все проблемные `TargetAskKind`, фильтры, `cost: 0` флюпы, строения, `hero_ability`, FFA-геометрию и fallback в `Room`.
