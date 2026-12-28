import { create } from 'zustand';
import type { DeckChest, SavedDeck } from '../../decks';
import {
  activeChestsOf,
  activeDecksOf,
  activeFavoriteIdsOf,
  aggregateStats,
  claimPairingCode,
  createDefaultProfile,
  createPairingCode,
  exportProfileJson,
  generateSyncKey,
  importProfileJson,
  loadProfileFromDb,
  recordMatchStats,
  saveProfileToDb,
  syncProfileWithServer,
  type AggregatedStats,
  type ProfileDocument,
  type RecordMatchStatsInput,
} from '../profile';

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';

export interface ProfileStore {
  profile: ProfileDocument;
  stats: AggregatedStats;
  hydrated: boolean;
  isOnline: boolean;
  syncStatus: SyncStatus;
  lastSyncedAt: number | null;
  syncError: string | null;

  hydrate: () => Promise<void>;
  setOnline: (online: boolean) => void;
  setNickname: (nickname: string) => void;
  setSelectedDeckId: (deckId: string | null) => void;
  upsertDeck: (deck: SavedDeck) => void;
  deleteDeck: (deckId: string) => void;
  upsertChest: (chest: DeckChest) => void;
  deleteChest: (chestId: string) => void;
  toggleFavorite: (cardId: string) => void;
  recordMatch: (input: RecordMatchStatsInput) => void;

  enableSync: () => Promise<void>;
  createPairCode: () => Promise<{ code: string; expiresAt: number }>;
  pairWithCode: (code: string) => Promise<void>;
  syncNow: () => Promise<void>;
  exportJson: () => string;
  importJson: (raw: string) => void;

  getActiveDecks: () => SavedDeck[];
  getActiveChests: () => DeckChest[];
  getFavoriteIds: () => string[];
}

function makeDefaultState() {
  const profile = createDefaultProfile();
  return {
    profile,
    stats: aggregateStats(profile.statsByDevice),
    hydrated: false,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    syncStatus: 'idle' as SyncStatus,
    lastSyncedAt: null as number | null,
    syncError: null as string | null,
  };
}

function commit(
  set: (partial: Partial<ProfileStore>) => void,
  nextProfile: ProfileDocument,
): void {
  const stats = aggregateStats(nextProfile.statsByDevice);
  set({ profile: nextProfile, stats });
  void saveProfileToDb(nextProfile);
}

export const useProfileStore = create<ProfileStore>((set, get) => ({
  ...makeDefaultState(),

  hydrate: async () => {
    const loaded = await loadProfileFromDb();
    set({
      profile: loaded,
      stats: aggregateStats(loaded.statsByDevice),
      hydrated: true,
    });
    if (loaded.syncKey && typeof navigator !== 'undefined' && navigator.onLine) {
      void get().syncNow();
    }
  },

  setOnline: (isOnline) => {
    set({ isOnline, syncStatus: isOnline ? get().syncStatus : 'offline' });
    if (isOnline && get().profile.syncKey) {
      void get().syncNow();
    }
  },

  setNickname: (raw) => {
    const value = raw.trim().slice(0, 20);
    if (!value) return;
    const prev = get().profile;
    commit(set, { ...prev, nickname: { value, updatedAt: Date.now() } });
  },

  setSelectedDeckId: (deckId) => {
    const prev = get().profile;
    commit(set, { ...prev, selectedDeckId: { value: deckId, updatedAt: Date.now() } });
  },

  upsertDeck: (deck) => {
    const prev = get().profile;
    commit(set, {
      ...prev,
      decks: {
        ...prev.decks,
        [deck.id]: { ...deck, updatedAt: Date.now(), deletedAt: undefined },
      },
    });
  },

  deleteDeck: (deckId) => {
    const prev = get().profile;
    const existing = prev.decks[deckId];
    if (!existing || existing.locked) return;
    const now = Date.now();
    commit(set, {
      ...prev,
      decks: {
        ...prev.decks,
        [deckId]: { ...existing, updatedAt: now, deletedAt: now },
      },
    });
  },

  upsertChest: (chest) => {
    const prev = get().profile;
    commit(set, {
      ...prev,
      chests: {
        ...prev.chests,
        [chest.id]: { ...chest, updatedAt: Date.now(), deletedAt: undefined },
      },
    });
  },

  deleteChest: (chestId) => {
    const prev = get().profile;
    const existing = prev.chests[chestId];
    if (!existing || existing.locked) return;
    const now = Date.now();
    const nextDecks = { ...prev.decks };
    for (const [id, d] of Object.entries(nextDecks)) {
      if (d.chestId === chestId) {
        nextDecks[id] = { ...d, chestId: null, updatedAt: now };
      }
    }
    commit(set, {
      ...prev,
      chests: {
        ...prev.chests,
        [chestId]: { ...existing, updatedAt: now, deletedAt: now },
      },
      decks: nextDecks,
    });
  },

  toggleFavorite: (cardId) => {
    const prev = get().profile;
    const cur = Boolean(prev.favorites[cardId]?.value);
    commit(set, {
      ...prev,
      favorites: {
        ...prev.favorites,
        [cardId]: { value: !cur, updatedAt: Date.now() },
      },
    });
  },

  recordMatch: (input) => {
    const next = recordMatchStats(get().profile, input);
    commit(set, next);
    if (next.syncKey && get().isOnline) {
      void get().syncNow();
    }
  },

  enableSync: async () => {
    const prev = get().profile;
    if (prev.syncKey) {
      await get().syncNow();
      return;
    }
    const next: ProfileDocument = { ...prev, syncKey: generateSyncKey() };
    commit(set, next);
    if (get().isOnline) {
      await get().syncNow();
    }
  },

  createPairCode: async () => {
    let key = get().profile.syncKey;
    if (!key) {
      key = generateSyncKey();
      commit(set, { ...get().profile, syncKey: key });
    }
    await get().syncNow();
    return createPairingCode(key);
  },

  pairWithCode: async (code) => {
    set({ syncStatus: 'syncing', syncError: null });
    try {
      const secret = await claimPairingCode(code);
      const nextLocal: ProfileDocument = { ...get().profile, syncKey: secret };
      const { doc, updatedAt } = await syncProfileWithServer(nextLocal);
      commit(set, doc);
      set({ syncStatus: 'synced', lastSyncedAt: updatedAt, syncError: null });
    } catch (err) {
      set({
        syncStatus: 'error',
        syncError: err instanceof Error ? err.message : 'Не удалось подключить устройство',
      });
      throw err;
    }
  },

  syncNow: async () => {
    const doc = get().profile;
    if (!doc.syncKey) return;
    if (!get().isOnline) {
      set({ syncStatus: 'offline' });
      return;
    }
    set({ syncStatus: 'syncing', syncError: null });
    try {
      const { doc: merged, updatedAt } = await syncProfileWithServer(doc);
      commit(set, merged);
      set({ syncStatus: 'synced', lastSyncedAt: updatedAt, syncError: null });
    } catch (err) {
      set({
        syncStatus: 'error',
        syncError: err instanceof Error ? err.message : 'Ошибка синхронизации',
      });
    }
  },

  exportJson: () => exportProfileJson(get().profile),

  importJson: (raw) => {
    const merged = importProfileJson(raw, get().profile);
    commit(set, merged);
  },

  getActiveDecks: () => activeDecksOf(get().profile),
  getActiveChests: () => activeChestsOf(get().profile),
  getFavoriteIds: () => activeFavoriteIdsOf(get().profile),
}));
