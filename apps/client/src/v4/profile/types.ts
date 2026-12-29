import type { DeckChest, SavedDeck } from '../../decks';

export interface SyncedValue<T> {
  value: T;
  updatedAt: number;
}

export interface SyncedDeck extends SavedDeck {
  updatedAt: number;
  deletedAt?: number;
}

export interface SyncedChest extends DeckChest {
  updatedAt: number;
  deletedAt?: number;
}

export interface MatchCounter {
  played: number;
  won: number;
}

export interface MatchHistoryEntry {
  id: string;
  playedAt: number;
  mode: 'online' | 'bots';
  heroId: string;
  won: boolean;
  rounds: number;
  cardsPlayed: number;
  enemyHeroDamage: number;
  remainingLives: number;
}

export interface DeviceStatsBucket {
  online: MatchCounter;
  bots: MatchCounter;
  cardPlays: Record<string, number>;
  heroMatches: Record<string, MatchCounter>;
  recentMatches?: MatchHistoryEntry[];
  bestWinStreak?: number;
  currentWinStreak?: number;
  clutchedOneHpWins?: number;
}

/**
 * Device-synced profile stored in IndexedDB (`cw-profile-v4`).
 * - Mutable entities (nickname, selectedDeckId, decks, chests, favorites) use LWW (`updatedAt`).
 * - Match & card/hero counters use per-device CRDT G-Counters (`Math.max` per deviceId) so offline
 *   mobile games and online desktop games merge cleanly without overwriting or double counting.
 */
export interface ProfileDocument {
  version: 1;
  deviceId: string;
  syncKey: string | null;
  nickname: SyncedValue<string>;
  selectedDeckId: SyncedValue<string | null>;
  decks: Record<string, SyncedDeck>;
  chests: Record<string, SyncedChest>;
  favorites: Record<string, SyncedValue<boolean>>;
  statsByDevice: Record<string, DeviceStatsBucket>;
}

export interface AggregatedStats {
  totalPlayed: number;
  totalWon: number;
  winRate: number;
  online: MatchCounter;
  bots: MatchCounter;
  favoriteCard: { cardId: string; plays: number } | null;
  favoriteHero: { heroId: string; played: number; won: number } | null;
  cardRanking: Array<{ cardId: string; plays: number }>;
  heroRanking: Array<{ heroId: string; played: number; won: number }>;
  uniqueCardsPlayed: number;
  uniqueHeroesPlayed: number;
  bestWinStreak: number;
  clutchedOneHpWins: number;
  recentMatches: MatchHistoryEntry[];
}

export interface RecordMatchStatsInput {
  mode: 'online' | 'bots';
  heroId: string;
  won: boolean;
  playedCardIds: string[];
  matchId?: string;
  playedAt?: number;
  rounds?: number;
  enemyHeroDamage?: number;
  remainingLives?: number;
}
