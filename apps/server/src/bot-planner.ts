import {
  applyCommand,
  computeCombatForecast,
  computeEff,
  isLethalDamage,
  opponentZoneFor,
  type AbilitySpec,
  type Command as DomainCommand,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { cards as catalogCards } from '@card-wars/content';
import type { Command, PlayerView } from '@card-wars/protocol';
import {
  HELLBENT_MECHANICS,
  buildingBoardValue,
  creaturePassiveThreat,
  decideBotCandidates,
  type BotDeps,
} from './bot';
import {
  getBotEvalWeights,
  learnedBoardThreat,
  learnedHeroCardSynergy,
  learnedPairSynergy,
} from './bot-weights';

// Bounded, cheat-free 1.5-ply beam search planner for server-side bots.
// Uses fast `computeCombatForecast` + cached `computeEff` + public-board opponent
// counterattack projection with a strict wall-clock guard for Cloudflare Workers.
// Always masks hidden decks and opponents' hands before any simulation.

const BEAM_WIDTH = 4;
const MAX_DEPTH = 5;
const MAX_BRANCHES = 8;
const MAX_EVALS = 56;
const TIME_BUDGET_MS = 20;
const MASKED_RNG_SEED = 0x51f15e;

let cachedPlaceholderCardId: string | null = null;

function resolvePlaceholderCardId(state: MatchState): string {
  if (cachedPlaceholderCardId) return cachedPlaceholderCardId;
  const vanilla = catalogCards.find(
    (c) => c.type === 'creature' && c.cost === 0 && !c.abilities?.length,
  );
  if (vanilla) {
    cachedPlaceholderCardId = vanilla.id;
    return vanilla.id;
  }
  const anyCreature = catalogCards.find((c) => c.type === 'creature' && !c.abilities?.length);
  if (anyCreature) {
    cachedPlaceholderCardId = anyCreature.id;
    return anyCreature.id;
  }
  const firstInstance = Object.values(state.instances)[0];
  return firstInstance?.cardId ?? '__hidden_card__';
}

export interface MaskedStateResult {
  masked: MatchState;
  initialHandIds: Set<string>;
  maskedDeckInstanceIds: Set<string>;
  initialDeckCount: number;
}

/**
 * Clone match state and erase all information hidden from `botId`:
 * - Reset RNG to a fixed constant.
 * - Clear other players' peeks/revealed windows.
 * - Replace every deck card and every other player's hand card with a neutral placeholder.
 */
export function maskStateForBot(
  state: MatchState,
  botId: string,
  _deps: BotDeps,
): MaskedStateResult {
  const placeholderCardId = resolvePlaceholderCardId(state);
  // Shallow-clone only top-level containers we rewrite; applyCommand uses Immer COW so it never mutates inputs.
  const nextInstances: MatchState['instances'] = { ...state.instances };
  for (const pid of state.order) {
    const p = state.players[pid];
    if (!p) continue;
    for (const instId of p.deck) {
      const inst = nextInstances[instId];
      if (inst && inst.cardId !== placeholderCardId) {
        nextInstances[instId] = { ...inst, cardId: placeholderCardId };
      }
    }
    if (pid !== botId) {
      for (const instId of p.hand) {
        const inst = nextInstances[instId];
        if (inst && inst.cardId !== placeholderCardId) {
          nextInstances[instId] = { ...inst, cardId: placeholderCardId };
        }
      }
    }
  }

  const ownPeek = state.peeks[botId];
  const ownRevealed = state.revealed[botId];
  const masked: MatchState = {
    ...state,
    rng: { s: MASKED_RNG_SEED },
    peeks: ownPeek ? { [botId]: ownPeek } : {},
    revealed: ownRevealed ? { [botId]: ownRevealed } : {},
    instances: nextInstances,
  };

  const botPlayer = masked.players[botId]!;
  return {
    masked,
    initialHandIds: new Set(botPlayer.hand),
    maskedDeckInstanceIds: new Set(botPlayer.deck),
    initialDeckCount: botPlayer.deck.length,
  };
}

function hasHellbentOnState(state: MatchState, botId: string, deps: BotDeps): boolean {
  const me = state.players[botId];
  if (!me) return false;
  for (const z of me.zones) {
    const instIds: string[] = [];
    if (z.creature) instIds.push(z.creature);
    const buildings = z.buildings?.length ? z.buildings : (z.building ? [z.building] : []);
    instIds.push(...buildings);
    for (const instId of instIds) {
      const inst = state.instances[instId];
      if (!inst) continue;
      const meta = deps.catalog.getCard(inst.cardId);
      if (meta?.abilities?.some((ab) => ab.mechanic && HELLBENT_MECHANICS.has(ab.mechanic))) {
        return true;
      }
    }
  }
  return false;
}

function isAllyOf(state: MatchState, botId: string, pid: string): boolean {
  if (pid === botId) return true;
  const me = state.players[botId];
  const other = state.players[pid];
  return Boolean(me?.teamId && other?.teamId && me.teamId === other.teamId);
}

function heroAbilitiesOf(deps: BotDeps, heroId: string): AbilitySpec[] {
  const hero = deps.catalog.getHero(heroId);
  if (!hero) return [];
  const out: AbilitySpec[] = [];
  if (hero.ability) out.push(hero.ability);
  if (hero.abilities) out.push(...hero.abilities);
  return out;
}

function heroHasMechanic(deps: BotDeps, heroId: string, mechanic: string): boolean {
  return heroAbilitiesOf(deps, heroId).some((a) => a.mechanic === mechanic);
}

function ownZoneMultiplier(
  deps: BotDeps,
  cardId: string,
  landType: LandType | null,
): number {
  if (!landType) return 1;
  const meta = deps.catalog.getCard(cardId);
  let mult = 1;
  for (const ab of meta?.abilities ?? []) {
    if (ab.kind !== 'passive' || !ab.effect) continue;
    const effs = Array.isArray(ab.effect) ? ab.effect : [ab.effect];
    for (const eff of effs) {
      if (eff.op === 'attack_mod' && eff.vs === 'ownZone' && eff.multiplier && eff.multiplier > 1) {
        if (!eff.landType || eff.landType === landType) {
          mult *= eff.multiplier;
        }
      }
    }
  }
  return mult;
}

function hasComplexCombatTriggers(state: MatchState, botId: string, deps: BotDeps): boolean {
  for (const pid of state.order) {
    const p = state.players[pid];
    if (!p || p.eliminated) continue;
    if (heroAbilitiesOf(deps, p.heroId).some((a) => a.trigger === 'start_of_battle_phase')) {
      return true;
    }
    for (const z of p.zones) {
      const ids: string[] = [];
      if (z.creature) ids.push(z.creature);
      const buildings = z.buildings?.length ? z.buildings : (z.building ? [z.building] : []);
      ids.push(...buildings);
      for (const id of ids) {
        const inst = state.instances[id];
        if (!inst) continue;
        const meta = deps.catalog.getCard(inst.cardId);
        if (
          meta?.abilities?.some(
            (a) =>
              a.trigger === 'start_of_battle_phase' ||
              a.trigger === 'on_creature_attacks' ||
              (pid === botId && a.trigger === 'on_death'),
          )
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

interface CombatProjection {
  myWin: boolean;
  burnWin: boolean;
  oppLifeDelta: Map<string, number>;
  deadIds: Set<string>;
  extraDmg: Map<string, number>;
  incomingFaceDamage: number;
  incomingHeroReach: number;
  myDeadInReply: Set<string>;
  oppDeadInReply: Set<string>;
  effCache: Map<string, { attack: number; defense: number }>;
}

/**
 * Pure, fast 1.5-ply projection:
 * - Phase 1: Our turn combat via `computeCombatForecast` (+ hero `+3` buff preview & start-of-turn burns).
 * - Phase 2: Opponent counterattack using ONLY publicly visible board creatures, lands, and hero abilities.
 */
function projectCombatAndCounterattack(
  state: MatchState,
  botId: string,
  deps: BotDeps,
): CombatProjection {
  const me = state.players[botId]!;
  const effCache = new Map<string, { attack: number; defense: number }>();
  const getEff = (instId: string): { attack: number; defense: number } => {
    let cached = effCache.get(instId);
    if (!cached) {
      cached = computeEff(state, deps, instId);
      effCache.set(instId, cached);
    }
    return cached;
  };

  const nextTurnState: MatchState = {
    ...state,
    turnBuffs: state.turnBuffs.filter((b) => b.untilTurn !== undefined && b.untilTurn > state.turn),
    turnPlayedCardIds: [],
  };
  const nextEffCache = new Map<string, { attack: number; defense: number }>();
  const getNextEff = (instId: string): { attack: number; defense: number } => {
    let cached = nextEffCache.get(instId);
    if (!cached) {
      cached = computeEff(nextTurnState, deps, instId);
      nextEffCache.set(instId, cached);
    }
    return cached;
  };

  const oppLifeDelta = new Map<string, number>();
  const deadIds = new Set<string>();
  const extraDmg = new Map<string, number>();
  const myDeadInReply = new Set<string>();
  const oppDeadInReply = new Set<string>();
  let myWin = false;
  let burnWin = false;

  const opponents = state.order.filter((pid) => {
    const p = state.players[pid];
    return p && !p.eliminated && !isAllyOf(state, botId, pid);
  });

  const lifeKey = (pid: string): string => {
    const p = state.players[pid];
    return p?.teamId && state.teams?.[p.teamId] ? `team:${p.teamId}` : pid;
  };
  const baseLivesForKey = (key: string): number => {
    if (key.startsWith('team:') && state.teams) {
      return state.teams[key.slice(5)]?.lives ?? 0;
    }
    return state.players[key]?.lives ?? 0;
  };

  // Phase 1: Our turn combat forecast (when we are in main phase and have not attacked yet).
  if (
    state.status === 'running' &&
    state.phase === 'main' &&
    state.activePlayers.includes(botId) &&
    !me.battleReady
  ) {
    const forecast = computeCombatForecast(state, deps, botId);

    // Account for hero start-of-battle +3 attack buff (e.g. Baby Finn & Jake) on the highest-impact creature.
    let buffEntryIdx = -1;
    let buffExtraDmg = 0;
    if (heroHasMechanic(deps, me.heroId, 'baby_finn_and_jake_buff') && forecast.length > 0) {
      let bestGain = 0;
      for (let i = 0; i < forecast.length; i++) {
        const entry = forecast[i]!;
        const attInst = state.instances[entry.attackerInstanceId];
        if (!attInst) continue;
        const landObj = attInst.zone !== null ? me.lands[attInst.zone] : null;
        const landType = landObj && !landObj.flipped ? landObj.type : null;
        const mult = ownZoneMultiplier(deps, attInst.cardId, landType);
        const delta = 3 * mult;
        const gain = entry.isFace ? delta * 2.2 : delta * 1.3;
        if (gain > bestGain) {
          bestGain = gain;
          buffEntryIdx = i;
          buffExtraDmg = delta;
        }
      }
    }

    for (let i = 0; i < forecast.length; i++) {
      const entry = forecast[i]!;
      const totalDmg = entry.damage + (i === buffEntryIdx ? buffExtraDmg : 0);

      if (entry.attackerDies) {
        deadIds.add(entry.attackerInstanceId);
      } else if (entry.retaliationDamage > 0) {
        const attInst = state.instances[entry.attackerInstanceId];
        if (attInst) {
          const effRet = Math.max(0, entry.retaliationDamage - attInst.shield);
          if (effRet > 0) {
            extraDmg.set(entry.attackerInstanceId, (extraDmg.get(entry.attackerInstanceId) ?? 0) + effRet);
          }
        }
      }

      if (entry.isFace) {
        const key = lifeKey(entry.defenderPlayer);
        oppLifeDelta.set(key, (oppLifeDelta.get(key) ?? 0) + totalDmg);
      } else if (entry.defenderInstanceId) {
        const defInst = state.instances[entry.defenderInstanceId];
        if (defInst) {
          const defEff = getEff(entry.defenderInstanceId);
          const effDmg = Math.max(0, totalDmg - defInst.shield);
          if (isLethalDamage(state, defInst.damage + effDmg, defEff.defense) || entry.targetDies) {
            deadIds.add(entry.defenderInstanceId);
          } else if (effDmg > 0) {
            extraDmg.set(entry.defenderInstanceId, (extraDmg.get(entry.defenderInstanceId) ?? 0) + effDmg);
          }
        }
      }
    }

    // Check immediate lethal from our combat forecast.
    for (const oppId of opponents) {
      const key = lifeKey(oppId);
      const afterCombat = baseLivesForKey(key) - (oppLifeDelta.get(key) ?? 0);
      if (afterCombat <= 0) {
        myWin = true;
        break;
      }
    }

    // Check next-turn burn tick lethal & burn kills on surviving enemy creatures.
    if (!myWin) {
      for (const oppId of opponents) {
        const opp = state.players[oppId]!;
        const key = lifeKey(oppId);
        const oppBurn = opp.burnTokens ?? 0;
        const afterCombat = baseLivesForKey(key) - (oppLifeDelta.get(key) ?? 0);
        if (oppBurn > 0 && afterCombat - oppBurn <= 0) {
          burnWin = true;
        }
        for (const z of opp.zones) {
          const cId = z.creature;
          if (!cId || deadIds.has(cId)) continue;
          const inst = state.instances[cId];
          if (!inst) continue;
          const burns = inst.burnTokens ?? 0;
          if (burns <= 0) continue;
          const eff = getEff(cId);
          if (isLethalDamage(state, inst.damage + (extraDmg.get(cId) ?? 0) + burns, eff.defense)) {
            deadIds.add(cId);
          }
        }
      }
    }
  }

  // Phase 2: 1.5-ply opponent counterattack on the publicly visible surviving board.
  let incomingFaceDamage = 0;
  let incomingHeroReach = 0;
  const nextTurn = state.turn + 1;

  for (const oppId of opponents) {
    const opp = state.players[oppId]!;

    // Visible enemy hero reach.
    if (heroHasMechanic(deps, opp.heroId, 'death_flip_land_burn') && opp.lands.some((l) => !l.flipped)) {
      incomingHeroReach += 4;
    }

    const oppHasBabyBuff = heroHasMechanic(deps, opp.heroId, 'baby_finn_and_jake_buff');
    let bestOppBuffGain = 0;
    let bestOppBuffTargetIsFace = false;

    for (let oz = 0; oz < opp.zones.length; oz++) {
      const oppCid = opp.zones[oz]!.creature;
      if (!oppCid || deadIds.has(oppCid)) continue;
      const oppInst = state.instances[oppCid];
      if (!oppInst) continue;

      // Flipped creatures ready at start of opponent's turn unless frozen/noReady.
      if (oppInst.noReady || (oppInst.frozenUntilTurn !== undefined && oppInst.frozenUntilTurn >= nextTurn)) {
        if (oppInst.flipped) continue;
      }

      const oppEff = getNextEff(oppCid);
      const landObj = opp.lands[oz];
      const landType = landObj && !landObj.flipped ? landObj.type : null;
      const mult = ownZoneMultiplier(deps, oppInst.cardId, landType);
      const oppAtk = Math.max(0, oppEff.attack * mult);
      const oppRemDef = Math.max(
        0,
        oppEff.defense - (oppInst.damage + (extraDmg.get(oppCid) ?? 0) + (oppInst.burnTokens ?? 0)),
      );

      const target = opponentZoneFor(state, oppId, oz);
      if (!target || !isAllyOf(state, botId, target.player)) continue;

      const myCid = state.players[target.player]?.zones[target.zone]?.creature ?? null;
      const unblocked = !myCid || deadIds.has(myCid);

      if (oppHasBabyBuff) {
        const extra = 3 * mult;
        if (unblocked) {
          if (extra > bestOppBuffGain) {
            bestOppBuffGain = extra;
            bestOppBuffTargetIsFace = true;
          }
        } else if (extra > bestOppBuffGain && !bestOppBuffTargetIsFace) {
          bestOppBuffGain = extra;
        }
      }

      if (unblocked) {
        incomingFaceDamage += oppAtk;
      } else {
        const myInst = state.instances[myCid];
        if (!myInst) continue;
        const myEff = getNextEff(myCid);
        const myRemDef = Math.max(0, myEff.defense - (myInst.damage + (extraDmg.get(myCid) ?? 0)));
        const effIncoming = Math.max(0, oppAtk - myInst.shield);
        if (isLethalDamage(state, effIncoming, myRemDef)) {
          myDeadInReply.add(myCid);
        }
        const effRet = Math.max(0, myEff.attack - oppInst.shield);
        if (isLethalDamage(state, effRet, oppRemDef)) {
          oppDeadInReply.add(oppCid);
        }
      }
    }

    if (oppHasBabyBuff && bestOppBuffTargetIsFace) {
      incomingFaceDamage += bestOppBuffGain;
    }
  }

  return {
    myWin,
    burnWin,
    oppLifeDelta,
    deadIds,
    extraDmg,
    incomingFaceDamage,
    incomingHeroReach,
    myDeadInReply,
    oppDeadInReply,
    effCache: nextEffCache,
  };
}

/**
 * Evaluate a (possibly simulated) MatchState from `botId`'s perspective.
 * Incorporates `computeCombatForecast`, 1.5-ply opponent counterattack,
 * passive engine threat scoring, and dynamic danger/kill stance weights.
 */
export function evaluateStateForBot(
  state: MatchState,
  botId: string,
  deps: BotDeps,
  initialDeckCount?: number,
): number {
  const me = state.players[botId];
  if (!me) return -100_000;

  if (state.status === 'finished') {
    if (state.winners?.includes(botId)) return 100_000 - state.turn;
    if (me.eliminated) return -100_000;
    return -50_000;
  }
  if (me.eliminated) return -100_000;

  const opponents = state.order.filter((pid) => {
    const p = state.players[pid];
    return p && !p.eliminated && !isAllyOf(state, botId, pid);
  });
  if (opponents.length === 0) return 100_000 - state.turn;

  const proj = projectCombatAndCounterattack(state, botId, deps);
  if (proj.myWin) return 100_000 - state.turn;
  if (proj.burnWin) return 95_000 - state.turn;

  const myTeam = me.teamId && state.teams ? state.teams[me.teamId] : null;
  const myLives = myTeam ? myTeam.lives : me.lives;

  const lifeKey = (pid: string): string => {
    const p = state.players[pid];
    return p?.teamId && state.teams?.[p.teamId] ? `team:${p.teamId}` : pid;
  };

  const seenEnemyTeams = new Set<string>();
  let projectedMinOppLives = Infinity;
  let oppBurnTotal = 0;
  let oppHandTotal = 0;
  let oppFrozenTotal = 0;

  for (const oppId of opponents) {
    const opp = state.players[oppId]!;
    const key = lifeKey(oppId);
    const oppTeam = opp.teamId && state.teams ? state.teams[opp.teamId] : null;
    const baseOppLives = oppTeam ? oppTeam.lives : opp.lives;
    const afterDmg = Math.max(0, baseOppLives - (proj.oppLifeDelta.get(key) ?? 0));
    if (oppTeam) {
      if (!seenEnemyTeams.has(oppTeam.id)) {
        seenEnemyTeams.add(oppTeam.id);
        projectedMinOppLives = Math.min(projectedMinOppLives, afterDmg);
      }
    } else {
      projectedMinOppLives = Math.min(projectedMinOppLives, afterDmg);
    }
    oppBurnTotal += opp.burnTokens ?? 0;
    oppHandTotal += opp.hand.length;
    for (const l of opp.lands) {
      if (l.frozen) oppFrozenTotal += 1;
    }
  }

  const w = getBotEvalWeights(deps.evalWeights);
  const totalIncoming = proj.incomingFaceDamage + proj.incomingHeroReach;
  const projectedMyLives = myLives - totalIncoming - (me.burnTokens ?? 0);
  const dangerMode = projectedMyLives <= 6;
  const killMode = projectedMinOppLives <= 8 && projectedMyLives > 6;

  let score =
    myLives * (dangerMode ? w.myLifeDanger : w.myLifeNormal) -
    projectedMinOppLives * (killMode ? w.oppLifeKill : w.oppLifeNormal) -
    totalIncoming * (dangerMode ? w.incomingDanger : w.incomingNormal);

  // Strong survival penalty when the opponent's public board + hero reach threatens lethal next turn.
  if (projectedMyLives <= 0) score -= 40_000;
  if (projectedMinOppLives <= 4) score += 18;
  if (myLives <= 4) score -= 25;

  // Permanent player burn tokens (ticks every turn).
  score += oppBurnTotal * w.playerBurn - (me.burnTokens ?? 0) * w.playerBurn;

  let boardScore = 0;
  const survivingAllyCardIds: string[] = [];
  for (const pid of state.order) {
    const p = state.players[pid];
    if (!p || p.eliminated) continue;
    const isAlly = isAllyOf(state, botId, pid);
    for (let z = 0; z < p.zones.length; z++) {
      const zone = p.zones[z]!;
      if (zone.creature && !proj.deadIds.has(zone.creature)) {
        const inst = state.instances[zone.creature];
        if (inst) {
          const cached = proj.effCache.get(zone.creature) ?? computeEff(
            {
              ...state,
              turnBuffs: state.turnBuffs.filter((b) => b.untilTurn !== undefined && b.untilTurn > state.turn),
              turnPlayedCardIds: [],
            },
            deps,
            zone.creature,
          );
          const extra = proj.extraDmg.get(zone.creature) ?? 0;
          const remDef = Math.max(0, cached.defense - (inst.damage + extra));
          const burns = inst.burnTokens ?? 0;
          const landObj = p.lands[z];
          const landType = landObj && !landObj.flipped ? landObj.type : null;
          const engineThreat = creaturePassiveThreat(deps, inst.cardId, landType, isAlly);
          const learnedThreat = Math.max(0, learnedBoardThreat(inst.cardId));

          if (isAlly) {
            survivingAllyCardIds.push(inst.cardId);
            let val =
              cached.attack * w.allyAttack +
              remDef * w.allyDefense +
              (inst.flipped ? -2 : 2) -
              burns * w.myCreatureBurn +
              inst.shield * 3 +
              engineThreat * w.allyEngineMult +
              learnedThreat * 0.5 +
              Math.max(0, learnedHeroCardSynergy(me.heroId, inst.cardId)) * 0.4;
            if (proj.myDeadInReply.has(zone.creature)) val *= 0.4;
            boardScore += val;
          } else {
            let threatVal =
              cached.attack * w.enemyAttack +
              remDef * w.enemyDefense +
              engineThreat +
              learnedThreat;
            if (proj.oppDeadInReply.has(zone.creature)) threatVal *= 0.5;
            boardScore -= threatVal;
            boardScore += burns * w.enemyCreatureBurn;
          }
        }
      }
      const buildings = zone.buildings?.length ? zone.buildings : (zone.building ? [zone.building] : []);
      for (const bId of buildings) {
        if (!bId) continue;
        const bInst = state.instances[bId];
        if (!bInst) continue;
        const hasCreature = Boolean(zone.creature && !proj.deadIds.has(zone.creature));
        if (isAlly) {
          survivingAllyCardIds.push(bInst.cardId);
          boardScore += buildingBoardValue(deps, bInst.cardId, hasCreature, myLives);
        } else {
          const pLives = p.teamId && state.teams?.[p.teamId] ? state.teams[p.teamId]!.lives : p.lives;
          boardScore -= buildingBoardValue(deps, bInst.cardId, hasCreature, pLives) * 0.85;
        }
      }
    }
  }
  for (let i = 0; i < survivingAllyCardIds.length; i++) {
    for (let j = i + 1; j < survivingAllyCardIds.length; j++) {
      boardScore += learnedPairSynergy(survivingAllyCardIds[i]!, survivingAllyCardIds[j]!) * 0.5;
    }
  }
  score += boardScore;

  // Land state (small flip penalty so flipping a land for 4 face damage is still net positive).
  for (const l of me.lands) {
    if (l.frozen) score -= w.frozenLand;
    if (l.flipped) score -= 2;
  }
  score += oppFrozenTotal * w.frozenLand;

  // Cards drawn & diminishing hand value (avoid double-counting draw + handCard).
  if (initialDeckCount !== undefined) {
    const cardsDrawn = Math.max(0, initialDeckCount - me.deck.length);
    score += cardsDrawn * (w.cardDraw * 0.45);
  }
  if (hasHellbentOnState(state, botId, deps) && me.hand.length <= 1) {
    score += w.hellbentBonus;
  } else {
    const fullCards = Math.min(me.hand.length, 4);
    const extraCards = Math.max(0, Math.min(me.hand.length, 6) - 4);
    score += fullCards * w.handCard + extraCards * (w.handCard * 0.4);
  }
  score -= oppHandTotal * w.oppHandDisruption;

  return score;
}

function cmdKey(cmd: Command): string {
  return JSON.stringify(cmd);
}

function stateSignature(state: MatchState, botId: string): string {
  const me = state.players[botId]!;
  const parts: string[] = [
    String(state.status),
    String(state.phase),
    String(me.lives),
    String(me.actions),
    String(me.hand.length),
    String(me.burnTokens ?? 0),
    me.lands.map((l) => `${l.type[0]}${l.flipped ? 'f' : ''}${l.frozen ? 'z' : ''}`).join(''),
  ];
  for (const pid of state.order) {
    const p = state.players[pid]!;
    parts.push(`${pid}:${p.lives}:${p.burnTokens ?? 0}:${p.hand.length}`);
    for (const z of p.zones) {
      if (z.creature) {
        const inst = state.instances[z.creature]!;
        parts.push(`c${inst.cardId}/${inst.damage}/${inst.burnTokens ?? 0}/${inst.flipped ? 1 : 0}`);
      } else {
        parts.push('-');
      }
      if (z.building) {
        const inst = state.instances[z.building]!;
        parts.push(`b${inst.cardId}/${inst.flipped ? 1 : 0}`);
      }
    }
  }
  return parts.join('|');
}

function resolveImmediateOwnPendings(
  initialState: MatchState,
  botId: string,
  deps: BotDeps,
  maxSteps: number,
  initialDeckCount: number,
): MatchState {
  let state = initialState;
  let steps = 0;
  while (state.status === 'running' && state.pending?.player === botId && steps < maxSteps) {
    steps++;
    const view = viewFor(deps, state, botId);
    const cands = decideBotCandidates(view, deps);
    if (cands.length === 0) break;

    if (state.pending.ask.kind === 'target' && cands.length > 1) {
      let bestState: MatchState | null = null;
      let bestScore = -Infinity;
      const limit = Math.min(3, cands.length);
      for (let i = 0; i < limit; i++) {
        const res = applyCommand(state, cands[i] as DomainCommand, deps);
        if (!res.ok) continue;
        const s = evaluateStateForBot(res.state, botId, deps, initialDeckCount);
        if (s > bestScore) {
          bestScore = s;
          bestState = res.state;
        }
      }
      if (!bestState) break;
      state = bestState;
    } else {
      let moved = false;
      for (const cand of cands.slice(0, 3)) {
        const res = applyCommand(state, cand as DomainCommand, deps);
        if (res.ok) {
          state = res.state;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }
  }
  return state;
}

function simulateEndOfTurn(
  state: MatchState,
  botId: string,
  deps: BotDeps,
  initialDeckCount: number,
): number {
  if (
    state.status === 'finished' ||
    state.phase !== 'main' ||
    state.pending !== null ||
    !state.activePlayers.includes(botId) ||
    state.players[botId]?.battleReady
  ) {
    return evaluateStateForBot(state, botId, deps, initialDeckCount);
  }
  const res = applyCommand(state, { type: 'go_battle', player: botId }, deps);
  if (!res.ok) return evaluateStateForBot(state, botId, deps, initialDeckCount);
  const settled = resolveImmediateOwnPendings(res.state, botId, deps, 4, initialDeckCount);
  return evaluateStateForBot(settled, botId, deps, initialDeckCount);
}

interface BeamNode {
  state: MatchState;
  firstCmd: Command;
  score: number;
}

/**
 * Cheat-free bounded 1.5-ply planner wrapping `decideBotCandidates`.
 * Evaluates pending target choices and main-phase action sequences on a
 * masked shallow clone of `MatchState` (hidden decks & enemy hands wiped),
 * guarded by `TIME_BUDGET_MS`.
 */
export function planBotCandidates(
  state: MatchState,
  botId: string,
  view: PlayerView,
  deps: BotDeps,
): Command[] {
  const startMs = performance.now();
  const heuristic = decideBotCandidates(view, deps);
  if (state.status !== 'running' || heuristic.length <= 1) return heuristic;

  // Case A: Resolve a pending choice owned by the bot using fast forecast + 1.5-ply reply.
  if (state.pending?.player === botId) {
    const { masked, initialDeckCount } = maskStateForBot(state, botId, deps);
    const limit = Math.min(5, heuristic.length);
    const scored: Array<{ cmd: Command; score: number; idx: number }> = [];
    for (let i = 0; i < limit; i++) {
      if (i > 0 && performance.now() - startMs >= TIME_BUDGET_MS) break;
      const cmd = heuristic[i]!;
      const res = applyCommand(masked, cmd as DomainCommand, deps);
      if (!res.ok) continue;
      const settled = resolveImmediateOwnPendings(res.state, botId, deps, 2, initialDeckCount);
      const score = evaluateStateForBot(settled, botId, deps, initialDeckCount);
      scored.push({ cmd, score, idx: i });
    }
    if (scored.length === 0) return heuristic;
    scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    const orderedKeys = new Set(scored.map((s) => cmdKey(s.cmd)));
    return [
      ...scored.map((s) => s.cmd),
      ...heuristic.filter((c) => !orderedKeys.has(cmdKey(c))),
    ];
  }

  // Case B: Bounded beam search inside the bot's main phase.
  if (
    state.phase !== 'main' ||
    state.pending !== null ||
    !state.activePlayers.includes(botId) ||
    state.players[botId]?.battleReady
  ) {
    return heuristic;
  }

  const { masked, maskedDeckInstanceIds, initialDeckCount } = maskStateForBot(state, botId, deps);
  const stopCmd: Command = { type: 'go_battle', player: botId };
  const baselineScore = evaluateStateForBot(masked, botId, deps, initialDeckCount);
  let evals = 0;
  let foundTerminalWin = baselineScore >= 90_000;
  const bestLeafByFirstCmd = new Map<string, BeamNode>();

  const recordLeaf = (firstCmd: Command, childState: MatchState, score: number) => {
    const key = cmdKey(firstCmd);
    const prev = bestLeafByFirstCmd.get(key);
    if (!prev || score > prev.score) {
      bestLeafByFirstCmd.set(key, { state: childState, firstCmd, score });
    }
    if (score >= 90_000) foundTerminalWin = true;
  };

  const isLegalForMaskedHand = (cmd: Command): boolean => {
    if (cmd.type === 'play_card') {
      // Allow playing cards known from hand OR returned mid-turn from public discard/field;
      // only block cards that originated inside the masked deck.
      return !maskedDeckInstanceIds.has(cmd.instanceId);
    }
    return true;
  };

  let beam: BeamNode[] = [];
  const rootActions = heuristic
    .filter((c) => c.type !== 'go_battle' && isLegalForMaskedHand(c))
    .slice(0, MAX_BRANCHES);

  const seenSigs = new Set<string>();
  for (const cmd of rootActions) {
    if (evals >= MAX_EVALS || foundTerminalWin || performance.now() - startMs >= TIME_BUDGET_MS) break;
    const res = applyCommand(masked, cmd as DomainCommand, deps);
    if (!res.ok) continue;
    const childState = resolveImmediateOwnPendings(res.state, botId, deps, 3, initialDeckCount);
    const score = evaluateStateForBot(childState, botId, deps, initialDeckCount);
    evals++;
    recordLeaf(cmd, childState, score);
    if (
      childState.status === 'running' &&
      childState.phase === 'main' &&
      childState.pending === null &&
      !childState.players[botId]?.battleReady
    ) {
      const sig = stateSignature(childState, botId);
      if (!seenSigs.has(sig)) {
        seenSigs.add(sig);
        beam.push({ state: childState, firstCmd: cmd, score });
      }
    }
  }

  beam.sort((a, b) => b.score - a.score);
  // Keep beam diverse across distinct cards/actions so 4 identical zones of one creature don't crowd out action-ramp openers.
  const diversified: BeamNode[] = [];
  const usedByActionKey = new Map<string, number>();
  for (const node of beam) {
    if (diversified.length >= BEAM_WIDTH) break;
    const ak = `${node.firstCmd.type}:${'instanceId' in node.firstCmd ? node.firstCmd.instanceId : ''}`;
    const cnt = usedByActionKey.get(ak) ?? 0;
    if (cnt >= 1) continue;
    usedByActionKey.set(ak, cnt + 1);
    diversified.push(node);
  }
  for (const node of beam) {
    if (diversified.length >= BEAM_WIDTH) break;
    if (!diversified.includes(node)) diversified.push(node);
  }
  beam = diversified;

  for (let depth = 2; depth <= MAX_DEPTH && beam.length > 0; depth++) {
    if (evals >= MAX_EVALS || foundTerminalWin || performance.now() - startMs >= TIME_BUDGET_MS) break;
    const nextBeam: BeamNode[] = [];
    for (const node of beam) {
      if (evals >= MAX_EVALS || foundTerminalWin || performance.now() - startMs >= TIME_BUDGET_MS) break;
      const nodeView = viewFor(deps, node.state, botId);
      const actions = decideBotCandidates(nodeView, deps)
        .filter((c) => c.type !== 'go_battle' && isLegalForMaskedHand(c))
        .slice(0, MAX_BRANCHES);
      for (const cmd of actions) {
        if (evals >= MAX_EVALS || foundTerminalWin || performance.now() - startMs >= TIME_BUDGET_MS) break;
        const res = applyCommand(node.state, cmd as DomainCommand, deps);
        if (!res.ok) continue;
        const childState = resolveImmediateOwnPendings(res.state, botId, deps, 3, initialDeckCount);
        const score = evaluateStateForBot(childState, botId, deps, initialDeckCount);
        evals++;
        recordLeaf(node.firstCmd, childState, score);
        if (
          childState.status === 'running' &&
          childState.phase === 'main' &&
          childState.pending === null &&
          !childState.players[botId]?.battleReady
        ) {
          const sig = stateSignature(childState, botId);
          if (!seenSigs.has(sig)) {
            seenSigs.add(sig);
            nextBeam.push({ state: childState, firstCmd: node.firstCmd, score });
          }
        }
      }
    }
    nextBeam.sort((a, b) => b.score - a.score);
    beam = nextBeam.slice(0, BEAM_WIDTH);
  }

  let bestFirstCmd: Command = stopCmd;
  let bestScore = baselineScore;

  const topLeaves = [...bestLeafByFirstCmd.values()].sort((a, b) => b.score - a.score);
  if (topLeaves.length > 0) {
    // Only invoke expensive full `go_battle` when complex combat triggers exist and time budget allows.
    const useExactTop2 =
      hasComplexCombatTriggers(masked, botId, deps) &&
      performance.now() - startMs < TIME_BUDGET_MS * 0.7;

    if (useExactTop2) {
      let exactBase = baselineScore;
      if (masked.status === 'running' && masked.phase === 'main' && !masked.players[botId]?.battleReady) {
        exactBase = simulateEndOfTurn(masked, botId, deps, initialDeckCount);
      }
      bestScore = exactBase;

      const checkLeaves = topLeaves.slice(0, 2);
      for (const leaf of checkLeaves) {
        if (performance.now() - startMs >= TIME_BUDGET_MS) {
          if (leaf.score > bestScore + 0.01) {
            bestScore = leaf.score;
            bestFirstCmd = leaf.firstCmd;
          }
          continue;
        }
        const exactScore =
          leaf.state.status === 'finished'
            ? evaluateStateForBot(leaf.state, botId, deps, initialDeckCount)
            : simulateEndOfTurn(leaf.state, botId, deps, initialDeckCount);
        if (exactScore > bestScore + 0.01) {
          bestScore = exactScore;
          bestFirstCmd = leaf.firstCmd;
        }
      }
    } else if (topLeaves[0]!.score > bestScore + 0.01) {
      bestScore = topLeaves[0]!.score;
      bestFirstCmd = topLeaves[0]!.firstCmd;
    }
  }

  const bestKey = cmdKey(bestFirstCmd);
  return [bestFirstCmd, ...heuristic.filter((c) => cmdKey(c) !== bestKey)];
}
