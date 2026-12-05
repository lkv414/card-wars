import type { CardCatalog, CardData, GameConfig, TargetAsk } from '@card-wars/domain';
import type { Command, PlayerView, TargetChoice } from '@card-wars/protocol';

// Server-side bot heuristic (docs/NETWORK.md «Боты»). Purely a function of the
// bot's personal view + public catalog: hidden cards of other players are never used.
// Resolves choices/targets, plays cards, floops, draws extra and goes to battle.

export interface BotDeps {
  catalog: CardCatalog;
  config: GameConfig;
}

type CardSlot = 'creature' | 'building';

function cardOf(deps: BotDeps, cardId: string): CardData | undefined {
  return deps.catalog.getCard(cardId);
}

function opponentsOfView(view: PlayerView): string[] {
  const me = view.players[view.me]!;
  return view.order.filter((pid) => {
    if (pid === view.me) return false;
    const p = view.players[pid]!;
    if (p.eliminated) return false;
    if (me.teamId && p.teamId === me.teamId) return false;
    return true;
  });
}

function cardPassesAskFilter(
  view: PlayerView,
  deps: BotDeps,
  pid: string,
  zone: number,
  card: { cardId: string; flipped: boolean },
  filter: TargetAsk['filter'],
): boolean {
  if (!filter) return true;
  if (filter.ready && card.flipped) return false;
  const meta = cardOf(deps, card.cardId);
  if (filter.landType && meta?.landType !== filter.landType && view.players[pid]?.lands[zone]?.type !== filter.landType) {
    return false;
  }
  if (filter.cardType && meta?.type !== filter.cardType) return false;
  if (filter.maxCost !== undefined && (meta?.cost ?? 99) > filter.maxCost) return false;
  if (filter.cardIds && !filter.cardIds.includes(card.cardId)) return false;
  return true;
}

function pickTargetForAsk(
  view: PlayerView,
  deps: BotDeps,
  ask: TargetAsk,
  sourceZone: number | null = null,
  beneficial = false,
): TargetChoice | null {
  const me = view.players[view.me]!;
  const opponents = opponentsOfView(view);

  if (ask.kind === 'any_player' || ask.kind === 'opponent_player') {
    const targetPid = opponents[0] ?? view.order.find((p) => p !== view.me) ?? view.me;
    return { kind: 'player', playerId: targetPid };
  }
  if (ask.kind === 'lane_creature' || ask.kind === 'lane_opponent_creature') {
    if (sourceZone === null) return null;
    for (const pid of opponents) {
      const c = view.players[pid]!.zones[sourceZone]?.creature;
      if (c && cardPassesAskFilter(view, deps, pid, sourceZone, c, ask.filter)) {
        return { kind: 'creature', instanceId: c.instanceId };
      }
    }
    if (ask.kind === 'lane_creature') {
      const c = me.zones[sourceZone]?.creature;
      if (c && cardPassesAskFilter(view, deps, view.me, sourceZone, c, ask.filter)) {
        return { kind: 'creature', instanceId: c.instanceId };
      }
    }
    return null;
  }
  if (ask.kind === 'adjacent_creature' || ask.kind === 'adjacent_any_creature') {
    if (sourceZone === null) return null;
    const adj = [sourceZone - 1, sourceZone + 1].filter((z) => z >= 0 && z < me.zones.length);
    for (const z of adj) {
      const c = me.zones[z]!.creature;
      if (c && cardPassesAskFilter(view, deps, view.me, z, c, ask.filter)) {
        return { kind: 'creature', instanceId: c.instanceId };
      }
    }
    if (ask.kind === 'adjacent_any_creature') {
      for (const pid of opponents) {
        for (const z of adj) {
          const c = view.players[pid]!.zones[z]?.creature;
          if (c && cardPassesAskFilter(view, deps, pid, z, c, ask.filter)) {
            return { kind: 'creature', instanceId: c.instanceId };
          }
        }
      }
    }
    return null;
  }
  if (ask.kind === 'any_creature' || ask.kind === 'opponent_creature') {
    const scanPlayers =
      ask.kind === 'opponent_creature'
        ? opponents
        : beneficial
          ? [view.me, ...opponents]
          : [...opponents, view.me];
    for (const pid of scanPlayers) {
      const zones = view.players[pid]!.zones;
      for (let z = 0; z < zones.length; z++) {
        const c = zones[z]!.creature;
        if (c && cardPassesAskFilter(view, deps, pid, z, c, ask.filter)) {
          return { kind: 'creature', instanceId: c.instanceId };
        }
      }
    }
    return null;
  }
  if (ask.kind === 'own_creature') {
    for (let z = 0; z < me.zones.length; z++) {
      const c = me.zones[z]!.creature;
      if (c && cardPassesAskFilter(view, deps, view.me, z, c, ask.filter)) {
        return { kind: 'creature', instanceId: c.instanceId };
      }
    }
    return null;
  }
  if (ask.kind === 'own_building') {
    for (let z = 0; z < me.zones.length; z++) {
      const b = me.zones[z]!.building;
      if (b && cardPassesAskFilter(view, deps, view.me, z, b, ask.filter)) {
        return { kind: 'creature', instanceId: b.instanceId };
      }
    }
    return null;
  }
  if (ask.kind === 'opponent_building' || ask.kind === 'any_building') {
    for (const pid of opponents) {
      const zones = view.players[pid]!.zones;
      for (let z = 0; z < zones.length; z++) {
        const b = zones[z]!.building;
        if (b && cardPassesAskFilter(view, deps, pid, z, b, ask.filter)) {
          return { kind: 'creature', instanceId: b.instanceId };
        }
      }
    }
    if (ask.kind === 'any_building') {
      for (let z = 0; z < me.zones.length; z++) {
        const b = me.zones[z]!.building;
        if (b && cardPassesAskFilter(view, deps, view.me, z, b, ask.filter)) {
          return { kind: 'creature', instanceId: b.instanceId };
        }
      }
    }
    return null;
  }
  if (ask.kind === 'lane_building') {
    if (sourceZone === null) return null;
    const ownB = me.zones[sourceZone]?.building;
    if (ownB && cardPassesAskFilter(view, deps, view.me, sourceZone, ownB, ask.filter)) {
      return { kind: 'creature', instanceId: ownB.instanceId };
    }
    for (const pid of opponents) {
      const b = view.players[pid]!.zones[sourceZone]?.building;
      if (b && cardPassesAskFilter(view, deps, pid, sourceZone, b, ask.filter)) {
        return { kind: 'creature', instanceId: b.instanceId };
      }
    }
    return null;
  }
  if (ask.kind === 'landscape' || ask.kind === 'own_landscape') {
    for (let z = 0; z < me.lands.length; z++) {
      const land = me.lands[z]!;
      if (ask.filter?.landType && land.type !== ask.filter.landType) continue;
      return { kind: 'landscape', player: view.me, zone: z };
    }
    return { kind: 'landscape', player: view.me, zone: 0 };
  }
  if (ask.kind === 'own_hand_card') {
    for (const c of view.myHand) {
      const meta = cardOf(deps, c.cardId);
      if (ask.filter?.cardType && meta?.type !== ask.filter.cardType) continue;
      if (ask.filter?.maxCost !== undefined && (meta?.cost ?? 99) > ask.filter.maxCost) continue;
      if (ask.filter?.cardIds && !ask.filter.cardIds.includes(c.cardId)) continue;
      return { kind: 'card', instanceId: c.instanceId };
    }
    return null;
  }
  if (ask.kind === 'heal_or_damage') {
    return { kind: 'mode', mode: 'damage' };
  }
  if (ask.kind === 'choose_option') {
    return { kind: 'option', option: ask.options?.[0] ?? 'corn' };
  }
  if (ask.kind === 'amount') {
    return { kind: 'amount', value: ask.min ?? 1 };
  }
  if (ask.kind === 'peek_card') {
    const peek = view.myPeek[0];
    return peek ? { kind: 'card', instanceId: peek.instanceId } : null;
  }
  if (ask.kind === 'revealed_card') {
    const revealed = view.revealed[view.me];
    return revealed && revealed.length > 0 ? { kind: 'card', instanceId: revealed[0]!.instanceId } : null;
  }
  if (ask.kind === 'own_discard_card' || ask.kind === 'any_discard_card' || ask.kind === 'visible_card') {
    const pool =
      ask.kind === 'own_discard_card'
        ? me.discard
        : [...me.discard, ...opponents.flatMap((pid) => view.players[pid]!.discard)];
    for (const d of pool) {
      const meta = cardOf(deps, d.cardId);
      if (ask.filter?.cardType && meta?.type !== ask.filter.cardType) continue;
      if (ask.filter?.maxCost !== undefined && (meta?.cost ?? 99) > ask.filter.maxCost) continue;
      if (ask.filter?.cardIds && !ask.filter.cardIds.includes(d.cardId)) continue;
      return { kind: 'card', instanceId: d.instanceId };
    }
    if (ask.kind === 'visible_card') {
      for (const pid of view.order) {
        const zones = view.players[pid]!.zones;
        for (const z of zones) {
          if (z.creature) return { kind: 'card', instanceId: z.creature.instanceId };
          if (z.building) return { kind: 'card', instanceId: z.building.instanceId };
        }
      }
    }
    return null;
  }
  return null;
}

function isBeneficialAbility(effect: unknown): boolean {
  if (!effect || typeof effect !== 'object') return false;
  const first = Array.isArray(effect) ? effect[0] : effect;
  const op = (first as { op?: string; amount?: unknown } | undefined)?.op;
  if (op === 'heal' || op === 'gain_shield' || op === 'unflip' || op === 'ready_creature') return true;
  if (op === 'stat_buff' && typeof (first as { amount?: unknown }).amount === 'number') {
    return ((first as { amount: number }).amount) > 0;
  }
  return false;
}

function buildTargetsList(
  view: PlayerView,
  deps: BotDeps,
  asks: TargetAsk[] | undefined,
  sourceZone: number | null = null,
  beneficial = false,
): TargetChoice[] | null {
  if (!asks || asks.length === 0) return [];
  const out: TargetChoice[] = [];
  for (const ask of asks) {
    const choice = pickTargetForAsk(view, deps, ask, sourceZone, beneficial);
    if (!choice) return null;
    out.push(choice);
  }
  return out;
}

function resolvePendingForBot(view: PlayerView, deps: BotDeps): Command {
  const pending = view.pending!;
  if (pending.kind === 'optional') {
    return {
      type: 'resolve_choice',
      player: view.me,
      answer: { proceed: true },
    };
  }

  const me = view.players[view.me]!;
  const ability = pending.cardId
    ? cardOf(deps, pending.cardId)?.abilities?.[pending.abilityIndex ?? 0]
    : deps.catalog.getHero(me.heroId)?.ability;
  const ask = ability?.targets?.[pending.askIndex ?? 0];
  let sourceZone: number | null = null;
  if (pending.instanceId) {
    const idx = me.zones.findIndex(
      (z) => z.creature?.instanceId === pending.instanceId || z.building?.instanceId === pending.instanceId,
    );
    if (idx >= 0) sourceZone = idx;
  }
  const picked = ask
    ? pickTargetForAsk(view, deps, ask, sourceZone, isBeneficialAbility(ability?.effect))
    : null;

  return {
    type: 'resolve_choice',
    player: view.me,
    answer: picked ? { targets: [picked] } : {},
  };
}

function isFirstRoundFloopForbidden(view: PlayerView): boolean {
  if (view.round !== 1) return false;
  if (view.mode === 'teams') {
    if (view.teamVariant === 'wall') return true;
    return view.order.indexOf(view.activePlayer) < 3;
  }
  return view.activePlayer === view.order[0];
}

function findFloop(view: PlayerView, deps: BotDeps): Command | null {
  const me = view.players[view.me]!;
  if (isFirstRoundFloopForbidden(view)) {
    return null;
  }
  for (let i = 0; i < me.zones.length; i++) {
    const creature = me.zones[i]!.creature;
    if (!creature || creature.flipped) continue;
    const meta = cardOf(deps, creature.cardId);
    const active = meta?.abilities?.find((a) => a.kind === 'active');
    if (!active) continue;
    const cost = active.cost ?? 0;
    if (cost <= me.actions && !active.additionalCost && !active.conditions?.length) {
      if (Array.isArray(active.effect)) {
        return { type: 'floop', player: view.me, instanceId: creature.instanceId };
      }
      const targets = buildTargetsList(view, deps, active.targets, i, isBeneficialAbility(active.effect));
      if (targets === null) continue;
      return targets.length > 0
        ? { type: 'floop', player: view.me, instanceId: creature.instanceId, targets }
        : { type: 'floop', player: view.me, instanceId: creature.instanceId };
    }
  }
  return null;
}

function landRequirementMet(view: PlayerView, landType: string, required: number): boolean {
  const me = view.players[view.me]!;
  let count = 0;
  for (const land of me.lands) {
    if (land.flipped) continue;
    if (landType === 'rainbow' || land.type === 'rainbow' || land.type === landType) count++;
  }
  return count >= required;
}

function emptyZone(
  view: PlayerView,
  slot: CardSlot,
  frozenBypassZones?: number[],
): number | null {
  const me = view.players[view.me]!;
  for (let i = 0; i < me.zones.length; i++) {
    if (me.zones[i]![slot] !== null) continue;
    if (slot === 'creature' && me.lands[i]?.frozen && !frozenBypassZones?.includes(i)) continue;
    return i;
  }
  return null;
}

function findPlay(view: PlayerView, deps: BotDeps): Command | null {
  const me = view.players[view.me]!;
  let best: { score: number; command: Command } | null = null;

  for (const card of view.myHand) {
    const meta = cardOf(deps, card.cardId);
    const cost = card.effectiveCost ?? meta?.cost ?? 0;
    if (!meta || cost > me.actions) continue;
    const reqLands =
      meta.landType === 'rainbow'
        ? cost
        : Math.max(deps.config.landRequirementPerCard, cost);
    if (!view.anyLand && !landRequirementMet(view, meta.landType, reqLands)) continue;

    if (meta.type === 'companion') {
      if (view.mode !== 'teams') continue;
      if (me.companion) continue;
      const score = 5 + meta.cost;
      if (!best || score > best.score) {
        best = { score, command: { type: 'play_card', player: view.me, instanceId: card.instanceId } };
      }
      continue;
    }

    if (meta.type === 'spell') {
      const castAbility = meta.abilities?.find((a) => a.trigger === 'on_cast');
      if (castAbility?.additionalCost || castAbility?.conditions?.length) continue;
      const targets = Array.isArray(castAbility?.effect)
        ? []
        : buildTargetsList(view, deps, castAbility?.targets, null, isBeneficialAbility(castAbility?.effect));
      if (targets === null) continue;
      const score = 20 + meta.cost * 10;
      if (!best || score > best.score) {
        best = {
          score,
          command:
            targets.length > 0
              ? { type: 'play_card', player: view.me, instanceId: card.instanceId, targets }
              : { type: 'play_card', player: view.me, instanceId: card.instanceId },
        };
      }
      continue;
    }

    const slot: CardSlot = meta.type === 'creature' ? 'creature' : 'building';
    const zone = emptyZone(view, slot, card.frozenBypassZones);
    if (zone === null) continue;
    const score = (meta.attack ?? 0) + (meta.defense ?? 0) + meta.cost * 10 + (slot === 'creature' ? 5 : 0);
    if (!best || score > best.score) {
      best = {
        score,
        command: { type: 'play_card', player: view.me, instanceId: card.instanceId, zone },
      };
    }
  }
  return best?.command ?? null;
}

function shouldMulligan(view: PlayerView, deps: BotDeps): boolean {
  const cheap = view.myHand.filter((card) => {
    const meta = cardOf(deps, card.cardId);
    return meta ? meta.cost <= 2 : false;
  }).length;
  return cheap < 2;
}

/** One command for a bot that needs to act, or null when it should wait. */
export function decideBotCommand(view: PlayerView, deps: BotDeps): Command | null {
  const me = view.players[view.me]!;

  if (view.status === 'mulligan') {
    if (me.mulliganDecision !== null) return null;
    return shouldMulligan(view, deps)
      ? { type: 'mulligan', player: view.me }
      : { type: 'keep_hand', player: view.me };
  }

  // Answer pending choice if awaiting this bot
  if (view.pending && view.pending.player === view.me) {
    return resolvePendingForBot(view, deps);
  }

  // Match-start word choice for hero ability
  const heroSetup = deps.catalog.getHero(me.heroId)?.wordSetup;
  if (view.status === 'running' && heroSetup && !view.myWord) {
    const len = Math.max(heroSetup.min, Math.min(heroSetup.max, 5));
    const word = 'картакартакарта'.slice(0, len);
    return { type: 'choose_word', player: view.me, word };
  }

  if (view.status !== 'running') return null;
  if (!view.activePlayers.includes(view.me)) return null;
  if (me.battleReady) return null;
  if (view.phase !== 'main') return null;

  if (me.actions > 0) {
    const play = findPlay(view, deps);
    if (play) return play;

    const floop = findFloop(view, deps);
    if (floop) return floop;

    if (me.actions >= deps.config.extraDrawCost && me.deckCount > 5 && me.handCount < 8) {
      return { type: 'draw_extra', player: view.me };
    }
  }
  return { type: 'go_battle', player: view.me };
}
