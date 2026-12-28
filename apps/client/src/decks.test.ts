import { describe, expect, it } from 'vitest';
import { CONFIG } from '@card-wars/protocol';
import { FIVE_SETS_CARD_POOL, lands as catalogLands, type LandType } from '@card-wars/content';
import {
  OFFICIAL_SAVED_DECKS,
  auditDeckAgainstPool,
  decodeDeckCode,
  encodeDeckCode,
  getEffectiveCopyLimit,
  isOfficialDeckId,
  newDeck,
  trimCardsToPool,
  validateSavedDeck,
  type SavedDeck,
} from './decks';

function makeCode(payloadObj: unknown): string {
  const payload = JSON.stringify(payloadObj);
  const bytes = new TextEncoder().encode(payload);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  const hex = ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
  return `${b64}.${hex}`;
}

function sampleDeck(): SavedDeck {
  const base = OFFICIAL_SAVED_DECKS[0]!;
  return {
    id: 'test-sample-deck',
    name: 'Тестовая колода',
    heroId: base.heroId,
    lands: [...base.lands] as LandType[],
    cards: [...base.cards],
  };
}

describe('decodeDeckCode', () => {
  it('returns an error and does not throw for completely invalid strings', () => {
    const invalidInputs = [
      '',
      '   ',
      'not-a-code',
      '.badchecksum',
      'badpayload.',
      'invalid!base64!characters.00000000',
      '%%%==.12345678',
    ];

    for (const input of invalidInputs) {
      expect(() => {
        const result = decodeDeckCode(input);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error).toBeTruthy();
        }
      }).not.toThrow();
    }
  });

  it('detects checksum corruption', () => {
    const preset = sampleDeck();
    const code = encodeDeckCode(preset);
    const dot = code.lastIndexOf('.');
    const payload = code.slice(0, dot);

    const tamperedCode = `${payload}.ffffffff`;
    const result = decodeDeckCode(tamperedCode);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('контрольная сумма');
    }
  });

  it('handles valid base64 with invalid JSON or payload', () => {
    const bytes = new TextEncoder().encode('not-json');
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    let crc = 0xffffffff;
    for (const b of bytes) {
      crc ^= b;
      for (let bit = 0; bit < 8; bit++) {
        crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
      }
    }
    const hexCrc = ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');

    const result = decodeDeckCode(`${b64}.${hexCrc}`);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Неверный формат или поврежденный код колоды');
    }
  });

  it('rejects payloads with unknown versions or malformed structures', () => {
    expect(makeCode({ v: 99, h: 'bmo-f0dc351', l: ['blue', 'blue', 'blue', 'blue'], c: [] })).satisfies(
      (code: string) => !decodeDeckCode(code).ok,
    );
    expect(makeCode({ v: 2, n: 'test', h: 123, l: ['blue'], c: [] })).satisfies(
      (code: string) => !decodeDeckCode(code).ok,
    );
    expect(makeCode({ v: 2, n: 'test', h: 'bmo-f0dc351', l: ['not-a-land'], c: [] })).satisfies(
      (code: string) => !decodeDeckCode(code).ok,
    );
    expect(makeCode({ v: 2, n: 'test', h: 'bmo-f0dc351', l: ['blue'], c: [['card-1', 'not-a-number']] })).satisfies(
      (code: string) => !decodeDeckCode(code).ok,
    );
  });

  it('migrates legacy rainbow land in imported code to blue', () => {
    const preset = sampleDeck();
    const counts = new Map<string, number>();
    for (const id of preset.cards) counts.set(id, (counts.get(id) ?? 0) + 1);
    const code = makeCode({
      v: 2,
      n: 'Наследие радуги',
      h: preset.heroId,
      l: ['corn', 'rainbow', 'blue', 'rainbow'],
      c: Array.from(counts.entries()),
    });

    const result = decodeDeckCode(code);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deck.lands).toEqual(['corn', 'blue', 'blue', 'blue']);
    }
  });
});

describe('v3 RLE encode / decode round-trip', () => {
  it('encodes with v3 RLE format and preserves deck name', () => {
    const preset = sampleDeck();
    const deckToEncode: SavedDeck = {
      ...preset,
      name: 'Колода Бимо Чемпион',
    };

    const code = encodeDeckCode(deckToEncode);
    const dot = code.lastIndexOf('.');
    const b64 = code.slice(0, dot);
    const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
    const decodedJson = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))),
    ) as { v: number; n: string; h: string; l: string[]; c: Array<[string, number]>; li?: unknown };

    expect(decodedJson.v).toBe(3);
    expect(decodedJson.n).toBe('Колода Бимо Чемпион');
    expect(decodedJson.h).toBe(deckToEncode.heroId);
    expect(decodedJson.l).toEqual(deckToEncode.lands);
    expect(decodedJson.li).toBeUndefined();

    const decodeResult = decodeDeckCode(code);
    expect(decodeResult.ok).toBe(true);
    if (decodeResult.ok) {
      expect(decodeResult.deck.name).toBe('Колода Бимо Чемпион');
      expect(decodeResult.deck.cards.length).toBe(deckToEncode.cards.length);
    }
  });

  it('preserves landIds (li) across encodeDeckCode and decodeDeckCode', () => {
    const cornArt = catalogLands.find((l) => l.landType === 'corn')!;
    const blueArt = catalogLands.find((l) => l.landType === 'blue')!;
    const preset = sampleDeck();
    const deckWithLandIds: SavedDeck = {
      ...preset,
      lands: ['corn', 'corn', 'blue', 'blue'],
      landIds: [cornArt.id, null, blueArt.id, null],
    };

    const code = encodeDeckCode(deckWithLandIds);
    const result = decodeDeckCode(code);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deck.landIds).toEqual([cornArt.id, null, blueArt.id, null]);
    }
  });
});

describe('v1 legacy compatibility', () => {
  it('decodes legacy v1 deck codes without throwing', () => {
    const preset = sampleDeck();
    const v1Code = makeCode({
      v: 1,
      h: preset.heroId,
      l: preset.lands,
      c: preset.cards,
    });

    const result = decodeDeckCode(v1Code);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deck.heroId).toBe(preset.heroId);
      expect(result.deck.lands).toEqual(preset.lands);
      expect(result.deck.cards).toEqual(preset.cards);
      expect(result.deck.name).toBe('Импортированная колода');
      expect(result.deck.description).toBeUndefined();
    }
  });

  it('round-trips optional deck description in encodeDeckCode/decodeDeckCode', () => {
    const preset: SavedDeck = {
      ...sampleDeck(),
      name: 'Огнеминго Burn',
      description: 'Быстрая лава на ожогах и Hellbent',
    };
    const code = encodeDeckCode(preset);
    const decoded = decodeDeckCode(code);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.deck.description).toBe('Быстрая лава на ожогах и Hellbent');
    }
  });
});

describe('newDeck & validateSavedDeck land rules', () => {
  it('newDeck() has no rainbow lands', () => {
    const deck = newDeck();
    expect(deck.lands).toHaveLength(CONFIG.landsPerPlayer);
    expect(deck.lands).not.toContain('rainbow');
    expect(deck.landIds).toEqual([null, null, null, null]);
  });

  it('validateSavedDeck() rejects rainbow land', () => {
    const preset = sampleDeck();
    const invalid: SavedDeck = {
      ...preset,
      lands: ['corn', 'blue', 'ice', 'rainbow'],
    };
    const errors = validateSavedDeck(invalid);
    expect(errors).toContain('Радужные земли нельзя добавлять в колоду');
  });
});

describe('official decks and 5-sets pool limits', () => {
  it('validates all 16 official decks cleanly', () => {
    expect(OFFICIAL_SAVED_DECKS).toHaveLength(16);
    for (const deck of OFFICIAL_SAVED_DECKS) {
      expect(isOfficialDeckId(deck.id)).toBe(true);
      expect(validateSavedDeck(deck), `official deck ${deck.id}`).toEqual([]);
    }
    expect(isOfficialDeckId('custom-deck-1')).toBe(false);
    expect(isOfficialDeckId(null)).toBe(false);
  });

  it('computes effective copy limits capped by both pool count and CONFIG.copyLimit', () => {
    expect(getEffectiveCopyLimit('all-corn-eye-4c6f574', FIVE_SETS_CARD_POOL)).toBe(1);
    expect(getEffectiveCopyLimit('pyosik-eae1c71', FIVE_SETS_CARD_POOL)).toBe(2);
    expect(getEffectiveCopyLimit('bloody-keep-d1c29e1', FIVE_SETS_CARD_POOL)).toBe(CONFIG.copyLimit);
    expect(getEffectiveCopyLimit('molten-ritualist-332f3c6', FIVE_SETS_CARD_POOL)).toBe(0);
    expect(getEffectiveCopyLimit('molten-ritualist-332f3c6', null)).toBe(CONFIG.copyLimit);
  });

  it('sums copies across multiple sets and audits/trims decks while preserving insertion order', () => {
    // Simulated card appearing 1x in 3 different sets -> sum 3 -> effective limit 3.
    const customPool = new Map<string, number>([
      ['shared-three', 1 + 1 + 1],
      ['single-only', 1],
      ['double-only', 2],
      ['many-copies', 7],
    ]);
    expect(getEffectiveCopyLimit('shared-three', customPool)).toBe(3);
    expect(getEffectiveCopyLimit('single-only', customPool)).toBe(1);
    expect(getEffectiveCopyLimit('double-only', customPool)).toBe(2);
    expect(getEffectiveCopyLimit('many-copies', customPool)).toBe(CONFIG.copyLimit);

    const draft = [
      'single-only',
      'outside-set',
      'shared-three',
      'single-only',
      'shared-three',
      'double-only',
      'shared-three',
      'shared-three',
    ];
    expect(auditDeckAgainstPool(draft, customPool)).toEqual({ disallowed: 1, overLimit: 2 });
    expect(trimCardsToPool(draft, customPool)).toEqual([
      'single-only',
      'shared-three',
      'shared-three',
      'double-only',
      'shared-three',
    ]);
  });
});
