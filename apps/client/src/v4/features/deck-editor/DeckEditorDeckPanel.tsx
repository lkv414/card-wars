import { useMemo, useState } from 'react';
import { catalog } from '@card-wars/content';
import { CONFIG } from '@card-wars/protocol';
import { Check, Grid, List, Minus, Plus, Sparkles, Trash2 } from 'lucide-react';
import { CardImage } from '../../shared/media';
import { Button, Input, Panel } from '../../shared/ui';
import { computeDeckSummary } from '../decks/deckSummary';

export interface DeckEditorDeckPanelProps {
  name: string;
  cardsList: string[];
  unplayableCount: number;
  isValid: boolean;
  onNameChange: (name: string) => void;
  onAddCard: (cardId: string) => void;
  onRemoveOne: (cardId: string) => void;
  onInspectCard: (cardId: string) => void;
  onOpenSmartFill: () => void;
  onOpenClearConfirm: () => void;
  onSave: () => void;
}

export function DeckEditorDeckPanel({
  name,
  cardsList,
  unplayableCount,
  isValid,
  onNameChange,
  onAddCard,
  onRemoveOne,
  onInspectCard,
  onOpenSmartFill,
  onOpenClearConfirm,
  onSave,
}: DeckEditorDeckPanelProps) {
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  const summary = useMemo(() => computeDeckSummary(cardsList), [cardsList]);
  const grouped = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of cardsList) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return [...map.entries()]
      .map(([cardId, qty]) => ({ cardId, qty, card: catalog.getCard(cardId) }))
      .sort(
        (a, b) =>
          (a.card?.cost ?? 0) - (b.card?.cost ?? 0) ||
          (a.card?.name ?? a.cardId).localeCompare(b.card?.name ?? b.cardId, 'ru'),
      );
  }, [cardsList]);

  return (
    <Panel padding="sm" className="flex flex-col gap-3 h-full min-h-0 overflow-hidden">
      <div className="flex flex-col gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <Input
            compact
            maxLength={40}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder="Название колоды"
            aria-label="Название колоды"
          />
          <span
            className={`shrink-0 rounded-sm px-2.5 py-1.5 text-xs font-bold cw-tabular ${
              isValid
                ? 'bg-cw-success/20 text-cw-success border border-cw-success/40'
                : 'bg-cw-surface-input text-cw-text-secondary border border-cw-border'
            }`}
          >
            {cardsList.length}/{CONFIG.deckSize}
          </span>
        </div>

        {/* Live composition + avg cost + mana curve line */}
        <p className="m-0 rounded-md bg-cw-surface-input px-2.5 py-2 text-[11px] font-bold text-cw-text-secondary cw-tabular leading-snug">
          {summary.line}
        </p>

        {unplayableCount > 0 && (
          <p className="m-0 text-xs font-semibold text-cw-warning cw-tabular">
            Нет подходящей земли для {unplayableCount} карт
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-cw-text-muted">Карты в колоде</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Списком"
              onClick={() => setViewMode('list')}
              className={`rounded-sm p-1.5 cursor-pointer ${
                viewMode === 'list' ? 'bg-cw-secondary text-cw-text' : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Сеткой"
              onClick={() => setViewMode('grid')}
              className={`rounded-sm p-1.5 cursor-pointer ${
                viewMode === 'grid' ? 'bg-cw-secondary text-cw-text' : 'text-cw-text-muted hover:text-cw-text'
              }`}
            >
              <Grid className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="cw-scroll flex-1 min-h-0 pr-1">
        {grouped.length === 0 ? (
          <p className="py-10 text-center text-xs font-semibold text-cw-text-muted m-0">
            Нажимайте на карты в каталоге, чтобы собрать колоду.
          </p>
        ) : viewMode === 'list' ? (
          <div className="flex flex-col gap-1">
            {grouped.map(({ cardId, qty, card }) => (
              <div
                key={cardId}
                className="flex items-center gap-2 rounded-md bg-cw-surface-input px-2 py-1.5"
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
                  <span className="w-4 text-center text-xs font-bold text-cw-text cw-tabular">
                    {qty}
                  </span>
                  <button
                    type="button"
                    disabled={qty >= CONFIG.copyLimit}
                    aria-label={`Добавить ещё ${card?.name ?? cardId}`}
                    onClick={() => onAddCard(cardId)}
                    className="flex h-6 w-6 items-center justify-center rounded-sm bg-cw-secondary text-cw-text hover:bg-cw-secondary-hover disabled:opacity-35 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            {grouped.map(({ cardId, qty, card }) => (
              <div key={cardId} className="relative rounded-md overflow-hidden border border-cw-border bg-cw-surface-input">
                <button
                  type="button"
                  onClick={() => onRemoveOne(cardId)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onInspectCard(cardId);
                  }}
                  className="w-full cursor-pointer"
                  title="Нажмите, чтобы убрать копию"
                >
                  <CardImage
                    src={card?.image}
                    alt={card?.name ?? cardId}
                    quality="thumb"
                    className="w-full aspect-[63/89]"
                  />
                </button>
                <span className="absolute bottom-1 right-1 rounded-sm bg-cw-surface/90 px-1 py-0.5 text-[10px] font-bold text-cw-text cw-tabular">
                  ×{qty}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Action footer */}
      <div className="flex flex-col gap-2 pt-2 border-t border-cw-border shrink-0">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" className="flex-1" onClick={onOpenSmartFill}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Умная сборка
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={cardsList.length === 0}
            aria-label="Очистить колоду"
            onClick={onOpenClearConfirm}
          >
            <Trash2 className="h-4 w-4 text-cw-danger" aria-hidden="true" />
          </Button>
        </div>
        <Button variant="primary" size="md" fullWidth onClick={onSave}>
          <Check className="h-4 w-4" aria-hidden="true" />
          Сохранить
        </Button>
      </div>
    </Panel>
  );
}
