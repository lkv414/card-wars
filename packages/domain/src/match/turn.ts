import type { Draft } from 'immer';
import { drawCards } from '../draw';
import { currentLives, dealToCreature, dealToPlayer, resetInstanceState } from '../damage';
import { afterEffects, destroyInstanceWithTriggers } from '../deaths';
import { finishMatch } from '../finish';
import type { Ctx } from '../util';
import { addCreatureToZone, clearZoneSlot, emit, player, zoneBuildings, zoneCreatures } from '../util';
import type { MatchState, PlayerId } from '../types';
import { opponentsOf, teamOf } from '../zones';
import { banishInstance } from '../mechanics/primitives';
import { drainTriggers, enqueueTrigger } from '../mechanics/dispatch';

/** The last non-eliminated player in seating order — the only one attacking in round 1 (docs/RULES.md). */
export function lastAliveInOrder(draft: Draft<MatchState> | MatchState): string {
  for (let i = draft.order.length - 1; i >= 0; i--) {
    const pid = draft.order[i]!;
    if (!draft.players[pid]!.eliminated) return pid;
  }
  throw new Error('no alive players');
}

/** Unified round-1 restriction for floop, hero abilities, and combat attacks (docs/RULES.md). */
export function isFirstRoundRestricted(
  draft: Draft<MatchState> | MatchState,
  playerId: PlayerId,
): boolean {
  if (draft.round !== 1) return false;
  if (draft.mode === 'teams') {
    if (draft.teamVariant === 'wall') return true;
    return draft.order.indexOf(playerId) < 3;
  }
  return playerId !== lastAliveInOrder(draft);
}

/** Untap + automatic draw phase + start-of-turn triggers + actions (docs/MECHANICS-V2.md §2Б). */
function startPlayerTurn(
  draft: Draft<MatchState>,
  ctx: Ctx,
  pid: PlayerId,
  stage: 'full' | 'draw_and_main' = 'full',
): void {
  const p = player(draft, pid);

  if (stage === 'full') {
    // Подготовка: own field cards and companion become ready again.
    // `noReady` (Усталый библиотекарь) keeps the card tapped at turn start;
    // `frozenUntilTurn` (Ультра пес) skips exactly the next readying.
    const ready = (id: string | null): void => {
      if (!id) return;
      const inst = draft.instances[id]!;
      if (inst.frozenUntilTurn !== undefined) {
        if (inst.frozenUntilTurn > draft.turn) return; // still frozen this turn
        delete inst.frozenUntilTurn; // freeze expired
      }
      if (!inst.noReady) inst.flipped = false;
    };
    for (const zone of p.zones) {
      for (const cid of zoneCreatures(zone)) ready(cid);
      for (const bid of zoneBuildings(zone)) ready(bid);
    }
    ready(p.companion);

    // Burn tokens ticking: strictly BEFORE start_of_turn triggers (TZ §4 Q10).
    // Гольб (golb-09f4a95): burn tokens do not damage your creatures at start of turn.
    const heroObj = ctx.catalog.getHero(p.heroId);
    const heroAbilityList = [
      ...(heroObj?.ability ? [heroObj.ability] : []),
      ...(heroObj?.abilities ?? []),
    ];
    const skipCreatureBurn = heroAbilityList.some(
      (a) => a.mechanic === 'golb_burn_immunity_and_coin' || a.mechanic === 'golb_burn_immunity',
    );
    // Огненный Король (flame-king-37d414d) on any alive opponent: prevent burn damage on opponent creatures
    // and instead banish that many cards from the bottom of the owner's deck.
    const hasFlameKingOpp = opponentsOf(draft, pid).some((oid) => {
      const oHero = ctx.catalog.getHero(draft.players[oid]!.heroId);
      const list = [...(oHero?.ability ? [oHero.ability] : []), ...(oHero?.abilities ?? [])];
      return list.some((a) => a.mechanic === 'flame_king_burn_to_timeout');
    });
    if (!skipCreatureBurn) {
      for (const zone of p.zones) {
        for (const cid of zoneCreatures(zone)) {
          const cInst = draft.instances[cid];
          const burns = cInst?.burnTokens ?? 0;
          if (burns > 0) {
            if (hasFlameKingOpp) {
              for (let k = 0; k < burns && p.deck.length > 0; k++) {
                const bottomId = p.deck.pop()!;
                banishInstance(draft, ctx, bottomId);
                enqueueTrigger(draft, ctx, 'on_timeout', { player: pid, targetPlayer: pid, instanceId: bottomId });
              }
            } else {
              dealToCreature(draft, ctx, cid, burns, null);
            }
          }
        }
      }
    }
    if ((p.burnTokens ?? 0) > 0) {
      dealToPlayer(draft, ctx, pid, p.burnTokens!, null);
    }
    afterEffects(draft, ctx);
    if (draft.status === 'finished' || p.eliminated) return;

    // Терпеливая Святая Пим: win if heroIceTokens > any opponent's lives at start of turn.
    if (heroAbilityList.some((a) => a.mechanic === 'patient_saint_pimm_ice_win') && (p.heroIceTokens ?? 0) > 0) {
      const opps = opponentsOf(draft, pid);
      const minOppLives = opps.length > 0 ? Math.min(...opps.map((oid) => currentLives(draft, oid))) : Infinity;
      if ((p.heroIceTokens ?? 0) > minOppLives) {
        const winTeam = teamOf(draft, pid);
        finishMatch(draft, ctx, winTeam ? [...winTeam.playerIds] : [pid], 'elimination');
        return;
      }
    }

    // Temporary land type changes (Стог свободы) expire at the owner's turn start.
    p.lands.forEach((land, zone) => {
      if (land.originalType !== undefined && (land.typeChangedOnTurn ?? draft.turn) < draft.turn) {
        land.type = land.originalType;
        delete land.originalType;
        delete land.typeChangedOnTurn;
        delete land.cannotFlipUntilTurn;
        emit(ctx, { type: 'land_changed', player: pid, zone, change: 'type_changed' });
      }
    });

    // Временные перевороты земель возвращаются к началу следующего хода применившего (или владельца, если untilPlayer не задан).
    const expired = draft.landFlipEffects.filter(
      (e) => (e.untilPlayer ?? e.owner) === pid && e.grantedOnTurn < draft.turn,
    );
    for (const expiredFlip of expired) {
      const land = draft.players[expiredFlip.owner]?.lands[expiredFlip.zone];
      if (land && land.flipped === expiredFlip.down) {
        land.flipped = !expiredFlip.down;
        emit(ctx, { type: 'land_changed', player: expiredFlip.owner, zone: expiredFlip.zone, change: expiredFlip.down ? 'unflipped' : 'flipped' });
      }
    }
    draft.landFlipEffects = draft.landFlipEffects.filter(
      (e) => !((e.untilPlayer ?? e.owner) === pid && e.grantedOnTurn < draft.turn),
    );

    // Защиты (Пещера одиночества): действуют до начала следующего хода владельца.
    draft.protections = draft.protections.filter((pr) => {
      const inst = draft.instances[pr.instanceId];
      return inst && inst.location === 'field' && inst.controller !== pid;
    });

    // Запрет заклинаний (Дух ниндзя): armed бан активируется на этот ход.
    if (draft.spellBansArmed.includes(pid)) {
      draft.spellBansArmed = draft.spellBansArmed.filter((x) => x !== pid);
      draft.spellBansActive = draft.spellBansActive.filter((b) => b.player !== pid);
      draft.spellBansActive.push({ player: pid, turn: draft.turn });
    }

    // Attached «Огонёк Чувств» (feeling_flame_burn): at start of owner's turn, offer shifting to an adjacent creature & burning it.
    for (const hostPid of draft.order) {
      const hp = draft.players[hostPid];
      if (!hp || hp.eliminated) continue;
      for (let zIdx = 0; zIdx < hp.zones.length; zIdx++) {
        const hostId = hp.zones[zIdx]?.creature;
        if (!hostId) continue;
        const hostInst = draft.instances[hostId];
        if (!hostInst?.attached?.length) continue;
        for (const attId of hostInst.attached) {
          const attInst = draft.instances[attId];
          if (!attInst || attInst.controller !== pid) continue;
          const attCard = ctx.catalog.getCard(attInst.cardId);
          if (!attCard?.abilities?.some((a) => a.mechanic === 'feeling_flame_burn')) continue;
          const adjIds = [zIdx - 1, zIdx + 1]
            .filter((nz) => nz >= 0 && nz < hp.zones.length)
            .map((nz) => hp.zones[nz]?.creature)
            .filter((cid): cid is string => Boolean(cid));
          if (adjIds.length === 0) continue;
          const adjSet = new Set(adjIds);
          const excludeIds: string[] = [];
          for (const oid of draft.order) {
            const op = draft.players[oid];
            if (!op || op.eliminated) continue;
            for (const oz of op.zones) {
              if (oz.creature && !adjSet.has(oz.creature)) excludeIds.push(oz.creature);
            }
          }
          ctx.frame.queue.push({
            player: pid,
            beneficiary: pid,
            instanceId: attId,
            cardId: attInst.cardId,
            abilityIndex: 0,
            syntheticTitle: attCard.name,
            syntheticAbility: {
              kind: 'passive',
              optional: true,
              targets: [
                {
                  kind: 'any_creature',
                  filter: { excludeIds },
                  label: 'Переложить Огонёк Чувств под соседнее существо и поджечь его?',
                },
              ],
              mechanic: 'feeling_flame_shift_step',
              params: { hostId },
              text: 'Переложить эту карту под соседнее существо и поджечь его?',
            },
          });
        }
      }
    }

    // Start-of-turn & start-of-next-turn triggers run BEFORE free draw (PDF «Мятный Батлер / Призмо», стр. 1).
    enqueueTrigger(draft, ctx, 'start_of_turn', { player: pid });
    enqueueTrigger(draft, ctx, 'start_of_next_turn', { player: pid });
    drainTriggers(draft, ctx);
    afterEffects(draft, ctx);
    if ((draft as MatchState).status === 'finished' || p.eliminated || draft.pending) return;
  }

  // Добор: manual click-to-draw in live matches (`manualFreeDraw`), automatic otherwise.
  draft.phase = 'draw';
  emit(ctx, { type: 'phase_changed', player: pid, phase: 'draw' });
  if (draft.manualFreeDraw) {
    p.freeDrawsRemaining = p.deck.length > 0 ? ctx.config.freeDrawsPerTurn : 0;
  } else {
    p.freeDrawsRemaining = 0;
    drawCards(draft, ctx, pid, ctx.config.freeDrawsPerTurn);
  }

  draft.phase = 'main';
  emit(ctx, { type: 'phase_changed', player: pid, phase: 'main' });
  p.actions = Math.max(0, ctx.config.actionsPerTurn + (p.nextTurnActionDelta ?? 0));
  if (p.nextTurnActionDelta) p.nextTurnActionDelta = 0;
  // Re-open the once-per-game mulligan window at the start of each turn BEFORE free draw.
  if (draft.instantStart) {
    p.mulliganLocked = !(
      draft.manualFreeDraw &&
      p.mulligansUsed < ctx.config.mulliganCount &&
      (p.freeDrawsRemaining ?? 0) > 0 &&
      p.hand.length > 0
    );
  }
  drainTriggers(draft, ctx);
  afterEffects(draft, ctx);
}

/** Advance turn rotation to the next alive player / team without ending the previous turn again. */
export function advanceToNextAliveTurn(draft: Draft<MatchState>, ctx: Ctx): void {
  const current = draft.activePlayers;
  const currentTeamId = draft.players[current[0]!]?.teamId ?? null;
  const lastSeat = Math.max(...current.map((pid) => draft.order.indexOf(pid)));
  let nextPid: PlayerId | null = null;
  let wrapped = false;

  const isWall = draft.mode === 'teams' && draft.teamVariant === 'wall';

  for (let step = 1; step <= draft.order.length; step++) {
    const index = (lastSeat + step) % draft.order.length;
    const pid = draft.order[index]!;
    const p = draft.players[pid]!;
    if (p.eliminated) continue;
    if (isWall && currentTeamId !== null && p.teamId === currentTeamId) continue;
    nextPid = pid;
    wrapped = index <= lastSeat;
    break;
  }
  if (!nextPid) return; // no opponents left; the match is finished elsewhere

  if (wrapped) draft.round += 1;
  const nextTeam = isWall ? teamOf(draft, nextPid) : null;
  draft.activePlayers = nextTeam
    ? nextTeam.playerIds.filter((pid) => !draft.players[pid]!.eliminated)
    : [nextPid];
  draft.activePlayer = draft.activePlayers[0]!;
  startTurn(draft, ctx);
}

/**
 * Start a turn for the active set: one player in FFA, both allies in 2v2.
 * Each active player gets their own preparation, draw and action pool.
 */
export function startTurn(draft: Draft<MatchState>, ctx: Ctx): void {
  const resuming = Boolean(draft.startTurnCursor);
  const startStage = draft.startTurnCursor?.stage ?? 'full';
  const queue = draft.startTurnCursor ? [...draft.startTurnCursor.remaining] : [...draft.activePlayers];
  draft.startTurnCursor = null;

  if (!resuming) {
    draft.turn += 1;
    for (const pid of draft.order) draft.players[pid]!.battleReady = false;
  }

  for (let i = 0; i < queue.length; i++) {
    const pid = queue[i]!;
    if ((draft as MatchState).status === 'finished') return;
    if (draft.players[pid]!.eliminated) continue;
    const stage: 'full' | 'draw_and_main' = i === 0 && resuming ? startStage : 'full';
    if (stage === 'full') {
      emit(ctx, { type: 'turn_started', player: pid, turn: draft.turn, round: draft.round });
    }
    startPlayerTurn(draft, ctx, pid, stage);
    if ((draft as MatchState).status === 'finished') return;
    if (draft.pending) {
      const pausedBeforeDraw = draft.phase !== 'main';
      draft.startTurnCursor = pausedBeforeDraw
        ? { remaining: queue.slice(i), stage: 'draw_and_main' }
        : { remaining: queue.slice(i + 1), stage: 'full' };
      return;
    }
  }
  if ((draft as MatchState).status === 'finished') return;
  // Remove any active players who died during startPlayerTurn (burn tokens / start_of_turn self-damage).
  const aliveActive = draft.activePlayers.filter((pid) => !draft.players[pid]!.eliminated);
  if (aliveActive.length > 0) {
    draft.activePlayers = aliveActive;
    draft.activePlayer = aliveActive[0]!;
    draft.phase = 'main';
    return;
  }
  // All active players died at start of turn — rotate cleanly to next alive player!
  const anyAlive = draft.order.some((pid) => !draft.players[pid]!.eliminated);
  if (!anyAlive) return;
  advanceToNextAliveTurn(draft, ctx);
}

/** Burn leftovers, drop spell visuals and this-turn buffs, pass to the next team/player. */
export function endTurn(draft: Draft<MatchState>, ctx: Ctx): void {
  if (!draft.endingTurn) {
    draft.endingTurn = true;
    for (const pid of draft.activePlayers) {
      if (!draft.players[pid]!.eliminated) {
        enqueueTrigger(draft, ctx, 'end_of_turn', { player: pid });
      }
    }
    drainTriggers(draft, ctx);
    afterEffects(draft, ctx);
    if (draft.status === 'finished') {
      draft.endingTurn = false;
      return;
    }
    if (draft.pending) return; // pause endTurn until end_of_turn pending resolves
  }
  if (draft.pending) return;
  draft.endingTurn = false;

  for (const pid of draft.activePlayers) {
    const ap = draft.players[pid];
    if (ap) ap.freeDrawsRemaining = 0;
  }

  draft.castSpells = [];
  // 'next_turn' бафы живут до конца СЛЕДУЮЩЕГО хода (docs §H12); обычные
  // this_turn-бафы (без untilTurn) сгорают здесь же, как и раньше.
  draft.turnBuffs = draft.turnBuffs.filter((b) => b.untilTurn !== undefined && b.untilTurn > draft.turn);
  draft.turnCounters = {};
  // Keep while_flipped modifiers while the granting card remains flipped in play (e.g. Огненное торнадо).
  draft.turnModifiers = draft.turnModifiers.filter(
    (m) =>
      m.duration === 'while_flipped' &&
      draft.instances[m.instanceId]?.location === 'field' &&
      draft.instances[m.instanceId]?.flipped,
  );
  draft.discounts = []; // «в этот ход» — скидки сгорают вместе с ходом
  draft.turnPlayedCardIds = [];
  draft.abilityUseCounts = {};
  draft.zoneEntersThisTurn = {};
  draft.armedFreePlays = draft.armedFreePlays.filter((a) => a.expiresTurn > draft.turn);
  draft.armedDamageEcho = draft.armedDamageEcho.filter((a) => a.expiresTurn > draft.turn);
  draft.armedReplacements = draft.armedReplacements.filter((a) => a.expiresTurn > draft.turn);
  draft.armedCombatSaves = (draft.armedCombatSaves ?? []).filter((a) => a.expiresTurn > draft.turn);
  draft.rainbowHandCardIds = (draft.rainbowHandCardIds ?? []).filter((a) => a.expiresTurn > draft.turn);
  draft.topDeckPlayPlayers = [];
  delete draft.combatAttackOrder;
  delete draft.combatTargetOverride;
  draft.combatCursor = null;
  draft.startTurnCursor = null;

  // Временный захват (bmo_card_34): вернуть существ владельцам (field if empty & alive, else discard/removed).
  for (const b of [...draft.borrowedCreatures]) {
    const inst = draft.instances[b.instanceId];
    if (!inst || inst.location !== 'field') continue;
    const cur = draft.players[inst.controller]!;
    if (inst.zone !== null && zoneCreatures(cur.zones[inst.zone]!).includes(b.instanceId)) {
      clearZoneSlot(cur.zones[inst.zone]!, 'creature', b.instanceId);
    }
    const backPlayer = draft.players[b.owner];
    if (!backPlayer || backPlayer.eliminated) {
      inst.location = 'removed';
      inst.zone = null;
      inst.slot = null;
      delete inst.attached;
      delete inst.absorbed;
      continue;
    }
    const back = backPlayer.zones[b.zone]!;
    if (!back.creature) {
      addCreatureToZone(back, b.instanceId);
      inst.controller = b.owner;
      inst.zone = b.zone;
    } else {
      const cardOwnerId = inst.owner ?? b.owner;
      const cardOwner = draft.players[cardOwnerId];
      inst.zone = null;
      inst.slot = null;
      resetInstanceState(inst);
      if (cardOwner && !cardOwner.eliminated) {
        inst.location = 'discard';
        cardOwner.discard.push(b.instanceId);
        emit(ctx, { type: 'card_discarded', player: cardOwnerId, instanceId: b.instanceId, cardId: inst.cardId, from: 'field' });
      } else {
        inst.location = 'removed';
      }
    }
  }
  draft.borrowedCreatures = [];

  for (const inst of Object.values(draft.instances)) {
    if (inst.banishAtEndOfTurn === draft.turn) {
      delete inst.banishAtEndOfTurn;
      if (inst.location === 'field' || inst.location === 'companion') {
        banishInstance(draft, ctx, inst.id);
      }
    }
    if (inst.destroyAtEndOfTurn === draft.turn) {
      delete inst.destroyAtEndOfTurn;
      if (inst.location === 'field' || inst.location === 'companion') {
        destroyInstanceWithTriggers(draft, ctx, inst.id);
      }
    }
    if (inst.movedThisTurn) delete inst.movedThisTurn;
    if (inst.enteredThisTurn) delete inst.enteredThisTurn;
    if (inst.absorbThisTurn) delete inst.absorbThisTurn;
  }
  // Активный бан заканчивается вместе с ходом, под конец снимаем полностью.
  draft.spellBansActive = draft.spellBansActive.filter((b) => b.turn !== draft.turn);
  for (const pid of draft.activePlayers) {
    const ap = player(draft, pid);
    ap.actions = 0;
    ap.earmarkedActions = [];
  }

  advanceToNextAliveTurn(draft, ctx);
}
