import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../../damage';
import { drawCards, discardTopDeck } from '../../draw';
import { emit, instance, player } from '../../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import {
  addBonus,
  bounceToHand,
  burnCreature,
  discardCardFromHand,
  healCreature,
  sourceZone,
  totalBurnTokens,
} from '../primitives';

function totalCreatureBurnTokens(draft: Draft<MatchState>): number {
  let count = 0;
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      if (z.creature) count += draft.instances[z.creature]?.burnTokens ?? 0;
    }
  }
  return count;
}


/** Облако пепла (oblako-pepla-a1eee34): Нанеси 2 урона выбранному существу под контролем соперника и каждому соседнему существу. */
export const ashCloudSplashDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const inst = draft.instances[pick.instanceId];
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
    if (inst && inst.zone !== null) {
      const p = player(draft, inst.controller);
      for (const dz of [-1, 1]) {
        const adjId = p.zones[inst.zone + dz]?.creature;
        if (adjId) dealToCreature(draft, ctx, adjId, 2, source.instanceId);
      }
    }
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 2, source.instanceId);
  }
};

/** Пепельный конструкт (ash-construct-ac283f6): Если у тебя на руке не больше 1 карты, пепельный конструкт получает в 2 раза меньше урона. (С округлением вверх). */
export const ashConstructDamageReduction: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Базальтовый колосс (basalt-colossus-b7b80f2): ФЛЮП >>> Подожги выбранное существо под контролем соперника, затем нанеси 1 урон этому существу за каждый жетон ожога на существах в игре. */
export const basaltColossusBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
    const burns = totalCreatureBurnTokens(draft);
    dealToCreature(draft, ctx, pick.instanceId, burns, source.instanceId);
  }
};

/** Ослепительная вспышка (blinding-flash-791204c): Возьми 5 карт. В конце хода сбрось все карты, кроме 1. */
export const blindingFlashDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  drawCards(draft, ctx, source.player, 5);
  const cardPick = choices?.find(c => c.kind === 'card');
  if (cardPick && cardPick.kind === 'card') {
    discardCardFromHand(draft, ctx, source.player, cardPick.instanceId);
  } else {
    discardTopDeck(draft, ctx, source.player, 1);
  }
};

/** Пожарище (pozharishche-094e6d4): Нанеси 1 урон всем существам под контролем соперника за каждый жетон ожого на этом существе. Возьми 1 карту. */
export const conflagrationBurnDamageDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const opponents = opponentsOf(draft, source.player);
  for (const opp of opponents) {
    const oppState = draft.players[opp]!;
    for (const zone of oppState.zones) {
      if (!zone.creature) continue;
      const inst = draft.instances[zone.creature];
      const burns = inst?.burnTokens ?? 0;
      if (burns > 0) {
        dealToCreature(draft, ctx, zone.creature, burns, source.instanceId);
      }
    }
  }
  drawCards(draft, ctx, source.player, 1);
};

/** Смертельная схватка (deadly-clash-a0605c6): Выбери зону. Существа в этой зоне атакуют друг друга, пока одно из них не будет побеждено. */
export const deadlyClashFightToDeath: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 2, 0);
  } else if (source.instanceId) {
    addBonus(draft, ctx, source.instanceId, 2, 0);
  }
};

/** Подпитай Пламя (feed-the-flame-c231d46): Если под контролем соперника находится 2 горящих существа, положи 3 [+] на выбранное дружественное существо. */
export const feedTheFlameBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  }
};

/** Крепость огненного жерла (fiery-crater-fortress-db3c606): Сбрось жетон ожога с существа и ФЛЮП >>> Нанеси 3 урона тому существу. */
export const fieryCraterRemoveBurnDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const inst = instance(draft, pick.instanceId);
    if ((inst.burnTokens ?? 0) > 0) inst.burnTokens! -= 1;
    dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
  }
};

/** Танец огня (fire-dance-e9fca5f): Положи существо с твоего сброса. Добавь ему урона, пока у него не останется 1 защита. */
export const fireDanceResurrect: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 1, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 1, source.instanceId);
      }
    }
  }
};

/** Огненный пёс (fire-dog-386e256): Когда огненный пёс входит в игру, ты можешь нанести урон выбранному существу, равный количеству жетонов ожога на всех существах. */
export const fireDogBurnDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const dmg = totalCreatureBurnTokens(draft);
  if (dmg <= 0) return;
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, dmg, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, dmg, source.instanceId);
      }
    }
  }
};

/** Огнеминго пожарный (fire-flamingo-5eb6a0d): Огнеминго пожарный игнорирует первые 2 урона, которые ему наносят горящие существа, на каждом ходу. */
export const fireFlamingoBurnImmunity: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Огнеполз (flame-crawler-e693c20): Когда горящее существо под контролем соперника покидает игру, ты можешь поджечь выбранное существо один раз за каждый жетон ожога на покинувшем игру существе. */
export const flameCrawlerSpreadBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.instanceId || payload.player === source.player) return;
  const burns = payload?.burnTokens ?? draft.instances[payload.instanceId]?.burnTokens ?? 0;
  if (burns <= 0) return;
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, burns, source.player);
  }
};

/** Латы пламенного сердца (flame-heart-armor-41f40bc): Подожги выбранное дружественное существо и сними с него весь урон. Возьми 1 карту. */
export const flameHeartArmorHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
    const inst = instance(draft, pick.instanceId);
    if (inst.location === 'field' && inst.damage > 0) {
      healCreature(draft, ctx, pick.instanceId, inst.damage);
    }
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Синюшный пламенный бегун (blue-flame-runner-b277f1c): Разыграй синюшного пламенного бегуна только в правой крайней зоне. ФЛЮП >>> Если зона с лева от него пустая, перемести его туда. Если ты это сделал, положи ⚔ на него. */
export const flameRunnerStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const instId = (pick && pick.kind === 'creature') ? pick.instanceId : source.instanceId;
  if (!instId) return;
  const inst = instance(draft, instId);
  if (inst.zone !== null) {
    const p = draft.players[inst.controller]!;
    for (const dz of [inst.zone - 1, inst.zone + 1]) {
      if (dz >= 0 && dz < p.zones.length && !p.zones[dz]!.creature) {
        const fromZ = inst.zone;
        p.zones[fromZ]!.creature = null;
        inst.zone = dz;
        inst.movedThisTurn = true;
        p.zones[dz]!.creature = inst.id;
        emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: fromZ, toZone: dz });
        break;
      }
    }
  }
};

/** Пламенное колесо (flame-wheel-086348e): Потрать 1 действие >>> Возьми 1 карту и раскрой её. Затем подожги существо в зоне пламенного колеса столько раз, сколько стоит раскрытая карта. */
export const flameWheelRevealBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Пламенный прострел (flaming-bolt-7fe1a98): Подожжи выбранное существо, а затем нанеси ему 1 дополнительный урон. */
export const flamingBoltBurnAndDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) {
          burnCreature(draft, ctx, oppC, 1, source.player);
          dealToCreature(draft, ctx, oppC, 1, source.instanceId);
        }
        else dealToPlayer(draft, ctx, opp.player, 1, source.instanceId);
      }
    }
  }
};

/** Огнеминго капитан (flaming-cpt-3efbfe5): Когда огнеминго капитан наносит урон сопернику, подожги его. (В начале своего хода он получает 1 урон за каждый жетон ожога.) */
export const flamingCaptainBurnPlayer: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
    const burns = totalCreatureBurnTokens(draft);
    dealToCreature(draft, ctx, pick.instanceId, burns, source.instanceId);
  }
};

/** Огнедышащий Дило (flaming-dilo-a832d34): ФЛЮП и сбрось карту >>> Подожги выбранное существо количество раз, равное атаке Огнедышащего Дило. Положи 1 на Огнедышащего Дило. */
export const flamingDiloBurnByAtk: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Огнеминго пылающий (flaming-flamingo-ea57ccd): Когда Огнеминго пылающий наносит урон существу, подожги то существо, если оно не горело. */
export const flamingFlamingoBurnOnHit: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Пылающие хижины (flaming-huts-4c44785): Когда ты поджигаешь существо под контролем соперника, нанеси ему 1 дополнительный урон. */
export const flamingHutsBurnDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (payload?.player !== source.player || !payload.instanceId) return;
  const inst = draft.instances[payload.instanceId];
  if (inst && inst.controller !== source.player && inst.location === 'field') {
    dealToCreature(draft, ctx, inst.id, 1, source.instanceId);
  }
};

/** Огнеминго Хранитель Пепла (flamingo-ash-keeper-fee8d6d): Когда огнеминго хранитель пепла входит в игру, ты можешь сбросить карту, чтобы поджечь существо под контролем соперника. */
export const flamingoAshKeeperBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  }
};

/** Огнеминго начальник шлейфа (flamingo-chief-of-the-flume-ac754e0): Огнеминго начальник шлейфа стоит на 1 действие меньше за каждый жетон ожога на существах. Когда Огнеминго начальник шлейфа наносит урон существу, подожги его. */
export const flamingoChiefBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Огнеминго
хранитель огня (flamingo-fire-keeper-2563c92): Убери жетон ожога с существа под контролем соперника >>> Нанеси 1 урон выбранному сопернику. */

export const flamingoFireKeeperBurnDrain: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const tokenPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  if (tokenPick) {
    for (const r of tokenPick.removals) {
      if (r.kind === 'creature' && r.instanceId && r.token === 'burn') {
        const inst = instance(draft, r.instanceId);
        const take = Math.min(inst.burnTokens ?? 0, r.count);
        inst.burnTokens = (inst.burnTokens ?? 0) - take;
        if (take > 0) emit(ctx, { type: 'burn_changed', instanceId: inst.id, cardId: inst.cardId, burnTokens: inst.burnTokens ?? 0 });
      }
    }
  }
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  if (pick) {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 1, source.instanceId);
  }
};

/** Огнеминго ткач огня (flamingo-fire-weaver-890662f): ФЛЮП >>> Подожги каждое существо в выбранной зоне. */
export const flamingoFireWeaverBurnZone: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Огнеминго жарострел (flamingo-flamethrower-f6c9c8b): Когда огнеминго жарострел атакует горящее существо, ты можешь нанести 2 урона другому существу. Если то другое существо не горит, подожги его. */
export const flamingoFlamethrowerSplash: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 2);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 2);
      }
    }
  }
};

/** Горнило Великана (giant-s-crucible-430faaa): ФЛЮП >>> Подожги выбранное существо под твоим контролем и положи [1] на него. (Лимит: Один раз за ход.) */
export const giantsCrucibleBurnAndDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
    addBonus(draft, ctx, pick.instanceId, 1, 0);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1, source.player);
      }
    }
  }
};

/** Священный Рыцарь (svyashchennyy-rytsar-230f30f): Если в текущем месяце 31 день, каждый раз, когда существо уничтожается, положи 1 жетон атаки на Священного Рыцаря. */
export const holyKnightMonthBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 1, 0);
  } else if (source.instanceId) {
    addBonus(draft, ctx, source.instanceId, 1, 0);
  }
};

/** Горячие прыгуны (hot-jumpers-5f30437): Когда ты поджигаешь существо, положи ♆ на горячих прыгунов. */
export const hotJumpersShieldOnBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Лавоканалы (lava-canals-eca8e1b): ФЛЮП >>> Нанеси 1 урон существу под контролем соперника в этой зоне за каждый жетон ожога на существах в других зонах. */
export const lavaCanalsDamageBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const burns = totalBurnTokens(draft);
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, burns, source.instanceId);
  } else if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, burns, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, burns, source.instanceId);
  }
};

/** Лаволамповые угри (lava-lamp-eels-3a2eb11): Сбрось карту >>> Подожги выбранное существо. */
export const lavaEelsBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1, source.player);
      }
    }
  }
};

/** Врата лавокамня (lava-rock-gate-adcd79e): Потрать 1 действие и ФЛЮП >>> Подожги выбранное существо в этой зоне. */
export const lavaGateBurnLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1, source.player);
      }
    }
  }
};

/** Расплавленное зелье (molten-potion-692f118): Подожги выбранное существо. Нанеси 2 урона каждому горящему существу под контролем соперника. */
export const moltenPotionBurnDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  }
  for (const opp of opponentsOf(draft, source.player)) {
    for (const z of draft.players[opp]!.zones) {
      if (z.creature && (draft.instances[z.creature]?.burnTokens ?? 0) > 0) {
        dealToCreature(draft, ctx, z.creature, 2, source.instanceId);
      }
    }
  }
};

/** Костёр феникса (phoenix-fire-eab79bc): Когда существо в этой зоне уничтожено, ты можешь уничтожить костёр феникса, чтобы вернуть это существо обратно в эту же зону. */
export const phoenixFireResurrectLane: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  }
};

/** Талисман Феникса (phoenix-talisman-2c04f31): Когда дружественное существо уничтожается в этот ход, верни его на руку владельца. */
export const phoenixTalismanRecycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    bounceToHand(draft, ctx, pick.instanceId);
  } else if (source.instanceId) {
    bounceToHand(draft, ctx, source.instanceId);
  }
};

/** Яростный феникс (raging-phoenix-dac392a): Яростный феникс получает +1 к атаке за каждый жетон ожога на существах. */
export const ragingPhoenixBurnAttack: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Расслабляющий лавопад (rasslablyayushchiy-lavopad-c4a1191): Когда расслабляющий лавопад входит в игру, подожги существо в этой зоне. Подожги любое существо, которое входит в игру в этой зоне. */
export const relaxingLavawaterfallBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Жгучее прозрение (scorching-insight-c3b32ea): Подожги выбранное существо. Если у тебя на руке не больше 1 карты, возьми 3 карты. */
export const scorchingInsightBurnDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1, source.player);
  }
  if (draft.players[source.player]!.hand.length <= 1) {
    drawCards(draft, ctx, source.player, 3);
  }
};

/** Тлеющий тиран (smoldering-tyrant-1100d33): Если у тебя на руке не больше 1 карты, удвой атаку тлеющего тирана. */
export const smolderingTyrantDoubleAttack: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Храм Факела (torch-temple-fcc5786): ФЛЮП >>> Подожги существо в этой зоне. Подожги его снова, если у тебя на руке не больше 1 карты. */
export const torchTempleBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  let targetId: string | null = null;
  if (pick && pick.kind === 'creature') {
    targetId = pick.instanceId;
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) targetId = draft.players[opp.player]?.zones[opp.zone]?.creature ?? null;
    }
  }
  if (!targetId) return;
  burnCreature(draft, ctx, targetId, 1, source.player);
  if (draft.players[source.player]!.hand.length <= 1) {
    burnCreature(draft, ctx, targetId, 1, source.player);
  }
};

/** Мусорный Костёр (trash-bonfire-6db6c37): Сбрось 1 карту >>> Подожги выбранное существо один раз за каждые 5 карт в сбросе выбранного игрока. (Лимит: Один раз за ход.) */
export const trashBonfireBurnDiscard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    burnCreature(draft, ctx, pick.instanceId, 1);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) burnCreature(draft, ctx, oppC, 1);
      }
    }
  }
};

/** Испытание огнём (trial-by-fire-ce706e7): Раскрой 2 верхние карты твоей колоды. Разыграй 1 карту бесплатно и остальные сбрось. Если у тебя на руке не больше 1 карты, ты можешь взять на руку сброшенную карту. */
export const trialByFireRevealPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const topTwo = p.deck.splice(0, 2);
  if (topTwo.length === 0) return;
  const firstId = topTwo[0]!;
  const firstInst = instance(draft, firstId);
  firstInst.location = 'hand';
  p.hand.push(firstId);
  draft.armedFreePlays.push({ player: source.player, maxCost: 99, expiresTurn: draft.turn });
  emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  for (const restId of topTwo.slice(1)) {
    const restInst = instance(draft, restId);
    if (p.hand.length <= 2) {
      restInst.location = 'hand';
      p.hand.push(restId);
      emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    } else {
      restInst.location = 'discard';
      p.discard.push(restId);
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: restId, cardId: restInst.cardId, from: 'deck' });
    }
  }
};

/** Вулканическое оживление (volcanic-awakening-1f97443): Подожги каждое существо под контролем соперника один раз за каждый жетон ожога на нём. */
export const volcanicAwakeningDoubleBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const opps = opponentsOf(draft, source.player);
  for (const opp of opps) {
    for (const z of draft.players[opp]!.zones) {
      if (z.creature) {
        const inst = draft.instances[z.creature];
        const current = inst?.burnTokens ?? 0;
        if (inst && current > 0) {
          burnCreature(draft, ctx, z.creature, current, source.player);
        }
      }
    }
  }
};

/** Вулканоголовый (vulkanogolovyy-f1a1947): Вулканоголовый стоит на 1 действие меньше за каждый жетон ожога на сопернике. Когда вулканоголовый наносит урон сопернику, подожги его. (В начале хода каждого игрока он получает 1 урон за каждый жетон ожога.) */
export const volcanoHeadBurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

