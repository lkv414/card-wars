import { useMemo, useState } from 'react';
import { ALL_SET_FILTER_IDS, heroes, type LandType } from '@card-wars/content';
import { LAND_META, PLAYABLE_LAND_TYPES, getLandArts } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import {
  Button,
  Dialog,
  Input,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../shared/ui';

export interface DeckEditorModalsProps {
  heroPickerOpen: boolean;
  currentHeroId: string;
  onCloseHeroPicker: () => void;
  onSelectHero: (heroId: string) => void;
  onInspectHero?: (heroId: string) => void;

  openLandSlot: number | null;
  currentLands: LandType[];
  currentLandIds?: (string | null)[];
  onCloseLandPicker: () => void;
  onSelectLand: (slotIndex: number, type: Exclude<LandType, 'rainbow'>, artId: string | null) => void;

  smartFillOpen: boolean;
  smartFillLockLands: boolean;
  smartFillBusy: boolean;
  selectedSetsCount?: number;
  onToggleSmartFillLock: (v: boolean) => void;
  onCloseSmartFill: () => void;
  onConfirmSmartFill: () => void;

  confirmClearOpen: boolean;
  onCloseClear: () => void;
  onConfirmClear: () => void;

  confirmLeaveOpen: boolean;
  onCloseLeave: () => void;
  onConfirmLeave: () => void;
  onSaveAndLeave: () => void;
}

export function DeckEditorModals({
  heroPickerOpen,
  currentHeroId,
  onCloseHeroPicker,
  onSelectHero,
  onInspectHero,
  openLandSlot,
  currentLands,
  currentLandIds,
  onCloseLandPicker,
  onSelectLand,
  smartFillOpen,
  smartFillLockLands,
  smartFillBusy,
  selectedSetsCount = 0,
  onToggleSmartFillLock,
  onCloseSmartFill,
  onConfirmSmartFill,
  confirmClearOpen,
  onCloseClear,
  onConfirmClear,
  confirmLeaveOpen,
  onCloseLeave,
  onConfirmLeave,
  onSaveAndLeave,
}: DeckEditorModalsProps) {
  const [heroSearch, setHeroSearch] = useState('');
  const [activeLandTab, setActiveLandTab] = useState<Exclude<LandType, 'rainbow'>>('blue');

  const filteredHeroes = useMemo(() => {
    const q = heroSearch.trim().toLowerCase();
    if (!q) return heroes;
    return heroes.filter(
      (h) =>
        h.name.toLowerCase().includes(q) ||
        (h.ability?.text ?? '').toLowerCase().includes(q),
    );
  }, [heroSearch]);

  const currentSlotType = openLandSlot !== null ? currentLands[openLandSlot] : undefined;
  const effectiveLandTab: Exclude<LandType, 'rainbow'> =
    PLAYABLE_LAND_TYPES.includes(activeLandTab) ? activeLandTab : 'blue';
  const landArts = useMemo(() => getLandArts(effectiveLandTab), [effectiveLandTab]);

  return (
    <>
      {/* Hero Picker */}
      <Dialog
        open={heroPickerOpen}
        onOpenChange={(open) => {
          if (!open) onCloseHeroPicker();
        }}
        title="Выбор героя"
        className="w-[min(94vw,900px)]"
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Input
              compact
              type="search"
              value={heroSearch}
              onChange={(e) => setHeroSearch(e.target.value)}
              placeholder="Поиск героя по имени или способности..."
              className="flex-1"
            />
            <span className="hidden sm:inline shrink-0 text-[11px] font-semibold text-cw-text-muted">
              ПКМ — увеличить карту
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
            {filteredHeroes.map((h) => {
              const selected = h.id === currentHeroId;
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    onSelectHero(h.id);
                    onCloseHeroPicker();
                  }}
                  onContextMenu={(e) => {
                    if (!onInspectHero) return;
                    e.preventDefault();
                    onInspectHero(h.id);
                  }}
                  title="ЛКМ — выбрать героя, ПКМ — увеличить"
                  className={`flex flex-col gap-1.5 rounded-lg border p-1.5 text-left cursor-pointer transition-colors ${
                    selected
                      ? 'border-cw-primary bg-cw-surface-elevated'
                      : 'border-cw-border bg-cw-surface-input hover:border-cw-border-strong'
                  }`}
                >
                  <CardImage
                    src={h.image}
                    alt={h.name}
                    quality="thumb"
                    className="w-full aspect-[1019/1365] rounded-md"
                  />
                  <span className="text-xs font-bold text-cw-text line-clamp-1">{h.name}</span>
                  {h.ability?.text && (
                    <span className="text-[11px] leading-snug text-cw-text-muted line-clamp-2">
                      {h.ability.text}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </Dialog>

      {/* Land Type & Art Picker */}
      <Dialog
        open={openLandSlot !== null}
        onOpenChange={(open) => {
          if (!open) onCloseLandPicker();
        }}
        title={openLandSlot !== null ? `Земля для зоны ${openLandSlot + 1}` : 'Выбор земли'}
        className="w-[min(94vw,720px)]"
        footer={
          currentSlotType && currentSlotType !== 'rainbow' && openLandSlot !== null ? (
            <span className="text-xs font-semibold text-cw-text-muted">
              Сейчас: {LAND_META[currentSlotType].label}
            </span>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3">
          <Tabs
            value={effectiveLandTab}
            onValueChange={(v) => setActiveLandTab(v as Exclude<LandType, 'rainbow'>)}
          >
            <TabsList className="flex-wrap">
              {PLAYABLE_LAND_TYPES.map((lt) => (
                <TabsTrigger key={lt} value={lt}>
                  {LAND_META[lt].shortLabel}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {landArts.map((art) => {
              const isSelected =
                openLandSlot !== null && currentLandIds?.[openLandSlot] === art.id;
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => {
                    if (openLandSlot !== null) {
                      onSelectLand(openLandSlot, effectiveLandTab, art.id);
                    }
                    onCloseLandPicker();
                  }}
                  className={`flex flex-col gap-1.5 rounded-lg border p-1.5 text-center cursor-pointer ${
                    isSelected
                      ? 'border-cw-primary bg-cw-surface-elevated'
                      : 'border-cw-border bg-cw-surface-input hover:border-cw-border-strong'
                  }`}
                >
                  <CardImage
                    src={art.image}
                    alt={art.name}
                    quality="thumb"
                    className="w-full aspect-[16/10] rounded-sm"
                  />
                  <span className="text-xs font-bold text-cw-text truncate">{art.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </Dialog>

      {/* Smart Fill dialog */}
      <Dialog
        open={smartFillOpen}
        onOpenChange={(open) => {
          if (!open) onCloseSmartFill();
        }}
        title="Умная сборка колоды"
        className="w-[min(94vw,440px)]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={onCloseSmartFill} disabled={smartFillBusy}>
              Отмена
            </Button>
            <Button variant="primary" size="sm" onClick={onConfirmSmartFill} disabled={smartFillBusy}>
              {smartFillBusy ? 'Сборка...' : 'Собрать'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm text-cw-text-secondary">
          <p className="m-0">
            Автоматически подберёт синергичную колоду на 40 карт под выбранного героя.
          </p>
          {selectedSetsCount > 0 && (
            <p className="m-0 rounded-md border border-cw-border bg-cw-surface-input px-2.5 py-1.5 text-xs font-semibold text-cw-text-secondary">
              Активен фильтр «По наборам» ({selectedSetsCount} из {ALL_SET_FILTER_IDS.length}) — будут использоваться только карты и суммарные лимиты копий выбранных наборов.
            </p>
          )}
          <label className="flex items-center justify-between gap-2 text-xs font-bold text-cw-text cursor-pointer">
            <span>Не менять текущие 4 земли</span>
            <Switch checked={smartFillLockLands} onCheckedChange={onToggleSmartFillLock} />
          </label>
        </div>
      </Dialog>

      {/* Clear confirm */}
      <Dialog
        open={confirmClearOpen}
        onOpenChange={(open) => {
          if (!open) onCloseClear();
        }}
        title="Очистить колоду?"
        className="w-[min(92vw,380px)]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={onCloseClear}>
              Отмена
            </Button>
            <Button variant="danger" size="sm" onClick={onConfirmClear}>
              Очистить
            </Button>
          </>
        }
      >
        <p className="text-sm text-cw-text-secondary m-0">
          Все карты будут удалены из черновика колоды.
        </p>
      </Dialog>

      {/* Unsaved leave confirm */}
      <Dialog
        open={confirmLeaveOpen}
        onOpenChange={(open) => {
          if (!open) onCloseLeave();
        }}
        title="Несохранённые изменения"
        className="w-[min(92vw,420px)]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={onConfirmLeave}>
              Выйти без сохранения
            </Button>
            <Button variant="primary" size="sm" onClick={onSaveAndLeave}>
              Сохранить и выйти
            </Button>
          </>
        }
      >
        <p className="text-sm text-cw-text-secondary m-0">
          В колоде есть несохранённые изменения. Сохранить их перед выходом?
        </p>
      </Dialog>
    </>
  );
}
