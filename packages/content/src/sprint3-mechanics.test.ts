import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  createMatch,
  MECHANICS,
  type CardCatalog,
  type GameConfig,
} from '@card-wars/domain';
import { cards, catalog, deckPresets, heroes } from './index';

const config: GameConfig = {
  startingLives: 25,
  teamStartingLives: 40,
  teamSize: 2,
  minPlayers: 2,
  maxPlayers: 4,
  deckSize: 40,
  startingHandSize: 5,
  mulliganCount: 1,
  actionsPerTurn: 2,
  landsPerPlayer: 4,
  landRequirementPerCard: 1,
  freeDrawsPerTurn: 1,
  extraDrawCost: 1,
  companionMaxInPlay: 1,
  copyLimit: 3,
};

const deps = {
  config,
  catalog: catalog as CardCatalog,
};

function mustOk<T extends { ok: boolean }>(res: T): Extract<T, { ok: true }> {
  if (!res.ok) throw new Error(`Expected ok, got ${JSON.stringify(res)}`);
  return res as Extract<T, { ok: true }>;
}

describe('sprint 3 mechanics completeness', () => {
  it('every mechanic referenced in cards and heroes is registered in MECHANICS', () => {
    const missing: string[] = [];
    for (const card of cards) {
      for (const ab of card.abilities ?? []) {
        if (ab.mechanic && !MECHANICS[ab.mechanic]) {
          missing.push(`card:${card.id}:${ab.mechanic}`);
        }
      }
    }
    for (const hero of heroes) {
      if (hero.ability?.mechanic && !MECHANICS[hero.ability.mechanic]) {
        missing.push(`hero:${hero.id}:${hero.ability.mechanic}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the_lich_sacrifice_action destroys own creature and grants 1 action', () => {
    const preset = deckPresets[0]!;
    const creatureIds = cards.filter((c) => c.type === 'creature' && c.cost <= 1 && c.landType === 'corn').slice(0, 14).map((c) => c.id);
    const deck = creatureIds.flatMap((id) => [id, id, id]).slice(0, 40);
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 123,
      players: [
        { id: 'p1', nickname: 'A', heroId: 'the-lich-599b4e0', lands: ['corn', 'corn', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p2' }, deps)).state;

    const cid = s.players.p1!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'play_card', player: 'p1', instanceId: cid, zone: 0 }, deps)).state;
    const beforeActions = s.players.p1!.actions;
    s = mustOk(
      applyCommand(
        s,
        { type: 'hero_ability', player: 'p1', targets: [{ kind: 'creature', instanceId: cid }] },
        deps,
      ),
    ).state;
    expect(s.players.p1!.zones[0]!.creature).toBeNull();
    expect(s.players.p1!.actions).toBe(beforeActions + 1);
  });

  it('play_restriction blocks bone-wand without a swamp creature', () => {
    const preset = deckPresets[0]!;
    const deck = ['bone-wand-afea2ab', ...preset.deck.slice(1)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 42,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['swamp', 'corn', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    let wandId = s.players.p1!.hand.find((id) => s.instances[id]!.cardId === 'bone-wand-afea2ab');
    if (!wandId) {
      s = JSON.parse(JSON.stringify(s));
      wandId = s.players.p1!.deck.find((id) => s.instances[id]!.cardId === 'bone-wand-afea2ab')!;
      s.players.p1!.deck = s.players.p1!.deck.filter((id) => id !== wandId);
      s.players.p1!.hand.push(wandId);
      s.instances[wandId]!.location = 'hand';
    }
    const res = applyCommand(
      s,
      {
        type: 'play_card',
        player: 'p1',
        instanceId: wandId,
        targets: [{ kind: 'player', playerId: 'p2' }],
      },
      deps,
    );
    expect(res.ok).toBe(false);
  });

  it('Абракаданиэль: НЕ-радужная карта сверху колоды не софтлочит игру вопросом о земле', () => {
    const preset = deckPresets[0]!;
    const nonRainbow = cards.find((c) => c.type === 'creature' && c.landType === 'corn')!;
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 1,
      players: [
        { id: 'p1', nickname: 'Абра', heroId: 'abracadaniel-8760145', lands: preset.lands, deck: preset.deck },
        { id: 'p2', nickname: 'Бот', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p2' }, deps)).state;

    // Ставим наверх колоды НЕ-радужную карту
    const topId = s.players.p1!.deck[0]!;
    s = structuredClone(s);
    s.instances[topId]!.cardId = nonRainbow.id;

    const res = mustOk(applyCommand(s, { type: 'hero_ability', player: 'p1' }, deps));
    expect(res.state.pending).toBeNull();
    expect(res.state.revealed.p1).toBeUndefined();
    expect(res.state.players.p1!.deck[0]).toBe(topId);
    expect(res.events.some((e) => e.type === 'cards_revealed')).toBe(true);
  });

  it('Абракаданиэль: радужное заклинание играется без вопроса о земле, а радужное существо — только на свободную зону', () => {
    const preset = deckPresets[0]!;
    const rainbowSpell = cards.find((c) => c.type === 'spell' && c.landType === 'rainbow' && (c.abilities?.[0]?.targets?.length ?? 0) === 0)!;
    const rainbowCreature = cards.find((c) => c.type === 'creature' && c.landType === 'rainbow' && (c.abilities?.length ?? 0) === 0) ??
      cards.find((c) => c.type === 'creature' && c.landType === 'rainbow')!;

    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 2,
      players: [
        { id: 'p1', nickname: 'Абра', heroId: 'abracadaniel-8760145', lands: preset.lands, deck: preset.deck },
        { id: 'p2', nickname: 'Бот', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p2' }, deps)).state;

    // 1) Радужное заклинание — сразу кастуется, pending не просит землю
    const sSpell = structuredClone(s);
    const topSpell = sSpell.players.p1!.deck[0]!;
    sSpell.instances[topSpell]!.cardId = rainbowSpell.id;
    const resSpell = mustOk(applyCommand(sSpell, { type: 'hero_ability', player: 'p1' }, deps));
    expect(resSpell.state.players.p1!.discard).toContain(topSpell);
    expect(resSpell.state.pending?.ask.kind).not.toBe('effect_step');

    // 2) Радужное существо — просит свою землю и ставится туда
    const sCreature = structuredClone(s);
    const topCr = sCreature.players.p1!.deck[0]!;
    sCreature.instances[topCr]!.cardId = rainbowCreature.id;
    const step1 = mustOk(applyCommand(sCreature, { type: 'hero_ability', player: 'p1' }, deps));
    expect(step1.state.pending?.ask.kind).toBe('effect_step');
    const step2 = mustOk(
      applyCommand(
        step1.state,
        { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'landscape', player: 'p1', zone: 2 }] } },
        deps,
      ),
    );
    expect(step2.state.players.p1!.zones[2]!.creature).toBe(topCr);

    // 3) Если все 4 слота существ заняты — не софтлочит
    const sFull = structuredClone(s);
    const topFull = sFull.players.p1!.deck[0]!;
    sFull.instances[topFull]!.cardId = rainbowCreature.id;
    for (let z = 0; z < 4; z++) {
      const filler = sFull.players.p1!.deck[z + 5]!;
      sFull.instances[filler]!.cardId = rainbowCreature.id;
      sFull.instances[filler]!.location = 'field';
      sFull.instances[filler]!.zone = z;
      sFull.instances[filler]!.slot = 'creature';
      sFull.players.p1!.zones[z]!.creature = filler;
    }
    const resFull = mustOk(applyCommand(sFull, { type: 'hero_ability', player: 'p1' }, deps));
    expect(resFull.state.pending).toBeNull();
  });

  it('Бобровый перекус без строений в колоде и Нейромант со стоимостью 0 не софтлочат', () => {
    const preset = deckPresets[0]!;
    const spell0 = cards.find((c) => c.type === 'spell' && c.cost === 0 && (c.abilities?.[0]?.targets?.length ?? 0) === 0)!;
    const cornCreature = cards.find((c) => c.type === 'creature' && c.landType === 'corn' && c.cost <= 1)!;
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 3,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['corn', 'blue', 'corn', 'blue'], deck: preset.deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;

    // 1) Бобровый перекус при колоде без единого строения (обязан не просить землю и не играть существо как строение!)
    const sBeaver = structuredClone(s);
    sBeaver.players.p1!.actions = 5;
    for (const id of sBeaver.players.p1!.deck) {
      sBeaver.instances[id]!.cardId = cornCreature.id;
    }
    const floopCr = sBeaver.players.p1!.deck.pop()!;
    sBeaver.instances[floopCr]!.cardId = cornCreature.id;
    sBeaver.instances[floopCr]!.location = 'field';
    sBeaver.instances[floopCr]!.zone = 0;
    sBeaver.instances[floopCr]!.slot = 'creature';
    sBeaver.players.p1!.zones[0]!.creature = floopCr;

    const snack = sBeaver.players.p1!.hand[0]!;
    sBeaver.instances[snack]!.cardId = 'beaver-snack-22da0b0';
    const deckLenBefore = sBeaver.players.p1!.deck.length;
    const resSnack = mustOk(
      applyCommand(
        sBeaver,
        { type: 'play_card', player: 'p1', instanceId: snack, targets: [{ kind: 'creature', instanceId: floopCr }] },
        deps,
      ),
    );
    expect(resSnack.state.pending).toBeNull();
    expect(resSnack.state.players.p1!.deck.length).toBe(deckLenBefore);

    // 2) Нейромант с заклинанием стоимости 0 в сбросе — разыгрывает без вопроса о земле
    let sNeuro = structuredClone(s);
    sNeuro = mustOk(applyCommand(sNeuro, { type: 'go_battle', player: 'p1' }, deps)).state;
    sNeuro = structuredClone(mustOk(applyCommand(sNeuro, { type: 'go_battle', player: 'p2' }, deps)).state);
    const neuroId = sNeuro.players.p1!.deck.pop()!;
    sNeuro.instances[neuroId]!.cardId = 'neuromancer-e9f83fb';
    sNeuro.instances[neuroId]!.location = 'field';
    sNeuro.instances[neuroId]!.zone = 0;
    sNeuro.instances[neuroId]!.slot = 'creature';
    sNeuro.players.p1!.zones[0]!.creature = neuroId;

    const discSpell = sNeuro.players.p1!.deck.pop()!;
    sNeuro.instances[discSpell]!.cardId = spell0.id;
    sNeuro.instances[discSpell]!.location = 'discard';
    sNeuro.players.p1!.discard.push(discSpell);

    const n1 = mustOk(applyCommand(sNeuro, { type: 'floop', player: 'p1', instanceId: neuroId }, deps));
    expect(n1.state.pending?.ask.kind).toBe('effect_step');
    const n2 = mustOk(
      applyCommand(
        n1.state,
        { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'card', instanceId: discSpell }] } },
        deps,
      ),
    );
    expect(n2.state.pending?.ask.kind).not.toBe('effect_step');
    expect(n2.state.castSpells).toContain(discSpell);
  });
});
