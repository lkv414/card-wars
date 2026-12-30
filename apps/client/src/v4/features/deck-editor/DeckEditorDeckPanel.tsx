import { useMemo, useState } from 'react';
import { catalog } from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { Check, Grid, List, Minus, Plus, Sparkles, Trash2 } from 'lucide-react';
import { auditDeckAgainstPool, getEffectiveCopyLimit } from '../../../decks';
import { CardImage } from '../../shared/media';
import { Button, Input, Panel } from '../../shared/ui';
import { computeDeckSummary } from '../decks/deckSummary';

export interface DeckEditorDeckPanelProps {
  name: string;
  cardsList: string[];
  minDeckSize?: number;
  unplayableCount: number;
  isValid: boolean;
  physicalPoolLimits?: ReadonlyMap<string, number> | null;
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
  minDeckSize = CONFIG.deckSize,
  unplayableCount,
  isValid,
  physicalPoolLimits,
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
            {cardsList.length}/{minDeckSize}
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
          </div>
        </div>

        {/* Compact text-only deck summary */}
        <div className="cw-short-hide flex flex-col gap-1 rounded-md bg-cw-surface-input px-2.5 py-2 text-[11px] cw-tabular">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-cw-text-secondary truncate">
              {`Сущ. ${summary.creatures} · Закл. ${summary.spells} · Стр. ${summary.buildings}`}
            </span>
            <span className="shrink-0 font-bold text-cw-text">
              {`Ср. цена ${summary.avgCost.toFixed(1)}`}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 font-semibold text-cw-text-muted">
            <span>Кривая цены</span>
            <span className="font-bold text-cw-text-secondary">
              {`0:${summary.curve.c0} · 1:${summary.curve.c1} · 2:${summary.curve.c2} · 3+:${summary.curve.c3p}`}
            </span>
          </div>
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
