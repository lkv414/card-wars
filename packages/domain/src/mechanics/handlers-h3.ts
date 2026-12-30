import type { Draft } from 'immer';
import { dealToCreature, dealToPlayer } from '../damage';
import { destroyInstanceWithTriggers } from '../deaths';
import { DomainError } from '../errors';
import { emit, instance, player } from '../util';
import { computeEff } from '../stats';
import { opponentsOf } from '../zones';
import { pickRandom } from '../rng';
import type { Ctx } from '../util';
import type { MatchState } from '../types';
import type { EffectSource, MechanicHandler } from './registry';
import { bumpCounter, noteDiscard } from './effects';
import { enqueueTrigger } from './dispatch';

/**
 * Move a field creature to an empty zone, keeping its controller (docs §H3).
 * Returns false when no destination exists.
 */
function moveToEmptyZone(
  draft: Draft<MatchState>,
  ctx: Ctx,
  source: EffectSource,
  ownOnly: boolean,
): boolean {
  const id = source.instanceId;
  if (!id) return false;
  const inst = instance(draft, id);
  if (inst.location !== 'field' || inst.slot !== 'creature' || inst.zone === null) return false;
  const from = inst.zone;
  const candidates = ownOnly
    ? [source.player]
    : [...opponentsOf(draft, source.player), source.player];
  for (const pid of candidates) {
    const p = draft.players[pid]!;
    if (p.eliminated) continue;
    const zone = p.zones.findIndex((z) => !z.creature);
    if (zone < 0) continue;
    draft.players[inst.controller]!.zones[from]!.creature = null;
    p.zones[zone]!.creature = id;
    inst.zone = zone;
    inst.controller = pid;
    inst.movedThisTurn = true;
    emit(ctx, { type: 'card_moved', player: pid, instanceId: id, fromZone: from, toZone: zone });
    bumpCounter(draft, 'line_change', pid);
    enqueueTrigger(draft, ctx, 'on_line_change', { instanceId: id, player: pid, zone });
    return true;
  }
  return false;
}

/** «В начале своего хода перемести … на пустую землю; иначе …» (docs §H3). */
export const startTurnMoveOrDiscard: MechanicHandler = (draft, ctx, source, params) => {
  if (!source.instanceId) return;
  const wantOpponent = params?.fallback === 'opponent_land';
  if (wantOpponent) {
    if (moveToEmptyZone(draft, ctx, source, true)) return;
    moveToEmptyZone(draft, ctx, source, false);
    return;
  }
  if (moveToEmptyZone(draft, ctx, source, true)) return;
  destroyInstanceWithTriggers(draft, ctx, source.instanceId);
};

/** «Когда … вступает в игру, перемести его на пустую землю» (поп-десанты). */
export const enterMoveToEmpty: MechanicHandler = (draft, ctx, source, params) => {
  const id = source.instanceId;
  if (!id) return;
  const hasEmpty = draft.order.some(
    (pid) => !draft.players[pid]?.eliminated && draft.players[pid]!.zones.some((z) => !z.creature),
  );
  if (!hasEmpty) return;
  ctx.frame.queue.push({
    player: source.player,
    beneficiary: source.player,
    instanceId: id,
    cardId: draft.instances[id]?.cardId ?? null,
    abilityIndex: 0,
    syntheticTitle: 'Десант',
    syntheticAbility: {
      kind: 'passive',
      targets: [{ kind: 'landscape', filter: { empty: true }, label: 'Выбери пустую землю для перемещения' }],
      mechanic: 'enter_move_to_empty_step',
      params: { flipLand: Boolean(params?.flipLand) },
      text: 'Перемести это существо на любую пустую землю.',
    },
  });
};

/** «Выбери существо и нанеси себе урон равный остатку DEF, затем уничтожь его». */
export const selfDamageThenDestroy: MechanicHandler = (draft, ctx, source, _params, choices) => {
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'creature') return;
  const inst = instance(draft, pick.instanceId);
  const remaining = Math.max(0, computeEff(draft, ctx, pick.instanceId).defense - inst.damage);
  if (remaining > 0) dealToPlayer(draft, ctx, source.player, remaining, null);
  destroyInstanceWithTriggers(draft, ctx, pick.instanceId);
};

/**
 * «Выбранный враг сбрасывает карту стоимостью N или более. Если нет — …»
 * (Марселина, docs §H12). The victim discards a RANDOM eligible card (the
 * printed text does not grant the victim a choice and a cross-player pending
 * would stall the spell); the fallback hits the player or their creatures.
 */
export const discardMinCostOrDamage: MechanicHandler = (draft, ctx, source, params, choices) => {
  const minCost = Number(params?.minCost ?? 0);
  const amount = Number(params?.amount ?? 0);
  const to = params?.to === 'creatures' ? 'creatures' : 'player';
  const pick = choices?.[0];
  if (!pick || pick.kind !== 'player') throw new DomainError('invalid_choice', 'discard_min_cost_or_damage needs a player');
  const victim = draft.players[pick.playerId]!;
  const eligible = victim.hand.filter((id) => (ctx.catalog.getCard(instance(draft, id).cardId)?.cost ?? 0) >= minCost);
  if (eligible.length > 0) {
    const stolen = pickRandom(draft.rng, eligible);
    if (!stolen) return;
    const inst = instance(draft, stolen);
    inst.location = 'discard';
    victim.hand = victim.hand.filter((x) => x !== stolen);
    victim.discard.push(stolen);
    emit(ctx, { type: 'card_discarded', player: pick.playerId, instanceId: stolen, cardId: inst.cardId, from: 'hand' });
    noteDiscard(draft, ctx, pick.playerId, { instanceId: stolen, cardId: inst.cardId, from: 'hand' });
    return;
  }
  if (to === 'player') {
    dealToPlayer(draft, ctx, pick.playerId, amount, source.instanceId);
    return;
  }
  const p = draft.players[pick.playerId]!;
  for (const zone of p.zones) {
    if (!zone.creature) continue;
    dealToCreature(draft, ctx, zone.creature, amount, source.instanceId);
  }
};

/**
 * Кошачьи жизни (Муррризрак, docs §H15): воскреснуть в свою зону с полными
 * жизнями. oncePerGame на способности гарантирует однократность.
 */
export const catLives: MechanicHandler = (draft, ctx, source, _params, _choices, payload) => {
  const id = source.instanceId;
  if (!id || payload?.zone === undefined || payload.zone === null) return;
  const inst = instance(draft, id);
  if (inst.location !== 'discard') return;
  const zone = draft.players[inst.controller]!.zones[payload.zone]!;
  if (zone.creature) return; // зона занята — воскрешение не проходит
  const owner = draft.players[inst.controller]!;
  owner.discard = owner.discard.filter((x) => x !== id);
  inst.location = 'field';
  inst.zone = payload.zone;
  inst.slot = 'creature';
  inst.damage = 0;
  inst.cannotReturnFromDiscard = true; // «после этого нельзя вернуть из сброса»
  zone.creature = id;
  emit(ctx, {
    type: 'card_played',
    player: inst.controller,
    instanceId: id,
    cardId: inst.cardId,
    zone: payload.zone,
    slot: 'creature',
    replacedInstanceId: null,
  });
};

/** «Укради случайную карту с руки противника и сыграй её бесплатно». */
export const stealAndPlayFromHand: MechanicHandler = (draft, ctx, source, _params, choices) => {
  const picked = choices?.[0];
  if (!picked || picked.kind !== 'player') return;
  const victim = draft.players[picked.playerId];
  if (!victim || victim.hand.length === 0) return;
  const stolen = pickRandom(draft.rng, victim.hand);
  if (!stolen) return;
  victim.hand = victim.hand.filter((id) => id !== stolen);
  const inst = instance(draft, stolen);
  const card = ctx.catalog.getCard(inst.cardId);
  if (!card) return;
  inst.controller = source.player;
  const me = player(draft, source.player);
  if (card.type === 'spell') {
    inst.location = 'discard';
    inst.zone = null;
    inst.slot = null;
    me.discard.push(stolen);
    emit(ctx, { type: 'spell_cast', player: source.player, instanceId: stolen, cardId: card.id });
    draft.castSpells.push(stolen);
    draft.turnPlayedCardIds.push(card.id);
    bumpCounter(draft, 'non_hand_play', source.player);
    bumpCounter(draft, 'spell_cast', source.player);
    enqueueTrigger(draft, ctx, 'on_spell_cast', { instanceId: stolen, cardId: card.id, player: source.player, fromNonHand: true });
    enqueueTrigger(draft, ctx, 'on_card_played', { instanceId: stolen, cardId: card.id, player: source.player, cost: 0 });
    for (const ab of card.abilities ?? []) {
      if (ab.kind === 'passive' && ab.trigger === 'on_cast') {
        ctx.frame.queue.push({
          player: source.player,
          instanceId: stolen,
          cardId: card.id,
          abilityIndex: (card.abilities ?? []).indexOf(ab),
          trigger: 'on_cast',
          payload: { instanceId: stolen, cardId: card.id, player: source.player },
        });
      }
    }
    return;
  }
  if (card.type === 'companion' && draft.mode === 'teams') {
    inst.location = 'companion';
    inst.zone = null;
    inst.slot = null;
    inst.playedTurn = draft.turn;
    me.companion = stolen;
    emit(ctx, { type: 'companion_played', player: source.player, instanceId: stolen, cardId: card.id, replacedInstanceId: null });
    enqueueTrigger(draft, ctx, 'on_enters_play', { instanceId: stolen, cardId: card.id, player: source.player });
    return;
  }
  const slot: 'creature' | 'building' = card.type === 'building' ? 'building' : 'creature';
  const hasEmpty = me.zones.some((z) => (slot === 'building' ? !z.building : !z.creature));
  if (hasEmpty) {
    ctx.frame.queue.push({
      player: source.player,
      beneficiary: source.player,
      instanceId: source.instanceId,
      cardId: card.id,
      abilityIndex: 0,
      syntheticTitle: 'Амбар истины',
      syntheticAbility: {
        kind: 'passive',
        targets: [
          {
            kind: 'own_landscape',
            filter: slot === 'creature' ? { empty: true } : { noBuilding: true },
            label: `Куда разыграть украденную карту «${card.name}»?`,
          },
        ],
        mechanic: 'truth_silo_place_step',
        params: { stolenId: stolen, victimId: picked.playerId },
        text: 'Выбери зону для украденной карты.',
      },
    });
    return;
  }
  inst.location = 'discard';
  inst.zone = null;
  inst.slot = null;
  me.discard.push(stolen);
  emit(ctx, { type: 'card_discarded', player: source.player, instanceId: stolen, cardId: inst.cardId, from: 'hand' });
  noteDiscard(draft, ctx, source.player, { instanceId: stolen, cardId: inst.cardId, from: 'hand' });
};
