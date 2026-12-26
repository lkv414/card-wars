import { memo, useCallback, useMemo, type CSSProperties } from 'react';
import { CONFIG } from '@card-wars/protocol';
import { catalog, type CardData } from '@card-wars/content';
import { DECK_ZOOM_SCALE } from '../cardZoom';
import { IconCheck, IconDice, IconGrid, IconList, IconTrash } from '../../components/Icons';
import { useHoldZoom } from './useHoldZoom';

interface DeckSlotCardProps {
  card: CardData;
  index: number;
  isCoarsePointer: boolean;
  onRemove: (index: number) => void;
  onInspect: (card: CardData) => void;
}

const DeckSlotCard = memo(
  function DeckSlotCard({ card, index, isCoarsePointer, onRemove, onInspect }: DeckSlotCardProps) {
    const inspectSelf = useCallback(() => onInspect(card), [card, onInspect]);
    const {
      elRef,
      origin,
      scale,
      holdZoomed,
      onMouseEnter,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      handleTapClick,
    } = useHoldZoom<HTMLButtonElement>(DECK_ZOOM_SCALE, isCoarsePointer, inspectSelf);

    const visualStyle = {
      '--cw-zoom-scale': scale,
      '--cw-zoom-origin': origin,
    } as CSSProperties;

    return (
      <button
        ref={elRef}
        type="button"
        className={`cw-deck-slot cw-deck-slot--filled ${holdZoomed ? 'is-hold-zoomed' : ''}`}
        onMouseEnter={onMouseEnter}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onContextMenu={(e) => {
          e.preventDefault();
          onInspect(card);
        }}
        onKeyDown={(e) => {
          if (e.key === 'i' || e.key === 'I' || (e.shiftKey && e.key === 'Enter')) {
            e.preventDefault();
            onInspect(card);
          }
        }}
        onClick={(e) => handleTapClick(e, () => onRemove(index))}
        aria-label={`Убрать ${card.name} (I — осмотр)`}
      >
        <div className="cw-card-visual" style={visualStyle}>
          {card.image ? (
            <img
              className="cw-card-img"
              src={card.image}
              alt={card.name}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <div className="cw-card-fallback">
              <b>{card.name}</b>
            </div>
          )}
        </div>
      </button>
    );
  },
  (prev, next) =>
    prev.card.id === next.card.id &&
    prev.index === next.index &&
    prev.isCoarsePointer === next.isCoarsePointer &&
    prev.onRemove === next.onRemove &&
    prev.onInspect === next.onInspect,
);

export function DeckEditorDeckPanel({
  isTabbedLayout,
  isActiveMobileTab,
  isCoarsePointer,
  name,
  description,
  cardsList,
  isDeckValid,
  isDeckFull,
  unplayableCount,
  deckViewMode,
  activePoolLimits,
  poolCheck,
  getCardMaxCopies,
  onNameChange,
  onDescriptionChange,
  onSave,
  onViewModeChange,
  onSmartFill,
  onConfirmClear,
  onTrimPool,
  onAddCard,
  onRemoveAtIndex,
  onInspectCard,
  onShowToast,
}: {
  isTabbedLayout: boolean;
  isActiveMobileTab: boolean;
  isCoarsePointer: boolean;
  name: string;
  description: string;
  cardsList: readonly string[];
  isDeckValid: boolean;
  isDeckFull: boolean;
  unplayableCount: number;
  deckViewMode: 'grid' | 'list';
  activePoolLimits: ReadonlyMap<string, number> | null;
  poolCheck: { disallowed: number; overLimit: number } | null;
  getCardMaxCopies: (cardId: string) => number;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onSave: () => void;
  onViewModeChange: (mode: 'grid' | 'list') => void;
  onSmartFill: () => void;
  onConfirmClear: () => void;
  onTrimPool: () => void;
  onAddCard: (card: CardData) => void;
  onRemoveAtIndex: (index: number) => void;
  onInspectCard: (card: CardData) => void;
  onShowToast: (msg: string, durationMs?: number) => void;
}) {
  const deckSlots = useMemo(() => {
    const slotCount = Math.max(CONFIG.deckSize, cardsList.length);
    return Array.from({ length: slotCount }, (_, index) => {
      const cardId = cardsList[index];
      return cardId ? { index, card: catalog.getCard(cardId) ?? null, cardId } : { index, card: null, cardId: null };
    });
  }, [cardsList]);

  const groupedDeck = useMemo(() => {
    const map = new Map<string, { card: CardData; count: number; indices: number[] }>();
    cardsList.forEach((id, index) => {
      const existing = map.get(id);
      if (existing) {
        existing.count += 1;
        existing.indices.push(index);
      } else {
        const card = catalog.getCard(id);
        if (card) map.set(id, { card, count: 1, indices: [index] });
      }
    });
    return Array.from(map.values()).sort(
      (a, b) => a.card.cost - b.card.cost || a.card.name.localeCompare(b.card.name, 'ru'),
    );
  }, [cardsList]);

  return (
    <aside
      id="cw-panel-deck"
      role={isTabbedLayout ? 'tabpanel' : undefined}
      aria-labelledby={isTabbedLayout ? 'cw-mobile-tab-deck' : undefined}
      hidden={isTabbedLayout && !isActiveMobileTab}
      className={`cw-editor-col cw-editor-right ui-card cw-felt-box ${isActiveMobileTab ? 'is-mobile-tab-active' : ''}`}
    >
      <div className="cw-right-top">
        <div className="cw-right-primary-row">
          <input
            id="editor-deck-name"
            name="deckName"
            type="text"
            className="cw-control cw-deck-name-input"
            placeholder="Название колоды…"
            maxLength={40}
            style={{ fontSize: '16px', borderRadius: '10px' }}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            aria-label="Название колоды"
          />
          <button
            type="button"
            className={`cw-save-btn cw-btn-3d ${isDeckValid ? 'btn-green' : 'btn-dark is-invalid'} btn-sm cw-three-col-only`}
            onClick={onSave}
            title={
              !isDeckValid
                ? `Не хватает ${Math.max(0, CONFIG.deckSize - cardsList.length)} карт до минимума ${CONFIG.deckSize}`
                : 'Сохранить колоду'
            }
          >
            <IconCheck size={15} /> <span className="cw-save-btn-label">Сохранить</span>
          </button>
        </div>

        <input
          id="editor-deck-description"
          name="deckDescription"
          type="text"
          className="cw-control cw-deck-desc-input"
          placeholder="Описание колоды…"
          maxLength={200}
          style={{ fontSize: '16px', borderRadius: '8px' }}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          aria-label="Описание колоды"
        />

        <div className="cw-right-utility-row">
          <span className={`cw-deck-counter-pill ${isDeckValid ? 'is-ok' : ''}`}>
            {isDeckValid && <IconCheck size={13} />}
            <span>{cardsList.length}/{CONFIG.deckSize}+</span>
            {unplayableCount > 0 && (
              <button
                type="button"
                className="cw-land-warn-btn"
                onClick={() => onShowToast(`Нет подходящей земли для ${unplayableCount} карт`, 1800)}
                title={`Нет подходящей земли для ${unplayableCount} карт`}
                aria-label={`Предупреждение: нет подходящей земли для ${unplayableCount} карт`}
              >
                !
              </button>
            )}
          </span>

          <div className="cw-view-mode-toggle" role="group" aria-label="Вид колоды">
            <button
              type="button"
              className={`cw-view-mode-btn ${deckViewMode === 'grid' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('grid')}
              aria-pressed={deckViewMode === 'grid'}
              title="Сетка слотов"
              aria-label="Вид сеткой"
            >
              <IconGrid size={13} /> <span className="cw-view-mode-label">Сетка</span>
            </button>
            <button
              type="button"
              className={`cw-view-mode-btn ${deckViewMode === 'list' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('list')}
              aria-pressed={deckViewMode === 'list'}
              title="Сгруппированный список карт"
              aria-label="Вид списком"
            >
              <IconList size={13} /> <span className="cw-view-mode-label">Список</span>
            </button>
          </div>

          <button
            type="button"
            className="cw-random-btn cw-btn-3d btn-orange btn-sm"
            onClick={onSmartFill}
            title={isDeckFull ? 'Пересобрать колоду по комбо и синергиям' : 'Умный автодобор колоды вокруг выбранных карт'}
            aria-label={isDeckFull ? 'Умный подбор: пересобрать колоду' : 'Умный подбор'}
          >
            <IconDice size={14} /> <span className="cw-utility-btn-label">Умный подбор</span>
          </button>

          <button
            type="button"
            className="cw-clear-btn cw-btn-3d btn-red btn-sm"
            disabled={cardsList.length === 0}
            onClick={onConfirmClear}
            title="Очистить все карты из колоды"
            aria-label="Очистить колоду"
          >
            <IconTrash size={14} /> <span className="cw-utility-btn-label">Очистить</span>
          </button>
        </div>
      </div>

      {activePoolLimits && poolCheck && (poolCheck.disallowed > 0 || poolCheck.overLimit > 0) && (
        <div className="cw-pool-warning" role="status" aria-live="polite">
          <span className="cw-pool-warning__text">
            {poolCheck.disallowed > 0 ? `Вне наборов: ${poolCheck.disallowed}` : ''}
            {poolCheck.disallowed > 0 && poolCheck.overLimit > 0 ? ' · ' : ''}
            {poolCheck.overLimit > 0 ? `Сверх лимита: ${poolCheck.overLimit}` : ''}
          </span>
          <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={onTrimPool}>
            Убрать лишние
          </button>
        </div>
      )}

      <div className="cw-deck-scroll" data-zoom-bounds>
        {deckViewMode === 'grid' ? (
          <div className="cw-deck-slots-grid" aria-label="Карты в колоде">
            {deckSlots.map((slot) =>
              slot.card ? (
                <DeckSlotCard
                  key={`${slot.index}-${slot.cardId}`}
                  card={slot.card}
                  index={slot.index}
                  isCoarsePointer={isCoarsePointer}
                  onRemove={onRemoveAtIndex}
                  onInspect={onInspectCard}
                />
              ) : (
                <div key={`empty-${slot.index}`} className="cw-deck-slot cw-deck-slot--empty">
                  <span>{slot.index + 1}</span>
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="cw-grouped-list" aria-label="Сгруппированные карты в колоде">
            {groupedDeck.length === 0 ? (
              <div className="cw-grouped-empty">
                <p>В колоде пока нет карт</p>
                <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={onSmartFill}>
                  <IconDice size={14} /> Собрать умно
                </button>
              </div>
            ) : (
              groupedDeck.map((group) => {
                const maxCopies = getCardMaxCopies(group.card.id);
                const isOverPool = Boolean(activePoolLimits) && group.count > maxCopies;
                return (
                  <div key={group.card.id} className={`cw-grouped-item ${isOverPool ? 'is-over-pool' : ''}`}>
                    <button
                      type="button"
                      className="cw-grouped-inspect-btn"
                      onClick={() => onInspectCard(group.card)}
                      title={`Осмотреть «${group.card.name}»`}
                    >
                      <span className="cw-grouped-cost" title={`Стоимость: ${group.card.cost} действий`}>
                        {group.card.cost}
                      </span>
                      <span className="cw-grouped-name">{group.card.name}</span>
                    </button>
                    <div className="cw-grouped-controls">
                      <button
                        type="button"
                        className="cw-grouped-btn cw-grouped-minus cw-btn-3d btn-red btn-sm"
                        onClick={() => onRemoveAtIndex(group.indices[group.indices.length - 1]!)}
                        aria-label={`Убрать копию ${group.card.name}`}
                        title="Убрать копию"
                      >
                        −
                      </button>
                      <span className="cw-grouped-count">
                        {activePoolLimits ? `×${group.count}/${maxCopies}` : `×${group.count}`}
                      </span>
                      <button
                        type="button"
                        className="cw-grouped-btn cw-grouped-plus cw-btn-3d btn-green btn-sm"
                        disabled={group.count >= maxCopies}
                        onClick={() => onAddCard(group.card)}
                        aria-label={`Добавить копию ${group.card.name}`}
                        title={
                          group.count >= maxCopies
                            ? activePoolLimits && maxCopies < CONFIG.copyLimit
                              ? `В выбранных наборах только ${maxCopies} шт.`
                              : `Максимум ${maxCopies} копии`
                            : 'Добавить копию'
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
