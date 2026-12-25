import { useMemo, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import { PLAYABLE_LAND_TYPES, heroes, type CardData, type LandType } from '@card-wars/content';
import type { SavedDeck } from '../../decks';
import { LAND_META, getLandArts } from '../landImages';
import { soundEngine } from '../../sound/SoundEngine';
import { CwDialog } from '../../components/CwDialog';
import { IconCheck, IconDice, IconStar } from '../../components/Icons';
import { TYPE_LABELS } from './types';
import { DeckEditorFilterFields } from './DeckEditorFilterSidebar';
import type { DeckEditorFiltersState } from './useDeckEditorFilters';

export function DeckEditorDialogs({
  draft,
  isDeckValid,
  isCoarsePointer,
  filters,
  counts,
  filtersModalOpen,
  onCloseFiltersModal,
  inspectedCard,
  onCloseInspect,
  heroPickerOpen,
  onCloseHeroPicker,
  onSelectHero,
  openLandSlot,
  activeLandTab,
  onChangeLandTab,
  onCloseLandPicker,
  onSelectLandArt,
  onSwapLands,
  onChangeOpenLandSlot,
  confirmLeave,
  onCloseConfirmLeave,
  onLeaveWithoutSaving,
  onSave,
  confirmClear,
  onCloseConfirmClear,
  onConfirmClear,
  smartFillOpen,
  smartFillLock,
  smartFillBusy,
  onToggleSmartFillLock,
  onCloseSmartFill,
  onConfirmSmartFill,
  onAddCard,
  onRemoveLastCopy,
}: {
  draft: SavedDeck;
  isDeckValid: boolean;
  isCoarsePointer: boolean;
  filters: DeckEditorFiltersState;
  counts: ReadonlyMap<string, number>;
  filtersModalOpen: boolean;
  onCloseFiltersModal: () => void;
  inspectedCard: CardData | null;
  onCloseInspect: () => void;
  heroPickerOpen: boolean;
  onCloseHeroPicker: () => void;
  onSelectHero: (heroId: string) => void;
  openLandSlot: number | null;
  activeLandTab: Exclude<LandType, 'rainbow'>;
  onChangeLandTab: (tab: Exclude<LandType, 'rainbow'>) => void;
  onCloseLandPicker: () => void;
  onSelectLandArt: (slot: number, type: Exclude<LandType, 'rainbow'>, artId: string) => void;
  onSwapLands: (from: number, to: number) => void;
  onChangeOpenLandSlot: (slot: number) => void;
  confirmLeave: boolean;
  onCloseConfirmLeave: () => void;
  onLeaveWithoutSaving: () => void;
  onSave: () => void;
  confirmClear: boolean;
  onCloseConfirmClear: () => void;
  onConfirmClear: () => void;
  smartFillOpen: boolean;
  smartFillLock: boolean;
  smartFillBusy: boolean;
  onToggleSmartFillLock: (locked: boolean) => void;
  onCloseSmartFill: () => void;
  onConfirmSmartFill: () => void;
  onAddCard: (card: CardData) => void;
  onRemoveLastCopy: (cardId: string) => void;
}) {
  const [heroSearch, setHeroSearch] = useState('');
  const filteredHeroes = useMemo(() => {
    const q = heroSearch.trim().toLowerCase();
    if (!q) return heroes;
    return heroes.filter((item) => `${item.name} ${item.text ?? ''}`.toLowerCase().includes(q));
  }, [heroSearch]);

  const landArtsForTab = useMemo(() => getLandArts(activeLandTab), [activeLandTab]);

  const inspectedCount = inspectedCard ? (counts.get(inspectedCard.id) ?? 0) : 0;
  const inspectedMaxCopies = inspectedCard ? filters.getCardMaxCopies(inspectedCard.id) : CONFIG.copyLimit;
  const inspectedPoolTotal =
    inspectedCard && filters.activePoolLimits ? (filters.activePoolLimits.get(inspectedCard.id) ?? 0) : null;
  const inspectedFav = inspectedCard ? filters.favorites.has(inspectedCard.id) : false;

  return (
    <>
      <CwDialog
        open={filtersModalOpen}
        onClose={onCloseFiltersModal}
        className="cw-felt-box cw-dialog--filters"
        title="Фильтры каталога"
        titleId="mobile-filters-dialog-title"
      >
        <div className="cw-dialog__body cw-dialog-filters-body">
          <DeckEditorFilterFields filters={filters} lands={draft.lands} includeSearch={false} idPrefix="modal" />
        </div>
        <div className="cw-dialog__actions">
          {filters.hasActiveFilters && (
            <button type="button" className="cw-btn-3d btn-paper btn-sm" onClick={filters.resetFilters}>
              Сбросить все
            </button>
          )}
          <button type="button" className="cw-btn-3d btn-green btn-sm" onClick={onCloseFiltersModal}>
            Показать ({filters.filtered.length})
          </button>
        </div>
      </CwDialog>

      <CwDialog
        open={inspectedCard !== null}
        onClose={onCloseInspect}
        className="cw-felt-box cw-dialog--card-zoom"
        title={inspectedCard?.name}
        titleId="editor-card-inspect-title"
      >
        {inspectedCard && (
          <>
            <div className="cw-dialog__body">
              <div className="card-zoom-layout">
                <div className="card-zoom-art-wrap">
                  {inspectedCard.image ? (
                    <img
                      src={inspectedCard.image}
                      alt={inspectedCard.name}
                      className="card-zoom-art"
                      decoding="async"
                      draggable={false}
                    />
                  ) : (
                    <div className="cw-card-fallback">{inspectedCard.name}</div>
                  )}
                </div>
                <div className="card-zoom-info">
                  <div className="card-zoom-tags">
                    <span className={`card-zoom-tag land-${inspectedCard.landType}`}>
                      {LAND_META[inspectedCard.landType]?.label ?? inspectedCard.landType}
                    </span>
                    <span className="card-zoom-tag type">{TYPE_LABELS[inspectedCard.type]}</span>
                    <span className="card-zoom-tag cost">Стоимость: {inspectedCard.cost}</span>
                  </div>

                  {inspectedCard.type === 'creature' && (
                    <div className="card-zoom-stats">
                      <span className="card-zoom-stat-pill">
                        <small>Атака</small>
                        <b>{inspectedCard.attack ?? 0}</b>
                      </span>
                      <span className="card-zoom-stat-pill">
                        <small>Защита</small>
                        <b>{inspectedCard.defense ?? 0}</b>
                      </span>
                    </div>
                  )}

                  {inspectedCard.description && (
                    <div className="card-zoom-abilities">
                      <div className="card-zoom-ability">{inspectedCard.description}</div>
                    </div>
                  )}

                  <div className="card-zoom-status">
                    В колоде: <strong>{inspectedCount}</strong> / {inspectedMaxCopies}
                    {inspectedPoolTotal !== null && (
                      <span> (в выбранных наборах: {inspectedPoolTotal} шт.)</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="cw-dialog__actions">
              <button
                type="button"
                className={`cw-btn-3d ${inspectedFav ? 'btn-gold' : 'btn-dark'} btn-sm`}
                onClick={() => filters.toggleFavorite(inspectedCard.id)}
              >
                <IconStar size={14} /> {inspectedFav ? 'В избранном' : 'В избранное'}
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-red btn-sm"
                disabled={inspectedCount === 0}
                onClick={() => onRemoveLastCopy(inspectedCard.id)}
              >
                − Убрать
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-green btn-sm"
                disabled={inspectedCount >= inspectedMaxCopies}
                onClick={() => onAddCard(inspectedCard)}
              >
                + Добавить
              </button>
            </div>
          </>
        )}
      </CwDialog>

      <CwDialog
        open={heroPickerOpen}
        onClose={() => {
          soundEngine.playModalClose();
          onCloseHeroPicker();
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-dialog--heroes cw-felt-box"
        title={`Выбор героя (${heroes.length})`}
        titleId="hero-picker-dialog-title"
      >
        <div className="cw-dialog__body">
          <input
            id="hero-picker-search"
            name="heroSearch"
            type="search"
            autoFocus={!isCoarsePointer}
            className="cw-hero-picker-search cw-control"
            placeholder="Поиск героя по имени или способности…"
            style={{ fontSize: '16px', borderRadius: '10px' }}
            value={heroSearch}
            onChange={(e) => setHeroSearch(e.target.value)}
          />
          <div className="cw-hero-picker-grid">
            {filteredHeroes.map((item) => {
              const isSelected = item.id === draft.heroId;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`cw-hero-picker-card ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => {
                    onSelectHero(item.id);
                    onCloseHeroPicker();
                  }}
                  title={`${item.name}${item.text ? ` — ${item.text}` : ''}`}
                >
                  {item.image ? (
                    <img src={item.image} alt={item.name} loading="lazy" decoding="async" draggable={false} />
                  ) : (
                    <span>{item.name}</span>
                  )}
                  <span className="cw-hero-picker-card__name">{item.name}</span>
                  {item.text && <span className="cw-hero-picker-card__ability">{item.text}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </CwDialog>

      <CwDialog
        open={openLandSlot !== null}
        onClose={() => {
          soundEngine.playModalClose();
          onCloseLandPicker();
        }}
        onOpen={() => soundEngine.playModalOpen()}
        className="cw-dialog--lands cw-felt-box"
        title={openLandSlot !== null ? `Земля для слота #${openLandSlot + 1}` : undefined}
        titleId="land-picker-dialog-title"
      >
        {openLandSlot !== null && (
          <>
            <div className="cw-dialog__body">
              <div className="cw-land-type-tabs" role="tablist" aria-label="Типы земель">
                {PLAYABLE_LAND_TYPES.map((type, idx) => {
                  const isActive = activeLandTab === type;
                  return (
                    <button
                      key={type}
                      id={`cw-land-tab-${type}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      tabIndex={isActive ? 0 : -1}
                      className={`cw-land-type-tab ${isActive ? 'is-active' : ''}`}
                      onClick={() => onChangeLandTab(type)}
                      onKeyDown={(e) => {
                        let nextIdx: number | null = null;
                        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % PLAYABLE_LAND_TYPES.length;
                        else if (e.key === 'ArrowLeft')
                          nextIdx = (idx - 1 + PLAYABLE_LAND_TYPES.length) % PLAYABLE_LAND_TYPES.length;
                        else if (e.key === 'Home') nextIdx = 0;
                        else if (e.key === 'End') nextIdx = PLAYABLE_LAND_TYPES.length - 1;
                        if (nextIdx === null) return;
                        e.preventDefault();
                        const nextType = PLAYABLE_LAND_TYPES[nextIdx]!;
                        onChangeLandTab(nextType);
                        document.getElementById(`cw-land-tab-${nextType}`)?.focus();
                      }}
                    >
                      {LAND_META[type].shortLabel}
                    </button>
                  );
                })}
              </div>

              <div className="cw-land-art-grid">
                {landArtsForTab.map((art) => {
                  const isSelected =
                    draft.lands[openLandSlot] === art.landType && draft.landIds?.[openLandSlot] === art.id;
                  return (
                    <button
                      key={art.id}
                      type="button"
                      className={`cw-land-art-option ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => onSelectLandArt(openLandSlot, art.landType, art.id)}
                      title={`${art.name} (${LAND_META[art.landType].label})`}
                    >
                      <img src={art.image} alt={art.name} loading="lazy" decoding="async" draggable={false} />
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="cw-dialog__actions">
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                disabled={openLandSlot <= 0}
                onClick={() => {
                  if (openLandSlot > 0) {
                    onSwapLands(openLandSlot, openLandSlot - 1);
                    onChangeOpenLandSlot(openLandSlot - 1);
                  }
                }}
              >
                ◀ Левее
              </button>
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                disabled={openLandSlot >= CONFIG.landsPerPlayer - 1}
                onClick={() => {
                  if (openLandSlot < CONFIG.landsPerPlayer - 1) {
                    onSwapLands(openLandSlot, openLandSlot + 1);
                    onChangeOpenLandSlot(openLandSlot + 1);
                  }
                }}
              >
                Правее ▶
              </button>
            </div>
          </>
        )}
      </CwDialog>

      <CwDialog
        open={confirmLeave}
        onClose={() => {
          soundEngine.playModalClose();
          onCloseConfirmLeave();
        }}
        title="Несохранённые изменения"
        titleId="leave-editor-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">В колоде есть несохранённые правки. Сохранить их перед выходом?</p>
        </div>
        <div className="cw-dialog__actions">
          <button type="button" className="cw-btn-3d btn-dark btn-sm" onClick={onCloseConfirmLeave}>
            Отмена
          </button>
          <button type="button" className="cw-btn-3d btn-red btn-sm" onClick={onLeaveWithoutSaving}>
            Выйти без сохранения
          </button>
          {isDeckValid && (
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm"
              onClick={() => {
                onCloseConfirmLeave();
                onSave();
              }}
            >
              <IconCheck size={14} /> Сохранить
            </button>
          )}
        </div>
      </CwDialog>

      <CwDialog
        open={confirmClear}
        onClose={() => {
          soundEngine.playModalClose();
          onCloseConfirmClear();
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Очистить колоду?"
        titleId="clear-deck-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">Все набранные карты ({draft.cards.length} шт.) будут убраны из колоды.</p>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus={!isCoarsePointer}
            className="cw-btn-3d btn-dark btn-sm"
            onClick={onCloseConfirmClear}
          >
            Отмена
          </button>
          <button type="button" className="cw-btn-3d btn-red btn-sm" onClick={onConfirmClear}>
            Очистить
          </button>
        </div>
      </CwDialog>

      <CwDialog
        open={smartFillOpen}
        onClose={() => {
          soundEngine.playModalClose();
          onCloseSmartFill();
        }}
        onOpen={() => soundEngine.playModalOpen()}
        title="Умный подбор колоды"
        titleId="smart-fill-dialog-title"
      >
        <div className="cw-dialog__body">
          <p className="hint">
            {draft.cards.length === 0
              ? 'Колода пустая — подберём готовую сильную сборку из 40 карт по данным обучения (комбо, лупы и кривая стоимости).'
              : draft.cards.length >= CONFIG.deckSize
                ? `В колоде уже ${draft.cards.length} карт. Пересобрать её умно с нуля по данным обучения?`
                : `Выбрано опорных карт: ${draft.cards.length} — они останутся в колоде, а оставшиеся ${CONFIG.deckSize - draft.cards.length} слотов будут подобраны по комбо и синергиям.`}
          </p>
          <label
            htmlFor="smart-fill-lock-hero-lands"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              marginTop: '12px',
              cursor: 'pointer',
              minHeight: '36px',
            }}
          >
            <input
              id="smart-fill-lock-hero-lands"
              name="lockHeroAndLands"
              type="checkbox"
              checked={smartFillLock}
              onChange={(e) => onToggleSmartFillLock(e.target.checked)}
            />
            <span>Не менять земли и героя</span>
          </label>
        </div>
        <div className="cw-dialog__actions">
          <button
            type="button"
            autoFocus={!isCoarsePointer}
            className="cw-btn-3d btn-dark btn-sm"
            onClick={onCloseSmartFill}
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={smartFillBusy}
            className="cw-btn-3d btn-orange btn-sm"
            onClick={onConfirmSmartFill}
          >
            <IconDice size={14} />{' '}
            {smartFillBusy
              ? 'Подбираем…'
              : draft.cards.length >= CONFIG.deckSize
                ? 'Пересобрать умно'
                : 'Сгенерировать'}
          </button>
        </div>
      </CwDialog>
    </>
  );
}
