import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../damage';
import { afterEffects, isLethalDamage } from '../deaths';
import { computeEff } from '../stats';
import { bumpCounter } from '../mechanics/effects';
import {
  attackMods,
  attacksSuppressed,
  defenseMods,
  dodgeMin,
  hasNoRetaliation,
  incomingAttacksSuppressed,
  livingSandsTauntId,
} from '../mechanics/modifiers';
import { opponentZoneFor, teammatesOf } from '../zones';
import { rngInt } from '../rng';
import type { Ctx } from '../util';
import { emit, instance, player, zoneCreatures } from '../util';
import type { DomainDeps } from '../commands';
import { currentLives } from '../damage';
import type { CombatCursor, MatchState, PlayerId } from '../types';
import { isActive } from '../zones';
import { isFirstRoundRestricted } from './turn';
import { drainTriggers, enqueueTrigger } from '../mechanics/dispatch';

export { mirrorZoneIndex } from '../zones';

export interface CombatForecastEntry {
  attackerInstanceId: string;
  attackerZone: number;
  defenderPlayer: PlayerId;
  defenderZone: number;
  defenderInstanceId: string | null;
  damage: number;
  targetDies: boolean;
  attackerDies: boolean;
  retaliationDamage: number;
  isFace: boolean;
}

/** Pure combat forecast matching `resolveCombat` modifiers, protections, shields, and no-retaliation. */
export function computeCombatForecast(
  state: MatchState,
  deps: Pick<DomainDeps, 'config' | 'catalog'>,
  playerId: PlayerId,
): CombatForecastEntry[] {
  if (state.status !== 'running' || state.phase !== 'main') return [];
  if (!isActive(state, playerId) || isFirstRoundRestricted(state, playerId)) return [];
  const attacker = state.players[playerId];
  if (!attacker || attacker.eliminated || attacker.battleReady) return [];

  const entries: CombatForecastEntry[] = [];
  for (let z = 0; z < attacker.zones.length; z += 1) {
    for (const attackerId of zoneCreatures(attacker.zones[z]!)) {
    const attackerInst = state.instances[attackerId];
    if (!attackerInst || attackerInst.flipped) continue;
    if (attacksSuppressed(state, deps, attackerId)) continue;

    const target = opponentZoneFor(state, playerId, z);
    if (!target) continue;
    const defender = state.players[target.player];
    if (!defender || defender.eliminated) continue;
    const defenderId = defender.zones[target.zone]?.creature ?? null;

    const attackerLandObj = attackerInst.zone !== null
      ? state.players[attackerInst.controller]?.lands[attackerInst.zone]
      : null;
    const attackerLand = attackerLandObj && !attackerLandObj.flipped ? attackerLandObj.type : null;

    const preMods = attackMods(state, deps, attackerId);
    const preFace = preMods.some((m) => m.face);
    if (defenderId && !preFace && incomingAttacksSuppressed(state, deps, defenderId)) continue;

    const attackerEff = computeEff(state, deps, attackerId);
    let attackPowerMod = attackerEff.attack;
    let faceDamage = false;
    for (const mod of preMods) {
      if (mod.vs === 'ownZone' && mod.landType && attackerLand !== mod.landType) continue;
      if (mod.vs === 'defenderZone' && mod.landType) {
        if (!defenderId) continue;
        const defLand = defender.lands[target.zone]!;
        if (defLand.flipped || defLand.type !== mod.landType) continue;
      }
      if (mod.defenderType !== undefined) {
        if (!defenderId) continue;
        const defCard = deps.catalog.getCard(state.instances[defenderId]!.cardId);
        if (defCard?.landType !== mod.defenderType) continue;
      }
      if (mod.defenderCost !== undefined) {
        if (!defenderId) continue;
        const defCard = deps.catalog.getCard(state.instances[defenderId]!.cardId);
        if ((defCard?.cost ?? 0) !== mod.defenderCost) continue;
      }
      if (mod.atkBonusPerAdjacentEnemy !== undefined && defenderId) {
        const defZone = state.instances[defenderId]!.zone;
        if (defZone !== null) {
          let adjacentEnemies = 0;
          for (const dz of [defZone - 1, defZone + 1]) {
            if (defender.zones[dz]?.creature) adjacentEnemies += 1;
          }
          attackPowerMod += mod.atkBonusPerAdjacentEnemy * adjacentEnemies;
        }
      }
      if (mod.emptyLane) {
        if (defenderId || (state.turnCounters[`empty_lane_attack:${playerId}`] ?? 0) > 0) continue;
      }
      if (mod.face) faceDamage = true;
      if (mod.atkBonus) attackPowerMod += mod.atkBonus;
      if (mod.multiplier) attackPowerMod *= mod.multiplier;
    }
    attackPowerMod = Math.max(0, attackPowerMod);

    const defenderProtected =
      defenderId !== null && state.protections.some((pr) => pr.instanceId === defenderId);

    if (!defenderId || defenderProtected) {
      const curLives = currentLives(state, target.player);
      entries.push({
        attackerInstanceId: attackerId,
        attackerZone: z,
        defenderPlayer: target.player,
        defenderZone: target.zone,
        defenderInstanceId: null,
        damage: attackPowerMod,
        targetDies: curLives - attackPowerMod <= 0,
        attackerDies: false,
        retaliationDamage: 0,
        isFace: true,
      });
      continue;
    }

    const defInst = state.instances[defenderId]!;
    const defEff = computeEff(state, deps, defenderId);
    let retaliation = Math.max(0, defEff.attack);
    for (const mod of defenseMods(state, deps, defenderId, attackerLand)) {
      retaliation += mod.atkBonus;
    }
    if (hasNoRetaliation(state, deps, attackerId)) retaliation = 0;
    retaliation = Math.max(0, retaliation);

    const effRetDmg = Math.max(0, retaliation - attackerInst.shield);
    const attackerDies = isLethalDamage(state, attackerInst.damage + effRetDmg, attackerEff.defense);

    if (faceDamage) {
      const curLives = currentLives(state, target.player);
      entries.push({
        attackerInstanceId: attackerId,
        attackerZone: z,
        defenderPlayer: target.player,
        defenderZone: target.zone,
        defenderInstanceId: defenderId,
        damage: attackPowerMod,
        targetDies: curLives - attackPowerMod <= 0,
        attackerDies,
        retaliationDamage: retaliation,
        isFace: true,
      });
    } else {
      const effDmg = Math.max(0, attackPowerMod - defInst.shield);
      const targetDies = isLethalDamage(state, defInst.damage + effDmg, defEff.defense);
      entries.push({
        attackerInstanceId: attackerId,
        attackerZone: z,
        defenderPlayer: target.player,
        defenderZone: target.zone,
        defenderInstanceId: defenderId,
        damage: attackPowerMod,
        targetDies,
        attackerDies,
        retaliationDamage: retaliation,
        isFace: false,
      });
    }
    }
  }

  return entries;
}

function zoneOrderFor(draft: MatchState, attackerId: PlayerId, zoneCount: number): number[] {
  const defaultOrder = Array.from({ length: zoneCount }, (_, i) => i);
  const custom = draft.combatAttackOrder?.[attackerId];
  if (!custom || custom.length === 0) return defaultOrder;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const z of custom) {
    if (Number.isInteger(z) && z >= 0 && z < zoneCount && !seen.has(z)) {
      seen.add(z);
      out.push(z);
    }
  }
  for (const z of defaultOrder) {
    if (!seen.has(z)) out.push(z);
  }
  return out;
}

/**
 * Combat phase (docs/RULES.md): ready creatures attack zone by zone,
 * left to right by default (with `manualAttackOrder` / `combatAttackOrder`
 * extension hook). Attacking does NOT set `flipped` (paper rule: only
 * floop / entersTapped flips). Supports mid-combat `draft.pending` pause
 * and resume via `draft.combatCursor`, and dynamic mid-combat retargeting
 * when a neighbor is eliminated in FFA 3–4.
 *
 * Round 1: FFA — only the last alive player in turn order attacks;
 * 2v2 wall — no attacks; 2v2 neighbors — only 4th player attacks.
 */
export function resolveCombat(draft: Draft<MatchState>, ctx: Ctx): void {
  const resuming = Boolean(draft.combatCursor);
  if (!resuming) {
    draft.phase = 'combat';
    // Куча-мала (pile-up-3655248): buffs lasting "until start of battle phase" expire here.
    draft.turnBuffs = draft.turnBuffs.filter((b) => !b.untilBattlePhase);
    for (const pid of draft.activePlayers) {
      if (draft.players[pid]?.eliminated) continue;
      emit(ctx, { type: 'phase_changed', player: pid, phase: 'combat' });
      enqueueTrigger(draft, ctx, 'start_of_battle_phase', { player: pid });
    }
    afterEffects(draft, ctx);
    if (draft.status === 'finished') {
      draft.combatCursor = null;
      return;
    }
    if (draft.pending) {
      draft.combatCursor = { attackerIndex: 0, zoneIndex: -1, stage: 'attack_trigger' };
      return;
    }
  }

  let cursor: CombatCursor | null = draft.combatCursor ?? null;
  if (cursor && cursor.zoneIndex === -1) {
    // Resumed after start_of_battle_phase pending; start from zone 0.
    draft.combatCursor = null;
    cursor = null;
  }

  const firstActive = draft.activePlayers[0]!;
  const canAttack = !isFirstRoundRestricted(draft, firstActive);

  if (canAttack) {
    const startAi = cursor ? cursor.attackerIndex : 0;
    for (let ai = startAi; ai < draft.activePlayers.length; ai++) {
      if ((draft as MatchState).status === 'finished') break;
      const attackerId = draft.activePlayers[ai]!;
      const attacker = player(draft, attackerId);
      if (attacker.eliminated) continue;

      const zoneOrder =
        cursor && cursor.attackerIndex === ai && cursor.zoneOrder
          ? cursor.zoneOrder
          : zoneOrderFor(draft, attackerId, attacker.zones.length);
      const startZi = cursor && cursor.attackerIndex === ai ? cursor.zoneIndex : 0;

      for (let zi = startZi; zi < zoneOrder.length; zi++) {
        if ((draft as MatchState).status === 'finished') break;
        const z = zoneOrder[zi]!;
        const zoneCreatureIds = zoneCreatures(attacker.zones[z]!);
        const startCi =
          cursor && cursor.attackerIndex === ai && cursor.zoneIndex === zi
            ? (cursor.creatureSlotIndex ?? 0)
            : 0;

        for (let ci = startCi; ci < zoneCreatureIds.length; ci++) {
        if ((draft as MatchState).status === 'finished') break;
        // If resuming from `after_damage` of this creature, finish SBA and advance.
        if (
          cursor &&
          cursor.attackerIndex === ai &&
          cursor.zoneIndex === zi &&
          (cursor.creatureSlotIndex ?? 0) === ci &&
          cursor.stage === 'after_damage'
        ) {
          cursor = null;
          draft.combatCursor = null;
          afterEffects(draft, ctx);
          if ((draft as MatchState).status === 'finished') return;
          if (draft.pending) {
            draft.combatCursor = { attackerIndex: ai, zoneIndex: zi, creatureSlotIndex: ci, zoneOrder, stage: 'after_damage' };
            return;
          }
          continue;
        }

        const resumingAttackTrigger = Boolean(
          cursor &&
            cursor.attackerIndex === ai &&
            cursor.zoneIndex === zi &&
            (cursor.creatureSlotIndex ?? 0) === ci &&
            cursor.stage === 'attack_trigger',
        );
        if (resumingAttackTrigger) {
          cursor = null;
          draft.combatCursor = null;
        }

        const attackerInstanceId = zoneCreatureIds[ci]!;
        const attackerInstance = instance(draft, attackerInstanceId);
        if (attackerInstance.location !== 'field' || attackerInstance.flipped) continue;
        if (!resumingAttackTrigger && attacksSuppressed(draft, ctx, attackerInstanceId)) continue;

        let target = opponentZoneFor(draft, attackerId, z);
        if (!target) continue;
        let defender = player(draft, target.player);
        if (defender.eliminated) continue;
        let defenderInstanceId = defender.zones[target.zone]?.creature ?? null;

        // Check pre-trigger attack legality (Крутой пёс: opponents cannot attack protected neighbors).
        if (!resumingAttackTrigger) {
          const preMods = attackMods(draft, ctx, attackerInstanceId);
          const preFace = preMods.some((m) => m.face);
          if (defenderInstanceId && !preFace && incomingAttacksSuppressed(draft, ctx, defenderInstanceId)) {
            continue;
          }

          bumpCounter(draft, 'creature_attack', attackerId);
          enqueueTrigger(draft, ctx, 'on_creature_attacks', {
            instanceId: attackerInstanceId,
            player: attackerInstance.controller,
            targetInstanceId: defenderInstanceId ?? undefined,
            zone: z,
          });
          if (defenderInstanceId) {
            const tauntId = livingSandsTauntId(draft, ctx, target.player);
            if (tauntId && tauntId !== defenderInstanceId) {
              ctx.frame.queue.push({
                player: target.player,
                beneficiary: target.player,
                instanceId: tauntId,
                cardId: draft.instances[tauntId]!.cardId,
                abilityIndex: 0,
                syntheticTitle: 'Живая пустыня',
                syntheticAbility: {
                  kind: 'passive',
                  optional: true,
                  mechanic: 'living_sands_redirect_step',
                  params: { attackerId: attackerInstanceId, tauntId },
                  text: 'Перенаправить атаку на Живую пустыню?',
                },
              });
            }
            enqueueTrigger(draft, ctx, 'on_creature_attacked', {
              instanceId: defenderInstanceId,
              player: target.player,
              targetInstanceId: attackerInstanceId,
              zone: target.zone,
            });
          }
          drainTriggers(draft, ctx);
          if ((draft as MatchState).status === 'finished') {
            draft.combatCursor = null;
            return;
          }
          if (draft.pending) {
            draft.combatCursor = {
              attackerIndex: ai,
              zoneIndex: zi,
              creatureSlotIndex: ci,
              zoneOrder,
              stage: 'attack_trigger',
            };
            return;
          }
        }

        // Re-resolve target after attack triggers (in case a trigger eliminated a neighbor or moved/killed a creature).
        if (draft.instances[attackerInstanceId]?.location !== 'field') {
          afterEffects(draft, ctx);
          if ((draft as MatchState).status === 'finished') return;
          if (draft.pending) {
            draft.combatCursor = { attackerIndex: ai, zoneIndex: zi, creatureSlotIndex: ci, zoneOrder, stage: 'after_damage' };
            return;
          }
          continue;
        }

        target = opponentZoneFor(draft, attackerId, z);
        if (!target) continue;
        defender = player(draft, target.player);
        if (defender.eliminated) continue;
        defenderInstanceId = defender.zones[target.zone]?.creature ?? null;

        let overrideFace = false;
        const override = draft.combatTargetOverride?.[attackerInstanceId];
        if (override) {
          delete draft.combatTargetOverride![attackerInstanceId];
          if (override.kind === 'player') {
            const oP = draft.players[override.playerId];
            if (oP && !oP.eliminated) {
              target = { player: override.playerId, zone: target.zone };
              defender = oP;
              overrideFace = true;
            }
          } else if (override.kind === 'creature') {
            const oInst = draft.instances[override.instanceId];
            if (oInst && oInst.location === 'field') {
              defenderInstanceId = override.instanceId;
              defender = player(draft, oInst.controller);
              target = { player: oInst.controller, zone: oInst.zone ?? target.zone };
            }
          }
        }

        // Attacker replacement (Пирог Дудец, cake_card_33): resolve substitute AFTER on_creature_attacks!
        let strikeId = attackerInstanceId;
        if (defenderInstanceId) {
          const armIdx = draft.armedReplacements.findIndex(
            (r) => r.attackerId === attackerInstanceId && r.expiresTurn >= draft.turn,
          );
          if (armIdx >= 0) {
            const subId = draft.armedReplacements[armIdx]!.substituteId;
            if (draft.instances[subId]?.location === 'field') strikeId = subId;
            draft.armedReplacements.splice(armIdx, 1);
          }
        }
        const strikeInstance = instance(draft, strikeId);
        const attackPower = computeEff(draft, ctx, strikeId).attack;

        // Attacker combat modifiers (A3, docs/MECHANICS-V2.md §2A).
        const attackerLandObj = strikeInstance.zone !== null
          ? player(draft, strikeInstance.controller).lands[strikeInstance.zone]
          : null;
        const attackerLand = attackerLandObj && !attackerLandObj.flipped ? attackerLandObj.type : null;
        let attackPowerMod = attackPower;
        let faceDamage = overrideFace;
        for (const mod of attackMods(draft, ctx, strikeId)) {
          if (mod.vs === 'ownZone' && mod.landType && attackerLand !== mod.landType) continue;
          if (mod.vs === 'defenderZone' && mod.landType) {
            if (!defenderInstanceId) continue;
            const defLand = defender.lands[target.zone]!;
            if (defLand.flipped || defLand.type !== mod.landType) continue;
          }
          if (mod.defenderType !== undefined) {
            if (!defenderInstanceId) continue;
            const defenderCard = ctx.catalog.getCard(instance(draft, defenderInstanceId).cardId);
            if (defenderCard?.landType !== mod.defenderType) continue;
          }
          if (mod.defenderCost !== undefined) {
            if (!defenderInstanceId) continue;
            const defenderCard = ctx.catalog.getCard(instance(draft, defenderInstanceId).cardId);
            if ((defenderCard?.cost ?? 0) !== mod.defenderCost) continue;
          }
          if (mod.atkBonusPerAdjacentEnemy !== undefined && defenderInstanceId) {
            const defenderZone = instance(draft, defenderInstanceId).zone;
            if (defenderZone !== null) {
              let adjacentEnemies = 0;
              for (const dz of [defenderZone - 1, defenderZone + 1]) {
                const neighbor = defender.zones[dz]?.creature;
                if (neighbor) adjacentEnemies += 1;
              }
              attackPowerMod += mod.atkBonusPerAdjacentEnemy * adjacentEnemies;
            }
          }
          if (mod.emptyLane) {
            if (defenderInstanceId || (draft.turnCounters[`empty_lane_attack:${strikeInstance.controller}`] ?? 0) > 0) continue;
            bumpCounter(draft, 'empty_lane_attack', strikeInstance.controller);
          }
          if (mod.face) faceDamage = true;
          if (mod.atkBonus) attackPowerMod += mod.atkBonus;
          if (mod.multiplier) attackPowerMod *= mod.multiplier;
        }
        attackPowerMod = Math.max(0, attackPowerMod);

        const defenderProtected =
          defenderInstanceId !== null && draft.protections.some((pr) => pr.instanceId === defenderInstanceId);

        if (defenderProtected) {
          dealToPlayer(draft, ctx, target.player, attackPowerMod, strikeId);
          if (attackPowerMod > 0) {
            enqueueTrigger(draft, ctx, 'on_damage_dealt', {
              instanceId: strikeId,
              player: strikeInstance.controller,
              targetPlayer: target.player,
              zone: strikeInstance.zone,
              amount: attackPowerMod,
            });
          }
        } else if (defenderInstanceId && faceDamage) {
          // Жираф Весельчак / Ёж Прилипала (TZ §4 Q5): when attacking with 4+ damage,
          // hits the defending player, while the defending creature STILL retaliates!
          let retaliation = Math.max(0, computeEff(draft, ctx, defenderInstanceId).attack);
          const strikeZone = strikeInstance.zone;
          const strikeLandObj = strikeZone !== null
            ? player(draft, strikeInstance.controller).lands[strikeZone]
            : null;
          const attackerZoneLandType = strikeLandObj && !strikeLandObj.flipped ? strikeLandObj.type : null;
          for (const mod of defenseMods(draft, ctx, defenderInstanceId, attackerZoneLandType)) {
            retaliation += mod.atkBonus;
          }
          if (hasNoRetaliation(draft, ctx, strikeId)) retaliation = 0;
          retaliation = Math.max(0, retaliation);

          dealToPlayer(draft, ctx, target.player, attackPowerMod, strikeId);
          if (attackPowerMod > 0) {
            enqueueTrigger(draft, ctx, 'on_damage_dealt', {
              instanceId: strikeId,
              player: strikeInstance.controller,
              targetPlayer: target.player,
              zone: strikeInstance.zone,
              amount: attackPowerMod,
            });
          }
          if (retaliation > 0) {
            dealToCreature(draft, ctx, strikeId, retaliation, defenderInstanceId, false, true);
            enqueueTrigger(draft, ctx, 'on_damage_dealt', {
              instanceId: defenderInstanceId,
              player: instance(draft, defenderInstanceId).controller,
              targetInstanceId: strikeId,
              zone: instance(draft, defenderInstanceId).zone,
              amount: retaliation,
            });
          }
        } else if (defenderInstanceId) {
          // Dodge (docs §H14): d6 >= min cancels the entire combat exchange.
          const dodgeThreshold = dodgeMin(draft, ctx, defenderInstanceId);
          let dodged = false;
          if (dodgeThreshold !== undefined) {
            const roll = rngInt(draft.rng, 6) + 1;
            emit(ctx, { type: 'dice_rolled', value: roll, reason: 'dodge' });
            if (roll >= dodgeThreshold) dodged = true;
          }
          if (!dodged) {
            let retaliation = Math.max(0, computeEff(draft, ctx, defenderInstanceId).attack);
            const strikeZone = strikeInstance.zone;
            const strikeLandObj = strikeZone !== null
              ? player(draft, strikeInstance.controller).lands[strikeZone]
              : null;
            const attackerZoneLandType = strikeLandObj && !strikeLandObj.flipped ? strikeLandObj.type : null;
            for (const mod of defenseMods(draft, ctx, defenderInstanceId, attackerZoneLandType)) {
              retaliation += mod.atkBonus;
            }
            if (hasNoRetaliation(draft, ctx, strikeId)) retaliation = 0;
            retaliation = Math.max(0, retaliation);

            dealToCreature(draft, ctx, defenderInstanceId, attackPowerMod, strikeId, false, true);
            dealToCreature(draft, ctx, strikeId, retaliation, defenderInstanceId, false, true);
            if (attackPowerMod > 0) {
              enqueueTrigger(draft, ctx, 'on_damage_dealt', {
                instanceId: strikeId,
                player: strikeInstance.controller,
                targetInstanceId: defenderInstanceId,
                zone: strikeInstance.zone,
                amount: attackPowerMod,
              });
            }
            const echoIdx = draft.armedDamageEcho.findIndex((e) => e.creatureId === strikeId && e.expiresTurn >= draft.turn);
            if (echoIdx >= 0 && attackPowerMod > 0) {
              const echo = draft.armedDamageEcho[echoIdx]!;
              draft.armedDamageEcho.splice(echoIdx, 1);
              dealToPlayer(draft, ctx, instance(draft, defenderInstanceId).controller, 2, echo.creatureId);
              const mate = teammatesOf(draft, echo.playerId)[0];
              if (mate) {
                const p = player(draft, echo.playerId);
                const give = p.hand[0];
                if (give) {
                  const gi = instance(draft, give);
                  p.hand = p.hand.filter((x) => x !== give);
                  gi.controller = mate;
                  gi.location = 'hand';
                  draft.players[mate]!.hand.push(give);
                }
              }
            }
            if (retaliation > 0) {
              enqueueTrigger(draft, ctx, 'on_damage_dealt', {
                instanceId: defenderInstanceId,
                player: instance(draft, defenderInstanceId).controller,
                targetInstanceId: strikeId,
                zone: instance(draft, defenderInstanceId).zone,
                amount: retaliation,
              });
            }
          }
        } else {
          // Empty defending zone -> direct damage to the alive neighbor.
          dealToPlayer(draft, ctx, target.player, attackPowerMod, strikeId);
          if (attackPowerMod > 0) {
            enqueueTrigger(draft, ctx, 'on_damage_dealt', {
              instanceId: strikeId,
              player: strikeInstance.controller,
              targetPlayer: target.player,
              zone: strikeInstance.zone,
              amount: attackPowerMod,
            });
          }
        }

        // State-based deaths / triggers resolve after each zone's combat (PDF).
        afterEffects(draft, ctx);
        if ((draft as MatchState).status === 'finished') {
          draft.combatCursor = null;
          return;
        }
        if (draft.pending) {
          draft.combatCursor = { attackerIndex: ai, zoneIndex: zi, creatureSlotIndex: ci, zoneOrder, stage: 'after_damage' };
          return;
        }
        }
      }
    }
  }

  draft.combatCursor = null;
  afterEffects(draft, ctx);
}
