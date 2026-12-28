import { del, get, set } from 'idb-keyval';
import type { DeckChest, SavedDeck } from '../../decks';
import { createDefaultProfile, isValidProfileDocument } from './merge';
import type { ProfileDocument, SyncedChest, SyncedDeck, SyncedValue } from './types';

export const PROFILE_STORAGE_KEY = 'cw-profile-v4';
export const OFFLINE_MATCH_KEY = 'cw-offline-match-v4';

const LEGACY_KEYS = {
  nickname: 'cw-nickname',
  decks: 'cw-decks-v1',
  chests: 'cw-deck-chests-v1',
  favorites: 'cw-favorites-v1',
  selectedDeck: 'cw-selected-deck',
} as const;

function safeReadLocal(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function migrateFromLegacyLocalStorage(now = Date.now()): ProfileDocument {
  const doc = createDefaultProfile(undefined, now);

  const legacyNick = safeReadLocal(LEGACY_KEYS.nickname)?.trim();
  if (legacyNick) {
    doc.nickname = { value: legacyNick.slice(0, 20), updatedAt: now };
  }

  const rawDecks = safeReadLocal(LEGACY_KEYS.decks);
  if (rawDecks) {
    try {
      const parsed = JSON.parse(rawDecks) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const migrated: Record<string, SyncedDeck> = {};
        for (const d of parsed as SavedDeck[]) {
          if (d && typeof d.id === 'string' && typeof d.name === 'string' && Array.isArray(d.cards)) {
            migrated[d.id] = { ...d, updatedAt: now };
          }
        }
        if (Object.keys(migrated).length > 0) {
          doc.decks = migrated;
        }
      }
    } catch {
      // ignore corrupted legacy decks
    }
  }

  const rawChests = safeReadLocal(LEGACY_KEYS.chests);
  if (rawChests) {
    try {
      const parsed = JSON.parse(rawChests) as unknown;
      if (Array.isArray(parsed)) {
        const migratedChests: Record<string, SyncedChest> = {};
        for (const c of parsed as DeckChest[]) {
          if (c && typeof c.id === 'string' && typeof c.name === 'string') {
            migratedChests[c.id] = { ...c, updatedAt: now };
          }
        }
        doc.chests = migratedChests;
      }
    } catch {
      // ignore corrupted legacy chests
    }
  }

  const rawFavs = safeReadLocal(LEGACY_KEYS.favorites);
  if (rawFavs) {
    try {
      const parsed = JSON.parse(rawFavs) as unknown;
      if (Array.isArray(parsed)) {
        const migratedFavs: Record<string, SyncedValue<boolean>> = {};
        for (const id of parsed) {
          if (typeof id === 'string') {
            migratedFavs[id] = { value: true, updatedAt: now };
          }
        }
        doc.favorites = migratedFavs;
      }
    } catch {
      // ignore corrupted legacy favorites
    }
  }

  const selectedDeck = safeReadLocal(LEGACY_KEYS.selectedDeck);
  if (selectedDeck) {
    doc.selectedDeckId = { value: selectedDeck, updatedAt: now };
  }

  return doc;
}

export async function loadProfileFromDb(): Promise<ProfileDocument> {
  try {
    const existing = await get<unknown>(PROFILE_STORAGE_KEY);
    if (isValidProfileDocument(existing)) {
      return existing;
    }
  } catch {
    // IndexedDB unavailable in private/SSR context; fall back cleanly
  }

  const migrated = migrateFromLegacyLocalStorage();
  await saveProfileToDb(migrated);
  return migrated;
}

export async function saveProfileToDb(doc: ProfileDocument): Promise<void> {
  try {
    await set(PROFILE_STORAGE_KEY, doc);
  } catch {
    // ignore storage quota errors
  }
}

export async function saveOfflineMatchState<T>(snapshot: T): Promise<void> {
  try {
    await set(OFFLINE_MATCH_KEY, snapshot);
  } catch {
    // ignore storage errors
  }
}

export async function loadOfflineMatchState<T>(): Promise<T | null> {
  try {
    const value = await get<T | undefined>(OFFLINE_MATCH_KEY);
    return value ?? null;
  } catch {
    return null;
  }
}

export async function clearOfflineMatchState(): Promise<void> {
  try {
    await del(OFFLINE_MATCH_KEY);
  } catch {
    // ignore storage errors
  }
}
