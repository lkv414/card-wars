import type { Draft } from 'immer';
import { currentLives, dealToCreature, dealToPlayer, effectiveMaxLives } from '../../damage';
import { destroyInstanceWithTriggers, processDeaths } from '../../deaths';
import { drawCards, discardTopDeck } from '../../draw';
import { shuffle } from '../../rng';
import { computeEff } from '../../stats';
import { emit, instance, player, zoneBuildings } from '../../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import {
  addBonus,
  bounceToHand,
  healCreature,
  healPlayer,
  sourceZone,
} from '../primitives';

function countSheeglazInPlay(draft: MatchState, ctx: Pick<Ctx, 'catalog'>): number {
  let count = 0;
  for (const pid of alivePlayerIds(draft)) {
    const p = draft.players[pid]!;
    for (const z of p.zones) {
      if (!z.creature) continue;
      const name = ctx.catalog.getCard(draft.instances[z.creature]!.cardId)?.name ?? '';
      if (/шееглаз/i.test(name)) count += 1;
    }
  }
  return count;
}

/** Милостивый броненосец (gracious-armadillo-621b4ea): Грохот Когда существо под контролем соперника атакует, ты можешь выбрать его целью атаки милостивого броненосца. */
export const armadilloTauntAttacker: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.instanceId || !source.instanceId) return;
  const selfInst = draft.instances[source.instanceId];
  if (!selfInst || selfInst.location !== 'field') return;
  (draft.combatTargetOverride ??= {})[payload.instanceId] = { kind: 'creature', instanceId: source.instanceId };
};

/** Слепящий шееглаз (blinding-snake-eyes-721a918): Когда слепящий шееглаз входит в игру, нанеси 1 урон выбранному существу за каждое существо с «шееглаз» в названии. */
export const blindingSheeglazDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const count = countSheeglazInPlay(draft, ctx);
  if (count <= 0) return;
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, count, source.instanceId);
  }
};

/** Поглощение крови (pogloshchenie-krovi-7a775a3): Сними Х урона с выбранного существа и возьми Х карт, где Х стоимость выбранного существа. Удали эту карту из игры. */
export const bloodDrainCostHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 1);
};

/** Книга брани (book-of-swearing-11c1af0): Выбери букву. Нанеси 4 урона существам, имена которых не начинаются с выбранной буквы. */
export const bookOfSwearingDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option') return;
  const letter = opt.option.trim().toUpperCase();
  if (!letter) return;
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      if (!z.creature) continue;
      const name = (ctx.catalog.getCard(draft.instances[z.creature]!.cardId)?.name ?? '').trim();
      const first = (name[0] ?? '').toUpperCase();
      if (first !== letter) {
        dealToCreature(draft, ctx, z.creature, 4, source.instanceId);
      }
    }
  }
};

/** Батутный домик (bounce-house-742c381): Когда тебе наносят урон, вместо себя нанеси урон батутному домику. */
export const bounceHouseInterceptPlayerDamage: MechanicHandler = (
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

/** Маслотаран (butter-ram-4a50eb5): Поверни сколько угодно существ под твоим контролем. Нанеси 2 урона выбранному сопернику за каждое существо, повёрнутое таким образом. */
export const butterRamFloopDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPlayerId = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (!targetPlayerId) return;
  const hasReady = player(draft, source.player).zones.some((z) => z.creature && !draft.instances[z.creature]?.flipped);
  if (!hasReady) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Маслотаран',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'own_creature', filter: { ready: true }, label: 'Поверни существо (+2 урона сопернику)' }],
      mechanic: 'butter_ram_step',
      params: { targetPlayerId },
      text: 'Поверни существо под твоим контролем, чтобы нанести 2 урона выбранному сопернику.',
    },
  });
};

/** Шаг поворота одного существа для Маслотарана. */
export const butterRamStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const targetPlayerId = params?.targetPlayerId as PlayerId | undefined;
  const pick = choices?.[0];
  if (!targetPlayerId || !pick || pick.kind !== 'creature') return;
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.location !== 'field' || inst.controller !== source.player || inst.flipped) return;
  inst.flipped = true;
  emit(ctx, { type: 'floop_used', player: source.player, instanceId: inst.id, cardId: inst.cardId, paidActions: 0 });
  dealToPlayer(draft, ctx, targetPlayerId, 2, source.instanceId);
  const targetAlive = !draft.players[targetPlayerId]?.eliminated;
  const hasReady = player(draft, source.player).zones.some((z) => z.creature && !draft.instances[z.creature]?.flipped);
  if (targetAlive && hasReady) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Маслотаран',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'own_creature', filter: { ready: true }, label: 'Поверни ещё существо (+2 урона)' }],
        mechanic: 'butter_ram_step',
        params: { targetPlayerId },
        text: 'Поверни ещё одно существо под твоим контролем, чтобы нанести 2 урона.',
      },
    });
  }
};

/** Поля хаоса (polya-khaosa-b7f11ae): Выбери 2 существ с призрак под твоим контролем. Нанесите урон, равный сумме их атак. (Но не больше 8.) */
export const chaosFieldsGhostStrike: MechanicHandler = (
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

/** Зерно обновления (corn-renewal-d0683ee): Нанеси урон выбранному существу, равный количеству урона на одном из твоих существ. */
export const cornRenewalDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const ownPick = choices?.[0];
  const targetPick = choices?.[1];
  if (!ownPick || ownPick.kind !== 'creature' || !targetPick || targetPick.kind !== 'creature') return;
  const dmg = draft.instances[ownPick.instanceId]?.damage ?? 0;
  if (dmg > 0) dealToCreature(draft, ctx, targetPick.instanceId, dmg, source.instanceId);
};

/** Осадная кукузебра (corn-siegezebra-f53859b): Если ты разыграл 2 не кукурузные карты, урон осадной кукузебры удваивается в этот ход. */
export const cornSiegezebraDoubleDamage: MechanicHandler = (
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

/** Граф Дракула (graf-drakula-dd2208d): Когда граф Дракула наносит урон, нанеси его всем существам под контролем соперника, а также сними с него столько урона, сколько он нанес. */
export const countDraculaLifesteal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const dmg = (payload?.amount as number | undefined) ?? 0;
  if (dmg <= 0) return;
  if (source.instanceId) healCreature(draft, ctx, source.instanceId, dmg);
  else healPlayer(draft, ctx, source.player, dmg);
};

/** Кремократия (creamocracy-d657fa0): Выбери тип земель. Нанеси 2 урона каждому существу не на выбранном типе земли. */
export const creamocracyDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const opt = choices?.[0];
  if (!opt || opt.kind !== 'option') return;
  const landType = opt.option;
  for (const pid of alivePlayerIds(draft)) {
    const p = draft.players[pid]!;
    for (let z = 0; z < p.zones.length; z += 1) {
      const cid = p.zones[z]!.creature;
      if (!cid) continue;
      const land = p.lands[z];
      if (!land || land.flipped || land.type !== landType) {
        dealToCreature(draft, ctx, cid, 2, source.instanceId);
      }
    }
  }
};

/** Циклон (cyclone-70848e9): Нанеси 4 урона всем существам не за 1 действие. */
export const cycloneDamageNotCost1: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      const cid = z.creature;
      if (!cid) continue;
      const cost = ctx.catalog.getCard(draft.instances[cid]!.cardId)?.cost ?? 0;
      if (cost !== 1) dealToCreature(draft, ctx, cid, 4, source.instanceId);
    }
  }
};

/** Доминирование дельты (delta-dominance-e70a8f9): Нанеси урон выбранному существу, равный суммарной стоимости всех карт под твоим контролем. */
export const deltaDominanceDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const p = player(draft, source.player);
  let totalCost = 0;
  for (const z of p.zones) {
    if (z.creature) totalCost += ctx.catalog.getCard(draft.instances[z.creature]!.cardId)?.cost ?? 0;
    for (const bid of zoneBuildings(z)) {
      totalCost += ctx.catalog.getCard(draft.instances[bid]!.cardId)?.cost ?? 0;
    }
  }
  if (p.companion) {
    totalCost += ctx.catalog.getCard(draft.instances[p.companion]!.cardId)?.cost ?? 0;
  }
  if (totalCost > 0) dealToCreature(draft, ctx, pick.instanceId, totalCost, source.instanceId);
};

/** Демонические спирали (demonicheskie-spirali-617b132): Нанеси 6 урона выбранному существу. Если оно уничтожается этим способом, получи 1 действие. */
export const demonicSpiralsDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 6, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 6, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 6, source.instanceId);
      }
    }
  }
};

/** Док. Пироклоп (dr-cyclops-d120566): Каждый раз, когда ты разыгрываешь заклинание, ты восстанавливаешь 2 жизни. Если у тебя полное здоровье, нанеси 2 урона выбранному сопернику. */
export const drCyclopsSpellHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  healPlayer(draft, ctx, source.player, 2);
  if (currentLives(draft, source.player) >= effectiveMaxLives(draft, ctx, source.player)) {
    const pick = choices?.[0];
    const oppId = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
    if (oppId) dealToPlayer(draft, ctx, oppId, 2, source.instanceId);
  }
};

/** Извергающийся колосс (erupting-colossus-1e53408): Если у тебя не больше 1 карты на руке, удвой весь урон наносимый всем существам от любого источника. */
export const eruptingColossusDoubleDamage: MechanicHandler = (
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

/** Поглощение эфира (ether-drain-981660f): Нанеси 3 урона существу и ты восстанавливаешь 3 жизни. Повтори этот эффект за каждого игрока с не больше 1 картой на руке. */
export const etherDrainDamageHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const lowHand = alivePlayerIds(draft).filter((pid) => draft.players[pid]!.hand.length <= 1).length;
  const reps = 1 + lowHand;
  for (let i = 0; i < reps; i += 1) {
    if (pick && pick.kind === 'creature' && draft.instances[pick.instanceId]?.location === 'field') {
      dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
    }
    healPlayer(draft, ctx, source.player, 3);
  }
};

/** Огнеминго огнеклюв (flaming-flamingo-f5438d2): Когда огнеминго огнеклюв атакует, если существо под контролем соперника в этой зоне горит, он наносит урон выбранному сопернику вместо существа под контролем соперника. */
export const flamingBeakFaceStrike: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!source.instanceId) return;
  const defId = payload?.targetInstanceId;
  if (!defId || (draft.instances[defId]?.burnTokens ?? 0) <= 0) return;
  const pick = choices?.[0];
  const oppId = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (oppId) {
    (draft.combatTargetOverride ??= {})[source.instanceId] = { kind: 'player', playerId: oppId };
  }
};

/** Фонтан стойкости (fountain-of-fortitude-e4fcebf): Пока эта карта находится в игре, твоё максимальное здоровье увеличивается на 5. */
export const fountainOfFortitudeMaxHp: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled via effectiveMaxLives in damage.ts
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Гейзерная пушка (geyser-cannon-c5841fb): Если у тебя на руке не больше 1 карты, удвой атаку у дружественных существ в этой зоне. */
export const geyserCannonDoubleAttack: MechanicHandler = (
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

/** Травяные ракеты (grass-rockets-989c786): Когда дружественные существа наносят урон в этом ходу, сними с них урон, равный нанесённому урону. */
export const grassRocketsLifesteal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const srcId = payload?.instanceId;
  const dmg = payload?.amount ?? 0;
  if (srcId && dmg > 0 && draft.instances[srcId]?.location === 'field') {
    healCreature(draft, ctx, srcId, dmg);
  }
};

/** Хампир, Ночная Свинья (hampyre-night-pig-be42487): Когда Хампир атакует, ты восстанавливаешь жизни, равные его атаке. */
export const hampyreLifestealOnAttack: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  let dmg = payload?.amount as number | undefined;
  if (dmg === undefined && source.instanceId) {
    dmg = computeEff(draft, ctx, source.instanceId).attack;
  }
  healPlayer(draft, ctx, source.player, dmg ?? 2);
};

/** Тепловой удар (heat-stroke-4753949): Начиная с тебя, каждый игрок выбирает существо, которое ещё не выбирали в этот раз, и наносит ему 4 урона. */
export const heatStrokeEachPlayerPicks: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  if (rotated.length === 0) return;
  const hasAnyCreature = alive.some((pid) => draft.players[pid]!.zones.some((z) => Boolean(z.creature)));
  if (!hasAnyCreature) return;
  const first = rotated[0]!;
  ctx.frame.queue.push({
    player: first,
    beneficiary: first,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Тепловой удар',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'any_creature', filter: { excludeIds: [] }, label: 'Выбери существо для 4 урона' }],
      mechanic: 'heat_stroke_step',
      params: { remainingPlayers: rotated.slice(1), excludedIds: [] },
      text: 'Выбери существо, которое ещё не выбирали, и нанеси ему 4 урона.',
    },
  });
};

/** Шаг выбора одного существа для Теплового удара. */
export const heatStrokeStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const prevExcluded = Array.isArray(params?.excludedIds) ? (params.excludedIds as string[]) : [];
  const nextExcluded = [...prevExcluded];
  if (pick && pick.kind === 'creature') {
    nextExcluded.push(pick.instanceId);
    dealToCreature(draft, ctx, pick.instanceId, 4, source.instanceId);
  }
  const remaining = Array.isArray(params?.remainingPlayers)
    ? (params.remainingPlayers as PlayerId[]).filter((pid) => !draft.players[pid]?.eliminated)
    : [];
  if (remaining.length === 0) return;
  const hasUnexcluded = alivePlayerIds(draft).some((pid) =>
    draft.players[pid]!.zones.some((z) => z.creature && !nextExcluded.includes(z.creature)),
  );
  if (!hasUnexcluded) return;
  const nextPid = remaining[0]!;
  ctx.frame.queue.push({
    player: nextPid,
    beneficiary: nextPid,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Тепловой удар',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'any_creature', filter: { excludeIds: nextExcluded }, label: 'Выбери существо для 4 урона' }],
      mechanic: 'heat_stroke_step',
      params: { remainingPlayers: remaining.slice(1), excludedIds: nextExcluded },
      text: 'Выбери существо, которое ещё не выбирали, и нанеси ему 4 урона.',
    },
  });
};

/** Адская лопата (hell-shovel-f89cf2a): Нанеси 1 урон выбранному существу за каждое заклинание в твоём сбросе. */
export const hellShovelSpellsDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const spells = player(draft, source.player).discard.filter(
    (id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell',
  ).length;
  if (spells > 0) dealToCreature(draft, ctx, pick.instanceId, spells, source.instanceId);
};

/** Холмистый шееглаз (hilly-snakee-eye-903992d): Когда холмистый шееглаз входит в игру, сними 1 урон с каждого дружественного существа за каждое существо в игре с «шееглаз» в названии. */
export const hillySheeglazHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sheeglazCount = countSheeglazInPlay(draft, ctx);
  if (sheeglazCount <= 0) return;
  for (const z of player(draft, source.player).zones) {
    if (z.creature) healCreature(draft, ctx, z.creature, sheeglazCount);
  }
};

/** Голографический кролик (holographic-bunny-afeeb7f): Голографический кролик может находиться на одной земле с другим существом. Когда другое существо на этой земле получает урон, вместо этого нанеси урон голографическому кролику. */
export const holographicBunnyDamageIntercept: MechanicHandler = (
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

/** Священная коса (holy-scythe-80e28ad): Уничтожь выбранное существо. Его владелец восстанавливает 5 жизней. */
export const holyScytheDestroyHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.location !== 'field') return;
  const ownerId = inst.owner ?? inst.controller;
  destroyInstanceWithTriggers(draft, ctx, pick.instanceId);
  healPlayer(draft, ctx, ownerId, 5);
};

/** Враждебный кукугоблин (hostile-corn-goblin-16c770c): Поглощение Когда ты заменяешь враждебного кукугоблина, существо, которое его заменяет, сначала наносит урон, равный своей атаке, существу под контролем соперника в этой зоне. */
export const hostileCornGoblinStrike: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.replacedByInstanceId || payload.zone === null || payload.zone === undefined) return;
  const repInst = draft.instances[payload.replacedByInstanceId];
  if (!repInst || repInst.location !== 'field') return;
  const atk = Math.max(0, computeEff(draft, ctx, repInst.id).attack);
  if (atk <= 0) return;
  const opp = opponentZoneFor(draft, source.player, payload.zone);
  const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
  if (oppC) dealToCreature(draft, ctx, oppC, atk, repInst.id);
};

/** Жаркие спирали (hot-spirals-3f88e98): Нанеси 3 урона выбранному существу. Если существо уничтожается этим способом, получи 1 действие. */
export const hotSpiralsDamageAction: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
  processDeaths(draft, ctx);
  if (draft.instances[pick.instanceId]?.location !== 'field') {
    const p = player(draft, source.player);
    p.actions += 1;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  }
};

/** Сочная молния (juicy-lightning-d678fb9): Сними 2 урона с каждого существа под твоим контролем. Если в твоём сбросе 3 или более заклинаний, положи ⚔ на каждое существо под твоим контролем. */
export const juicyLightningHealBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  for (const z of p.zones) {
    if (z.creature) healCreature(draft, ctx, z.creature, 2);
  }
  const spells = p.discard.filter((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell').length;
  if (spells >= 3) {
    for (const z of p.zones) {
      if (z.creature) addBonus(draft, ctx, z.creature, 1, 0);
    }
  }
};

/** Живая пустыня (living-sands-2e377a6): Ты не можешь играть существ. Когда существо противника атакует твоё существо, ты можешь выбрать живую пустыню. */
export const livingSandsTauntAndRestrict: MechanicHandler = (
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

/** Плавленый шееглаз (melted-snake-eye-ce39161): Когда плавленный шееглаз входит в игру, положи 1 на каждое существо с «шееглаз» в названии. */
export const meltedSheeglazDamageBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
): void => {
  for (const pid of alivePlayerIds(draft)) {
    for (const z of draft.players[pid]!.zones) {
      if (!z.creature) continue;
      const name = ctx.catalog.getCard(draft.instances[z.creature]!.cardId)?.name ?? '';
      if (/шееглаз/i.test(name)) addBonus(draft, ctx, z.creature, 1, 0);
    }
  }
};

/** Мистический заклинатель (mystical-spellcaster-0f6e099): В конце твоего хода, если ты разыграл 2 или более не равнинных карт в этом ходу, сними 2 урона с выбранного существа в соседней зоне. */
export const mysticalSpellcasterHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  if ((draft.turnCounters[`card_played_non_blue:${source.player}`] ?? 0) < 2) return;
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    healCreature(draft, ctx, pick.instanceId, 2);
    return;
  }
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = player(draft, source.player);
  for (const adj of [sZone - 1, sZone + 1]) {
    if (adj < 0 || adj >= p.zones.length) continue;
    const cId = p.zones[adj]?.creature;
    if (cId && instance(draft, cId).damage > 0) {
      healCreature(draft, ctx, cId, 2);
      return;
    }
  }
};

/** Защитница Нат (nat-guard-e6fefb0): Первый раз за каждую фазу атаки, когда ты должен потерять жизни, уменьши количество теряемых жизней вдвое (округляя вниз). */
export const natGuardHalveCombatDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled in damage.ts
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Благородный броненосец (noble-armadillo-5645c99): Грохот Когда существо под контролем соперника атакует, ты можешь выбрать его целью атаки благородного броненосца. */
export const nobleArmadilloTaunt: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.instanceId || !source.instanceId) return;
  const selfInst = draft.instances[source.instanceId];
  if (!selfInst || selfInst.location !== 'field') return;
  (draft.combatTargetOverride ??= {})[payload.instanceId] = { kind: 'creature', instanceId: source.instanceId };
};

/** Защитник оазиса (oasis-defender-4d62fc4): Когда ты разыграл не песчаную карту, нанеси 1 урон каждому существу под контролем соперника. */
export const oasisDefenderNonSandDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!payload?.cardId) return;
  if (ctx.catalog.getCard(payload.cardId)?.landType === 'sand') return;
  for (const opp of opponentsOf(draft, source.player)) {
    for (const z of draft.players[opp]!.zones) {
      if (z.creature) dealToCreature(draft, ctx, z.creature, 1, source.instanceId);
    }
  }
};

/** Утконос (platypus-3921ee9): +1 к атаке за каждую карту стоимостью 0 в твоём сбросе. */
export const platypusAttackAura: MechanicHandler = (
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

/** Тыквубийца (tykvubiytsa-87b40da): ФЛЮП >>> нанеси 1 урона выбранному существу. Сделай это по разу за каждую карту с Тыквой в игре. */
export const pumpkinKillerDamage: MechanicHandler = (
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

/** Ударное зелье (punch-potion-2ca55e0): Нанеси 3 урона выбранному существу или игроку. */
export const punchPotionDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick) return;
  if (pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
  } else if (pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 3, source.instanceId);
  }
};

/** Освежающая волна (refreshing-wave-7a4aefe): Нанеси 1 урон каждому существу под контролем соперника за каждый жетон (кроме урона) на том существе. Освежающая волна наносит двойной урон существам на замороженных землях. */
export const refreshingWaveDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const oppId of opponentsOf(draft, source.player)) {
    const opp = draft.players[oppId]!;
    for (let z = 0; z < opp.zones.length; z += 1) {
      const cid = opp.zones[z]!.creature;
      if (!cid) continue;
      const inst = draft.instances[cid]!;
      const tokens =
        (inst.burnTokens ?? 0) +
        Math.max(0, inst.shield) +
        Math.max(0, inst.bonusAttack) +
        Math.max(0, inst.bonusDefense);
      if (tokens <= 0) continue;
      const land = opp.lands[z]!;
      const mult = land.frozen || (land.iceTokens ?? 0) > 0 ? 2 : 1;
      dealToCreature(draft, ctx, cid, tokens * mult, source.instanceId);
    }
  }
};

/** Счастьевар (schastevar-b44b435): Когда счастьевар входит в игру, найди карту в твоей колоде с «зелье» в названии. Разыграй её бесплатно и перемешай колоду. */
export const schastevarSearchPotion: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const matches = p.deck.filter((id) => /зелье/i.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? ''));
  if (matches.length === 0) {
    p.deck = shuffle(draft.rng, p.deck);
    return;
  }
  if (matches.length === 1) {
    const matchId = matches[0]!;
    const idx = p.deck.indexOf(matchId);
    if (idx >= 0) p.deck.splice(idx, 1);
    const inst = instance(draft, matchId);
    inst.location = 'hand';
    p.hand.push(matchId);
    draft.armedFreePlays.push({ player: source.player, instanceId: matchId, expiresTurn: draft.turn });
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    p.deck = shuffle(draft.rng, p.deck);
    return;
  }
  draft.revealed[source.player] = matches;
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: matches.map((id) => draft.instances[id]!.cardId) });
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Счастьевар',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'revealed_card', label: 'Выбери зелье из колоды' }],
      mechanic: 'schastevar_pick_potion',
      text: 'Возьми выбранное зелье в руку; оно разыгрывается бесплатно в этот ход.',
    },
  });
};

/** Выбор зелья из раскрытого списка Счастьевара. */
export const schastevarPickPotion: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const window = draft.revealed[source.player] ?? [];
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  const p = player(draft, source.player);
  if (pick && window.includes(pick.instanceId)) {
    const idx = p.deck.indexOf(pick.instanceId);
    if (idx >= 0) p.deck.splice(idx, 1);
    const inst = instance(draft, pick.instanceId);
    inst.location = 'hand';
    p.hand.push(pick.instanceId);
    draft.armedFreePlays.push({ player: source.player, instanceId: pick.instanceId, expiresTurn: draft.turn });
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  }
  delete draft.revealed[source.player];
  p.deck = shuffle(draft.rng, p.deck);
};

/** Сожжение (scorch-f932702): Нанеси 2 урона выбранному существу. Если у тебя на руке не больше 1 карты, нанеси 5 урона вместо этого. */
export const scorchConditionalDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const dmg = player(draft, source.player).hand.length <= 1 ? 5 : 2;
  dealToCreature(draft, ctx, pick.instanceId, dmg, source.instanceId);
};

/** Заклинательный шторм (spell-storm-d1e0bf7): Нанеси 2 урона всем существам под контролем соперника. Сбрось 3 верхние карты твоей колоды. За каждое заклинание, сброшенное таким образом, получи 1 действие. */
export const spellStormDamageAndActions: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const oppId of opponentsOf(draft, source.player)) {
    for (const z of draft.players[oppId]!.zones) {
      if (z.creature) dealToCreature(draft, ctx, z.creature, 2, source.instanceId);
    }
  }
  const p = player(draft, source.player);
  const top3 = p.deck.slice(0, 3);
  discardTopDeck(draft, ctx, source.player, 3);
  const spells = top3.filter((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell').length;
  if (spells > 0) {
    p.actions += spells;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  }
};

/** Болотный шееглаз (swamp-sheeglaz-d251d27): Когда болотный шееглаз входит в игру, нанеси 1 урон выбранному сопернику и ты восстанавливаешь 1 жизнь за каждое существо в игре со словом «шееглаз» в названии. */
export const swampSheeglazDamageHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const count = countSheeglazInPlay(draft, ctx);
  if (count <= 0) return;
  const pick = choices?.[0];
  const oppId = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (oppId) dealToPlayer(draft, ctx, oppId, count, source.instanceId);
  healPlayer(draft, ctx, source.player, count);
};

/** Сладкое мясное изобилие (sweet-meat-overload-c9fd445): Выбранный игрок восстанавливает 1 жизнь за каждую карту, которую удалили из игры. */
export const sweetMeatHealRemoved: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'player') return;
  const removed = Object.values(draft.instances).filter((i) => i.location === 'removed').length;
  if (removed > 0) healPlayer(draft, ctx, pick.playerId, removed);
};

/** Водопад мечей (sword-fall-aa91aee): Нанеси каждому существу под контролем соперника урон, равный его атаке. */
export const swordFallDamageByAtk: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const oppId of opponentsOf(draft, source.player)) {
    for (const z of draft.players[oppId]!.zones) {
      if (!z.creature) continue;
      const atk = Math.max(0, computeEff(draft, ctx, z.creature).attack);
      if (atk > 0) dealToCreature(draft, ctx, z.creature, atk, source.instanceId);
    }
  }
};

/** Горн мечей (sword-horn-39ea435): Положи 1 урон на выбранное существо. Повтори это за каждые 2 заклинания в твоём сбросе. */
export const swordHornRepeatDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const spells = player(draft, source.player).discard.filter(
    (id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell',
  ).length;
  const reps = 1 + Math.floor(spells / 2);
  for (let i = 0; i < reps; i += 1) {
    if (draft.instances[pick.instanceId]?.location !== 'field') break;
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  }
};

/** Принцесса вампирша (printsessa-vampirsha-8a55919): Поглощение Когда принцесса вампирша входит в игру, сними все жетоны урона с соседнего существа. */
export const vampirePrincessFullHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const dmg = instance(draft, pick.instanceId).damage;
    if (dmg > 0) healCreature(draft, ctx, pick.instanceId, dmg);
    return;
  }
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const p = player(draft, source.player);
  for (const adj of [sZone - 1, sZone + 1]) {
    if (adj < 0 || adj >= p.zones.length) continue;
    const cId = p.zones[adj]?.creature;
    if (cId) {
      const dmg = instance(draft, cId).damage;
      if (dmg > 0) healCreature(draft, ctx, cId, dmg);
    }
  }
};

/** Вышка чароплёта (wizard-tower-a30e859): Когда ты разыгрываешь заклинание, нанеси 1 урон каждому существу под контролем соперника в этой зоне. Если в этой зоне нет существ под контролем соперника, нанеси 1 урон выбранному игроку вместо этого. */
export const wizardTowerSpellDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const sZone = sourceZone(draft, source);
  if (sZone === null) return;
  const opp = opponentZoneFor(draft, source.player, sZone);
  const oppC = opp ? draft.players[opp.player]?.zones[opp.zone]?.creature : null;
  if (oppC) {
    dealToCreature(draft, ctx, oppC, 1, source.instanceId);
    return;
  }
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Вышка чароплёта',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'any_player', label: 'Выбери игрока для 1 урона' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 1 },
      text: 'Нанеси 1 урон выбранному игроку.',
    },
  });
};

/** Грязекатана угнетатель (mudana-oppressor-d23663c): +2 к атаке за каждого игрока с не более 1 картой на руке. */
export const mudanaOppressorLowHandAura: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled at point of use in modifiers.ts
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Песчаный вампир (peschanyy-vampir-db7bfcd): в начале хода вернуть на руку -> 2 урона всем существам соперника, вылечиться на нанесённый урон. */
export const sandVampireBounceDrain: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const srcInst = draft.instances[source.instanceId];
  if (!srcInst || srcInst.location !== 'field') return;
  bounceToHand(draft, ctx, source.instanceId);
  let totalDealt = 0;
  for (const opp of opponentsOf(draft, source.player)) {
    for (const z of draft.players[opp]!.zones) {
      if (!z.creature) continue;
      const target = draft.instances[z.creature];
      if (!target || target.location !== 'field') continue;
      const before = target.damage;
      dealToCreature(draft, ctx, z.creature, 2, source.instanceId);
      const after = draft.instances[z.creature]?.damage ?? before;
      if (after > before) totalDealt += after - before;
    }
  }
  if (totalDealt > 0) {
    healPlayer(draft, ctx, source.player, totalDealt);
  }
};

/** Галантный броненосец (dapper-armadillo-87ab3cd): снять 3 урона с другого существа; если урон ещё остался, взять 1 карту. */
export const dapperArmadilloHealDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature' || pick.instanceId === source.instanceId) return;
  const target = draft.instances[pick.instanceId];
  if (!target || target.location !== 'field') return;
  healCreature(draft, ctx, pick.instanceId, 3);
  if ((draft.instances[pick.instanceId]?.damage ?? 0) > 0) {
    drawCards(draft, ctx, source.player, 1);
  }
};
