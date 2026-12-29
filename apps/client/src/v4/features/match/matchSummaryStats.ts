import type { GameEvent } from '@card-wars/protocol';

export interface MatchSummaryStats {
  myCardsPlayed: number;
  mySpellsCast: number;
  myFloops: number;
  enemyHeroDamage: number;
  creaturesDestroyed: number;
  mvpCardId: string | null;
  mvpCardUses: number;
}

/**
 * Computes per-match summary statistics from the public event log starting at
 * the latest `match_started` event (safe across rematches).
 */
export function computeMatchSummaryStats(
  events: readonly GameEvent[],
  me: string,
): MatchSummaryStats {
  let startIdx = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type === 'match_started') {
      startIdx = i + 1;
      break;
    }
  }

  let myCardsPlayed = 0;
  let mySpellsCast = 0;
  let myFloops = 0;
  let enemyHeroDamage = 0;
  let creaturesDestroyed = 0;
  const usage = new Map<string, number>();

  for (let i = startIdx; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;

    if (
      (ev.type === 'card_played' || ev.type === 'spell_cast' || ev.type === 'companion_played') &&
      ev.player === me
    ) {
      myCardsPlayed += 1;
      if (ev.type === 'spell_cast') mySpellsCast += 1;
      usage.set(ev.cardId, (usage.get(ev.cardId) ?? 0) + 1);
    } else if (ev.type === 'floop_used' && ev.player === me) {
      myFloops += 1;
      usage.set(ev.cardId, (usage.get(ev.cardId) ?? 0) + 1);
    } else if (ev.type === 'damage_dealt' && ev.targetPlayer !== null && ev.targetPlayer !== me) {
      enemyHeroDamage += Math.max(0, ev.toTarget);
    } else if (ev.type === 'creature_destroyed') {
      creaturesDestroyed += 1;
    }
  }

  let mvpCardId: string | null = null;
  let mvpCardUses = 0;
  for (const [cardId, count] of usage.entries()) {
    if (count > mvpCardUses) {
      mvpCardId = cardId;
      mvpCardUses = count;
    }
  }

  return {
    myCardsPlayed,
    mySpellsCast,
    myFloops,
    enemyHeroDamage,
    creaturesDestroyed,
    mvpCardId,
    mvpCardUses,
  };
}
