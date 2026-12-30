import { CONFIG, type LobbyDeck } from '@card-wars/protocol';
import {
  LAND_TYPES,
  cards,
  catalog,
  getLand,
  heroes,
  officialDecks,
  validateDeckRules,
  type LandType,
  type OfficialDeckPreset,
} from '@card-wars/content';

// Player decks live in IndexedDB (v4 profile store); a deck code is
// `{v, h, l, c, li?}` → base64url + crc32 for moving a deck between devices.

export interface SavedDeck {
  id: string;
  name: string;
  description?: string;
  heroId: string;
  lands: LandType[];
  landIds?: (string | null)[];
  cards: string[];
  locked?: boolean;
  chestId?: string | null;
}

export interface DeckChest {
  id: string;
  name: string;
  locked?: boolean;
}

function isLandType(value: string): value is LandType {
  return (LAND_TYPES as string[]).includes(value);
}

function normalizeLandIds(
  lands: LandType[],
  rawLandIds: unknown,
): (string | null)[] | undefined {
  if (!Array.isArray(rawLandIds)) return undefined;
  return lands.map((landType, i) => {
    const id = rawLandIds[i];
    return typeof id === 'string' && getLand(id)?.landType === landType ? id : null;
  });
}

export function newChest(name: string): DeckChest {
  return {
    id: `chest-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: name.trim() || 'Новый сундук',
  };
}

export function newDeck(): SavedDeck {
  const heroId = heroes[0]?.id ?? '';
  return {
    id: `deck-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: 'Новая колода',
    heroId,
    lands: ['blue', 'blue', 'corn', 'corn'],
    landIds: [null, null, null, null],
    cards: [],
  };
}

/** Russian validation messages; an empty array means the deck is playable. */
export function validateSavedDeck(deck: SavedDeck): string[] {
  const errors: string[] = [];
  if (!deck.name.trim()) errors.push('У колоды должно быть название');
  const issues = validateDeckRules(deck, { config: CONFIG, catalog });
  for (const issue of issues) {
    switch (issue.code) {
      case 'unknown_hero':
        errors.push('Выберите героя');
        break;
      case 'invalid_land_count':
        errors.push(`Нужно ровно ${issue.expected} земли`);
        break;
      case 'rainbow_land_forbidden':
        errors.push('Радужные земли нельзя добавлять в колоду');
        break;
      case 'unknown_land_type':
        errors.push('Неизвестный тип земли');
        break;
      case 'deck_too_small':
        errors.push(`В колоде ${issue.actual} из минимум ${issue.minimum} карт`);
        break;
      case 'unknown_card':
        errors.push(`Неизвестная карта: ${issue.cardId}`);
        break;
      case 'copy_limit_exceeded':
        errors.push(`Больше ${issue.limit} копий одной карты`);
        break;
      case 'creature_attack_exceeds_hero_limit':
        errors.push(`Существа с атакой больше ${issue.maxAttack} запрещены для этого героя`);
        break;
      case 'missing_required_research_notes':
        errors.push(`Для этого героя нужно минимум ${issue.required} разных заклинаний за ${issue.exactCost} ОД (сейчас ${issue.actual})`);
        break;
    }
  }
  return [...new Set(errors)];
}

export function officialPresetToSavedDeck(preset: OfficialDeckPreset): SavedDeck {
  return {
    id: preset.id,
    name: preset.name,
    heroId: preset.heroId,
    lands: [...preset.lands],
    cards: [...preset.deck],
  };
}

export const OFFICIAL_SAVED_DECKS: SavedDeck[] = officialDecks.map(officialPresetToSavedDeck);

const officialDeckIds = new Set(officialDecks.map((d) => d.id));

export function isOfficialDeckId(id: string | null | undefined): boolean {
  return typeof id === 'string' && officialDeckIds.has(id);
}

export function getEffectiveCopyLimit(
  cardId: string,
  poolLimits?: ReadonlyMap<string, number> | null,
): number {
  if (!poolLimits) return CONFIG.copyLimit;
  return Math.min(CONFIG.copyLimit, poolLimits.get(cardId) ?? 0);
}

/** Counts cards missing from the pool and extra copies exceeding the summed pool limit. */
export function auditDeckAgainstPool(
  cardsList: readonly string[],
  poolLimits: ReadonlyMap<string, number>,
): { disallowed: number; overLimit: number } {
  let disallowed = 0;
  let overLimit = 0;
  const counts = new Map<string, number>();

  for (const cardId of cardsList) {
    const maxAllowed = getEffectiveCopyLimit(cardId, poolLimits);
    if (maxAllowed <= 0) {
      disallowed += 1;
      continue;
    }
    const next = (counts.get(cardId) ?? 0) + 1;
    counts.set(cardId, next);
    if (next > maxAllowed) {
      overLimit += 1;
    }
  }

  return { disallowed, overLimit };
}

/** Drops cards outside the pool and copies beyond the summed pool limit while keeping order. */
export function trimCardsToPool(
  cardsList: readonly string[],
  poolLimits: ReadonlyMap<string, number>,
): string[] {
  const counts = new Map<string, number>();
  const kept: string[] = [];

  for (const cardId of cardsList) {
    const maxAllowed = getEffectiveCopyLimit(cardId, poolLimits);
    if (maxAllowed <= 0) continue;
    const seen = counts.get(cardId) ?? 0;
    if (seen >= maxAllowed) continue;
    counts.set(cardId, seen + 1);
    kept.push(cardId);
  }

  return kept;
}

export function toLobbyDeck(deck: SavedDeck): LobbyDeck {
  return {
    heroId: deck.heroId,
    lands: [...deck.lands],
    ...(deck.landIds ? { landIds: [...deck.landIds] } : {}),
    cards: [...deck.cards],
  };
}

// --- Deck code: base64url(JSON) + crc32 ---

function crc32(text: string): number {
  let crc = 0xffffffff;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(text: string): string {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const cardBySuffix = new Map<string, string>();
const suffixCollisions = new Set<string>();
for (const c of cards) {
  const dash = c.id.lastIndexOf('-');
  const suffix = dash >= 0 ? c.id.slice(dash + 1) : '';
  if (suffix.length === 7) {
    if (cardBySuffix.has(suffix)) suffixCollisions.add(suffix);
    else cardBySuffix.set(suffix, c.id);
  }
}

export function encodeDeckCode(deck: SavedDeck): string {
  const counts = new Map<string, number>();
  for (const cardId of deck.cards) {
    counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
  }
  let canV3 = true;
  const compact: Array<[string, number]> = [];
  for (const [cardId, count] of counts.entries()) {
    const dash = cardId.lastIndexOf('-');
    const suffix = dash >= 0 ? cardId.slice(dash + 1) : '';
    if (suffix.length !== 7 || suffixCollisions.has(suffix) || cardBySuffix.get(suffix) !== cardId) {
      canV3 = false;
      break;
    }
    compact.push([suffix, count]);
  }
  const rleCards: [string, number][] = canV3 ? compact : Array.from(counts.entries());
  const payloadObj: Record<string, unknown> = {
    v: canV3 ? 3 : 2,
    n: deck.name,
    h: deck.heroId,
    l: deck.lands,
    c: rleCards,
  };
  if (deck.landIds?.some(Boolean)) {
    payloadObj.li = deck.landIds;
  }
  const cleanDesc = deck.description?.trim();
  if (cleanDesc) {
    payloadObj.d = cleanDesc.slice(0, 200);
  }
  const payload = JSON.stringify(payloadObj);
  const crc = crc32(payload).toString(16).padStart(8, '0');
  return `${base64UrlEncode(payload)}.${crc}`;
}

export type DeckCodeResult = { ok: true; deck: SavedDeck } | { ok: false; error: string };

export function decodeDeckCode(code: string): DeckCodeResult {
  const trimmed = code.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  let payload: string;
  try {
    payload = base64UrlDecode(trimmed.slice(0, dot));
  } catch {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  const expected = crc32(payload).toString(16).padStart(8, '0');
  if (expected !== trimmed.slice(dot + 1).toLowerCase()) {
    return { ok: false, error: 'Код колоды повреждён (контрольная сумма)' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  const data = parsed as { v?: unknown; n?: unknown; d?: unknown; h?: unknown; l?: unknown; c?: unknown; li?: unknown };

  if (typeof data.h !== 'string' || !Array.isArray(data.l) || !Array.isArray(data.c)) {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  if (!data.l.every((l): l is string => typeof l === 'string' && isLandType(l))) {
    return { ok: false, error: 'В коде колоды неверные земли' };
  }

  let cards: string[];
  let name = 'Импортированная колода';

  if (data.v === 2 || data.v === 3) {
    if (typeof data.n === 'string' && data.n.trim()) {
      name = data.n.trim();
    }
    cards = [];
    for (const item of data.c) {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        typeof item[0] !== 'string' ||
        typeof item[1] !== 'number' ||
        item[1] <= 0 ||
        !Number.isInteger(item[1])
      ) {
        return { ok: false, error: 'В коде колоды неверные карты' };
      }
      const resolvedId = data.v === 3 ? (cardBySuffix.get(item[0]) ?? item[0]) : item[0];
      for (let i = 0; i < item[1]; i++) {
        cards.push(resolvedId);
      }
    }
  } else if (data.v === 1) {
    if (!data.c.every((c): c is string => typeof c === 'string')) {
      return { ok: false, error: 'В коде колоды неверные карты' };
    }
    cards = [...data.c];
  } else {
    return { ok: false, error: 'Неверный формат или поврежденный код колоды' };
  }

  const lands: LandType[] = data.l.map((l) => (l === 'rainbow' ? 'blue' : (l as LandType)));
  const landIds = normalizeLandIds(lands, data.li);

  const description =
    typeof data.d === 'string' && data.d.trim() ? data.d.trim().slice(0, 200) : undefined;

  const deck: SavedDeck = {
    id: `deck-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    ...(description ? { description } : {}),
    heroId: data.h,
    lands,
    ...(landIds ? { landIds } : {}),
    cards,
  };

  const errors = validateSavedDeck(deck);
  if (errors.length > 0) return { ok: false, error: errors[0]! };
  return { ok: true, deck };
}
