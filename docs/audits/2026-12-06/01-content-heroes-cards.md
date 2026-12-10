# Аудит покрытия контента: герои, карты, сканы и синхронизация каталога

**Дата:** 2026-12-06  
**Статус каталога по тестам:** `pnpm.cmd --filter @card-wars/content test` — 5 файлов / 106 тестов зелёные (`catalog.test.ts` проверяет наличие `ability` у всех 74 героев и валидность `effect || mechanic`, `sprint3-mechanics.test.ts` проверяет регистрацию всех `mechanic` в `MECHANICS`).

---

## Главные выводы

1. **Про «25/74 героев» — данные рассинхронизированы между источниками, а часть из 49 добавленных механик сломана или является заглушками.**
   - В `packages/content/src/generated/heroes.json` и `content/index.json` **все 74/74 героев** формально имеют `ability` — эти 49 способностей были добавлены напрямую в `content/index.json`, сгенерированы в `packages/content/src/generated/heroes.json` и подключены к `packages/domain/src/mechanics/heroes-expansion.ts` в коммите `16165fa3` (`feat: complete v3 polish across docs, server, 3D scene, HUD, and full 74-hero mechanics`).
   - **Однако** в `content/heroes/*.json` по-прежнему только **25/74** файлов содержат поле `ability` (49 файлов не обновлены), в `content/index.min.json` — тоже **25/74**, а `docs/CARDS.md` (строки 31–32, 57, 83) и `docs/OPEN_QUESTIONS.md` (строка 11) продолжают утверждать «25 из 74 героев; герои без способности играют как ваниль».
   - **Критично по реализации 49 героев:** 3 героя не работают вообще (`king-of-ooo-3a25142` — пустой `noopPassive`; `adult-finn-cf6393b` — `heroCounters` никогда не начисляется из-за сиротского `adult_finn_turn_token`; `patient-saint-pimm-7063679` — `heroIceTokens` нигде в домене не начисляется); **17 активных героев** с лимитом «Один раз за ход» не имеют `oncePerTurn: true` ни в `AbilitySpec`, ни в обработчике (бесконечный абуз за 0 действий); ещё ряд героев имеет семантические расхождения или не запрашивает цели.
2. **Про «837/853 карт» — 16 карт никогда не получали структурированных способностей в истории git; дополнительно выявлены 7 карточных заглушек `() => {}` и 22 файла карт с рассинхронизацией.**
   - Все 16 неструктурированных карт — существа (`creature`), попавшие в репозиторий без `abilities` при первоначальном переносе каталога в коммите `0d786007`. Из них **4** имеют игровой текст способности в `description` (не структурированы), **2** содержат только художественный текст (flavor), и **10** имеют пустое `description` (ванильные карты или отсутствующий OCR-текст).
   - Среди 837 формально структурированных карт **7 карт** ссылаются на пустые функции `(): void => {}` в `packages/domain/src/mechanics/handlers-audit.ts` (строки 719–728, 797, 954–957) без какой-либо обработки в остальном домене.
   - У **22 карт** индивидуальные JSON-файлы в `content/cards/<land>/*.json` расходятся с `content/index.json` (поскольку `tools/build-catalog.mjs` читает только `content/index.json`).
   - Утверждение `docs/CARDS.md` (строка 38) о том, что «способности парных карт не структурированы», устарело: структурированы **10/10** `companion`-карт.
3. **Сканы (`.webp`) — 100% сохранность без битых/пропавших файлов.**
   - Все **972** записи в `content/index.json` (853 карты + 74 героя + 44 земли + 1 рубашка `card-back-6cefc0e`) указывают на существующие непустые `.webp`-файлы; 0 отсутствующих файлов, 0 файлов нулевого размера, 0 неиспользуемых `.webp` на диске.

---

## 1. Почему отчёты и доки показывают 25/74 героев и 837/853 карт

### Цепочка сборки каталога (`tools/build-catalog.mjs`)

- `tools/build-catalog.mjs` (строка 46) читает **только** `content/index.json` и генерирует `packages/content/src/generated/{cards,heroes,lands}.json` (строки 166–169).
- Пофайловые JSON в `content/heroes/*.json` и `content/cards/<land>/*.json` сборщиком **не читаются**, поэтому правки, внесённые только в `content/index.json`, оставляют пофайловые JSON и `content/index.min.json` устаревшими.
- В свою очередь `docs/CARDS.md` (строка 31) ошибочно ссылается на несуществующие директории `content/cards/mechanics/*.json` и `content/heroes/mechanics/*.json` (до-миграционная структура; в `0d786007` контент был перенесён в `content/cards/<land>/*.json` и `content/heroes/*.json`).

### Точная сводка расхождений по файлам каталога

| Артефакт | Карт всего / с `abilities` | Героев всего / с `ability` | Земель | Прочее |
|---|---:|---:|---:|---:|
| `content/index.json` | 853 / 837 | 74 / 74 | 44 | 1 (`card-back-6cefc0e`) |
| `packages/content/src/generated/*.json` | 853 / 837 | 74 / 74 | 44 | — |
| `content/index.min.json` | 853 / 837 | 74 / **25** (устарел) | 44 | 1 |
| Пофайловые `content/cards/<land>/*.json` | 853 / 837 (**22** diff с `index.json`) | — | — | — |
| Пофайловые `content/heroes/*.json` | — | 74 / **25** (**49** без `ability`) | — | — |
| `docs/CARDS.md` (текст документации) | 853 / 837 | 74 / **25** (устарел) | 44 | — |

---

## 2. Аудит 74 героев

### 2.1. Базовые 25 героев (присутствуют и в `content/heroes/*.json`, и в `index.json`)

- **23 героя** используют декларативный `effect` (`abracadaniel-8760145`, `billy-eebb206`, `bmo-f0dc351`, `cake-1148c13`, `charlie-7b18f52`, `cosmic-owl-8fca998`, `finn-d429d3e`, `fionna-47bc549`, `gunter-58a69d5`, `huntress-wizard-2a62531`, `ice-king-105b469`, `jake-2x2-0b47549`, `jake-e93a01c`, `lady-rainicorn-1ef4002`, `lemongrab-e345000`, `lumpy-space-princess-3b8f8e4`, `magic-man-367b086`, `marceline-0757aa3`, `monica-403c05b`, `princess-bubblegum-81b5519`, `prismo-cb00b98`, `ricardio-1782ab3`, `tree-trunks-7eaac7c`).
- **2 героя** используют именованную механику из `handlers.ts` / `registry.ts`: `grand-prix-9bffff8` (`grand_prix_replay`), `strong-susan-9aeff38` (`sacrifice_cost_damage`).
- У `goose-goose-f16cabe` и `huntress-wizard-2a62531` присутствует `wordSetup`.

### 2.2. Остальные 49 героев (добавлены в `content/index.json` и `heroes-expansion.ts` в коммите `16165fa3`)

Эти 49 записей ссылаются на **48** уникальных ключей `mechanic` (`flame-princess-66c3a6e` и `flame-princess-d4b20ad` делят `flame_princess_mass_burn`): **25** `active` и **24** `passive` (16 с `trigger`, 8 без `trigger`). В блоке `// 49 heroes` объекта `HERO_AND_PASSIVE_EXPANSION_MECHANICS` (`packages/domain/src/mechanics/heroes-expansion.ts:600-648`) объявлено **49** ключей, из которых `adult_finn_turn_token` не привязан ни к одному герою.

#### Категория A — Неработающие заглушки и мёртвая логика (3 героя)

| Герой (`id`) | Механика | Где ошибка (файл:строка) | Суть дефекта |
|---|---|---|---|
| Король Ууу (`king-of-ooo-3a25142`) | `king_of_ooo_non_hand_discount` | `heroes-expansion.ts:627` | Привязан к `noopPassive`; в `modifiers.ts` (функция расчёта стоимости, строки 1092–1114) и `play.ts` вообще отсутствует проверка этой механики. Скидка не работает. |
| Взрослый Финн (`adult-finn-cf6393b`) | `adult_finn_unleash` + сиротский `adult_finn_turn_token` | `heroes-expansion.ts:119-139, 600-601` | `HeroData` хранит только одно поле `ability` (не массив). В `index.json` указана только активка `adult_finn_unleash`, тратящая `p.heroCounters`. Обработчик `adultFinnTurnToken` зарегистрирован, но никем не вызывается — `p.heroCounters` всегда `undefined`/`0`. |
| Терпеливая Святая Пим (`patient-saint-pimm-7063679`) | `patient_saint_pimm_ice_win` | `heroes-expansion.ts:635`, `match/turn.ts:65-75`, `mechanics/primitives.ts:50-80` | `turn.ts:65` проверяет `(p.heroIceTokens ?? 0) > minOppLives`, но ни `freezeLand`, ни `addIceToken`, ни один другой модуль домена нигде не записывает и не увеличивает `p.heroIceTokens`. Победное условие недостижимо. |

#### Категория B — Отсутствие лимита «1 раз за ход» (`oncePerTurn`), приводящее к бесконечному абузу (17 активных героев)

`handleHeroAbility` (`packages/domain/src/match/hero.ts:41-47`) проверяет `ability.oncePerTurn` и `ability.maxUsesPerTurn` из каталога. Из 25 активных героев в расширении:
- 3 ограничивают себя через `heroOncePerGameUsed` в коде (`flame-princess-66c3a6e`, `flame-princess-d4b20ad`, `ghost-princess-3dee243`, но в `AbilitySpec` флаг не проставлен),
- 1 ограничивает через `turnCounters` (3 раза за ход: `vampire-king-91ada06`),
- 1 использует внутренний `oncePerTurn(...)` (`flame-king-37d414d`),
- **17 активных героев** имеют лимит «Один раз за ход» в `text`, но **не имеют `oncePerTurn: true` в `content/index.json` и не вызывают `oncePerTurn(...)` в `heroes-expansion.ts`**:
  - С `cost: 0` (можно активировать бесконечно за один ход): `adult-finn-cf6393b`, `banana-man-e9a9f8a` (бесконечный сброс/переклад низа колоды), `c-m-r-26df470` (бесконечный сброс/добор существ), `cinnamon-bun-250b000` (бесконечное лечение на 2), `darren-the-ancient-sleeper-a528fe7` (до сброса руки), `death-8c73b80` (переворот всех 4 своих земель на 16 урона в 1-й ход), `deer-465d3a9` (до сброса руки), `hunson-abadeer-3613a3a`, `james-baxter-81427ad` (бесконечный взаимный добор до милла), `magic-man-162058f`, `mr-fox-edaba31` (бесконечный цикл с 0-стоимостью), `peppermint-butler-48aae03` (бесконечные 2 урона при руке `<= 1`), `starchy-5cd9533` (бесконечный добор, пока в сбросах есть существа), `the-lich-36c9704` (**мгновенный летальный цикл 1 урон + 1 хил в 1-й ход**), `the-lich-599b4e0`.
  - С `cost: 1`: `betty-ed69eaa`, `muscle-princess-d459ca6`.

#### Категория C — Семантические упрощения, неверные триггеры, отсутствующие цели и правила колодостроения

| Герой (`id`) | Что не соответствует тексту карты (`packages/domain/src/...`) |
|---|---|
| `baby-finn-and-jake-0f76fdc` | Ограничение колоды «нет существ с атакой > 3» не проверяется ни в `apps/client/src/decks.ts`, ни в `apps/server/src/deck.ts`, ни в `match/create.ts`. |
| `betty-ed69eaa` | Правило «Минимальный размер колоды +5» не проверяется в валидации колоды (`deckSize` всегда 40); удаление 5 разных заклинаний происходит лениво при 1-й активации вместо старта игры за 1 действие. |
| `darren-the-ancient-sleeper-a528fe7` | `additionalCost: { discardFromHand: 2 }` не допускает альтернативу из текста «или 1 карту с тыквой». |
| `don-john-f73dd9e` | В тексте — пассивная выдача способности «ФЛЮП и убери ⚔» всем своим существам; в коде (`heroes-expansion.ts:267-279`) — активка героя, флюпающая первое подходящее существо. |
| `flame-king-37d414d` | В тексте — пассивная замена урона от жетонов ожога в начале хода соперника на тайм-аут с низа колоды; в коде (`heroes-expansion.ts:287-300`) — активка в свой ход, не перехватывающая урон от ожога. |
| `hunson-abadeer-014211b` | В тексте — «при первом изменении общего количества твоих жизней» (и урон, и лечение); в `index.json` стоит только `trigger: "on_heal"`, потеря жизней не триггерит способность. |
| `simon-petrikov-0ecd71f` | В тексте — «когда игрок **сбрасывает** жетон мороза в свой ход»; в `index.json` стоит `trigger: "on_freeze"` (срабатывает при наложении заморозки в `primitives.ts:56,78`, а `removeIceToken` и `unfreezeLand` триггер не вызывают). |
| `vampire-king-2e35599` | В тексте — эффект замены («вместо этого нанести урон»); в коде срабатывает постфактум по `trigger: "on_heal"`, когда существо уже исцелено, и не различает лечение существа vs игрока (`healPlayer` также шлёт `on_heal` в `primitives.ts:45`). |
| `golb-09f4a95` | Иммунитет к ожогам работает (`match/turn.ts:46`), но на `on_coin_flip` у способности нет `targets` и `optional`, поэтому `golbBurnImmunityAndCoin` (`heroes-expansion.ts:347-356`) без спроса поджигает первое своё существо. |
| `football-53a517f`, `marshall-lee-5d6315a`, `me-mow-eb18f89`, `prismo-b8ba817`, `peppermint-butler-457a20c` | В тексте присутствует выбор цели / соперника / опциональность («выбранной цели», «выбранного соперника», «можешь»), но в `index.json` отсутствуют `targets` и `optional: true`; обработчики в `heroes-expansion.ts` молча выбирают первую цель в порядке зон/игроков. |
| `banana-guard-ee62bbd`, `grob-gob-glob-grod-eb91a31`, `ice-queen-5817c68`, `goose-goose-f16cabe`, `king-of-mars-8a61716`, `ricardio-ab40f25` | Работают (их `noopPassive` в `heroes-expansion.ts` — лишь заглушка в таблице для пассивок без триггера; реальная логика реализована в `modifiers.ts:134-163, 1100` и `damage.ts:165-181`). |

---

## 3. Аудит 853 карт

### 3.1. Общая разбивка каталога карт

| Тип карты | Всего | Со способностью (`abilities.length > 0`) | Без способностей |
|---|---:|---:|---:|
| `creature` (существо) | 502 | 486 | **16** |
| `spell` (заклинание) | 230 | 230 | 0 |
| `building` (строение) | 111 | 111 | 0 |
| `companion` (парная) | 10 | 10 | 0 |
| **Итого** | **853** | **837** | **16** |

- Способы описания среди 837 карт: **495** карт используют декларативный `effect`, **352** — именованный `mechanic` (все 334 уникальных имени `mechanic` присутствуют в `MECHANICS` в `packages/domain/src/mechanics/registry.ts`).
- `docs/CARDS.md` (строка 38) устарел: все **10/10** парных карт (`companion`) структурированы.

### 3.2. Категоризация 16 карт без `abilities`

По истории git все 16 файлов в `content/cards/` были добавлены без `abilities` в коммите `0d786007` и с тех пор не менялись (недописанных черновиков для них нет).

1. **Имеют игровой текст способности (нужно структурировать) — 4 карты:**
   - `ancient-healer-ed68dca` (**Древний лекарь**, `blue`, `1` д., 1/6) — *«Если древний лекарь входит в игру на перевёрнутую землю, переверни её лицевой стороной вверх, восстанови 4 жизни.»*
   - `kozlik-satany-e606e8e` (**Козлик Сатаны**, `rainbow`, `0` д., 1/4) — *«Когда первый раз за ход козлик Сатаны уничтожается, возьми 2 карты.»*
   - `likho-besoglazoe-11146c9` (**Лихо бесоглазое**, `rainbow`, `0` д., 1/5) — *«Когда первый раз за ход лихо бесоглазое уничтожается, верни его на руку.»*
   - `rhino-100a206` (**Носорог**, `rainbow`, `1` д., 3/3) — *«Если носорог первая карта, которую ты разыграл в этот ход, положи на него 1.»* (вероятно, оборванный OCR жетона `⚔`/урона — нужна сверка по `.webp`).
2. **Имеют только художественный текст (flavor-only) — 2 карты:**
   - `ice-spike-19cd07a` (**Шипулька**, `rainbow`, `0` д., 3/1) — *«Побереги-и-ись!»*
   - `sand-angel-2b11bde` (**Песчаный ангел**, `rainbow`, `0` д., 1/5) — *«Ляг на песок, помаши руками и ногами, и ангел к тебе явится.»*
3. **Пустое `description` (ванильные карты или пропущенный OCR) — 10 карт:**
   - `blonde-mermaid-83a21f3` (Ундинка-блондинка, `rainbow`, 2 д., 3/9)
   - `cow-f986abe` (Корова, `rainbow`, 0 д., 1/5)
   - `giant-red-salamander-cb355ff` (Гигантская красная саламандра, `lava`, 1 д., 4/3)
   - `one-eyed-liho-10c2214` (Лихо одноглазое, `rainbow`, 0 д., 1/5)
   - `phyllis-edbe7c6` (Филлис, `rainbow`, 1 д., 2/7)
   - `pony-971f97f` (Пони, `rainbow`, 0 д., 1/5)
   - `sheep-1069e66` (Овечка, `rainbow`, 0 д., 2/3)
   - `slobber-guy-3387183` (Слюнявый парень, `rainbow`, 2 д., 3/9)
   - `sparkly-neck-eye-7168e60` (Блестящий шееглаз, `rainbow`, 0 д., 1/8)
   - `swoll-cyclops-8c0e138` (Качок циклоп, `rainbow`, 1 д., 3/3)

*(Примечание: для 10 карт без `description` требуется визуальная сверка с их `.webp`, чтобы отделить истинно ванильных существ от пропущенного OCR текста.)*

### 3.3. Скрытые заглушки среди «готовых» 837 карт

1. **7 карт с пустыми обработчиками `(): void => {}` в `packages/domain/src/mechanics/handlers-audit.ts`:**
   - `blue-goober-24bc2a4` (`reveal_hand_card_becomes_rainbow`, `handlers-audit.ts:797`)
   - `cooperation-f937956` (`partner_free_play_creature`, `handlers-audit.ts:954`) — 2v2
   - `hulking-lumberjack-aad34fb` (`allow_extra_building_on_lane`, `handlers-audit.ts:725`)
   - `moss-haven-0e7c615` (`cotton_fort_lane_buff`, `handlers-audit.ts:719`)
   - `peppermint-spy-7191b1e` (`mint_ice_cream_spell_and_ability_immunity`, `handlers-audit.ts:722`)
   - `pie-dude-c12cd3e` (`replace_attacker_with_flooped`, `handlers-audit.ts:728`)
   - `synchronization-c05bef2` (`partner_free_play_spell`, `handlers-audit.ts:957`) — 2v2
   - Кроме того, `cotton_king_def_aura` (`handlers-audit.ts:716`, `registry.ts:179`) — неиспользуемый мёртвый ключ.
   - Примечание по 12 пассивным картам в `heroes-expansion.ts` (`HERO_AND_PASSIVE_EXPANSION_MECHANICS`, строки 589–597): 5 из них (`play_restriction` ×4: `bone-wand-afea2ab`, `burnt-winged-eye-e3dadd7`, `danger-pants-cd3ecf4`, `extortion-e8ce2da`; и `frozen_dead_ite_ice_land`: `frozen-dead-ite-fa0f4ec`) зарегистрированы как `noopPassive`, но их реальная проверка реализована в `packages/domain/src/match/play.ts` (строки 76, 258). Остальные 7 (`demonolopendara_burn`, `prizrachnaya_pechnaya_burn`, `friendly_shot_actions`, `feeling_flame_burn`, `lava_ants_buff`, `phoenix_fire_storm_burn`, `phoenix_form_resurrect`) реализованы функциями в `heroes-expansion.ts:33-115`.

2. **22 карты с рассинхронизацией между `content/cards/<land>/*.json` и `content/index.json`:**
   - `danger-pants-cd3ecf4`, `extortion-e8ce2da`, `bone-wand-afea2ab`, `burnt-winged-eye-e3dadd7` (в пофайловых JSON нет `mechanic: "play_restriction"`).
   - `crust-crusher-32c9376` (в пофайловом JSON нет `from` у `damage_redirect`).
   - `fiery-tornado-fe619a5` (в пофайловом JSON невалидная активка без `effect`/`mechanic` + пассивка, в `index.json` объединено).
   - `haystack-046ac0b`, `homeschooling-2ad57d7`, `pukhlyy-pingvin-acc7a53` (в пофайловых JSON остались устаревшие legacy ID `jake_2v2_card_30`, `tree_trunks_card_26`, `tree_trunks_card_18`).
   - `blacksmith-7fbf96a` (в пофайловом JSON нет `additionalCost` и `mechanic`).
   - 12 карт расширений (`demonolopendara-272c40a`, `prizrachnaya-pechnaya-84b90dc`, `friendly-shot-3533943`, `frozen-dead-ite-fa0f4ec`, `thin-ice-5bf734c`, `feeling-flame-d3953c3`, `flaming-huts-4c44785`, `lava-ants-8026c61`, `phoenix-fire-storm-c7d1fda`, `phoenix-form-7cce226`, `croc-o-stretch-e217f9f`, `swamp-stalker-3fd7335`) — в пофайловых JSON отсутствуют `mechanic` и/или `trigger`.

---

## 4. Приоритизированный план следующих шагов

| Приоритет | Задача | Что именно сделать |
|---|---|---|
| **P0** | Закрыть бесконечный абуз у **17 активных героев** | Проставить `"oncePerTurn": true` в `content/index.json` (и синхронизировать в `content/heroes/*.json`) для 17 героев с лимитом 1 раз/ход; добавить `oncePerGame: true` для `flame-princess-*` и `ghost-princess-3dee243`, `maxUsesPerTurn: 3` для `vampire-king-91ada06`; пересобрать каталог. |
| **P0** | Починить 3 неработающих героев | 1) Добавить `king_of_ooo_non_hand_discount` в расчёт скидок (`modifiers.ts`); 2) поддержать `abilities: AbilitySpec[]` у `HeroData` (или хук начисления `heroCounters` в `turn.ts`) для `adult-finn-cf6393b`; 3) реализовать накопление `heroIceTokens` при заморозке для `patient-saint-pimm-7063679` (опциональный выбор вместо заморозки земли). |
| **P1** | Реализовать 5 одиночных карточных заглушек из `handlers-audit.ts` | Перенести в реальные хуки домена `allow_extra_building_on_lane` (`hulking-lumberjack-aad34fb`), `replace_attacker_with_flooped` (`pie-dude-c12cd3e`), `cotton_fort_lane_buff` (`moss-haven-0e7c615`), `mint_ice_cream_spell_and_ability_immunity` (`peppermint-spy-7191b1e`), `reveal_hand_card_becomes_rainbow` (`blue-goober-24bc2a4`) и удалить мёртвый ключ `cotton_king_def_aura` (2v2-карты `cooperation-f937956` и `synchronization-c05bef2` — вне скоупа 1v1/FFA). |
| **P1** | Структурировать 4 рабочие карты из 16 | Описать `abilities` для `ancient-healer-ed68dca`, `kozlik-satany-e606e8e`, `likho-besoglazoe-11146c9` и сверить по `.webp` текст `rhino-100a206` (+ визуально проверить 10 карт с пустым `description` на предмет пропущенного OCR). |
| **P1** | Починить триггерные/таргетные неточности 49 героев | Исправить `simon-petrikov-0ecd71f` (отслеживать снятие жетона мороза вместо `on_freeze`), `hunson-abadeer-014211b` (плюс потеря жизней), `darren-the-ancient-sleeper-a528fe7` (альтернатива «1 тыква»), `don-john-f73dd9e`, `flame-king-37d414d`, `vampire-king-2e35599`, и добавить `targets`/`optional` для героев с выбором цели/опциональностью. |
| **P2** | Устранить единый источник правды / дрейф JSON и обновить документацию | Синхронизировать `content/heroes/*.json` (49 файлов), `content/cards/**/*.json` (22 файла) и `content/index.min.json` с `content/index.json` (либо генерировать `index.json` из пофайловых JSON); обновить устаревшие счётчики «25/74» и «парные карты не структурированы» в `docs/CARDS.md` и `docs/OPEN_QUESTIONS.md`. |
