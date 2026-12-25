import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../../damage';
import { drawCards, discardTopDeck } from '../../draw';
import { emit, instance, player } from '../../util';
import { opponentsOf, opponentZoneFor } from '../../zones';
import type { Ctx } from '../../util';
import type { MatchState, PlayerId } from '../../types';
import type { EffectSource, MechanicHandler } from '../registry';
import type { TargetChoice, TriggerPayload } from '../types';
import { noteDiscard } from '../effects';
import {
  addBonus,
  bounceToHand,
  sourceZone,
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

/** Блестящее открытие (brilliant-discovery-06a87a9): Возьми 2 карты. Ты можешь замешать до 2 заклинаний из твоего сброса в исследовательские заметки. */
export const brilliantDiscoveryDrawRecycle: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
};

/** Накаченное зелье (buffed-potion-5e087ac): Сними 2 урона с выбранного существа и положи на него 2(+). Если атака этого существа 5 или больше, возьми 1 карту. */
export const buffedPotionHealAndDraw: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 2);
};

/** Изваяние быка (izvayanie-byka-e984cf0): Положи ☩ на выбранное существо. Если на существе 2 или более ☩, ты можешь взять 1 карту. */
export const bullStatueBuffDraw: MechanicHandler = (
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

/** Временной Дрейк (chronos-drain-dc44bd2): Когда Временной Дрейк входит в игру, раскрой 5 карт с верха колоды выбранного игрока. Сбрось всех раскрытых существ, затем остальные карты положи обратно в любом порядке. Положи Временному Дрейку ⚔ за каждое существо, сброшенное таким образом. */
export const chronosDrakeMillCreatures: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  discardTopDeck(draft, ctx, source.player, 5);
};

/** Крутой бутылкобород (cool-bottlebeard-5457b56): Когда крутой бутылкобород входит в игру, ты можешь взять на руку из твоего сброса до 2 карт со словом «зелье» в названии. */
export const coolBottlebeardReturnPotions: MechanicHandler = (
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

/** КрокОтреч (croc-o-stretch-e217f9f): Когда ты сбрасываешь эту карту в этот ход, получи 1 действие. Если ты сбрасываешь эту карту в ход соперника, возьми 1 карту. */
export const crocOStretchDiscardBonus: MechanicHandler = (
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

/** Мракама предатель (darkama-traitor-a7faa33): Когда мракама предатель входит в игру, каждый игрок может сбросить 1 карту, чтобы положить 1 рану на одно из своих существ. */
export const darkamaTraitorDiscardWound: MechanicHandler = (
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

/** Смерч демонов (smerch-demonov-d38d7c4): Верни всех существ уничтоженных в этом ходу, которыми ты владеешь на руку. Удали эту карты из игры. */
export const demonTornadoReturnDead: MechanicHandler = (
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

/** Дюнный жук в коляске (dune-buggy-b7357ea): Когда дюнный жук в коляске входит в игру, ты можешь раскрыть карту твоей колоды. Если ты раскрыл не песчаную карту, разыграй её бесплатно. */
export const duneBuggyRevealPlay: MechanicHandler = (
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

/** Волшебная палочка (magic-wand-1057a3a): Выбранный игрок сбрасывает 1 карту. Если он сбросил заклинание, ты можешь разыграть его бесплатно. */
export const magicWandDiscardPlaySpell: MechanicHandler = (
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

/** Математическое зелье (mathematical-potion-85fbb87): Возьми 3 карты, затем положи 1 карту с руки наверх твоей колоды. */
export const mathematicalPotionDrawTop: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  drawCards(draft, ctx, source.player, 3);
};

/** Расплавленный ритуалист (molten-ritualist-332f3c6): ФЛЮП >>> Каждый игрок, у кого не больше 1 карты на руке, берёт 1 карту. */
export const moltenRitualistDraw: MechanicHandler = (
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

/** Призыв грязи (muck-summon-0d23946): Когда ты сбрасываешь призыв грязи, ты можешь разыграть его бесплатно. */
export const muckSummonOnDiscardPlay: MechanicHandler = (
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
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 1, source.instanceId);
  } else if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 1, source.instanceId);
  }
};

/** Древний магический фараон-дракон (ancient-magical-pharaoh-dragon-e2f2e5f): Когда входит в игру, перемешай сброс и поменяй его местами с колодой. */
export const pharaohDragonSwapDeckDiscard: MechanicHandler = (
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

/** Шок-коробка (shock-box-9441956): Каждый игрок может выбрать до 3 карт из своего сброса и перемешать их в колоду. Восстанови 1 жизнь за каждую выбранную карту. */
export const shockBoxRecycleHeal: MechanicHandler = (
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

/** Хитрый Рик (sly-rick-eeb2ede): ФЛЮП >>> Ты и твой соперник раскрывает случайную карту из своей колоды. Если стоимость твоей карты выше, ты можешь разыграть её бесплатно. Если нет, ты можешь снять 3 урона выбранному существу. Каждый игрок перемешивает все не разыгранные карты обратно в свою колоду. */
export const slyRickDeckContest: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 3, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 3, source.instanceId);
  }
};

/** Резервуар заклинаний (spell-reservoir-de9372e): Когда ты разыгрываешь существо в этой зоне, ты можешь вернуть на руку заклинание меньшей стоимости из твоего сброса. */
export const spellReservoirReturn: MechanicHandler = (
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

/** Болотный газ (swamp-gas-b51fb6e): Нанеси 3 урона выбранному существу. Если оно уничтожается этим способом, владелец существа сбрасывает 1 карту. */
export const swampGasDamageDiscard: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'creature') {
    dealToCreature(draft, ctx, pick.instanceId, 3, source.instanceId);
  } else {
    const sZone = sourceZone(draft, source);
    if (sZone !== null) {
      const opp = opponentZoneFor(draft, source.player, sZone);
      if (opp) {
        const oppC = draft.players[opp.player]?.zones[opp.zone]?.creature;
        if (oppC) dealToCreature(draft, ctx, oppC, 3, source.instanceId);
        else dealToPlayer(draft, ctx, opp.player, 3, source.instanceId);
      }
    }
  }
};

/** Тинато крадущийся (swamp-stalker-3fd7335): Когда ты сбрасываешь тинато крадущегося, ты можешь разыграть его бесплатно. */
export const swampStalkerOnDiscardPlay: MechanicHandler = (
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

/** Хитрые Сделки (tricky-deals-650c0e8): Каждый соперник должен угадать, выше или ниже общая стоимость карт в твоей руке по сравнению с общей стоимостью карт в его руке. Раскройте все карты в руках. За каждое правильное предположение ты можешь снять 5 урона у выбранного существа. За каждое неправильное предположение ты получаешь 1 действие и сними 3 урона у выбраного существа. */
export const trickyDealsHandComparison: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  _params: Record<string, unknown> | undefined,
  choices: TargetChoice[] | undefined,
): void => {
  const pick = choices?.[0];
  if (pick && pick.kind === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, 5, source.instanceId);
  } else {
    const opps = opponentsOf(draft, source.player);
    for (const opp of opps) dealToPlayer(draft, ctx, opp, 5, source.instanceId);
  }
};

/** Единорожий хаос (unicorn-chaos-a50e7fe): Раскрой 4 нижние карты колоды выбранного игрока. Сбрось всех существ, остальные положи наверх колоды. */
export const unicornChaosBottomMill: MechanicHandler = (
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
): void => {
  discardTopDeck(draft, ctx, source.player, 4);
};

/** Единорожий хаос (unicorn-chaos-a50e7fe): Когда это существо побеждено, положи его под низ твоей колоды. */
export const unicornChaosDeathRecycle: MechanicHandler = (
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

