import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAND_TYPES, cards, catalog, deckPresets, heroes } from './index.ts';

const CONTENT_ROOT = resolve(import.meta.dirname, '../../../content');

function walkJsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsonFiles(full));
    else if (entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

describe('canonical catalog', () => {
  it('loads cards and heroes', () => {
    expect(cards.length).toBeGreaterThan(500);
    expect(heroes.length).toBeGreaterThan(20);
  });

  it('has unique ids', () => {
    expect(new Set(cards.map((card) => card.id)).size).toBe(cards.length);
    expect(new Set(heroes.map((hero) => hero.id)).size).toBe(heroes.length);
  });

  it('every card fits the domain schema', () => {
    for (const card of cards) {
      expect(LAND_TYPES, card.id).toContain(card.landType);
      expect(['creature', 'building', 'spell', 'companion'], card.id).toContain(card.type);
      expect(Number.isInteger(card.cost), card.id).toBe(true);
      if (card.type === 'creature') {
        expect(typeof card.attack, card.id).toBe('number');
        expect(typeof card.defense, card.id).toBe('number');
      } else if (card.type === 'building') {
        expect(card.attack, card.id).toBeUndefined();
        if (card.defense !== undefined) {
          expect(typeof card.defense, card.id).toBe('number');
          expect(card.defense, card.id).toBeGreaterThan(0);
        }
      } else {
        expect(card.attack, card.id).toBeUndefined();
        expect(card.defense, card.id).toBeUndefined();
      }
    }
  });

  it('every hero has display text and structured ability', () => {
    for (const hero of heroes) {
      expect(hero.name.length, hero.id).toBeGreaterThan(0);
      expect(hero.text.length, hero.id).toBeGreaterThan(0);
      expect(hero.ability, hero.id).toBeDefined();
      expect(Boolean(hero.ability?.effect || hero.ability?.mechanic), hero.id).toBe(true);
    }
  });

  it('every card ability has structured effect or mechanic', () => {
    for (const card of cards) {
      for (const ab of card.abilities ?? []) {
        expect(
          Boolean(ab.effect || ab.mechanic || (ab.kind === 'passive' && ab.conditions?.length)),
          card.id,
        ).toBe(true);
      }
    }
  });

  it('deck presets resolve to catalog entries', () => {
    for (const preset of deckPresets) {
      expect(preset.deck).toHaveLength(40);
      expect(preset.lands).toHaveLength(4);
      expect(catalog.getHero(preset.heroId)).toBeDefined();
      for (const cardId of preset.deck) expect(catalog.getCard(cardId), cardId).toBeDefined();
    }
  });

  it('has 786 structured cards, 12 flavorOnly cards, 7 absorb creatures, and 74/74 synced heroes', () => {
    const structured = cards.filter((c) => (c.abilities?.length ?? 0) > 0);
    expect(structured).toHaveLength(786);
    expect(cards.length - structured.length).toBe(12);

    const absorbCards = cards.filter((c) => (c as { absorb?: boolean }).absorb === true);
    expect(absorbCards).toHaveLength(7);

    const bmo = catalog.getHero('bmo-f0dc351');
    expect(bmo?.ability?.oncePerTurn).toBeUndefined();

    const oncePerTurnIds = [
      'adult-finn-cf6393b',
      'banana-man-e9a9f8a',
      'betty-ed69eaa',
      'c-m-r-26df470',
      'cinnamon-bun-250b000',
      'darren-the-ancient-sleeper-a528fe7',
      'death-8c73b80',
      'deer-465d3a9',
      'hunson-abadeer-3613a3a',
      'james-baxter-81427ad',
      'magic-man-162058f',
      'mr-fox-edaba31',
      'muscle-princess-d459ca6',
      'peppermint-butler-48aae03',
      'starchy-5cd9533',
      'the-lich-36c9704',
      'the-lich-599b4e0',
    ];
    for (const id of oncePerTurnIds) {
      expect(catalog.getHero(id)?.ability?.oncePerTurn, id).toBe(true);
    }

    const adultFinn = catalog.getHero('adult-finn-cf6393b') as { ability?: { kind?: string }; abilities?: unknown[] } | undefined;
    expect(adultFinn?.ability?.kind).toBe('active');
    expect(adultFinn?.abilities).toHaveLength(1);
    const golb = catalog.getHero('golb-09f4a95') as { ability?: { mechanic?: string }; abilities?: unknown[] } | undefined;
    expect(golb?.ability?.mechanic).toBe('golb_burn_immunity');
    expect(golb?.abilities).toHaveLength(1);
    expect(catalog.getHero('vampire-king-91ada06')?.ability?.maxUsesPerTurn).toBe(3);

    const bloodyCastle = catalog.getCard('bloody-castle-2af5ebe');
    expect(bloodyCastle?.description).toBe(
      'Каждый раз когда существо под контролем соперника в этой зоне получает урон, увеличьте его на 1.',
    );
  });

  it('keeps content/index.json, index.min.json, heroes/*.json, and cards/**/*.json in sync', () => {
    const indexData = JSON.parse(readFileSync(join(CONTENT_ROOT, 'index.json'), 'utf8')) as Array<Record<string, unknown>>;
    const indexMinData = JSON.parse(readFileSync(join(CONTENT_ROOT, 'index.min.json'), 'utf8')) as Array<Record<string, unknown>>;
    expect(indexMinData).toEqual(indexData);

    const byId = new Map(indexData.map((item) => [item.id as string, item]));
    const heroFiles = walkJsonFiles(join(CONTENT_ROOT, 'heroes'));
    expect(heroFiles).toHaveLength(74);
    for (const file of heroFiles) {
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(data).toEqual(byId.get(data.id as string));
    }

    const cardFiles = walkJsonFiles(join(CONTENT_ROOT, 'cards'));
    expect(cardFiles).toHaveLength(798);
    for (const file of cardFiles) {
      const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(data).toEqual(byId.get(data.id as string));
    }
  });
});
