import { z } from 'zod';

export { CONFIG } from './config';

// Wire protocol between the client and the Room Durable Object (docs/TECH.md «Протокол»).
// Schemas are the single source of truth for the wire shapes; application and
// client use the inferred types. zod lives only here and at the adapters.
// Rule constants (deck size, copy limit, …) are validated on the server against
// CONFIG, not duplicated in these schemas.

export const PROTOCOL_VERSION = 3;

// --- Personal view (docs/NETWORK.md «Персональный вид состояния») ---

export const LandViewSchema = z.object({
  type: z.string(),
  frozen: z.boolean(),
  flipped: z.boolean(),
  iceTokens: z.number().default(0),
  artId: z.string().optional(),
});

export const AbsorbedCardViewSchema = z.object({
  instanceId: z.string(),
  cardId: z.string(),
});

export const FloopBlockReasonSchema = z.enum([
  'flipped',
  'first_round',
  'no_actions',
  'suppressed',
  'condition',
  'used',
  'no_ability',
  'not_main',
]);
export type FloopBlockReasonView = z.infer<typeof FloopBlockReasonSchema>;

export const CardViewSchema = z.object({
  instanceId: z.string(),
  cardId: z.string(),
  damage: z.number(),
  shield: z.number(),
  bonusAttack: z.number(),
  bonusDefense: z.number(),
  burnTokens: z.number().default(0),
  flipped: z.boolean(),
  effAttack: z.number(),
  effDefense: z.number(),
  absorbed: z.array(AbsorbedCardViewSchema).default([]),
  muted: z.boolean().default(false),
  protected: z.boolean().optional(),
  canFloop: z.boolean().optional(),
  floopBlockReason: FloopBlockReasonSchema.nullable().optional(),
});

export const ZoneFacingViewSchema = z.object({
  player: z.string(),
  zone: z.number(),
});
export type ZoneFacingView = z.infer<typeof ZoneFacingViewSchema>;

export const ZoneViewSchema = z.object({
  creature: CardViewSchema.nullable(),
  creatures: z.array(CardViewSchema).optional(),
  building: CardViewSchema.nullable(),
  buildings: z.array(CardViewSchema).default([]),
  facing: ZoneFacingViewSchema.nullable().optional(),
});

export const DiscardCardViewSchema = z.object({
  instanceId: z.string(),
  cardId: z.string(),
});

export const HandCardEffectKindSchema = z.enum(['free', 'discount', 'increase', 'rumble', 'frozen_bypass']);

export const HandCardEffectReasonSchema = z.object({
  kind: HandCardEffectKindSchema,
  label: z.string(),
});

export const HandCardRumbleZoneSchema = z.object({
  zone: z.number(),
  cost: z.number(),
});

export const HandCardViewSchema = DiscardCardViewSchema.extend({
  baseCost: z.number().optional(),
  effectiveCost: z.number().optional(),
  rumbleZones: z.array(HandCardRumbleZoneSchema).optional(),
  frozenBypassZones: z.array(z.number()).optional(),
  effectReasons: z.array(HandCardEffectReasonSchema).optional(),
});

export const SpellViewSchema = z.object({
  instanceId: z.string(),
  cardId: z.string(),
  player: z.string(),
});

/** A card exposed by a reveal effect; public while the resolution awaits its pick. */
export const RevealedCardViewSchema = z.object({
  instanceId: z.string(),
  cardId: z.string(),
});

export const TeamViewSchema = z.object({
  id: z.string(),
  playerIds: z.array(z.string()),
  lives: z.number(),
  maxLives: z.number(),
  eliminated: z.boolean(),
});

export const PlayerPublicViewSchema = z.object({
  id: z.string(),
  nickname: z.string(),
  heroId: z.string(),
  lives: z.number(),
  maxLives: z.number(),
  actions: z.number(),
  burnTokens: z.number().default(0),
  connected: z.boolean(),
  lands: z.array(LandViewSchema),
  zones: z.array(ZoneViewSchema),
  deckCount: z.number(),
  handCount: z.number(),
  discard: z.array(DiscardCardViewSchema),
  companion: CardViewSchema.nullable(),
  surrendered: z.boolean(),
  eliminated: z.boolean(),
  teamId: z.string().nullable(),
  battleReady: z.boolean(),
  mulliganDecision: z.enum(['keep', 'mulligan']).nullable(),
  canMulligan: z.boolean().default(false),
  freeDrawsRemaining: z.number().default(0),
  heroAbilityUsesThisTurn: z.number().default(0),
  heroOncePerGameUsed: z.boolean().default(false),
  revealedTopDeck: HandCardViewSchema.nullable().optional(),
});

export const DamageDistributionViewSchema = z.object({
  mode: z.enum(['reassign', 'add']),
  targetIds: z.array(z.string()),
  totalToAdd: z.number().optional(),
  allowLethal: z.boolean(),
});

export type DamageDistributionView = z.infer<typeof DamageDistributionViewSchema>;

export const TokenKindSchema = z.enum(['damage', 'burn', 'ice', 'shield', 'attack_token', 'defense_token']);
export type TokenKindView = z.infer<typeof TokenKindSchema>;

export const TokenRemovalTargetViewSchema = z.object({
  kind: z.enum(['creature', 'land', 'player']),
  instanceId: z.string().optional(),
  playerId: z.string(),
  zone: z.number().optional(),
  available: z.record(z.string(), z.number()),
});

export const TokenRemovalViewSchema = z.object({
  mode: z.enum(['up_to_n', 'exact_k']),
  tokenTypes: z.array(TokenKindSchema),
  min: z.number(),
  max: z.number(),
  label: z.string().optional(),
  targets: z.array(TokenRemovalTargetViewSchema),
});

export type TokenRemovalView = z.infer<typeof TokenRemovalViewSchema>;

export const TokenRemovalPickSchema = z.object({
  kind: z.enum(['creature', 'land', 'player']),
  instanceId: z.string().optional(),
  playerId: z.string().optional(),
  zone: z.number().optional(),
  token: TokenKindSchema,
  count: z.number().int().min(1),
});

export const TargetChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('creature'), instanceId: z.string() }),
  z.object({ kind: z.literal('player'), playerId: z.string() }),
  z.object({ kind: z.literal('landscape'), player: z.string(), zone: z.number() }),
  z.object({ kind: z.literal('card'), instanceId: z.string() }),
  /** «Восстанови или нанеси урон» — выбор лечения/урона. */
  z.object({ kind: z.literal('mode'), mode: z.enum(['heal', 'damage']) }),
  /** Numeric input (docs/MECHANICS-V2.md §H1). */
  z.object({ kind: z.literal('amount'), value: z.number().int().min(0) }),
  /** Named branch («ИЛИ», выбор типа земли). */
  z.object({ kind: z.literal('option'), option: z.string() }),
  /** Damage values for every creature of a redistribution ask. */
  z.object({ kind: z.literal('amounts'), values: z.array(z.number().int().min(0)).max(16) }),
  /** Interactive token/damage removal picks (up-to-N / exact-K). */
  z.object({ kind: z.literal('token_removal'), removals: z.array(TokenRemovalPickSchema).max(16) }),
]);

/** Paused transition awaiting a decision (docs/MECHANICS-V2.md §6). */
export const PendingChoiceViewSchema = z.object({
  player: z.string(),
  kind: z.enum(['optional', 'target', 'effect_step']),
  askIndex: z.number().optional(),
  askCount: z.number().optional(),
  /** Which ability is awaited — public (printed on the card / hero sheet). */
  cardId: z.string().optional(),
  instanceId: z.string().nullable().optional(),
  abilityIndex: z.number().optional(),
  askKind: z.string().optional(),
  askLabel: z.string().optional(),
  askOptions: z.array(z.string()).optional(),
  askMin: z.number().optional(),
  askMax: z.number().optional(),
  damageDistribution: DamageDistributionViewSchema.optional(),
  tokenRemoval: TokenRemovalViewSchema.optional(),
  /** Engine-level synthetic ability metadata (local mechanics sandbox only). */
  syntheticTitle: z.string().optional(),
  syntheticText: z.string().optional(),
  /** PRIVATE to pending.player only: server-computed legal choices for the current ask. */
  validTargets: z.array(TargetChoiceSchema).optional(),
});

export const CombatForecastItemSchema = z.object({
  attackerInstanceId: z.string(),
  attackerZone: z.number(),
  defenderPlayer: z.string(),
  defenderZone: z.number(),
  defenderInstanceId: z.string().nullable(),
  damage: z.number(),
  targetDies: z.boolean(),
  attackerDies: z.boolean(),
  retaliationDamage: z.number(),
  isFace: z.boolean(),
});
export type CombatForecastItem = z.infer<typeof CombatForecastItemSchema>;

export const PlayerViewSchema = z.object({
  status: z.enum(['mulligan', 'running', 'finished']),
  phase: z.enum(['draw', 'main', 'combat']),
  mode: z.enum(['ffa', 'teams']),
  teamVariant: z.enum(['neighbors', 'wall']).nullable(),
  anyLand: z.boolean().default(false),
  simplifiedDiscard: z.boolean().default(false),
  lethalExceedsDefense: z.boolean().default(false),
  firstRoundRestricted: z.boolean().default(false),
  canAttackThisTurn: z.boolean().default(true),
  combatForecast: z.array(CombatForecastItemSchema).default([]),
  teams: z.record(z.string(), TeamViewSchema).nullable(),
  turn: z.number(),
  round: z.number(),
  activePlayers: z.array(z.string()),
  activePlayer: z.string(),
  order: z.array(z.string()),
  me: z.string(),
  players: z.record(z.string(), PlayerPublicViewSchema),
  myHand: z.array(HandCardViewSchema),
  /** Instance IDs in `myHand` currently playable for 0 actions (free play / discount to 0 / printed 0). */
  playableFreeIds: z.array(z.string()).default([]),
  castSpells: z.array(SpellViewSchema),
  /** Public revealed deck windows, keyed by player id (e.g. Газы Огрa). */
  revealed: z.record(z.string(), z.array(RevealedCardViewSchema)),
  /** PRIVATE peek window (Рикардио, docs §H8): only this player's own window. */
  myPeek: z.array(RevealedCardViewSchema).default([]),
  pending: PendingChoiceViewSchema.nullable(),
  eliminationOrder: z.array(z.string()).default([]),
  winners: z.array(z.string()).nullable(),
  finishReason: z.enum(['elimination', 'surrender', 'disconnect']).nullable(),
  journal: z.array(z.string()),
  /** Word chosen at match start by this player, if any (docs §H7). */
  myWord: z.string().nullable().default(null),
  isSpectator: z.boolean().optional(),
});

export type AbsorbedCardView = z.infer<typeof AbsorbedCardViewSchema>;
export type LandView = z.infer<typeof LandViewSchema>;
export type CardView = z.infer<typeof CardViewSchema>;
export type ZoneView = z.infer<typeof ZoneViewSchema>;
export type DiscardCardView = z.infer<typeof DiscardCardViewSchema>;
export type HandCardEffectKind = z.infer<typeof HandCardEffectKindSchema>;
export type HandCardEffectReason = z.infer<typeof HandCardEffectReasonSchema>;
export type HandCardRumbleZone = z.infer<typeof HandCardRumbleZoneSchema>;
export type HandCardView = z.infer<typeof HandCardViewSchema>;
export type SpellView = z.infer<typeof SpellViewSchema>;
export type RevealedCardView = z.infer<typeof RevealedCardViewSchema>;
export type TeamView = z.infer<typeof TeamViewSchema>;
export type PlayerPublicView = z.infer<typeof PlayerPublicViewSchema>;
export type PlayerView = z.infer<typeof PlayerViewSchema>;

// --- Match commands (mirror of the domain Command union; adapter validates then forwards) ---

export const ChoiceAnswerSchema = z.object({
  proceed: z.boolean().optional(),
  targets: z.array(TargetChoiceSchema).max(16).optional(),
});

const clientCommandOptions = [
  z.object({ type: z.literal('mulligan'), player: z.string() }),
  z.object({ type: z.literal('keep_hand'), player: z.string() }),
  z.object({
    type: z.literal('play_card'),
    player: z.string(),
    instanceId: z.string(),
    zone: z.number().optional(),
    unfreezeWith: z.string().optional(),
    targets: z.array(TargetChoiceSchema).max(16).optional(),
  }),
  z.object({
    type: z.literal('floop'),
    player: z.string(),
    instanceId: z.string(),
    targets: z.array(TargetChoiceSchema).max(16).optional(),
  }),
  z.object({
    type: z.literal('hero_ability'),
    player: z.string(),
    targets: z.array(TargetChoiceSchema).max(16).optional(),
  }),
  z.object({
    type: z.literal('resolve_choice'),
    player: z.string(),
    answer: ChoiceAnswerSchema,
  }),
  /** Free-text word chosen at match start (Колдунья-охотница, docs §H7). */
  z.object({ type: z.literal('choose_word'), player: z.string(), word: z.string().min(1).max(100) }),
  z.object({ type: z.literal('draw_free'), player: z.string() }),
  z.object({ type: z.literal('draw_extra'), player: z.string() }),
  z.object({
    type: z.literal('discard_from_hand'),
    player: z.string(),
    instanceId: z.string(),
    unfreezeZone: z.number().optional(),
  }),
  z.object({
    type: z.literal('discard_from_field'),
    player: z.string(),
    instanceId: z.string(),
    unfreezeZone: z.number().optional(),
  }),
  z.object({
    type: z.literal('go_battle'),
    player: z.string(),
    attackOrder: z.array(z.number().int().min(0).max(7)).max(8).optional(),
  }),
  z.object({ type: z.literal('surrender'), player: z.string() }),
] as const;

/** Commands permitted from a WebSocket client (excludes server-only `time_expired` and `disconnect_loss`). */
export const ClientCommandSchema = z.discriminatedUnion('type', [...clientCommandOptions]);
export type ClientCommand = z.infer<typeof ClientCommandSchema>;

export const CommandSchema = z.discriminatedUnion('type', [
  ...clientCommandOptions,
  z.object({ type: z.literal('time_expired'), player: z.string() }),
]);

export type Command = z.infer<typeof CommandSchema>;
export type TargetChoice = z.infer<typeof TargetChoiceSchema>;
export type ChoiceAnswer = z.infer<typeof ChoiceAnswerSchema>;
export type PendingChoiceView = z.infer<typeof PendingChoiceViewSchema>;

// --- Lobby (docs/COMMANDS.md «Лобби») ---

export const LobbyDeckSchema = z.object({
  heroId: z.string(),
  lands: z.array(z.string()).max(16),
  landIds: z.array(z.string().nullable()).max(16).optional(),
  cards: z.array(z.string()).max(200),
});

export const LobbyModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ffa') }),
  z.object({ kind: z.literal('teams'), variant: z.enum(['neighbors', 'wall']) }),
]);

export const BotDifficultySchema = z.enum(['novice', 'standard', 'master']);
export type BotDifficulty = z.infer<typeof BotDifficultySchema>;

export const LobbySlotSchema = z.object({
  id: z.string(),
  nickname: z.string(),
  connected: z.boolean(),
  ready: z.boolean(),
  isBot: z.boolean(),
  botDifficulty: BotDifficultySchema.optional(),
  deck: LobbyDeckSchema.nullable(),
});

export const LobbyViewSchema = z.object({
  code: z.string(),
  host: z.string().nullable(),
  mode: LobbyModeSchema,
  hidden: z.boolean(),
  anyLand: z.boolean().default(false),
  simplifiedDiscard: z.boolean().default(false),
  lethalExceedsDefense: z.boolean().default(false),
  slots: z.array(LobbySlotSchema.nullable()),
  minPlayers: z.number(),
  maxPlayers: z.number(),
  started: z.boolean(),
});

export type LobbyDeck = z.infer<typeof LobbyDeckSchema>;
export type LobbyMode = z.infer<typeof LobbyModeSchema>;
export type LobbySlot = z.infer<typeof LobbySlotSchema>;
export type LobbyView = z.infer<typeof LobbyViewSchema>;

export const LobbyCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), ready: z.boolean() }),
  z.object({ type: z.literal('set_deck'), deck: LobbyDeckSchema }),
  z.object({ type: z.literal('set_mode'), mode: LobbyModeSchema }),
  z.object({ type: z.literal('set_hidden'), hidden: z.boolean() }),
  z.object({ type: z.literal('set_any_land'), anyLand: z.boolean() }),
  z.object({ type: z.literal('set_simplified_discard'), simplifiedDiscard: z.boolean() }),
  z.object({ type: z.literal('set_lethal_rule'), lethalExceedsDefense: z.boolean() }),
  z.object({ type: z.literal('add_bot') }),
  z.object({ type: z.literal('remove_bot'), player: z.string() }),
  z.object({ type: z.literal('set_bot_deck'), player: z.string(), deck: LobbyDeckSchema }),
  z.object({ type: z.literal('set_bot_difficulty'), player: z.string(), difficulty: BotDifficultySchema }),
  z.object({ type: z.literal('kick'), player: z.string() }),
  z.object({ type: z.literal('transfer_host'), player: z.string() }),
  z.object({ type: z.literal('move_player'), player: z.string(), seat: z.number() }),
  z.object({ type: z.literal('start') }),
  z.object({ type: z.literal('rematch') }),
  z.object({ type: z.literal('leave') }),
]);

export type LobbyCommand = z.infer<typeof LobbyCommandSchema>;

// --- Timer (per active player in 2v2 — docs/NETWORK.md «Таймеры») ---

export const TimerSlotSchema = z.object({
  player: z.string(),
  running: z.boolean(),
  remainingMs: z.number(),
});

export const TimerInfoSchema = z.object({
  paused: z.boolean(),
  serverNowMs: z.number(),
  timers: z.array(TimerSlotSchema),
});

export type TimerSlotInfo = z.infer<typeof TimerSlotSchema>;
export type TimerInfo = z.infer<typeof TimerInfoSchema>;

// --- Wire messages ---

export const ClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('join'),
    code: z.string(),
    nickname: z.string().min(1).max(20),
    token: z.string().optional(),
    protocolVersion: z.number(),
    /** «Создать лобби»: сервер откажет, если комната с таким кодом уже существует. */
    create: z.boolean().optional(),
    /** Join as read-only spectator without taking a player seat. */
    spectate: z.boolean().optional(),
  }),
  z.object({ t: z.literal('lobby_command'), command: LobbyCommandSchema }),
  z.object({ t: z.literal('command'), command: ClientCommandSchema }),
  z.object({ t: z.literal('hurry'), player: z.string(), target: z.string() }),
  z.object({ t: z.literal('tomato'), target: z.string() }),
  z.object({
    t: z.literal('emote'),
    kind: z.enum(['phrase', 'dice']),
    text: z.string().min(1).max(80).optional(),
  }),
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

/** Strict discriminated union matching domain `GameEvent` (no `.passthrough()`). */
export const GameEventWireSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('match_started'),
    players: z.array(z.strictObject({ id: z.string(), nickname: z.string(), heroId: z.string() })),
    firstPlayer: z.string(),
    mode: z.enum(['ffa', 'teams']),
    teamVariant: z.enum(['neighbors', 'wall']).nullable(),
    teams: z.array(z.strictObject({ id: z.string(), playerIds: z.array(z.string()) })).nullable(),
  }),
  z.strictObject({ type: z.literal('mulligan_made'), player: z.string() }),
  z.strictObject({ type: z.literal('mulligan_kept'), player: z.string() }),
  z.strictObject({ type: z.literal('turn_started'), player: z.string(), turn: z.number(), round: z.number() }),
  z.strictObject({ type: z.literal('phase_changed'), player: z.string(), phase: z.enum(['draw', 'main', 'combat']) }),
  z.strictObject({ type: z.literal('card_drawn'), player: z.string(), count: z.number() }),
  z.strictObject({
    type: z.literal('card_played'),
    player: z.string(),
    instanceId: z.string(),
    cardId: z.string(),
    zone: z.number(),
    slot: z.enum(['creature', 'building']),
    replacedInstanceId: z.string().nullable(),
  }),
  z.strictObject({
    type: z.literal('companion_played'),
    player: z.string(),
    instanceId: z.string(),
    cardId: z.string(),
    replacedInstanceId: z.string().nullable(),
  }),
  z.strictObject({
    type: z.literal('spell_cast'),
    player: z.string(),
    instanceId: z.string(),
    cardId: z.string(),
    copy: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('floop_used'),
    player: z.string(),
    instanceId: z.string(),
    cardId: z.string(),
    paidActions: z.number(),
  }),
  z.strictObject({
    type: z.literal('damage_dealt'),
    sourceInstanceId: z.string().nullable(),
    targetInstanceId: z.string().nullable(),
    targetPlayer: z.string().nullable(),
    amount: z.number(),
    absorbedByShield: z.number(),
    toTarget: z.number(),
  }),
  z.strictObject({ type: z.literal('creature_healed'), instanceId: z.string(), amount: z.number() }),
  z.strictObject({ type: z.literal('lives_changed'), player: z.string(), delta: z.number(), lives: z.number() }),
  z.strictObject({ type: z.literal('creature_destroyed'), instanceId: z.string(), cardId: z.string() }),
  z.strictObject({
    type: z.literal('card_discarded'),
    player: z.string(),
    instanceId: z.string(),
    cardId: z.string(),
    from: z.enum(['hand', 'field', 'companion', 'deck']),
  }),
  z.strictObject({ type: z.literal('card_removed'), player: z.string(), instanceId: z.string(), cardId: z.string() }),
  z.strictObject({ type: z.literal('card_returned'), player: z.string(), instanceId: z.string(), cardId: z.string() }),
  z.strictObject({
    type: z.literal('land_changed'),
    player: z.string(),
    zone: z.number(),
    change: z.enum(['frozen', 'unfrozen', 'flipped', 'unflipped', 'type_changed', 'ice_added', 'ice_removed']),
  }),
  z.strictObject({ type: z.literal('token_changed'), player: z.string(), zone: z.number(), iceTokens: z.number() }),
  z.strictObject({
    type: z.literal('burn_changed'),
    player: z.string().optional(),
    instanceId: z.string().optional(),
    cardId: z.string().optional(),
    burnTokens: z.number(),
  }),
  z.strictObject({ type: z.literal('coin_flipped'), player: z.string(), result: z.enum(['heads', 'tails']) }),
  z.strictObject({ type: z.literal('actions_changed'), player: z.string(), actions: z.number() }),
  z.strictObject({
    type: z.literal('bonus_changed'),
    instanceId: z.string(),
    cardId: z.string(),
    bonusAttack: z.number(),
    bonusDefense: z.number(),
  }),
  z.strictObject({ type: z.literal('shield_changed'), instanceId: z.string(), cardId: z.string(), shield: z.number() }),
  z.strictObject({
    type: z.literal('card_moved'),
    player: z.string(),
    instanceId: z.string(),
    fromZone: z.number(),
    toZone: z.number(),
  }),
  z.strictObject({ type: z.literal('battle_ready'), player: z.string() }),
  z.strictObject({ type: z.literal('timer_expired'), player: z.string() }),
  z.strictObject({ type: z.literal('player_eliminated'), player: z.string() }),
  z.strictObject({ type: z.literal('player_surrendered'), player: z.string() }),
  z.strictObject({ type: z.literal('player_disconnected'), player: z.string() }),
  z.strictObject({
    type: z.literal('choice_required'),
    player: z.string(),
    kind: z.enum(['optional', 'target']),
    askIndex: z.number().optional(),
    askCount: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal('choice_resolved'),
    player: z.string(),
    kind: z.enum(['optional', 'target']),
    askIndex: z.number().optional(),
  }),
  z.strictObject({ type: z.literal('hero_ability_used'), player: z.string(), paidActions: z.number() }),
  z.strictObject({ type: z.literal('cards_revealed'), player: z.string(), cardIds: z.array(z.string()) }),
  z.strictObject({ type: z.literal('dice_rolled'), value: z.number(), reason: z.literal('dodge') }),
  z.strictObject({ type: z.literal('hand_revealed'), player: z.string(), cardIds: z.array(z.string()) }),
  z.strictObject({
    type: z.literal('match_finished'),
    winners: z.array(z.string()),
    reason: z.enum(['elimination', 'surrender', 'disconnect']),
  }),
]);
export type GameEvent = z.infer<typeof GameEventWireSchema>;

export const ServerMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('joined'),
    you: z.object({
      playerId: z.string(),
      token: z.string(),
      isHost: z.boolean(),
      spectator: z.boolean().optional(),
    }),
    room: LobbyViewSchema,
  }),
  z.object({ t: z.literal('lobby'), room: LobbyViewSchema }),
  z.object({
    t: z.literal('snapshot'),
    view: PlayerViewSchema,
    timer: TimerInfoSchema.nullable(),
    journalSeq: z.number().optional(),
    journalDelta: z.array(z.string()).optional(),
  }),
  z.object({ t: z.literal('events'), events: z.array(GameEventWireSchema) }),
  z.object({ t: z.literal('error'), message: z.string(), code: z.string().optional() }),
  z.object({ t: z.literal('timer'), timer: TimerInfoSchema }),
  z.object({ t: z.literal('tomato'), from: z.string(), target: z.string() }),
  z.object({
    t: z.literal('emote'),
    from: z.string(),
    kind: z.enum(['phrase', 'dice']),
    text: z.string().optional(),
    value: z.number().int().min(1).max(6).optional(),
  }),
  z.object({
    t: z.literal('finished'),
    winners: z.array(z.string()),
    reason: z.enum(['elimination', 'surrender', 'disconnect']),
  }),
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// --- Local-only Mechanics Sandbox wire schemas (/ws-sandbox) ---

export const SandboxLayoutSchema = z.enum(['1v1', 'ffa4', '2v2_wall', '2v2_neighbors']);
export type SandboxLayout = z.infer<typeof SandboxLayoutSchema>;

export const SandboxMechanicMetaSchema = z.object({
  id: z.string(),
  category: z.string(),
  title: z.string(),
  description: z.string(),
  featured: z.boolean().optional(),
});
export type SandboxMechanicMeta = z.infer<typeof SandboxMechanicMetaSchema>;

export const SandboxClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('sandbox_reset'), layout: SandboxLayoutSchema.optional() }),
  z.object({ t: z.literal('sandbox_trigger'), mechanicId: z.string().min(1).max(80) }),
  z.object({ t: z.literal('sandbox_actions'), actions: z.number().int().min(0).max(20) }),
  z.object({ t: z.literal('sandbox_clear_pending') }),
  z.object({ t: z.literal('sandbox_pass_to_me') }),
  z.object({ t: z.literal('command'), command: ClientCommandSchema }),
  z.object({ t: z.literal('tomato'), target: z.string() }),
  z.object({
    t: z.literal('emote'),
    kind: z.enum(['phrase', 'dice']),
    text: z.string().min(1).max(80).optional(),
  }),
]);
export type SandboxClientMessage = z.infer<typeof SandboxClientMessageSchema>;

export const SandboxServerMessageSchema = z.union([
  ServerMessageSchema,
  z.object({
    t: z.literal('sandbox_ready'),
    layout: SandboxLayoutSchema,
    mechanics: z.array(SandboxMechanicMetaSchema),
  }),
]);
export type SandboxServerMessage = z.infer<typeof SandboxServerMessageSchema>;
