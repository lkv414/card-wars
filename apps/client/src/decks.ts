import { CONFIG, type LobbyDeck } from '@card-wars/protocol';
import {
  LAND_TYPES,
  PLAYABLE_LAND_TYPES,
  cards,
  catalog,
  getLand,
  heroes,
  officialDecks,
  validateDeckRules,
  type LandType,
  type OfficialDeckPreset,
} from '@card-wars/content';

// Player decks live in localStorage (docs/TECH.md «Клиент»); a deck code is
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

const DECKS_KEY = 'cw-decks-v1';
const CHESTS_KEY = 'cw-deck-chests-v1';
const FAVORITES_KEY = 'cw-favorites-v1';
const SELECTED_KEY = 'cw-selected-deck';

const heroById = new Map(heroes.map((h) => [h.id, h]));
const cardById = new Map(cards.map((c) => [c.id, c]));

function isLandType(value: string): value is LandType {
  return (LAND_TYPES as string[]).includes(value);
}

export function isPlayableLandType(value: string): value is Exclude<LandType, 'rainbow'> {
  return (PLAYABLE_LAND_TYPES as string[]).includes(value);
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

function normalizeDeck(raw: unknown): SavedDeck | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<SavedDeck>;
  if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') return null;
  if (typeof candidate.heroId !== 'string') return null;
  if (!Array.isArray(candidate.lands) || !candidate.lands.every((l) => typeof l === 'string' && isLandType(l))) return null;
  if (!Array.isArray(candidate.cards) || !candidate.cards.every((c) => typeof c === 'string')) return null;

  const lands: LandType[] = candidate.lands.map((l) => (l === 'rainbow' ? 'blue' : (l as LandType)));
  const landIds = normalizeLandIds(lands, candidate.landIds);

  const locked = candidate.locked === true ? true : undefined;
  const chestId = typeof candidate.chestId === 'string' && candidate.chestId.trim() ? candidate.chestId : undefined;
  const description =
    typeof candidate.description === 'string' && candidate.description.trim()
      ? candidate.description.trim().slice(0, 200)
      : undefined;

  return {
    id: candidate.id,
    name: candidate.name,
    ...(description ? { description } : {}),
    heroId: candidate.heroId,
    lands,
    ...(landIds ? { landIds } : {}),
    cards: [...candidate.cards],
    ...(locked ? { locked: true } : {}),
    ...(chestId ? { chestId } : {}),
  };
}

function normalizeChest(raw: unknown): DeckChest | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<DeckChest>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  return {
    id: candidate.id,
    name: candidate.name.trim(),
    ...(candidate.locked === true ? { locked: true } : {}),
  };
}

export function loadChests(): DeckChest[] {
  try {
    const raw = localStorage.getItem(CHESTS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map(normalizeChest)
          .filter((c): c is DeckChest => c !== null);
      }
    }
  } catch {
    // return empty
  }
  return [];
}

export function saveChests(chests: DeckChest[]): void {
  try {
    localStorage.setItem(CHESTS_KEY, JSON.stringify(chests));
  } catch {
    // storage may be unavailable; the session still works in memory
  }
}

export function newChest(name: string): DeckChest {
  return {
    id: `chest-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: name.trim() || 'Новый сундук',
  };
}

export function toggleDeckLocked(decks: readonly SavedDeck[], deckId: string): SavedDeck[] {
  return decks.map((deck) =>
    deck.id === deckId ? { ...deck, locked: !deck.locked } : deck,
  );
}

export function toggleChestLocked(chests: readonly DeckChest[], chestId: string): DeckChest[] {
  return chests.map((chest) =>
    chest.id === chestId ? { ...chest, locked: !chest.locked } : chest,
  );
}

export function moveDecksToChest(
  decks: readonly SavedDeck[],
  deckIds: ReadonlySet<string>,
  targetChestId: string | null,
): { next: SavedDeck[]; movedCount: number; skippedLockedCount: number } {
  let movedCount = 0;
  let skippedLockedCount = 0;
  const normalizedTarget = targetChestId && targetChestId.trim() ? targetChestId : null;
  const next = decks.map((deck) => {
    if (!deckIds.has(deck.id)) return deck;
    if (deck.locked) {
      skippedLockedCount += 1;
      return deck;
    }
    const currentChestId = deck.chestId ?? null;
    if (currentChestId === normalizedTarget) return deck;
    movedCount += 1;
    if (normalizedTarget) {
      return { ...deck, chestId: normalizedTarget };
    }
    const { chestId: _removed, ...rest } = deck;
    return rest;
  });
  return { next, movedCount, skippedLockedCount };
}

export function deleteUnlockedDecks(
  decks: readonly SavedDeck[],
  deckIds: ReadonlySet<string>,
): { next: SavedDeck[]; deletedCount: number; skippedLockedCount: number } {
  let deletedCount = 0;
  let skippedLockedCount = 0;
  const next: SavedDeck[] = [];
  for (const deck of decks) {
    if (!deckIds.has(deck.id)) {
      next.push(deck);
      continue;
    }
    if (deck.locked) {
      skippedLockedCount += 1;
      next.push(deck);
      continue;
    }
    deletedCount += 1;
  }
  return { next, deletedCount, skippedLockedCount };
}

export function deleteUnlockedChests(
  chests: readonly DeckChest[],
  decks: readonly SavedDeck[],
  chestIds: ReadonlySet<string>,
): {
  nextChests: DeckChest[];
  nextDecks: SavedDeck[];
  deletedCount: number;
  skippedLockedCount: number;
} {
  const removedIds = new Set<string>();
  let deletedCount = 0;
  let skippedLockedCount = 0;
  const nextChests: DeckChest[] = [];
  for (const chest of chests) {
    if (!chestIds.has(chest.id)) {
      nextChests.push(chest);
      continue;
    }
    if (chest.locked) {
      skippedLockedCount += 1;
      nextChests.push(chest);
      continue;
    }
    removedIds.add(chest.id);
    deletedCount += 1;
  }
  const nextDecks =
    removedIds.size === 0
      ? [...decks]
      : decks.map((deck) => {
          if (deck.chestId && removedIds.has(deck.chestId)) {
            const { chestId: _removed, ...rest } = deck;
            return rest;
          }
          return deck;
        });
  return { nextChests, nextDecks, deletedCount, skippedLockedCount };
}

export function loadDecks(): SavedDeck[] {
  try {
    const raw = localStorage.getItem(DECKS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map(normalizeDeck)
          .filter((d): d is SavedDeck => d !== null);
      }
    }
  } catch {
    // return empty
  }
  return [];
}

export function saveDecks(decks: SavedDeck[]): void {
  try {
    localStorage.setItem(DECKS_KEY, JSON.stringify(decks));
  } catch {
    // storage may be unavailable; the session still works in memory
  }
}

export function getSelectedDeckId(): string | null {
  try {
    return localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

export function setSelectedDeckId(id: string): void {
  try {
    localStorage.setItem(SELECTED_KEY, id);
  } catch {
    // ignore
  }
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

export function validateDeckAgainstPool(
  cardsList: readonly string[],
  poolLimits: ReadonlyMap<string, number>,
): { disallowed: number; overLimit: number; errors: string[] } {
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

  const errors: string[] = [];
  if (disallowed > 0) errors.push(`Вне выбранных наборов: ${disallowed}`);
  if (overLimit > 0) errors.push(`Сверх лимита копий: ${overLimit}`);
  return { disallowed, overLimit, errors };
}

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

export function heroName(heroId: string): string {
  return heroById.get(heroId)?.name ?? heroId;
}

export function getHero(heroId: string) {
  return heroById.get(heroId);
}

export function loadFavorites(): Set<string> {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveFavorites(favorites: Set<string>): void {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]));
  } catch {
    // ignore
  }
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

/**
 * Smart deck generator / auto-fill.
 * Fills up to CONFIG.deckSize (40 cards), respecting lands, copy limit (max 4),
 * balanced archetype ratios (~65-75% creatures, ~15-20% spells, ~10% buildings),
 * and a healthy mana curve (0, 1, 2, 3+ AP).
 */
export function generateRandomDeck(
  heroId: string,
  lands: LandType[],
  existingCards: string[] = [],
  poolLimits?: ReadonlyMap<string, number>,
): string[] {
  const needed = Math.max(0, CONFIG.deckSize - existingCards.length);
  if (needed === 0) return [...existingCards];

  const heroMeta = catalog.getHero(heroId);
  const heroLandHint = (() => {
    const ab = heroMeta?.ability;
    if (!ab) return null;
    const raw = JSON.stringify(ab);
    for (const lt of lands) {
      if (raw.includes(`"${lt}"`)) return lt;
    }
    if (raw.includes('"rainbow"')) return 'rainbow';
    return null;
  })();

  const inPool = (c: { id: string }): boolean =>
    !poolLimits || getEffectiveCopyLimit(c.id, poolLimits) > 0;

  // Eligible cards: matching any of the deck's lands or rainbow, excluding companions
  const eligible = cards.filter((c) => {
    if (c.type === 'companion') return false;
    if (c.type !== 'creature' && c.type !== 'spell' && c.type !== 'building') return false;
    if (!inPool(c)) return false;
    return lands.includes(c.landType) || c.landType === 'rainbow';
  });

  const basePool = eligible.length > 0
    ? eligible
    : cards.filter(
        (c) =>
          c.type !== 'companion' &&
          (c.type === 'creature' || c.type === 'spell' || c.type === 'building') &&
          inPool(c),
      );
  // Weight hero-synergistic land cards gently by duplicating them in selection pool
  const pool = heroLandHint
    ? [...basePool, ...basePool.filter((c) => c.landType === heroLandHint)]
    : basePool;

  const counts = new Map<string, number>();
  for (const id of existingCards) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  // Count existing cards by type
  const curTypeCounts: Record<'creature' | 'spell' | 'building', number> = {
    creature: 0,
    spell: 0,
    building: 0,
  };
  for (const id of existingCards) {
    const c = cardById.get(id);
    if (c && (c.type === 'creature' || c.type === 'spell' || c.type === 'building')) {
      curTypeCounts[c.type]++;
    }
  }

  // Balanced composition targets for a 40-card deck:
  // ~70% creatures (28), ~20% spells (8), ~10% buildings (4)
  const targetCreatures = Math.round(CONFIG.deckSize * 0.70); // 28
  const targetSpells = Math.round(CONFIG.deckSize * 0.20);     // 8
  const targetBuildings = CONFIG.deckSize - targetCreatures - targetSpells; // 4

  let remCreatures = Math.max(0, targetCreatures - curTypeCounts.creature);
  let remSpells = Math.max(0, targetSpells - curTypeCounts.spell);
  let remBuildings = Math.max(0, targetBuildings - curTypeCounts.building);

  const desiredTypes: Array<'creature' | 'spell' | 'building'> = [];
  while (desiredTypes.length < needed) {
    const sum = remCreatures + remSpells + remBuildings;
    if (sum === 0) {
      const r = Math.random();
      if (r < 0.70) desiredTypes.push('creature');
      else if (r < 0.90) desiredTypes.push('spell');
      else desiredTypes.push('building');
    } else {
      const r = Math.random() * sum;
      if (r < remCreatures) {
        desiredTypes.push('creature');
        remCreatures--;
      } else if (r < remCreatures + remSpells) {
        desiredTypes.push('spell');
        remSpells--;
      } else {
        desiredTypes.push('building');
        remBuildings--;
      }
    }
  }

  // Mana curve bucket targets: 0 AP: 6, 1 AP: 20, 2 AP: 11, 3+ AP: 3
  const targetCost: [number, number, number, number] = [6, 20, 11, 3];
  function costBucket(cost: number): 0 | 1 | 2 | 3 {
    if (cost <= 0) return 0;
    if (cost === 1) return 1;
    if (cost === 2) return 2;
    return 3;
  }

  const curCostCounts: [number, number, number, number] = [0, 0, 0, 0];
  for (const id of existingCards) {
    const c = cardById.get(id);
    if (c) {
      const b = costBucket(c.cost);
      curCostCounts[b] = (curCostCounts[b] ?? 0) + 1;
    }
  }

  const added: string[] = [];

  for (const desiredType of desiredTypes) {
    let candidates = pool.filter(
      (c) => c.type === desiredType && (counts.get(c.id) ?? 0) < getEffectiveCopyLimit(c.id, poolLimits)
    );
    if (candidates.length === 0) {
      candidates = pool.filter((c) => (counts.get(c.id) ?? 0) < getEffectiveCopyLimit(c.id, poolLimits));
    }
    if (candidates.length === 0) break;

    let totalWeight = 0;
    const weights = candidates.map((c) => {
      const b = costBucket(c.cost);
      const deficit = (targetCost[b] ?? 0) - (curCostCounts[b] ?? 0);
      const w = Math.max(0.1, deficit > 0 ? deficit * 2 : 0.5);
      totalWeight += w;
      return w;
    });

    let rnd = Math.random() * totalWeight;
    let chosen = candidates[0]!;
    for (let i = 0; i < candidates.length; i++) {
      rnd -= weights[i]!;
      if (rnd <= 0) {
        chosen = candidates[i]!;
        break;
      }
    }

    counts.set(chosen.id, (counts.get(chosen.id) ?? 0) + 1);
    const b = costBucket(chosen.cost);
    curCostCounts[b] = (curCostCounts[b] ?? 0) + 1;
    added.push(chosen.id);
  }

  // Fisher-Yates shuffle added cards
  for (let i = added.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = added[i]!;
    added[i] = added[j]!;
    added[j] = temp;
  }

  return [...existingCards, ...added];
}
