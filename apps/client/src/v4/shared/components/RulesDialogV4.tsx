import { Button, Dialog, Tabs, TabsContent, TabsList, TabsTrigger } from '../ui';

export interface RulesDialogV4Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: 'basics' | 'turn' | 'combat' | 'sets' | 'gestures' | 'offline';
}

export function RulesDialogV4({
  open,
  onOpenChange,
  defaultTab = 'basics',
}: RulesDialogV4Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Правила игры"
      className="w-[min(94vw,780px)]"
      footer={
        <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
          Закрыть
        </Button>
      }
    >
      <Tabs defaultValue={defaultTab} className="flex flex-col gap-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="basics">С чего начать</TabsTrigger>
          <TabsTrigger value="turn">Как проходит ход</TabsTrigger>
          <TabsTrigger value="combat">Бой и значки</TabsTrigger>
          <TabsTrigger value="sets">Особенности наборов</TabsTrigger>
          <TabsTrigger value="gestures">Управление</TabsTrigger>
          <TabsTrigger value="offline">Офлайн и связь</TabsTrigger>
        </TabsList>

        <TabsContent value="basics" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <p className="m-0">
            У каждого игрока есть <strong className="text-cw-text">25 жизней</strong>, <strong className="text-cw-text">4 земли</strong> напротив земель соперника и колода минимум из 40 карт. Побеждает тот, кто первым опустит жизни остальных до нуля.
          </p>

          <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold text-cw-text">Перед первым ходом</div>
            <ol className="m-0 pl-5 flex flex-col gap-1">
              <li>Берёте колоду (от 40 карт, не больше 3 копий одной карты) и 4 свои земли.</li>
              <li>Тянете 5 стартовых карт в руку.</li>
              <li>Если рука не нравится — можно один раз полностью пересдать её.</li>
            </ol>
          </div>

          <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold text-cw-text">Как понять, можно ли сыграть карту?</div>
            <p className="m-0">
              Посмотри на <strong className="text-cw-text">цену карты</strong> (сколько действий она тратит) и её <strong className="text-cw-text">цвет земли</strong>. На твоей стороне должно лежать минимум столько же открытых земель такого же цвета, сколько стоит карта.
            </p>
            <p className="m-0 text-xs text-cw-text-muted">
              Пример: кукурузную карту за <strong className="text-cw-text">2</strong> можно сыграть, только если у тебя есть минимум <strong className="text-cw-text">2 открытые кукурузные земли</strong>. А за цену <strong className="text-cw-text">1</strong> хватит одной — и с одной кукурузной земли можно даже сыграть две разные карты по 1 в один ход!
            </p>
            <p className="m-0 text-xs text-cw-text-muted">
              <strong className="text-cw-text">Радужные карты</strong> (и все карты за <strong className="text-cw-text">0</strong>) работают с любыми землями — даже если все твои земли перевёрнуты рубашкой вверх.
            </p>
          </div>

          <p className="m-0 text-xs text-cw-text-muted">
            На каждую землю ставится <strong className="text-cw-text">1 существо</strong> (у линии боя) и <strong className="text-cw-text">строения</strong> (позади него). Заклинания срабатывают сразу и уходят в сброс.
          </p>
        </TabsContent>

        <TabsContent value="turn" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold text-cw-text">Каждый ваш ход</div>
            <ol className="m-0 pl-5 flex flex-col gap-1">
              <li><strong className="text-cw-text">Всё просыпается:</strong> ваши повёрнутые карты снова становятся ровными и готовыми.</li>
              <li><strong className="text-cw-text">Добор:</strong> вы автоматически берёте 1 карту из колоды (даже в самый первый ход).</li>
              <li><strong className="text-cw-text">Ваши 2 действия</strong> — можно делать в любом порядке:
                <ul className="m-0 pl-5 pt-1 flex flex-col gap-0.5">
                  <li>Разыграть существо, строение или заклинание с руки.</li>
                  <li><strong className="text-cw-text">Флюпнуть</strong> карту (повернуть её набок ради способности; бесплатно по действиям, доступно сразу в ход выхода).</li>
                  <li>Взять ещё 1 карту из колоды за 1 действие.</li>
                </ul>
              </li>
              <li><strong className="text-cw-text">Фаза боя:</strong> все ваши не флюпнутые существа идут в атаку.</li>
              <li><strong className="text-cw-text">Конец хода:</strong> оставшиеся действия сгорают (на следующий ход не копятся).</li>
            </ol>
          </div>
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li><strong className="text-cw-text">Первый ход игры:</strong> игрок, который ходит самым первым, в свой первый ход <strong className="text-cw-text">не флюпает и не нападает</strong>.</li>
            <li><strong className="text-cw-text">Замена существа:</strong> можно сыграть новое существо поверх своего ровного существа (старое уходит в сброс, урон с него пропадает). Если существо уже флюпнуто — заменить его нельзя.</li>
            <li>Ограничений на размер руки нет, а пустая колода не ведёт к проигрышу.</li>
          </ul>
        </TabsContent>

        <TabsContent value="combat" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-2">
            <li><strong className="text-cw-text">Кто кого бьёт:</strong> существо всегда бьёт ровно напротив себя. Если там стоит вражеское существо — оба одновременно бьют друг друга на величину своей атаки. Если напротив пусто — урон идёт прямо в жизни соперника.</li>
            <li><strong className="text-cw-text">Флюп или удар:</strong> если ты флюпнул существо в свой ход, в бой оно не пойдёт, но когда нападут на него — всё равно ответит ударом.</li>
            <li><strong className="text-cw-text">Значок «&gt;&gt;&gt;»:</strong> всё до стрелки — это цена (что нужно сделать или сбросить), всё после — награда (какой эффект сработает).</li>
            <li><strong className="text-cw-text">Что значит «соседнее»:</strong> это карты в клетках слева и справа <em>только на твоей стороне</em>. Существо и строение на одной и той же земле соседними не считаются.</li>
            <li><strong className="text-cw-text">Гибель карты:</strong> уничтоженное существо или строение всегда кладётся в сброс своего настоящего владельца (из чьей колоды оно пришло).</li>
          </ul>
        </TabsContent>

        <TabsContent value="sets" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <p className="m-0 text-xs text-cw-text-muted">
            Базовые правила одинаковы во всех коробках. Ниже — особые механики, которые добавляются в отдельных наборах (по текстовым PDF из проекта):
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1">
              <div className="text-xs font-bold text-cw-text">Финн против Джейка (база)</div>
              <p className="m-0 text-xs">
                Основа игры: кукурузные поля и синие равнины, флюп vs атака, соседство и замена существ.
              </p>
            </div>

            <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1">
              <div className="text-xs font-bold text-cw-text">Снежный король против Марселин</div>
              <p className="m-0 text-xs">
                <strong className="text-cw-text">Жетоны мороза:</strong> на земле максимум 1 жетон. На замороженную землю нельзя играть или заменять существ (уже стоящее не трогают). В свой ход можно сбросить 1 карту с руки, чтобы убрать 1 жетон мороза.
              </p>
            </div>

            <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1">
              <div className="text-xs font-bold text-cw-text">Лимонохват против Гантера</div>
              <p className="m-0 text-xs">
                Добавляет заморозку и <strong className="text-cw-text">перевёрнутые земли</strong>: у перевёрнутой земли нет цвета для розыгрыша карт (но жетон мороза на ней остаётся!).
              </p>
            </div>

            <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1">
              <div className="text-xs font-bold text-cw-text">Бубыльгум против Пупырки</div>
              <p className="m-0 text-xs">
                Бонусы привязаны к <strong className="text-cw-text">значку типа на самой карте</strong> (например, муха у болотных), а не к земле под ней. При потере земли её цвет не считается для карт за 2 действия, но такие карты всё равно можно сбрасывать для эффектов.
              </p>
            </div>
          </div>
          <p className="m-0 text-[11px] text-cw-text-muted">
            Примечание: крупные сканы PDF по ~215 МБ (Парный турнир, Призмо/Лич, Мятный Батлер/Волшебный Чел, Принцесса Пламя/Фёрн) и скан «Новый режим.pdf» не содержат текстового слоя — их уникальные механики можно дописать отдельно позже.
          </p>
        </TabsContent>

        <TabsContent value="gestures" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li><strong className="text-cw-text">Рука в стиле UNO:</strong> проведите пальцем по вееру, чтобы полистать карты, и потяните карту вверх, чтобы сыграть на линию. Потянули обратно вниз — карта вернулась в руку.</li>
            <li><strong className="text-cw-text">Крупный осмотр:</strong> короткий тап или ПКМ по любой карте (включая героев в редакторе) открывает крупный скан.</li>
            <li><strong className="text-cw-text">Флюп:</strong> горизонтальный смах по своей готовой карте на столе.</li>
            <li><strong className="text-cw-text">Сброс с поля:</strong> перетащите карту к зоне сброса, если правила разрешают.</li>
            <li><strong className="text-cw-text">Выборы способностей:</strong> цели, Да/Нет, Лечение/Урон, числа и снятие жетонов выполняются прямо в 3D-сцене.</li>
          </ul>
        </TabsContent>

        <TabsContent value="offline" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li>Колоды, сундуки, избранные карты, ник и статистика хранятся локально в браузере (IndexedDB).</li>
            <li>Спарринг с ботами запускается прямо на вашем устройстве в Web Worker и работает без интернета.</li>
            <li>В разделе «Профиль» можно связать ПК и телефон по QR-коду или 6-значному коду без регистрации.</li>
            <li>Оформление («Стили») сохраняется отдельно на каждом устройстве.</li>
          </ul>
        </TabsContent>
      </Tabs>
    </Dialog>
  );
}
