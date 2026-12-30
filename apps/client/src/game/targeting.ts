import { catalog } from '@card-wars/content';
import type {
  CardView,
  Command,
  PlayerView,
  TargetChoice,
  TokenKindView,
  TokenRemovalView,
  ZoneView,
} from '@card-wars/protocol';

export type TokenKind = TokenKindView;

/**
 * Клиентский режим выбора целей (docs/MECHANICS-V2.md §5): цели собираются
 * по сценарию `targets` способности и уходят одной командой. Для pending
 * (триггеры, §6) каждая валидная цель отправляется отдельным resolve_choice —
 * сервер сам двигает askIndex.
 *
 * Точность подсветки: базовый landType карты; «считается …» (counts_as)
 * валидирует домен — редкий случай, клик по такой цели вернёт invalid_choice.
 */

export interface TokenRemovalAskSpec {
  mode: 'up_to_n' | 'exact_k';
  tokenTypes: TokenKind[];
  min?: number;
  max?: number;
  targetRef?: { kind: string; index?: number };
}

export interface TargetAsk {
  kind: string;
  filter?: {
    ready?: boolean;
    flipped?: boolean;
    frozen?: boolean;
    empty?: boolean;
    noBuilding?: boolean;
    undamaged?: boolean;
    zoneToken?: boolean;
    excludeSelf?: boolean;
    excludeIds?: string[];
    landType?: string;
    /** Тип и стоимость карты (выбор из сброса). */
    cardType?: string;
    minCost?: number;
    maxCost?: number;
    exactCost?: number;
    cardIds?: string[];
    nameContains?: string;
    controller?: 'own' | 'opponent' | 'not_own';
    enteredThisTurn?: boolean;
    maxDefense?: number;
  };
  /** Числовой ввод (docs/MECHANICS-V2.md §H1). */
  min?: number;
  max?: number;
  options?: string[];
  label?: string;
  /** Только для damage_distribution: reassign (по умолчанию) | add (docs §H11). */
  mode?: 'reassign' | 'add';
  /** Интерактивное снятие жетонов / урона (up_to_n / exact_k). */
  tokenRemoval?: TokenRemovalAskSpec;
  /** True for asks generated from ability additionalCost (not effect targets). */
  isAdditionalCost?: boolean;
  /** Metadata for `discardFromHandOrName`: skip remaining cost asks when picked card matches name. */
  orNameSkip?: { name: string; skipCount: number };
}

export interface TargetingState {
  /** Активный режим: одна команда со всеми целями (floop/герой). */
  mode: 'active' | 'pending';
  /** active: базовая команда без targets. */
  base?: Command;
  /** pending: только текущий выбор уходит resolve_choice. */
  sourceInstanceId: string | null;
  asks: TargetAsk[];
  askIndex: number;
  collected: TargetChoice[];
  /** Человекочитаемое имя способности для баннера. */
  label: string;
}

function isOpponent(view: PlayerView, pid: string): boolean {
  if (pid === view.me) return false;
  const me = view.players[view.me]!;
  const other = view.players[pid]!;
  if (other.eliminated) return false;
  if (me.teamId && other.teamId === me.teamId) return false;
  return true;
}

function zoneBuildings(zone: ZoneView | undefined): CardView[] {
  if (!zone) return [];
  if (zone.buildings && zone.buildings.length > 0) return zone.buildings;
  return zone.building ? [zone.building] : [];
}

/** Зеркальная зона соперника напротив указанной зоны (аналог domain/zones.ts). */
export function opponentZoneForView(
  view: PlayerView,
  playerId: string,
  zone: number,
): { player: string; zone: number } | null {
  const player = view.players[playerId];
  if (!player || player.eliminated) return null;
  const zoneFacing = player.zones[zone]?.facing;
  if (zoneFacing !== undefined) return zoneFacing;
  const zoneCount = player.zones.length;
  if (zone < 0 || zone >= zoneCount) return null;

  if (view.mode === 'teams' && view.teamVariant === 'wall') {
    const teamId = player.teamId;
    const team = teamId && view.teams ? view.teams[teamId] : null;
    if (!team || !view.teams) return null;
    const enemyTeam = Object.values(view.teams).find((t) => t.id !== team.id && !t.eliminated);
    if (!enemyTeam) return null;
    const half = team.playerIds.indexOf(playerId);
    if (half < 0) return null;
    const rowLength = zoneCount * team.playerIds.length;
    const global = half * zoneCount + zone;
    const mirrored = rowLength - 1 - global;
    const defenderId = enemyTeam.playerIds[Math.floor(mirrored / zoneCount)];
    if (!defenderId || view.players[defenderId]?.eliminated) return null;
    return { player: defenderId, zone: mirrored % zoneCount };
  }

  const alive = view.order.filter((pid) => !view.players[pid]?.eliminated);
  const start = alive.indexOf(playerId);
  if (start < 0) return null;
  const direction = zone < Math.floor(zoneCount / 2) ? -1 : 1;
  const selfTeam = player.teamId;
  for (let step = 1; step < alive.length; step++) {
    const idx = (start + direction * step + alive.length * 2) % alive.length;
    const candidate = alive[idx]!;
    if (candidate === playerId) continue;
    if (selfTeam && view.players[candidate]?.teamId === selfTeam) continue;
    return { player: candidate, zone: zoneCount - 1 - zone };
  }
  return null;
}

function zoneCreaturesView(zone: PlayerView['players'][string]['zones'][number] | undefined): CardView[] {
  if (!zone) return [];
  if (zone.creatures && zone.creatures.length > 0) return zone.creatures;
  return zone.creature ? [zone.creature] : [];
}

function laneOf(
  view: PlayerView,
  sourceInstanceId: string | null,
  collected: TargetChoice[],
): { player: string; zone: number } | null {
  if (sourceInstanceId) {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p) continue;
      for (let z = 0; z < p.zones.length; z++) {
        const zone = p.zones[z]!;
        if (zoneCreaturesView(zone).some((c) => c.instanceId === sourceInstanceId)) return { player: pid, zone: z };
        if (zoneBuildings(zone).some((b) => b.instanceId === sourceInstanceId)) return { player: pid, zone: z };
      }
    }
    // источник мог уйти из игры (on_leave_play) — фолбэк на первый выбор
  }
  const firstLand = collected.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
  if (firstLand) return { player: firstLand.player, zone: firstLand.zone };
  const first = collected.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (first) {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p) continue;
      const idx = p.zones.findIndex((z) => zoneCreaturesView(z).some((c) => c.instanceId === first.instanceId));
      if (idx >= 0) return { player: pid, zone: idx };
    }
  }
  return null;
}

function laneIndex(view: PlayerView, sourceInstanceId: string | null, collected: TargetChoice[]): number | null {
  return laneOf(view, sourceInstanceId, collected)?.zone ?? null;
}

function fieldCreatures(view: PlayerView, pid: string): TargetChoice[] {
  const p = view.players[pid];
  if (!p || p.eliminated) return [];
  return p.zones
    .flatMap((z) => zoneCreaturesView(z).map((c) => c.instanceId))
    .map((instanceId) => ({ kind: 'creature' as const, instanceId }));
}

function landPassesFilter(view: PlayerView, choice: TargetChoice, filter: TargetAsk['filter']): boolean {
  if (choice.kind !== 'landscape') return false;
  if (!filter) return true;
  const land = view.players[choice.player]?.lands[choice.zone];
  if (!land) return false;
  if (filter.ready && land.flipped) return false;
  if (filter.flipped !== undefined && Boolean(land.flipped) !== filter.flipped) return false;
  if (filter.frozen !== undefined && Boolean(land.frozen) !== filter.frozen) return false;
  if (filter.empty && view.players[choice.player]?.zones[choice.zone]?.creature) return false;
  if (filter.noBuilding && zoneBuildings(view.players[choice.player]?.zones[choice.zone]).length > 0) return false;
  if (filter.landType && (land.flipped || land.type !== filter.landType)) return false;
  if (filter.zoneToken && land.iceTokens <= 0) return false;
  return true;
}

function cardLandType(cardId: string): string | undefined {
  return catalog.getCard(cardId)?.landType;
}

/** Тип и стоимость карты из руки/сброса (фильтр ask'а). */
function discardCardPasses(cardId: string, filter: NonNullable<TargetAsk['filter']>): boolean {
  const card = catalog.getCard(cardId);
  if (!card) return false;
  if (filter.cardType && card.type !== filter.cardType) return false;
  if (filter.minCost !== undefined && card.cost < filter.minCost) return false;
  if (filter.maxCost !== undefined && card.cost > filter.maxCost) return false;
  if (filter.exactCost !== undefined && card.cost !== filter.exactCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(cardId)) return false;
  if (filter.landType && card.landType !== filter.landType) return false;
  if (filter.nameContains) {
    const name = card.name.toLowerCase();
    const patterns = filter.nameContains.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!patterns.some((pat) => name.includes(pat))) return false;
  }
  return true;
}

/** Валидные цели для текущего ask'а (подсветка; финально валидирует домен). */
export function validTargets(
  view: PlayerView,
  ask: TargetAsk,
  sourceInstanceId: string | null,
  collected: TargetChoice[],
  collectedAsks?: TargetAsk[],
): TargetChoice[] {
  if (
    view.pending?.player === view.me &&
    view.pending.validTargets !== undefined &&
    collected.length === 0
  ) {
    return view.pending.validTargets;
  }
  const me = view.players[view.me]!;
  const allCreatures = view.order.flatMap((pid) => fieldCreatures(view, pid));
  const passes = (candidate: TargetChoice): boolean => {
    if (candidate.kind === 'creature') {
      const instanceId = candidate.instanceId;
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        for (const z of p.zones) {
          const cHit = zoneCreaturesView(z).find((x) => x.instanceId === instanceId);
          if (cHit) {
            if (cHit.protected && pid !== view.me) return false;
            break;
          }
        }
      }
    }
    const askFilter = ask.filter;
    if (!askFilter) return true;
    if (candidate.kind !== 'creature') return true;
    const instanceId = candidate.instanceId;
    if (askFilter.excludeSelf && sourceInstanceId && instanceId === sourceInstanceId) return false;
    if (askFilter.excludeIds && askFilter.excludeIds.includes(instanceId)) return false;
    if (askFilter.controller || askFilter.enteredThisTurn || askFilter.maxDefense !== undefined) {
      let ownerPid: string | null = null;
      let cv: CardView | null = null;
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        for (const z of p.zones) {
          const cHit = zoneCreaturesView(z).find((x) => x.instanceId === instanceId);
          if (cHit) {
            ownerPid = pid;
            cv = cHit;
            break;
          }
          const b = zoneBuildings(z).find((x) => x.instanceId === instanceId);
          if (b) {
            ownerPid = pid;
            cv = b;
            break;
          }
        }
        if (cv) break;
      }
      if (ownerPid !== null) {
        if (askFilter.controller === 'own' && ownerPid !== view.me) return false;
        if (askFilter.controller === 'opponent' && !isOpponent(view, ownerPid)) return false;
        if (askFilter.controller === 'not_own' && ownerPid === view.me) return false;
      }
      if (askFilter.enteredThisTurn && cv) {
        const ext = cv as CardView & { enteredThisTurn?: boolean; playedTurn?: number | null };
        if (!ext.enteredThisTurn && ext.playedTurn !== view.turn) return false;
      }
      if (askFilter.maxDefense !== undefined && cv) {
        const effDef = (cv as CardView & { effDefense?: number }).effDefense;
        if (effDef !== undefined && effDef > askFilter.maxDefense) return false;
      }
    }
    if (askFilter.flipped !== undefined && findFlipped(view, instanceId) !== askFilter.flipped) return false;
    if (askFilter.zoneToken) {
      let onToken = false;
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        const zIdx = p.zones.findIndex((z) => z.creature?.instanceId === instanceId);
        if (zIdx >= 0) {
          onToken = (p.lands[zIdx]?.iceTokens ?? 0) > 0;
          break;
        }
      }
      if (!onToken) return false;
    }
    const cardId = findCardId(view, instanceId);
    if (!cardId) return true;
    if (askFilter.ready) {
      const flipped = findFlipped(view, instanceId);
      if (flipped) return false;
    }
    if (askFilter.landType && cardLandType(cardId) !== askFilter.landType) return false;
    return true;
  };

  switch (ask.kind) {
    case 'own_creature':
      return fieldCreatures(view, view.me).filter((c) => passes(c));
    case 'opponent_creature':
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) => fieldCreatures(view, pid))
        .filter((c) => passes(c));
    case 'any_creature':
      return allCreatures.filter((c) => passes(c));
    case 'lane_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return view.order
        .flatMap((pid) =>
          zoneCreaturesView(view.players[pid]!.zones[lane]).map((c) => ({
            kind: 'creature' as const,
            instanceId: c.instanceId,
          })),
        )
        .filter((c) => passes(c));
    }
    case 'lane_opponent_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) =>
          zoneCreaturesView(view.players[pid]!.zones[lane]).map((c) => ({
            kind: 'creature' as const,
            instanceId: c.instanceId,
          })),
        )
        .filter((c) => passes(c));
    }
    case 'opponent_player':
      return view.order.filter((pid) => isOpponent(view, pid)).map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'any_player':
      return view.order
        .filter((pid) => !view.players[pid]?.eliminated && !(ask.filter?.excludeSelf && pid === view.me))
        .map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'lane_landscape': {
      const lane = laneOf(view, sourceInstanceId, collected);
      if (!lane) return [];
      const candidates: TargetChoice[] = [{ kind: 'landscape', player: lane.player, zone: lane.zone }];
      const opp = opponentZoneForView(view, lane.player, lane.zone);
      if (opp) candidates.push({ kind: 'landscape', player: opp.player, zone: opp.zone });
      return candidates.filter((l) => {
        if (!landPassesFilter(view, l, ask.filter)) return false;
        const freeSlot = freeSlotForLandAsk(view, collected, collectedAsks);
        if (freeSlot && l.kind === 'landscape') {
          const z = view.players[l.player]?.zones[l.zone];
          if (freeSlot === 'creature' ? z?.creature !== null : zoneBuildings(z).length > 0) return false;
        }
        return true;
      });
    }
    case 'creature_or_player': {
      const players = view.order
        .filter((pid) => !view.players[pid]?.eliminated)
        .map((pid) => ({ kind: 'player' as const, playerId: pid }));
      const creatures = allCreatures.filter((c) => passes(c));
      return [...players, ...creatures];
    }
    case 'landscape':
      return allLands(view).filter((l) => {
        if (l.kind !== 'landscape') return false;
        if (!landPassesFilter(view, l, ask.filter)) return false;
        const freeSlot = freeSlotForLandAsk(view, collected, collectedAsks);
        if (freeSlot) {
          const z = view.players[l.player]?.zones[l.zone];
          if (freeSlot === 'creature' ? z?.creature !== null : zoneBuildings(z).length > 0) return false;
        }
        return true;
      });
    case 'own_landscape':
      return myLands(view).filter((l) => {
        if (l.kind !== 'landscape') return false;
        if (!landPassesFilter(view, l, ask.filter)) return false;
        const freeSlot = freeSlotForLandAsk(view, collected, collectedAsks);
        if (freeSlot) {
          const z = view.players[l.player]?.zones[l.zone];
          if (freeSlot === 'creature' ? z?.creature !== null : zoneBuildings(z).length > 0) return false;
        }
        return true;
      });
    case 'opponent_landscape':
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) =>
          view.players[pid]!.lands.map((_land, zone) => ({ kind: 'landscape' as const, player: pid, zone })),
        )
        .filter((l) => landPassesFilter(view, l, ask.filter));
    case 'adjacent_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return [lane - 1, lane + 1]
        .filter((z) => z >= 0 && z < me.zones.length)
        .flatMap((z) =>
          zoneCreaturesView(me.zones[z]).map((c) => ({
            kind: 'creature' as const,
            instanceId: c.instanceId,
          })),
        )
        .filter((c) => passes(c));
    }
    case 'adjacent_any_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      const out: TargetChoice[] = [];
      for (const pid of view.order) {
        const p = view.players[pid]!;
        for (const z of [lane - 1, lane + 1]) {
          if (z < 0 || z >= p.zones.length) continue;
          for (const creature of zoneCreaturesView(p.zones[z])) {
            out.push({ kind: 'creature', instanceId: creature.instanceId });
          }
        }
      }
      return out.filter((c) => passes(c));
    }
    case 'own_building':
      return me.zones
        .flatMap((z) => zoneBuildings(z).map((b) => ({ kind: 'creature' as const, instanceId: b.instanceId })))
        .filter((c) => passes(c));
    case 'opponent_building':
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) =>
          view.players[pid]!.zones.flatMap((z) =>
            zoneBuildings(z).map((b) => ({ kind: 'creature' as const, instanceId: b.instanceId })),
          ),
        )
        .filter((c) => passes(c));
    case 'any_building':
      return view.order
        .filter((pid) => !view.players[pid]?.eliminated)
        .flatMap((pid) =>
          view.players[pid]!.zones.flatMap((z) =>
            zoneBuildings(z).map((b) => ({ kind: 'creature' as const, instanceId: b.instanceId })),
          ),
        )
        .filter((c) => passes(c));
    case 'lane_building': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return view.order
        .filter((pid) => !view.players[pid]?.eliminated)
        .flatMap((pid) =>
          zoneBuildings(view.players[pid]!.zones[lane]).map((b) => ({
            kind: 'creature' as const,
            instanceId: b.instanceId,
          })),
        )
        .filter((c) => passes(c));
    }
    case 'lane_opponent_building': {
      const lane = laneOf(view, sourceInstanceId, collected);
      if (!lane) return [];
      const opp = opponentZoneForView(view, lane.player, lane.zone);
      if (!opp) return [];
      return zoneBuildings(view.players[opp.player]?.zones[opp.zone])
        .map((b) => ({ kind: 'creature' as const, instanceId: b.instanceId }))
        .filter((c) => passes(c));
    }
    case 'own_hand_card': {
      const pickedIds = new Set(
        collected
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      if (sourceInstanceId) pickedIds.add(sourceInstanceId);
      return view.myHand
        .filter((c) => !pickedIds.has(c.instanceId))
        .filter((c) => !ask.filter || discardCardPasses(c.cardId, ask.filter))
        .map((c) => ({ kind: 'card' as const, instanceId: c.instanceId }));
    }
    case 'own_discard_card':
      // Сброс публичен (docs/RULES.md), но выбирать можно только свой.
      return (view.players[view.me]?.discard ?? [])
        .filter((c) => !ask.filter || discardCardPasses(c.cardId, ask.filter))
        .map((c) => ({ kind: 'card' as const, instanceId: c.instanceId }));
    case 'any_discard_card':
      return view.order.flatMap((pid) =>
        (view.players[pid]?.discard ?? [])
          .filter((c) => !ask.filter || discardCardPasses(c.cardId, ask.filter))
          .map((c) => ({ kind: 'card' as const, instanceId: c.instanceId })),
      );
    case 'visible_card':
      // Публичные карты: всё, что в игре (включая компаньонов и все строения), плюс все стопки сброса.
      return view.order
        .filter((pid) => !view.players[pid]?.eliminated)
        .flatMap((pid) => {
          const p = view.players[pid]!;
          const onField = p.zones.flatMap((z) => [
            ...(z.creature ? [{ instanceId: z.creature.instanceId, cardId: z.creature.cardId }] : []),
            ...zoneBuildings(z).map((b) => ({ instanceId: b.instanceId, cardId: b.cardId })),
          ]);
          const cards = [
            ...onField,
            ...(p.companion ? [{ instanceId: p.companion.instanceId, cardId: p.companion.cardId }] : []),
            ...p.discard,
          ];
          return cards
            .filter((c) => !ask.filter || discardCardPasses(c.cardId, ask.filter))
            .map((c) => ({ kind: 'card' as const, instanceId: c.instanceId }));
        });
    case 'heal_or_damage':
      // Выбор режима: лечение или урон.
      return [
        { kind: 'mode' as const, mode: 'heal' as const },
        { kind: 'mode' as const, mode: 'damage' as const },
      ];
    case 'amount': {
      const min = ask.min ?? 0;
      const max = ask.max ?? 99;
      if (max < min) return [];
      return Array.from({ length: max - min + 1 }, (_unused, i) => ({
        kind: 'amount' as const,
        value: min + i,
      }));
    }
    case 'choose_option':
      return (ask.options ?? []).map((option) => ({ kind: 'option' as const, option }));
    case 'damage_distribution':
    case 'token_removal':
      // Values / token removals are assembled interactively by the HUD / 3D draft.
      return [];
    case 'peek_card':
      return (view.myPeek ?? []).map((c) => ({ kind: 'card' as const, instanceId: c.instanceId }));
    case 'revealed_card': {
      const pool = view.revealed?.[view.me] ?? Object.values(view.revealed ?? {}).flat();
      return pool.map((c) => ({ kind: 'card' as const, instanceId: c.instanceId }));
    }
    default:
      return [];
  }
}

function myLands(view: PlayerView): TargetChoice[] {
  return view.players[view.me]!.lands.map((_land, zone) => ({ kind: 'landscape' as const, player: view.me, zone }));
}

function allLands(view: PlayerView): TargetChoice[] {
  return view.order
    .filter((pid) => !view.players[pid]?.eliminated)
    .flatMap((pid) =>
      view.players[pid]!.lands.map((_land, zone) => ({ kind: 'landscape' as const, player: pid, zone })),
    );
}

function freeSlotForLandAsk(
  view: PlayerView,
  collected: TargetChoice[],
  collectedAsks?: TargetAsk[],
): 'creature' | 'building' | null {
  const pickedCard = collected.find(
    (c, i): c is Extract<TargetChoice, { kind: 'card' }> =>
      c.kind === 'card' && !collectedAsks?.[i]?.isAdditionalCost,
  );
  if (pickedCard) {
    const cid = findCardId(view, pickedCard.instanceId);
    const meta = cid ? catalog.getCard(cid) : undefined;
    if (meta?.type === 'creature' || meta?.type === 'building') return meta.type;
  }
  if (!view.pending || view.pending.player !== view.me) return null;
  const { ability } = pendingAbilityOf(view, view.pending);
  if (!ability) return null;
  const effs = Array.isArray(ability.effect) ? ability.effect : ability.effect ? [ability.effect] : [];
  for (const eff of effs) {
    if (eff.op === 'play_revealed') {
      const rev = view.revealed?.[view.me] ?? [];
      const last = rev[rev.length - 1];
      const meta = last ? catalog.getCard(last.cardId) : undefined;
      if (meta?.type === 'creature' || meta?.type === 'building') return meta.type;
    }
    if (eff.op === 'play_from_discard' || eff.op === 'play_from_hand') {
      const t = eff.match?.type;
      if (t === 'creature' || t === 'building') return t;
    }
  }
  return null;
}

function findCardId(view: PlayerView, instanceId: string): string | undefined {
  for (const pid of view.order) {
    const p = view.players[pid]!;
    for (const zone of p.zones) {
      const c = zoneCreaturesView(zone).find((x) => x.instanceId === instanceId);
      if (c) return c.cardId;
      const b = zoneBuildings(zone).find((x) => x.instanceId === instanceId);
      if (b) return b.cardId;
    }
    if (p.companion?.instanceId === instanceId) return p.companion.cardId;
    const disc = p.discard.find((c) => c.instanceId === instanceId);
    if (disc) return disc.cardId;
  }
  return view.myHand.find((c) => c.instanceId === instanceId)?.cardId;
}

function findFlipped(view: PlayerView, instanceId: string): boolean {
  for (const pid of view.order) {
    const p = view.players[pid]!;
    for (const zone of p.zones) {
      const c = zoneCreaturesView(zone).find((x) => x.instanceId === instanceId);
      if (c) return c.flipped;
      const b = zoneBuildings(zone).find((x) => x.instanceId === instanceId);
      if (b) return b.flipped;
    }
  }
  return false;
}

/** Собрать команду из накопленных целей. */
export function buildCommand(base: Command, collected: TargetChoice[]): Command {
  if (base.type === 'floop' || base.type === 'hero_ability' || base.type === 'play_card') {
    return { ...base, targets: collected };
  }
  return base;
}


interface AdditionalCostSpec {
  discardFromHand?: number;
  landType?: string;
  destroyOwnCreature?: number;
  destroyOwnBuilding?: number;
  floopOwnCreature?: number;
  discardFromHandName?: string;
  discardFromHandOrName?: { count: number; nameCount: number; name: string };
}

function buildAdditionalCostAsks(cost: AdditionalCostSpec | undefined): TargetAsk[] {
  if (!cost) return [];
  const asks: TargetAsk[] = [];
  for (let i = 0; i < (cost.discardFromHand ?? 0); i++) {
    asks.push({
      kind: 'own_hand_card',
      ...(cost.landType ? { filter: { landType: cost.landType } } : {}),
      label: cost.landType ? 'Сбросьте подходящую карту с руки' : 'Сбросьте карту с руки',
      isAdditionalCost: true,
    });
  }
  if (cost.discardFromHandName) {
    asks.push({
      kind: 'own_hand_card',
      filter: { nameContains: cost.discardFromHandName },
      label: `Сбросьте карту со словом «${cost.discardFromHandName}»`,
      isAdditionalCost: true,
    });
  }
  if (cost.discardFromHandOrName) {
    const orSpec = cost.discardFromHandOrName;
    for (let i = 0; i < orSpec.count; i++) {
      asks.push({
        kind: 'own_hand_card',
        label:
          i === 0
            ? `Сбросьте ${orSpec.count} карты или ${orSpec.nameCount} карту со словом «${orSpec.name}»`
            : 'Сбросьте вторую карту с руки',
        isAdditionalCost: true,
        ...(i === 0 && orSpec.count > orSpec.nameCount
          ? { orNameSkip: { name: orSpec.name, skipCount: orSpec.count - orSpec.nameCount } }
          : {}),
      });
    }
  }
  for (let i = 0; i < (cost.destroyOwnCreature ?? 0); i++) {
    asks.push({ kind: 'own_creature', label: 'Уничтожьте своё существо (цена)', isAdditionalCost: true });
  }
  for (let i = 0; i < (cost.destroyOwnBuilding ?? 0); i++) {
    asks.push({ kind: 'own_building', label: 'Уничтожьте своё строение (цена)', isAdditionalCost: true });
  }
  for (let i = 0; i < (cost.floopOwnCreature ?? 0); i++) {
    asks.push({ kind: 'own_creature', filter: { ready: true }, label: 'Флюпните своё существо (цена)', isAdditionalCost: true });
  }
  return asks;
}

function pendingAbilityOf(
  view: PlayerView,
  pending: NonNullable<PlayerView['pending']>,
) {
  if (pending.syntheticTitle !== undefined || pending.syntheticText !== undefined) {
    return { card: null, hero: null, ability: undefined };
  }
  const card = pending.cardId !== undefined ? catalog.getCard(pending.cardId) : null;
  const hero = !card && view.players[pending.player]?.heroId
    ? catalog.getHero(view.players[pending.player]!.heroId)
    : null;
  const idx = pending.abilityIndex ?? 0;
  const ability = card
    ? card.abilities?.[idx]
    : idx === 0
      ? hero?.ability
      : (hero as { abilities?: NonNullable<typeof hero>['ability'][] } | null)?.abilities?.[idx - 1];
  return { card, hero, ability };
}

function pendingAskFallback(pending: NonNullable<PlayerView['pending']>): TargetAsk | null {
  if (!pending.askKind) return null;
  return {
    kind: pending.askKind,
    ...(pending.askLabel ? { label: pending.askLabel } : {}),
    ...(pending.askOptions ? { options: pending.askOptions } : {}),
    ...(pending.askMin !== undefined ? { min: pending.askMin } : {}),
    ...(pending.askMax !== undefined ? { max: pending.askMax } : {}),
    ...(pending.damageDistribution?.mode ? { mode: pending.damageDistribution.mode } : {}),
    ...(pending.tokenRemoval
      ? {
          tokenRemoval: {
            mode: pending.tokenRemoval.mode,
            tokenTypes: pending.tokenRemoval.tokenTypes,
            min: pending.tokenRemoval.min,
            max: pending.tokenRemoval.max,
          },
        }
      : {}),
  };
}

/**
 * Единая точка истины для активного вопроса выбора (`TargetAsk`) клиента:
 * при `view.pending` берёт ask сервера (только если ждут нас), иначе активный
 * `targeting` (floop / play_card / hero_ability).
 */
export function selectActiveAsk(
  view: PlayerView | null,
  targeting: TargetingState | null,
): TargetAsk | null {
  if (!view) return null;
  if (view.pending) {
    if (view.pending.player !== view.me) return null;
    if (view.pending.kind === 'target' || view.pending.kind === 'effect_step') {
      const { ability } = pendingAbilityOf(view, view.pending);
      return ability?.targets?.[view.pending.askIndex ?? 0] ?? pendingAskFallback(view.pending);
    }
    return null;
  }
  if (targeting && targeting.mode === 'active') {
    return targeting.asks[targeting.askIndex] ?? null;
  }
  return null;
}

/** Начать active-таргетинг для розыгрыша/флюпа/героя; null — цели не нужны. */
export function startForActive(
  view: PlayerView,
  kind: 'play_card' | 'floop' | 'hero_ability',
  instanceId: string | null,
  cardId: string,
  zone?: number,
  unfreezeWith?: string,
): TargetingState | null {
  let fullAbility =
    kind === 'hero_ability'
      ? catalog.getHero(cardId)?.ability
      : kind === 'floop'
        ? catalog.getCard(cardId)?.abilities?.find((a) => a.kind === 'active')
        : catalog.getCard(cardId)?.abilities?.find((a) => a.trigger === 'on_cast');
  if (!fullAbility && kind === 'floop') {
    const heroId = view.players[view.me]?.heroId;
    const hero = heroId ? catalog.getHero(heroId) : undefined;
    const heroAbs = [
      ...(hero?.ability ? [hero.ability] : []),
      ...((hero as { abilities?: NonNullable<typeof hero>['ability'][] } | undefined)?.abilities ?? []),
    ];
    for (const hAb of heroAbs) {
      const eff = hAb?.effect;
      if (eff && !Array.isArray(eff) && eff.op === 'grant_ability' && eff.ability?.kind === 'active') {
        fullAbility = eff.ability;
        break;
      }
    }
  }
  if (!fullAbility) return null;
  const sourceName = kind === 'hero_ability'
    ? catalog.getHero(cardId)?.name
    : catalog.getCard(cardId)?.name;
  const costAsks = buildAdditionalCostAsks(fullAbility.additionalCost as AdditionalCostSpec | undefined);
  const declaredAsks = Array.isArray(fullAbility.effect) || fullAbility.optional ? [] : (fullAbility.targets ?? []);
  const asks = [...costAsks, ...declaredAsks];
  if (asks.length === 0) return null;
  return {
    mode: 'active',
    base: kind === 'floop'
      ? { type: 'floop', player: view.me, instanceId: instanceId ?? '' }
      : kind === 'play_card'
        ? {
            type: 'play_card',
            player: view.me,
            instanceId: instanceId ?? '',
            ...(zone !== undefined ? { zone } : {}),
            ...(unfreezeWith !== undefined ? { unfreezeWith } : {}),
          }
        : { type: 'hero_ability', player: view.me },
    sourceInstanceId: kind === 'hero_ability' ? null : instanceId,
    asks,
    askIndex: 0,
    collected: [],
    label: sourceName ? `«${sourceName}»: ${fullAbility.text}` : fullAbility.text,
  };
}

/** Начать pending-таргетинг (триггерная способность, §6). */
export function startForPending(
  view: PlayerView,
  pending: NonNullable<PlayerView['pending']>,
): TargetingState | null {
  const { card, hero, ability } = pendingAbilityOf(view, pending);
  const declared = ability?.targets ?? [];
  const fallback = declared.length === 0 ? pendingAskFallback(pending) : null;
  const asks = declared.length > 0 ? declared : (fallback ? [fallback] : []);
  if (asks.length === 0) return null;
  const text = ability?.text ?? pending.syntheticText ?? pending.askLabel ?? '';
  return {
    mode: 'pending',
    sourceInstanceId: pending.instanceId ?? null,
    asks,
    askIndex: declared.length > 0 ? (pending.askIndex ?? 0) : 0,
    collected: [],
    label: pending.syntheticTitle
      ? `«${pending.syntheticTitle}»: ${text}`
      : card?.name
        ? `«${card.name}»: ${text}`
        : hero?.name
          ? `«${hero.name}»: ${text}`
          : text,
  };
}

function tokenPickKey(p: {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId?: string;
  zone?: number;
  token: TokenKind;
}): string {
  if (p.kind === 'creature') return `c:${p.instanceId ?? ''}:${p.token}`;
  if (p.kind === 'land') return `l:${p.playerId ?? ''}:${p.zone ?? ''}:${p.token}`;
  return `p:${p.playerId ?? ''}:${p.token}`;
}

/** Resolve active or pending `token_removal` targets & bounds into a unified `TokenRemovalView`. */
export function resolveTokenRemovalSpec(
  view: PlayerView,
  ask: TargetAsk | null,
  sourceInstanceId: string | null,
  collected: TargetChoice[],
): TokenRemovalView | null {
  if (view.pending?.player === view.me && view.pending.tokenRemoval) {
    return view.pending.tokenRemoval;
  }
  if (!ask || ask.kind !== 'token_removal' || !ask.tokenRemoval) return null;
  const spec = ask.tokenRemoval;
  const min = spec.min ?? (spec.mode === 'exact_k' ? 1 : 0);
  const max = spec.max ?? (spec.mode === 'exact_k' ? min : 99);
  const allowIce = spec.tokenTypes.includes('ice');
  const allowBurn = spec.tokenTypes.includes('burn');

  const targetsMap = new Map<string, TokenRemovalView['targets'][number]>();
  const upsertTarget = (
    key: string,
    base: Omit<TokenRemovalView['targets'][number], 'available'>,
    token: TokenKind,
    count: number,
  ) => {
    if (count <= 0 || !spec.tokenTypes.includes(token)) return;
    let entry = targetsMap.get(key);
    if (!entry) {
      entry = { ...base, available: {} };
      targetsMap.set(key, entry);
    }
    entry.available[token] = count;
  };

  const collectCreature = (card: CardView, playerId: string, zone: number) => {
    const key = `c:${card.instanceId}`;
    const base = { kind: 'creature' as const, instanceId: card.instanceId, playerId, zone };
    upsertTarget(key, base, 'damage', card.damage);
    upsertTarget(key, base, 'burn', card.burnTokens ?? 0);
    upsertTarget(key, base, 'shield', card.shield);
    upsertTarget(key, base, 'attack_token', card.bonusAttack);
    upsertTarget(key, base, 'defense_token', card.bonusDefense);
  };

  const collectLand = (playerId: string, zone: number) => {
    if (!allowIce) return;
    const land = view.players[playerId]?.lands[zone];
    if (!land || land.iceTokens <= 0) return;
    upsertTarget(`l:${playerId}:${zone}`, { kind: 'land', playerId, zone }, 'ice', land.iceTokens);
  };

  const collectPlayer = (playerId: string) => {
    if (!allowBurn) return;
    const p = view.players[playerId];
    if (!p || p.eliminated || (p.burnTokens ?? 0) <= 0) return;
    upsertTarget(`p:${playerId}`, { kind: 'player', playerId }, 'burn', p.burnTokens);
  };

  const ref = spec.targetRef;
  if (!ref) {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p || p.eliminated) continue;
      p.zones.forEach((z, zone) => {
        for (const c of zoneCreaturesView(z)) collectCreature(c, pid, zone);
        collectLand(pid, zone);
      });
      collectPlayer(pid);
    }
  } else if (ref.kind === 'choice') {
    const picked = collected[ref.index ?? 0];
    if (picked?.kind === 'creature') {
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p || p.eliminated) continue;
        p.zones.forEach((z, zone) => {
          const c = zoneCreaturesView(z).find((x) => x.instanceId === picked.instanceId);
          if (c) collectCreature(c, pid, zone);
        });
      }
    } else if (picked?.kind === 'landscape') {
      collectLand(picked.player, picked.zone);
    } else if (picked?.kind === 'player') {
      collectPlayer(picked.playerId);
    }
  } else if (ref.kind === 'this_creature' && sourceInstanceId) {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p || p.eliminated) continue;
      p.zones.forEach((z, zone) => {
        const c = zoneCreaturesView(z).find((x) => x.instanceId === sourceInstanceId);
        if (c) collectCreature(c, pid, zone);
      });
    }
  } else if (ref.kind === 'each_creature_opponent') {
    for (const pid of view.order) {
      if (!isOpponent(view, pid)) continue;
      view.players[pid]!.zones.forEach((z, zone) => {
        for (const c of zoneCreaturesView(z)) collectCreature(c, pid, zone);
      });
    }
  } else if (ref.kind === 'each_own_land_and_hero') {
    const me = view.players[view.me];
    me?.lands.forEach((_l, zone) => collectLand(view.me, zone));
    collectPlayer(view.me);
  } else if (ref.kind === 'each_own_creature_and_land') {
    const me = view.players[view.me];
    me?.zones.forEach((z, zone) => {
      for (const c of zoneCreaturesView(z)) collectCreature(c, view.me, zone);
      collectLand(view.me, zone);
    });
  } else if (ref.kind === 'each_creature_yours') {
    view.players[view.me]?.zones.forEach((z, zone) => {
      for (const c of zoneCreaturesView(z)) collectCreature(c, view.me, zone);
    });
  } else if (ref.kind === 'each_creature') {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p || p.eliminated) continue;
      p.zones.forEach((z, zone) => {
        for (const c of zoneCreaturesView(z)) collectCreature(c, pid, zone);
      });
    }
  } else if (ref.kind === 'each_opponent_land') {
    for (const pid of view.order) {
      if (!isOpponent(view, pid)) continue;
      view.players[pid]!.lands.forEach((_l, zone) => collectLand(pid, zone));
    }
  } else if (ref.kind === 'each_land') {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p || p.eliminated) continue;
      p.lands.forEach((_l, zone) => collectLand(pid, zone));
    }
  } else if (ref.kind === 'this_lane_creatures' || ref.kind === 'this_lane_land' || ref.kind === 'this_lane_lands') {
    const lane = laneOf(view, sourceInstanceId, collected);
    if (lane) {
      const opp = opponentZoneForView(view, lane.player, lane.zone);
      if (ref.kind === 'this_lane_creatures') {
        for (const ownC of zoneCreaturesView(view.players[lane.player]?.zones[lane.zone])) {
          collectCreature(ownC, lane.player, lane.zone);
        }
        if (opp) {
          for (const oppC of zoneCreaturesView(view.players[opp.player]?.zones[opp.zone])) {
            collectCreature(oppC, opp.player, opp.zone);
          }
        }
      } else {
        collectLand(lane.player, lane.zone);
        if (ref.kind === 'this_lane_lands' && opp) collectLand(opp.player, opp.zone);
      }
    }
  }

  return {
    mode: spec.mode,
    tokenTypes: spec.tokenTypes,
    min,
    max,
    ...(ask.label ? { label: ask.label } : {}),
    targets: [...targetsMap.values()],
  };
}

/** Validate a `token_removal` removals array against a resolved `TokenRemovalView`. */
export function isValidTokenRemovalPicks(
  spec: TokenRemovalView | null,
  removals: Array<{
    kind: 'creature' | 'land' | 'player';
    instanceId?: string;
    playerId?: string;
    zone?: number;
    token: TokenKind;
    count: number;
  }>,
): boolean {
  if (!spec) return false;
  const availMap = new Map<string, number>();
  for (const t of spec.targets) {
    for (const [tok, count] of Object.entries(t.available)) {
      if (count > 0) {
        availMap.set(
          tokenPickKey({ kind: t.kind, instanceId: t.instanceId, playerId: t.playerId, zone: t.zone, token: tok as TokenKind }),
          count,
        );
      }
    }
  }
  const usedMap = new Map<string, number>();
  let total = 0;
  for (const r of removals) {
    if (!Number.isInteger(r.count) || r.count <= 0) return false;
    if (!spec.tokenTypes.includes(r.token)) return false;
    const key = tokenPickKey(r);
    const avail = availMap.get(key) ?? 0;
    const nextUsed = (usedMap.get(key) ?? 0) + r.count;
    if (nextUsed > avail) return false;
    usedMap.set(key, nextUsed);
    total += r.count;
  }
  return total >= spec.min && total <= spec.max;
}

/**
 * Обработка клика по кандидату: валидна ли цель для текущего ask'а и что
 * делать — collect (active), send (active, последняя) или resolve_choice
 * (pending, каждая цель — отдельная команда).
 */
export function pick(
  view: PlayerView,
  state: TargetingState,
  candidate: TargetChoice,
): { accepted: boolean; command?: Command; nextState?: TargetingState } {
  const ask = state.asks[state.askIndex];
  if (!ask) return { accepted: false };
  let isValid = false;
  if (ask.kind === 'damage_distribution') {
    isValid = candidate.kind === 'amounts';
  } else if (ask.kind === 'token_removal') {
    if (candidate.kind === 'token_removal') {
      const spec = resolveTokenRemovalSpec(view, ask, state.sourceInstanceId, state.collected);
      isValid = isValidTokenRemovalPicks(spec, candidate.removals);
    }
  } else if (ask.kind === 'amount') {
    isValid =
      candidate.kind === 'amount' &&
      Number.isInteger(candidate.value) &&
      candidate.value >= (ask.min ?? 0) &&
      candidate.value <= (ask.max ?? 99);
  } else {
    const valid = validTargets(view, ask, state.sourceInstanceId, state.collected, state.asks);
    isValid = valid.some((v) => JSON.stringify(v) === JSON.stringify(candidate));
  }
  if (!isValid) return { accepted: false };

  if (state.mode === 'pending') {
    return {
      accepted: true,
      command: {
        type: 'resolve_choice',
        player: view.me,
        answer: { targets: [candidate] },
      },
    };
  }

  const collected = [...state.collected, candidate];
  let nextIdx = state.askIndex + 1;
  if (ask.orNameSkip && candidate.kind === 'card') {
    const pickedCardId = findCardId(view, candidate.instanceId);
    const name = (pickedCardId ? catalog.getCard(pickedCardId)?.name : undefined)?.toLowerCase() ?? '';
    const patterns = ask.orNameSkip.name.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (patterns.some((pat) => name.includes(pat))) {
      nextIdx += ask.orNameSkip.skipCount;
    }
  }
  if (nextIdx < state.asks.length) {
    return {
      accepted: true,
      nextState: { ...state, askIndex: nextIdx, collected },
    };
  }
  return { accepted: true, command: buildCommand(state.base as Command, collected) };
}
