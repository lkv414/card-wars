import { get, set } from 'idb-keyval';
import type { LandType } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';

const REPLAYS_KEY = 'cw-replays-v4';
const MAX_SAVED_REPLAYS = 8;

export interface ReplayZoneSnapshot {
  landType: LandType;
  frozen: boolean;
  flipped: boolean;
  creature: {
    cardId: string;
    attack: number;
    defense: number;
    damage: number;
    flipped: boolean;
    shield: number;
  } | null;
  buildingCardId: string | null;
}

export interface ReplayPlayerSnapshot {
  id: string;
  nickname: string;
  heroId: string;
  lives: number;
  maxLives: number;
  actions: number;
  handCount: number;
  deckCount: number;
  discardCount: number;
  eliminated: boolean;
  zones: ReplayZoneSnapshot[];
}

export interface ReplayFrame {
  turn: number;
  round: number;
  phase: PlayerView['phase'];
  activePlayer: string;
  players: ReplayPlayerSnapshot[];
  lastLog: string;
}

export interface SavedReplay {
  id: string;
  savedAt: number;
  mode: 'online' | 'bots';
  me: string;
  winners: string[];
  finishReason: PlayerView['finishReason'];
  players: Array<{ id: string; nickname: string; heroId: string }>;
  frames: ReplayFrame[];
}

/**
 * Captures a strictly public board frame for replay storage.
 * Private hand contents (`myHand`) and legal targets are NEVER recorded.
 */
export function captureReplayFrame(view: PlayerView): ReplayFrame {
  const players: ReplayPlayerSnapshot[] = view.order
    .map((pid) => {
      const p = view.players[pid];
      if (!p) return null;
      const zones: ReplayZoneSnapshot[] = p.lands.map((land, idx) => {
        const z = p.zones[idx];
        const cr = z?.creature ?? null;
        return {
          landType: land.type as LandType,
          frozen: land.frozen,
          flipped: land.flipped,
          creature: cr
            ? {
                cardId: cr.cardId,
                attack: cr.effAttack,
                defense: cr.effDefense,
                damage: cr.damage,
                flipped: cr.flipped,
                shield: cr.shield,
              }
            : null,
          buildingCardId: z?.building?.cardId ?? null,
        };
      });
      return {
        id: pid,
        nickname: p.nickname,
        heroId: p.heroId,
        lives: p.lives,
        maxLives: p.maxLives,
        actions: p.actions,
        handCount: p.handCount,
        deckCount: p.deckCount,
        discardCount: p.discard.length,
        eliminated: p.eliminated,
        zones,
      };
    })
    .filter((p): p is ReplayPlayerSnapshot => p !== null);

  return {
    turn: view.turn,
    round: view.round,
    phase: view.phase,
    activePlayer: view.activePlayer,
    players,
    lastLog: view.journal[view.journal.length - 1] ?? '',
  };
}

export async function loadReplays(): Promise<SavedReplay[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const raw = await get<SavedReplay[]>(REPLAYS_KEY);
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export async function loadReplayById(id: string): Promise<SavedReplay | null> {
  const all = await loadReplays();
  return all.find((r) => r.id === id) ?? null;
}

export async function saveReplay(replay: SavedReplay): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const existing = await loadReplays();
    const deduped = [replay, ...existing.filter((r) => r.id !== replay.id)]
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(0, MAX_SAVED_REPLAYS);
    await set(REPLAYS_KEY, deduped);
  } catch {
    // ignore quota / unavailable storage errors
  }
}
