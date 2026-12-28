import { catalog } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import { CardImage } from '../../shared/media';
import { Dialog } from '../../shared/ui';
import type { ZoomedCardState } from '../../stores';

export function DiscardViewerDialog({
  view,
  playerId,
  onClose,
  onInspect,
}: {
  view: PlayerView;
  playerId: string | null;
  onClose: () => void;
  onInspect: (info: ZoomedCardState) => void;
}) {
  const player = playerId ? view.players[playerId] : null;
  const cards = player?.discard ?? [];

  return (
    <Dialog
      open={Boolean(playerId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={player ? `Сброс — ${player.nickname} (${cards.length})` : 'Сброс'}
      className="w-[min(94vw,680px)]"
    >
      {cards.length === 0 ? (
        <p className="m-0 py-6 text-center text-sm text-cw-text-muted">Сброс пуст</p>
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
          {cards.map((c) => {
            const meta = catalog.getCard(c.cardId);
            return (
              <button
                key={c.instanceId}
                type="button"
                onClick={() => onInspect({ cardId: c.cardId, instanceId: c.instanceId })}
                className="overflow-hidden rounded-lg border border-cw-border bg-cw-surface-input hover:border-cw-focus transition-colors cursor-pointer"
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
      )}
    </Dialog>
  );
}
