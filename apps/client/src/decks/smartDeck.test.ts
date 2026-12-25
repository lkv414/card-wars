import { describe, expect, it } from 'vitest';
import { CONFIG } from '@card-wars/protocol';
import { catalog } from '@card-wars/content';
import { validateSavedDeck } from '../decks';
import { buildSmartDeck, type SmartDeckData } from './smartDeck';
import rawSmartData from './smart-deck-data.json';

const data = rawSmartData as unknown as SmartDeckData;

describe('buildSmartDeck («Умный подбор»)', () => {
  it('собирает валидную 40-карточную колоду с нуля', () => {
    const res = buildSmartDeck({
      seedCards: [],
      heroId: 'death-8c73b80',
      lands: ['lava', 'lava', 'lava', 'lava'],
      lockHeroAndLands: false,
      data,
    });
    expect(res.cards).toHaveLength(CONFIG.deckSize);
    expect(res.lands).toHaveLength(CONFIG.landsPerPlayer);
    const errors = validateSavedDeck({
      id: 'smart-test-empty',
      name: 'Test',
      heroId: res.heroId,
      lands: res.lands,
      cards: res.cards,
    });
    expect(errors).toEqual([]);
  });

  it('сохраняет выбранные опорные карты и подстраивает земли под них', () => {
    const res = buildSmartDeck({
      seedCards: ['osharashennyy-pen-e0cf909', 'snake-eye-ring-ec469e3'],
      heroId: 'death-8c73b80',
      lands: ['corn', 'corn', 'corn', 'corn'],
      lockHeroAndLands: false,
      data,
    });
    expect(res.cards).toContain('osharashennyy-pen-e0cf909');
    expect(res.cards).toContain('snake-eye-ring-ec469e3');
    expect(res.lands).toContain('swamp');
    expect(res.landsAdjusted).toBe(true);
    expect(res.cards).toHaveLength(CONFIG.deckSize);
    const errors = validateSavedDeck({
      id: 'smart-test-seed',
      name: 'Test',
      heroId: res.heroId,
      lands: res.lands,
      cards: res.cards,
    });
    expect(errors).toEqual([]);
  });

  it('не меняет земли и героя при lockHeroAndLands=true', () => {
    const res = buildSmartDeck({
      seedCards: ['cool-baby-4b8e6d3'],
      heroId: 'ricardio-ab40f25',
      lands: ['corn', 'blue', 'swamp', 'good'],
      lockHeroAndLands: true,
      data,
    });
    expect(res.heroId).toBe('ricardio-ab40f25');
    expect(res.lands).toEqual(['corn', 'blue', 'swamp', 'good']);
    expect(res.landsAdjusted).toBe(false);
    expect(res.heroAdjusted).toBe(false);
    expect(res.cards).toHaveLength(CONFIG.deckSize);
    expect(res.cards).toContain('cool-baby-4b8e6d3');
  });

  it('строго соблюдает лимиты poolLimits (фильтр наборов)', () => {
    const pool = new Map<string, number>();
    const sampleIds = [
      'cool-baby-4b8e6d3',
      'snake-eye-ring-ec469e3',
      'osharashennyy-pen-e0cf909',
      'baby-corn-zebra-0eb9db0',
      'corn-president-8022fdb',
      'fire-dog-386e256',
      'demonolopendara-272c40a',
      'ash-construct-ac283f6',
      'kozlik-satany-e606e8e',
      'flaming-flamingo-ea57ccd',
      'flame-crawler-e693c20',
      'likho-besoglazoe-11146c9',
      'prizrachnaya-pechnaya-84b90dc',
      'dynamite-bf36632',
      'pozharishche-094e6d4',
      'trial-by-fire-ce706e7',
      'raging-phoenix-dac392a',
      'phoenix-fire-eab79bc',
      'napyorstok-pustoty-860f463',
    ];
    for (const id of sampleIds) pool.set(id, 3);
    const res = buildSmartDeck({
      seedCards: ['demonolopendara-272c40a'],
      heroId: 'hunson-abadeer-3613a3a',
      lands: ['lava', 'lava', 'lava', 'lava'],
      lockHeroAndLands: true,
      poolLimits: pool,
      data,
    });
    const counts = new Map<string, number>();
    for (const cid of res.cards) {
      expect(pool.has(cid)).toBe(true);
      expect(catalog.getCard(cid)).toBeDefined();
      counts.set(cid, (counts.get(cid) ?? 0) + 1);
      expect(counts.get(cid)!).toBeLessThanOrEqual(pool.get(cid)!);
    }
    expect(res.cards).toHaveLength(CONFIG.deckSize);
  });
});
