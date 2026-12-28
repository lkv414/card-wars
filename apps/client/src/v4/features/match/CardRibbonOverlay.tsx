import { useState } from 'react';
import { Eye, EyeOff, Minus, Plus } from 'lucide-react';
import { catalog } from '@card-wars/content';
import type { PlayerView, TargetChoice } from '@card-wars/protocol';
import type { TargetAsk } from '../../../game/targeting';
import { CardImage } from '../../shared/media';
import { Button, Input } from '../../shared/ui';
import type { ZoomedCardState } from '../../stores';

export interface CardRibbonOverlayProps {
  view: PlayerView;
  activeAsk: TargetAsk | null;
  validCandidates: TargetChoice[];
  onKeepHand: () => void;
  onMulligan: () => void;
  onPickTarget: (choice: TargetChoice) => void;
  onChooseWord: (word: string) => void;
  onInspect: (info: ZoomedCardState) => void;
}

const RIBBON_ASK_KINDS = new Set([
  'peek_card',
  'revealed_card',
  'own_discard_card',
  'any_discard_card',
]);

/**
 * Lightweight floating UNO-style ribbon ONLY for non-board zones:
 * - Mulligan phase (`keep_hand` / `mulligan`)
 * - Non-board card picks (`peek_card`, `revealed_card`, `own_discard_card`, `any_discard_card`)
 * - Rare fallback steppers when 3D diegetic plates don't fit (`choose_option > 5`, `amount range > 6`, `choose_word`)
 */
export function CardRibbonOverlay({
  view,
  activeAsk,
  validCandidates,
  onKeepHand,
  onMulligan,
  onPickTarget,
  onChooseWord,
  onInspect,
}: CardRibbonOverlayProps) {
  const [minimized, setMinimized] = useState(false);
  const [word, setWord] = useState('');
  const [amountVal, setAmountVal] = useState<number | null>(null);

  const me = view.players[view.me];

  // Mulligan phase ribbon
  if (view.status === 'mulligan' && me) {
    const decided = me.mulliganDecision !== null;
    if (minimized) {
      return (
        <div className="fixed left-1/2 top-14 z-30 -translate-x-1/2">
          <Button variant="secondary" size="sm" onClick={() => setMinimized(false)}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Показать стартовую руку
          </Button>
        </div>
      );
    }

    return (
      <div className="fixed left-1/2 top-1/2 z-30 flex max-w-[min(94vw,760px)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-4 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 p-5 shadow-cw-panel backdrop-blur-xs">
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            <h2 className="m-0 font-display text-lg font-bold text-cw-text">Стартовая рука</h2>
            <p className="m-0 text-xs text-cw-text-muted">
              {decided ? 'Ожидание остальных игроков...' : 'Оставьте руку или пересдайте один раз'}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setMinimized(true)}>
            <EyeOff className="h-4 w-4" aria-hidden="true" />
            Стол
          </Button>
        </div>

        <div className="flex max-w-full items-center gap-2 overflow-x-auto pb-1">
          {view.myHand.map((c) => {
            const meta = catalog.getCard(c.cardId);
            return (
              <button
                key={c.instanceId}
                type="button"
                onClick={() => onInspect({ cardId: c.cardId, instanceId: c.instanceId })}
                className="w-24 shrink-0 overflow-hidden rounded-lg border border-cw-border-strong bg-cw-surface-input shadow-cw-card hover:-translate-y-1 transition-transform cursor-pointer"
              >
                <CardImage
                  src={meta?.image}
                  alt={meta?.name ?? c.cardId}
                  quality="thumb"
                  className="aspect-[63/89] w-full"
                />
              </button>
            );
          })}
        </div>

        {!decided && (
          <div className="flex items-center gap-3">
            <Button variant="secondary" size="md" onClick={onMulligan}>
              Пересдать
            </Button>
            <Button variant="primary" size="md" onClick={onKeepHand}>
              Оставить руку
            </Button>
          </div>
        )}
      </div>
    );
  }

  // Non-board card picks (peek / revealed / discard)
  if (activeAsk && RIBBON_ASK_KINDS.has(activeAsk.kind)) {
    const validIds = new Set(
      validCandidates
        .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
        .map((c) => c.instanceId),
    );
    const pool =
      activeAsk.kind === 'peek_card'
        ? view.myPeek
        : activeAsk.kind === 'revealed_card'
          ? (view.revealed[view.me] ?? Object.values(view.revealed).flat())
          : activeAsk.kind === 'own_discard_card'
            ? (me?.discard ?? [])
            : view.order.flatMap((pid) => view.players[pid]?.discard ?? []);
    const items = pool.filter((c) => validIds.has(c.instanceId));

    if (minimized) {
      return (
        <div className="fixed left-1/2 top-14 z-30 -translate-x-1/2">
          <Button variant="secondary" size="sm" onClick={() => setMinimized(false)}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Показать выбор ({items.length})
          </Button>
        </div>
      );
    }

    return (
      <div className="fixed left-1/2 top-1/2 z-30 flex max-w-[min(92vw,780px)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 p-4 shadow-cw-panel backdrop-blur-xs">
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-sm font-bold text-cw-text">
            {activeAsk.label ?? 'Выберите карту'}
          </span>
          <Button variant="ghost" size="sm" onClick={() => setMinimized(true)}>
            <EyeOff className="h-4 w-4" aria-hidden="true" />
            Посмотреть стол
          </Button>
        </div>
        <div className="flex max-w-full items-center gap-2.5 overflow-x-auto py-1">
          {items.map((c) => {
            const meta = catalog.getCard(c.cardId);
            return (
              <button
                key={c.instanceId}
                type="button"
                onClick={() => onPickTarget({ kind: 'card', instanceId: c.instanceId })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onInspect({ cardId: c.cardId, instanceId: c.instanceId });
                }}
                className="w-24 shrink-0 overflow-hidden rounded-lg border-2 border-cw-border-strong hover:border-cw-focus hover:-translate-y-1.5 transition-transform bg-cw-surface-input shadow-cw-card cursor-pointer"
              >
                <CardImage
                  src={meta?.image}
                  alt={meta?.name ?? c.cardId}
                  quality="thumb"
                  className="aspect-[63/89] w-full"
                />
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Fallback for choose_option > 5
  if (activeAsk?.kind === 'choose_option' && activeAsk.options && activeAsk.options.length > 5) {
    return (
      <div className="fixed left-1/2 top-16 z-30 flex max-w-[min(92vw,640px)] -translate-x-1/2 flex-col gap-2 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 p-3 shadow-cw-panel">
        <div className="text-xs font-bold text-cw-text">{activeAsk.label ?? 'Выберите вариант'}</div>
        <div className="flex flex-wrap gap-1.5">
          {activeAsk.options.map((opt, idx) => (
            <Button
              key={idx}
              variant="secondary"
              size="sm"
              onClick={() => onPickTarget({ kind: 'option', option: opt })}
            >
              {opt}
            </Button>
          ))}
        </div>
      </div>
    );
  }

  // Fallback for amount with range > 6
  if (
    activeAsk?.kind === 'amount' &&
    activeAsk.min !== undefined &&
    activeAsk.max !== undefined &&
    activeAsk.max - activeAsk.min > 6
  ) {
    const val = Math.max(activeAsk.min, Math.min(activeAsk.max, amountVal ?? activeAsk.min));
    return (
      <div className="fixed left-1/2 top-16 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 px-3 py-2 shadow-cw-panel">
        <span className="text-xs font-bold text-cw-text">{activeAsk.label ?? 'Число'}</span>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setAmountVal(Math.max(activeAsk.min!, val - 1))}
        >
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <span className="w-8 text-center text-sm font-bold text-cw-text cw-tabular">{val}</span>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setAmountVal(Math.min(activeAsk.max!, val + 1))}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button variant="primary" size="sm" onClick={() => onPickTarget({ kind: 'amount', value: val })}>
          Готово
        </Button>
      </div>
    );
  }

  // Fallback for choose_word
  if (activeAsk?.kind === 'choose_word') {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onChooseWord(word);
          setWord('');
        }}
        className="fixed left-1/2 top-16 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 px-3 py-2 shadow-cw-panel"
      >
        <Input
          value={word}
          onChange={(e) => setWord(e.target.value)}
          placeholder="Введите слово..."
          className="h-9 w-48"
        />
        <Button type="submit" variant="primary" size="sm" disabled={!word.trim()}>
          Готово
        </Button>
      </form>
    );
  }

  return null;
}
