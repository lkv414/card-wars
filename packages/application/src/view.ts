import {
  canPlayTopOfDeck,
  computeCombatForecast,
  computeEff,
  evaluateFloop,
  handCardHints,
  isFirstRoundRestricted,
  legalChoicesForAsk,
  mutedInstanceIds,
  opponentZoneFor,
  pendingDamageDistribution,
  pendingTokenRemoval,
  zoneBuildings,
  zoneCreatures,
} from '@card-wars/domain';
import type { DomainDeps, MatchState, PlayerId } from '@card-wars/domain';
import type { CardView, HandCardView, PendingChoiceView, PlayerPublicView, PlayerView, RevealedCardView, TeamView } from '@card-wars/protocol';

export interface ViewOptions {
  /** Journal lines accumulated by the server (already time-stamped). */
  journal?: string[];
  /** Live connection flags maintained by the Room; defaults to true. */
  connected?: Record<PlayerId, boolean>;
  /** Optional catalog land art IDs chosen by each player during deck building. */
  landIds?: Record<PlayerId, (string | null)[]>;
  /** Skip combat forecast calculation (e.g. fast headless bot training). */
  skipCombatForecast?: boolean;
}

function cardView(
  deps: DomainDeps,
  state: MatchState,
  instanceId: string,
  mutedIds: Set<string>,
  viewer: PlayerId,
): CardView {
  const inst = state.instances[instanceId]!;
  const eff = computeEff(state, deps, instanceId);
  const viewerTeam = state.players[viewer]?.teamId ?? null;
  const isTeammateCompanion =
    inst.location === 'companion' &&
    state.mode === 'teams' &&
    viewerTeam !== null &&
    state.players[inst.controller]?.teamId === viewerTeam;
  const floopEval =
    (inst.location === 'field' || inst.location === 'companion') &&
    (inst.controller === viewer || isTeammateCompanion)
      ? evaluateFloop(state, deps, viewer, instanceId)
      : null;
  return {
    instanceId,
    cardId: inst.cardId,
    damage: inst.damage,
    shield: inst.shield,
    bonusAttack: inst.bonusAttack,
    bonusDefense: inst.bonusDefense,
    burnTokens: inst.burnTokens ?? 0,
    flipped: inst.flipped,
    effAttack: eff.attack,
    effDefense: eff.defense,
    absorbed: (inst.absorbed ?? []).map((aid) => ({
      instanceId: aid,
      cardId: state.instances[aid]?.cardId ?? aid,
    })),
    muted: mutedIds.has(instanceId),
    ...(floopEval
      ? {
          canFloop: floopEval.ok,
          floopBlockReason: floopEval.ok ? null : floopEval.reason,
        }
      : {}),
  };
}

/** Ability referenced by a pending choice (cards or the hero), tolerating missing sources. */
function pendingAbility(deps: DomainDeps, state: MatchState) {
  const pending = state.pending;
  if (!pending) return undefined;
  const current = pending.current;
  if (current.syntheticAbility) return current.syntheticAbility;
  if (current.inheritedCardId !== undefined && current.inheritedAbilityIndex !== undefined) {
    return deps.catalog.getCard(current.inheritedCardId)?.abilities?.[current.inheritedAbilityIndex];
  }
  if (current.instanceId) {
    const cardId = state.instances[current.instanceId]?.cardId ?? current.cardId;
    return cardId ? deps.catalog.getCard(cardId)?.abilities?.[current.abilityIndex] : undefined;
  }
  const hero = deps.catalog.getHero(state.players[current.player]!.heroId);
  if (current.abilityIndex === 0) return hero?.ability;
  return hero?.abilities?.[current.abilityIndex - 1];
}

/** Which ask of which ability is awaited (total count read from the catalog). */
function pendingView(deps: DomainDeps, state: MatchState, me: PlayerId): PendingChoiceView {
  const pending = state.pending!;
  const kind = pending.ask.kind;
  const ability = pendingAbility(deps, state);
  const askCount = kind === 'optional' ? undefined : ability?.targets?.length;
  const ask = kind === 'optional' ? undefined : ability?.targets?.[pending.ask.askIndex];
  const current = pending.current;
  const damageDistribution = pendingDamageDistribution(state, deps);
  const tokenRemoval = pendingTokenRemoval(state, deps);
  // Private to the deciding player only: never leak private hand/peek targets to opponents.
  const validTargets =
    pending.player === me && (kind === 'target' || kind === 'effect_step') && ask
      ? legalChoicesForAsk(
          state,
          deps,
          { player: current.player, instanceId: current.instanceId },
          ask,
          pending.ask.collected,
        )
      : undefined;
  return {
    player: pending.player,
    kind,
    askIndex: kind === 'target' || kind === 'effect_step' ? pending.ask.askIndex : undefined,
    askCount,
    // Способность напечатана на карте/листе героя — публичная информация.
    cardId: current.cardId ?? undefined,
    instanceId: current.instanceId,
    abilityIndex: current.abilityIndex,
    askKind: kind === 'optional' ? 'optional' : ask?.kind,
    ...(ask?.label ? { askLabel: ask.label } : {}),
    ...(ask?.options ? { askOptions: [...ask.options] } : {}),
    ...(ask?.min !== undefined ? { askMin: ask.min } : {}),
    ...(ask?.max !== undefined ? { askMax: ask.max } : {}),
    ...(damageDistribution ? { damageDistribution } : {}),
    ...(tokenRemoval ? { tokenRemoval } : {}),
    ...(current.syntheticTitle ? { syntheticTitle: current.syntheticTitle } : {}),
    ...(current.syntheticAbility?.text ? { syntheticText: current.syntheticAbility.text } : {}),
    ...(validTargets !== undefined ? { validTargets } : {}),
  };
}

/**
 * The ONLY place a personal view of the match is built (docs/NETWORK.md).
 * Opponent hands and deck contents never leave this function: the view carries
 * counts only. Everything else is public by the rules.
 */
export function viewFor(
  deps: DomainDeps,
  state: MatchState,
  me: PlayerId,
  options: ViewOptions = {},
): PlayerView {
  const muted = mutedInstanceIds(state, deps);
  const players: Record<string, PlayerPublicView> = {};
  for (const pid of state.order) {
    const p = state.players[pid]!;
    const hero = deps.catalog.getHero(p.heroId);
    const heroAbList = [
      ...(hero?.ability ? [{ ab: hero.ability, idx: 0 }] : []),
      ...(hero?.abilities ?? []).map((ab, i) => ({ ab, idx: i + 1 })),
    ];
    const heroAbilityUsesThisTurn = heroAbList.reduce((max, { idx }) => {
      const k = `${pid}:hero:${idx}`;
      return Math.max(max, state.abilityUseCounts[k] ?? 0, state.abilityUses[k] === state.turn ? 1 : 0);
    }, 0);
    const heroOncePerGameUsed = Boolean(
      p.heroOncePerGameUsed ||
        heroAbList.some(({ ab, idx }) => ab.oncePerGame && state.abilityUses[`${pid}:hero:${idx}`] !== undefined),
    );
    players[pid] = {
      id: p.id,
      nickname: p.nickname,
      heroId: p.heroId,
      lives: p.lives,
      maxLives: p.maxLives,
      actions: p.actions,
      burnTokens: p.burnTokens ?? 0,
      connected: options.connected?.[pid] ?? true,
      lands: p.lands.map((land, i) => {
        const artId = land.originalType === undefined ? options.landIds?.[pid]?.[i] ?? undefined : undefined;
        return {
          type: land.type,
          frozen: land.frozen,
          flipped: land.flipped,
          iceTokens: land.iceTokens,
          ...(artId ? { artId } : {}),
        };
      }),
      zones: p.zones.map((zone, zoneIdx) => {
        const creatures = zoneCreatures(zone).map((cid) => cardView(deps, state, cid, muted, me));
        const buildings = zoneBuildings(zone).map((bid) => cardView(deps, state, bid, muted, me));
        return {
          creature: creatures[0] ?? null,
          creatures,
          building: buildings[0] ?? null,
          buildings,
          facing: opponentZoneFor(state, pid, zoneIdx),
        };
      }),
      deckCount: p.deck.length,
      handCount: p.hand.length,
      discard: p.discard.map((id) => ({ instanceId: id, cardId: state.instances[id]!.cardId })),
      companion: p.companion ? cardView(deps, state, p.companion, muted, me) : null,
      surrendered: p.surrendered,
      eliminated: p.eliminated,
      teamId: p.teamId,
      battleReady: p.battleReady,
      mulliganDecision: state.status === 'mulligan' ? (state.mulliganDecisions[pid] ?? null) : null,
      canMulligan:
        state.status === 'mulligan'
          ? !p.eliminated &&
            state.mulliganDecisions[pid] === undefined &&
            p.mulligansUsed < deps.config.mulliganCount
          : Boolean(
              state.instantStart &&
                state.status === 'running' &&
                state.round === 1 &&
                !p.eliminated &&
                p.mulligansUsed < deps.config.mulliganCount &&
                !p.mulliganLocked,
            ),
      freeDrawsRemaining: p.freeDrawsRemaining ?? 0,
      heroAbilityUsesThisTurn,
      heroOncePerGameUsed,
      ...(canPlayTopOfDeck(state, deps, pid) && p.deck.length > 0
        ? {
            revealedTopDeck: (() => {
              const topId = p.deck[0]!;
              const topInst = state.instances[topId]!;
              if (pid !== me) return { instanceId: topId, cardId: topInst.cardId };
              const hints = handCardHints(state, deps, me, topId);
              return {
                instanceId: topId,
                cardId: topInst.cardId,
                baseCost: hints.baseCost,
                effectiveCost: hints.effectiveCost,
                ...(hints.rumbleZones.length > 0 ? { rumbleZones: hints.rumbleZones } : {}),
                ...(hints.frozenBypassZones.length > 0 ? { frozenBypassZones: hints.frozenBypassZones } : {}),
                ...(hints.effectReasons.length > 0 ? { effectReasons: hints.effectReasons } : {}),
              };
            })(),
          }
        : {}),
    };
  }

  const teams: Record<string, TeamView> | null = state.teams
    ? Object.fromEntries(
        Object.entries(state.teams).map(([id, team]) => [
          id,
          {
            id: team.id,
            playerIds: [...team.playerIds],
            lives: team.lives,
            maxLives: team.maxLives,
            eliminated: team.eliminated,
          },
        ]),
      )
    : null;

  const myPlayer = state.players[me];
  if (!myPlayer) throw new Error(`viewFor: unknown player ${me}`);

  const revealed: Record<string, RevealedCardView[]> = {};
  for (const [pid, cardIds] of Object.entries(state.revealed)) {
    if (cardIds.length === 0) continue;
    revealed[pid] = cardIds.map((instanceId) => ({
      instanceId,
      cardId: state.instances[instanceId]!.cardId,
    }));
  }

  const playableFreeIds: string[] = [];
  const myHand: HandCardView[] = myPlayer.hand.map((id): HandCardView => {
    const inst = state.instances[id]!;
    const hints = handCardHints(state, deps, me, id);
    if (hints.effectiveCost === 0) {
      playableFreeIds.push(id);
    }
    return {
      instanceId: id,
      cardId: inst.cardId,
      baseCost: hints.baseCost,
      effectiveCost: hints.effectiveCost,
      ...(hints.rumbleZones.length > 0 ? { rumbleZones: hints.rumbleZones } : {}),
      ...(hints.frozenBypassZones.length > 0 ? { frozenBypassZones: hints.frozenBypassZones } : {}),
      ...(hints.effectReasons.length > 0 ? { effectReasons: hints.effectReasons } : {}),
    };
  });

  const firstRoundRestricted = isFirstRoundRestricted(state, me);
  return {
    status: state.status,
    phase: state.phase,
    mode: state.mode,
    teamVariant: state.teamVariant,
    anyLand: Boolean(state.anyLand),
    simplifiedDiscard: Boolean(state.simplifiedDiscard),
    lethalExceedsDefense: Boolean(state.lethalExceedsDefense),
    firstRoundRestricted,
    canAttackThisTurn: !firstRoundRestricted,
    combatForecast: options.skipCombatForecast ? [] : computeCombatForecast(state, deps, me),
    teams,
    turn: state.turn,
    round: state.round,
    activePlayers: [...state.activePlayers],
    activePlayer: state.activePlayer,
    order: state.order,
    me,
    players,
    myHand,
    playableFreeIds,
    castSpells: state.castSpells.map((id) => ({
      instanceId: id,
      cardId: state.instances[id]!.cardId,
      player: state.instances[id]!.controller,
    })),
    // Fact of awaiting only — the prompt itself is rendered from catalog data.
    // Public: reveal effects expose the selected cards to both sides.
    revealed,
    // PRIVATE peek window (Рикардио, docs/MECHANICS-V2.md §H8): owner-only.
    myPeek: (state.peeks[me] ?? []).map((instanceId) => ({
      instanceId,
      cardId: state.instances[instanceId]!.cardId,
    })),
    pending: state.pending ? pendingView(deps, state, me) : null,
    winners: state.winners,
    finishReason: state.finishReason,
    journal: options.journal ?? [],
    myWord: state.chosenWord[me] ?? null,
  };
}
