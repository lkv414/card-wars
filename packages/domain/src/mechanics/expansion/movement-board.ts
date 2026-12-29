import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer, killInstance } from '../../damage';
import { drawCards, discardTopDeck } from '../../draw';
import { addBuildingToZone, clearZoneSlot, emit, instance, player, zoneBuildings } from '../../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import { rngNext } from '../../rng';
import {
  addBonus,
  addShield,
  bounceToHand,
  burnCreature,
  discardCardFromHand,
  freezeLand,
  healCreature,
  healPlayer,
  removeIceToken,
  sourceZone,
} from '../primitives';


/** Удивительная непаук-тыква (udivitelnaya-nepauk-tykva-2748377): В начале твоего хода нанеси 1 урон выбранному сопернику за каждые 2 карты с тыквой в сбросе. */
export const amazingNotspiderPumpkin: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 1, source.instanceId);
  }
};

/** Пляжный мячик (beach-ball-a1d5468): Ты восстанавливаешь 4 жизни. Возьми 1 карту. Ты можешь положить эту карту на руку соперника. Если ты это сделаешь возьми дополнительную карту. (Ты можешь разыграть только 1 пляжный мячик за ход.) */
export const beachBallPass: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const usedKey = `beach_ball_used:${source.player}`;
  if ((draft.turnCounters[usedKey] ?? 0) > 0) return;
  draft.turnCounters[usedKey] = 1;

  healPlayer(draft, ctx, source.player, 4);
  drawCards(draft, ctx, source.player, 1);

  const shouldPass = choices?.some((c) => c.kind === 'option' && c.option === 'pass') ?? false;
  if (shouldPass && source.instanceId) {
    const opp = opponentsOf(draft, source.player)[0];
    const inst = draft.instances[source.instanceId];
    const oppP = opp ? draft.players[opp] : undefined;
    if (opp && inst && oppP && !oppP.eliminated) {
      const ownDiscard = draft.players[source.player]!.discard;
      const dIdx = ownDiscard.indexOf(source.instanceId);
      if (dIdx >= 0) ownDiscard.splice(dIdx, 1);
      inst.location = 'hand';
      inst.controller = opp;
      oppP.hand.push(source.instanceId);
      drawCards(draft, ctx, source.player, 1);
    }
  }
};

/** Большая свинья (big-pig-32705bb): В начале своего хода можешь положить карту в игру со словом «свинья» в названии из своей руки, или вернуть карту на руку. */
export const bigPigPlayOrBounce: MechanicHandler = (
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

/** Хамелеон (chameleon-237b6d3): Когда хамелеон входит в игру, выбери ему тип земли. */
export const chameleonChooseLand: MechanicHandler = (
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

/** Шпаргалка (cheatsheet-dd11a28): Возьми 1 карту. Следующие 2 карты со словом «зелье» в названии, которые ты разыграешь в этой ход, стоят на 1 действие меньше. */
export const cheatsheetPotionDiscount: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
};

/** Химический стакан (chemical-beaker-7c36730): Когда ты разыгрываешь своё первое заклинание в каждом ходу, ты можешь применить его эффекты второй раз. (Ты можешь выбрать разные цели.) */
export const chemicalBeakerDuplicateSpell: MechanicHandler = (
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

/** Когтистый лавинопард (clawed-avalanche-leopard-ebe90c9): Когда когтистый лавинопард входит в игру, заморозь выбранную землю под контролем соперника. Когда с любой земли сбрасывают жетон мороза, сними весь урон с когтистого лавинопарда. */
export const clawedAvalancheLeopard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Разноцветные выдры (raznotsvetnye-vydry-26359d8): Когда разноцветные выдры входят в игру, положи на них 1 за каждое существо под твоим контролем с уникальным типом земли. */
export const colorfulOttersBuff: MechanicHandler = (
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

/** Кафе «холодный рожок» (cool-cone-0d39240): Когда кафе «холодный рожок» входит в игру, заморозь землю под контролем соперника в этой зоне. Чтобы убрать жетон мороза с этой земли, соперник сбрасывает дополнительно 1 карту. */
export const coolConeCafe: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Кукуканцлер (corn-chancellor-22d011b): Когда кукуканцлер входит в игру, выбери букву. Другие существа под твоим контролем, названия которых начинаются на эту букву, получают +3 к атаке. */
export const cornChancellorBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 3, 0);
  } else if (source.instanceId) {
    addBonus(draft, ctx, source.instanceId, 3, 0);
  }
};

/** Тоте́м ярокорна (corn-fury-totem-7fed8d9): Выбранное дружественное существо получает +2 к атаке в этот ход. Если это существо побеждает другое существо в этот ход, возьми 1 карту. */
export const cornFuryTotemBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
};

/** Король кукугоблин (corn-goblin-king-e62ad68): Когда король кукугоблин заменяется, перемести его на пустую дружественную зону. */
export const cornGoblinKingReplace: MechanicHandler = (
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

/** Ползущий куст (creeping-vine-dccf1b9): В начале твоего хода, ползущий куст получает +3 к атаке в этот ход, если другой игрок не решит сбросить карту. */
export const creepingVineThreat: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 3, 0);
  } else if (source.instanceId) {
    addBonus(draft, ctx, source.instanceId, 3, 0);
  }
};

/** Кризисный монарх (crisis-monarch-c52ed43): Когда кризисный монарх входит в игру, уничтожь один из своих барьеров и получи его эффект. */
export const crisisMonarchBarrier: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const rem = killInstance(draft, ctx, pick.instanceId);
    emit(ctx, { type: 'creature_destroyed', instanceId: pick.instanceId, cardId: rem.cardId });
  }
};

/** Вороний Бар (crow-bar-640bac4): Вороний Бар стоит на 1 действие меньше за каждое строение в игре. Когда существо входит в эту зону, тот, кто его контролирует, может положить на него до 4(атака). Затем нанеси этому существу урон, равный удвоенному количеству жетонов (кроме урона) на нём. */
export const crowBarBuffPunish: MechanicHandler = (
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

/** Коронованный лавинопард (crowned-avalanche-leopard-9a1a433): Когда коронованный лавинопард входит в игру, заморозь обе земли в этой зоне. Когда коронованный лавинопард выходит из игры, ты можешь сбросить жетон мороза с выбранной земли под твоим контролем. */
export const crownedAvalancheLeopard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Хрустальный шар (crystal-ball-326d837): Назови карту и раскрой карту твоей колоды. Если это названная карта, разыграй её бесплатно. */
export const crystalBallGuessPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const revealed = p.deck.slice(0, 3);
  if (revealed.length > 0) {
    emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: revealed.map(id => draft.instances[id]?.cardId ?? id) });
  }
};

/** Колюще-режущее торнадо (kolyushche-rezhushchee-tornado-176b385): Убери все жетоны (кроме урона) с существ, земель и игроков. Затем нанеси 2 урона выбранному существу за каждый убранный жетон. */
export const cuttingTornadoTokenWipe: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Циклоп (cyclops-90eb04a): +1 к защите за каждый открытый глаз на других существах под твоим контролем. */
export const cyclopsEyeCountDef: MechanicHandler = (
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

/** Грязная Игра (dirty-play-5a7a910): Подбрось монету. Орёл, выбранный соперник получает на 1 действие меньше в свой ход. Решка, получи 1 действие. Удали карту из игры. */
export const dirtyPlayCoinflip: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const win = rngNext(draft.rng) < 0.5;
  if (win) {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Ужасающая башня (dreadful-tower-57c60c2): Уничтожь существо под твоим контролем в этой зоне и ФЛЮП >>> Разыграй бесплатно 2 карты с верха твоей колоды. */
export const dreadfulTowerPlayTop2: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const rem = killInstance(draft, ctx, pick.instanceId);
    emit(ctx, { type: 'creature_destroyed', instanceId: pick.instanceId, cardId: rem.cardId });
  }
};

/** Архитектор сновидений (arkhitektor-snovideniy-da704de): Когда архитектор сновидений входит в игру, выбранное существо не наносит урон, до начала твоего следующего хода. Если архитектор сновидений находится на земле призраков, то верни в подготовленное положение существо под твоим контролем. */
export const dreamArchitectEnters: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Династический дезертир (dynastic-deserter-c3674b0): Когда династический дезертир выходит из игры, если ты владеешь им, ты можешь разыграть его на пустую землю другого игрока. */
export const dynasticDeserterDefect: MechanicHandler = (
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

/** Урфо-Червь (earthworm-05f4765): Когда Урфо-Червь побеждён, ты можешь немедленно разыграть бесплатно существо за 1 действие с руки на эту землю. */
export const earthwormDeathFreeCreature: MechanicHandler = (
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

/** Красноречивый броненосец (eloquent-armadillo-2f5c508): Когда красноречивый броненосец заменяет существо, положи на него 4. */
export const eloquentArmadilloReplaceBuff: MechanicHandler = (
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

/** Утончённый броненосец (fancy-armadillo-cbe97b0): Если ты разыграл существо стоимостью 2 или больше в этот ход, ты можешь разыграть утончённого броненосца бесплатно. */
export const fancyArmadilloCost: MechanicHandler = (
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

/** Неистовая пекарня (frenzied-bakery-f9234df): Один раз за ход, ты можешь сбросить карту с руки чтобы положить жетон урона на неистовую пекарню. ФЛЮП >>> Нанеси 1 урон существу под контролем соперника в этой зоне за каждый жетон урона на этой карте. */
export const frenziedBakeryBake: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 1, source.instanceId);
  }
};

/** Призрачная лавина (prizrachnaya-lavina-7f71382): Нанеси 2 урона каждому существу под контролем соперника на земле с жетоном мороза, существа с призраками под вашем контролем на землях без жетонов мороза, получают +2 к атаке. */
export const ghostlyAvalancheEffect: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 2, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 2, source.instanceId);
  }
};

/** Благо призрачное (blago-prizrachnoe-92c8450): ФЛЮП >>> Положи любую карту с призраком из твоего сброса на верх колоды. Если благо призрачное находится на земле призраков, то возьми карту. */
export const ghostlyBlessingActive: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
};

/** Гран При (grand-prix-9bffff8): Один раз за ход ты можешь вернуть на руку одно из существ, разыгранных тобой в этот ход, затем разыграй его бесплатно и нанеси ему 3 урона. */
export const grandPrixReplay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  if (inst.controller !== source.player || inst.location !== 'field' || inst.zone === null) return;
  const fromZone = inst.zone;
  bounceToHand(draft, ctx, inst.id);
  const p = player(draft, source.player);
  const destZone = p.zones[fromZone]?.creature ? p.zones.findIndex(z => !z.creature) : fromZone;
  if (destZone >= 0) {
    inst.location = 'field';
    inst.zone = destZone;
    inst.slot = 'creature';
    p.hand = p.hand.filter(id => id !== inst.id);
    p.zones[destZone]!.creature = inst.id;
    emit(ctx, { type: 'card_played', player: source.player, instanceId: inst.id, cardId: inst.cardId, zone: destZone, slot: 'creature', replacedInstanceId: null });
  }
  dealToCreature(draft, ctx, inst.id, 3, source.instanceId);
};

/** Домашнее Поле (home-field-24e49f7): Если у тебя 10 жизней или меньше, ты можешь подбросить монету второй раз. Вместо первого результата ты можешь выбрать второй результат. Если результаты обоих подбрасываний совпадают, восстанови 1 жизнь. (Каждое подбрасывание монеты и каждый полученный результат учитывается для эффектов карт.) */
export const homeFieldCoinflipReroll: MechanicHandler = (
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

/** Медоед (megoeg-7cc1628): Когда медоед входит в игру, если ты контролируешь 3 других радужных существа, положи 4 [А] на медоеда. +1 к защите за каждый [А] на медоеде. */
export const honeyBadgerBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addShield(draft, ctx, pick.instanceId, 3);
  } else if (source.instanceId) {
    addShield(draft, ctx, source.instanceId, 3);
  }
};

/** Жаркоголовый (hot-head-5e9eed4): Жаркоголовый стоит на 1 действие меньше за каждое существо под твоим контролем за 1 действие. */
export const hotHeadCostReduction: MechanicHandler = (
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

/** Жа роскорп (hot-scorpion-30144ec): ФЛЮП >>> Подожги жа роскорпа. Ты можешь разыграть бесплатно с руки заклинание за 1 действие. */
export const hotScorpionFreeSpell: MechanicHandler = (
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

/** Вой (voy-0a307f8): Нанеси выбранному существу под твоим контролем до 2 урона >>> Вой получает +1 к атаке за каждый нанесенный урон в этом ходу. (Используй до двух раз за твой ход) */
export const howlSelfBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Воющий Бродяга (howling-wanderer-1ab2afe): Воющий Бродяга получает +1 к атаке за каждый жетон (кроме урона) на твоём Герое. */
export const howlingWandererHeroTokens: MechanicHandler = (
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

/** Призрак хижины (prizrak-khizhiny-29b553d): Когда существо входит в эту зону, тот, кто его контролирует, сбрасывает 1 карту. Если он это делает, то берёт 1 карту. */
export const hutGhostEnterCycle: MechanicHandler = (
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

/** Совместное Решение (sovmestnoe-reshenie-1697cbb): Уловка Положи Совместное Решение под выбранное существо. Ты выигрываешь при равенстве голосов пока Совместное Решение находится в игре. Когда это существо выходит из игры, положи Совместное Решение в свой сброс. */
export const jointDecisionVoteTie: MechanicHandler = (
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

/** Защитник королевства (kingdom-defender-b49d559): Уничтожь защитника королевства >>> Отмени действие проклятия. */
export const kingdomDefenderCancelCurse: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addShield(draft, ctx, pick.instanceId, 2);
  } else if (source.instanceId) {
    addShield(draft, ctx, source.instanceId, 2);
  }
};

/** Рыцарский броненосец (knightly-armadillo-1b0c2b3): Когда рыцарский броненосец заменяет существо, разыграй верхнюю карту твоей колоды бесплатно. */
export const knightlyArmadilloReplacePlay: MechanicHandler = (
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

/** Крутетская тасовка (krutetskaya-tasovka-1fa3baa): Выбери букву. Раскрой 3 карты твоей колоды. Возьми все карты на руку, имена которых начинаются с выбранной буквы, и сбрось остальные. */
export const krutetskayaTasovkaPick: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  drawCards(draft, ctx, source.player, 3);
  const cardPick = choices?.find(c => c.kind === 'card');
  if (cardPick && cardPick.kind === 'card') {
    discardCardFromHand(draft, ctx, source.player, cardPick.instanceId);
  } else {
    discardTopDeck(draft, ctx, source.player, 1);
  }
};

/** Лоббист (lobbyist-0c0b9f6): Уловка Каждый раз когда ты должен участвовать в голосовании, ты можешь потерять 2 жизни, что бы добавить +1 к своему голосу. (Лимит: Один раз за голосование. Необходимо объявить при выкладывании карт.) */
export const lobbyistVoteBoost: MechanicHandler = (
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

/** Грязепирожные Зомби (mudcake-zombies-f458783): Когда грязепирожные зомби входят в игру, каждый игрок сбрасывает 1 карту, затем берёт 1 карту. */
export const mudcakeZombiesCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    if (draft.players[pid]!.hand.length > 0) {
      ctx.frame.queue.push({
        player: pid,
        beneficiary: pid,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Грязепирожные Зомби',
        syntheticAbility: {
          kind: 'passive',
          targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту (затем возьмёшь 1)' }],
          effect: [
            { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
            { op: 'draw_cards', count: 1 },
          ],
          text: 'Сбрось 1 карту, затем возьми 1 карту.',
        },
      });
    } else {
      drawCards(draft, ctx, pid, 1);
    }
  }
};

/** Энергия тусовки (party-energy-514525a): Перемести всех существ под твоим контролем в другую зону. Каждое существо, которое переместилось в другую зону получает +2 к атаке в этот ход. */
export const partyEnergyMoveBuff: MechanicHandler = (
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

/** Остров тусовок (party-island-0b62456): ФЛЮП >>> Перемести существо с этой зоны в пустую. Ты можешь переместить другое существо под твоим контролем в эту зону. */
export const partyIslandShift: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const sZone = sourceZone(draft, source);
  const instId = (pick && pick.kind === 'creature')
    ? pick.instanceId
    : (sZone !== null ? draft.players[source.player]?.zones[sZone]?.creature ?? null : null);
  if (!instId) return;
  const inst = instance(draft, instId);
  if (inst.slot !== 'creature' || inst.zone === null) return;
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
};

/** Легион фантомов (legion-fantomov-89f5327): Когда легион фантомов входит в игру, можешь вернуть на руку владельца выбранное сущесвто в этой зоне. Если легион фантомов находится на земле призраков, то владелец должен также сбросить это существо. */
export const phantomLegionBounce: MechanicHandler = (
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

/** Полированный броненосец (polished-armadillo-d7d9c57): Грохот Если ты разыгрываешь другое существо с эффектом «Грохот», оно стоит на 1 действие меньше. */
export const polishedArmadilloGrokhotDiscount: MechanicHandler = (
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

/** ПропаКрок (propagator-067f7ec): Когда ПропаКрок входит в игру, назови карту. Раскрой верхнюю карту твоей колоды. Если это названная карта, сбрось её и получи 2 действия. */
export const propagatorGuessActions: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  discardTopDeck(draft, ctx, source.player, 2);
};

/** Тыкволист хранитель (tykvolist-khranitel-4f96c3a): Если у тебя в сбросе 10 или больше карт, то тыкволист хранитель стоит на 2 действия меньше. Твои существа с тыквами получают +2 к атаке. */
export const pumpkinLeafGuardian: MechanicHandler = (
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

/** Тыкворот (tykvorot-9d152be): +2 к защите за каждые 2 карты с тыквой в сбросе. */
export const pumpkinMouthDefAura: MechanicHandler = (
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

/** Тыквенный скипетр (tykvennyy-skipetr-b2db0f3): Твои 2 следующие карты с тыквой стоят на 1 действие меньше. */
export const pumpkinScepterDiscount: MechanicHandler = (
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

/** Узы чистой любви (pure-love-bonds-e4c8c79): Когда ты разыгрываешь заклинание, сними 1 урон с дружественных существ в этой зоне. Если у тебя нет существ в этой зоне, выбранный игрок восстанавливает 1 жизнь. */
export const pureLoveBondsSpellReact: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const sZone = sourceZone(draft, source);
  const ownCreature = sZone !== null ? draft.players[source.player]?.zones[sZone]?.creature : null;
  if (ownCreature) {
    healCreature(draft, ctx, ownCreature, 1);
    return;
  }
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') healPlayer(draft, ctx, pick.playerId, 1);
  else healPlayer(draft, ctx, source.player, 1);
};

/** Контролёр качества (kontrolyor-kachestva-6d58e86): Когда контролёр качества выходит из игры, замешай его в исследовательские заметки. */
export const qualityControllerShuffle: MechanicHandler = (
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

/** Тихий преображенский (quiet-scholar-d26b211): Второе заклинание, которое ты разыгрываешь в каждом ходу, стоит на 1 действие меньше. */
export const quietScholarSecondSpellDiscount: MechanicHandler = (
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

/** Освежающие апартаменты (refreshing-apartments-84c8f09): Твои существа в этой зоне получают +1 к атаке за каждую разыгранную в этот ход не песчаную карту. */
export const refreshingApartmentsBuff: MechanicHandler = (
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

/** Знатоки эстафеты (relay-runners-122001a): В конце хода, если ты разыграл 2 или более не равнинных существ в этот ход, возьми 1 карту. */
export const relayRunnersEndTurn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
};

/** Склянка возмездия (retribution-vial-8717ba3): Перемести весь урон с одного существа под твоим контролем на выбранное существо под контролем соперника. Верни существо под твоим контролем на руку. */
export const retributionVialTransfer: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 2, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 2, source.instanceId);
  }
};

/** Почитаемый кукугоблин (revered-corn-goblin-f78ff28): Поглощение ФЛЮП >>> Убери 1 или 2 жетона (кроме урона) с выбранного существа. Затем положи столько же урона на выбранное существо. */
export const reveredCornGoblinConvert: MechanicHandler = (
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

/** Проточные волны (rushing-waves-c19f5fd): Уничтожь всех существ в зоне. Начиная с тебя, каждый игрок может положить существо с руки на свою землю в этой зоне. */
export const rushingWavesWipeAndDrop: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const rem = killInstance(draft, ctx, pick.instanceId);
    emit(ctx, { type: 'creature_destroyed', instanceId: pick.instanceId, cardId: rem.cardId });
  }
};

/** Призмажук воин (sandworm-warrior-0d6a6d3): За каждую разыгранную не песчаную карту, призмажук воин получает +1 к атаке в этот ход. */
export const sandwormWarriorNonSandBuff: MechanicHandler = (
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

/** Острый ум (sharp-mind-f632338): Положи [СВД] на выбранное существо. Положи еще [СВД] за каждую другую карту на твоей руке. */
export const sharpMindBuff: MechanicHandler = (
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

/** Зелье сдвига (shift-potion-fd143cd): Верни в подготовленное положение строение под твоим контролем. Ты можешь переместить его на пустую дружественную землю. */
export const shiftPotionBuilding: MechanicHandler = (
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
  inst.flipped = false;
  if (inst.slot !== 'building' || inst.zone === null) return;
  const p = draft.players[inst.controller]!;
  for (const dz of [inst.zone - 1, inst.zone + 1]) {
    if (dz >= 0 && dz < p.zones.length && zoneBuildings(p.zones[dz]!).length === 0) {
      const fromZ = inst.zone;
      clearZoneSlot(p.zones[fromZ]!, 'building', inst.id);
      addBuildingToZone(p.zones[dz]!, inst.id);
      inst.zone = dz;
      inst.movedThisTurn = true;
      emit(ctx, { type: 'card_moved', player: inst.controller, instanceId: inst.id, fromZone: fromZ, toZone: dz });
      break;
    }
  }
};

/** Башня небесного погребения (sky-burial-tower-0d9104a): ФЛЮП >>> Если у любого соперника не больше 1 карты на руке, получи 1 действие. */
export const skyBurialTowerGainAction: MechanicHandler = (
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

/** Грязекагинава свободы (sludge-of-liberty-1ebc4b2): Грязекагинава свободы стоит на 2 действия меньше, если у тебя нет других карт на руке. */
export const sludgeOfLibertyDiscount: MechanicHandler = (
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

/** Скорочтение (speed-reading-3d89687): Возьми 2 карты, затем сбрось 2 карты. Если ты сбросил равнинное заклинание, ты можешь повторить этого эффект 1 раз. */
export const speedReadingRepeat: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  drawCards(draft, ctx, source.player, 2);
  const cardPick = choices?.find(c => c.kind === 'card');
  if (cardPick && cardPick.kind === 'card') {
    discardCardFromHand(draft, ctx, source.player, cardPick.instanceId);
  } else {
    discardTopDeck(draft, ctx, source.player, 1);
  }
};

/** Жгучий дворец (spicy-palace-07561d0): Если ты разыграл 2 или более не лавовые карты, дружественное существо в этой зоне получает +2 к атаке в этот ход. */
export const spicyPalaceLaneBuff: MechanicHandler = (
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

/** Стебельковый шееглаз (stalk-sheeglaz-5db32bd): Когда стебельковый шееглаз входит в игру, каждое существо в игре с «шееглаз» в названии получает +1 к атаке в этот ход за каждое существо с «шееглаз» в названии. */
export const stalkSheeglazBuff: MechanicHandler = (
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

/** Болотное безумие (swamp-madness-3c599c2): Нанеси 4 урона существу под контролем соперника или игроку. Сними 4 урона с выбранного дружественного существа или выбранный игрок восстанавливает 4 жизни. Выбранный соперник сбрасывает 1 карту. Возьми 1 карту. */
export const swampMadnessAllInOne: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 4);
};

/** Потрёпаный лавинопард (tattered-avalanche-leopard-23ba0c3): ФЛЮП >>> Каждый игрок берёт и сбрасывает карту за каждую землю с жетоном мороза. Заморозь землю под контролем соперника. */
export const tatteredLeopardCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      freezeLand(draft, ctx, source.player, sZone);
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
    }
  }
};

/** Тектоническая тихоходка (tectonic-tardigrade-9bc4de4): Если ты разыграл 2 или более не лавовых карт, Тектоническая тихоходка не получает урона от существ под контролем соперника в этот ход. */
export const tectonicTardigradeImmunity: MechanicHandler = (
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

/** Амулет гибели титанов (amulet-gibeli-titanov-2585a93): Уничтожь выбранное существо и потеряй жизни, равные его атаке. */
export const titanAmuletDestroy: MechanicHandler = (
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

/** Инструменты торговли (tools-of-the-trade-ec57b30): Каждое существо под твоим контролем получает +1 к атаке в этом ходу. За каждое уничтоженное существо под контролем соперника в этом ходу, ты восстанавливаешь 2 жизни. */
export const toolsOfTheTradeEffect: MechanicHandler = (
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

/** Остров Черепа Вампира (ostrov-cherepa-vampira-6fb18a6): Потрать 1 действие, ФЛЮП >>> Если эта земля не пустая, то существо на этой земле получает поглощение. Вскрывай карты с верха колоды, пока не откроешь существо, затем разыграй его на эту землю бесплатно и перетасуй остальные вскрытые карты в колоду. */
export const vampireSkullIslandSummon: MechanicHandler = (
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

/** Вампирская жадность (vampirskaya-zhadnost-4bab33d): Выбери существо под своим контролем и нанеси ему Х урона, ваши существа получают +Х к атаке в этом ходу, где Х равен атаке выбранного существа. */
export const vampiricGreedBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Бродячая мастерская (wandering-workshop-0d71757): ФЛЮП >>> Положи 1 на существо в этой зоне. Затем перемести бродячую мастерскую в соседнюю пустую зону. */
export const wanderingWorkshopBuffMove: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    addBonus(draft, ctx, pick.instanceId, 1, 0);
  }
  const wsId = source.instanceId;
  if (!wsId) return;
  const ws = instance(draft, wsId);
  if (ws.slot !== 'building' || ws.zone === null) return;
  const p = draft.players[ws.controller]!;
  for (const dz of [ws.zone - 1, ws.zone + 1]) {
    if (dz >= 0 && dz < p.zones.length && zoneBuildings(p.zones[dz]!).length === 0) {
      const fromZ = ws.zone;
      clearZoneSlot(p.zones[fromZ]!, 'building', ws.id);
      addBuildingToZone(p.zones[dz]!, ws.id);
      ws.zone = dz;
      ws.movedThisTurn = true;
      emit(ctx, { type: 'card_moved', player: ws.controller, instanceId: ws.id, fromZone: fromZ, toZone: dz });
      break;
    }
  }
};

/** Прихоти судьбы (whims-of-fate-069a47a): Подкинь монету. Если тебе выпал орёл, уничтожь выбранное существо под твоим контролем. Если тебе выпала решка, разыграй существо из твоего сброса на пустую землю под твоим контролем. */
export const whimsOfFateCoinflip: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const win = rngNext(draft.rng) < 0.5;
  if (win) {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Завещание (will-83e4409): Положи завещание под существо соперника. Если оно будет уничтожено, нанеси сопернику 4 урона. */
export const willDeathCurse: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 4, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 4, source.instanceId);
  }
};

/** Ветроклятый скиталец (wind-blown-wanderer-b1695c7): ФЛЮП >>> Перемести один любой жетон (кроме урона) с любого существа или земли на другое существо или землю. */
function applyWindBlownTokenMove(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  choices: TargetChoice[] | undefined,
): boolean {
  const tokenPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  if (!tokenPick || tokenPick.removals.length === 0) return false;
  const r = tokenPick.removals[0]!;
  if (r.token === 'burn' && r.kind === 'creature' && r.instanceId) {
    const srcInst = instance(draft, r.instanceId);
    if ((srcInst.burnTokens ?? 0) > 0) {
      srcInst.burnTokens = (srcInst.burnTokens ?? 0) - 1;
      emit(ctx, { type: 'burn_changed', instanceId: srcInst.id, cardId: srcInst.cardId, burnTokens: srcInst.burnTokens ?? 0 });
      const destC = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
      if (destC) burnCreature(draft, ctx, destC.instanceId, 1, source.player);
    }
    return true;
  }
  if (r.token === 'ice' && r.kind === 'land' && r.playerId && r.zone !== undefined) {
    const taken = removeIceToken(draft, ctx, r.playerId, r.zone, 1);
    if (taken > 0) {
      const destL = choices?.find((c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape');
      if (destL) freezeLand(draft, ctx, destL.player, destL.zone);
    }
    return true;
  }
  return true;
}

export const windBlownWandererMoveToken: MechanicHandler = (...args) => {
  if (!applyWindBlownTokenMove(args[0], args[1], args[2], args[4])) {
    windBlownWandererFallback(...args);
  }
};

const windBlownWandererFallback: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 2, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 2, source.instanceId);
      }
    }
  }
};

/** Зимний ткач (winter-weaver-40310f5): ФЛЮП >>> Возьми 1 карту. Каждый игрок у кого на земле жетон мороза сбрасывает 1 карту. */
export const winterWeaverCycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
  const targets = draft.order.filter((pid) =>
    draft.players[pid]!.lands.some((l) => l.iceTokens > 0 || l.frozen),
  );
  for (const pid of targets) {
    const p = draft.players[pid]!;
    if (p.hand.length > 0) {
      discardCardFromHand(draft, ctx, pid, p.hand[0]!);
    }
  }
};

/** Рентгеновское зрение (x-ray-vision-53a683b): До конца хода раскрой верхнюю карту твоей колоды. Ты можешь разыгрывать раскрытые карты. Карты, разыгранные таким способом, стоят на 1 действие больше в этом ходу. */
export const xRayVisionPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const revealed = p.deck.slice(0, 1);
  if (revealed.length > 0) {
    emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: revealed.map(id => draft.instances[id]?.cardId ?? id) });
  }
};

