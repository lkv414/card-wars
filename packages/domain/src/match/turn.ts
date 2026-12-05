import type { Draft } from 'immer';
import { drawCards } from '../draw';
import { dealToCreature, dealToPlayer } from '../damage';
import { afterEffects } from '../deaths';
import type { Ctx } from '../util';
import { emit, player } from '../util';
import type { MatchState, PlayerId } from '../types';
import { teamOf } from '../zones';
import { drainTriggers, enqueueTrigger } from '../mechanics/dispatch';

/** The last non-eliminated player in seating order — the only one attacking in round 1 (docs/RULES.md). */
export function lastAliveInOrder(draft: Draft<MatchState>): string {
  for (let i = draft.order.length - 1; i >= 0; i--) {
    const pid = draft.order[i]!;
    if (!draft.players[pid]!.eliminated) return pid;
  }
  throw new Error('no alive players');
}

/** Untap + automatic draw phase + start-of-turn triggers + actions (docs/MECHANICS-V2.md §2Б). */
function startPlayerTurn(draft: Draft<MatchState>, ctx: Ctx, pid: PlayerId): void {
  const p = player(draft, pid);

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
    ready(zone.creature);
    ready(zone.building);
  }
  ready(p.companion);

  // Burn tokens ticking: each creature of the active player takes 1 damage per burnToken on it,
  // and if player has burnTokens, player takes 1 damage per burnToken.
  // Гольб (golb-09f4a95): burn tokens do not damage your creatures at start of turn.
  const heroObj = ctx.catalog.getHero(p.heroId);
  const skipCreatureBurn = heroObj?.ability?.mechanic === 'golb_burn_immunity_and_coin';
  if (!skipCreatureBurn) {
    for (const zone of p.zones) {
      if (zone.creature) {
        const cInst = draft.instances[zone.creature];
        const burns = cInst?.burnTokens ?? 0;
        if (burns > 0) {
          dealToCreature(draft, ctx, zone.creature, burns, null);
        }
      }
    }
  }
  if ((p.burnTokens ?? 0) > 0) {
    dealToPlayer(draft, ctx, pid, p.burnTokens!, null);
  }
  afterEffects(draft, ctx);
  if (draft.status === 'finished') return;

  // Терпеливая Святая Пим: win if heroIceTokens > any opponent's lives at start of turn.
  if (heroObj?.ability?.mechanic === 'patient_saint_pimm_ice_win' && (p.heroIceTokens ?? 0) > 0) {
    const minOppLives = Math.min(
      ...draft.order.filter((id) => id !== pid && !draft.players[id]!.eliminated).map((id) => draft.players[id]!.lives),
    );
    if ((p.heroIceTokens ?? 0) > minOppLives) {
      draft.status = 'finished';
      draft.winners = [pid];
      draft.finishReason = 'elimination';
      emit(ctx, { type: 'match_finished', winners: [pid], reason: 'elimination' });
      return;
    }
  }

  // Temporary land type changes (Башня свободы) expire at the owner's turn start.
  p.lands.forEach((land, zone) => {
    if (land.originalType !== undefined && (land.typeChangedOnTurn ?? draft.turn) < draft.turn) {
      land.type = land.originalType;
      delete land.originalType;
      delete land.typeChangedOnTurn;
      emit(ctx, { type: 'land_changed', player: pid, zone, change: 'type_changed' });
    }
  });

  // Временные перевороты земель (Воронка) возвращаются к началу хода владельца.
  const expired = draft.landFlipEffects.filter((e) => e.owner === pid && e.grantedOnTurn < draft.turn);
  for (const expiredFlip of expired) {
    const land = draft.players[expiredFlip.owner]!.lands[expiredFlip.zone]!;
    if (land.flipped === expiredFlip.down) {
      land.flipped = !expiredFlip.down;
      emit(ctx, { type: 'land_changed', player: expiredFlip.owner, zone: expiredFlip.zone, change: expiredFlip.down ? 'unflipped' : 'flipped' });
    }
  }
  draft.landFlipEffects = draft.landFlipEffects.filter((e) => !(e.owner === pid && e.grantedOnTurn < draft.turn));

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

  // Start-of-turn triggers run BEFORE free draw (PDF «Мятный Батлер / Призмо», стр. 1).
  enqueueTrigger(draft, ctx, 'start_of_turn', { player: pid });
  drainTriggers(draft, ctx);
  afterEffects(draft, ctx);
  if ((draft as MatchState).status === 'finished' || p.eliminated) return;

  // Добор: free draws are automatic (docs/RULES.md, «Ход игрока»).
  draft.phase = 'draw';
  emit(ctx, { type: 'phase_changed', player: pid, phase: 'draw' });
  drawCards(draft, ctx, pid, ctx.config.freeDrawsPerTurn);

  draft.phase = 'main';
  emit(ctx, { type: 'phase_changed', player: pid, phase: 'main' });
  p.actions = ctx.config.actionsPerTurn;
  drainTriggers(draft, ctx);
  afterEffects(draft, ctx);
}

/**
 * Start a turn for the active set: one player in FFA, both allies in 2v2.
 * Each active player gets their own preparation, draw and action pool.
 */
export function startTurn(draft: Draft<MatchState>, ctx: Ctx): void {
  draft.turn += 1;
  for (const pid of draft.order) draft.players[pid]!.battleReady = false;
  for (const pid of draft.activePlayers) {
    emit(ctx, { type: 'turn_started', player: pid, turn: draft.turn, round: draft.round });
    startPlayerTurn(draft, ctx, pid);
  }
  draft.phase = 'main';
}

/** Burn leftovers, drop spell visuals and this-turn buffs, pass to the next team/player. */
export function endTurn(draft: Draft<MatchState>, ctx: Ctx): void {
  for (const pid of draft.activePlayers) {
    enqueueTrigger(draft, ctx, 'end_of_turn', { player: pid });
  }
  drainTriggers(draft, ctx);
  afterEffects(draft, ctx);
  if (draft.status === 'finished') return;
  draft.castSpells = [];
  // 'next_turn' бафы живут до конца СЛЕДУЮЩЕГО хода (docs §H12); обычные
  // this_turn-бафы (без untilTurn) сгорают здесь же, как и раньше.
  draft.turnBuffs = draft.turnBuffs.filter((b) => b.untilTurn !== undefined && b.untilTurn > draft.turn);
  draft.turnCounters = {};
  draft.turnModifiers = [];
  draft.discounts = []; // «в этот ход» — скидки сгорают вместе с ходом
  draft.turnPlayedCardIds = [];
  draft.abilityUseCounts = {};
  draft.zoneEntersThisTurn = {};
  draft.armedFreePlays = draft.armedFreePlays.filter((a) => a.expiresTurn > draft.turn);
  draft.armedDamageEcho = draft.armedDamageEcho.filter((a) => a.expiresTurn > draft.turn);
  draft.armedReplacements = draft.armedReplacements.filter((a) => a.expiresTurn > draft.turn);
  // Временный захват (bmo_card_34): вернуть существ владельцам.
  for (const b of [...draft.borrowedCreatures]) {
    const inst = draft.instances[b.instanceId];
    if (!inst || inst.location !== 'field') { draft.borrowedCreatures = draft.borrowedCreatures.filter((x) => x !== b); continue; }
    const cur = draft.players[inst.controller]!.zones[inst.zone!]!;
    if (cur.creature === b.instanceId) cur.creature = null;
    const back = draft.players[b.owner]!.zones[b.zone]!;
    if (!back.creature) { back.creature = b.instanceId; inst.controller = b.owner; inst.zone = b.zone; }
    draft.borrowedCreatures = draft.borrowedCreatures.filter((x) => x !== b);
  }
  for (const inst of Object.values(draft.instances)) {
    if (inst.movedThisTurn) delete inst.movedThisTurn;
    if (inst.enteredThisTurn) delete inst.enteredThisTurn;
  }
  // Активный бан заканчивается вместе с ходом, под конец снимаем полностью.
  draft.spellBansActive = draft.spellBansActive.filter((b) => b.turn !== draft.turn);
  for (const pid of draft.activePlayers) player(draft, pid).actions = 0;

  const current = draft.activePlayers;
  const currentTeamId = draft.players[current[0]!]!.teamId;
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
