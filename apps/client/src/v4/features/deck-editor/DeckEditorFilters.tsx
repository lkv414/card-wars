import { ArrowLeft, Check, Layers, RotateCcw, Search, Star, Users, Zap } from 'lucide-react';
import { ALL_SET_FILTER_IDS, FIVE_SETS_IDS, LAND_TYPES, OFFICIAL_SETS, OTHER_CARDS_SET_ID, type HeroData, type LandType } from '@card-wars/content';
import { LAND_META } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import { Button, Input, Panel, Switch } from '../../shared/ui';
import type {
  AtkFilterKey,
  BaseCardType,
  CostFilterKey,
  DefFilterKey,
  MechanicFilterKey,
  SortKey,
} from './deckEditorFiltersLogic';

const CARD_TYPES: Array<{ id: BaseCardType; label: string }> = [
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

const ATK_OPTIONS: Array<{ id: AtkFilterKey; label: string }> = [
  { id: 'all', label: 'Любая' },
  { id: '0-2', label: '0–2' },
  { id: '3-4', label: '3–4' },
  { id: '5+', label: '5+' },
];

const DEF_OPTIONS: Array<{ id: DefFilterKey; label: string }> = [
  { id: 'all', label: 'Любая' },
  { id: '1-3', label: '1–3' },
  { id: '4-6', label: '4–6' },
  { id: '7+', label: '7+' },
];

const MECHANIC_OPTIONS: Array<{ id: MechanicFilterKey; label: string }> = [
  { id: 'all', label: 'Любая механика' },
  { id: 'floop', label: 'Флюп (активная)' },
  { id: 'enters', label: 'При выходе' },
  { id: 'passive', label: 'Пассивная / Аура' },
  { id: 'death', label: 'При гибели / уходе' },
  { id: 'draw', label: 'Добор карт' },
  { id: 'ice', label: 'Мороз / Лёд' },
  { id: 'shield', label: 'Щит' },
  { id: 'burn', label: 'Ожог' },
  { id: 'rumble', label: 'Потасовка' },
  { id: 'absorb', label: 'Поглощение' },
];

const SORT_OPTIONS: Array<{ id: SortKey; label: string }> = [
  { id: 'default', label: 'По умолчанию (земля → цена)' },
  { id: 'cost', label: 'По стоимости' },
  { id: 'name', label: 'По алфавиту' },
  { id: 'type', label: 'По типу' },
  { id: 'attack', label: 'По атаке (убыв.)' },
  { id: 'defense', label: 'По защите (убыв.)' },
];

export interface DeckEditorFiltersProps {
  hero: HeroData;
  search: string;
  onlyMyLands: boolean;
  setsFilterOpen: boolean;
  selectedSets: readonly string[];
  selectedLands: readonly LandType[];
  selectedTypes: readonly BaseCardType[];
  costFilter: CostFilterKey;
  atkFilter: AtkFilterKey;
  defFilter: DefFilterKey;
  floopOnly: boolean;
  showCompanions: boolean;
  onlyInDeck: boolean;
  onlyFavorites: boolean;
  mechanicFilter: MechanicFilterKey;
  sortBy: SortKey;
  activeFilterCount: number;
  onBack?: () => void;
  onOpenHeroPicker: () => void;
  onInspectHero?: (heroId: string) => void;
  onSearchChange: (v: string) => void;
  onOnlyMyLandsChange: (v: boolean) => void;
  onSetsFilterOpenChange: (open: boolean) => void;
  onToggleSet: (setId: string) => void;
  onSelectSets: (setIds: readonly string[]) => void;
  onToggleLand: (lt: LandType) => void;
  onClearLands: () => void;
  onToggleType: (t: BaseCardType) => void;
  onClearTypes: () => void;
  onCostFilterChange: (v: CostFilterKey) => void;
  onAtkFilterChange: (v: AtkFilterKey) => void;
  onDefFilterChange: (v: DefFilterKey) => void;
  onFloopOnlyChange: (v: boolean) => void;
  onShowCompanionsChange: (v: boolean) => void;
  onOnlyInDeckChange: (v: boolean) => void;
  onOnlyFavoritesChange: (v: boolean) => void;
  onMechanicFilterChange: (v: MechanicFilterKey) => void;
  onSortChange: (v: SortKey) => void;
  onReset: () => void;
}

export function DeckEditorFilters({
  hero,
  search,
  onlyMyLands,
  setsFilterOpen,
  selectedSets,
  selectedLands,
  selectedTypes,
  costFilter,
  atkFilter,
  defFilter,
  floopOnly,
  showCompanions,
  onlyInDeck,
  onlyFavorites,
  mechanicFilter,
  sortBy,
  activeFilterCount,
  onBack,
  onOpenHeroPicker,
  onInspectHero,
  onSearchChange,
  onOnlyMyLandsChange,
  onSetsFilterOpenChange,
  onToggleSet,
  onSelectSets,
  onToggleLand,
  onClearLands,
  onToggleType,
  onClearTypes,
  onCostFilterChange,
  onAtkFilterChange,
  onDefFilterChange,
  onFloopOnlyChange,
  onShowCompanionsChange,
  onOnlyInDeckChange,
  onOnlyFavoritesChange,
  onMechanicFilterChange,
  onSortChange,
  onReset,
}: DeckEditorFiltersProps) {
  return (
    <Panel padding="sm" className="cw-editor-panel flex flex-col gap-2 lg:gap-2.5 h-full min-h-0 overflow-hidden">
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

      <div className="cw-scroll flex-1 min-h-0 flex flex-col gap-2 lg:gap-2.5 pr-0.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-cw-text-muted" aria-hidden="true" />
          <Input
            compact
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Поиск карты или эффекта..."
            aria-label="Поиск карты"
            className="cw-compact-input pl-8"
          />
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Сортировка</span>
          <select
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as SortKey)}
            aria-label="Сортировка"
            className="h-8 lg:h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2 text-[11px] lg:text-xs font-bold text-cw-text"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-col gap-1.5">
          <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
            <span className="truncate">Мои земли</span>
            <Switch checked={onlyMyLands} onCheckedChange={onOnlyMyLandsChange} />
          </label>

          <label
            className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0"
            title="Фильтр по физическим наборам: выберите нужные коробки, количество копий карт просуммируется по их деклистам"
          >
            <span className="truncate cw-tabular">
              {selectedSets.length > 0
                ? `По наборам (${selectedSets.length}/${ALL_SET_FILTER_IDS.length})`
                : 'По наборам'}
            </span>
            <Switch checked={setsFilterOpen} onCheckedChange={onSetsFilterOpenChange} />
          </label>

          {setsFilterOpen && (
            <div className="rounded-md border border-cw-border bg-cw-surface-input/60 p-1.5 flex flex-col gap-1.5">
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => onSelectSets(ALL_SET_FILTER_IDS)}
                  className="rounded-sm bg-cw-surface-elevated border border-cw-border px-1.5 py-0.5 text-[10px] font-bold text-cw-text-secondary hover:text-cw-text cursor-pointer"
                >
                  Выбрать все
                </button>
                <button
                  type="button"
                  onClick={() => onSelectSets(FIVE_SETS_IDS)}
                  className="rounded-sm bg-cw-surface-elevated border border-cw-border px-1.5 py-0.5 text-[10px] font-bold text-cw-text-secondary hover:text-cw-text cursor-pointer"
                >
                  5 базовых
                </button>
                <button
                  type="button"
                  disabled={selectedSets.length === 0}
                  onClick={() => onSelectSets([])}
                  className="rounded-sm bg-cw-surface-elevated border border-cw-border px-1.5 py-0.5 text-[10px] font-bold text-cw-text-secondary hover:text-cw-text disabled:opacity-40 cursor-pointer"
                >
                  Снять
                </button>
              </div>

              <div className="flex flex-col gap-1">
                {OFFICIAL_SETS.map((set) => {
                  const active = selectedSets.includes(set.id);
                  return (
                    <button
                      key={set.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleSet(set.id)}
                      className={`flex items-start gap-1.5 rounded-sm border px-1.5 py-1 text-left text-[11px] leading-tight font-semibold cursor-pointer transition-colors ${
                        active
                          ? 'border-cw-primary bg-cw-primary/15 text-cw-text'
                          : 'border-cw-border/60 bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                          active
                            ? 'border-cw-primary bg-cw-primary text-cw-on-primary'
                            : 'border-cw-border bg-cw-surface'
                        }`}
                      >
                        {active && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                      </span>
                      <span className="min-w-0 flex-1 break-words">{set.name}</span>
                    </button>
                  );
                })}
                {(() => {
                  const active = selectedSets.includes(OTHER_CARDS_SET_ID);
                  return (
                    <button
                      key={OTHER_CARDS_SET_ID}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleSet(OTHER_CARDS_SET_ID)}
                      className={`flex items-start gap-1.5 rounded-sm border px-1.5 py-1 text-left text-[11px] leading-tight font-semibold cursor-pointer transition-colors ${
                        active
                          ? 'border-cw-primary bg-cw-primary/15 text-cw-text'
                          : 'border-cw-border/60 bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                          active
                            ? 'border-cw-primary bg-cw-primary text-cw-on-primary'
                            : 'border-cw-border bg-cw-surface'
                        }`}
                      >
                        {active && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                      </span>
                      <span className="min-w-0 flex-1 break-words">Прочие карты (бустеры, промо, дополнения)</span>
                    </button>
                  );
                })()}
              </div>

              {selectedSets.length === 0 && (
                <p className="m-0 text-[10px] leading-snug text-cw-text-muted">
                  Выберите нужные наборы — копии карт из них просуммируются.
                </p>
              )}
            </div>
          )}

          <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
            <span className="inline-flex items-center gap-1 min-w-0">
              <Zap className="h-3.5 w-3.5 shrink-0 text-cw-accent" aria-hidden="true" />
              <span className="truncate">С флюпом</span>
            </span>
            <Switch checked={floopOnly} onCheckedChange={onFloopOnlyChange} />
          </label>

          <label
            className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0"
            title="Показать партнёрские карты (компаньоны для режима 2×2)"
          >
            <span className="inline-flex items-center gap-1 min-w-0">
              <Users className="h-3.5 w-3.5 shrink-0 text-cw-primary" aria-hidden="true" />
              <span className="truncate">Партнёрские (2×2)</span>
            </span>
            <Switch checked={showCompanions} onCheckedChange={onShowCompanionsChange} />
          </label>

          <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
            <span className="inline-flex items-center gap-1 min-w-0">
              <Layers className="h-3.5 w-3.5 shrink-0 text-cw-text-muted" aria-hidden="true" />
              <span className="truncate">В колоде</span>
            </span>
            <Switch checked={onlyInDeck} onCheckedChange={onOnlyInDeckChange} />
          </label>

          <label className="flex items-center justify-between gap-1.5 text-[11px] lg:text-xs font-bold text-cw-text-secondary cursor-pointer min-w-0">
            <span className="inline-flex items-center gap-1 min-w-0">
              <Star className="h-3.5 w-3.5 shrink-0 text-cw-warning" aria-hidden="true" />
              <span className="truncate">Избранные</span>
            </span>
            <Switch checked={onlyFavorites} onCheckedChange={onOnlyFavoritesChange} />
          </label>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Земля</span>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              aria-pressed={selectedLands.length === 0}
              onClick={onClearLands}
              className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer ${
                selectedLands.length === 0
                  ? 'bg-cw-primary text-cw-on-primary'
                  : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
              }`}
            >
              Все
            </button>
            {LAND_TYPES.map((lt) => {
              const active = selectedLands.includes(lt);
              return (
                <button
                  key={lt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleLand(lt)}
                  className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer ${
                    active
                      ? 'bg-cw-primary text-cw-on-primary'
                      : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                  }`}
                >
                  {LAND_META[lt].shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Тип карты</span>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              aria-pressed={selectedTypes.length === 0}
              onClick={onClearTypes}
              className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer ${
                selectedTypes.length === 0
                  ? 'bg-cw-primary text-cw-on-primary'
                  : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
              }`}
            >
              Все
            </button>
            {CARD_TYPES.map((t) => {
              const active = selectedTypes.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleType(t.id)}
                  className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer ${
                    active
                      ? 'bg-cw-primary text-cw-on-primary'
                      : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Стоимость</span>
          <div className="flex flex-wrap gap-1">
            {COST_OPTIONS.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={costFilter === c.id}
                onClick={() => onCostFilterChange(c.id)}
                className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer cw-tabular ${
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

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Атака</span>
          <div className="flex flex-wrap gap-1">
            {ATK_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={atkFilter === opt.id}
                onClick={() => onAtkFilterChange(opt.id)}
                className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer cw-tabular ${
                  atkFilter === opt.id
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Защита</span>
          <div className="flex flex-wrap gap-1">
            {DEF_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={defFilter === opt.id}
                onClick={() => onDefFilterChange(opt.id)}
                className={`rounded-sm px-2 py-1 text-[11px] font-bold cursor-pointer cw-tabular ${
                  defFilter === opt.id
                    ? 'bg-cw-primary text-cw-on-primary'
                    : 'bg-cw-surface-input text-cw-text-secondary hover:text-cw-text'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-bold text-cw-text-muted">Механика / Эффект</span>
          <select
            value={mechanicFilter}
            onChange={(e) => onMechanicFilterChange(e.target.value as MechanicFilterKey)}
            aria-label="Механика"
            className="h-8 lg:h-9 rounded-sm border border-cw-border bg-cw-surface-input px-2 text-[11px] lg:text-xs font-bold text-cw-text"
          >
            {MECHANIC_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <Button variant="ghost" size="sm" onClick={onReset} className="cw-compact-btn shrink-0">
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        {activeFilterCount > 0 ? `Сбросить (${activeFilterCount})` : 'Сбросить'}
      </Button>
    </Panel>
  );
}
