import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../../damage';
import { drawCards } from '../../draw';
import { emit, instance, player } from '../../util';
import { alivePlayerIds, opponentsOf, opponentZoneFor, teamOf } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import { enqueueTrigger } from '../dispatch';
import { bumpCounter } from '../effects';
import {
  addBonus,
  burnCreature,
  discardCardFromHand,
  freezeLand,
  healCreature,
  healPlayer,
  removeIceToken,
  sourceZone,
} from '../primitives';


/** Лавиннорождённый (avalanche-born-fca9424): Когда лавиннорождённый входит в игру, заморозь все твои земли и земли выбранного соперника. */
export const avalancheBornFreeze: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const own = draft.players[source.player];
  if (own) {
    for (let z = 0; z < own.lands.length; z += 1) freezeLand(draft, ctx, source.player, z);
  }
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'player' }> => c.kind === 'player');
  const oppId = pick?.playerId ?? opponentsOf(draft, source.player)[0];
  const opp = oppId ? draft.players[oppId] : undefined;
  if (oppId && opp && !opp.eliminated) {
    for (let z = 0; z < opp.lands.length; z += 1) freezeLand(draft, ctx, oppId, z);
  }
};

/** Призрак Бигфута (prizrak-bigfuta-89617ab): ФЛЮП >>> Переверни лицевой стороной вверх выбранную перевёрнутую землю под твоим контролем, если ты перевернул землю призраков, возьми 1 карту. */
export const bigfootGhostUnflipLand: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params?: Record<string, unknown>,
  choices?: TargetChoice[],
): void => {
  const p = player(draft, source.player);
  const pick = choices?.[0];
  const targetZone = (pick && pick.kind === 'landscape' && pick.player === source.player)
    ? pick.zone
    : p.lands.findIndex((l) => l.flipped);
  if (targetZone >= 0 && targetZone < p.lands.length) {
    const land = p.lands[targetZone]!;
    if (land.flipped) {
      land.flipped = false;
      emit(ctx, { type: 'land_changed', player: source.player, zone: targetZone, change: 'unflipped' });
      enqueueTrigger(draft, ctx, 'on_flip', { player: source.player, zone: targetZone });
      if (land.type === 'lava') {
        drawCards(draft, ctx, source.player, 1);
      }
    }
  }
};

/** Слепой шееглаз (blind-see-eye-6692a64): Когда слепой шееглаз входит в игру, заморозь одну землю за каждое существо под твоим контролем с «шееглаз» в названии. */
export const blindSheeglazFreeze: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const count = p.zones.filter((z) => {
    if (!z.creature) return false;
    const card = ctx.catalog.getCard(draft.instances[z.creature]?.cardId ?? '');
    return Boolean(card && /шееглаз/i.test(card.name));
  }).length;
  for (let i = 0; i < count; i += 1) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Заморозь землю',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'landscape', filter: { frozen: false }, label: 'Выбери землю для заморозки' }],
        effect: { op: 'freeze_land', target: { kind: 'choice', index: 0 }, frozen: true },
        text: 'Заморозь выбранную землю.',
      },
    });
  }
};

/** Белоснежный шторм (blizzard-82f3e8e): Каждый игрок показывает свою руку и сбрасывает все карты за 1 действие. Затем каждый игрок берёт 2 карты. */
export const blizzardDiscardCost1: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
): void => {
  const alive = alivePlayerIds(draft);
  for (const pid of alive) {
    const p = player(draft, pid);
    emit(ctx, { type: 'hand_revealed', player: pid, cardIds: p.hand.map((id) => draft.instances[id]!.cardId) });
    for (const id of [...p.hand]) {
      const cost = ctx.catalog.getCard(draft.instances[id]!.cardId)?.cost ?? 0;
      if (cost === 1) discardCardFromHand(draft, ctx, pid, id);
    }
  }
  for (const pid of alive) {
    drawCards(draft, ctx, pid, 2);
  }
};

/** Развеяться! (razveyatsya-dd59c95): Заморозь 1 землю за каждое существо с призрак под вашим контролем. */
export const disperseFreezePerGhost: MechanicHandler = (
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

/** Хладная Тыква (khladnaya-tykva-6d49939): Выбранное существо получает +1 к атаке (либо +2, если оно находится на земле с жетоном мороза, если оно еще и с тыквой, то дополнительно получает +2 к атаке). */
export const frostPumpkinBuff: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetId = pick?.kind === 'creature' ? pick.instanceId : source.instanceId;
  if (!targetId) return;
  const inst = draft.instances[targetId];
  if (!inst || inst.zone === null) return;
  const land = draft.players[inst.controller]?.lands[inst.zone];
  let bonus = land && land.iceTokens > 0 ? 2 : 1;
  const card = ctx.catalog.getCard(inst.cardId);
  if (card && /тыкв/i.test(card.name)) bonus += 2;
  addBonus(draft, ctx, targetId, bonus, 0);
};

/** Покоренный Морозом (frostbitten-98c4682): Убери любое количество жетонов мороза со своих земель и героя, затем восстанови 2 жизни за каждый убранный жетон мороза таким способом. */
export const frostbittenTokenHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const p = player(draft, source.player);
  let removed = 0;
  const pick = choices?.find((c): c is Extract<TargetChoice, { kind: 'token_removal' }> => c.kind === 'token_removal');
  if (pick) {
    for (const r of pick.removals) {
      if (r.token !== 'ice') continue;
      if (r.kind === 'land' && r.playerId === source.player && r.zone !== undefined) {
        removed += removeIceToken(draft, ctx, source.player, r.zone, r.count);
      } else if (r.kind === 'player' && r.playerId === source.player) {
        const take = Math.min(p.heroIceTokens ?? 0, r.count);
        p.heroIceTokens = (p.heroIceTokens ?? 0) - take;
        removed += take;
      }
    }
  } else {
    for (let z = 0; z < p.lands.length; z++) {
      if (p.lands[z]!.iceTokens > 0) {
        removed += removeIceToken(draft, ctx, source.player, z, p.lands[z]!.iceTokens);
      }
    }
    if ((p.heroIceTokens ?? 0) > 0) {
      removed += p.heroIceTokens ?? 0;
      p.heroIceTokens = 0;
    }
  }
  if (removed > 0) {
    healPlayer(draft, ctx, source.player, removed * 2);
  }
};

/** Хладный лавинопард (frosty-avalanche-leopard-95aac72): Когда другой игрок сбрасывает карту из руки, ты можешь нанести 2 урона выбранному существу. */
export const frostyLeopardDiscardReact: MechanicHandler = (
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

/** Призрачный зайчик (prizrachnyy-zaychik-d6ae113): Уничтожь призрачного зайчика >>> Заморозь выбранную землю. Если призрачный зайчик был на земле призраков, то заморозь 3 выбранные земли. */
export const ghostBunnyFreeze: MechanicHandler = (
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

/** Ледниковый дрифт (glacier-drift-4f869ad): Перемести выбранное дружественное существо в пустую зону. Заморозь землю под конролем соперника в той зоне. */
export const glacierDriftMove: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const creaturePick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  const landPick = choices?.find(
    (c): c is Extract<TargetChoice, { kind: 'landscape' }> => c.kind === 'landscape' && c.player === source.player,
  );
  if (!creaturePick || !landPick) return;
  const inst = instance(draft, creaturePick.instanceId);
  const p = player(draft, source.player);
  if (inst.controller !== source.player || inst.location !== 'field' || inst.zone === null) return;
  if (p.zones[landPick.zone]!.creature) return;
  const fromZone = inst.zone;
  p.zones[fromZone]!.creature = null;
  inst.zone = landPick.zone;
  inst.movedThisTurn = true;
  p.zones[landPick.zone]!.creature = inst.id;
  emit(ctx, { type: 'card_moved', player: source.player, instanceId: inst.id, fromZone, toZone: landPick.zone });
  bumpCounter(draft, 'line_change', source.player);
  enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: inst.id, player: source.player, zone: landPick.zone });
  const opp = opponentZoneFor(draft, source.player, landPick.zone);
  if (opp) freezeLand(draft, ctx, opp.player, opp.zone);
};

/** Сердечное зелье (heart-potion-864f2af): Сними 5 урона с выбранного существа или выбранный игрок восстанавливает 5 жизней. Если на том существе нет урона или у того игрока полное здоровье, возьми 1 карту. */
export const heartPotionChoice: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick) return;
  if (pick.kind === 'creature') {
    const inst = draft.instances[pick.instanceId];
    if (!inst || inst.location !== 'field') return;
    healCreature(draft, ctx, pick.instanceId, 5);
    if (inst.damage === 0) drawCards(draft, ctx, source.player, 1);
  } else if (pick.kind === 'player') {
    const targetP = draft.players[pick.playerId];
    if (!targetP || targetP.eliminated) return;
    healPlayer(draft, ctx, pick.playerId, 5);
    const team = teamOf(draft, pick.playerId);
    const fullHp = team ? team.lives >= team.maxLives : targetP.lives >= ctx.config.startingLives;
    if (fullHp) drawCards(draft, ctx, source.player, 1);
  }
};

/** Холодно-горячо (hot-cold-08ac76c): Подожги всех существ на замороженных землях, затем заморозь каждую землю с горящим существом. */
export const hotColdSynergy: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const pid of draft.order) {
    const p = player(draft, pid);
    for (let z = 0; z < p.zones.length; z++) {
      const cid = p.zones[z]?.creature;
      if (cid && p.lands[z]?.frozen) {
        burnCreature(draft, ctx, cid, 1, source.player);
      }
    }
  }
  for (const pid of draft.order) {
    const p = player(draft, pid);
    for (let z = 0; z < p.zones.length; z++) {
      const cid = p.zones[z]?.creature;
      if (cid && (draft.instances[cid]?.burnTokens ?? 0) > 0) {
        freezeLand(draft, ctx, pid, z);
      }
    }
  }
};

/** Ледяная коробка (ice-box-0922877): Каждый раз, когда соперник сбрасывает карту чтобы сбросить жетон мороза, наноси ему 1 урон и ты восстанавливаешь 1 жизнь. */
export const iceBoxTax: MechanicHandler = (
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

/** Ледогенератор (ice-generator-7c2b098): Сбрось любой жетон с выбранной земли и ФЛЮП >>> Заморозь другую землю и возьми 1 карту. */
export const iceGeneratorActive: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const srcPick = choices?.[0];
  const dstPick = choices?.[1];
  if (!srcPick || srcPick.kind !== 'landscape' || !dstPick || dstPick.kind !== 'landscape') return;
  if (srcPick.player === dstPick.player && srcPick.zone === dstPick.zone) return;
  const removed = removeIceToken(draft, ctx, srcPick.player, srcPick.zone, 1);
  if (removed <= 0) return;
  freezeLand(draft, ctx, dstPick.player, dstPick.zone);
  drawCards(draft, ctx, source.player, 1);
};

/** Леденящий лавинопард (frosty-avalanche-leopard-d2feeef): Если леденящий лавинопард наносит урон сопернику, он сбрасывает заклинание или показывает руку, если у него таких нет. */
export const iceLeopardDamageSpellDiscard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const targetPid = payload?.targetPlayer;
  if (!targetPid) return;
  const opp = draft.players[targetPid];
  if (!opp || opp.eliminated) return;
  const spells = opp.hand.filter((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell');
  if (spells.length === 0) {
    emit(ctx, { type: 'hand_revealed', player: targetPid, cardIds: opp.hand.map((id) => draft.instances[id]!.cardId) });
  } else if (spells.length === 1) {
    discardCardFromHand(draft, ctx, targetPid, spells[0]!);
  } else {
    ctx.frame.queue.push({
      player: targetPid,
      beneficiary: targetPid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Сбрось заклинание',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', filter: { cardType: 'spell' }, label: 'Выбери заклинание для сброса' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Сбрось выбранное заклинание с руки.',
      },
    });
  }
};

/** Ледяное очищение (ice-purge-c0abb76): Возьми 2 карты. Ты можешь сбросить один жетон (кроме урона) с существа или земли. Если ты это сделаешь, соперник сбрасывает 1 карту. */
export const icePurgeRemoveToken: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
};

/** Ледзиратель (ice-warden-fc9277c): Существа под контролем соперника на любой земле с жетоном мороза получают двойной урон. */
export const iceWardenDoubleDamage: MechanicHandler = (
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

/** Кенгукошка (cangurocat-b503c57): Первый раз, когда кенгукошка наносит урон сопернику, положи на неё жетон атаки. */
export const kangaroocatFrostToken: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const key = `kangaroocat_first_hit:${source.instanceId}`;
  if (draft.abilityUses[key]) return;
  draft.abilityUses[key] = draft.turn;
  addBonus(draft, ctx, source.instanceId, 1, 0);
};

/** Леднериус (ice-king-b69f0ac): Стоимость Леднериуса уменьшается на 1 действие за каждую землю с жетоном мороза под контролем 2 выбранных игроков. В конце твоего хода потеряй 5 жизней или за каждую землю с жетоном мороза, в зависимости от того, какое значение больше. */
export const ledneriusIceTitan: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
  beneficiary: PlayerId,
): void => {
  // Passive query modifier handled in modifiers.ts (effectiveCardCost)
  void draft; void ctx; void source; void params; void choices; void payload; void beneficiary;
};

/** Леднериус (ice-king-b69f0ac): В конце твоего хода потеряй max(5, кол-во земель с жетоном мороза) жизней. */
export const ledneriusEndTurnDrain: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  let frozenLands = 0;
  for (const pid of alivePlayerIds(draft)) {
    for (const l of draft.players[pid]!.lands) {
      if ((l.iceTokens ?? 0) > 0) frozenLands += 1;
    }
  }
  const loss = Math.max(5, frozenLands);
  dealToPlayer(draft, ctx, source.player, loss, source.instanceId);
};

/** Песнь тыковки (pesn-tykovki-4ffad69): Заморозь по 1 выбранной земле каждого игрока, если ты заморозил землю с существом с тыквой, то возьми 2 карты. */
export const pumpkinSongFreeze: MechanicHandler = (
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

/** Шипастый Колосс (spiked-colossus-0f715aa): Стоимость Шипастого Колосса уменьшается на 1 действие за каждую землю с жетоном мороза под контролем выбранного игрока. В конце твоего хода уничтожь одно существо под твоим контролем. */
export const spikedColossusSacrifice: MechanicHandler = (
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

/** Скрытный лавинопард (stealthy-avalanche-leopard-d46a0fa): В конце твоего хода, если ты разыграл 2 не ледяные карты, ты можешь заморозить землю. */
export const stealthyLeopardFreeze: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const nonIce = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'ice').length;
  if (nonIce < 2) return;
  const pick = choices?.[0];
  if (pick?.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
    return;
  }
  for (const opp of opponentsOf(draft, source.player)) {
    const idx = draft.players[opp]!.lands.findIndex((l) => !l.frozen);
    if (idx >= 0) {
      freezeLand(draft, ctx, opp, idx);
      break;
    }
  }
};

/** Тонкий Лёд (thin-ice-5bf734c): Первый раз когда ты теряешь жизни в свой ход, ты можешь заморозить 1 незамороженную землю. */
export const thinIceReaction: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  if (!draft.activePlayers.includes(source.player) || payload?.player !== source.player || (payload?.amount ?? 0) >= 0) return;
  const key = `thin_ice:${source.player}`;
  if ((draft.turnCounters[key] ?? 0) > 0) return;
  draft.turnCounters[key] = 1;
  const pick = choices?.[0];
  if (pick?.kind === 'landscape') {
    freezeLand(draft, ctx, pick.player, pick.zone);
    return;
  }
  for (const pid of draft.order) {
    const idx = draft.players[pid]!.lands.findIndex((l) => !l.frozen);
    if (idx >= 0) {
      freezeLand(draft, ctx, pid, idx);
      break;
    }
  }
};

