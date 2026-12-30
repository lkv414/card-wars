import type { Draft } from 'immer';
import { dealToCreature } from '../../damage';
import { processDeaths } from '../../deaths';
import { drawCards, discardTopDeck } from '../../draw';
import { rngInt, shuffle } from '../../rng';
import { computeEff } from '../../stats';
import { emit, instance, player } from '../../util';
import { alivePlayerIds, opponentsOf } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import { enqueueTrigger } from '../dispatch';
import { bumpCounter, noteDiscard } from '../effects';
import {
  addBonus,
  banishInstance,
  discardCardFromHand,
  healCreature,
  healPlayer,
} from '../primitives';

/** Всевидящий глаз (all-seeing-eye-630eb97): Раскрой 5 карт твоей колоды. Положи в руку по одной карте каждого типа земли и сбрось остальные. */
export const allSeeingEyeReveal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const takenLandTypes = new Set<string>();
  for (let i = 0; i < 5 && p.deck.length > 0; i++) {
    const id = p.deck.shift()!;
    const inst = instance(draft, id);
    const card = ctx.catalog.getCard(inst.cardId);
    if (card && !takenLandTypes.has(card.landType)) {
      takenLandTypes.add(card.landType);
      inst.location = 'hand';
      p.hand.push(id);
      emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    } else {
      inst.location = 'discard';
      p.discard.push(id);
      emit(ctx, { type: 'card_discarded', player: source.player, instanceId: id, cardId: inst.cardId, from: 'deck' });
      noteDiscard(draft, ctx, source.player, { instanceId: id, cardId: inst.cardId, from: 'deck' });
    }
  }
};

/** Битрот (beetroot-73a5c39): Битрот получает +1 к атаке за каждую карту на твоей руке. Когда битрот побеждает существо, возьми 1 карту. */
export const beetrootAttackAndDraw: MechanicHandler = (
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

/** Кувшин кровопролития (bloodshed-pitcher-6777846): Когда кувшин кровопролития входит в игру, сбрось 3 верхние карты твоей колоды. За каждое заклинание, сброшенное таким образом, нанеси 2 урона выбранному существу. */
export const bloodshedPitcherMillDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params?: Record<string, unknown>,
  choices?: TargetChoice[],
): void => {
  const p = player(draft, source.player);
  const toMill = Math.min(3, p.deck.length);
  let spellCount = 0;
  for (let i = 0; i < toMill; i++) {
    const instId = p.deck.shift()!;
    p.discard.push(instId);
    const inst = instance(draft, instId);
    inst.location = 'discard';
    const card = ctx.catalog.getCard(inst.cardId);
    if (card?.type === 'spell') spellCount++;
    emit(ctx, { type: 'card_discarded', player: source.player, instanceId: instId, cardId: inst.cardId, from: 'deck' });
  }
  if (spellCount > 0) {
    const pick = choices?.[0];
    if (pick && pick.kind === 'creature') {
      dealToCreature(draft, ctx, pick.instanceId, spellCount * 2, source.instanceId);
    }
  }
};

/** Блестящее открытие (brilliant-discovery-06a87a9): Возьми 2 карты. Ты можешь замешать до 2 заклинаний из твоего сброса в колоду. */
export const brilliantDiscoveryDrawRecycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
  const p = player(draft, source.player);
  const hasSpell = p.discard.some((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell');
  if (!hasSpell) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Блестящее открытие',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'own_discard_card', filter: { cardType: 'spell' }, label: 'Замешать заклинание из сброса в колоду' }],
      mechanic: 'shuffle_discard_to_deck_step',
      params: { remaining: 2 },
      text: 'Замешай выбранное заклинание из сброса в колоду.',
    },
  });
};

/** Шаг замешивания заклинания из сброса обратно в колоду. */
export const shuffleDiscardToDeckStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const p = player(draft, source.player);
  const idx = p.discard.indexOf(pick.instanceId);
  if (idx < 0) return;
  p.discard.splice(idx, 1);
  const inst = instance(draft, pick.instanceId);
  inst.location = 'deck';
  p.deck.push(pick.instanceId);
  p.deck = shuffle(draft.rng, p.deck);
  const remaining = typeof params?.remaining === 'number' ? params.remaining : 1;
  if (remaining > 1) {
    const hasSpell = p.discard.some((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell');
    if (hasSpell) {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Блестящее открытие',
        syntheticAbility: {
          kind: 'passive',
          optional: true,
          targets: [{ kind: 'own_discard_card', filter: { cardType: 'spell' }, label: 'Замешать ещё заклинание в колоду' }],
          mechanic: 'shuffle_discard_to_deck_step',
          params: { remaining: remaining - 1 },
          text: 'Замешай ещё одно заклинание из сброса в колоду.',
        },
      });
    }
  }
};

/** Накаченное зелье (buffed-potion-5e087ac): Сними 2 урона с выбранного существа и положи на него 2 ⚔. Если атака этого существа 5 или больше, возьми 1 карту. */
export const buffedPotionHealAndDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  healCreature(draft, ctx, pick.instanceId, 2);
  addBonus(draft, ctx, pick.instanceId, 2, 0);
  if (computeEff(draft, ctx, pick.instanceId).attack >= 5) {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Изваяние быка (izvayanie-byka-e984cf0): Положи ⚔ на выбранное существо. Если на существе 2 или более ⚔, ты можешь взять 1 карту. */
export const bullStatueBuffDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  addBonus(draft, ctx, pick.instanceId, 1, 0);
  if ((draft.instances[pick.instanceId]?.bonusAttack ?? 0) >= 2) {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Временной Дрейк (chronos-drain-dc44bd2): Когда Временной Дрейк входит в игру, раскрой 5 карт с верха колоды выбранного игрока. Сбрось всех раскрытых существ, затем остальные карты положи обратно в любом порядке. Положи Временному Дрейку ⚔ за каждое существо, сброшенное таким образом. */
export const chronosDrakeMillCreatures: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPid = pick?.kind === 'player' ? pick.playerId : source.player;
  const tp = draft.players[targetPid];
  if (!tp || tp.eliminated) return;
  const top = tp.deck.splice(0, Math.min(5, tp.deck.length));
  if (top.length === 0) return;
  emit(ctx, { type: 'cards_revealed', player: targetPid, cardIds: top.map((id) => draft.instances[id]!.cardId) });
  let discardedCreatures = 0;
  const kept: string[] = [];
  for (const id of top) {
    const inst = instance(draft, id);
    if (ctx.catalog.getCard(inst.cardId)?.type === 'creature') {
      inst.location = 'discard';
      tp.discard.push(id);
      discardedCreatures += 1;
      emit(ctx, { type: 'card_discarded', player: targetPid, instanceId: id, cardId: inst.cardId, from: 'deck' });
      noteDiscard(draft, ctx, targetPid, { instanceId: id, cardId: inst.cardId, from: 'deck' });
    } else {
      kept.push(id);
    }
  }
  if (kept.length > 0) tp.deck.unshift(...kept);
  if (source.instanceId && discardedCreatures > 0 && draft.instances[source.instanceId]?.location === 'field') {
    addBonus(draft, ctx, source.instanceId, discardedCreatures, 0);
  }
};

/** Крутой бутылкобород (cool-bottlebeard-5457b56): Когда крутой бутылкобород входит в игру, ты можешь взять на руку из твоего сброса до 2 карт со словом «зелье» в названии. */
export const coolBottlebeardReturnPotions: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const hasPotion = p.discard.some((id) => /зелье/i.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? ''));
  if (!hasPotion) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Крутой бутылкобород',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'own_discard_card', filter: { nameContains: 'зелье' }, label: 'Верни зелье из сброса в руку' }],
      mechanic: 'return_chosen_discard_to_hand',
      params: { remaining: 2, filterName: 'зелье' },
      text: 'Возьми выбранную карту «зелье» из сброса в руку.',
    },
  });
};

/** Вернуть выбранную карту из сброса в руку (опционально повторяясь до remaining раз). */
export const returnChosenDiscardToHand: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const p = player(draft, source.player);
  const idx = p.discard.indexOf(pick.instanceId);
  if (idx < 0) return;
  p.discard.splice(idx, 1);
  const inst = instance(draft, pick.instanceId);
  inst.location = 'hand';
  p.hand.push(pick.instanceId);
  emit(ctx, { type: 'card_returned', player: source.player, instanceId: pick.instanceId, cardId: inst.cardId });
  bumpCounter(draft, 'returned_to_hand', source.player);
  enqueueTrigger(draft, ctx, 'on_return_to_hand', { instanceId: pick.instanceId, cardId: inst.cardId, player: source.player, zone: null });

  const remaining = typeof params?.remaining === 'number' ? params.remaining : 1;
  const filterName = typeof params?.filterName === 'string' ? params.filterName : undefined;
  if (remaining > 1 && filterName) {
    const re = new RegExp(filterName, 'i');
    const hasMore = p.discard.some((id) => re.test(ctx.catalog.getCard(draft.instances[id]!.cardId)?.name ?? ''));
    if (hasMore) {
      ctx.frame.queue.push({
        player: source.player,
        beneficiary: source.player,
        instanceId: source.instanceId,
        cardId: null,
        abilityIndex: 0,
        syntheticTitle: 'Вернуть карту из сброса',
        syntheticAbility: {
          kind: 'passive',
          optional: true,
          targets: [{ kind: 'own_discard_card', filter: { nameContains: filterName }, label: 'Верни ещё карту из сброса в руку' }],
          mechanic: 'return_chosen_discard_to_hand',
          params: { remaining: remaining - 1, filterName },
          text: 'Возьми ещё одну подходящую карту из сброса в руку.',
        },
      });
    }
  }
};

/** Каждый игрок берёт на руку одно существо из своего сброса (Некромантус). */
export const eachPlayerReturnDiscardCreature: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const pid of draft.order) {
    const p = draft.players[pid];
    if (!p || p.eliminated) continue;
    const revivable = p.discard.filter((id) => {
      const inst = draft.instances[id];
      if (!inst || inst.cannotReturnFromDiscard) return false;
      return ctx.catalog.getCard(inst.cardId)?.type === 'creature';
    });
    if (revivable.length === 0) continue;
    if (revivable.length === 1) {
      returnChosenDiscardToHand(draft, ctx, { player: pid, instanceId: source.instanceId }, { remaining: 1 }, [
        { kind: 'card', instanceId: revivable[0]! },
      ], undefined, pid);
      continue;
    }
    ctx.frame.queue.push({
      player: pid,
      beneficiary: pid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Некромантус',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_discard_card', filter: { cardType: 'creature' }, label: 'Выбери существо из сброса для возврата в руку' }],
        mechanic: 'return_chosen_discard_to_hand',
        params: { remaining: 1 },
        text: 'Возьми одно существо из своего сброса на руку.',
      },
    });
  }
};

/** КрокОтреч (croc-o-stretch-e217f9f): Когда ты сбрасываешь эту карту в этот ход, получи 1 действие. Если ты сбрасываешь эту карту в ход соперника, возьми 1 карту. */
export const crocOStretchDiscardBonus: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (draft.activePlayers.includes(source.player)) {
    const p = player(draft, source.player);
    p.actions += 1;
    emit(ctx, { type: 'actions_changed', player: source.player, actions: p.actions });
  } else {
    drawCards(draft, ctx, source.player, 1);
  }
};

/** Мракама предатель (darkama-traitor-a7faa33): Когда мракама предатель входит в игру, каждый игрок может сбросить 1 карту, чтобы положить 1 рану на одно из своих существ. */
export const darkamaTraitorDiscardWound: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    const p = draft.players[pid]!;
    if (p.hand.length === 0 || !p.zones.some((z) => Boolean(z.creature))) continue;
    ctx.frame.queue.push({
      player: pid,
      beneficiary: pid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Мракама предатель',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [
          { kind: 'own_hand_card', label: 'Сбрось 1 карту' },
          { kind: 'own_creature', label: 'Выбери своё существо (1 урон)' },
        ],
        mechanic: 'darkama_traitor_step',
        text: 'Сбрось 1 карту, чтобы нанести 1 урон своему существу.',
      },
    });
  }
};

/** Шаг Мракамы предателя: сброс 1 карты + 1 урон своему существу. */
export const darkamaTraitorStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const cardPick = choices?.find((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card');
  const creaturePick = choices?.find((c): c is Extract<TargetChoice, { kind: 'creature' }> => c.kind === 'creature');
  if (!cardPick || !creaturePick) return;
  discardCardFromHand(draft, ctx, source.player, cardPick.instanceId);
  dealToCreature(draft, ctx, creaturePick.instanceId, 1, source.instanceId);
};

/** Смерч демонов (smerch-demonov-d38d7c4): Верни всех существ уничтоженных в этом ходу, которыми ты владеешь на руку. Удали эту карты из игры. */
export const demonTornadoReturnDead: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    const inst = draft.instances[pick.instanceId];
    if (inst && inst.location === 'discard') {
      const p = player(draft, source.player);
      const idx = p.discard.indexOf(pick.instanceId);
      if (idx >= 0) {
        p.discard.splice(idx, 1);
        inst.location = 'hand';
        p.hand.push(pick.instanceId);
      }
    }
  }
};

/** Дюнный жук в коляске (dune-buggy-b7357ea): Когда дюнный жук в коляске входит в игру, ты можешь раскрыть карту твоей колоды. Если ты раскрыл не песчаную карту, разыграй её бесплатно. */
export const duneBuggyRevealPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const topId = p.deck[0];
  if (!topId) return;
  const topInst = instance(draft, topId);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [topInst.cardId] });
  if (ctx.catalog.getCard(topInst.cardId)?.landType !== 'sand') {
    p.deck.shift();
    topInst.location = 'hand';
    p.hand.push(topId);
    draft.armedFreePlays.push({ player: source.player, instanceId: topId, expiresTurn: draft.turn });
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  }
};

export const ethanFlyboyCost: MechanicHandler = (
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

/** Светлячок-Фонарщик (flickerbug-88ece22): Пока у тебя на руке не больше 1 карты, раскрой верхнюю карту твоей колоды. Ты можешь разыгрывать раскрытые карты. Карты, разыгранные таким способом, стоят на 1 действие больше в этом ходу. */
export const flickerbugDeckPlay: MechanicHandler = (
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

/** Призрак счастья и удачи (prizrak-schastya-i-udachi-bac365e): Когда призрак счастья и удачи входит в игру и атакует, ты можешь раскрыть верхнюю карту своей колоды. Если это радужная карта, ты можешь взять её на руку. */
export const luckyGhostRevealRainbow: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const topId = p.deck[0];
  if (!topId) return;
  const topInst = instance(draft, topId);
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [topInst.cardId] });
  if (ctx.catalog.getCard(topInst.cardId)?.landType === 'rainbow') {
    p.deck.shift();
    topInst.location = 'hand';
    p.hand.push(topId);
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
  }
};

/** Волшебная палочка (magic-wand-1057a3a): Выбранный игрок сбрасывает 1 карту. Если он сбросил заклинание, ты можешь разыграть его бесплатно. */
export const magicWandDiscardPlaySpell: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPid = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (!targetPid) return;
  const tp = draft.players[targetPid];
  if (!tp || tp.eliminated || tp.hand.length === 0) return;
  ctx.frame.queue.push({
    player: targetPid,
    beneficiary: targetPid,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Волшебная палочка',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту' }],
      mechanic: 'magic_wand_discard_step',
      params: { caster: source.player },
      text: 'Сбрось 1 карту с руки.',
    },
  });
};

/** Шаг сброса Волшебной палочки: если сброшено заклинание, кастер может сыграть его бесплатно. */
export const magicWandDiscardStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const caster = params?.caster as PlayerId | undefined;
  const targetPid = source.player;
  discardCardFromHand(draft, ctx, targetPid, pick.instanceId);
  if (!caster || draft.players[caster]?.eliminated) return;
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.location !== 'discard') return;
  if (ctx.catalog.getCard(inst.cardId)?.type === 'spell') {
    const tp = draft.players[targetPid]!;
    const idx = tp.discard.indexOf(inst.id);
    if (idx >= 0) tp.discard.splice(idx, 1);
    inst.location = 'hand';
    inst.controller = caster;
    draft.players[caster]!.hand.push(inst.id);
    draft.armedFreePlays.push({ player: caster, instanceId: inst.id, expiresTurn: draft.turn });
  }
};

/** Математическое зелье (mathematical-potion-85fbb87): Возьми 3 карты, затем положи 1 карту с руки наверх твоей колоды. */
export const mathematicalPotionDrawTop: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 3);
  if (player(draft, source.player).hand.length === 0) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Математическое зелье',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'own_hand_card', label: 'Положи 1 карту с руки наверх колоды' }],
      mechanic: 'put_hand_card_on_deck_top',
      text: 'Положи выбранную карту с руки наверх колоды.',
    },
  });
};

/** Положить выбранную карту с руки наверх своей колоды. */
export const putHandCardOnDeckTop: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const p = player(draft, source.player);
  const idx = p.hand.indexOf(pick.instanceId);
  if (idx < 0) return;
  p.hand.splice(idx, 1);
  const inst = instance(draft, pick.instanceId);
  inst.location = 'deck';
  p.deck.unshift(pick.instanceId);
};

/** Расплавленный ритуалист (molten-ritualist-332f3c6): ФЛЮП >>> Каждый игрок, у кого не больше 1 карты на руке, берёт 1 карту. */
export const moltenRitualistDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
): void => {
  for (const pid of alivePlayerIds(draft)) {
    if (draft.players[pid]!.hand.length <= 1) {
      drawCards(draft, ctx, pid, 1);
    }
  }
};

/** Призыв грязи (muck-summon-0d23946): Когда ты сбрасываешь призыв грязи, ты можешь разыграть его бесплатно. */
export const muckSummonOnDiscardPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const p = player(draft, source.player);
  const idx = p.discard.indexOf(source.instanceId);
  if (idx < 0) return;
  p.discard.splice(idx, 1);
  const inst = instance(draft, source.instanceId);
  inst.location = 'hand';
  p.hand.push(source.instanceId);
  draft.armedFreePlays.push({ player: source.player, instanceId: source.instanceId, expiresTurn: draft.turn });
  emit(ctx, { type: 'card_returned', player: source.player, instanceId: source.instanceId, cardId: inst.cardId });
};

/** Ночная сова (night-owl-58d07d9): Ночная сова получает -1 к атаке за каждую карту в руке других игроков. */
export const nightOwlHandPenalty: MechanicHandler = (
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

/** Медсестра (nurse-4c785fd): Когда медсестра входит в игру, ты можешь раскрыть любое заклинание из твоей руки. За каждое заклинание, раскрытое таким образом, выбранный игрок восстанавливает 2 жизни. */
export const nurseRevealHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPid = pick?.kind === 'player' ? pick.playerId : source.player;
  const spells = player(draft, source.player).hand.filter(
    (id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'spell',
  );
  if (spells.length === 0) return;
  emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: spells.map((id) => draft.instances[id]!.cardId) });
  healPlayer(draft, ctx, targetPid, spells.length * 2);
};

/** Древний магический фараон-дракон (ancient-magical-pharaoh-dragon-e2f2e5f): Когда входит в игру или выходит, перемешай сброс и поменяй его местами с колодой. */
export const pharaohDragonSwapDeckDiscard: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const oldDeck = p.deck;
  const oldDiscard = p.discard;
  for (const id of oldDeck) draft.instances[id]!.location = 'discard';
  for (const id of oldDiscard) draft.instances[id]!.location = 'deck';
  p.deck = oldDiscard;
  p.discard = oldDeck;
  p.deck = shuffle(draft.rng, p.deck);
};

/** Газы тыквы (gazy-tykvy-3030da3): Раскрой 3 карты твоей колоды. Если среди них есть карты с тыквой, то возьми 1, а остальные сбрось. */
export const pumpkinGasReveal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  const revealed: string[] = [];
  for (let i = 0; i < 3 && p.deck.length > 0; i += 1) {
    revealed.push(p.deck.shift()!);
  }
  if (revealed.length === 0) return;

  emit(ctx, {
    type: 'cards_revealed',
    player: source.player,
    cardIds: revealed.map((id) => instance(draft, id).cardId),
  });

  let tookPumpkin = false;
  for (const id of revealed) {
    const inst = instance(draft, id);
    const card = ctx.catalog.getCard(inst.cardId);
    const isPumpkin = Boolean(card && /тыкв|pumpkin/i.test(`${card.name} ${card.description ?? ''}`));
    if (!tookPumpkin && isPumpkin) {
      tookPumpkin = true;
      inst.location = 'hand';
      p.hand.push(id);
    } else {
      inst.location = 'discard';
      p.discard.push(id);
      noteDiscard(draft, ctx, source.player, { instanceId: id, cardId: inst.cardId, from: 'deck' });
    }
  }
};

/** Трясинаки ренегат (swamp-ninja-renegade-6de96d8): Когда трясинаки ренегат входит в игру, сбрось всю руку. */
export const renegadeDiscardHand: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  for (const id of [...player(draft, source.player).hand]) {
    discardCardFromHand(draft, ctx, source.player, id);
  }
};

/** Каменный русал (rock-mermaid-318829d): В конце твоего хода сбрось 2 верхние карты с колоды выбранного игрока. */
export const rockMermaidMillPlayer: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params?: Record<string, unknown>,
  choices?: TargetChoice[],
): void => {
  const pick = choices?.[0];
  const targetPlayer = pick && pick.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (targetPlayer) {
    discardTopDeck(draft, ctx, targetPlayer, 2);
  }
};

/** Гнилой корчеватель (gniloy-korchevatel-63484de): Когда гнилой корчеватель наносит урон сопернику, этот соперник сбрасывает существо или показывает руку, если у него таких нет. */
export const rottenGrubberDamageDiscardCreature: MechanicHandler = (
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
  const creatures = opp.hand.filter((id) => ctx.catalog.getCard(draft.instances[id]!.cardId)?.type === 'creature');
  if (creatures.length === 0) {
    emit(ctx, { type: 'hand_revealed', player: targetPid, cardIds: opp.hand.map((id) => draft.instances[id]!.cardId) });
  } else if (creatures.length === 1) {
    discardCardFromHand(draft, ctx, targetPid, creatures[0]!);
  } else {
    ctx.frame.queue.push({
      player: targetPid,
      beneficiary: targetPid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Сбрось существо',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', filter: { cardType: 'creature' }, label: 'Выбери существо для сброса' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Сбрось выбранное существо с руки.',
      },
    });
  }
};

/** Песчаный Бар (sand-bar-9e8cecf): Уловка Каждый раз когда ты выигрываешь голосование, каждый игрок берёт 1 карту. */
export const sandBarVoteWinDraw: MechanicHandler = (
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

/** Стригаль-Чудак (shear-weirdo-fa2216b): ФЛЮП >>> Нанеси 2 урона другому существу. Владелец того существа берёт карту. */
export const shearWeirdoDamageDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature' || pick.instanceId === source.instanceId) return;
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.location !== 'field') return;
  const ownerId = inst.owner ?? inst.controller;
  dealToCreature(draft, ctx, pick.instanceId, 2, source.instanceId);
  drawCards(draft, ctx, ownerId, 1);
};

/** Шок-коробка (shock-box-9441956): Каждый игрок может выбрать до 3 карт из своего сброса и перемешать их в колоду. Восстанови 1 жизнь за каждую выбранную карту. */
export const shockBoxRecycleHeal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const alive = alivePlayerIds(draft);
  const startIdx = Math.max(0, alive.indexOf(source.player));
  const rotated = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];
  for (const pid of rotated) {
    if (draft.players[pid]!.discard.length === 0) continue;
    ctx.frame.queue.push({
      player: pid,
      beneficiary: pid,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Шок-коробка',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'own_discard_card', label: 'Замешать карту в колоду (+1 жизнь)' }],
        mechanic: 'shock_box_step',
        params: { remaining: 3 },
        text: 'Замешай карту из сброса в колоду и восстанови 1 жизнь.',
      },
    });
  }
};

/** Шаг Шок-коробки: замешать 1 карту из сброса в колоду + 1 жизнь. */
export const shockBoxStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'card') return;
  const p = player(draft, source.player);
  const idx = p.discard.indexOf(pick.instanceId);
  if (idx < 0) return;
  p.discard.splice(idx, 1);
  const inst = instance(draft, pick.instanceId);
  inst.location = 'deck';
  p.deck.push(pick.instanceId);
  p.deck = shuffle(draft.rng, p.deck);
  healPlayer(draft, ctx, source.player, 1);
  const remaining = typeof params?.remaining === 'number' ? params.remaining : 1;
  if (remaining > 1 && p.discard.length > 0) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Шок-коробка',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'own_discard_card', label: 'Замешать ещё карту (+1 жизнь)' }],
        mechanic: 'shock_box_step',
        params: { remaining: remaining - 1 },
        text: 'Замешай ещё одну карту из сброса в колоду и восстанови 1 жизнь.',
      },
    });
  }
};

/** Хитрый Рик (sly-rick-eeb2ede): ФЛЮП >>> Ты и твой соперник раскрывает случайную карту из своей колоды. Если стоимость твоей карты выше, ты можешь разыграть её бесплатно. Если нет, ты можешь снять 3 урона выбранному существу. Каждый игрок перемешивает все не разыгранные карты обратно в свою колоду. */
export const slyRickDeckContest: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const oppId = pick?.kind === 'player' ? pick.playerId : opponentsOf(draft, source.player)[0];
  if (!oppId) return;
  const myP = player(draft, source.player);
  const oppP = draft.players[oppId];
  if (!oppP || oppP.eliminated) return;
  const myId = myP.deck.length > 0 ? myP.deck[rngInt(draft.rng, myP.deck.length)]! : null;
  const oppCardInstId = oppP.deck.length > 0 ? oppP.deck[rngInt(draft.rng, oppP.deck.length)]! : null;
  if (myId) emit(ctx, { type: 'cards_revealed', player: source.player, cardIds: [draft.instances[myId]!.cardId] });
  if (oppCardInstId) emit(ctx, { type: 'cards_revealed', player: oppId, cardIds: [draft.instances[oppCardInstId]!.cardId] });
  const myCost = myId ? (ctx.catalog.getCard(draft.instances[myId]!.cardId)?.cost ?? 0) : -1;
  const oppCost = oppCardInstId ? (ctx.catalog.getCard(draft.instances[oppCardInstId]!.cardId)?.cost ?? 0) : -1;
  if (myId && myCost > oppCost) {
    const idx = myP.deck.indexOf(myId);
    if (idx >= 0) myP.deck.splice(idx, 1);
    const inst = instance(draft, myId);
    inst.location = 'hand';
    myP.hand.push(myId);
    draft.armedFreePlays.push({ player: source.player, instanceId: myId, expiresTurn: draft.turn });
    emit(ctx, { type: 'card_drawn', player: source.player, count: 1 });
    myP.deck = shuffle(draft.rng, myP.deck);
    oppP.deck = shuffle(draft.rng, oppP.deck);
    return;
  }
  myP.deck = shuffle(draft.rng, myP.deck);
  oppP.deck = shuffle(draft.rng, oppP.deck);
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Хитрый Рик',
    syntheticAbility: {
      kind: 'passive',
      optional: true,
      targets: [{ kind: 'any_creature', label: 'Снять 3 урона с существа' }],
      effect: { op: 'heal', target: { kind: 'choice', index: 0 }, amount: 3 },
      text: 'Сними 3 урона с выбранного существа.',
    },
  });
};

/** Резервуар заклинаний (spell-reservoir-de9372e): Когда ты разыгрываешь существо в этой зоне, ты можешь вернуть на руку заклинание меньшей стоимости из твоего сброса. */
export const spellReservoirReturn: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  _choices: TargetChoice[] | undefined,
  payload: TriggerPayload | undefined,
): void => {
  const playedCost = payload?.cost ?? ctx.catalog.getCard(payload?.cardId ?? '')?.cost ?? 0;
  if (playedCost <= 0) return;
  const p = player(draft, source.player);
  const hasLowerSpell = p.discard.some((id) => {
    const c = ctx.catalog.getCard(draft.instances[id]!.cardId);
    return c?.type === 'spell' && c.cost < playedCost;
  });
  if (!hasLowerSpell) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Резервуар заклинаний',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'own_discard_card',
          filter: { cardType: 'spell', maxCost: playedCost - 1 },
          label: 'Верни заклинание из сброса',
        },
      ],
      mechanic: 'return_chosen_discard_to_hand',
      params: { remaining: 1 },
      text: 'Верни выбранное заклинание из сброса на руку.',
    },
  });
};

/** Испытание духа (ispytanie-dukha-f8582ec): Открой 2 верхние карты своей колоды. Сбрось 1 и разыграй другую бесплатно. Если у тебя на руке только карты с призраками, ты можешь разыграть сброшенную карту. */
export const spiritTrialReveal: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  discardTopDeck(draft, ctx, source.player, 2);
};

/** Болотный циклон (swamp-cyclone-a1f9a79): Перемешай твой сброс. Верни 2 случайные карты из твоего сброса на руку, остальные карты положи под низ твоей колоды и удали эту карту из игры. */
export const swampCycloneRecycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  const p = player(draft, source.player);
  if (source.instanceId) {
    p.discard = p.discard.filter((id) => id !== source.instanceId);
    banishInstance(draft, ctx, source.instanceId);
  }
  p.discard = shuffle(draft.rng, p.discard);
  const take = p.discard.splice(0, Math.min(2, p.discard.length));
  for (const id of take) {
    const inst = instance(draft, id);
    inst.location = 'hand';
    p.hand.push(id);
    emit(ctx, { type: 'card_returned', player: source.player, instanceId: id, cardId: inst.cardId });
  }
  for (const id of p.discard) {
    const inst = instance(draft, id);
    inst.location = 'deck';
    p.deck.push(id);
  }
  p.discard = [];
};

/** Болотный газ (swamp-gas-b51fb6e): Нанеси 3 урона выбранному существу. Если оно уничтожается этим способом, владелец существа сбрасывает 1 карту. */
export const swampGasDamageDiscard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = draft.instances[pick.instanceId];
  if (!inst || inst.location !== 'field') return;
  const ownerId = inst.owner ?? inst.controller;
  dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
  processDeaths(draft, ctx);
  if (draft.instances[pick.instanceId]?.location !== 'field' && draft.players[ownerId] && draft.players[ownerId]!.hand.length > 0) {
    ctx.frame.queue.push({
      player: ownerId,
      beneficiary: ownerId,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Болотный газ',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'own_hand_card', label: 'Сбрось 1 карту' }],
        effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 } },
        text: 'Сбрось 1 карту с руки.',
      },
    });
  }
};

/** Тинато крадущийся (swamp-stalker-3fd7335): Когда ты сбрасываешь тинато крадущегося, ты можешь разыграть его бесплатно. */
export const swampStalkerOnDiscardPlay: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const p = player(draft, source.player);
  const idx = p.discard.indexOf(source.instanceId);
  if (idx < 0) return;
  p.discard.splice(idx, 1);
  const inst = instance(draft, source.instanceId);
  inst.location = 'hand';
  p.hand.push(source.instanceId);
  draft.armedFreePlays.push({ player: source.player, instanceId: source.instanceId, expiresTurn: draft.turn });
  emit(ctx, { type: 'card_returned', player: source.player, instanceId: source.instanceId, cardId: inst.cardId });
};

/** Хитрые Сделки (tricky-deals-650c0e8): Каждый соперник должен угадать, выше или ниже общая стоимость карт в твоей руке по сравнению с общей стоимостью карт в его руке. */
export const trickyDealsHandComparison: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  const opps = opponentsOf(draft, source.player);
  if (opps.length === 0) return;
  const firstOpp = opps[0]!;
  _ctx.frame.queue.push({
    player: firstOpp,
    beneficiary: firstOpp,
    instanceId: source.instanceId,
    cardId: null,
    abilityIndex: 0,
    syntheticTitle: 'Хитрые Сделки',
    syntheticAbility: {
      kind: 'passive',
      targets: [
        {
          kind: 'choose_option',
          options: ['Выше', 'Ниже'],
          label: 'Общая стоимость карт в руке соперника выше или ниже твоей?',
        },
      ],
      mechanic: 'tricky_deals_guess_step',
      params: { caster: source.player, remaining: opps.slice(1), guesses: [] },
      text: 'Угадай, выше или ниже общая стоимость карт в руке соперника по сравнению с твоей.',
    },
  });
};

export const trickyDealsGuessStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const caster = params?.caster as PlayerId | undefined;
  if (!caster || !draft.players[caster]) return;
  const remaining = Array.isArray(params?.remaining) ? (params.remaining as PlayerId[]) : [];
  const prevGuesses = Array.isArray(params?.guesses)
    ? (params.guesses as Array<{ opponent: PlayerId; guess: string }>)
    : [];
  const pick = choices?.[0];
  const guess = pick?.kind === 'option' ? pick.option : 'Выше';
  const guesses = [...prevGuesses, { opponent: source.player, guess }];

  if (remaining.length > 0) {
    const nextOpp = remaining[0]!;
    ctx.frame.queue.push({
      player: nextOpp,
      beneficiary: nextOpp,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Хитрые Сделки',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'choose_option',
            options: ['Выше', 'Ниже'],
            label: 'Общая стоимость карт в руке соперника выше или ниже твоей?',
          },
        ],
        mechanic: 'tricky_deals_guess_step',
        params: { caster, remaining: remaining.slice(1), guesses },
        text: 'Угадай, выше или ниже общая стоимость карт в руке соперника по сравнению с твоей.',
      },
    });
    return;
  }

  const handCostSum = (pid: PlayerId): number =>
    (draft.players[pid]?.hand ?? []).reduce(
      (sum, id) => sum + (ctx.catalog.getCard(draft.instances[id]!.cardId)?.cost ?? 0),
      0,
    );

  // Reveal all participants' hands.
  for (const pid of [caster, ...guesses.map((g) => g.opponent)]) {
    const p = draft.players[pid];
    if (p && p.hand.length > 0) {
      emit(ctx, { type: 'cards_revealed', player: pid, cardIds: p.hand.map((id) => draft.instances[id]!.cardId) });
    }
  }

  const casterSum = handCostSum(caster);
  let correctCount = 0;
  let wrongCount = 0;
  for (const g of guesses) {
    const oppSum = handCostSum(g.opponent);
    const correct =
      (g.guess === 'Выше' && casterSum > oppSum) ||
      (g.guess === 'Ниже' && casterSum < oppSum);
    if (correct) correctCount += 1;
    else wrongCount += 1;
  }

  if (wrongCount > 0) {
    const cp = player(draft, caster);
    cp.actions += wrongCount;
    emit(ctx, { type: 'actions_changed', player: caster, actions: cp.actions });
  }

  const hasAnyCreature = alivePlayerIds(draft).some((pid) =>
    draft.players[pid]!.zones.some((z) => Boolean(z.creature || (z.creatures && z.creatures.length > 0))),
  );
  if (!hasAnyCreature) return;

  for (let i = 0; i < wrongCount; i++) {
    ctx.frame.queue.push({
      player: caster,
      beneficiary: caster,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Хитрые Сделки',
      syntheticAbility: {
        kind: 'passive',
        targets: [{ kind: 'any_creature', label: 'Сними 3 урона с выбранного существа' }],
        mechanic: 'tricky_deals_heal_step',
        params: { amount: 3 },
        text: 'Сними 3 урона с выбранного существа.',
      },
    });
  }
  for (let i = 0; i < correctCount; i++) {
    ctx.frame.queue.push({
      player: caster,
      beneficiary: caster,
      instanceId: source.instanceId,
      cardId: null,
      abilityIndex: 0,
      syntheticTitle: 'Хитрые Сделки',
      syntheticAbility: {
        kind: 'passive',
        optional: true,
        targets: [{ kind: 'any_creature', label: 'Снять 5 урона с выбранного существа?' }],
        mechanic: 'tricky_deals_heal_step',
        params: { amount: 5 },
        text: 'Ты можешь снять 5 урона с выбранного существа.',
      },
    });
  }
};

export const trickyDealsHealStep: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  _source: EffectSource,
  params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick?.kind === 'creature') {
    healCreature(draft, ctx, pick.instanceId, Number(params?.amount ?? 3));
  }
};

/** Единорожий хаос (unicorn-chaos-a50e7fe): Раскрой 4 нижние карты колоды выбранного игрока. Сбрось всех существ, остальные положи наверх колоды. */
export const unicornChaosBottomMill: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  const targetPid = pick?.kind === 'player' ? pick.playerId : source.player;
  const tp = draft.players[targetPid];
  if (!tp || tp.eliminated) return;
  const start = Math.max(0, tp.deck.length - 4);
  const bottom = tp.deck.splice(start);
  if (bottom.length === 0) return;
  emit(ctx, { type: 'cards_revealed', player: targetPid, cardIds: bottom.map((id) => draft.instances[id]!.cardId) });
  const kept: string[] = [];
  for (const id of bottom) {
    const inst = instance(draft, id);
    if (ctx.catalog.getCard(inst.cardId)?.type === 'creature') {
      inst.location = 'discard';
      tp.discard.push(id);
      emit(ctx, { type: 'card_discarded', player: targetPid, instanceId: id, cardId: inst.cardId, from: 'deck' });
      noteDiscard(draft, ctx, targetPid, { instanceId: id, cardId: inst.cardId, from: 'deck' });
    } else {
      kept.push(id);
    }
  }
  if (kept.length > 0) tp.deck.unshift(...kept);
};

/** Единорожий хаос (unicorn-chaos-a50e7fe): Когда это существо побеждено, положи его под низ твоей колоды. */
export const unicornChaosDeathRecycle: MechanicHandler = (
  draft: Draft<MatchState>,
  _ctx: Ctx,
  source: EffectSource,
): void => {
  if (!source.instanceId) return;
  const inst = draft.instances[source.instanceId];
  if (!inst || inst.location !== 'discard') return;
  const ownerId = inst.owner ?? inst.controller;
  const owner = draft.players[ownerId];
  if (!owner || owner.eliminated) return;
  const idx = owner.discard.indexOf(source.instanceId);
  if (idx < 0) return;
  owner.discard.splice(idx, 1);
  inst.location = 'deck';
  owner.deck.push(source.instanceId);
};

/** Юный Учёный (young-scholar-ca8c83c): ФЛЮП >>> Возьми 1 карту за каждые 3 жетона урона на Юном Учёном. */
export const youngScholarDrawPerDamage: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  if (source.instanceId) {
    const inst = instance(draft, source.instanceId);
    const count = Math.floor(inst.damage / 3);
    if (count > 0) {
      drawCards(draft, ctx, source.player, count);
    }
  }
};
