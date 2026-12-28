import { Button, Dialog, Tabs, TabsContent, TabsList, TabsTrigger } from '../ui';

export interface RulesDialogV4Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: 'basics' | 'turn' | 'gestures' | 'offline';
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
      className="w-[min(94vw,640px)]"
      footer={
        <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
          Закрыть
        </Button>
      }
    >
      <Tabs defaultValue={defaultTab} className="flex flex-col gap-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="basics">Основы</TabsTrigger>
          <TabsTrigger value="turn">Ход и бой</TabsTrigger>
          <TabsTrigger value="gestures">Жесты</TabsTrigger>
          <TabsTrigger value="offline">Офлайн и синхронизация</TabsTrigger>
        </TabsList>

        <TabsContent value="basics" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <p className="m-0">
            Каждый игрок управляет героем с запасом жизней, 4 землями и колодой минимум из 40 карт.
            Цель партии снизить жизни соперников до нуля.
          </p>
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li>В колоде допускается до 3 копий одной карты.</li>
            <li>Радужные карты подходят к любой земле; обычные требуют совпадения типа земли.</li>
            <li>На каждой линии размещается одно существо и строения позади него.</li>
          </ul>
        </TabsContent>

        <TabsContent value="turn" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ol className="m-0 pl-5 flex flex-col gap-1.5">
            <li>Фаза добора: в начале хода вы берёте карту и получаете очки действий.</li>
            <li>Основная фаза: разыгрывайте существ, строения и заклинания, активируйте флюп и способность героя.</li>
            <li>Фаза боя: существа атакуют противоположную линию; если линия пуста, урон идёт прямо по сопернику.</li>
          </ol>
        </TabsContent>

        <TabsContent value="gestures" className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
          <ul className="m-0 pl-5 flex flex-col gap-1.5">
            <li>Рука в стиле UNO: проведите пальцем по вееру, чтобы просмотреть карты, и потяните карту вверх для розыгрыша на линию. Возврат вниз кладёт карту обратно.</li>
            <li>Короткий тап по карте на столе открывает подробный осмотр карты.</li>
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
