import type { CardData, HeroData, LandType } from '@card-wars/domain';
import { cards as catalogCards, heroes as catalogHeroes } from '@card-wars/content';
import type { CardView, Command, PlayerView, TargetChoice } from '@card-wars/protocol';
import { opponentZoneForView, type BotDeps } from './bot';

// Canonical cheat-free state & candidate encoder shared between offline PyTorch
// training (tools/rl/ts-worker.ts) and Cloudflare Workers runtime inference
// (apps/server/src/bot-policy.ts). Zero I/O, zero card hardcoding, reads ONLY
// PlayerView (never MatchState) so hidden hands/decks can never leak.

export const POLICY_SPEC_VERSION = 1;

export const LAND_ORDER: readonly LandType[] = [
  'corn',
  'blue',
  'good',
  'ice',
  'sand',
  'swamp',
  'rainbow',
  'lava',
];

export const NUM_LANES = 4;
export const NUM_HAND_SLOTS = 10;
export const NUM_SLOTS = 29;
export const SLOT_DYN_DIM = 12;
export const GLOBAL_SCALAR_DIM = 24;
export const LAND_FEAT_DIM = LAND_ORDER.length + 2; // 8 one-hot + flipped + frozen/iceTokens
export const GLOBAL_DIM = GLOBAL_SCALAR_DIM + NUM_LANES * 2 * LAND_FEAT_DIM; // 104
export const CAND_DIM = 32;
export const MAX_CANDS = 64;

export const SLOT_OWN_CREATURE_BASE = 0; // 0..3
export const SLOT_OWN_BUILDING_BASE = 4; // 4..7
export const SLOT_OPP_CREATURE_BASE = 8; // 8..11
export const SLOT_OPP_BUILDING_BASE = 12; // 12..15
export const SLOT_HAND_BASE = 16; // 16..25
export const SLOT_OWN_HERO = 26;
export const SLOT_OPP_HERO = 27;
export const SLOT_PENDING = 28;

const LAND_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  LAND_ORDER.map((l, i) => [l, i]),
);

const ASK_KINDS: readonly string[] = [
  'own_creature',
  'opponent_creature',
  'any_creature',
  'lane_creature',
  'lane_opponent_creature',
  'opponent_player',
  'any_player',
  'opponent_building',
  'landscape',
  'own_hand_card',
  'own_building',
  'lane_building',
  'own_landscape',
  'adjacent_creature',
  'adjacent_any_creature',
  'revealed_card',
  'own_discard_card',
  'any_discard_card',
  'visible_card',
  'heal_or_damage',
  'amount',
  'choose_option',
  'damage_distribution',
  'any_building',
  'peek_card',
  'lane_landscape',
  'token_removal',
  'creature_or_player',
];

const ASK_KIND_INDEX: Readonly<Record<string, number>> = Object.fromEntries(
  ASK_KINDS.map((k, i) => [k, i + 1]),
);

export interface CardVocab {
  vocabSize: number;
  cardCount: number;
  heroCount: number;
  idxToId: string[];
  idToIdx: Map<string, number>;
  vocabHash: string;
}

function fnv1aHex(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildCardVocab(
  cards: readonly CardData[],
  heroes: readonly HeroData[],
): CardVocab {
  const sortedCards = [...cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sortedHeroes = [...heroes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const idxToId: string[] = ['__UNK__'];
  const idToIdx = new Map<string, number>([['__UNK__', 0]]);
  for (const c of sortedCards) {
    if (idToIdx.has(c.id)) continue;
    idToIdx.set(c.id, idxToId.length);
    idxToId.push(c.id);
  }
  const cardCount = idxToId.length - 1;
  for (const h of sortedHeroes) {
    if (idToIdx.has(h.id)) continue;
    idToIdx.set(h.id, idxToId.length);
    idxToId.push(h.id);
  }
  const heroCount = idxToId.length - 1 - cardCount;
  return {
    vocabSize: idxToId.length,
    cardCount,
    heroCount,
    idxToId,
    idToIdx,
    vocabHash: fnv1aHex(idxToId.join('\n')),
  };
}

export const DEFAULT_CARD_VOCAB: CardVocab = buildCardVocab(catalogCards, catalogHeroes);

export interface EncodedObservation {
  slotCardIds: Int32Array;
  slotDyn: Float32Array;
  globalFeats: Float32Array;
  poolMyDiscard: number[];
  poolOppDiscard: number[];
  poolCastSpells: number[];
}

export interface EncodedCandidates {
  count: number;
  candCardIds: Int32Array;
  candTargetCardIds: Int32Array;
  candSlotIds: Int32Array;
  candTargetSlotIds: Int32Array;
  candFeats: Float32Array;
}

export interface SerializedObservation {
  slotCardIds: number[];
  slotDyn: number[];
  globalFeats: number[];
  poolMyDiscard: number[];
  poolOppDiscard: number[];
  poolCastSpells: number[];
}

export interface SerializedCandidates {
  count: number;
  candCardIds: number[];
  candTargetCardIds: number[];
  candSlotIds: number[];
  candTargetSlotIds: number[];
  candFeats: number[];
}

export function serializeObservation(obs: EncodedObservation): SerializedObservation {
  return {
    slotCardIds: Array.from(obs.slotCardIds),
    slotDyn: Array.from(obs.slotDyn),
    globalFeats: Array.from(obs.globalFeats),
    poolMyDiscard: obs.poolMyDiscard,
    poolOppDiscard: obs.poolOppDiscard,
    poolCastSpells: obs.poolCastSpells,
  };
}

export function serializeCandidates(cands: EncodedCandidates): SerializedCandidates {
  return {
    count: cands.count,
    candCardIds: Array.from(cands.candCardIds),
    candTargetCardIds: Array.from(cands.candTargetCardIds),
    candSlotIds: Array.from(cands.candSlotIds),
    candTargetSlotIds: Array.from(cands.candTargetSlotIds),
    candFeats: Array.from(cands.candFeats),
  };
}

function vocabIdx(vocab: CardVocab, id: string | null | undefined): number {
  if (!id) return 0;
  return vocab.idToIdx.get(id) ?? 0;
}

function facingOf(
  view: PlayerView,
  zone: number,
): { player: string; zone: number } | null {
  const me = view.players[view.me];
  const explicit = me?.zones[zone]?.facing;
  if (explicit && view.players[explicit.player] && !view.players[explicit.player]!.eliminated) {
    return explicit;
  }
  return opponentZoneForView(view, view.me, zone);
}

function primaryOpponentId(view: PlayerView): string | null {
  const f0 = facingOf(view, 0);
  if (f0) return f0.player;
  const me = view.players[view.me];
  const myTeam = me?.teamId ?? null;
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p || pid === view.me || p.eliminated) continue;
    if (myTeam !== null && p.teamId === myTeam) continue;
    return pid;
  }
  return null;
}

function writeLandFeats(
  out: Float32Array,
  offset: number,
  land: { type: string; flipped: boolean; frozen: boolean; iceTokens?: number } | null | undefined,
): void {
  if (!land) return;
  const li = LAND_INDEX[land.type];
  if (li !== undefined) out[offset + li] = 1;
  out[offset + 8] = land.flipped ? 1 : 0;
  const ice = land.iceTokens ?? 0;
  out[offset + 9] = land.frozen ? Math.max(0.33, Math.min(ice, 3) / 3) : 0;
}

function writeFieldSlotDyn(
  slotDyn: Float32Array,
  slot: number,
  card: CardView,
  isBuilding: boolean,
  combatSignal: number,
): void {
  const o = slot * SLOT_DYN_DIM;
  slotDyn[o + 0] = 1;
  slotDyn[o + 1] = card.effAttack / 12;
  slotDyn[o + 2] = card.effDefense / 15;
  slotDyn[o + 3] = card.damage / 15;
  slotDyn[o + 4] = card.shield / 5;
  slotDyn[o + 5] = (card.burnTokens ?? 0) / 5;
  slotDyn[o + 6] = card.flipped ? 1 : 0;
  slotDyn[o + 7] = card.muted ? 1 : 0;
  slotDyn[o + 8] = card.canFloop ? 1 : 0;
  slotDyn[o + 9] = Math.min(card.absorbed?.length ?? 0, 3) / 3;
  slotDyn[o + 10] = isBuilding ? 1 : 0;
  slotDyn[o + 11] = combatSignal;
}

export function encodeObservation(
  view: PlayerView,
  deps: BotDeps,
  vocab: CardVocab = DEFAULT_CARD_VOCAB,
): EncodedObservation {
  const slotCardIds = new Int32Array(NUM_SLOTS);
  const slotDyn = new Float32Array(NUM_SLOTS * SLOT_DYN_DIM);
  const globalFeats = new Float32Array(GLOBAL_DIM);

  const me = view.players[view.me];
  const oppId = primaryOpponentId(view);
  const opp = oppId ? view.players[oppId] : undefined;

  // Combat forecast signals for own creatures.
  const ownCombatSignal = new Map<string, number>();
  for (const item of view.combatForecast ?? []) {
    const sig = (item.targetDies ? 0.5 : 0) + (item.isFace ? 0.5 : 0) - (item.attackerDies ? 0.5 : 0);
    ownCombatSignal.set(item.attackerInstanceId, sig);
  }

  let myCreatureCount = 0;
  let oppCreatureCount = 0;

  if (me) {
    for (let z = 0; z < NUM_LANES; z++) {
      const zone = me.zones[z];
      if (!zone) continue;
      if (zone.creature) {
        myCreatureCount++;
        const s = SLOT_OWN_CREATURE_BASE + z;
        slotCardIds[s] = vocabIdx(vocab, zone.creature.cardId);
        writeFieldSlotDyn(slotDyn, s, zone.creature, false, ownCombatSignal.get(zone.creature.instanceId) ?? 0);
      }
      const primaryB = zone.building ?? zone.buildings?.[0] ?? null;
      if (primaryB) {
        const s = SLOT_OWN_BUILDING_BASE + z;
        slotCardIds[s] = vocabIdx(vocab, primaryB.cardId);
        writeFieldSlotDyn(slotDyn, s, primaryB, true, 0);
      }

      const facing = facingOf(view, z);
      const fPlayer = facing ? view.players[facing.player] : undefined;
      const fZone = facing && fPlayer ? fPlayer.zones[facing.zone] : undefined;
      if (fZone?.creature) {
        oppCreatureCount++;
        const s = SLOT_OPP_CREATURE_BASE + z;
        slotCardIds[s] = vocabIdx(vocab, fZone.creature.cardId);
        writeFieldSlotDyn(slotDyn, s, fZone.creature, false, 0);
      }
      const fPrimaryB = fZone ? (fZone.building ?? fZone.buildings?.[0] ?? null) : null;
      if (fPrimaryB) {
        const s = SLOT_OPP_BUILDING_BASE + z;
        slotCardIds[s] = vocabIdx(vocab, fPrimaryB.cardId);
        writeFieldSlotDyn(slotDyn, s, fPrimaryB, true, 0);
      }
    }
  }

  // Own hand slots (0..9).
  const freeIds = new Set(view.playableFreeIds ?? []);
  const myActions = me?.actions ?? 0;
  const handLimit = Math.min(view.myHand.length, NUM_HAND_SLOTS);
  for (let i = 0; i < handLimit; i++) {
    const hc = view.myHand[i]!;
    const meta = deps.catalog.getCard(hc.cardId);
    const s = SLOT_HAND_BASE + i;
    slotCardIds[s] = vocabIdx(vocab, hc.cardId);
    const o = s * SLOT_DYN_DIM;
    const baseCost = hc.baseCost ?? meta?.cost ?? 0;
    const isFree = freeIds.has(hc.instanceId);
    const effCost = isFree ? 0 : (hc.effectiveCost ?? baseCost);
    slotDyn[o + 0] = 1;
    slotDyn[o + 1] = effCost / 4;
    slotDyn[o + 2] = baseCost / 4;
    slotDyn[o + 3] = isFree ? 1 : 0;
    slotDyn[o + 4] = (hc.rumbleZones?.length ?? 0) > 0 ? 1 : 0;
    slotDyn[o + 5] = effCost <= myActions ? 1 : 0;
    slotDyn[o + 6] = (meta?.attack ?? 0) / 10;
    slotDyn[o + 7] = (meta?.defense ?? 0) / 15;
    slotDyn[o + 8] = meta?.type === 'creature' ? 1 : 0;
    slotDyn[o + 9] = meta?.type === 'building' ? 1 : 0;
    slotDyn[o + 10] = meta?.type === 'spell' ? 1 : 0;
    slotDyn[o + 11] = (hc.frozenBypassZones?.length ?? 0) > 0 ? 1 : 0;
  }

  // Hero slots (26 = own, 27 = primary opponent).
  if (me) {
    slotCardIds[SLOT_OWN_HERO] = vocabIdx(vocab, me.heroId);
    const o = SLOT_OWN_HERO * SLOT_DYN_DIM;
    const myLives = me.teamId && view.teams?.[me.teamId] ? view.teams[me.teamId]!.lives : me.lives;
    slotDyn[o + 0] = 1;
    slotDyn[o + 1] = myLives / 25;
    slotDyn[o + 2] = me.actions / 4;
    slotDyn[o + 3] = (me.burnTokens ?? 0) / 5;
    slotDyn[o + 4] = me.handCount / 10;
    slotDyn[o + 5] = me.deckCount / 40;
    slotDyn[o + 6] = me.discard.length / 40;
    slotDyn[o + 7] = (me.heroAbilityUsesThisTurn ?? 0) / 2;
    slotDyn[o + 8] = me.heroOncePerGameUsed ? 1 : 0;
    slotDyn[o + 9] = me.battleReady ? 1 : 0;
    slotDyn[o + 10] = view.activePlayers.includes(view.me) ? 1 : 0;
    slotDyn[o + 11] = 1;
  }
  if (opp && oppId) {
    slotCardIds[SLOT_OPP_HERO] = vocabIdx(vocab, opp.heroId);
    const o = SLOT_OPP_HERO * SLOT_DYN_DIM;
    const oppLives = opp.teamId && view.teams?.[opp.teamId] ? view.teams[opp.teamId]!.lives : opp.lives;
    slotDyn[o + 0] = 1;
    slotDyn[o + 1] = oppLives / 25;
    slotDyn[o + 2] = opp.actions / 4;
    slotDyn[o + 3] = (opp.burnTokens ?? 0) / 5;
    slotDyn[o + 4] = opp.handCount / 10;
    slotDyn[o + 5] = opp.deckCount / 40;
    slotDyn[o + 6] = opp.discard.length / 40;
    slotDyn[o + 7] = (opp.heroAbilityUsesThisTurn ?? 0) / 2;
    slotDyn[o + 8] = opp.heroOncePerGameUsed ? 1 : 0;
    slotDyn[o + 9] = opp.battleReady ? 1 : 0;
    slotDyn[o + 10] = view.activePlayers.includes(oppId) ? 1 : 0;
    slotDyn[o + 11] = 0;
  }

  // Pending slot (28).
  if (view.pending) {
    const p = view.pending;
    slotCardIds[SLOT_PENDING] = vocabIdx(vocab, p.cardId);
    const o = SLOT_PENDING * SLOT_DYN_DIM;
    slotDyn[o + 0] = 1;
    slotDyn[o + 1] = (ASK_KIND_INDEX[p.askKind ?? ''] ?? 0) / ASK_KINDS.length;
    slotDyn[o + 2] = p.kind === 'optional' ? 1 : 0;
    slotDyn[o + 3] = p.kind === 'target' ? 1 : 0;
    slotDyn[o + 4] = p.kind === 'effect_step' ? 1 : 0;
    slotDyn[o + 5] = (p.askIndex ?? 0) / 4;
    slotDyn[o + 6] = (p.askCount ?? 1) / 4;
    slotDyn[o + 7] = (p.askMin ?? 0) / 5;
    slotDyn[o + 8] = (p.askMax ?? 0) / 5;
    slotDyn[o + 9] = Math.min(p.validTargets?.length ?? 0, 16) / 16;
  }

  // Global scalars (24).
  const myLives = me ? (me.teamId && view.teams?.[me.teamId] ? view.teams[me.teamId]!.lives : me.lives) : 0;
  const oppLives = opp ? (opp.teamId && view.teams?.[opp.teamId] ? view.teams[opp.teamId]!.lives : opp.lives) : 0;
  globalFeats[0] = myLives / 25;
  globalFeats[1] = oppLives / 25;
  globalFeats[2] = (myLives - oppLives) / 25;
  globalFeats[3] = (me?.actions ?? 0) / 4;
  globalFeats[4] = (opp?.actions ?? 0) / 4;
  globalFeats[5] = (me?.burnTokens ?? 0) / 5;
  globalFeats[6] = (opp?.burnTokens ?? 0) / 5;
  globalFeats[7] = view.turn / 30;
  globalFeats[8] = view.round / 15;
  globalFeats[9] = view.firstRoundRestricted ? 1 : 0;
  globalFeats[10] = view.canAttackThisTurn ? 1 : 0;
  globalFeats[11] = view.status === 'mulligan' ? 1 : 0;
  globalFeats[12] = view.status === 'running' ? 1 : 0;
  globalFeats[13] = view.phase === 'main' ? 1 : 0;
  globalFeats[14] = view.phase === 'combat' ? 1 : 0;
  globalFeats[15] = view.pending ? 1 : 0;
  globalFeats[16] = view.myHand.length / 10;
  globalFeats[17] = (opp?.handCount ?? 0) / 10;
  globalFeats[18] = (me?.deckCount ?? 0) / 40;
  globalFeats[19] = (opp?.deckCount ?? 0) / 40;
  globalFeats[20] = (me?.discard.length ?? 0) / 40;
  globalFeats[21] = (opp?.discard.length ?? 0) / 40;
  globalFeats[22] = myCreatureCount / 4;
  globalFeats[23] = oppCreatureCount / 4;

  // Own lands (4 * 10 = 40) + facing opponent lands (4 * 10 = 40).
  for (let z = 0; z < NUM_LANES; z++) {
    writeLandFeats(globalFeats, GLOBAL_SCALAR_DIM + z * LAND_FEAT_DIM, me?.lands[z]);
    const facing = facingOf(view, z);
    const fLand = facing ? view.players[facing.player]?.lands[facing.zone] : undefined;
    writeLandFeats(globalFeats, GLOBAL_SCALAR_DIM + NUM_LANES * LAND_FEAT_DIM + z * LAND_FEAT_DIM, fLand);
  }

  // Card pools (public discard piles + cast spells).
  const poolMyDiscard = me ? me.discard.map((d) => vocabIdx(vocab, d.cardId)) : [];
  const poolOppDiscard = opp ? opp.discard.map((d) => vocabIdx(vocab, d.cardId)) : [];
  const poolCastSpells = (view.castSpells ?? []).map((s) => vocabIdx(vocab, s.cardId));

  return {
    slotCardIds,
    slotDyn,
    globalFeats,
    poolMyDiscard,
    poolOppDiscard,
    poolCastSpells,
  };
}

interface LocatedCard {
  slot: number;
  card: CardView;
  pid: string;
  zone: number;
  isBuilding: boolean;
}

function buildFieldIndex(view: PlayerView): Map<string, LocatedCard> {
  const map = new Map<string, LocatedCard>();
  const me = view.players[view.me];
  if (!me) return map;
  for (let z = 0; z < NUM_LANES; z++) {
    const zone = me.zones[z];
    if (!zone) continue;
    if (zone.creature) {
      map.set(zone.creature.instanceId, {
        slot: SLOT_OWN_CREATURE_BASE + z,
        card: zone.creature,
        pid: view.me,
        zone: z,
        isBuilding: false,
      });
    }
    const ownBs = zone.buildings?.length ? zone.buildings : (zone.building ? [zone.building] : []);
    for (const b of ownBs) {
      map.set(b.instanceId, {
        slot: SLOT_OWN_BUILDING_BASE + z,
        card: b,
        pid: view.me,
        zone: z,
        isBuilding: true,
      });
    }

    const facing = facingOf(view, z);
    const fPlayer = facing ? view.players[facing.player] : undefined;
    const fZone = facing && fPlayer ? fPlayer.zones[facing.zone] : undefined;
    if (fZone?.creature && facing) {
      map.set(fZone.creature.instanceId, {
        slot: SLOT_OPP_CREATURE_BASE + z,
        card: fZone.creature,
        pid: facing.player,
        zone: facing.zone,
        isBuilding: false,
      });
    }
    const oppBs = fZone ? (fZone.buildings?.length ? fZone.buildings : (fZone.building ? [fZone.building] : [])) : [];
    if (facing) {
      for (const b of oppBs) {
        map.set(b.instanceId, {
          slot: SLOT_OPP_BUILDING_BASE + z,
          card: b,
          pid: facing.player,
          zone: facing.zone,
          isBuilding: true,
        });
      }
    }
  }
  return map;
}

function buildOwnDiscardIndex(view: PlayerView): Map<string, string> {
  const map = new Map<string, string>();
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (const d of p.discard) map.set(d.instanceId, d.cardId);
  }
  for (const list of Object.values(view.revealed ?? {})) {
    for (const r of list) map.set(r.instanceId, r.cardId);
  }
  for (const r of view.myPeek ?? []) map.set(r.instanceId, r.cardId);
  return map;
}

function writeLaneContext(
  view: PlayerView,
  candFeats: Float32Array,
  offset: number,
  ownLane: number,
): void {
  if (ownLane < 0 || ownLane >= NUM_LANES) return;
  candFeats[offset + 10 + ownLane] = 1;
  const me = view.players[view.me];
  const zone = me?.zones[ownLane];
  const land = me?.lands[ownLane];
  candFeats[offset + 14] = zone?.creature ? 1 : 0;
  candFeats[offset + 15] = zone?.building || (zone?.buildings?.length ?? 0) > 0 ? 1 : 0;
  candFeats[offset + 18] = land?.frozen ? 1 : 0;
  const facing = facingOf(view, ownLane);
  const fPlayer = facing ? view.players[facing.player] : undefined;
  const fZone = facing && fPlayer ? fPlayer.zones[facing.zone] : undefined;
  const fLand = facing && fPlayer ? fPlayer.lands[facing.zone] : undefined;
  candFeats[offset + 16] = fZone?.creature ? 1 : 0;
  candFeats[offset + 17] = fZone?.building || (fZone?.buildings?.length ?? 0) > 0 ? 1 : 0;
  candFeats[offset + 19] = fLand?.frozen ? 1 : 0;
}

function resolveOwnLaneForPlayerZone(view: PlayerView, playerId: string, zone: number): number {
  if (playerId === view.me) return zone >= 0 && zone < NUM_LANES ? zone : -1;
  for (let z = 0; z < NUM_LANES; z++) {
    const f = facingOf(view, z);
    if (f && f.player === playerId && f.zone === zone) return z;
  }
  return -1;
}

function writeTargetSemantics(
  view: PlayerView,
  target: TargetChoice,
  fieldIdx: Map<string, LocatedCard>,
  handCardIdByInst: Map<string, string>,
  discardCardIdByInst: Map<string, string>,
  vocab: CardVocab,
  candFeats: Float32Array,
  offset: number,
  k: number,
  candTargetCardIds: Int32Array,
  candTargetSlotIds: Int32Array,
): number {
  if (target.kind === 'creature') {
    const loc = fieldIdx.get(target.instanceId);
    if (loc) {
      candTargetCardIds[k] = vocabIdx(vocab, loc.card.cardId);
      candTargetSlotIds[k] = loc.slot;
      const isMine = loc.pid === view.me;
      candFeats[offset + 26] = isMine ? 1 : 0;
      candFeats[offset + 27] = isMine ? 0 : 1;
      candFeats[offset + 31] = (loc.card.effDefense - loc.card.damage) / 15;
      return isMine ? loc.zone : resolveOwnLaneForPlayerZone(view, loc.pid, loc.zone);
    }
    return -1;
  }
  if (target.kind === 'player') {
    const isMine = target.playerId === view.me;
    const p = view.players[target.playerId];
    candTargetCardIds[k] = vocabIdx(vocab, p?.heroId);
    candTargetSlotIds[k] = isMine ? SLOT_OWN_HERO : SLOT_OPP_HERO;
    candFeats[offset + 26] = isMine ? 1 : 0;
    candFeats[offset + 27] = isMine ? 0 : 1;
    candFeats[offset + 28] = 1;
    return -1;
  }
  if (target.kind === 'landscape') {
    const isMine = target.player === view.me;
    candFeats[offset + 26] = isMine ? 1 : 0;
    candFeats[offset + 27] = isMine ? 0 : 1;
    return resolveOwnLaneForPlayerZone(view, target.player, target.zone);
  }
  if (target.kind === 'card') {
    const hcId = handCardIdByInst.get(target.instanceId);
    if (hcId) {
      candTargetCardIds[k] = vocabIdx(vocab, hcId);
      candFeats[offset + 26] = 1;
      return -1;
    }
    const loc = fieldIdx.get(target.instanceId);
    if (loc) {
      candTargetCardIds[k] = vocabIdx(vocab, loc.card.cardId);
      candTargetSlotIds[k] = loc.slot;
      const isMine = loc.pid === view.me;
      candFeats[offset + 26] = isMine ? 1 : 0;
      candFeats[offset + 27] = isMine ? 0 : 1;
      candFeats[offset + 31] = (loc.card.effDefense - loc.card.damage) / 15;
      return isMine ? loc.zone : resolveOwnLaneForPlayerZone(view, loc.pid, loc.zone);
    }
    const dcId = discardCardIdByInst.get(target.instanceId);
    if (dcId) {
      candTargetCardIds[k] = vocabIdx(vocab, dcId);
      candFeats[offset + 29] = 1;
    }
    return -1;
  }
  if (target.kind === 'amount') {
    candFeats[offset + 30] = target.value / 10;
    return -1;
  }
  if (target.kind === 'mode') {
    candFeats[offset + 30] = target.mode === 'heal' ? 0.5 : -0.5;
    return -1;
  }
  if (target.kind === 'option') {
    const opts = view.pending?.askOptions;
    if (opts && opts.length > 1) {
      const idx = opts.indexOf(target.option);
      if (idx >= 0) candFeats[offset + 30] = (idx + 1) / opts.length;
    }
    return -1;
  }
  return -1;
}

/**
 * Encode legal candidate commands strictly WITHOUT heuristic scores or rank leakage.
 */
export function encodeCandidates(
  view: PlayerView,
  candidates: readonly Command[],
  deps: BotDeps,
  vocab: CardVocab = DEFAULT_CARD_VOCAB,
): EncodedCandidates {
  const count = Math.min(candidates.length, MAX_CANDS);
  const candCardIds = new Int32Array(count);
  const candTargetCardIds = new Int32Array(count);
  const candSlotIds = new Int32Array(count).fill(-1);
  const candTargetSlotIds = new Int32Array(count).fill(-1);
  const candFeats = new Float32Array(count * CAND_DIM);

  const me = view.players[view.me];
  const freeIds = new Set(view.playableFreeIds ?? []);
  const fieldIdx = buildFieldIndex(view);
  const handSlotByInst = new Map<string, number>();
  const handCardByInst = new Map<string, string>();
  const handViewByInst = new Map<string, PlayerView['myHand'][number]>();
  for (let i = 0; i < view.myHand.length; i++) {
    const hc = view.myHand[i]!;
    handCardByInst.set(hc.instanceId, hc.cardId);
    handViewByInst.set(hc.instanceId, hc);
    if (i < NUM_HAND_SLOTS) handSlotByInst.set(hc.instanceId, SLOT_HAND_BASE + i);
  }
  const discardCardByInst = buildOwnDiscardIndex(view);

  for (let k = 0; k < count; k++) {
    const cmd = candidates[k]!;
    const o = k * CAND_DIM;

    if (cmd.type === 'keep_hand') {
      candFeats[o + 0] = 1;
      continue;
    }
    if (cmd.type === 'mulligan') {
      candFeats[o + 1] = 1;
      continue;
    }
    if (cmd.type === 'draw_extra') {
      candFeats[o + 5] = 1;
      candFeats[o + 20] = deps.config.extraDrawCost / 4;
      continue;
    }
    if (cmd.type === 'go_battle') {
      candFeats[o + 6] = 1;
      continue;
    }

    if (cmd.type === 'play_card') {
      candFeats[o + 2] = 1;
      const hc = handViewByInst.get(cmd.instanceId);
      const meta = hc ? deps.catalog.getCard(hc.cardId) : undefined;
      candCardIds[k] = vocabIdx(vocab, hc?.cardId);
      candSlotIds[k] = handSlotByInst.get(cmd.instanceId) ?? -1;

      const isFree = freeIds.has(cmd.instanceId);
      const baseCost = hc?.baseCost ?? meta?.cost ?? 0;
      let effCost = isFree ? 0 : (hc?.effectiveCost ?? baseCost);
      let isRumble = 0;
      if (cmd.zone !== undefined && hc?.rumbleZones) {
        const rz = hc.rumbleZones.find((r) => r.zone === cmd.zone);
        if (rz && me?.zones[cmd.zone]?.creature) {
          effCost = rz.cost;
          isRumble = 1;
        }
      }
      candFeats[o + 20] = effCost / 4;
      candFeats[o + 21] = cmd.unfreezeWith ? 1 : 0;
      candFeats[o + 24] = isRumble;

      let lane = -1;
      if (cmd.zone !== undefined && cmd.zone >= 0 && cmd.zone < NUM_LANES) {
        lane = cmd.zone;
        const existingC = me?.zones[cmd.zone]?.creature;
        if (meta?.type === 'creature' && existingC) {
          candFeats[o + 22] = 1;
          const existingMeta = deps.catalog.getCard(existingC.cardId);
          candFeats[o + 23] = existingMeta?.absorb ? 1 : 0;
        }
      }
      if (cmd.targets && cmd.targets.length > 0) {
        candFeats[o + 25] = 1;
        const tLane = writeTargetSemantics(
          view,
          cmd.targets[0]!,
          fieldIdx,
          handCardByInst,
          discardCardByInst,
          vocab,
          candFeats,
          o,
          k,
          candTargetCardIds,
          candTargetSlotIds,
        );
        if (lane < 0) lane = tLane;
      }
      writeLaneContext(view, candFeats, o, lane);
      continue;
    }

    if (cmd.type === 'floop') {
      candFeats[o + 3] = 1;
      const loc = fieldIdx.get(cmd.instanceId);
      let lane = -1;
      if (loc) {
        candCardIds[k] = vocabIdx(vocab, loc.card.cardId);
        candSlotIds[k] = loc.slot;
        lane = loc.zone;
        const meta = deps.catalog.getCard(loc.card.cardId);
        const active = meta?.abilities?.find((a) => a.kind === 'active');
        candFeats[o + 20] = (active?.cost ?? 0) / 4;
      }
      if (cmd.targets && cmd.targets.length > 0) {
        candFeats[o + 25] = 1;
        const tLane = writeTargetSemantics(
          view,
          cmd.targets[0]!,
          fieldIdx,
          handCardByInst,
          discardCardByInst,
          vocab,
          candFeats,
          o,
          k,
          candTargetCardIds,
          candTargetSlotIds,
        );
        if (tLane >= 0) lane = tLane;
      }
      writeLaneContext(view, candFeats, o, lane);
      continue;
    }

    if (cmd.type === 'hero_ability') {
      candFeats[o + 4] = 1;
      candCardIds[k] = vocabIdx(vocab, me?.heroId);
      candSlotIds[k] = SLOT_OWN_HERO;
      const hero = me ? deps.catalog.getHero(me.heroId) : undefined;
      const active =
        hero?.abilities?.find((a) => a.kind === 'active') ??
        (hero?.ability?.kind === 'active' ? hero.ability : undefined);
      candFeats[o + 20] = (active?.cost ?? 0) / 4;
      let lane = -1;
      if (cmd.targets && cmd.targets.length > 0) {
        candFeats[o + 25] = 1;
        lane = writeTargetSemantics(
          view,
          cmd.targets[0]!,
          fieldIdx,
          handCardByInst,
          discardCardByInst,
          vocab,
          candFeats,
          o,
          k,
          candTargetCardIds,
          candTargetSlotIds,
        );
      }
      writeLaneContext(view, candFeats, o, lane);
      continue;
    }

    if (cmd.type === 'resolve_choice') {
      candCardIds[k] = vocabIdx(vocab, view.pending?.cardId ?? me?.heroId);
      candSlotIds[k] = view.pending?.cardId ? SLOT_PENDING : SLOT_OWN_HERO;
      if (cmd.answer.proceed === true) {
        candFeats[o + 7] = 1;
      } else if (cmd.answer.proceed === false) {
        candFeats[o + 8] = 1;
      } else {
        candFeats[o + 9] = 1;
      }
      let lane = -1;
      const firstTarget = cmd.answer.targets?.[0];
      if (firstTarget) {
        candFeats[o + 25] = 1;
        lane = writeTargetSemantics(
          view,
          firstTarget,
          fieldIdx,
          handCardByInst,
          discardCardByInst,
          vocab,
          candFeats,
          o,
          k,
          candTargetCardIds,
          candTargetSlotIds,
        );
      }
      writeLaneContext(view, candFeats, o, lane);
      continue;
    }

    candFeats[o + 9] = 1;
  }

  return {
    count,
    candCardIds,
    candTargetCardIds,
    candSlotIds,
    candTargetSlotIds,
    candFeats,
  };
}
