import { createRngState, shuffle } from '../rng';
import type { DomainDeps } from '../commands';
import { validateDeckRules } from '../deck';
import { DomainError } from '../errors';
import type { GameEvent } from '../events';
import type {
  LandType,
  MatchMode,
  MatchState,
  PlayerId,
  TeamState,
  TeamVariant,
} from '../types';
import { startTurn } from './turn';

export interface PlayerSetup {
  id: PlayerId;
  nickname: string;
  heroId: string;
  /** Card ids, catalog order; length = config.deckSize. */
  deck: string[];
  lands: LandType[];
}

export interface MatchSetup {
  players: PlayerSetup[];
  seed: number;
  /** Optional extra 96-bit entropy combined with `seed` for full 128-bit PRNG initialization. */
  seedEntropy?: readonly [number, number, number];
  /** Defaults to FFA (docs/RULES.md). */
  mode?: MatchMode;
  /** Required for team mode; ignored for FFA. */
  teamVariant?: TeamVariant | null;
  /** Optional lobby rule: allow playing cards regardless of land types/counts (docs/RULES.md). */
  anyLand?: boolean;
  /** Optional lobby rule: allow free discard from field/hand and unfreezing from field (docs/RULES.md). */
  simplifiedDiscard?: boolean;
  /** Optional lobby rule: creatures die only when damage strictly exceeds defense (Russian PDF variant). */
  lethalExceedsDefense?: boolean;
  /** Extension hook for manual attack-order selection (defaults to false: left-to-right). */
  manualAttackOrder?: boolean;
  /** Skip blocking mulligan screen: start immediately in `running` with optional round-1 mulligan. */
  instantStart?: boolean;
  /** Require player to claim their 1 free draw per turn manually (`draw_free`, 0 AP). */
  manualFreeDraw?: boolean;
  /** Deterministic calendar flag for 31-day-month card effects (defaults to true in domain/tests). */
  is31DayMonth?: boolean;
}

/**
 * Create a match in the mulligan phase: decks shuffled, starting hands dealt.
 * FFA supports 2–4 players; teams are exactly `teamSize × 2` players.
 * In 2v2 «соседи» allies sit opposite each other, in «стенка» — next to each other.
 */
export function createMatch(
  deps: DomainDeps,
  setup: MatchSetup,
): { state: MatchState; events: GameEvent[] } {
  const { config } = deps;
  const invalid = (msg: string): never => {
    throw new DomainError('invalid_setup', msg);
  };

  const mode: MatchMode = setup.mode ?? 'ffa';
  const teamVariant: TeamVariant | null = mode === 'teams' ? (setup.teamVariant ?? null) : null;

  if (setup.players.length < config.minPlayers || setup.players.length > config.maxPlayers) {
    invalid(`expected ${config.minPlayers}–${config.maxPlayers} players, got ${setup.players.length}`);
  }
  if (mode === 'teams') {
    if (setup.players.length !== config.teamSize * 2) {
      invalid(`team mode requires exactly ${config.teamSize * 2} players`);
    }
    if (teamVariant !== 'neighbors' && teamVariant !== 'wall') {
      invalid('team mode requires a seating variant');
    }
  }

  const ids = new Set<PlayerId>();
  for (const p of setup.players) {
    if (ids.has(p.id)) invalid(`duplicate player id ${p.id}`);
    ids.add(p.id);
    const issues = validateDeckRules({ heroId: p.heroId, lands: p.lands, cards: p.deck }, deps);
    if (issues.length > 0) {
      const issue = issues[0]!;
      switch (issue.code) {
        case 'unknown_hero':
          invalid(`unknown hero ${issue.heroId}`);
          break;
        case 'invalid_land_count':
          invalid(`lands of ${p.id}: ${issue.actual}, expected ${issue.expected}`);
          break;
        case 'rainbow_land_forbidden':
          invalid(`invalid deck land type "rainbow" for ${p.id}`);
          break;
        case 'unknown_land_type':
          invalid(`invalid deck land type "${issue.land}" for ${p.id}`);
          break;
        case 'deck_too_small':
          invalid(`deck of ${p.id} has ${issue.actual} cards, expected at least ${issue.minimum}`);
          break;
        case 'unknown_card':
          invalid(`unknown card ${issue.cardId}`);
          break;
        case 'copy_limit_exceeded':
          invalid(`deck of ${p.id} exceeds copy limit for ${issue.cardId}`);
          break;
        case 'creature_attack_exceeds_hero_limit':
          invalid(`deck of ${p.id} contains creature ${issue.cardId} with attack ${issue.attack} > ${issue.maxAttack}`);
          break;
        case 'missing_required_research_notes':
          invalid(`deck of ${p.id} needs ${issue.required} research note cards (cost ${issue.exactCost}), has ${issue.actual}`);
          break;
      }
    }
  }

  const order = setup.players.map((p) => p.id);

  let teams: Record<string, TeamState> | null = null;
  const teamIdByPlayer: Record<PlayerId, string> = {};
  if (mode === 'teams') {
    const groups =
      teamVariant === 'wall'
        ? [order.slice(0, config.teamSize), order.slice(config.teamSize)]
        : [
            order.filter((_, i) => i % 2 === 0),
            order.filter((_, i) => i % 2 === 1),
          ];
    teams = {};
    groups.forEach((group, i) => {
      const id = i === 0 ? 'team-a' : 'team-b';
      teams![id] = {
        id,
        playerIds: group,
        lives: config.teamStartingLives,
        maxLives: config.teamStartingLives,
        eliminated: false,
      };
      for (const pid of group) teamIdByPlayer[pid] = id;
    });
  }

  const rng = createRngState(setup.seed, setup.seedEntropy);
  const instances: MatchState['instances'] = {};
  const players: MatchState['players'] = {};

  for (const p of setup.players) {
    const deck: string[] = [];
    p.deck.forEach((cardId, i) => {
      const id = `${p.id}#${i}`;
      instances[id] = {
        id,
        cardId,
        controller: p.id,
        owner: p.id,
        location: 'deck',
        zone: null,
        slot: null,
        flipped: false,
        damage: 0,
        shield: 0,
        bonusAttack: 0,
        bonusDefense: 0,
        playedTurn: null,
      };
      deck.push(id);
    });
    const shuffled = shuffle(rng, deck);
    // Extract hero starting research notes (e.g. Betty) before dealing the starting hand.
    const rn = deps.catalog.getHero(p.heroId)?.deckRules?.startingResearchNotes;
    let researchNotes: string[] | undefined;
    if (rn) {
      const seen = new Set<string>();
      const picked: string[] = [];
      const keptDeck: string[] = [];
      for (const id of shuffled) {
        const card = deps.catalog.getCard(instances[id]!.cardId);
        const matches =
          picked.length < rn.count &&
          card !== undefined &&
          card.type === rn.cardType &&
          card.cost === rn.exactCost &&
          (!rn.distinct || !seen.has(card.id));
        if (matches) {
          seen.add(card.id);
          picked.push(id);
          instances[id]!.location = 'removed';
        } else {
          keptDeck.push(id);
        }
      }
      shuffled.length = 0;
      shuffled.push(...keptDeck);
      researchNotes = picked;
    }
    const hand = shuffled.splice(0, config.startingHandSize);
    for (const id of hand) instances[id]!.location = 'hand';
    const teamId = mode === 'teams' ? teamIdByPlayer[p.id]! : null;
    const ffaMaxLives = config.maxLives ?? config.startingLives;
    players[p.id] = {
      id: p.id,
      nickname: p.nickname,
      heroId: p.heroId,
      lives: teamId ? config.teamStartingLives : config.startingLives,
      maxLives: teamId ? config.teamStartingLives : ffaMaxLives,
      deck: shuffled,
      hand,
      discard: [],
      lands: p.lands.map((type) => ({ type, frozen: false, flipped: false, iceTokens: 0 })),
      zones: Array.from({ length: config.landsPerPlayer }, () => ({
        creature: null,
        creatures: [],
        building: null,
        buildings: [],
      })),
      companion: null,
      actions: 0,
      burnTokens: 0,
      ...(researchNotes ? { researchNotes } : {}),
      mulligansUsed: 0,
      mulliganLocked: false,
      freeDrawsRemaining: 0,
      surrendered: false,
      eliminated: false,
      teamId,
      battleReady: false,
    };
  }

  const isWall = mode === 'teams' && teamVariant === 'wall';
  const activePlayers = isWall ? [...teams!['team-a']!.playerIds] : [order[0]!];
  const state: MatchState = {
    status: 'mulligan',
    phase: 'main',
    mode,
    teamVariant,
    anyLand: Boolean(setup.anyLand),
    simplifiedDiscard: Boolean(setup.simplifiedDiscard),
    lethalExceedsDefense: Boolean(setup.lethalExceedsDefense),
    manualAttackOrder: Boolean(setup.manualAttackOrder),
    instantStart: Boolean(setup.instantStart),
    manualFreeDraw: Boolean(setup.manualFreeDraw),
    is31DayMonth: setup.is31DayMonth ?? true,
    topDeckPlayPlayers: [],
    combatCursor: null,
    startTurnCursor: null,
    endingTurn: false,
    teams,
    players,
    order,
    activePlayers,
    activePlayer: activePlayers[0]!,
    turn: 0,
    round: 1,
    rng,
    instances,
    castSpells: [],
    mulliganDecisions: {},
    pending: null,
    abilityUses: {},
    abilityUseCounts: {},
    peeks: {},
    armedFreePlays: [],
    armedDamageEcho: [],
    armedReplacements: [],
    armedCombatSaves: [],
    rainbowHandCardIds: [],
    borrowedCreatures: [],
    zoneEntersThisTurn: {},
    chosenWord: {},
    turnBuffs: [],
    turnCounters: {},
    turnModifiers: [],
    discounts: [],
    turnPlayedCardIds: [],
    lastHits: {},
    protections: [],
    spellBansArmed: [],
    spellBansActive: [],
    landFlipEffects: [],
    revealed: {},
    eliminationOrder: [],
    winners: null,
    finishReason: null,
  };

  const events: GameEvent[] = [
    {
      type: 'match_started',
      players: setup.players.map((p) => ({ id: p.id, nickname: p.nickname, heroId: p.heroId })),
      firstPlayer: activePlayers[0]!,
      mode,
      teamVariant,
      teams: teams ? Object.values(teams).map((t) => ({ id: t.id, playerIds: [...t.playerIds] })) : null,
    },
  ];

  if (state.instantStart) {
    state.status = 'running';
    startTurn(state, {
      config: deps.config,
      catalog: deps.catalog,
      events,
      frame: { queue: [], steps: 0 },
    });
  }

  return { state, events };
}
