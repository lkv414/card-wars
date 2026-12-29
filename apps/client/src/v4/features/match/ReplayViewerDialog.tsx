import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Shield, Snowflake } from 'lucide-react';
import { catalog } from '@card-wars/content';
import { LAND_META } from '../../../decks/landImages';
import { CardImage } from '../../shared/media';
import { Button, Dialog } from '../../shared/ui';
import type { SavedReplay } from './replayStorage';

const PHASE_LABELS: Record<'draw' | 'main' | 'combat', string> = {
  draw: 'Добор',
  main: 'Основная',
  combat: 'Бой',
};

export interface ReplayViewerDialogProps {
  replay: SavedReplay | null;
  onClose: () => void;
}

/**
 * Step-by-step 2D tactical replay viewer for locally recorded matches.
 * Zero private opponent hand info is stored or displayed.
 */
export function ReplayViewerDialog({ replay, onClose }: ReplayViewerDialogProps) {
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fast, setFast] = useState(false);

  useEffect(() => {
    setFrameIdx(0);
    setPlaying(false);
  }, [replay?.id]);

  const totalFrames = replay?.frames.length ?? 0;

  useEffect(() => {
    if (!playing || totalFrames <= 1) return;
    const id = window.setInterval(() => {
      setFrameIdx((prev) => {
        if (prev + 1 >= totalFrames) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, fast ? 550 : 1100);
    return () => window.clearInterval(id);
  }, [fast, playing, totalFrames]);

  const frame = replay?.frames[Math.min(frameIdx, Math.max(0, totalFrames - 1))] ?? null;

  return (
    <Dialog
      open={Boolean(replay)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Повтор матча"
      className="w-[min(96vw,860px)]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              disabled={frameIdx <= 0}
              aria-label="Предыдущий кадр"
              onClick={() => {
                setPlaying(false);
                setFrameIdx((i) => Math.max(0, i - 1));
              }}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={totalFrames <= 1}
              onClick={() => {
                if (frameIdx + 1 >= totalFrames) setFrameIdx(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? (
                <>
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Пауза
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Пуск
                </>
              )}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={frameIdx + 1 >= totalFrames}
              aria-label="Следующий кадр"
              onClick={() => {
                setPlaying(false);
                setFrameIdx((i) => Math.min(totalFrames - 1, i + 1));
              }}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="cw-tabular"
              onClick={() => setFast((f) => !f)}
            >
              {fast ? '2×' : '1×'}
            </Button>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Закрыть
          </Button>
        </div>
      }
    >
      {!replay || !frame ? (
        <p className="m-0 py-8 text-center text-sm text-cw-text-muted">Кадры повтора отсутствуют.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Timeline scrubber */}
          <div className="flex flex-col gap-1.5 rounded-lg border border-cw-border bg-cw-surface-input p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
              <span className="text-cw-text cw-tabular">
                Кадр {frameIdx + 1} / {totalFrames} · Раунд {frame.round} · {PHASE_LABELS[frame.phase]}
              </span>
              <span className="text-cw-text-muted">
                Ходит: {frame.players.find((p) => p.id === frame.activePlayer)?.nickname ?? '—'}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0, totalFrames - 1)}
              value={frameIdx}
              onChange={(e) => {
                setPlaying(false);
                setFrameIdx(Number(e.target.value));
              }}
              aria-label="Позиция повтора"
              className="w-full accent-cw-primary cursor-pointer"
            />
          </div>

          {/* Tactical 2D snapshots per player */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {frame.players.map((p) => {
              const hero = catalog.getHero(p.heroId);
              const hpPct = p.maxLives > 0 ? Math.max(0, Math.min(100, (p.lives / p.maxLives) * 100)) : 0;
              const isActive = frame.activePlayer === p.id;
              return (
                <div
                  key={p.id}
                  className={`flex flex-col gap-2 rounded-lg border p-2.5 ${
                    isActive ? 'border-cw-primary bg-cw-surface-elevated' : 'border-cw-border bg-cw-surface-input'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <CardImage
                      src={hero?.image}
                      alt={hero?.name ?? p.heroId}
                      quality="thumb"
                      className="h-10 w-8 shrink-0 rounded-sm border border-cw-border"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-xs font-bold">
                        <span className="truncate text-cw-text">{p.nickname}</span>
                        <span className="shrink-0 cw-tabular text-cw-text-secondary">
                          {p.lives}/{p.maxLives}♥ · {p.actions} ОД
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-cw-surface-container">
                        <div className="h-full bg-cw-danger" style={{ width: `${hpPct}%` }} />
                      </div>
                      <div className="mt-0.5 text-[10px] font-semibold text-cw-text-muted cw-tabular">
                        Рука: {p.handCount} · Колода: {p.deckCount} · Сброс: {p.discardCount}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {p.zones.map((z, zIdx) => {
                      const crMeta = z.creature ? catalog.getCard(z.creature.cardId) : undefined;
                      const bMeta = z.buildingCardId ? catalog.getCard(z.buildingCardId) : undefined;
                      return (
                        <div
                          key={zIdx}
                          className={`flex flex-col gap-1 rounded-md border p-1 min-h-[76px] ${
                            z.frozen
                              ? 'border-sky-400/60 bg-sky-950/30'
                              : 'border-cw-border bg-cw-surface-container'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[9px] font-bold text-cw-text-muted">
                            <span className="truncate">{LAND_META[z.landType]?.shortLabel ?? z.landType}</span>
                            {z.frozen && <Snowflake className="h-2.5 w-2.5 text-sky-300 shrink-0" aria-hidden="true" />}
                          </div>

                          {z.creature ? (
                            <div className="flex flex-col gap-0.5">
                              <CardImage
                                src={crMeta?.image}
                                alt={crMeta?.name ?? z.creature.cardId}
                                quality="thumb"
                                className={`w-full aspect-[63/89] rounded-sm ${z.creature.flipped ? 'opacity-65 rotate-90 scale-75' : ''}`}
                              />
                              <div className="flex items-center justify-between text-[9px] font-bold cw-tabular">
                                <span className="text-cw-danger">{z.creature.attack}</span>
                                {z.creature.shield > 0 && (
                                  <span className="inline-flex items-center text-sky-300">
                                    <Shield className="h-2.5 w-2.5" aria-hidden="true" />
                                    {z.creature.shield}
                                  </span>
                                )}
                                <span className="text-cw-success">
                                  {Math.max(0, z.creature.defense - z.creature.damage)}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="flex-1 flex items-center justify-center text-[9px] text-cw-text-muted">
                              Пусто
                            </div>
                          )}

                          {bMeta && (
                            <div className="truncate rounded bg-cw-surface-input px-1 py-0.5 text-[8px] font-bold text-cw-text-secondary" title={bMeta.name}>
                              {bMeta.name}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {frame.lastLog && (
            <div className="rounded-md border border-cw-border bg-cw-surface-input px-3 py-2 text-xs font-semibold text-cw-text-secondary">
              {frame.lastLog}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
