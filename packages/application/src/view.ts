import { computeEff, handCardHints, pendingDamageDistribution } from '@card-wars/domain';
import type { DomainDeps, MatchState, PlayerId } from '@card-wars/domain';
import type { CardView, HandCardView, PendingChoiceView, PlayerPublicView, PlayerView, RevealedCardView, TeamView } from '@card-wars/protocol';

export interface ViewOptions {
  /** Journal lines accumulated by the server (already time-stamped). */
  journal?: string[];
  /** Live connection flags maintained by the Room; defaults to true. */
  connected?: Record<PlayerId, boolean>;
  /** Optional catalog land art IDs chosen by each player during deck building. */
  landIds?: Record<PlayerId, (string | null)[]>;
}

function cardView(
  deps: DomainDeps,
  state: MatchState,
  instanceId: string,
): CardView {
  const inst = state.instances[instanceId]!;
  const eff = computeEff(state, deps, instanceId);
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
  };
}

/** Ability referenced by a pending choice (cards or the hero), tolerating missing sources. */
function pendingAbility(deps: DomainDeps, state: MatchState) {
  const pending = state.pending;
  if (!pending) return undefined;
  const current = pending.current;
  if (current.instanceId) {
    const cardId = state.instances[current.instanceId]?.cardId ?? current.cardId;
    return cardId ? deps.catalog.getCard(cardId)?.abilities?.[current.abilityIndex] : undefined;
  }
  return deps.catalog.getHero(state.players[current.player]!.heroId)?.ability;
}

/** Which ask of which ability is awaited (total count read from the catalog). */
function pendingView(deps: DomainDeps, state: MatchState): PendingChoiceView {
  const pending = state.pending!;
  const kind = pending.ask.kind;
  const askCount = kind === 'optional' ? undefined : pendingAbility(deps, state)?.targets?.length;
  const current = pending.current;
  const damageDistribution = pendingDamageDistribution(state, deps);
  return {
    player: pending.player,
    kind,
    askIndex: kind === 'target' || kind === 'effect_step' ? pending.ask.askIndex : undefined,
    askCount,
    // Способность напечатана на карте/листе героя — публичная информация.
    cardId: current.cardId ?? undefined,
    instanceId: current.instanceId,
    abilityIndex: current.abilityIndex,
    ...(damageDistribution ? { damageDistribution } : {}),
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
  const players: Record<string, PlayerPublicView> = {};
  for (const pid of state.order) {
    const p = state.players[pid]!;
    const heroUseKey = `${pid}:hero:0`;
    const heroAbilityUsesThisTurn = Math.max(
      state.abilityUseCounts[heroUseKey] ?? 0,
      state.abilityUses[heroUseKey] === state.turn ? 1 : 0,
    );
    const heroOncePerGameUsed = Boolean(
      p.heroOncePerGameUsed ||
        (deps.catalog.getHero(p.heroId)?.ability?.oncePerGame && state.abilityUses[heroUseKey] !== undefined),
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
      zones: p.zones.map((zone) => ({
        creature: zone.creature ? cardView(deps, state, zone.creature) : null,
        building: zone.building ? cardView(deps, state, zone.building) : null,
      })),
      deckCount: p.deck.length,
      handCount: p.hand.length,
      discard: p.discard.map((id) => ({ instanceId: id, cardId: state.instances[id]!.cardId })),
      companion: p.companion ? cardView(deps, state, p.companion) : null,
      surrendered: p.surrendered,
      eliminated: p.eliminated,
      teamId: p.teamId,
      battleReady: p.battleReady,
      mulliganDecision: state.status === 'mulligan' ? (state.mulliganDecisions[pid] ?? null) : null,
      heroAbilityUsesThisTurn,
      heroOncePerGameUsed,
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

  return {
    status: state.status,
    phase: state.phase,
    mode: state.mode,
    teamVariant: state.teamVariant,
    anyLand: Boolean(state.anyLand),
    simplifiedDiscard: Boolean(state.simplifiedDiscard),
    teams,
    turn: state.turn,
    round: state.round,
    activePlayers: [...state.activePlayers],
    activePlayer: state.activePlayer,
    order: state.order,
    me,
    players,
    myHand: myPlayer.hand.map((id): HandCardView => {
      const inst = state.instances[id]!;
      const hints = handCardHints(state, deps, me, id);
      return {
        instanceId: id,
        cardId: inst.cardId,
        baseCost: hints.baseCost,
        effectiveCost: hints.effectiveCost,
        ...(hints.rumbleZones.length > 0 ? { rumbleZones: hints.rumbleZones } : {}),
        ...(hints.frozenBypassZones.length > 0 ? { frozenBypassZones: hints.frozenBypassZones } : {}),
        ...(hints.effectReasons.length > 0 ? { effectReasons: hints.effectReasons } : {}),
      };
    }),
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
    pending: state.pending ? pendingView(deps, state) : null,
    winners: state.winners,
    finishReason: state.finishReason,
    journal: options.journal ?? [],
    myWord: state.chosenWord[me] ?? null,
  };
}
