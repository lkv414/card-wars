import { useMemo } from 'react';
import { Download, Home, Play, RotateCcw, Trophy } from 'lucide-react';
import { catalog } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import { CardImage } from '../../shared/media';
import { Button, Dialog } from '../../shared/ui';
import { useConnectionStore } from '../../stores';
import { computeMatchSummaryStats } from './matchSummaryStats';

const REASON_LABELS: Record<NonNullable<PlayerView['finishReason']>, string> = {
  elimination: 'Все соперники повержены',
  surrender: 'Соперник сдался',
  disconnect: 'Потеряно соединение с соперником',
};

export function MatchFinishOverlayV4({
  view,
  canRematch,
  onRematch,
  onOpenReplay,
  onExitToMenu,
}: {
  view: PlayerView;
  canRematch: boolean;
  onRematch: () => void;
  onOpenReplay?: () => void;
  onExitToMenu: () => void;
}) {
  const eventsLog = useConnectionStore((s) => s.eventsLog);
  const stats = useMemo(
    () => (view.status === 'finished' ? computeMatchSummaryStats(eventsLog, view.me) : null),
    [eventsLog, view.me, view.status],
  );

  if (view.status !== 'finished') return null;

  const won = Boolean(view.winners?.includes(view.me));
  const winnerNames = (view.winners ?? [])
    .map((id) => view.players[id]?.nickname ?? id)
    .join(', ');
  const mvpCard = stats?.mvpCardId ? catalog.getCard(stats.mvpCardId) : undefined;

  const downloadJournal = () => {
    const blob = new Blob([view.journal.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `card-wars-match-r${view.round}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog
      open
      onOpenChange={() => {}}
      hideClose
      ariaLabel={won ? 'Победа' : 'Поражение'}
      className="w-[min(92vw,440px)] text-center"
    >
      <div className="flex flex-col items-center gap-3.5 py-1.5">
        <div
          className={
            won
              ? 'flex h-14 w-14 items-center justify-center rounded-full bg-cw-primary/20 text-cw-primary'
              : 'flex h-14 w-14 items-center justify-center rounded-full bg-cw-secondary text-cw-text-muted'
          }
        >
          <Trophy className="h-7 w-7" aria-hidden="true" />
        </div>

        <div>
          <h2 className="m-0 font-display text-2xl font-bold text-cw-text">
            {won ? 'Победа!' : 'Поражение'}
          </h2>
          {view.finishReason && (
            <p className="mt-1 mb-0 text-sm text-cw-text-secondary">
              {REASON_LABELS[view.finishReason]}
            </p>
          )}
        </div>

        <div className="grid w-full grid-cols-2 gap-2 rounded-lg border border-cw-border bg-cw-surface-input p-3 text-xs">
          <div>
            <div className="text-cw-text-muted">Победитель</div>
            <div className="mt-0.5 font-bold text-cw-text truncate">{winnerNames || '—'}</div>
          </div>
          <div>
            <div className="text-cw-text-muted">Раундов / Ходов</div>
            <div className="mt-0.5 font-bold text-cw-text cw-tabular">
              {view.round} / {view.turn}
            </div>
          </div>
        </div>

        {stats && (
          <div className="grid w-full grid-cols-3 gap-2 rounded-lg border border-cw-border bg-cw-surface-input/70 p-2.5 text-xs">
            <div>
              <div className="text-cw-text-muted text-[10px]">Карт сыграно</div>
              <div className="mt-0.5 text-sm font-bold text-cw-text cw-tabular">
                {stats.myCardsPlayed}
              </div>
            </div>
            <div>
              <div className="text-cw-text-muted text-[10px]">Урон героям</div>
              <div className="mt-0.5 text-sm font-bold text-cw-text cw-tabular">
                {stats.enemyHeroDamage}
              </div>
            </div>
            <div>
              <div className="text-cw-text-muted text-[10px]">Уничтожено</div>
              <div className="mt-0.5 text-sm font-bold text-cw-text cw-tabular">
                {stats.creaturesDestroyed}
              </div>
            </div>
          </div>
        )}

        {mvpCard && stats && stats.mvpCardUses > 0 && (
          <div className="flex w-full items-center gap-2.5 rounded-lg border border-cw-border bg-cw-surface-input p-2 text-left">
            <CardImage
              src={mvpCard.image}
              alt={mvpCard.name}
              quality="thumb"
              className="h-12 w-9 shrink-0 rounded-sm border border-cw-border"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-bold uppercase tracking-wide text-cw-primary">
                Карта матча
              </div>
              <div className="truncate text-xs font-bold text-cw-text">{mvpCard.name}</div>
            </div>
            <span className="shrink-0 rounded bg-cw-secondary px-2 py-0.5 text-xs font-bold text-cw-text cw-tabular">
              ×{stats.mvpCardUses}
            </span>
          </div>
        )}

        <div className="flex w-full flex-col gap-2">
          {canRematch && (
            <Button variant="primary" size="md" fullWidth onClick={onRematch}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Реванш
            </Button>
          )}
          <div className={`grid gap-2 ${onOpenReplay ? 'grid-cols-3' : 'grid-cols-2'}`}>
            {onOpenReplay && (
              <Button variant="secondary" size="sm" onClick={onOpenReplay}>
                <Play className="h-4 w-4" aria-hidden="true" />
                Повтор
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={downloadJournal}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Журнал
            </Button>
            <Button variant="secondary" size="sm" onClick={onExitToMenu}>
              <Home className="h-4 w-4" aria-hidden="true" />
              В меню
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
