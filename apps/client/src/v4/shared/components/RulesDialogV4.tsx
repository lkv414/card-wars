import { Button, Dialog, Tabs, TabsContent, TabsList, TabsTrigger } from '../ui';

export interface RulesDialogV4Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: 'basics' | 'turn' | 'combat' | 'gestures' | 'offline';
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
      className="w-[min(94vw,760px)]"
      footer={
        <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
          Закрыть
        </Button>
      }
    >
      <Tabs defaultValue={defaultTab} className="flex flex-col gap-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="basics">Подготовка</TabsTrigger>
          <TabsTrigger value="turn">Порядок хода</TabsTrigger>
          <TabsTrigger value="combat">Бой и механики</TabsTrigger>
          <TabsTrigger value="gestures">Жесты</TabsTrigger>
          <TabsTrigger value="offline">Офлайн и связь</TabsTrigger>
        </TabsList>

        <TabsContent value="basics" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <p className="m-0">
            Цель партии — снизить жизни соперника (изначально 25) до нуля. У каждого игрока 4 планшета земель напротив земель оппонента.
          </p>
          <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold text-cw-text">5 этапов подготовки</div>
            <ol className="m-0 pl-5 flex flex-col gap-1">
              <li>Выберите колоду (минимум 40 карт, до 3 копий одной карты).</li>
              <li>Выложите 4 земли на столе — по одной на каждую зону.</li>
              <li>Определите, кто ходит первым.</li>
              <li>Перемешайте колоду и возьмите 5 стартовых карт в руку.</li>
              <li>Один раз за игру можно полностью пересдать стартовую руку (муллиган).</li>
            </ol>
          </div>
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li><strong className="text-cw-text">Радужные карты</strong> (включая все карты стоимостью 0) играются при любых землях, даже если все ваши земли перевёрнуты — но только в свой ход.</li>
            <li><strong className="text-cw-text">Стоимость по землям:</strong> чтобы сыграть карту стоимостью 2 действия определённого типа, нужно контролировать 2 земли этого типа.</li>
            <li>В одной зоне может находиться одно существо и строения позади него.</li>
          </ul>
        </TabsContent>

        <TabsContent value="turn" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <div className="rounded-md bg-cw-surface-input p-3 flex flex-col gap-1.5">
            <div className="text-xs font-bold text-cw-text">7 шагов хода (пункты 3–5 в любом порядке)</div>
            <ol className="m-0 pl-5 flex flex-col gap-1">
              <li><strong className="text-cw-text">Подготовка:</strong> все ваши повёрнутые существа и строения снова готовы.</li>
              <li><strong className="text-cw-text">Добор:</strong> возьмите 1 карту из колоды (даже в первый ход).</li>
              <li><strong className="text-cw-text">2 действия:</strong> разыгрывайте существ, строения и заклинания с руки.</li>
              <li><strong className="text-cw-text">Флюп:</strong> поверните карту набок, чтобы применить её способность «Флюп» (можно в ход входа в игру).</li>
              <li><strong className="text-cw-text">Добор за действие:</strong> потратьте 1 ОД, чтобы взять 1 карту.</li>
              <li><strong className="text-cw-text">Нападение:</strong> все ваши не флюпнутые существа обязаны атаковать.</li>
              <li><strong className="text-cw-text">Конец хода:</strong> непотраченные действия сгорают.</li>
            </ol>
          </div>
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li><strong className="text-cw-text">Правило первого игрока:</strong> в самый первый ход игры первый игрок не флюпает и не нападает.</li>
            <li><strong className="text-cw-text">Замена существа:</strong> новое существо можно сыграть поверх своего <em>подготовленного</em> существа (старое уходит в сброс, его урон снимается). Заменить уже флюпнутое существо нельзя.</li>
            <li>В игре <strong className="text-cw-text">нет предела карт в руке</strong>, и вы не проигрываете, если в колоде закончились карты.</li>
          </ul>
        </TabsContent>

        <TabsContent value="combat" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-2">
            <li><strong className="text-cw-text">Сражение:</strong> вы сами выбираете порядок атак. Если напротив есть существо соперника, они одновременно наносят друг другу урон, равный их атаке. Если напротив пусто — урон идёт прямо в жизни соперника.</li>
            <li><strong className="text-cw-text">Флюп или атака:</strong> флюпнутое существо не атакует в конце вашего хода, но продолжает защищаться при атаке на него.</li>
            <li><strong className="text-cw-text">Символ «&gt;&gt;&gt;»:</strong> всё, что написано до стрелки — цена активации способности; эффект работает только при её оплате.</li>
            <li><strong className="text-cw-text">Соседство:</strong> зоны слева и справа считаются соседними только для карт <em>одного владельца</em>. Строение и существо в одной и той же зоне соседними не считаются.</li>
            <li><strong className="text-cw-text">Жетоны мороза (заморозка):</strong> на земле может быть не более 1 жетона мороза. На замороженную землю нельзя играть и заменять существ (уже стоящее существо остаётся в игре). Чтобы убрать жетон в свой ход, сбросьте 1 карту с руки. Если замороженная земля переворачивается, жетон мороза сохраняется.</li>
            <li><strong className="text-cw-text">Уничтожение карты:</strong> существо или строение отправляется в сброс своего <em>владельца</em>.</li>
          </ul>
        </TabsContent>

        <TabsContent value="gestures" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li>Рука в стиле UNO: проведите пальцем по вееру, чтобы просмотреть карты, и потяните карту вверх для розыгрыша на линию. Возврат вниз кладёт карту обратно.</li>
            <li>Короткий тап или ПКМ по карте (в том числе по герою в редакторе) открывает крупный осмотр карты.</li>
            <li>Горизонтальный смах по своей готовой карте активирует её флюп.</li>
            <li>Перетаскивание карты к зоне сброса работает, когда сброс с поля разрешён правилами.</li>
            <li>Выбор целей, вариантов и снятие жетонов выполняются прямо на 3D-столе.</li>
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
