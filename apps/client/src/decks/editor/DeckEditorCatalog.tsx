import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CONFIG } from '@card-wars/protocol';
import type { CardData, LandType } from '@card-wars/content';
import { isPlayableLandType } from '../../decks';
import { CATALOG_ZOOM_SCALE } from '../cardZoom';
import { LAND_META, resolveLandImageUrl } from '../landImages';
import { IconChevronLeft, IconChevronRight, IconStar } from '../../components/Icons';
import { useHoldZoom } from './useHoldZoom';

const SAVE_DATA_MODE =
  typeof navigator !== 'undefined' &&
  Boolean((navigator as { connection?: { saveData?: boolean } }).connection?.saveData);
const INITIAL_CHUNK = SAVE_DATA_MODE ? 60 : 140;
const CHUNK_SIZE = SAVE_DATA_MODE ? 40 : 90;
const SCROLL_PREFETCH_THRESHOLD = SAVE_DATA_MODE ? 700 : 1200;
const OBSERVER_ROOT_MARGIN = SAVE_DATA_MODE ? '600px' : '1200px';

export function LandSlotsBar({
  lands,
  landIds,
  landVariants,
  openLandSlot,
  isCoarsePointer,
  showReorderButtons,
  onOpenSlot,
  onSwapLands,
}: {
  lands: readonly LandType[];
  landIds?: readonly (string | null)[];
  landVariants: readonly number[];
  openLandSlot: number | null;
  isCoarsePointer: boolean;
  showReorderButtons: boolean;
  onOpenSlot: (index: number, landType: Exclude<LandType, 'rainbow'>) => void;
  onSwapLands: (from: number, to: number) => void;
}) {
  const [dragLandSlot, setDragLandSlot] = useState<number | null>(null);
  const [dragOverLandSlot, setDragOverLandSlot] = useState<number | null>(null);

  return (
    <div className="cw-lands-slots">
      {Array.from({ length: CONFIG.landsPerPlayer }, (_, i) => {
        const rawLand = lands[i];
        const landType: Exclude<LandType, 'rainbow'> =
          rawLand && isPlayableLandType(rawLand) ? rawLand : 'blue';
        const variant = landVariants[i] ?? 1;
        const imgUrl = resolveLandImageUrl(landType, landIds?.[i], variant);
        const isOpen = openLandSlot === i;
        const isDragOver = dragOverLandSlot === i && dragLandSlot !== i;

        return (
          <div
            key={i}
            className={`cw-land-slot-wrap ${isDragOver ? 'is-drag-over' : ''}`}
            draggable={!isCoarsePointer}
            onDragStart={(e) => {
              setDragLandSlot(i);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(i));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverLandSlot !== i) setDragOverLandSlot(i);
            }}
            onDragLeave={() => {
              if (dragOverLandSlot === i) setDragOverLandSlot(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragLandSlot ?? Number(e.dataTransfer.getData('text/plain'));
              setDragLandSlot(null);
              setDragOverLandSlot(null);
              if (Number.isInteger(from) && from >= 0 && from < CONFIG.landsPerPlayer) {
                onSwapLands(from, i);
              }
            }}
            onDragEnd={() => {
              setDragLandSlot(null);
              setDragOverLandSlot(null);
            }}
          >
            <button
              type="button"
              className={`cw-land-slot ${isOpen ? 'is-active' : ''} cw-land-slot--${landType}`}
              onClick={() => onOpenSlot(i, landType)}
              title={`Зона ${i + 1}: ${LAND_META[landType].label} — нажмите, чтобы выбрать землю и арт`}
            >
              {imgUrl && (
                <img
                  src={imgUrl}
                  alt={LAND_META[landType].label}
                  decoding="async"
                  draggable={false}
                  fetchPriority="high"
                />
              )}
              <span className="cw-land-slot-badge">
                {i + 1}. {LAND_META[landType].shortLabel}
              </span>
            </button>

            {showReorderButtons && (
              <div className="cw-land-slot-reorder">
                <button
                  type="button"
                  className="cw-land-step-btn cw-btn-3d btn-dark btn-sm"
                  disabled={i === 0}
                  onClick={() => onSwapLands(i, i - 1)}
                  aria-label={`Сдвинуть землю ${i + 1} влево`}
                  title="Сдвинуть влево"
                >
                  <IconChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="cw-land-step-btn cw-btn-3d btn-dark btn-sm"
                  disabled={i >= CONFIG.landsPerPlayer - 1}
                  onClick={() => onSwapLands(i, i + 1)}
                  aria-label={`Сдвинуть землю ${i + 1} вправо`}
                  title="Сдвинуть вправо"
                >
                  <IconChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface CatalogCardTileProps {
  card: CardData;
  index?: number;
  inDeck: boolean;
  count?: number;
  maxCopies: number;
  poolTotal: number | null;
  favorite: boolean;
  isCoarsePointer: boolean;
  onAdd: (card: CardData) => void;
  onInspect: (card: CardData) => void;
  onToggleFavorite: (cardId: string) => void;
}

const CatalogCardTile = memo(
  function CatalogCardTile({
    card,
    index = 0,
    inDeck,
    count = 0,
    maxCopies,
    poolTotal,
    favorite,
    isCoarsePointer,
    onAdd,
    onInspect,
    onToggleFavorite,
  }: CatalogCardTileProps) {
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
    } = useHoldZoom<HTMLDivElement>(CATALOG_ZOOM_SCALE, isCoarsePointer, inspectSelf);

    const visualStyle = {
      '--cw-zoom-scale': scale,
      '--cw-zoom-origin': origin,
    } as CSSProperties;

    const isMaxed = poolTotal !== null && count >= maxCopies;

    return (
      <div
        ref={elRef}
        className={`cw-card-tile ${inDeck ? 'is-in-deck' : ''} ${isMaxed ? 'is-maxed' : ''} ${holdZoomed ? 'is-hold-zoomed' : ''}`}
        onMouseEnter={onMouseEnter}
      >
        <div className="cw-card-visual" style={visualStyle}>
          {card.image ? (
            <img
              className="cw-card-img"
              src={card.image}
              alt={card.name}
              loading={index < 24 ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={index < 12 ? 'high' : 'auto'}
              draggable={false}
            />
          ) : (
            <div className="cw-card-fallback">
              <b>{card.name}</b>
            </div>
          )}
        </div>

        {poolTotal !== null ? (
          <span
            className={`cw-card-count-badge cw-card-count-badge--pool ${count === 0 ? 'is-zero' : ''}`}
            aria-label={`В колоде: ${count} из ${maxCopies}`}
          >
            {count}/{maxCopies}
          </span>
        ) : (
          count > 0 && (
            <span className="cw-card-count-badge" aria-label={`В колоде: ${count}`}>
              {count}
            </span>
          )
        )}

        <button
          type="button"
          className="cw-card-hit"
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
          onClick={(e) => handleTapClick(e, () => onAdd(card))}
          aria-label={`Добавить ${card.name} (I — осмотр)`}
        />

        {!isCoarsePointer && (
          <button
            type="button"
            className={`cw-card-fav ${favorite ? 'is-fav' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(card.id);
            }}
            aria-label={favorite ? 'Убрать из избранного' : 'В избранное'}
            title={favorite ? 'В избранном' : 'Добавить в избранное'}
          >
            <IconStar size={12} />
          </button>
        )}

        {isCoarsePointer && favorite && (
          <span className="cw-card-fav cw-card-fav--indicator is-fav" aria-hidden="true">
            <IconStar size={11} />
          </span>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.card.id === next.card.id &&
    prev.inDeck === next.inDeck &&
    prev.count === next.count &&
    prev.maxCopies === next.maxCopies &&
    prev.poolTotal === next.poolTotal &&
    prev.favorite === next.favorite &&
    prev.isCoarsePointer === next.isCoarsePointer &&
    prev.onAdd === next.onAdd &&
    prev.onInspect === next.onInspect &&
    prev.onToggleFavorite === next.onToggleFavorite,
);

export const DeckEditorCatalog = memo(function DeckEditorCatalog({
  isTabbedLayout,
  isActiveMobileTab,
  isCoarsePointer,
  lands,
  landIds,
  landVariants,
  openLandSlot,
  filtered,
  hasActiveFilters,
  counts,
  activePoolLimits,
  favorites,
  getCardMaxCopies,
  onResetFilters,
  onAddCard,
  onInspectCard,
  onToggleFavorite,
  onOpenLandSlot,
  onSwapLands,
}: {
  isTabbedLayout: boolean;
  isActiveMobileTab: boolean;
  isCoarsePointer: boolean;
  lands: readonly LandType[];
  landIds?: readonly (string | null)[];
  landVariants: readonly number[];
  openLandSlot: number | null;
  filtered: readonly CardData[];
  hasActiveFilters: boolean;
  counts: ReadonlyMap<string, number>;
  activePoolLimits: ReadonlyMap<string, number> | null;
  favorites: ReadonlySet<string>;
  getCardMaxCopies: (cardId: string) => number;
  onResetFilters: () => void;
  onAddCard: (card: CardData) => void;
  onInspectCard: (card: CardData) => void;
  onToggleFavorite: (cardId: string) => void;
  onOpenLandSlot: (index: number, landType: Exclude<LandType, 'rainbow'>) => void;
  onSwapLands: (from: number, to: number) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_CHUNK);
  const catalogScrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleCount(INITIAL_CHUNK);
  }, [filtered]);

  const visibleCards = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scrollEl = catalogScrollRef.current;
    if (visibleCount >= filtered.length) return;

    const handleScroll = () => {
      if (!scrollEl) return;
      if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - SCROLL_PREFETCH_THRESHOLD) {
        setVisibleCount((prev) => Math.min(prev + CHUNK_SIZE, filtered.length));
      }
    };

    if (scrollEl) scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    let observer: IntersectionObserver | null = null;
    if (sentinel) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setVisibleCount((prev) => Math.min(prev + CHUNK_SIZE, filtered.length));
          }
        },
        { root: scrollEl, rootMargin: OBSERVER_ROOT_MARGIN, threshold: 0.01 },
      );
      observer.observe(sentinel);
    }

    return () => {
      if (scrollEl) scrollEl.removeEventListener('scroll', handleScroll);
      if (observer) observer.disconnect();
    };
  }, [filtered.length, visibleCount]);

  return (
    <section
      id="cw-panel-catalog"
      role={isTabbedLayout ? 'tabpanel' : undefined}
      aria-labelledby={isTabbedLayout ? 'cw-mobile-tab-catalog' : undefined}
      hidden={isTabbedLayout && !isActiveMobileTab}
      className={`cw-editor-col cw-editor-center ${isActiveMobileTab ? 'is-mobile-tab-active' : ''}`}
    >
      <div className="cw-lands-bar ui-card cw-felt-box cw-three-col-only">
        <LandSlotsBar
          lands={lands}
          landIds={landIds}
          landVariants={landVariants}
          openLandSlot={openLandSlot}
          isCoarsePointer={isCoarsePointer}
          showReorderButtons={false}
          onOpenSlot={onOpenLandSlot}
          onSwapLands={onSwapLands}
        />
      </div>

      <div className="cw-catalog-scroll ui-card cw-felt-box" data-zoom-bounds ref={catalogScrollRef}>
        {filtered.length === 0 ? (
          <div className="cw-catalog-empty">
            <p>Нет карт по выбранным фильтрам</p>
            {hasActiveFilters && (
              <button type="button" className="cw-btn-3d btn-orange btn-sm" onClick={onResetFilters}>
                Сбросить фильтры
              </button>
            )}
          </div>
        ) : (
          <div className="cw-catalog-grid">
            {visibleCards.map((card, index) => (
              <CatalogCardTile
                key={card.id}
                card={card}
                index={index}
                inDeck={(counts.get(card.id) ?? 0) > 0}
                count={counts.get(card.id) ?? 0}
                maxCopies={getCardMaxCopies(card.id)}
                poolTotal={activePoolLimits ? (activePoolLimits.get(card.id) ?? 0) : null}
                favorite={favorites.has(card.id)}
                isCoarsePointer={isCoarsePointer}
                onAdd={onAddCard}
                onInspect={onInspectCard}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
            {visibleCount < filtered.length && (
              <div
                ref={sentinelRef}
                className="cw-catalog-sentinel"
                style={{ height: '32px', width: '100%', gridColumn: '1 / -1' }}
                aria-hidden="true"
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
});
