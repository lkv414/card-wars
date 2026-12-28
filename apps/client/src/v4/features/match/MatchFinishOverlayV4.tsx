import { Download, Home, RotateCcw, Trophy } from 'lucide-react';
import type { PlayerView } from '@card-wars/protocol';
import { Button, Dialog } from '../../shared/ui';

const REASON_LABELS: Record<NonNullable<PlayerView['finishReason']>, string> = {
  elimination: 'Все соперники повержены',
  surrender: 'Соперник сдался',
  disconnect: 'Потеряно соединение с соперником',
};

export function MatchFinishOverlayV4({
  view,
  canRematch,
  onRematch,
  onExitToMenu,
}: {
  view: PlayerView;
  canRematch: boolean;
  onRematch: () => void;
  onExitToMenu: () => void;
}) {
  if (view.status !== 'finished') return null;

  const won = Boolean(view.winners?.includes(view.me));
  const winnerNames = (view.winners ?? [])
    .map((id) => view.players[id]?.nickname ?? id)
    .join(', ');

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
      className="w-[min(92vw,420px)] text-center"
    >
      <div className="flex flex-col items-center gap-4 py-2">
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

        <div className="flex w-full flex-col gap-2">
          {canRematch && (
            <Button variant="primary" size="md" fullWidth onClick={onRematch}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Реванш
            </Button>
          )}
          <div className="grid grid-cols-2 gap-2">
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
