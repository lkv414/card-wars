import { useMemo, useState } from 'react';
import { catalog, type LandType } from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { Check, Grid, ImageDown, List, Minus, Plus, Sparkles, Trash2 } from 'lucide-react';
import { auditDeckAgainstPool, getEffectiveCopyLimit } from '../../../decks';
import { LAND_META } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import { Button, Input, Panel } from '../../shared/ui';
import { computeDeckSummary, computeLandBalance } from '../decks/deckSummary';

export interface DeckEditorDeckPanelProps {
  name: string;
  cardsList: string[];
  lands?: LandType[];
  unplayableCount: number;
  isValid: boolean;
  physicalPoolLimits?: ReadonlyMap<string, number> | null;
  exportBusy?: boolean;
  onExportPng?: () => void;
  onTrimToPool?: () => void;
  onNameChange: (name: string) => void;
  onAddCard: (cardId: string) => void;
  onRemoveOne: (cardId: string) => void;
  onRemoveAt?: (index: number) => void;
  onInspectCard: (cardId: string) => void;
  onOpenSmartFill: () => void;
  onOpenClearConfirm: () => void;
  onSave: () => void;
}

export function DeckEditorDeckPanel({
  name,
  cardsList,
  lands,
  unplayableCount,
  isValid,
  physicalPoolLimits,
  exportBusy = false,
  onExportPng,
  onTrimToPool,
  onNameChange,
  onAddCard,
  onRemoveOne,
  onRemoveAt,
  onInspectCard,
  onOpenSmartFill,
  onOpenClearConfirm,
  onSave,
}: DeckEditorDeckPanelProps) {
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('grid');

  const summary = useMemo(() => computeDeckSummary(cardsList), [cardsList]);
  const landBalance = useMemo(
    () => (lands ? computeLandBalance(cardsList, lands) : []),
    [cardsList, lands],
  );
  const curveBars = useMemo(() => {
    const items = [
      { label: '0', count: summary.curve.c0 },
      { label: '1', count: summary.curve.c1 },
      { label: '2', count: summary.curve.c2 },
      { label: '3+', count: summary.curve.c3p },
    ];
    const max = Math.max(1, ...items.map((it) => it.count));
    return items.map((it) => ({ ...it, ratio: it.count / max }));
  }, [summary.curve]);
  const grouped = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of cardsList) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return [...map.entries()].map(([cardId, qty]) => ({
      cardId,
      qty,
      card: catalog.getCard(cardId),
    }));
  }, [cardsList]);

  const poolAudit = useMemo(
    () => (physicalPoolLimits ? auditDeckAgainstPool(cardsList, physicalPoolLimits) : null),
    [cardsList, physicalPoolLimits],
  );
  const poolExcessCount = poolAudit ? poolAudit.disallowed + poolAudit.overLimit : 0;

  const orderedCards = useMemo(() => {
    const seen = new Map<string, number>();
    return cardsList.map((cardId, index) => {
      const occurrence = (seen.get(cardId) ?? 0) + 1;
      seen.set(cardId, occurrence);
      const maxCopies = getEffectiveCopyLimit(cardId, physicalPoolLimits);
      return {
        key: `${index}-${cardId}`,
        index,
        cardId,
        card: catalog.getCard(cardId),
        overPoolLimit: Boolean(physicalPoolLimits && occurrence > maxCopies),
      };
    });
  }, [cardsList, physicalPoolLimits]);

  return (
    <Panel padding="sm" className="cw-editor-panel flex flex-col gap-1.5 lg:gap-3 h-full min-h-0 overflow-hidden min-w-0">
      <div className="flex flex-col gap-1 lg:gap-2 shrink-0 min-w-0">
        <div className="flex items-center gap-1 min-w-0">
          <Input
            compact
            maxLength={40}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder="Название колоды"
            aria-label="Название колоды"
            className="cw-compact-input min-w-0"
          />
          <span
            className={`shrink-0 rounded-sm px-1.5 lg:px-2.5 py-1 text-[10px] lg:text-xs font-bold cw-tabular ${
              isValid
                ? 'bg-cw-success/20 text-cw-success border border-cw-success/40'
                : 'bg-cw-surface-input text-cw-text-secondary border border-cw-border'
            }`}
          >
            {cardsList.length}/{CONFIG.deckSize}
          </span>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              aria-label="Сеткой"
              onClick={() => setViewMode('grid')}
              className={`rounded-sm p-1 cursor-pointer ${
                viewMode === 'grid' ? 'bg-cw-secondary text-cw-text' : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              <Grid className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Списком"
              onClick={() => setViewMode('list')}
              className={`rounded-sm p-1 cursor-pointer ${
                viewMode === 'list' ? 'bg-cw-secondary text-cw-text' : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {onExportPng && (
              <button
                type="button"
                aria-label="Сохранить колоду как PNG"
                title="Экспорт колоды картинкой PNG"
                disabled={cardsList.length === 0 || exportBusy}
                onClick={onExportPng}
                className="rounded-sm p-1 text-cw-text-muted hover:text-cw-text disabled:opacity-35 cursor-pointer"
              >
                <ImageDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Live composition + visual cost curve + land balance diagnostics */}
        <div className="cw-short-hide flex flex-col gap-1.5 rounded-md bg-cw-surface-input px-2.5 py-2">
          <p className="m-0 text-[11px] font-bold text-cw-text-secondary cw-tabular leading-snug">
            {summary.line}
          </p>

          <div className="grid grid-cols-4 gap-1.5 pt-0.5" aria-label="Кривая стоимости">
            {curveBars.map((bar) => (
              <div key={bar.label} className="flex flex-col items-center gap-0.5">
                <span className="text-[9px] font-bold text-cw-text-muted cw-tabular leading-none">
                  {bar.count}
                </span>
                <div className="flex h-6 w-full items-end overflow-hidden rounded-[3px] bg-cw-surface-container">
                  <div
                    className="w-full rounded-[3px] bg-cw-primary transition-[height] duration-150"
                    style={{ height: bar.count > 0 ? `${Math.max(16, Math.round(bar.ratio * 100))}%` : '2px', opacity: bar.count > 0 ? 1 : 0.3 }}
                  />
                </div>
                <span className="text-[9px] font-bold text-cw-text-secondary cw-tabular leading-none">
                  {bar.label}
                </span>
              </div>
            ))}
          </div>

          {landBalance.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {landBalance.map((b) => (
                <span
                  key={b.landType}
                  title={
                    b.warning === 'missing_land'
                      ? 'В колоде нет земли для этих карт'
                      : b.warning === 'low_lands'
                        ? 'Много карт на 1 землю — добавьте ещё зону'
                        : undefined
                  }
                  className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold leading-none cw-tabular ${
                    b.warning === 'missing_land'
                      ? 'border-cw-danger/50 bg-cw-danger/15 text-cw-danger'
                      : b.warning === 'low_lands'
                        ? 'border-cw-warning/50 bg-cw-warning/15 text-cw-warning'
                        : 'border-cw-border bg-cw-surface-container text-cw-text-secondary'
                  }`}
                >
                  {LAND_META[b.landType].shortLabel}: {b.cardCount}
                  {b.landType !== 'rainbow' ? ` · ${b.landSlots}з` : ''}
                </span>
              ))}
            </div>
          )}
        </div>

        {unplayableCount > 0 && (
          <p className="m-0 text-[10px] lg:text-xs font-semibold text-cw-warning cw-tabular truncate">
            Нет земли для {unplayableCount} карт
          </p>
        )}

        {poolAudit && poolExcessCount > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-cw-danger/40 bg-cw-danger/10 px-2 py-1 text-[10px] lg:text-xs font-semibold text-cw-danger">
            <span className="min-w-0 truncate cw-tabular">
              Вне лимита наборов: {poolExcessCount}
            </span>
            {onTrimToPool && (
              <button
                type="button"
                onClick={onTrimToPool}
                className="shrink-0 rounded-sm bg-cw-danger px-2 py-0.5 text-[10px] font-bold text-cw-on-primary cursor-pointer hover:opacity-90"
              >
                Подогнать
              </button>
            )}
          </div>
        )}
      </div>

      <div className="cw-scroll flex-1 min-h-0 pr-1">
        {grouped.length === 0 ? (
          <p className="py-10 text-center text-xs font-semibold text-cw-text-muted m-0">
            Нажимайте на карты в каталоге, чтобы собрать колоду.
          </p>
        ) : viewMode === 'list' ? (
          <div className="flex flex-col gap-1">
            {grouped.map(({ cardId, qty, card }) => {
              const maxCopies = getEffectiveCopyLimit(cardId, physicalPoolLimits);
              const isOverLimit = Boolean(physicalPoolLimits && qty > maxCopies);
              const poolTotal = physicalPoolLimits ? (physicalPoolLimits.get(cardId) ?? 0) : null;
              return (
                <div
                  key={cardId}
                  className={`flex items-center gap-2 rounded-md px-2 py-1.5 ${
                    isOverLimit
                      ? 'bg-cw-danger/10 border border-cw-danger/40'
                      : 'bg-cw-surface-input'
                  }`}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-cw-surface-elevated text-xs font-bold text-cw-text cw-tabular">
                    {card?.cost ?? 0}
                  </span>
                  <button
                    type="button"
                    onClick={() => onInspectCard(cardId)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onInspectCard(cardId);
                    }}
                    className="flex-1 min-w-0 text-left text-xs font-bold text-cw-text hover:text-cw-focus truncate cursor-pointer"
                  >
                    {card?.name ?? cardId}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={`Убрать ${card?.name ?? cardId}`}
                      onClick={() => onRemoveOne(cardId)}
                      className="flex h-6 w-6 items-center justify-center rounded-sm bg-cw-secondary text-cw-text hover:bg-cw-secondary-hover cursor-pointer"
                    >
                      <Minus className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <span
                      className={`text-center text-xs font-bold cw-tabular ${
                        physicalPoolLimits ? 'min-w-7' : 'w-4'
                      } ${isOverLimit ? 'text-cw-danger' : 'text-cw-text'}`}
                      title={
                        poolTotal !== null
                          ? `В колоде: ${qty} из ${maxCopies} (суммарно в выбранных наборах: ${poolTotal})`
                          : undefined
                      }
                    >
                      {physicalPoolLimits ? `${qty}/${maxCopies}` : qty}
                    </span>
                    <button
                      type="button"
                      disabled={qty >= maxCopies}
                      aria-label={`Добавить ещё ${card?.name ?? cardId}`}
                      onClick={() => onAddCard(cardId)}
                      className="flex h-6 w-6 items-center justify-center rounded-sm bg-cw-secondary text-cw-text hover:bg-cw-secondary-hover disabled:opacity-35 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-1">
            {orderedCards.map(({ key, index, cardId, card, overPoolLimit }) => (
              <div
                key={key}
                className={`relative rounded-md overflow-hidden border bg-cw-surface-input ${
                  overPoolLimit ? 'border-cw-danger ring-1 ring-cw-danger' : 'border-cw-border'
                }`}
              >
                <button
                  type="button"
                  onClick={() => (onRemoveAt ? onRemoveAt(index) : onRemoveOne(cardId))}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onInspectCard(cardId);
                  }}
                  className="block w-full cursor-pointer"
                  title={
                    overPoolLimit
                      ? 'Сверх лимита выбранных наборов — нажмите, чтобы убрать'
                      : 'Нажмите, чтобы убрать копию'
                  }
                >
                  <CardImage
                    src={card?.image}
                    alt={card?.name ?? cardId}
                    quality="thumb"
                    className="w-full aspect-[63/89]"
                  />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Action footer */}
      <div className="cw-deck-footer-row flex flex-col gap-1.5 lg:gap-2 pt-1.5 lg:pt-2 border-t border-cw-border shrink-0 min-w-0">
        <div className="cw-deck-footer-sub flex items-center gap-1.5 min-w-0">
          <Button
            variant="secondary"
            size="sm"
            aria-label="Умная сборка"
            title="Умная сборка"
            className="cw-compact-btn flex-1 min-w-0 px-2"
            onClick={onOpenSmartFill}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="cw-deck-footer-label truncate">Умная сборка</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={cardsList.length === 0}
            aria-label="Очистить колоду"
            className="cw-compact-btn shrink-0 px-1.5"
            onClick={onOpenClearConfirm}
          >
            <Trash2 className="h-3.5 w-3.5 lg:h-4 lg:w-4 text-cw-danger" aria-hidden="true" />
          </Button>
        </div>
        <Button variant="primary" size="md" fullWidth className="cw-compact-btn flex-1 min-w-0" onClick={onSave}>
          <Check className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">Сохранить</span>
        </Button>
      </div>
    </Panel>
  );
}
