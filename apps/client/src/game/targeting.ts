import { catalog } from '@card-wars/content';
import type { PlayerView, TargetChoice } from '@card-wars/protocol';
import type { Command } from '@card-wars/protocol';

/**
 * Клиентский режим выбора целей (docs/MECHANICS-V2.md §5): цели собираются
 * по сценарию `targets` способности и уходят одной командой. Для pending
 * (триггеры, §6) каждая валидная цель отправляется отдельным resolve_choice —
 * сервер сам двигает askIndex.
 *
 * Точность подсветки: базовый landType карты; «считается …» (counts_as)
 * валидирует домен — редкий случай, клик по такой цели вернёт invalid_choice.
 */

export interface TargetAsk {
  kind: string;
  filter?: {
    ready?: boolean;
    landType?: string;
    /** Тип и стоимость карты (выбор из сброса). */
    cardType?: string;
    maxCost?: number;
    cardIds?: string[];
    nameContains?: string;
  };
  /** Числовой ввод (docs/MECHANICS-V2.md §H1). */
  min?: number;
  max?: number;
  options?: string[];
  label?: string;
  /** Только для damage_distribution: reassign (по умолчанию) | add (docs §H11). */
  mode?: 'reassign' | 'add';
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

/** Активная способность карты (один «ПРИЕМ» на карту). */
export function activeAbilityOf(cardId: string): { targets?: TargetAsk[]; text: string } | null {
  const card = catalog.getCard(cardId);
  const ability = card?.abilities?.find((a) => a.kind === 'active');
  if (!ability) return null;
  return { targets: ability.targets, text: ability.text };
}

/** Активная способность героя. */
export function activeAbilityOfHero(heroId: string): { targets?: TargetAsk[]; text: string } | null {
  const hero = catalog.getHero(heroId);
  const ability = hero?.ability;
  if (!ability || ability.kind !== 'active') return null;
  return { targets: ability.targets, text: ability.text };
}

function isOpponent(view: PlayerView, pid: string): boolean {
  if (pid === view.me) return false;
  const me = view.players[view.me]!;
  const other = view.players[pid]!;
  if (other.eliminated) return false;
  if (me.teamId && other.teamId === me.teamId) return false;
  return true;
}

function laneIndex(view: PlayerView, sourceInstanceId: string | null, collected: TargetChoice[]): number | null {
  if (sourceInstanceId) {
    const me = view.players[view.me]!;
    for (const zone of me.zones) {
      if (zone.creature?.instanceId === sourceInstanceId) return me.zones.indexOf(zone);
      if (zone.building?.instanceId === sourceInstanceId) return me.zones.indexOf(zone);
    }
    // источник мог уйти из игры (on_leave_play) — фолбэк на первый выбор
  }
  const first = collected.find((c) => c.kind === 'creature');
  if (first && first.kind === 'creature') {
    for (const pid of view.order) {
      const p = view.players[pid]!;
      const idx = p.zones.findIndex((z) => z.creature?.instanceId === first.instanceId);
      if (idx >= 0) return idx;
    }
  }
  return null;
}

function fieldCreatures(view: PlayerView, pid: string): TargetChoice[] {
  return (view.players[pid]!.zones.flatMap((z) => (z.creature ? [z.creature.instanceId] : [])))
    .map((instanceId) => ({ kind: 'creature' as const, instanceId }));
}

function cardLandType(cardId: string): string | undefined {
  return catalog.getCard(cardId)?.landType;
}

/** Тип и стоимость карты из руки/сброса (фильтр ask'а). */
function discardCardPasses(cardId: string, filter: NonNullable<TargetAsk['filter']>): boolean {
  const card = catalog.getCard(cardId);
  if (!card) return false;
  if (filter.cardType && card.type !== filter.cardType) return false;
  if (filter.maxCost !== undefined && card.cost > filter.maxCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(cardId)) return false;
  if (filter.landType && card.landType !== filter.landType) return false;
  if (filter.nameContains && !card.name.toLowerCase().includes(filter.nameContains.toLowerCase())) return false;
  return true;
}

/** Валидные цели для текущего ask'а (подсветка; финально валидирует домен). */
export function validTargets(
  view: PlayerView,
  ask: TargetAsk,
  sourceInstanceId: string | null,
  collected: TargetChoice[],
): TargetChoice[] {
  const me = view.players[view.me]!;
  const allCreatures = view.order.flatMap((pid) => fieldCreatures(view, pid));
  const passes = (candidate: TargetChoice): boolean => {
    const askFilter = ask.filter;
    if (!askFilter) return true;
    if (candidate.kind !== 'creature') return true;
    const instanceId = candidate.instanceId;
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
        .flatMap((pid) => {
          const zone = view.players[pid]!.zones[lane];
          return zone?.creature ? [{ kind: 'creature' as const, instanceId: zone.creature.instanceId }] : [];
        })
        .filter((c) => passes(c));
    }
    case 'lane_opponent_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) => {
          const zone = view.players[pid]!.zones[lane];
          return zone?.creature ? [{ kind: 'creature' as const, instanceId: zone.creature.instanceId }] : [];
        })
        .filter((c) => passes(c));
    }
    case 'opponent_player':
      return view.order.filter((pid) => isOpponent(view, pid)).map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'any_player':
      return view.order
        .filter((pid) => !view.players[pid]?.eliminated)
        .map((pid) => ({ kind: 'player' as const, playerId: pid }));
    case 'landscape':
      return allLands(view).filter((l) => {
        if (l.kind !== 'landscape') return false;
        if (ask.filter?.landType && view.players[l.player]?.lands[l.zone]?.type !== ask.filter.landType) {
          return false;
        }
        const freeSlot = freeSlotForLandAsk(view, collected);
        if (freeSlot && view.players[l.player]?.zones[l.zone]?.[freeSlot] !== null) return false;
        return true;
      });
    case 'own_landscape':
      return myLands(view).filter((l) => {
        if (l.kind !== 'landscape') return false;
        if (ask.filter?.landType && view.players[l.player]?.lands[l.zone]?.type !== ask.filter.landType) {
          return false;
        }
        const freeSlot = freeSlotForLandAsk(view, collected);
        if (freeSlot && view.players[l.player]?.zones[l.zone]?.[freeSlot] !== null) return false;
        return true;
      });
    case 'adjacent_creature': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return [lane - 1, lane + 1]
        .filter((z) => z >= 0 && z < me.zones.length)
        .flatMap((z) => (me.zones[z]!.creature ? [{ kind: 'creature' as const, instanceId: me.zones[z]!.creature!.instanceId }] : []))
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
          const creature = p.zones[z]!.creature;
          if (creature) out.push({ kind: 'creature', instanceId: creature.instanceId });
        }
      }
      return out.filter((c) => passes(c));
    }
    case 'own_building':
      return me.zones
        .flatMap((z) => (z.building ? [{ kind: 'creature' as const, instanceId: z.building.instanceId }] : []))
        .filter((c) => passes(c));
    case 'opponent_building':
      return view.order
        .filter((pid) => isOpponent(view, pid))
        .flatMap((pid) =>
          view.players[pid]!.zones.flatMap((z) =>
            z.building ? [{ kind: 'creature' as const, instanceId: z.building.instanceId }] : [],
          ),
        )
        .filter((c) => passes(c));
    case 'any_building':
      return view.order
        .flatMap((pid) =>
          view.players[pid]!.zones.flatMap((z) =>
            z.building ? [{ kind: 'creature' as const, instanceId: z.building.instanceId }] : [],
          ),
        )
        .filter((c) => passes(c));
    case 'lane_building': {
      const lane = laneIndex(view, sourceInstanceId, collected);
      if (lane === null) return [];
      return view.order
        .flatMap((pid) => {
          const zone = view.players[pid]!.zones[lane];
          return zone?.building ? [{ kind: 'creature' as const, instanceId: zone.building.instanceId }] : [];
        })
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
      // Публичные карты: всё, что в игре (включая компаньонов), плюс все стопки сброса.
      return view.order.flatMap((pid) => {
        const p = view.players[pid]!;
        const onField = p.zones.flatMap((z) =>
          [z.creature?.instanceId, z.building?.instanceId].filter((id): id is string => Boolean(id)),
        );
        const cards = [
          ...onField.map((instanceId) => ({ instanceId, cardId: findCardId(view, instanceId) ?? '' })),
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
      // Values are entered as a whole array by the HUD, not picked on the board.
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
  return view.order.flatMap((pid) =>
    view.players[pid]!.lands.map((_land, zone) => ({ kind: 'landscape' as const, player: pid, zone })),
  );
}

function freeSlotForLandAsk(view: PlayerView, collected: TargetChoice[]): 'creature' | 'building' | null {
  const pickedCard = collected.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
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
      if (zone.creature?.instanceId === instanceId) return zone.creature.cardId;
      if (zone.building?.instanceId === instanceId) return zone.building.cardId;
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
      if (zone.creature?.instanceId === instanceId) return zone.creature.flipped;
      if (zone.building?.instanceId === instanceId) return zone.building.flipped;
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
  destroyOwnCreature?: number;
  destroyOwnBuilding?: number;
  floopOwnCreature?: number;
  discardFromHandName?: string;
}

function buildAdditionalCostAsks(cost: AdditionalCostSpec | undefined): TargetAsk[] {
  if (!cost) return [];
  const asks: TargetAsk[] = [];
  for (let i = 0; i < (cost.discardFromHand ?? 0); i++) {
    asks.push({ kind: 'own_hand_card', label: 'Сбросьте карту с руки' });
  }
  if (cost.discardFromHandName) {
    asks.push({
      kind: 'own_hand_card',
      filter: { nameContains: cost.discardFromHandName },
      label: `Сбросьте карту со словом «${cost.discardFromHandName}»`,
    });
  }
  for (let i = 0; i < (cost.destroyOwnCreature ?? 0); i++) {
    asks.push({ kind: 'own_creature', label: 'Уничтожьте своё существо (цена)' });
  }
  for (let i = 0; i < (cost.destroyOwnBuilding ?? 0); i++) {
    asks.push({ kind: 'own_building', label: 'Уничтожьте своё строение (цена)' });
  }
  for (let i = 0; i < (cost.floopOwnCreature ?? 0); i++) {
    asks.push({ kind: 'own_creature', filter: { ready: true }, label: 'Флюпните своё существо (цена)' });
  }
  return asks;
}

function pendingAbilityOf(
  view: PlayerView,
  pending: NonNullable<PlayerView['pending']>,
) {
  const card = pending.cardId !== undefined ? catalog.getCard(pending.cardId) : null;
  const hero = !card && view.players[pending.player]?.heroId
    ? catalog.getHero(view.players[pending.player]!.heroId)
    : null;
  const ability = card
    ? card.abilities?.[pending.abilityIndex ?? 0]
    : hero?.ability;
  return { card, hero, ability };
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
      return ability?.targets?.[view.pending.askIndex ?? 0] ?? null;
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
  const fullAbility =
    kind === 'hero_ability'
      ? catalog.getHero(cardId)?.ability
      : kind === 'floop'
        ? catalog.getCard(cardId)?.abilities?.find((a) => a.kind === 'active')
        : catalog.getCard(cardId)?.abilities?.find((a) => a.trigger === 'on_cast');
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
  if (!ability) return null;
  const asks = ability.targets ?? [];
  if (asks.length === 0) return null;
  return {
    mode: 'pending',
    sourceInstanceId: pending.instanceId ?? null,
    asks,
    askIndex: pending.askIndex ?? 0,
    collected: [],
    label: card?.name ? `«${card.name}»: ${ability.text}` : (hero?.name ? `«${hero.name}»: ${ability.text}` : ability.text),
  };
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
  const valid = ask.kind === 'damage_distribution'
    ? (candidate.kind === 'amounts' ? [candidate] : [])
    : ask.kind === 'amount'
      ? (candidate.kind === 'amount' &&
         Number.isInteger(candidate.value) &&
         candidate.value >= (ask.min ?? 0) &&
         candidate.value <= (ask.max ?? 99)
           ? [candidate]
           : [])
      : validTargets(view, ask, state.sourceInstanceId, state.collected);
  if (!valid.some((v) => JSON.stringify(v) === JSON.stringify(candidate))) return { accepted: false };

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
  if (state.askIndex + 1 < state.asks.length) {
    return {
      accepted: true,
      nextState: { ...state, askIndex: state.askIndex + 1, collected },
    };
  }
  return { accepted: true, command: buildCommand(state.base as Command, collected) };
}
