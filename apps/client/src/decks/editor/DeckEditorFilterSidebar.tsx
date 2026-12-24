import { CONFIG } from '@card-wars/protocol';
import { FIVE_SETS_CARD_POOL, type HeroData, type LandType } from '@card-wars/content';
import { isPlayableLandType } from '../../decks';
import { LAND_META } from '../landImages';
import {
  IconArrowLeft,
  IconCheck,
  IconLandscapeDot,
  IconSearch,
  IconShield,
  IconSliders,
  IconStar,
  IconSwap,
  IconSword,
} from '../../components/Icons';
import { BASE_TYPES, LAND_FILTER_BUTTONS, type CostFilter, type SortBy } from './types';
import type { DeckEditorFiltersState } from './useDeckEditorFilters';

export function LandDots({ lands }: { lands: readonly LandType[] }) {
  return (
    <span className="cw-lands-dots" aria-hidden="true">
      {Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => {
        const rawLand = lands[i];
        const landType: Exclude<LandType, 'rainbow'> =
          rawLand && isPlayableLandType(rawLand) ? rawLand : 'blue';
        return (
          <span
            key={i}
            className={`cw-land-dot cw-land-dot--${landType}`}
            title={LAND_META[landType].label}
          />
        );
      })}
    </span>
  );
}

export function HeroSplitCard({
  hero,
  compactMobile,
  onClick,
}: {
  hero: HeroData | undefined;
  compactMobile: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`cw-hero-split cw-paper-box ${compactMobile ? 'cw-hero-split--mobile' : ''}`}
      onClick={onClick}
      title={`Сменить героя (сейчас: ${hero?.name ?? 'Герой'})`}
      aria-label={`Сменить героя: ${hero?.name ?? 'Герой'}`}
    >
      <span className="cw-hero-thumb">
        {hero?.image ? (
          <img className="cw-hero-thumb-img" src={hero.image} alt="" decoding="async" draggable={false} fetchPriority="high" />
        ) : (
          <span className="cw-hero-thumb-fallback">{hero?.name ?? 'Герой'}</span>
        )}
      </span>
      <span className="cw-hero-split-info">
        <span className="cw-hero-split-head">
          <strong className="cw-hero-split-name">{hero?.name ?? 'Герой'}</strong>
          <span className="cw-hero-swap-cue" aria-hidden="true">
            <IconSwap size={13} />
          </span>
        </span>
        {hero?.text && (
          <span
            className={`cw-hero-split-text ${compactMobile ? 'cw-hero-split-text--full' : ''}`}
            title={hero.text}
          >
            {hero.text}
          </span>
        )}
      </span>
    </button>
  );
}

export function DeckEditorFilterFields({
  filters,
  lands,
  includeSearch,
  idPrefix = 'desktop',
}: {
  filters: DeckEditorFiltersState;
  lands: readonly LandType[];
  includeSearch: boolean;
  idPrefix?: string;
}) {
  return (
    <div className="cw-filters-box">
      {includeSearch && (
        <div className="cw-search-wrap">
          <IconSearch size={15} className="cw-search-icon" />
          <input
            id={`${idPrefix}-card-search`}
            name="cardSearch"
            type="search"
            className="cw-control cw-search-input"
            placeholder="Поиск карты…"
            style={{ fontSize: '16px', borderRadius: '10px' }}
            value={filters.search}
            onChange={(e) => filters.setSearch(e.target.value)}
            aria-label="Поиск карты"
          />
        </div>
      )}

      <div className="cw-filter-selects-row">
        <label className="cw-filter-field">
          <span>Сортировка</span>
          <select
            id={`${idPrefix}-sort-by`}
            name="sortBy"
            className="cw-control"
            style={{ borderRadius: '10px' }}
            value={filters.sortBy}
            onChange={(e) => filters.setSortBy(e.target.value as SortBy)}
          >
            <option value="default">По умолчанию</option>
            <option value="cost">По стоимости</option>
            <option value="name">По алфавиту</option>
            <option value="type">По типу</option>
            <option value="attack">По атаке (убыв.)</option>
            <option value="defense">По защите (убыв.)</option>
          </select>
        </label>

        <label className="cw-filter-field">
          <span>Стоимость</span>
          <select
            id={`${idPrefix}-cost-filter`}
            name="costFilter"
            className="cw-control"
            style={{ borderRadius: '10px' }}
            value={filters.costFilter}
            onChange={(e) => filters.setCostFilter(e.target.value as CostFilter)}
          >
            <option value="all">Любая</option>
            <option value="0">0 действий</option>
            <option value="1">1 действие</option>
            <option value="2">2 действия</option>
            <option value="3+">3+ действий</option>
          </select>
        </label>
      </div>

      <div className="cw-land-filter" role="group" aria-label="Фильтры по землям">
        <div className="cw-land-filter-head">
          <span className="cw-land-filter-title">Земли</span>
          <button
            type="button"
            className={`cw-filter-chip cw-my-lands-chip ${filters.onlyMyLands ? 'is-active is-on' : ''}`}
            aria-pressed={filters.onlyMyLands}
            onClick={() => filters.setOnlyMyLands((v) => !v)}
            title="Показывать только карты, подходящие под 4 земли колоды + радугу"
          >
            {filters.onlyMyLands && <IconCheck size={12} />}
            <span>Мои земли</span>
            <LandDots lands={lands} />
          </button>
        </div>
        <div className="cw-filter-chips-grid">
          {LAND_FILTER_BUTTONS.map(({ type, label, color }) => {
            const active = filters.selectedLands.includes(type);
            return (
              <button
                key={type}
                type="button"
                className={`cw-filter-chip ${active ? 'is-active is-on' : ''}`}
                aria-pressed={active}
                onClick={() => filters.toggleLandFilter(type)}
                title={label}
              >
                <IconLandscapeDot color={color} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cw-stat-filters" role="group" aria-label="Фильтры существ по характеристикам">
        <div className="cw-stat-row">
          <span className="cw-stat-label" title="Атака существ"><IconSword size={14} /></span>
          <div className="cw-stat-chip-group" role="group" aria-label="Атака">
            {(['all', '0-2', '3-4', '5+'] as const).map((range) => (
              <button
                key={range}
                type="button"
                className={`cw-stat-chip ${filters.atkFilter === range ? 'is-active is-on' : ''}`}
                onClick={() => filters.setAtkFilter(range)}
                aria-pressed={filters.atkFilter === range}
              >
                {range === 'all' ? 'Все' : range}
              </button>
            ))}
          </div>
        </div>

        <div className="cw-stat-row">
          <span className="cw-stat-label" title="Защита существ"><IconShield size={14} /></span>
          <div className="cw-stat-chip-group" role="group" aria-label="Защита">
            {(['all', '1-3', '4-6', '7+'] as const).map((range) => (
              <button
                key={range}
                type="button"
                className={`cw-stat-chip ${filters.defFilter === range ? 'is-active is-on' : ''}`}
                onClick={() => filters.setDefFilter(range)}
                aria-pressed={filters.defFilter === range}
              >
                {range === 'all' ? 'Все' : range}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cw-filter-stack" role="group" aria-label="Фильтры по типу и свойствам">
        {BASE_TYPES.map((t) => {
          const active = filters.selectedTypes.includes(t.value);
          return (
            <button
              key={t.value}
              type="button"
              className={`cw-pill ${active ? 'is-on' : ''}`}
              aria-pressed={active}
              onClick={() => filters.toggleType(t.value)}
            >
              {t.label}
            </button>
          );
        })}

        <button
          type="button"
          className={`cw-pill ${filters.favoritesOnly ? 'is-on' : ''}`}
          aria-pressed={filters.favoritesOnly}
          onClick={() => filters.setFavoritesOnly((v) => !v)}
        >
          <IconStar size={14} /> Избранные
        </button>

        <button
          type="button"
          className={`cw-pill ${filters.floopOnly ? 'is-on' : ''}`}
          aria-pressed={filters.floopOnly}
          onClick={() => filters.setFloopOnly((v) => !v)}
        >
          С флюпом
        </button>

        <button
          type="button"
          className={`cw-pill ${filters.showCompanions ? 'is-on' : ''}`}
          aria-pressed={filters.showCompanions}
          onClick={() => filters.setShowCompanions((v) => !v)}
        >
          Парные (2×2)
        </button>
      </div>

      <div className="cw-five-sets-box" role="group" aria-label="Фильтр 5 классических наборов">
        <button
          type="button"
          className={`cw-filter-chip cw-five-sets-toggle ${filters.fiveSetsOnly ? 'is-active is-on' : ''}`}
          aria-pressed={filters.fiveSetsOnly}
          onClick={() => filters.setFiveSetsOnly((v) => !v)}
          title="Показать только карты из 5 классических наборов с ограничением копий по составу коробок"
        >
          {filters.fiveSetsOnly && <IconCheck size={12} />}
          <span>5 наборов (лимит копий)</span>
        </button>

        {filters.fiveSetsOnly && (
          <>
            <select
              id={`${idPrefix}-five-sets`}
              name="fiveSetsBox"
              className="cw-control cw-five-sets-select"
              aria-label="Выбор набора"
              value={filters.fiveSetsBoxId}
              onChange={(e) => filters.setFiveSetsBoxId(e.target.value)}
            >
              <option value="all">Все 5 наборов ({FIVE_SETS_CARD_POOL.size} карт · 400 шт.)</option>
              {filters.fiveSetsList.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name} (80 шт.)
                </option>
              ))}
            </select>
            <p className="cw-five-sets-hint">
              Копии ограничены наличием в выбранных наборах (макс. {CONFIG.copyLimit} по правилам)
            </p>
          </>
        )}
      </div>

      <div className="cw-filter-footer">
        <span className="cw-filter-count">Найдено: {filters.filtered.length}</span>
        {filters.hasActiveFilters && (
          <button type="button" className="cw-reset-btn cw-btn-3d btn-paper btn-sm" onClick={filters.resetFilters}>
            Сбросить
          </button>
        )}
      </div>
    </div>
  );
}

export function DeckEditorFilterSidebar({
  hero,
  lands,
  filters,
  isShortLandscape,
  onClose,
  onOpenHeroPicker,
  onOpenFiltersModal,
}: {
  hero: HeroData | undefined;
  lands: readonly LandType[];
  filters: DeckEditorFiltersState;
  isShortLandscape: boolean;
  onClose: () => void;
  onOpenHeroPicker: () => void;
  onOpenFiltersModal: () => void;
}) {
  return (
    <aside className="cw-editor-col cw-editor-left ui-card cw-felt-box cw-three-col-only">
      <div className="cw-left-desktop-head">
        <button
          type="button"
          className="cw-btn-3d btn-dark btn-sm cw-left-back-btn"
          onClick={onClose}
          title="Назад к списку колод"
        >
          <IconArrowLeft size={15} /> <span>Назад</span>
        </button>
      </div>

      <div className="cw-hero-box">
        <HeroSplitCard hero={hero} compactMobile={false} onClick={onOpenHeroPicker} />
      </div>

      {isShortLandscape ? (
        <div className="cw-left-compact-filters">
          <div className="cw-search-wrap">
            <IconSearch size={14} className="cw-search-icon" />
            <input
              id="editor-compact-search"
              name="compactCardSearch"
              type="search"
              className="cw-control cw-search-input"
              placeholder="Поиск…"
              style={{ fontSize: '16px', borderRadius: '10px' }}
              value={filters.search}
              onChange={(e) => filters.setSearch(e.target.value)}
              aria-label="Поиск карты"
            />
          </div>

          <button
            type="button"
            className={`cw-btn-3d ${filters.activeFilterCount > 0 ? 'btn-green' : 'btn-dark'} btn-sm cw-left-filter-btn`}
            onClick={onOpenFiltersModal}
          >
            <IconSliders size={14} />
            <span>Фильтры{filters.activeFilterCount > 0 ? ` (${filters.activeFilterCount})` : ''}</span>
          </button>

          <button
            type="button"
            className={`cw-filter-chip cw-my-lands-chip ${filters.onlyMyLands ? 'is-active is-on' : ''}`}
            aria-pressed={filters.onlyMyLands}
            onClick={() => filters.setOnlyMyLands((v) => !v)}
            title="Показывать только карты под 4 земли колоды"
          >
            {filters.onlyMyLands && <IconCheck size={12} />}
            <span>Мои земли</span>
            <LandDots lands={lands} />
          </button>
        </div>
      ) : (
        <DeckEditorFilterFields filters={filters} lands={lands} includeSearch />
      )}
    </aside>
  );
}
