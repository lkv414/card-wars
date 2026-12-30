// Canonical data and state types (docs/CARDS.md, docs/RULES.md, docs/COMMANDS.md).

import type { RngState } from './rng';
import type { AbilitySpec, PendingChoice } from './mechanics/types';

export type PlayerId = string;

export type LandType = 'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'rainbow' | 'lava';

export type CardType = 'creature' | 'building' | 'spell' | 'companion';

/** Card data (docs/CARDS.md): structural fields; structured abilities arrive
 * from content mechanics (docs/MECHANICS-V2.md §4) and stay optional here. */
export interface CardData {
  id: string;
  name: string;
  type: CardType;
  cost: number;
  landType: LandType;
  /** Creatures only. */
  attack?: number;
  defense?: number;
  image?: string;
  description?: string;
  abilities?: AbilitySpec[];
  deckSet?: string;
  rumble?: boolean;
  /** Keyword «Поглощение»: when replaced, stacks under the new creature. */
  absorb?: boolean;
  /** Co-occupancy: may share a land zone with another creature (e.g. Holographic Bunny / Crust Crusher). */
  coOccupant?: boolean;
}

export interface HeroDeckRules {
  maxCreatureAttack?: number;
  minDeckSizeDelta?: number;
  startingResearchNotes?: {
    count: number;
    cardType: CardType;
    exactCost: number;
    distinct: boolean;
  };
}

export interface HeroData {
  id: string;
  name: string;
  image?: string;
  text: string;
  ability?: AbilitySpec;
  /** Additional hero abilities (e.g. dual passive + active heroes). */
  abilities?: AbilitySpec[];
  /** Match-start word choice boundaries (Колдунья-охотница, docs §H7) — hero data, not a global constant. */
  wordSetup?: { min: number; max: number; label?: string };
  /** Hero-specific deck-building & match-start rules (data-driven, no hardcoded hero IDs). */
  deckRules?: HeroDeckRules;
}

// --- Match state ---

export type MatchStatus = 'mulligan' | 'running' | 'finished';

export type Phase = 'draw' | 'main' | 'combat';

/** FFA 2–4 or two teams of two (docs/RULES.md «Зоны»). */
export type MatchMode = 'ffa' | 'teams';

/** 2v2 seating variant: allies sit opposite or next to each other. */
export type TeamVariant = 'neighbors' | 'wall';

export type Location = 'deck' | 'hand' | 'field' | 'discard' | 'companion' | 'cast' | 'removed';

export type FinishReason = 'elimination' | 'surrender' | 'disconnect';

export interface LandState {
  type: LandType;
  frozen: boolean;
  flipped: boolean;
  /** Ice tokens (docs/RULES.md «Земли»): synchronized with `frozen` (1 frost token = frozen land). */
  iceTokens: number;
  /** Original type before a temporary `set_land_type` (docs §H2). */
  originalType?: LandType;
  typeChangedOnTurn?: number;
  /** Blocks flipping this land face-down until the owner's next turn start (set_land_type). */
  cannotFlipUntilTurn?: number;
}

export interface ZoneState {
  creature: string | null;
  /** Multiple creatures in the same zone (co-occupancy); `creature` mirrors `creatures[0] ?? null`. */
  creatures?: string[];
  building: string | null;
  /** Multiple buildings in the same zone (Здоровенный лесоруб); `building` mirrors `buildings[0] ?? null`. */
  buildings?: string[];
}

export interface CardInstance {
  id: string;
  cardId: string;
  controller: PlayerId;
  /** Original deck owner — never changes (Ска-пион, docs §H16). */
  owner: PlayerId;
  location: Location;
  /** Zone index for field cards; null otherwise. */
  zone: number | null;
  slot: 'creature' | 'building' | null;
  /** Floop state: flipped card does not attack until its controller's next turn start. */
  flipped: boolean;
  /** Accumulated damage (destroyed when damage >= effective defense). */
  damage: number;
  shield: number;
  bonusAttack: number;
  bonusDefense: number;
  burnTokens?: number;
  playedTurn: number | null;
  /** Cards placed under this instance (docs §H2). */
  attached?: string[];
  /** Creatures absorbed under this instance via Поглощение (top creature keeps stack). */
  absorbed?: string[];
  /** Granted Поглощение for the current turn (Кукугоблификация, Остров Черепа Вампира). */
  absorbThisTurn?: boolean;
  /** Land linked by on_enters_play flip (Каменный дрифтер / Камнемес) for on_leave_play revert. */
  linkedLand?: { player: PlayerId; zone: number };
  /** Banish this instance at the end of the given turn (Нейромант). */
  banishAtEndOfTurn?: number;
  /** Destroy this instance at the end of the given turn (Форма феникса). */
  destroyAtEndOfTurn?: number;
  /** Chosen land type override (e.g. Chameleon). */
  chosenLandType?: LandType;
  /** Chosen letter (e.g. Corn Chancellor). */
  chosenLetter?: string;
  /** Linked target instance ID (e.g. Corn Fury Totem). */
  linkedTargetId?: string;
  /** Changed lane during the current turn (docs §H3). */
  movedThisTurn?: boolean;
  /** Entered play during the current turn. */
  enteredThisTurn?: boolean;
  /** Enters play flipped and is not readied at the owner's turn start. */
  entersTapped?: boolean;
  noReady?: boolean;
  /** «Нельзя заменить» (поп-десанты). */
  cannotReplace?: boolean;
  /** «Нельзя вернуть из сброса» (Частичка души, Муррризрак). */
  cannotReturnFromDiscard?: boolean;
  /** Skips its next readying while this turn number has not passed (Ультра пес, docs §H13). */
  frozenUntilTurn?: number;
}

export interface PlayerState {
  /** Action earmarked for playing a CREATURE into this zone (lsp_card_17, docs §H16). */
  earmarkedActions?: Array<{ zone: number }>;
  id: PlayerId;
  nickname: string;
  heroId: string;
  /** In team mode both allies carry the team's shared lives (docs/RULES.md «2 на 2»). */
  lives: number;
  maxLives: number;
  deck: string[];
  hand: string[];
  discard: string[];
  lands: LandState[];
  zones: ZoneState[];
  companion: string | null;
  actions: number;
  /** Action count delta applied on the player's next turn start (e.g. Dirty Play). */
  nextTurnActionDelta?: number;
  burnTokens?: number;
  heroCounters?: number;
  heroIceTokens?: number;
  heroOncePerGameUsed?: boolean;
  researchNotes?: string[];
  mulligansUsed: number;
  mulliganLocked?: boolean;
  freeDrawsRemaining?: number;
  surrendered: boolean;
  eliminated: boolean;
  teamId: string | null;
  /** 2v2 team turn: this ally has pressed «В бой» or their timer expired. */
  battleReady: boolean;
}

export interface TeamState {
  id: string;
  /** Seating order within the team (determines the half of the wall row). */
  playerIds: PlayerId[];
  lives: number;
  maxLives: number;
  eliminated: boolean;
}

/** A temporary land flip scheduled to revert at the caster's (or owner's) next turn start. */
export interface LandFlipEffect {
  owner: string;
  zone: number;
  down: boolean;
  grantedOnTurn: number;
  /** Player at whose next turn start this flip reverts (falls back to `owner`). */
  untilPlayer?: PlayerId;
}

/**
 * Modifier granted mid-turn by an ability (docs/MECHANICS-V2.md §2А).
 * Identity: the granting instance + the effect itself; `duration` controls
 * lifetime — `this_turn` (default) clears at end of turn, `while_flipped`
 * applies only while the granting card is tapped (Ведриния).
 */
export interface TurnModifier {
  instanceId: string;
  effect: import('./mechanics/types').EffectSpec;
  grantedOnTurn: number;
  duration: 'this_turn' | 'while_flipped';
}

export interface TurnBuff {
  instanceId: string;
  stat: 'attack' | 'defense';
  amount: number;
  grantedOnTurn: number;
  /** Survives until the END of this turn number (stat_buff duration 'next_turn', docs §H12). */
  untilTurn?: number;
  /** Expires at the start of battle phase (Куча-мала, duration 'until_battle_phase'). */
  untilBattlePhase?: boolean;
  /** Attack floor for a debuff («минимум 0», Затопление). */
  floorAttack?: number;
  /** Multiply the stat after additive bonuses (docs §H2). */
  multiplier?: number;
}

export interface CombatCursor {
  attackerIndex: number;
  zoneIndex: number;
  /** Index within `zoneCreatures(zone)` for co-occupant creatures (defaults to 0). */
  creatureSlotIndex?: number;
  zoneOrder?: number[];
  stage: 'attack_trigger' | 'after_damage';
  strikeId?: string;
  defenderInstanceId?: string | null;
  targetPlayer?: PlayerId;
  targetZone?: number;
  attackPowerMod?: number;
  faceDamage?: boolean;
  defenderProtected?: boolean;
}

export interface MatchState {
  status: MatchStatus;
  phase: Phase;
  mode: MatchMode;
  teamVariant: TeamVariant | null;
  /** Optional lobby rule: ignore land-type/count requirement when playing cards (docs/RULES.md). */
  anyLand?: boolean;
  /** Optional lobby rule: allow free discard from field/hand and unfreezing from field (docs/RULES.md). */
  simplifiedDiscard?: boolean;
  /** Optional lobby rule: creatures die only when damage strictly exceeds defense (Russian PDF variant). */
  lethalExceedsDefense?: boolean;
  /** Extension hook for manual attack-order selection in combat (default false: left-to-right). */
  manualAttackOrder?: boolean;
  /** Skip blocking mulligan screen: start immediately in `running` with optional round-1 mulligan. */
  instantStart?: boolean;
  /** Require player to claim their 1 free draw per turn manually (`draw_free`, 0 AP). */
  manualFreeDraw?: boolean;
  /** Deterministic calendar flag (populated by server/client adapters from clock; defaults true). */
  is31DayMonth?: boolean;
  /** Players permitted to play the revealed top card of their deck until end of turn (+1 AP). */
  topDeckPlayPlayers?: PlayerId[];
  /** Optional per-player attack order for the current combat phase. */
  combatAttackOrder?: Record<PlayerId, number[]>;
  /** Saved combat progress when combat pauses on draft.pending. */
  combatCursor?: CombatCursor | null;
  /** Saved startTurn progress when start_of_turn triggers pause on draft.pending. */
  startTurnCursor?: { remaining: PlayerId[]; stage: 'full' | 'draw_and_main' } | null;
  /** True when endTurn paused on an end_of_turn pending choice. */
  endingTurn?: boolean;
  teams: Record<string, TeamState> | null;
  players: Record<PlayerId, PlayerState>;
  /** Seating order; also the turn order. */
  order: PlayerId[];
  /** Players acting in the current turn: one in FFA, both allies in 2v2. */
  activePlayers: PlayerId[];
  /** First active player (display/backward-compatible; use activePlayers for legality). */
  activePlayer: PlayerId;
  turn: number;
  round: number;
  rng: RngState;
  instances: Record<string, CardInstance>;
  /** Spells cast during the current turn (visual "above lands until end of turn"). */
  castSpells: string[];
  /** Paused transition awaiting a player's decision (docs/MECHANICS-V2.md §6). */
  pending: PendingChoice | null;
  /** «Этот ход» stat buffs; cleared at end of turn (docs/MECHANICS-V2.md §3). */
  turnBuffs: TurnBuff[];
  /** Per-turn event counters, key `kind:player`; cleared at end of turn. */
  turnCounters: Record<string, number>;
  /** Modifiers granted by abilities this turn; cleared at end of turn. */
  turnModifiers: TurnModifier[];
  /** Last damage source per victim (killer attribution, docs/MECHANICS-V2.md §3 G9). */
  lastHits: Record<string, string | null>;
  /** CardIds played this turn (Бизнес пес, play-gates). */
  turnPlayedCardIds: string[];
  /** Protected creatures: attacks redirect to face, enemy targeting rejected (Пещера одиночества). */
  protections: Array<{ instanceId: string }>;
  /** Consumable play discounts this turn (docs/MECHANICS-V2.md §3, A10). */
  discounts: Array<{ player: PlayerId; cardType?: 'spell' | 'creature' | 'building'; nameContains?: string; amount: number; grantedOnTurn: number }>;
  /** Spell-play bans armed by damage (Дух ниндзя); activated at the victim's turn start. */
  spellBansArmed: PlayerId[];
  spellBansActive: Array<{ player: PlayerId; turn: number }>;
  /** Temporary land flips (Воронка) reverted at the owner's next turn start. */
  landFlipEffects: LandFlipEffect[];
  /** Revealed deck window (Газы Огрa): card ids, public until consumed. */
  revealed: Record<string, string[]>;
  /** PRIVATE peek windows (Рикардио): deck-top card ids, owner-only view (docs §H8). */
  peeks: Record<PlayerId, string[]>;
  /** Once-per-turn ability usage: key `player:instanceId|hero:index` → turn of last use. */
  abilityUses: Record<string, number>;
  /** Use counter this turn for maxUsesPerTurn abilities (Нога дракона, docs §H15). */
  abilityUseCounts: Record<string, number>;
  /** Word chosen by each player at match start (Колдунья-охотница, docs §H3). */
  chosenWord: Record<PlayerId, string>;
  /** Armed free plays (docs §H16): next matching play is free for the player. */
  armedFreePlays: Array<{
    player: PlayerId;
    instanceId?: string;
    cardType?: CardType;
    landType?: string;
    minCost?: number;
    maxCost?: number;
    exactCost?: number;
    name?: string;
    matchAnyInPlayName?: boolean;
    expiresTurn: number;
  }>;
  /** Armed combat lethal-save (Сено на выброс): heals all damage instead of dying in combat. */
  armedCombatSaves?: Array<{ instanceId: string; expiresTurn: number }>;
  /** Hand cards temporarily treated as rainbow until end of turn (Синюшный чудик). */
  rainbowHandCardIds?: Array<{ instanceId: string; expiresTurn: number }>;
  /** Damage echo (jake_2v2_card_36, docs §H16): if this creature deals damage, echo 2. */
  armedDamageEcho: Array<{ creatureId: string; playerId: PlayerId; expiresTurn: number }>;
  /** Armed attacker replacement (Крысолов, docs §H16): next strike by substitute. */
  armedReplacements: Array<{ attackerId: string; substituteId: string; expiresTurn: number }>;
  /** Per-attacker combat target override (taunt / face strike) cleared after attack or at end of turn. */
  combatTargetOverride?: Record<string, { kind: 'player'; playerId: PlayerId } | { kind: 'creature'; instanceId: string }>;
  /** Creatures borrowed for the turn (bmo_card_34, docs §H16): returned at end of turn. */
  borrowedCreatures: Array<{ instanceId: string; owner: PlayerId; zone: number }>;
  /** Creatures that entered each zone this turn: key player:zone (lemongrab_card_16). */
  zoneEntersThisTurn: Record<string, number>;
  mulliganDecisions: Record<PlayerId, 'keep' | 'mulligan' | undefined>;
  /** Players in chronological order of elimination (first eliminated at index 0). */
  eliminationOrder?: PlayerId[];
  winners: PlayerId[] | null;
  finishReason: FinishReason | null;
}
