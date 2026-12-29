import { useEffect, useRef } from 'react';
import { useConnectionStore, useProfileStore } from '../../stores';
import { computeMatchSummaryStats } from './matchSummaryStats';

/**
 * Tracks cards played by the local player throughout a match and records one
 * CRDT G-Counter stats update when `view.status === 'finished'`.
 */
export function useMatchStatsTracker(): void {
  const view = useConnectionStore((s) => s.view);
  const mode = useConnectionStore((s) => s.mode);
  const eventsLog = useConnectionStore((s) => s.eventsLog);
  const lastEventsSeq = useConnectionStore((s) => s.lastEventsSeq);

  const playedRef = useRef<string[]>([]);
  const processedSeqRef = useRef<number>(0);
  const recordedMatchKeyRef = useRef<string | null>(null);
  const prevStatusRef = useRef<string | null>(null);

  useEffect(() => {
    if (!view) {
      playedRef.current = [];
      processedSeqRef.current = 0;
      recordedMatchKeyRef.current = null;
      prevStatusRef.current = null;
      return;
    }

    if (prevStatusRef.current === 'finished' && view.status !== 'finished') {
      playedRef.current = [];
      processedSeqRef.current = lastEventsSeq;
      recordedMatchKeyRef.current = null;
    }
    prevStatusRef.current = view.status;

    const delta = lastEventsSeq - processedSeqRef.current;
    if (delta > 0) {
      const sliceCount = Math.min(delta, eventsLog.length);
      const fresh = eventsLog.slice(eventsLog.length - sliceCount);
      for (const ev of fresh) {
        if (
          (ev.type === 'card_played' || ev.type === 'spell_cast' || ev.type === 'companion_played') &&
          ev.player === view.me
        ) {
          playedRef.current.push(ev.cardId);
        }
      }
      processedSeqRef.current = lastEventsSeq;
    }

    if (view.status === 'finished') {
      const matchKey = `${view.me}:${view.turn}:${view.round}:${view.finishReason ?? ''}:${(view.winners ?? []).join(',')}`;
      if (recordedMatchKeyRef.current !== matchKey) {
        recordedMatchKeyRef.current = matchKey;
        const myHeroId = view.players[view.me]?.heroId;
        if (myHeroId) {
          const won = Boolean(view.winners?.includes(view.me));
          const summary = computeMatchSummaryStats(eventsLog, view.me);
          useProfileStore.getState().recordMatch({
            mode: mode === 'online' ? 'online' : 'bots',
            heroId: myHeroId,
            won,
            playedCardIds: playedRef.current,
            matchId: matchKey,
            playedAt: Date.now(),
            rounds: view.round,
            enemyHeroDamage: summary.enemyHeroDamage,
            remainingLives: view.players[view.me]?.lives ?? 0,
          });
        }
      }
    }
  }, [eventsLog, lastEventsSeq, mode, view]);
}
