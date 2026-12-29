import { useEffect, useRef } from 'react';
import { useConnectionStore } from '../../stores';
import { captureReplayFrame, saveReplay, type ReplayFrame, type SavedReplay } from './replayStorage';

const MAX_FRAMES = 90;

/**
 * Records deduplicated public board frames during a match and persists a
 * compact replay in IndexedDB when `view.status === 'finished'`.
 * Returns the latest replay ID so the finish overlay can open it directly.
 */
export function useMatchReplayRecorder(): string | null {
  const view = useConnectionStore((s) => s.view);
  const mode = useConnectionStore((s) => s.mode);

  const framesRef = useRef<ReplayFrame[]>([]);
  const lastSigRef = useRef<string>('');
  const prevStatusRef = useRef<string | null>(null);
  const savedMatchKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!view) {
      framesRef.current = [];
      lastSigRef.current = '';
      prevStatusRef.current = null;
      savedMatchKeyRef.current = null;
      return;
    }

    if (prevStatusRef.current === 'finished' && view.status !== 'finished') {
      framesRef.current = [];
      lastSigRef.current = '';
      savedMatchKeyRef.current = null;
    }
    prevStatusRef.current = view.status;

    const frame = captureReplayFrame(view);
    const sig = JSON.stringify({
      t: frame.turn,
      r: frame.round,
      p: frame.phase,
      a: frame.activePlayer,
      hp: frame.players.map((p) => `${p.lives}/${p.actions}/${p.handCount}`),
      z: frame.players.map((p) =>
        p.zones.map((z) => `${z.frozen ? 1 : 0}${z.creature?.cardId ?? ''}${z.creature?.damage ?? ''}${z.buildingCardId ?? ''}`),
      ),
    });

    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig;
      if (framesRef.current.length >= MAX_FRAMES) {
        framesRef.current = [...framesRef.current.slice(1), frame];
      } else {
        framesRef.current.push(frame);
      }
    }

    if (view.status === 'finished') {
      const matchKey = `${view.me}:${view.turn}:${view.round}:${view.finishReason ?? ''}:${(view.winners ?? []).join(',')}`;
      if (savedMatchKeyRef.current !== matchKey) {
        savedMatchKeyRef.current = matchKey;
        const replay: SavedReplay = {
          id: matchKey,
          savedAt: Date.now(),
          mode: mode === 'online' ? 'online' : 'bots',
          me: view.me,
          winners: [...(view.winners ?? [])],
          finishReason: view.finishReason,
          players: view.order.map((pid) => ({
            id: pid,
            nickname: view.players[pid]?.nickname ?? pid,
            heroId: view.players[pid]?.heroId ?? '',
          })),
          frames: [...framesRef.current],
        };
        void saveReplay(replay);
      }
    }
  }, [mode, view]);

  if (!view || view.status !== 'finished') return null;
  return `${view.me}:${view.turn}:${view.round}:${view.finishReason ?? ''}:${(view.winners ?? []).join(',')}`;
}
