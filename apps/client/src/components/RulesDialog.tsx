import { useEffect, useState, type KeyboardEvent } from 'react';
import { CwDialog } from './CwDialog';
import { IconScroll } from './Icons';

export type RulesTabId = 'basics' | 'lands' | 'combat' | 'controls';

interface RulesDialogProps {
  open: boolean;
  onClose: () => void;
  initialTab?: RulesTabId;
}

const TABS: Array<{ id: RulesTabId; label: string }> = [
  { id: 'basics', label: 'Ход и карты' },
  { id: 'lands', label: 'Земли и жетоны' },
  { id: 'combat', label: 'Бой и колода' },
  { id: 'controls', label: 'Управление' },
];

export function RulesDialog({ open, onClose, initialTab = 'basics' }: RulesDialogProps) {
  const [tab, setTab] = useState<RulesTabId>(initialTab);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = TABS[nextIdx]!;
    setTab(next.id);
    document.getElementById(`cw-rules-tab-${next.id}`)?.focus();
  };

  return (
    <CwDialog
      open={open}
      onClose={onClose}
      className="cw-felt-box cw-dialog--rules"
      titleId="cw-rules-title"
      title={<><IconScroll size={18} /> Правила игры</>}
    >
      <div className="cw-land-type-tabs" role="tablist" aria-label="Разделы правил">
        {TABS.map((t, idx) => {
          const selected = tab === t.id;
          return (
            <button
              key={t.id}
              id={`cw-rules-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`cw-rules-panel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              className={`cw-land-type-tab cw-rules-tab${selected ? ' is-active' : ''}`}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div
        id={`cw-rules-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`cw-rules-tab-${tab}`}
        className="cw-dialog__body cw-paper-box cw-rules-panel"
      >
        {tab === 'basics' && (
          <>
            <section className="cw-rules-section">
              <h3>Подготовка и цель</h3>
              <ul>
                <li>Стартовые жизни: <strong>25</strong> у каждого игрока (в режиме 2×2 — <strong>общие 40</strong> жизней у команды).</li>
                <li>Стартовая рука — <strong>5 карт</strong>. До первого хода можно 1 раз сделать <strong>муллиган</strong>: замешать всю руку обратно в колоду и взять 5 новых карт.</li>
                <li>В первом круге 1 на 1 первый игрок не флипает карты и не атакует; второй игрок уже может и флипать, и атаковать.</li>
              </ul>
            </section>

            <section className="cw-rules-section">
              <h3>Фазы хода</h3>
              <ol>
                <li><strong>Подготовка:</strong> с ваших существ и строений снимается флип.</li>
                <li><strong>Добор:</strong> вы бесплатно берёте 1 карту (повторный добор в основную фазу стоит 1 действие).</li>
                <li><strong>Основная фаза (2 действия):</strong> разыгрывайте карты, добирайте карты за 1 действие, активируйте <strong>Флюп</strong> (обычно бесплатно; платный стоит 1 действие) и способность героя.</li>
                <li><strong>Фаза боя:</strong> нажмите «В бой» — готовые существа атакуют, затем ход переходит следующему игроку.</li>
              </ol>
            </section>

            <section className="cw-rules-section">
              <h3>Розыгрыш и настройки лобби</h3>
              <ul>
                <li><strong>Земли («По правилам»):</strong> для карты стоимостью N ≥ 1 нужно минимум N открытых земель подходящего типа (радужные карты берут любую открытую землю). Цветная карта за 0 действий требует ≥ 1 открытую землю своего типа; радужная карта за 0 действий земель не требует. В лобби можно включить «Свободное размещение».</li>
                <li><strong>Слоты зоны:</strong> в каждой из 4 зон помещается 1 существо (сверху) и 1 строение (снизу). Заклинание срабатывает сразу и уходит в сброс.</li>
                <li><strong>Сброс и разморозка:</strong> «По правилам» менять существо/строение на столе можно только заменой новой картой в ту же зону (флипнутое заменять нельзя), а сброс с руки разрешён только для снятия мороза. При «Упрощённом сбросе» можно свободно сбрасывать карты с поля и руки.</li>
              </ul>
            </section>
          </>
        )}

        {tab === 'lands' && (
          <>
            <section className="cw-rules-section">
              <h3>Типы земель</h3>
              <ul>
                <li>В игре 7 типов земель: <strong>Кукурузное поле</strong>, <strong>Синяя равнина</strong>, <strong>Ништяковые земли</strong>, <strong>Ледяные земли</strong>, <strong>Песчаные земли</strong>, <strong>Бездонные болота</strong> и <strong>Лавовые земли</strong>.</li>
                <li><strong>Перевёрнутая земля</strong> лицом вниз не считается ни за какой тип земли и не даёт бонусов «за тип», но на неё по-прежнему можно выкладывать карты.</li>
              </ul>
            </section>

            <section className="cw-rules-section">
              <h3>Заморозка и жетоны мороза</h3>
              <ul>
                <li>На старте матча на землях (в том числе ледяных) жетонов мороза нет.</li>
                <li>«Заморозить землю» кладёт на неё <strong>1 жетон мороза</strong> (на земле может быть максимум 1 жетон; состояние заморозки и жетон едины).</li>
                <li>Мороз запрещает только <strong>разыгрывать и заменять существ</strong> на этой земле — строения ставить можно свободно, а уже стоящее существо продолжает флипаться и сражаться.</li>
                <li>Чтобы снять мороз, сбросьте любую 1 карту с руки (при «Упрощённом сбросе» — также карту с другой зоны поля).</li>
              </ul>
            </section>

            <section className="cw-rules-section">
              <h3>Жетоны ожога («горящий»)</h3>
              <ul>
                <li>Когда карта поджигает существо или игрока, цель получает 1 жетон ожога и <strong>сразу получает 1 урон</strong> за каждый положенный жетон.</li>
                <li>В начале каждого хода владельца (до добора карты) горящее существо и горящий игрок получают по 1 урону за каждый свой жетон ожога; сами жетоны не сгорают.</li>
              </ul>
            </section>
          </>
        )}

        {tab === 'combat' && (
          <>
            <section className="cw-rules-section">
              <h3>Бой по зонам</h3>
              <ul>
                <li>Бои разрешаются последовательно слева направо по зонам, с проверкой смертей после каждой зоны.</li>
                <li><strong>Готовое (нефлипнутое) существо</strong> обязано атаковать в фазу боя; флипнутое не нападает, но наносит ответный урон при защите.</li>
                <li>Если напротив стоит существо противника — происходит одновременный обмен уроном. Если зона противника пуста — урон идёт напрямую по жизням соперника (или команды в 2×2).</li>
                <li><strong>Щит</strong> поглощает урон первым. При ХП ≤ 0 существо уничтожается и уходит в сброс, теряя все бафы, урон, щиты и жетоны ожога.</li>
              </ul>
            </section>

            <section className="cw-rules-section">
              <h3>Колода и режимы</h3>
              <ul>
                <li><strong>Колода:</strong> минимум <strong>40 карт</strong> (без верхнего ограничения), не более <strong>3 копий</strong> одной карты, ровно <strong>4 земли</strong> и привязанный <strong>герой</strong>.</li>
                <li><strong>Парные карты (2×2):</strong> кладутся в отдельный слот над землями; активировать их Флюп может любой союзник команды в свой ход.</li>
                <li><strong>В разработке:</strong> особые правила 1-го круга для режимов FFA 3–4 и 2×2 «стенка на стенку», а также ручной выбор порядка атак существ дорабатываются в следующих обновлениях.</li>
              </ul>
            </section>
          </>
        )}

        {tab === 'controls' && (
          <>
            <section className="cw-rules-section">
              <h3>Управление на 3D-столе</h3>
              <ul>
                <li><strong>Розыгрыш карты:</strong> перетащите карту из руки на подходящую землю (или на стол для заклинаний/парных).</li>
                <li><strong>Флюп (приём):</strong> зажмите существо, строение или парную карту на столе ~0.65 сек.</li>
                <li><strong>Просмотр карты или героя:</strong> на столе и стенде героя — короткий клик/тап или ПКМ; в 3D-руке — ПКМ или долгое нажатие (450 мс).</li>
                <li><strong>Сброс / снятие мороза:</strong> перетащите карту на стопку сброса (или в правый нижний угол), либо кликните по жетону мороза и выберите карту для сброса.</li>
                <li><strong>Камера и рука:</strong> свайпы, <strong>WASD</strong> / <strong>стрелки</strong>, колесо мыши (зум) или клик по игроку справа; <strong>Space</strong> — домой, <strong>F</strong> — слежение/фиксация, <strong>V</strong> — режим наблюдателя, <strong>H</strong> — скрыть/показать руку.</li>
              </ul>
            </section>
          </>
        )}
      </div>

      <div className="cw-dialog__actions">
        <button type="button" className="cw-btn-3d btn-green btn-sm" onClick={onClose}>
          Понятно
        </button>
      </div>
    </CwDialog>
  );
}
