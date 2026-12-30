import type { Draft } from 'immer';
import { DomainError } from './errors';
import type { Ctx } from './util';
import { clearZoneSlot, emit, instance, player, zoneBuildings, zoneCreatures } from './util';
import type { CardInstance, MatchState, PlayerId } from './types';
import { opponentsOf, teamOf } from './zones';
import { rngNext } from './rng';
import { enqueueTrigger } from './mechanics/dispatch';
import { damageCapFor, damageImmunity, damageRedirectTarget, mutedInstanceIds, playerGuard, spellDamageBonusFor, targetingSuppressed } from './mechanics/modifiers';

/** Lives live on the team in 2v2; both allies mirror the shared value (docs/RULES.md). */
export function currentLives(draft: Draft<MatchState>, playerId: PlayerId): number {
  const team = teamOf(draft, playerId);
  return team ? team.lives : player(draft, playerId).lives;
}

export function setLives(draft: Draft<MatchState>, playerId: PlayerId, lives: number): void {
  const team = teamOf(draft, playerId);
  if (team) {
    team.lives = lives;
    for (const pid of team.playerIds) draft.players[pid]!.lives = lives;
  } else {
    player(draft, playerId).lives = lives;
  }
}

/** Reset board-only combat stats, tokens, flip and borrowed controller when a card leaves play. */
export function resetInstanceState(inst: CardInstance): void {
  inst.damage = 0;
  inst.shield = 0;
  inst.bonusAttack = 0;
  inst.bonusDefense = 0;
  inst.burnTokens = 0;
  inst.flipped = false;
  inst.noReady = false;
  inst.cannotReplace = false;
  delete inst.frozenUntilTurn;
  delete inst.movedThisTurn;
  delete inst.enteredThisTurn;
  delete inst.absorbThisTurn;
  delete inst.linkedLand;
  delete inst.chosenLandType;
  delete inst.chosenLetter;
  delete inst.linkedTargetId;
  inst.controller = inst.owner ?? inst.controller;
}

/** Effective max lives including live passive max-HP bonuses (e.g. fountain_of_fortitude_max_hp). */
export function effectiveMaxLives(
  draft: MatchState,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): number {
  const targetP = player(draft, playerId);
  const team = teamOf(draft, playerId);
  let max = team ? team.maxLives : targetP.maxLives;
  const muted = mutedInstanceIds(draft, ctx);
  const owners = team ? team.playerIds : [playerId];
  for (const pid of owners) {
    const p = draft.players[pid];
    if (!p || p.eliminated) continue;
    for (const z of p.zones) {
      const ids = [z.creature, ...zoneBuildings(z)].filter((x): x is string => Boolean(x));
      for (const cid of ids) {
        if (muted.has(cid)) continue;
        const card = ctx.catalog.getCard(draft.instances[cid]!.cardId);
        if (card?.abilities?.some((a) => a.mechanic === 'fountain_of_fortitude_max_hp')) {
          max += 5;
        }
      }
    }
  }
  return max;
}

/** Heal a player/team up to their max; returns the amount actually restored. */
export function healPlayer(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetId: PlayerId,
  amount: number,
): number {
  if (amount <= 0) return 0;
  const targetP = player(draft, targetId);
  if (targetP.eliminated) return 0;
  const team = teamOf(draft, targetId);
  if (team?.eliminated) return 0;
  const max = effectiveMaxLives(draft, ctx, targetId);
  const current = team ? team.lives : targetP.lives;
  const healed = Math.min(amount, max - current);
  if (healed <= 0) return 0;
  setLives(draft, targetId, current + healed);
  emit(ctx, { type: 'lives_changed', player: targetId, delta: healed, lives: current + healed });
  enqueueTrigger(draft, ctx, 'on_heal', { player: targetId, amount: healed });
  enqueueTrigger(draft, ctx, 'on_lives_changed', { player: targetId, amount: healed });
  return healed;
}

function hasHomeFieldReroll(
  draft: Draft<MatchState>,
  ctx: Pick<Ctx, 'config' | 'catalog'>,
  playerId: PlayerId,
): boolean {
  const p = draft.players[playerId];
  if (!p || p.eliminated) return false;
  const muted = mutedInstanceIds(draft, ctx);
  for (const z of p.zones) {
    const ids = [...(z.creatures ?? (z.creature ? [z.creature] : [])), ...zoneBuildings(z)];
    for (const cid of ids) {
      if (muted.has(cid)) continue;
      const card = ctx.catalog.getCard(draft.instances[cid]!.cardId);
      if (card?.abilities?.some((a) => a.mechanic === 'home_field_coinflip_reroll')) {
        return true;
      }
    }
  }
  if (p.companion && !muted.has(p.companion)) {
    const card = ctx.catalog.getCard(draft.instances[p.companion]!.cardId);
    if (card?.abilities?.some((a) => a.mechanic === 'home_field_coinflip_reroll')) {
      return true;
    }
  }
  return false;
}

/**
 * Deterministic coin flip honoring Home Field (Домашнее Поле):
 * when controller has <= 10 lives, flips a second time, lets them pick the
 * preferred outcome, and heals 1 life if both flips match.
 */
export function flipCoin(
  draft: Draft<MatchState>,
  ctx: Ctx,
  playerId: PlayerId,
  preferred: 'heads' | 'tails' = 'heads',
  effectiveLivesOverride?: number,
): 'heads' | 'tails' {
  const r1: 'heads' | 'tails' = rngNext(draft.rng) < 0.5 ? 'heads' : 'tails';
  emit(ctx, { type: 'coin_flipped', player: playerId, result: r1 });
  enqueueTrigger(draft, ctx, 'on_coin_flip', { player: playerId });
  const lives =
    effectiveLivesOverride !== undefined
      ? Math.min(currentLives(draft, playerId), effectiveLivesOverride)
      : currentLives(draft, playerId);
  if (lives <= 10 && hasHomeFieldReroll(draft, ctx, playerId)) {
    const r2: 'heads' | 'tails' = rngNext(draft.rng) < 0.5 ? 'heads' : 'tails';
    emit(ctx, { type: 'coin_flipped', player: playerId, result: r2 });
    enqueueTrigger(draft, ctx, 'on_coin_flip', { player: playerId });
    if (r2 === r1) {
      healPlayer(draft, ctx, playerId, 1);
    }
    return r1 === preferred || r2 === preferred ? preferred : r2;
  }
  return r1;
}

/**
 * Damage to a creature: redirects and immunity scanned live (docs/MECHANICS-V2.md
 * §2A), then shield absorbs first (docs/RULES.md). Death is checked
 * later in batch. `fromAttack` gates attack-only immunities.
 */
export function dealToCreature(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetId: string,
  amount: number,
  sourceInstanceId: string | null,
  pierce = false,
  fromAttack = false,
  depth = 0,
  visited?: Set<string>,
): void {
  if (amount <= 0) return;
  if (depth < 3) {
    const redirect = damageRedirectTarget(draft, ctx, targetId);
    if (redirect && redirect !== targetId && !visited?.has(redirect)) {
      const nextVisited = new Set(visited);
      nextVisited.add(targetId);
      dealToCreature(draft, ctx, redirect, amount, sourceInstanceId, pierce, fromAttack, depth + 1, nextVisited);
      return;
    }
  }
  const inst = instance(draft, targetId);
  if (inst.location !== 'field') return;
  const immune = damageImmunity(draft, ctx, targetId, fromAttack);
  let effective = Math.max(0, amount - immune);
  // Suppress spells / creatureAbilities also blocks non-targeted spell/creature-ability damage (Мятный шпион).
  const bySpell = sourceInstanceId !== null &&
    ctx.catalog.getCard(draft.instances[sourceInstanceId]?.cardId ?? '')?.type === 'spell';
  if (sourceInstanceId !== null) {
    const srcInst = draft.instances[sourceInstanceId];
    const srcCard = srcInst ? ctx.catalog.getCard(srcInst.cardId) : undefined;
    if (srcInst && srcCard && srcInst.controller !== inst.controller) {
      if (srcCard.type === 'spell' && targetingSuppressed(draft, ctx, targetId, srcInst.controller, 'spell')) {
        effective = 0;
      } else if (srcCard.type === 'creature' && !fromAttack && targetingSuppressed(draft, ctx, targetId, srcInst.controller, 'creature')) {
        effective = 0;
      }
    }
  }
  // Continuous passive damage modifiers (respecting suppress-all / muted instances)
  const muted = mutedInstanceIds(draft, ctx);
  const targetCard = ctx.catalog.getCard(inst.cardId);
  const targetMechs = muted.has(targetId)
    ? new Set<string>()
    : new Set((targetCard?.abilities ?? []).map((a) => a.mechanic).filter(Boolean));
  if (
    targetMechs.has('tectonic_tardigrade_immunity') &&
    sourceInstanceId !== null &&
    draft.instances[sourceInstanceId]?.controller !== inst.controller &&
    ctx.catalog.getCard(draft.instances[sourceInstanceId]?.cardId ?? '')?.type === 'creature'
  ) {
    const nonLava = draft.turnPlayedCardIds.filter((cid) => ctx.catalog.getCard(cid)?.landType !== 'lava').length;
    if (nonLava >= 2) effective = 0;
  }
  if (targetMechs.has('fire_flamingo_burn_immunity') && sourceInstanceId && (draft.instances[sourceInstanceId]?.burnTokens ?? 0) > 0) {
    const usedKey = `flamingo_immune:${targetId}`;
    const used = draft.turnCounters[usedKey] ?? 0;
    if (used < 2) {
      const block = Math.min(2 - used, effective);
      draft.turnCounters[usedKey] = used + block;
      effective -= block;
    }
  }
  for (const pid of draft.order) {
    const pl = draft.players[pid]!;
    if (pl.eliminated) continue;
    if (pl.hand.length <= 1) {
      const hasColossus = pl.zones.some((z) => {
        const cid = z.creature;
        return cid && !muted.has(cid) && ctx.catalog.getCard(draft.instances[cid]!.cardId)?.abilities?.some((a) => a.mechanic === 'erupting_colossus_double_damage');
      });
      if (hasColossus) effective *= 2;
    }
  }
  if (targetMechs.has('ash_construct_damage_reduction') && draft.players[inst.controller]!.hand.length <= 1) {
    effective = Math.ceil(effective / 2);
  }
  if (inst.zone !== null && (draft.players[inst.controller]?.lands[inst.zone]?.iceTokens ?? 0) > 0) {
    const hasIceWarden = opponentsOf(draft, inst.controller).some((oppId) => {
      const opp = draft.players[oppId];
      if (!opp || opp.eliminated) return false;
      return opp.zones.some((z) => {
        const ids = [z.creature, ...zoneBuildings(z)].filter((x): x is string => Boolean(x));
        return ids.some(
          (cid) =>
            !muted.has(cid) &&
            ctx.catalog.getCard(draft.instances[cid]!.cardId)?.abilities?.some((a) => a.mechanic === 'ice_warden_double_damage'),
        );
      });
    });
    if (hasIceWarden) effective *= 2;
  }
  // Incoming damage modifiers (tree_trunks_card_5, docs §H16): cap per creature hit,
  // bonus damage from spells.
  if (bySpell) effective += spellDamageBonusFor(draft, ctx, targetId, true);
  const cap = damageCapFor(draft, ctx, targetId, fromAttack && !bySpell);
  if (cap !== undefined && effective > cap) effective = cap;
  const absorbed = pierce ? 0 : Math.min(inst.shield, effective);
  inst.shield -= absorbed;
  const rest = effective - absorbed;
  inst.damage += rest;
  draft.lastHits[targetId] = sourceInstanceId;
  emit(ctx, {
    type: 'damage_dealt',
    sourceInstanceId,
    targetInstanceId: targetId,
    targetPlayer: null,
    amount,
    absorbedByShield: absorbed,
    toTarget: rest,
  });
}

/** Damage to a player's lives (shared team lives in 2v2). Players have no shield. */
export function dealToPlayer(
  draft: Draft<MatchState>,
  ctx: Ctx,
  targetId: PlayerId,
  amount: number,
  sourceInstanceId: string | null,
): void {
  if (amount <= 0) return;
  const targetP = player(draft, targetId);
  if (targetP.eliminated) return;
  const team = teamOf(draft, targetId);
  if (team?.eliminated) return;
  // Батутный домик: intercept player damage onto own building (supports multi-building zones).
  const muted = mutedInstanceIds(draft, ctx);
  // First-time combat damage halving (nat_guard_halve_combat_damage).
  if (draft.phase === 'combat') {
    const ngKey = `nat_guard_used:${team?.id ?? targetId}`;
    if ((draft.turnCounters[ngKey] ?? 0) === 0) {
      const owners = team ? team.playerIds : [targetId];
      const hasNatGuard = owners.some((pid) => {
        const p = draft.players[pid];
        if (!p || p.eliminated) return false;
        return p.zones.some((z) => {
          const ids = [z.creature, ...zoneBuildings(z)].filter((x): x is string => Boolean(x));
          return ids.some(
            (cid) =>
              !muted.has(cid) &&
              ctx.catalog.getCard(draft.instances[cid]!.cardId)?.abilities?.some((a) => a.mechanic === 'nat_guard_halve_combat_damage'),
          );
        });
      });
      if (hasNatGuard) {
        draft.turnCounters[ngKey] = 1;
        amount = Math.floor(amount / 2);
        if (amount <= 0) return;
      }
    }
  }
  for (const z of targetP.zones) {
    for (const bid of zoneBuildings(z)) {
      if (muted.has(bid)) continue;
      const bCard = ctx.catalog.getCard(draft.instances[bid]!.cardId);
      if (bCard?.abilities?.some((a) => a.mechanic === 'bounce_house_intercept_player_damage')) {
        dealToCreature(draft, ctx, bid, amount, sourceInstanceId);
        return;
      }
    }
  }
  // Мило-страж (guard_player, docs §H16): redirect player damage when lives <= threshold.
  const guardId = playerGuard(draft, ctx, targetId, currentLives(draft, targetId));
  if (guardId && guardId !== sourceInstanceId) {
    dealToCreature(draft, ctx, guardId, amount, sourceInstanceId);
    return;
  }
  let lives = currentLives(draft, targetId) - amount;
  if (lives <= 0 && !targetP.heroOncePerGameUsed) {
    const heroMech = ctx.catalog.getHero(targetP.heroId)?.ability?.mechanic;
    if (heroMech === 'ricardio_lethal_save') {
      targetP.heroOncePerGameUsed = true;
      lives = 10;
    } else if (heroMech === 'king_of_mars_coin_save') {
      targetP.heroOncePerGameUsed = true;
      const heads = flipCoin(draft, ctx, targetId, 'heads', lives) === 'heads';
      if (heads) {
        for (const pid of draft.order) {
          const pl = draft.players[pid];
          if (!pl || pl.eliminated) continue;
          if ((pl.burnTokens ?? 0) > 0) {
            pl.burnTokens = 0;
            emit(ctx, { type: 'burn_changed', player: pid, burnTokens: 0 });
          }
          if ((pl.heroIceTokens ?? 0) > 0) pl.heroIceTokens = 0;
          if ((pl.heroCounters ?? 0) > 0) pl.heroCounters = 0;
          for (let z = 0; z < pl.lands.length; z++) {
            const land = pl.lands[z]!;
            if (land.iceTokens > 0 || land.frozen) {
              land.iceTokens = 0;
              land.frozen = false;
              emit(ctx, { type: 'land_changed', player: pid, zone: z, change: 'unfrozen' });
            }
          }
          for (const z of pl.zones) {
            for (const cid of zoneCreatures(z)) {
              const cInst = draft.instances[cid]!;
              if ((cInst.burnTokens ?? 0) > 0) {
                cInst.burnTokens = 0;
                emit(ctx, { type: 'burn_changed', instanceId: cInst.id, cardId: cInst.cardId, burnTokens: 0 });
              }
              if (cInst.shield > 0) {
                cInst.shield = 0;
                emit(ctx, { type: 'shield_changed', instanceId: cInst.id, cardId: cInst.cardId, shield: 0 });
              }
              if (cInst.bonusAttack !== 0 || cInst.bonusDefense !== 0) {
                cInst.bonusAttack = 0;
                cInst.bonusDefense = 0;
                emit(ctx, { type: 'bonus_changed', instanceId: cInst.id, cardId: cInst.cardId, bonusAttack: 0, bonusDefense: 0 });
              }
            }
          }
        }
        lives = 1;
      } else {
        lives = 7;
      }
    }
  }
  setLives(draft, targetId, lives);
  emit(ctx, {
    type: 'damage_dealt',
    sourceInstanceId,
    targetInstanceId: null,
    targetPlayer: targetId,
    amount,
    absorbedByShield: 0,
    toTarget: amount,
  });
  emit(ctx, { type: 'lives_changed', player: targetId, delta: -amount, lives });
  enqueueTrigger(draft, ctx, 'on_lives_changed', { player: targetId, amount: -amount });
}

/** Remove a card from its zone slot and put it into the discard pile (including attached & absorbed stacks). */
export function killInstance(draft: Draft<MatchState>, _ctx: Ctx, targetId: string): CardInstance {
  const inst = instance(draft, targetId);
  if (inst.location !== 'field' && inst.location !== 'companion') {
    throw new DomainError('card_not_in_play', `instance ${targetId} is not in play`);
  }
  if (inst.zone !== null && inst.slot) {
    const owner = draft.players[inst.controller]!;
    clearZoneSlot(owner.zones[inst.zone]!, inst.slot, targetId);
  }
  if (inst.location === 'companion') {
    draft.players[inst.controller]!.companion = null;
  }
  const sendToOwnerDiscard = (cid: string): void => {
    const cInst = draft.instances[cid];
    if (!cInst) return;
    const cOwner = cInst.owner ?? cInst.controller;
    const ownerP = draft.players[cOwner];
    cInst.zone = null;
    cInst.slot = null;
    resetInstanceState(cInst);
    if (ownerP && !ownerP.eliminated) {
      cInst.location = 'discard';
      ownerP.discard.push(cid);
    } else {
      cInst.location = 'removed';
    }
  };
  sendToOwnerDiscard(targetId);
  // Attached cards and Поглощение stack follow their host into the discard pile (as separate cards).
  for (const attachedId of inst.attached ?? []) {
    sendToOwnerDiscard(attachedId);
  }
  for (const absorbedId of inst.absorbed ?? []) {
    sendToOwnerDiscard(absorbedId);
  }
  delete inst.attached;
  delete inst.absorbed;
  return inst;
}
