import { useEffect, useRef, useState } from 'react';
import { catalog } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import { CardImage } from '../../shared/media';
import { useConnectionStore, type ZoomedCardState } from '../../stores';

interface LastActionEntry {
  id: number;
  actorName: string;
  actionLabel: string;
  cardId: string;
  isHero: boolean;
}

const DISPLAY_MS = 3200;

export interface LastActionBannerProps {
  view: PlayerView;
  onInspect: (info: ZoomedCardState) => void;
}

/**
 * Compact floating banner showing the latest opponent card/spell/floop/hero play
 * so fast bot or online turns stay immediately readable. Clicking inspects the card.
 */
export function LastActionBanner({ view, onInspect }: LastActionBannerProps) {
  const eventsLog = useConnectionStore((s) => s.eventsLog);
  const lastEventsSeq = useConnectionStore((s) => s.lastEventsSeq);

  const seenSeqRef = useRef<number>(lastEventsSeq);
  const nextIdRef = useRef<number>(1);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [entry, setEntry] = useState<LastActionEntry | null>(null);

  useEffect(() => {
    const delta = lastEventsSeq - seenSeqRef.current;
    if (delta <= 0) return;
    seenSeqRef.current = lastEventsSeq;

    const fresh = eventsLog.slice(Math.max(0, eventsLog.length - delta));
    let latest: LastActionEntry | null = null;

    for (const ev of fresh) {
      if (ev.type === 'card_played' && ev.player !== view.me) {
        latest = {
          id: nextIdRef.current++,
          actorName: view.players[ev.player]?.nickname ?? ev.player,
          actionLabel: 'Сыграл карту',
          cardId: ev.cardId,
          isHero: false,
        };
      } else if (ev.type === 'companion_played' && ev.player !== view.me) {
        latest = {
          id: nextIdRef.current++,
          actorName: view.players[ev.player]?.nickname ?? ev.player,
          actionLabel: 'Выставил компаньона',
          cardId: ev.cardId,
          isHero: false,
        };
      } else if (ev.type === 'spell_cast' && ev.player !== view.me) {
        latest = {
          id: nextIdRef.current++,
          actorName: view.players[ev.player]?.nickname ?? ev.player,
          actionLabel: 'Применил заклинание',
          cardId: ev.cardId,
          isHero: false,
        };
      } else if (ev.type === 'floop_used' && ev.player !== view.me) {
        latest = {
          id: nextIdRef.current++,
          actorName: view.players[ev.player]?.nickname ?? ev.player,
          actionLabel: 'Активировал Флюп',
          cardId: ev.cardId,
          isHero: false,
        };
      } else if (ev.type === 'hero_ability_used' && ev.player !== view.me) {
        const heroId = view.players[ev.player]?.heroId;
        if (heroId) {
          latest = {
            id: nextIdRef.current++,
            actorName: view.players[ev.player]?.nickname ?? ev.player,
            actionLabel: 'Способность героя',
            cardId: heroId,
            isHero: true,
          };
        }
      }
    }

    if (latest) {
      setEntry(latest);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setEntry(null);
        timerRef.current = null;
      }, DISPLAY_MS);
    }
  }, [eventsLog, lastEventsSeq, view]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!entry) return null;

  const meta = entry.isHero ? catalog.getHero(entry.cardId) : catalog.getCard(entry.cardId);
  const title = meta?.name ?? entry.cardId;
  const subText = entry.isHero
    ? (catalog.getHero(entry.cardId)?.ability?.text ?? '')
    : (catalog.getCard(entry.cardId)?.abilities?.[0]?.text ??
      catalog.getCard(entry.cardId)?.description ??
      '');

  return (
    <button
      key={entry.id}
      type="button"
      onClick={() => onInspect({ cardId: entry.cardId, isHero: entry.isHero })}
      title="Нажмите, чтобы увеличить карту"
      className="pointer-events-auto absolute left-3 top-2 z-20 flex max-w-[min(280px,46vw)] items-center gap-2 rounded-lg border border-cw-border/50 bg-cw-surface-container/92 p-1.5 text-left text-cw-text shadow-cw-panel backdrop-blur-xs hover:border-cw-focus cursor-pointer transition-colors"
    >
      <CardImage
        src={meta?.image}
        alt={title}
        quality="thumb"
        className="h-12 w-9 shrink-0 rounded-sm border border-cw-border"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[10px] font-bold text-cw-primary">
          {entry.actorName} · {entry.actionLabel}
        </div>
        <div className="truncate text-xs font-bold text-cw-text">{title}</div>
        {subText && (
          <div className="truncate text-[10px] text-cw-text-secondary">{subText}</div>
        )}
      </div>
    </button>
  );
}
