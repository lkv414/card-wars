import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { CardData, LandType } from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { ChevronLeft, ChevronRight, Search, Star } from 'lucide-react';
import { LAND_META, resolveLandImageUrl } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import { Panel } from '../../shared/ui';

export interface DeckEditorCatalogProps {
  lands: LandType[];
  landIds?: (string | null)[];
  cards: CardData[];
  counts: Map<string, number>;
  favoriteSet: Set<string>;
  physicalPoolLimits?: ReadonlyMap<string, number> | null;
  onOpenLandSlot: (slotIndex: number) => void;
  onSwapLands: (fromIdx: number, toIdx: number) => void;
  onAddCard: (cardId: string) => void;
  onInspectCard: (cardId: string) => void;
  onToggleFavorite: (cardId: string) => void;
}

export function DeckEditorCatalog({
  lands,
  landIds,
  cards,
  counts,
  favoriteSet,
  physicalPoolLimits,
  onOpenLandSlot,
  onSwapLands,
  onAddCard,
  onInspectCard,
  onToggleFavorite,
}: DeckEditorCatalogProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(640);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cols = useMemo(() => {
    if (containerWidth >= 820) return 5;
    if (containerWidth >= 620) return 4;
    if (containerWidth >= 420) return 3;
    return 2;
  }, [containerWidth]);

  const rows = useMemo(() => {
    const out: CardData[][] = [];
    for (let i = 0; i < cards.length; i += cols) {
      out.push(cards.slice(i, i + cols));
    }
    return out;
  }, [cards, cols]);

  // Estimate row height from card aspect ratio (63/89) + caption/gap
  const estimatedRowHeight = useMemo(() => {
    const gap = 10;
    const tileWidth = Math.max(96, (containerWidth - gap * (cols - 1) - 8) / cols);
    return Math.round(tileWidth * (89 / 63) + 34);
  }, [containerWidth, cols]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 3,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [estimatedRowHeight, virtualizer]);

  return (
    <div className="flex flex-col gap-3 h-full min-h-0 min-w-0">
      {/* 4 Land Slots bar */}
      <Panel padding="sm" className="shrink-0">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {lands.map((lt, idx) => {
            const img = resolveLandImageUrl(lt, landIds?.[idx]);
            return (
              <div
                key={`slot-${idx}`}
                className="flex flex-col gap-1 rounded-md border border-cw-border bg-cw-surface-input p-1.5 min-w-0"
              >
                <button
                  type="button"
                  onClick={() => onOpenLandSlot(idx)}
                  className="group relative overflow-hidden rounded-sm cursor-pointer"
                  title={`Сменить землю зоны ${idx + 1}`}
                >
                  <CardImage
                    src={img ?? undefined}
                    alt={LAND_META[lt].label}
                    quality="thumb"
                    className="h-12 w-full"
                  />
                  <span className="absolute left-1 top-1 rounded-sm bg-cw-surface/90 px-1.5 py-0.5 text-[10px] font-bold text-cw-text cw-tabular">
                    {idx + 1}
                  </span>
                </button>
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[11px] font-bold text-cw-text-secondary">
                    {LAND_META[lt].shortLabel}
                  </span>
                  <div className="flex items-center shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      aria-label={`Сдвинуть зону ${idx + 1} влево`}
                      onClick={() => onSwapLands(idx, idx - 1)}
                      className="p-0.5 text-cw-text-muted hover:text-cw-text disabled:opacity-25 cursor-pointer"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === lands.length - 1}
                      aria-label={`Сдвинуть зону ${idx + 1} вправо`}
                      onClick={() => onSwapLands(idx, idx + 1)}
                      className="p-0.5 text-cw-text-muted hover:text-cw-text disabled:opacity-25 cursor-pointer"
                    >
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      {/* Virtualized Card Catalog */}
      <Panel padding="sm" className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-between px-1 pb-2 shrink-0">
          <span className="text-xs font-bold text-cw-text-muted cw-tabular">
            Найдено карт: {cards.length}
          </span>
        </div>

        <div ref={scrollRef} className="cw-scroll flex-1 min-h-0 pr-1">
          {cards.length === 0 ? (
            <div className="py-12 text-center text-sm text-cw-text-muted">
              По выбранным фильтрам карт не найдено.
            </div>
          ) : (
            <div
              className="relative w-full"
              style={{ height: `${virtualizer.getTotalSize()}px` }}
            >
              {virtualizer.getVirtualItems().map((vRow) => {
                const rowCards = rows[vRow.index] ?? [];
                return (
                  <div
                    key={vRow.key}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vRow.start}px)`,
                      display: 'grid',
                      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                      gap: '10px',
                      paddingBottom: '10px',
                    }}
                  >
                    {rowCards.map((card) => {
                      const inDeck = counts.get(card.id) ?? 0;
                      const maxCopies = physicalPoolLimits
                        ? Math.min(CONFIG.copyLimit, physicalPoolLimits.get(card.id) ?? 0)
                        : CONFIG.copyLimit;
                      const isMax = inDeck >= maxCopies;
                      const isFav = favoriteSet.has(card.id);

                      return (
                        <div
                          key={card.id}
                          className={`group relative flex flex-col rounded-lg border bg-cw-surface-input overflow-hidden min-w-0 ${
                            inDeck > 0 ? 'border-cw-primary' : 'border-cw-border'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onAddCard(card.id)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              onInspectCard(card.id);
                            }}
                            disabled={isMax}
                            className="relative w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                            title={isMax ? 'Достигнут лимит копий' : `Добавить «${card.name}» в колоду`}
                          >
                            <CardImage
                              src={card.image}
                              alt={card.name}
                              quality="thumb"
                              className="w-full aspect-[63/89]"
                            />
                            <span className="absolute left-1 top-1 rounded-sm bg-cw-surface/90 px-1.5 py-0.5 text-[11px] font-bold text-cw-text cw-tabular">
                              {card.cost}
                            </span>
                          </button>

                          <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                            <span className="truncate text-[11px] font-bold text-cw-text-secondary flex-1 min-w-0">
                              {card.name}
                            </span>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {inDeck > 0 && (
                                <span
                                  className="rounded-sm bg-cw-primary px-1 py-0.5 text-[10px] font-bold leading-none text-cw-on-primary cw-tabular"
                                  title={`В колоде: ${inDeck} из ${maxCopies}`}
                                >
                                  {inDeck}/{maxCopies}
                                </span>
                              )}
                              <button
                                type="button"
                                aria-label={`Избранное: ${card.name}`}
                                onClick={() => onToggleFavorite(card.id)}
                                className="p-0.5 cursor-pointer hover:text-cw-warning"
                              >
                                <Star
                                  className={`h-3.5 w-3.5 ${
                                    isFav ? 'fill-cw-warning text-cw-warning' : 'text-cw-text-muted'
                                  }`}
                                  aria-hidden="true"
                                />
                              </button>
                              <button
                                type="button"
                                aria-label={`Осмотреть ${card.name}`}
                                onClick={() => onInspectCard(card.id)}
                                className="p-0.5 text-cw-text-muted hover:text-cw-text cursor-pointer"
                              >
                                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
