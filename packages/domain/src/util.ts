import type { Draft } from 'immer';
import type { CardCatalog } from './catalog';
import type { GameConfig } from './config';
import { DomainError } from './errors';
import type { GameEvent } from './events';
import type { QueuedAbility } from './mechanics/types';
import type { CardData, CardInstance, MatchState, PlayerId, PlayerState, ZoneState } from './types';

/** Per-command trigger frame: the queue drains within one applyCommand call. */
export interface EngineFrame {
  queue: QueuedAbility[];
  steps: number;
}

/** Internal engine context passed through every handler. */
export interface Ctx {
  config: GameConfig;
  catalog: CardCatalog;
  events: GameEvent[];
  frame: EngineFrame;
}

export function emit(ctx: Ctx, event: GameEvent): void {
  ctx.events.push(event);
}

export function player(draft: Draft<MatchState>, id: PlayerId): PlayerState {
  const p = draft.players[id];
  if (!p) throw new DomainError('unknown_player', `unknown player ${id}`);
  return p;
}

export function instance(draft: Draft<MatchState>, id: string): CardInstance {
  const inst = draft.instances[id];
  if (!inst) throw new DomainError('unknown_instance', `unknown instance ${id}`);
  return inst;
}

export function cardOf(ctx: Pick<Ctx, 'config' | 'catalog'>, inst: CardInstance): CardData {
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) throw new DomainError('unknown_card', `unknown card ${inst.cardId}`);
  return card;
}

/** All creature instance IDs currently in a zone (supports co-occupancy). */
export function zoneCreatures(zone: Pick<ZoneState, 'creature' | 'creatures'>): string[] {
  const list = zone.creatures ? [...zone.creatures] : [];
  if (zone.creature && !list.includes(zone.creature)) {
    list.unshift(zone.creature);
  }
  return list;
}

/** Add a creature instance ID to a zone while keeping `creature` and `creatures` synchronized. */
export function addCreatureToZone(zone: ZoneState, id: string): void {
  const list = zoneCreatures(zone);
  if (!list.includes(id)) list.push(id);
  zone.creatures = list;
  zone.creature = list[0] ?? null;
}

/** Set a zone to hold exactly one creature (or none when `id` is null), keeping `creature` and `creatures` synchronized. */
export function setZoneCreature(zone: ZoneState, id: string | null): void {
  zone.creatures = id ? [id] : [];
  zone.creature = id;
}

/** Move a creature instance ID from one zone to another, keeping both `creature` and `creatures` synchronized. */
export function moveZoneCreature(fromZone: ZoneState, toZone: ZoneState, id: string): void {
  clearZoneSlot(fromZone, 'creature', id);
  addCreatureToZone(toZone, id);
}

/** Swap two creature instance IDs between two zones, keeping both `creature` and `creatures` synchronized. */
export function swapZoneCreatures(zoneA: ZoneState, idA: string, zoneB: ZoneState, idB: string): void {
  clearZoneSlot(zoneA, 'creature', idA);
  clearZoneSlot(zoneB, 'creature', idB);
  addCreatureToZone(zoneA, idB);
  addCreatureToZone(zoneB, idA);
}

/** All building instance IDs currently in a zone (supports multi-building via Здоровенный лесоруб). */
export function zoneBuildings(zone: Pick<ZoneState, 'building' | 'buildings'>): string[] {
  const list = zone.buildings ? [...zone.buildings] : [];
  if (zone.building && !list.includes(zone.building)) {
    list.unshift(zone.building);
  }
  return list;
}

/** Add a building instance ID to a zone while keeping `building` and `buildings` synchronized. */
export function addBuildingToZone(zone: ZoneState, id: string): void {
  const list = zoneBuildings(zone);
  if (!list.includes(id)) list.push(id);
  zone.buildings = list;
  zone.building = list[0] ?? null;
}

/** All instance ids currently in play (field cards + companions), in seating order. */
export function inPlayInstanceIds(draft: Draft<MatchState>): string[] {
  const ids: string[] = [];
  for (const pid of draft.order) {
    const p = draft.players[pid]!;
    if (p.eliminated) continue;
    for (const zone of p.zones) {
      for (const cid of zoneCreatures(zone)) ids.push(cid);
      for (const bid of zoneBuildings(zone)) ids.push(bid);
    }
    if (p.companion) ids.push(p.companion);
  }
  return ids;
}

/** Move an instance id between id lists of a player (hand/deck/discard). */
export function moveId(from: string[], to: string[], id: string): void {
  const i = from.indexOf(id);
  if (i >= 0) from.splice(i, 1);
  to.push(id);
}

/** Clear a zone slot for a card leaving play (creature / building). */
export function clearZoneSlot(
  zone: ZoneState,
  slot: 'creature' | 'building',
  id: string,
): void {
  if (slot === 'creature') {
    const list = zoneCreatures(zone).filter((c) => c !== id);
    zone.creatures = list;
    zone.creature = list[0] ?? null;
    return;
  }
  const list = zoneBuildings(zone).filter((b) => b !== id);
  zone.buildings = list;
  zone.building = list[0] ?? null;
}
