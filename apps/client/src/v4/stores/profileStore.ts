import { create } from 'zustand';
import type { DeckChest, SavedDeck } from '../../decks';
import {
  TAB_CLIENT_ID,
  activeChestsOf,
  activeDecksOf,
  activeFavoriteIdsOf,
  aggregateStats,
  claimPairingCode,
  createDefaultProfile,
  createPairingCode,
  createProfileSyncStream,
  exportProfileJson,
  generateSyncKey,
  importProfileJson,
  loadProfileFromDb,
  mergeProfiles,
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

function sameProfilePayload(a: ProfileDocument, b: ProfileDocument): boolean {
  const strip = (doc: ProfileDocument) =>
    JSON.stringify({
      version: doc.version,
      nickname: doc.nickname,
      selectedDeckId: doc.selectedDeckId,
      decks: doc.decks,
      chests: doc.chests,
      favorites: doc.favorites,
      statsByDevice: doc.statsByDevice,
    });
  return strip(a) === strip(b);
}

const BROADCAST_CHANNEL_NAME = 'card-wars-profile-v4';
const profileChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(BROADCAST_CHANNEL_NAME) : null;

let activeStream: { key: string; close: () => void } | null = null;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;
let resyncQueued = false;

function broadcastToTabs(doc: ProfileDocument): void {
  if (!profileChannel) return;
  try {
    profileChannel.postMessage({
      type: 'profile_updated',
      tabId: TAB_CLIENT_ID,
      profile: doc,
    });
  } catch {
    // ignore closed channel errors
  }
}

function commit(
  set: (partial: Partial<ProfileStore>) => void,
  nextProfile: ProfileDocument,
  options?: { broadcast?: boolean },
): void {
  const stats = aggregateStats(nextProfile.statsByDevice);
  set({ profile: nextProfile, stats });
  void saveProfileToDb(nextProfile);
  if (options?.broadcast !== false) {
    broadcastToTabs(nextProfile);
  }
}

export const useProfileStore = create<ProfileStore>((set, get) => {
  const clearAutoSyncTimer = () => {
    if (autoSyncTimer !== null) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
  };

  const scheduleAutoSync = (delayMs = 350) => {
    if (!get().profile.syncKey || !get().isOnline) return;
    clearAutoSyncTimer();
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      void get().syncNow();
    }, delayMs);
  };

  const applyRemoteProfile = (remoteDoc: ProfileDocument, updatedAt: number) => {
    const current = get().profile;
    const merged = mergeProfiles(current, remoteDoc);
    const sameAsRemote = sameProfilePayload(merged, remoteDoc);
    const sameAsLocal = sameProfilePayload(merged, current);
    if (!sameAsLocal) {
      commit(set, merged, { broadcast: true });
    }
    set({ syncStatus: 'synced', lastSyncedAt: updatedAt, syncError: null });
    if (!sameAsRemote) {
      // Local has newer changes that the remote frame did not contain yet — push them back.
      scheduleAutoSync(200);
    }
  };

  const ensureRealtimeStream = () => {
    const { hydrated, isOnline, profile } = get();
    const key = profile.syncKey;
    if (!hydrated || !isOnline || !key) {
      if (activeStream) {
        activeStream.close();
        activeStream = null;
      }
      return;
    }
    if (activeStream && activeStream.key === key) return;
    if (activeStream) {
      activeStream.close();
      activeStream = null;
    }
    const stream = createProfileSyncStream(key, {
      onRemoteProfile: (doc, updatedAt) => applyRemoteProfile(doc, updatedAt),
    });
    activeStream = { key, close: stream.close };
  };

  if (profileChannel) {
    profileChannel.addEventListener('message', (event) => {
      const data = event.data as {
        type?: string;
        tabId?: string;
        profile?: ProfileDocument;
      } | null;
      if (!data || data.type !== 'profile_updated' || data.tabId === TAB_CLIENT_ID || !data.profile) {
        return;
      }
      const current = get().profile;
      const incoming = data.profile;
      const merged = mergeProfiles(current, incoming);
      // Propagate syncKey change from the tab that performed pairing.
      if (incoming.syncKey && incoming.syncKey !== merged.syncKey) {
        merged.syncKey = incoming.syncKey;
      }
      commit(set, merged, { broadcast: false });
      ensureRealtimeStream();
    });
  }

  return {
    ...makeDefaultState(),

    hydrate: async () => {
      const loaded = await loadProfileFromDb();
      set({
        profile: loaded,
        stats: aggregateStats(loaded.statsByDevice),
        hydrated: true,
      });
      ensureRealtimeStream();
      if (loaded.syncKey && typeof navigator !== 'undefined' && navigator.onLine) {
        void get().syncNow();
      }
    },

    setOnline: (isOnline) => {
      set({ isOnline, syncStatus: isOnline ? get().syncStatus : 'offline' });
      ensureRealtimeStream();
      if (isOnline && get().profile.syncKey) {
        void get().syncNow();
      }
    },

    setNickname: (raw) => {
      const value = raw.trim().slice(0, 20);
      if (!value) return;
      const prev = get().profile;
      commit(set, { ...prev, nickname: { value, updatedAt: Date.now() } });
      scheduleAutoSync();
    },

    setSelectedDeckId: (deckId) => {
      const prev = get().profile;
      commit(set, { ...prev, selectedDeckId: { value: deckId, updatedAt: Date.now() } });
      scheduleAutoSync();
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
      scheduleAutoSync();
    },

    deleteDeck: (deckId) => {
      const prev = get().profile;
      const existing = prev.decks[deckId];
      if (!existing || existing.locked) return;
      const now = Date.now();
      const nextDecks = {
        ...prev.decks,
        [deckId]: { ...existing, updatedAt: now, deletedAt: now },
      };
      let nextSelected = prev.selectedDeckId;
      if (prev.selectedDeckId.value === deckId) {
        const remaining = Object.values(nextDecks).find((d) => !d.deletedAt);
        nextSelected = { value: remaining?.id ?? null, updatedAt: now };
      }
      commit(set, {
        ...prev,
        selectedDeckId: nextSelected,
        decks: nextDecks,
      });
      scheduleAutoSync();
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
      scheduleAutoSync();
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
      scheduleAutoSync();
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
      scheduleAutoSync();
    },

    recordMatch: (input) => {
      const next = recordMatchStats(get().profile, input);
      commit(set, next);
      scheduleAutoSync();
    },

    enableSync: async () => {
      const prev = get().profile;
      if (prev.syncKey) {
        ensureRealtimeStream();
        await get().syncNow();
        return;
      }
      const next: ProfileDocument = { ...prev, syncKey: generateSyncKey() };
      commit(set, next);
      ensureRealtimeStream();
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
      ensureRealtimeStream();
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
        ensureRealtimeStream();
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
      if (syncInFlight) {
        resyncQueued = true;
        return;
      }
      syncInFlight = true;
      set({ syncStatus: 'syncing', syncError: null });
      try {
        const { doc: merged, updatedAt } = await syncProfileWithServer(doc);
        commit(set, merged);
        set({ syncStatus: 'synced', lastSyncedAt: updatedAt, syncError: null });
        ensureRealtimeStream();
      } catch (err) {
        set({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : 'Ошибка синхронизации',
        });
      } finally {
        syncInFlight = false;
        if (resyncQueued) {
          resyncQueued = false;
          void get().syncNow();
        }
      }
    },

    exportJson: () => exportProfileJson(get().profile),

    importJson: (raw) => {
      const merged = importProfileJson(raw, get().profile);
      commit(set, merged);
      scheduleAutoSync();
    },

    getActiveDecks: () => activeDecksOf(get().profile),
    getActiveChests: () => activeChestsOf(get().profile),
    getFavoriteIds: () => activeFavoriteIdsOf(get().profile),
  };
});
