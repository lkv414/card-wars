import { officialDecks } from '@card-wars/content';
import type {
  AggregatedStats,
  DeviceStatsBucket,
  MatchCounter,
  ProfileDocument,
  RecordMatchStatsInput,
  SyncedChest,
  SyncedDeck,
  SyncedValue,
} from './types';

export function createDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createEmptyStatsBucket(): DeviceStatsBucket {
  return {
    online: { played: 0, won: 0 },
    bots: { played: 0, won: 0 },
    cardPlays: {},
    heroMatches: {},
  };
}

function defaultStarterDecks(now: number): Record<string, SyncedDeck> {
  const out: Record<string, SyncedDeck> = {};
  for (const preset of officialDecks.slice(0, 2)) {
    out[preset.id] = {
      id: preset.id,
      name: preset.name,
      heroId: preset.heroId,
      lands: [...preset.lands],
      cards: [...preset.deck],
      updatedAt: now,
    };
  }
  return out;
}

export function createDefaultProfile(deviceId = createDeviceId(), now = Date.now()): ProfileDocument {
  const shortNum = Math.floor(100 + Math.random() * 899);
  const starters = defaultStarterDecks(now);
  const firstId = Object.keys(starters)[0] ?? null;
  return {
    version: 1,
    deviceId,
    syncKey: null,
    nickname: { value: `Герой ${shortNum}`, updatedAt: now },
    selectedDeckId: { value: firstId, updatedAt: now },
    decks: starters,
    chests: {},
    favorites: {},
    statsByDevice: {
      [deviceId]: createEmptyStatsBucket(),
    },
  };
}

function pickLww<T>(a: SyncedValue<T> | undefined, b: SyncedValue<T> | undefined): SyncedValue<T> | undefined {
  if (!a) return b ? { ...b } : undefined;
  if (!b) return { ...a };
  if (b.updatedAt > a.updatedAt) return { ...b };
  if (a.updatedAt > b.updatedAt) return { ...a };
  // Deterministic tie-breaker so merge(a, b) === merge(b, a)
  const sa = JSON.stringify(a.value);
  const sb = JSON.stringify(b.value);
  return sa >= sb ? { ...a } : { ...b };
}

function mergeRecordByUpdatedAt<T extends { id: string; updatedAt: number; deletedAt?: number }>(
  a: Record<string, T>,
  b: Record<string, T>,
): Record<string, T> {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: Record<string, T> = {};
  for (const key of keys) {
    const la = a[key];
    const lb = b[key];
    if (!la && lb) {
      out[key] = structuredClone(lb);
      continue;
    }
    if (la && !lb) {
      out[key] = structuredClone(la);
      continue;
    }
    if (!la || !lb) continue;
    const tA = Math.max(la.updatedAt, la.deletedAt ?? 0);
    const tB = Math.max(lb.updatedAt, lb.deletedAt ?? 0);
    if (tB > tA) out[key] = structuredClone(lb);
    else if (tA > tB) out[key] = structuredClone(la);
    else out[key] = (lb.deletedAt ?? 0) >= (la.deletedAt ?? 0) ? structuredClone(lb) : structuredClone(la);
  }
  return out;
}

function maxCounter(a: MatchCounter | undefined, b: MatchCounter | undefined): MatchCounter {
  return {
    played: Math.max(a?.played ?? 0, b?.played ?? 0),
    won: Math.max(a?.won ?? 0, b?.won ?? 0),
  };
}

function mergeStatsBucket(a: DeviceStatsBucket | undefined, b: DeviceStatsBucket | undefined): DeviceStatsBucket {
  if (!a) return structuredClone(b ?? createEmptyStatsBucket());
  if (!b) return structuredClone(a);

  const cardKeys = new Set([...Object.keys(a.cardPlays), ...Object.keys(b.cardPlays)]);
  const cardPlays: Record<string, number> = {};
  for (const cid of cardKeys) {
    cardPlays[cid] = Math.max(a.cardPlays[cid] ?? 0, b.cardPlays[cid] ?? 0);
  }

  const heroKeys = new Set([...Object.keys(a.heroMatches), ...Object.keys(b.heroMatches)]);
  const heroMatches: Record<string, MatchCounter> = {};
  for (const hid of heroKeys) {
    heroMatches[hid] = maxCounter(a.heroMatches[hid], b.heroMatches[hid]);
  }

  return {
    online: maxCounter(a.online, b.online),
    bots: maxCounter(a.bots, b.bots),
    cardPlays,
    heroMatches,
  };
}

/**
 * Pure, commutative, idempotent merge between a local and remote ProfileDocument.
 * Preserves local `deviceId` and `syncKey`.
 */
export function mergeProfiles(local: ProfileDocument, remote: ProfileDocument): ProfileDocument {
  const favorites: Record<string, SyncedValue<boolean>> = {};
  const favKeys = new Set([...Object.keys(local.favorites), ...Object.keys(remote.favorites)]);
  for (const k of favKeys) {
    const picked = pickLww(local.favorites[k], remote.favorites[k]);
    if (picked) favorites[k] = picked;
  }

  const statsByDevice: Record<string, DeviceStatsBucket> = {};
  const deviceIds = new Set([...Object.keys(local.statsByDevice), ...Object.keys(remote.statsByDevice)]);
  for (const did of deviceIds) {
    statsByDevice[did] = mergeStatsBucket(local.statsByDevice[did], remote.statsByDevice[did]);
  }

  return {
    version: 1,
    deviceId: local.deviceId,
    syncKey: local.syncKey ?? remote.syncKey ?? null,
    nickname: pickLww(local.nickname, remote.nickname) ?? local.nickname,
    selectedDeckId: pickLww(local.selectedDeckId, remote.selectedDeckId) ?? local.selectedDeckId,
    decks: mergeRecordByUpdatedAt<SyncedDeck>(local.decks, remote.decks),
    chests: mergeRecordByUpdatedAt<SyncedChest>(local.chests, remote.chests),
    favorites,
    statsByDevice,
  };
}

export function aggregateStats(statsByDevice: Record<string, DeviceStatsBucket>): AggregatedStats {
  const online: MatchCounter = { played: 0, won: 0 };
  const bots: MatchCounter = { played: 0, won: 0 };
  const cardTotals = new Map<string, number>();
  const heroTotals = new Map<string, MatchCounter>();

  for (const bucket of Object.values(statsByDevice)) {
    online.played += bucket.online.played;
    online.won += bucket.online.won;
    bots.played += bucket.bots.played;
    bots.won += bucket.bots.won;

    for (const [cardId, count] of Object.entries(bucket.cardPlays)) {
      if (count > 0) {
        cardTotals.set(cardId, (cardTotals.get(cardId) ?? 0) + count);
      }
    }
    for (const [heroId, counter] of Object.entries(bucket.heroMatches)) {
      const prev = heroTotals.get(heroId) ?? { played: 0, won: 0 };
      heroTotals.set(heroId, {
        played: prev.played + counter.played,
        won: prev.won + counter.won,
      });
    }
  }

  const totalPlayed = online.played + bots.played;
  const totalWon = online.won + bots.won;
  const winRate = totalPlayed > 0 ? Math.round((totalWon / totalPlayed) * 100) : 0;

  const cardRanking = [...cardTotals.entries()]
    .map(([cardId, plays]) => ({ cardId, plays }))
    .sort((a, b) => b.plays - a.plays || a.cardId.localeCompare(b.cardId));

  const heroRanking = [...heroTotals.entries()]
    .map(([heroId, c]) => ({ heroId, played: c.played, won: c.won }))
    .sort((a, b) => b.played - a.played || b.won - a.won || a.heroId.localeCompare(b.heroId));

  return {
    totalPlayed,
    totalWon,
    winRate,
    online,
    bots,
    favoriteCard: cardRanking[0] ?? null,
    favoriteHero: heroRanking[0] ?? null,
    cardRanking,
    heroRanking,
  };
}

export function recordMatchStats(doc: ProfileDocument, input: RecordMatchStatsInput): ProfileDocument {
  const bucket = doc.statsByDevice[doc.deviceId] ?? createEmptyStatsBucket();
  const modeBucket = bucket[input.mode];
  const nextCardPlays = { ...bucket.cardPlays };
  for (const cardId of input.playedCardIds) {
    if (!cardId) continue;
    nextCardPlays[cardId] = (nextCardPlays[cardId] ?? 0) + 1;
  }

  const prevHero = bucket.heroMatches[input.heroId] ?? { played: 0, won: 0 };
  const nextBucket: DeviceStatsBucket = {
    ...bucket,
    [input.mode]: {
      played: modeBucket.played + 1,
      won: modeBucket.won + (input.won ? 1 : 0),
    },
    cardPlays: nextCardPlays,
    heroMatches: {
      ...bucket.heroMatches,
      [input.heroId]: {
        played: prevHero.played + 1,
        won: prevHero.won + (input.won ? 1 : 0),
      },
    },
  };

  return {
    ...doc,
    statsByDevice: {
      ...doc.statsByDevice,
      [doc.deviceId]: nextBucket,
    },
  };
}

export function activeDecksOf(doc: ProfileDocument): SyncedDeck[] {
  return Object.values(doc.decks).filter((d) => !d.deletedAt);
}

export function activeChestsOf(doc: ProfileDocument): SyncedChest[] {
  return Object.values(doc.chests).filter((c) => !c.deletedAt);
}

export function activeFavoriteIdsOf(doc: ProfileDocument): string[] {
  return Object.entries(doc.favorites)
    .filter(([, v]) => v.value)
    .map(([id]) => id);
}

export function exportProfileJson(doc: ProfileDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function isValidProfileDocument(value: unknown): value is ProfileDocument {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ProfileDocument>;
  return (
    v.version === 1 &&
    typeof v.deviceId === 'string' &&
    Boolean(v.nickname && typeof v.nickname.value === 'string' && typeof v.nickname.updatedAt === 'number') &&
    Boolean(v.decks && typeof v.decks === 'object') &&
    Boolean(v.chests && typeof v.chests === 'object') &&
    Boolean(v.favorites && typeof v.favorites === 'object') &&
    Boolean(v.statsByDevice && typeof v.statsByDevice === 'object')
  );
}

export function importProfileJson(raw: string, currentDoc: ProfileDocument): ProfileDocument {
  const parsed = JSON.parse(raw) as unknown;
  if (!isValidProfileDocument(parsed)) {
    throw new Error('Неверный формат файла профиля Card Wars');
  }
  return mergeProfiles(currentDoc, parsed);
}
