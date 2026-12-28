import { ArrowLeft, RotateCcw, Search, Star } from 'lucide-react';
import type { CardData, HeroData, LandType } from '@card-wars/content';

type CardType = CardData['type'];
import { LAND_META } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import { Button, Input, Panel, Switch } from '../../shared/ui';

export type SortKey = 'cost' | 'attack' | 'defense' | 'name';
export type CostFilterKey = 'all' | '0' | '1' | '2' | '3+';

const FILTER_LANDS: LandType[] = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava', 'rainbow'];
const CARD_TYPES: Array<{ id: 'all' | CardType; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'creature', label: 'Существа' },
  { id: 'building', label: 'Строения' },
  { id: 'spell', label: 'Заклинания' },
];
const COST_OPTIONS: Array<{ id: CostFilterKey; label: string }> = [
  { id: 'all', label: 'Любая' },
  { id: '0', label: '0' },
  { id: '1', label: '1' },
  { id: '2', label: '2' },
  { id: '3+', label: '3+' },
];

export interface DeckEditorFiltersProps {
  hero: HeroData;
  search: string;
  onlyMyLands: boolean;
  onlyFiveSets: boolean;
  landFilter: LandType | 'all';
  typeFilter: 'all' | CardType;
  costFilter: CostFilterKey;
  onlyFavorites: boolean;
  sortBy: SortKey;
  onBack?: () => void;
  onOpenHeroPicker: () => void;
  onInspectHero?: (heroId: string) => void;
  onSearchChange: (v: string) => void;
  onOnlyMyLandsChange: (v: boolean) => void;
  onOnlyFiveSetsChange: (v: boolean) => void;
  onLandFilterChange: (v: LandType | 'all') => void;
  onTypeFilterChange: (v: 'all' | CardType) => void;
  onCostFilterChange: (v: CostFilterKey) => void;
  onOnlyFavoritesChange: (v: boolean) => void;
  onSortChange: (v: SortKey) => void;
  onReset: () => void;
}

export function DeckEditorFilters({
  hero,
  search,
  onlyMyLands,
  onlyFiveSets,
  landFilter,
  typeFilter,
  costFilter,
  onlyFavorites,
  sortBy,
  onBack,
  onOpenHeroPicker,
  onInspectHero,
  onSearchChange,
  onOnlyMyLandsChange,
  onOnlyFiveSetsChange,
  onLandFilterChange,
  onTypeFilterChange,
  onCostFilterChange,
  onOnlyFavoritesChange,
  onSortChange,
  onReset,
}: DeckEditorFiltersProps) {
  return (
    <Panel padding="sm" className="cw-editor-panel flex flex-col gap-2 lg:gap-3 h-full min-h-0 overflow-hidden">
      {onBack && (
        <div className="shrink-0">
          <Button variant="secondary" size="sm" onClick={onBack} className="cw-compact-btn">
            <ArrowLeft className="h-3.5 w-3.5 lg:h-4 lg:w-4" aria-hidden="true" />
            Назад
          </Button>
        </div>
      )}

      {/* Hero selector button */}
      <button
        type="button"
        onClick={onOpenHeroPicker}
        onContextMenu={(e) => {
          if (!onInspectHero) return;
          e.preventDefault();
          onInspectHero(hero.id);
        }}
        title="Нажмите чтобы сменить героя (ПКМ — увеличить)"
        className="flex items-center gap-2 rounded-lg border border-cw-border bg-cw-surface-input p-1 lg:p-1.5 text-left shrink-0 cursor-pointer hover:border-cw-focus transition-colors min-w-0"
      >
        <CardImage
          src={hero.image}
          alt={hero.name}
          quality="thumb"
          priority
          className="h-9 w-7 lg:h-16 lg:w-12 shrink-0 rounded-sm border border-cw-border"
        />
        <div className="min-w-0 flex-1">
          <div className="cw-short-hide text-[10px] lg:text-[11px] font-bold text-cw-text-muted truncate">Герой (сменить)</div>
          <div className="font-display text-xs lg:text-sm font-bold text-cw-text truncate">{hero.name}</div>
          {hero.ability?.text && (
            <p className="cw-short-hide m-0 mt-0.5 text-[11px] leading-snug text-cw-text-secondary line-clamp-2">
              {hero.ability.text}
            </p>
          )}
        </div>
      </button>

      <div className="cw-scroll flex-1 min-h-0 flex flex-col gap-2 lg:gap-3 pr-0.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-cw-text-muted" aria-hidden="true" />
          <Input
            compact
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Поиск..."
            aria-label="Поиск карты"
            className="cw-compact-input pl-8"
          />
        </div>

        <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
          <span className="truncate">Мои земли</span>
          <Switch checked={onlyMyLands} onCheckedChange={onOnlyMyLandsChange} />
        </label>

        <label
          className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0"
          title="Только карты и суммарные лимиты копий по деклистам 5 физических наборов"
        >
          <span className="truncate">5 наборов</span>
          <Switch checked={onlyFiveSets} onCheckedChange={onOnlyFiveSetsChange} />
        </label>

        <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
          <span className="inline-flex items-center gap-1 min-w-0">
            <Star className="h-3.5 w-3.5 shrink-0 text-cw-warning" aria-hidden="true" />
            <span className="truncate">Избранные</span>
          </span>
          <Switch checked={onlyFavorites} onCheckedChange={onOnlyFavoritesChange} />
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-cw-text-muted">Земля</span>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => onLandFilterChange('all')}
              className={`rounded-sm px-2 py-1 text-xs font-bold cursor-pointer ${
                landFilter === 'all'
                  ? 'bg-cw-primary text-cw-on-primary'
                  : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
              }`}
            >
              Все
            </button>
            {FILTER_LANDS.map((lt) => (
              <button
                key={lt}
                type="button"
                onClick={() => onLandFilterChange(landFilter === lt ? 'all' : lt)}
                className={`rounded-sm px-2 py-1 text-xs font-bold cursor-pointer ${
                  landFilter === lt
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                {LAND_META[lt].shortLabel}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-cw-text-muted">Тип карты</span>
          <div className="grid grid-cols-2 gap-1">
            {CARD_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onTypeFilterChange(t.id)}
                className={`rounded-sm px-2 py-1.5 text-xs font-bold cursor-pointer ${
                  typeFilter === t.id
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-cw-text-muted">Стоимость</span>
          <div className="flex flex-wrap gap-1">
            {COST_OPTIONS.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onCostFilterChange(c.id)}
                className={`rounded-sm px-2.5 py-1 text-xs font-bold cursor-pointer cw-tabular ${
                  costFilter === c.id
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-cw-text-muted">Сортировка</span>
          <select
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as SortKey)}
            className="h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2.5 text-xs font-bold text-cw-text"
          >
            <option value="cost">По цене</option>
            <option value="attack">По атаке</option>
            <option value="defense">По защите</option>
            <option value="name">По имени</option>
          </select>
        </label>
      </div>

      <Button variant="ghost" size="sm" onClick={onReset} className="cw-compact-btn shrink-0">
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        Сбросить
      </Button>
    </Panel>
  );
}
