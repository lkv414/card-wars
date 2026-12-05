import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../index';
import { catalog, defaultConfig, forceToHand, handCardId, P1 } from './helpers';
import { startedMatch } from './engine.test';

const deps = { config: defaultConfig, catalog };

function ok(s: ReturnType<typeof startedMatch>, cmd: Command) {
  const res = applyCommand(s, cmd, deps);
  if (!res.ok) throw new Error(`${cmd.type}: ${res.rejected.code} — ${res.rejected.message}`);
  return res.state;
}

function fail(s: ReturnType<typeof startedMatch>, cmd: Command, code: string) {
  const res = applyCommand(s, cmd, deps);
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.rejected.code).toBe(code);
}

describe('розыгрыш карт', () => {
  it('оплачивает стоимость действиями', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'big-swamp'); // cost 2
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'big-swamp'), zone: 0 });
    expect(s.players[P1]!.actions).toBe(0);
    s = forceToHand(s, P1, 'vanilla-swamp');
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-swamp'), zone: 1 },
      'insufficient_actions',
    );
  });

  it('требует землю нужного типа', () => {
    let s = startedMatch();
    // p1: все земли — болото (без радужной), vanilla-good требует good
    s = produce(s, (d) => {
      d.players[P1]!.lands.forEach((land) => {
        land.type = 'swamp';
      });
    });
    s = forceToHand(s, P1, 'vanilla-good');
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-good'), zone: 0 },
      'land_requirement_not_met',
    );
    // радужная земля подходит под любой тип — вернём одну радужной
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.type = 'rainbow';
    });
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-good'), zone: 0 });
    expect(s.players[P1]!.zones[0]!.creature).not.toBeNull();
  });

  it('при включённой настройке anyLand разрешает разыгрывать карты без земель нужного типа', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      d.anyLand = true;
      d.players[P1]!.lands.forEach((land) => {
        land.type = 'swamp';
      });
    });
    s = forceToHand(s, P1, 'vanilla-good');
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-good'), zone: 0 });
    expect(s.players[P1]!.zones[0]!.creature).not.toBeNull();
  });

  it('перевёрнутая земля не считается типом; радужная подходит под любой тип', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      d.players[P1]!.lands.forEach((land) => {
        land.flipped = true;
      });
    });
    s = forceToHand(s, P1, 'vanilla-swamp');
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-swamp'), zone: 0 },
      'land_requirement_not_met',
    );
    // rainbow card with cost 0 requires 0 lands — playable even with all lands flipped
    s = forceToHand(s, P1, 'cheap-rainbow');
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'cheap-rainbow'), zone: 0 });
    expect(s.players[P1]!.zones[0]!.creature).not.toBeNull();
    // rainbow card with cost 1 requires 1 non-flipped land (still rejected when all lands are flipped)
    s = forceToHand(s, P1, 'spell-bolt-1');
    const paidRainbow = handCardId(s, P1, 'spell-bolt-1');
    const victim = s.players[P1]!.zones[0]!.creature!;
    fail(s, { type: 'play_card', player: P1, instanceId: paidRainbow, targets: [{ kind: 'creature', instanceId: victim }] }, 'land_requirement_not_met');
    s = produce(s, (d) => {
      d.players[P1]!.lands[3]!.flipped = false; // rainbow land unflipped
    });
    s = ok(s, { type: 'play_card', player: P1, instanceId: paidRainbow, targets: [{ kind: 'creature', instanceId: victim }] });
  });

  it('существо и строение занимают разные слоты одной зоны', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'plain-fortress');
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'plain-fortress'), zone: 0 });
    s = forceToHand(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-swamp'), zone: 0 });
    expect(s.players[P1]!.zones[0]!.building).not.toBeNull();
    expect(s.players[P1]!.zones[0]!.creature).not.toBeNull();
  });

  it('замена: старая карта уходит в сброс без смерти', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'vanilla-swamp');
    const first = handCardId(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: first, zone: 0 });
    s = forceToHand(s, P1, 'vanilla-swamp');
    const second = handCardId(s, P1, 'vanilla-swamp');
    const res = applyCommand(s, { type: 'play_card', player: P1, instanceId: second, zone: 0 }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.players[P1]!.zones[0]!.creature).toBe(second);
    expect(res.state.instances[first]!.location).toBe('discard');
    expect(res.events).toContainEqual({
      type: 'card_discarded',
      player: P1,
      instanceId: first,
      cardId: 'vanilla-swamp',
      from: 'field',
    });
    expect(res.events.some((e) => e.type === 'creature_destroyed')).toBe(false);
  });

  it('запрещено заменять зафлюпанное существо новым существом', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'vanilla-swamp');
    const first = handCardId(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: first, zone: 0 });
    s = produce(s, (d) => {
      d.instances[first]!.flipped = true;
    });
    s = forceToHand(s, P1, 'vanilla-swamp');
    const second = handCardId(s, P1, 'vanilla-swamp');
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: second, zone: 0 },
      'invalid_target',
    );
  });

  it('замороженная земля: розыгрыш только после сброса карты с руки', () => {
    let s = startedMatch();
    // мороз ставится тест-манипуляцией (заморозка даётся способностями — docs/TECH.md № 2)
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.frozen = true;
    });
    // ход p1: без сброса — отказ
    s = forceToHand(s, P1, 'vanilla-swamp');
    const target = handCardId(s, P1, 'vanilla-swamp');
    const sacrifice = s.players[P1]!.hand.find((i) => i !== target)!;
    fail(s, { type: 'play_card', player: P1, instanceId: target, zone: 0 }, 'land_frozen');
    // со сбросом — мороз снят, карта сыграна
    s = ok(s, { type: 'play_card', player: P1, instanceId: target, zone: 0, unfreezeWith: sacrifice });
    expect(s.players[P1]!.lands[0]!.frozen).toBe(false);
    expect(s.instances[sacrifice]!.location).toBe('discard');
    expect(s.players[P1]!.zones[0]!.creature).toBe(target);
  });

  it('отдельный сброс с руки снимает мороз с указанной земли', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      d.players[P1]!.lands[1]!.frozen = true;
    });
    const card = s.players[P1]!.hand[0]!;
    fail(
      s,
      { type: 'discard_from_hand', player: P1, instanceId: card, unfreezeZone: 2 },
      'zone_not_frozen',
    );
    s = ok(s, { type: 'discard_from_hand', player: P1, instanceId: card, unfreezeZone: 1 });
    expect(s.players[P1]!.lands[1]!.frozen).toBe(false);
    expect(s.instances[card]!.location).toBe('discard');
  });

  it('сброс своей карты с поля запрещён по правилам, но разрешён при simplifiedDiscard', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'vanilla-swamp');
    const id = handCardId(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: id, zone: 2 });
    fail(s, { type: 'discard_from_field', player: P1, instanceId: id }, 'discard_not_allowed');
    s = produce(s, (d) => {
      d.simplifiedDiscard = true;
    });
    s = ok(s, { type: 'discard_from_field', player: P1, instanceId: id });
    expect(s.players[P1]!.zones[2]!.creature).toBeNull();
    expect(s.instances[id]!.location).toBe('discard');
  });

  it('упрощённый сброс разрешает снимать мороз картой с другой зоны (по правилам — только с руки)', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'vanilla-swamp');
    const sacrifice = handCardId(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: sacrifice, zone: 1 });
    s = forceToHand(s, P1, 'vanilla-swamp');
    const onFrozen = handCardId(s, P1, 'vanilla-swamp');
    s = ok(s, { type: 'play_card', player: P1, instanceId: onFrozen, zone: 0 });
    s = forceToHand(s, P1, 'vanilla-swamp');
    const incoming = handCardId(s, P1, 'vanilla-swamp');
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.frozen = true;
      d.players[P1]!.lands[0]!.iceTokens = 1;
      d.players[P1]!.actions = 4;
    });

    // По правилам (simplifiedDiscard = false) нельзя сбрасывать с поля и нельзя снимать мороз картой с поля
    fail(
      s,
      { type: 'discard_from_field', player: P1, instanceId: sacrifice, unfreezeZone: 0 },
      'discard_not_allowed',
    );
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: incoming, zone: 0, unfreezeWith: sacrifice },
      'unfreeze_card_invalid',
    );

    // При simplifiedDiscard = true упрощённый сброс с другой зоны работает
    s = produce(s, (d) => {
      d.simplifiedDiscard = true;
    });

    // Нельзя снять мороз с зоны картой, стоящей на этой же зоне
    fail(
      s,
      { type: 'discard_from_field', player: P1, instanceId: onFrozen, unfreezeZone: 0 },
      'unfreeze_card_invalid',
    );
    // Сброс с не-замороженной зоны 1, но ошибка по незамороженной зоне
    fail(
      s,
      { type: 'discard_from_field', player: P1, instanceId: sacrifice, unfreezeZone: 2 },
      'zone_not_frozen',
    );
    // Успешный сброс существа с зоны 1 снимает мороз с зоны 0
    const sAfterFieldUnfreeze = ok(s, {
      type: 'discard_from_field',
      player: P1,
      instanceId: sacrifice,
      unfreezeZone: 0,
    });
    expect(sAfterFieldUnfreeze.players[P1]!.lands[0]!.frozen).toBe(false);
    expect(sAfterFieldUnfreeze.players[P1]!.lands[0]!.iceTokens).toBe(0);
    expect(sAfterFieldUnfreeze.players[P1]!.zones[1]!.creature).toBeNull();
    expect(sAfterFieldUnfreeze.instances[sacrifice]!.location).toBe('discard');

    // Через play_card { unfreezeWith } — тоже разрешено с другой зоны, запрещено с той же
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: incoming, zone: 0, unfreezeWith: onFrozen },
      'unfreeze_card_invalid',
    );
    const sAfterPlayUnfreeze = ok(s, {
      type: 'play_card',
      player: P1,
      instanceId: incoming,
      zone: 0,
      unfreezeWith: sacrifice,
    });
    expect(sAfterPlayUnfreeze.players[P1]!.lands[0]!.frozen).toBe(false);
    expect(sAfterPlayUnfreeze.players[P1]!.lands[0]!.iceTokens).toBe(0);
    expect(sAfterPlayUnfreeze.players[P1]!.zones[1]!.creature).toBeNull();
    expect(sAfterPlayUnfreeze.players[P1]!.zones[0]!.creature).toBe(incoming);
    expect(sAfterPlayUnfreeze.instances[sacrifice]!.location).toBe('discard');
    expect(sAfterPlayUnfreeze.instances[onFrozen]!.location).toBe('discard');
  });

  it('цветная карта за 0 действий требует ≥ 1 открытую землю своего типа', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      d.players[P1]!.lands.forEach((land) => {
        land.flipped = true;
      });
    });
    s = forceToHand(s, P1, 'vanilla-swamp');
    const swampId = handCardId(s, P1, 'vanilla-swamp');
    // Заклинание со стоимостью 0 типа swamp тоже требует ≥ 1 открытую землю swamp
    s = forceToHand(s, P1, 'spell-swamp-0');
    fail(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'spell-swamp-0') }, 'land_requirement_not_met');
    // Снизим эффективную стоимость существа до 0 (как при скидке/бесплатном розыгрыше)
    s = produce(s, (d) => {
      d.discounts.push({ player: P1, cardType: 'creature', amount: -2, grantedOnTurn: d.turn });
    });
    fail(s, { type: 'play_card', player: P1, instanceId: swampId, zone: 0 }, 'land_requirement_not_met');
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.flipped = false;
    });
    s = ok(s, { type: 'play_card', player: P1, instanceId: swampId, zone: 0 });
    expect(s.players[P1]!.zones[0]!.creature).toBe(swampId);
  });

  it('строение можно разыграть и заменить на замороженной земле без сброса карты', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.frozen = true;
      d.players[P1]!.lands[0]!.iceTokens = 1;
    });
    s = forceToHand(s, P1, 'plain-fortress');
    const b1 = handCardId(s, P1, 'plain-fortress');
    s = ok(s, { type: 'play_card', player: P1, instanceId: b1, zone: 0 });
    expect(s.players[P1]!.zones[0]!.building).toBe(b1);
    expect(s.players[P1]!.lands[0]!.frozen).toBe(true);
    s = forceToHand(s, P1, 'plain-fortress');
    const b2 = handCardId(s, P1, 'plain-fortress');
    s = ok(s, { type: 'play_card', player: P1, instanceId: b2, zone: 0 });
    expect(s.players[P1]!.zones[0]!.building).toBe(b2);
  });

  it('сброс с руки без разморозки запрещён по правилам, но разрешён при simplifiedDiscard', () => {
    let s = startedMatch();
    s = forceToHand(s, P1, 'vanilla-swamp');
    const cardInHand = handCardId(s, P1, 'vanilla-swamp');
    fail(s, { type: 'discard_from_hand', player: P1, instanceId: cardInHand }, 'discard_not_allowed');
    s = produce(s, (d) => {
      d.simplifiedDiscard = true;
    });
    s = ok(s, { type: 'discard_from_hand', player: P1, instanceId: cardInHand });
    expect(s.instances[cardInHand]!.location).toBe('discard');
  });

  it('парные карты в этом режиме играть нельзя', () => {
    let s = startedMatch();
    s = produce(s, (d) => {
      const p = d.players[P1]!;
      const deckId = p.deck[0]!;
      p.deck.splice(0, 1);
      d.instances[deckId]!.cardId = 'companion-pair';
      d.instances[deckId]!.location = 'hand';
      p.hand.push(deckId);
    });
    fail(
      s,
      { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'companion-pair'), zone: 0 },
      'invalid_card_type',
    );
  });
});
