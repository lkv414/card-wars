import { describe, expect, it } from 'vitest';
import {
  activeChestsOf,
  activeDecksOf,
  activeFavoriteIdsOf,
  aggregateStats,
  createDefaultProfile,
  exportProfileJson,
  importProfileJson,
  mergeProfiles,
  recordMatchStats,
} from './merge';

describe('profile CRDT merge & stats', () => {
  it('merges offline phone and online PC stats via G-Counter without losing or doubling', () => {
    const pc = createDefaultProfile('pc-1', 100);
    const phone = createDefaultProfile('phone-1', 100);

    const pcAfter = recordMatchStats(pc, {
      mode: 'online',
      heroId: 'hero-bmo',
      won: true,
      playedCardIds: ['card-corn', 'card-corn', 'card-dog'],
    });
    const phoneAfter = recordMatchStats(phone, {
      mode: 'bots',
      heroId: 'hero-jake',
      won: false,
      playedCardIds: ['card-corn', 'card-ice'],
    });

    const mergedAB = mergeProfiles(pcAfter, phoneAfter);
    const mergedBA = mergeProfiles(phoneAfter, pcAfter);

    const aggAB = aggregateStats(mergedAB.statsByDevice);
    const aggBA = aggregateStats(mergedBA.statsByDevice);

    expect(aggAB).toEqual(aggBA);
    expect(aggAB.totalPlayed).toBe(2);
    expect(aggAB.totalWon).toBe(1);
    expect(aggAB.winRate).toBe(50);
    expect(aggAB.online).toEqual({ played: 1, won: 1 });
    expect(aggAB.bots).toEqual({ played: 1, won: 0 });
    expect(aggAB.favoriteCard).toEqual({ cardId: 'card-corn', plays: 3 });

    // Re-merging identical snapshot is strictly idempotent
    const mergedTwice = mergeProfiles(mergedAB, pcAfter);
    expect(aggregateStats(mergedTwice.statsByDevice).totalPlayed).toBe(2);
  });

  it('merges nickname, favorites, decks, and tombstones using LWW timestamps', () => {
    const a = createDefaultProfile('a', 100);
    a.nickname = { value: 'Финн', updatedAt: 200 };
    a.favorites['card-1'] = { value: true, updatedAt: 200 };
    a.chests['chest-1'] = { id: 'chest-1', name: 'Старый сундук', updatedAt: 150 };
    a.decks['custom-1'] = {
      id: 'custom-1',
      name: 'Колода A',
      heroId: 'hero-bmo',
      lands: ['blue', 'blue', 'blue', 'blue'],
      cards: ['card-1'],
      updatedAt: 250,
    };

    const b = createDefaultProfile('b', 100);
    b.nickname = { value: 'Джейк', updatedAt: 300 };
    b.favorites['card-1'] = { value: false, updatedAt: 350 };
    b.favorites['card-2'] = { value: true, updatedAt: 210 };
    b.chests['chest-1'] = { id: 'chest-1', name: 'Новый сундук', updatedAt: 300 };
    b.decks['custom-1'] = {
      id: 'custom-1',
      name: 'Колода A',
      heroId: 'hero-bmo',
      lands: ['blue', 'blue', 'blue', 'blue'],
      cards: ['card-1'],
      updatedAt: 250,
      deletedAt: 400,
    };

    const merged = mergeProfiles(a, b);
    expect(merged.nickname.value).toBe('Джейк');
    expect(activeFavoriteIdsOf(merged)).toEqual(['card-2']);
    expect(activeChestsOf(merged).map((c) => c.name)).toContain('Новый сундук');
    expect(activeDecksOf(merged).some((d) => d.id === 'custom-1')).toBe(false);
  });

  it('round-trips JSON export/import backup cleanly', () => {
    const src = recordMatchStats(createDefaultProfile('dev-src', 100), {
      mode: 'bots',
      heroId: 'hero-bmo',
      won: true,
      playedCardIds: ['card-x', 'card-x'],
    });
    src.nickname = { value: 'Экспорт', updatedAt: 500 };

    const target = createDefaultProfile('dev-dst', 100);
    const restored = importProfileJson(exportProfileJson(src), target);
    expect(restored.deviceId).toBe('dev-dst');
    expect(restored.nickname.value).toBe('Экспорт');
    expect(aggregateStats(restored.statsByDevice).favoriteCard).toEqual({ cardId: 'card-x', plays: 2 });
  });

  it('propagates PC deck deletions to phone profile on merge', () => {
    const phoneDoc = createDefaultProfile('phone-1', 100);
    const starterId = Object.keys(phoneDoc.decks)[0]!;
    expect(activeDecksOf(phoneDoc).some((d) => d.id === starterId)).toBe(true);

    const pcDoc = structuredClone(phoneDoc);
    pcDoc.deviceId = 'pc-1';
    pcDoc.decks[starterId] = {
      ...pcDoc.decks[starterId]!,
      updatedAt: 500,
      deletedAt: 500,
    };

    const merged = mergeProfiles(phoneDoc, pcDoc);
    expect(activeDecksOf(merged).some((d) => d.id === starterId)).toBe(false);
    expect(merged.decks[starterId]?.deletedAt).toBe(500);
  });
});
