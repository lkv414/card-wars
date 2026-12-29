import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import type { CardData, MatchState } from '../types';
import {
  buildDeck,
  catalog as baseCatalog,
  defaultConfig,
  makeSetup,
  mustOk,
  P1,
  P1_POOL,
  P2,
  P2_POOL,
} from './helpers';

const pharaohDragon: CardData = {
  id: 'w2c-pharaoh',
  name: 'Фараон-дракон тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 6,
  defense: 6,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'pharaoh_dragon_swap_deck_discard', text: 'Обменяй сброс и колоду.' },
  ],
};

const buffedPotion: CardData = {
  id: 'w2c-buffed-potion',
  name: 'Накаченное зелье тест',
  type: 'spell',
  landType: 'good',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'buffed_potion_heal_and_draw', targets: [{ kind: 'any_creature' }], text: 'Лечит 2, +2 АТК, добор при >=5.' },
  ],
};

const chronosDrake: CardData = {
  id: 'w2c-chronos',
  name: 'Временной Дрейк тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 0,
  defense: 8,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'chronos_drake_mill_creatures', targets: [{ kind: 'any_player' }], text: 'Раскрой 5, сбрось существ, +⚔.' },
  ],
};

const crocOStretch: CardData = {
  id: 'w2c-croc',
  name: 'КрокОтреч тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 3,
  defense: 4,
  abilities: [
    { kind: 'passive', trigger: 'on_card_discarded', mechanic: 'croc_o_stretch_discard_bonus', text: '+1 действие в свой ход / +1 карта в чужой.' },
  ],
};

const duneBuggy: CardData = {
  id: 'w2c-dune-buggy',
  name: 'Дюнный жук тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 3,
  defense: 1,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', optional: true, mechanic: 'dune_buggy_reveal_play', text: 'Раскрой верхнюю, не песок — бесплатно.' },
  ],
};

const bullStatue: CardData = {
  id: 'w2c-bull',
  name: 'Изваяние быка тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'bull_statue_buff_draw', targets: [{ kind: 'any_creature' }], text: '+1 АТК; при >=2 ⚔ добор 1.' },
  ],
};

const mathPotion: CardData = {
  id: 'w2c-math-potion',
  name: 'Математическое зелье тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'mathematical_potion_draw_top', text: 'Возьми 3, положи 1 наверх.' },
  ],
};

const moltenRitualist: CardData = {
  id: 'w2c-ritualist',
  name: 'Расплавленный ритуалист тест',
  type: 'creature',
  landType: 'lava',
  cost: 0,
  attack: 2,
  defense: 4,
  abilities: [
    { kind: 'active', cost: 0, mechanic: 'molten_ritualist_draw', text: 'Все с <=1 картой берут 1.' },
  ],
};

const swampStalker: CardData = {
  id: 'w2c-stalker',
  name: 'Тинато крадущийся тест',
  type: 'creature',
  landType: 'swamp',
  cost: 1,
  attack: 3,
  defense: 2,
  abilities: [
    { kind: 'passive', trigger: 'on_card_discarded', optional: true, mechanic: 'swamp_stalker_on_discard_play', text: 'При сбросе можно сыграть бесплатно.' },
  ],
};

const nurse: CardData = {
  id: 'w2c-nurse',
  name: 'Медсестра тест',
  type: 'creature',
  landType: 'good',
  cost: 0,
  attack: 2,
  defense: 7,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', optional: true, mechanic: 'nurse_reveal_heal', targets: [{ kind: 'any_player' }], text: 'Раскрой заклинания; +2 HP за каждое.' },
  ],
};

const swampCyclone: CardData = {
  id: 'w2c-cyclone',
  name: 'Болотный циклон тест',
  type: 'spell',
  landType: 'swamp',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'swamp_cyclone_recycle', text: '2 в руку, остаток под низ, удали себя.' },
  ],
};

const swampGas: CardData = {
  id: 'w2c-gas',
  name: 'Болотный газ тест',
  type: 'spell',
  landType: 'swamp',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'swamp_gas_damage_discard', targets: [{ kind: 'any_creature' }], text: '3 урона; при смерти владелец сбрасывает 1.' },
  ],
};

const renegade: CardData = {
  id: 'w2c-renegade',
  name: 'Трясинаки ренегат тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 4,
  defense: 10,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'renegade_discard_hand', text: 'Сбрось всю руку.' },
  ],
};

const unicornChaos: CardData = {
  id: 'w2c-unicorn',
  name: 'Единорожий хаос тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 1,
  defense: 9,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'unicorn_chaos_bottom_mill', targets: [{ kind: 'any_player' }], text: 'Раскрой 4 снизу.' },
    { kind: 'passive', trigger: 'on_death', mechanic: 'unicorn_chaos_death_recycle', text: 'При смерти под низ колоды.' },
  ],
};

const extraCards: CardData[] = [
  pharaohDragon, buffedPotion, chronosDrake, crocOStretch, duneBuggy, bullStatue,
  mathPotion, moltenRitualist, swampStalker, nurse, swampCyclone, swampGas, renegade, unicornChaos,
];

const catalog: CardCatalog = {
  getCard: (id) => extraCards.find((c) => c.id === id) ?? baseCatalog.getCard(id),
  getHero: baseCatalog.getHero,
};

const deps = { config: defaultConfig, catalog };

function makeStarted(): MatchState {
  const { state } = createMatch(deps, {
    ...makeSetup(),
    simplifiedDiscard: true,
    players: [
      { id: P1, nickname: 'P1', heroId: 'hero-bimo', deck: buildDeck(P1_POOL), lands: ['swamp', 'sand', 'good', 'corn'] },
      { id: P2, nickname: 'P2', heroId: 'hero-bimo', deck: buildDeck(P2_POOL), lands: ['swamp', 'corn', 'corn', 'corn'] },
    ],
  });
  return produce(state, (d) => {
    d.status = 'running';
    d.phase = 'main';
    d.round = 2;
    d.turn = 3;
    d.activePlayers = [P1];
    d.activePlayer = P1;
    d.players[P1]!.actions = 2;
    d.players[P2]!.actions = 2;
  });
}

function putField(state: MatchState, pid: string, zone: number, id: string, cardId: string): MatchState {
  return produce(state, (d) => {
    d.instances[id] = {
      id, cardId, owner: pid, controller: pid, location: 'field', zone, slot: 'creature',
      damage: 0, bonusAttack: 0, bonusDefense: 0, shield: 0, flipped: false, playedTurn: 1,
    };
    d.players[pid]!.zones[zone]!.creature = id;
  });
}

function putHand(state: MatchState, pid: string, id: string, cardId: string): MatchState {
  return produce(state, (d) => {
    d.instances[id] = {
      id, cardId, owner: pid, controller: pid, location: 'hand', zone: null, slot: null,
      damage: 0, bonusAttack: 0, bonusDefense: 0, shield: 0, flipped: false, playedTurn: 0,
    };
    d.players[pid]!.hand.push(id);
  });
}

function putDiscard(state: MatchState, pid: string, id: string, cardId: string): MatchState {
  return produce(state, (d) => {
    d.instances[id] = {
      id, cardId, owner: pid, controller: pid, location: 'discard', zone: null, slot: null,
      damage: 0, bonusAttack: 0, bonusDefense: 0, shield: 0, flipped: false, playedTurn: 0,
    };
    d.players[pid]!.discard.push(id);
  });
}

describe('wave 2c deck & discard expansion mechanics', () => {
  it('pharaoh-dragon swaps deck and discard and updates instance locations', () => {
    let s = putHand(makeStarted(), P1, 'ph-1', pharaohDragon.id);
    s = putDiscard(s, P1, 'd-1', 'vanilla-corn');
    s = putDiscard(s, P1, 'd-2', 'vanilla-swamp');
    const deckSizeBefore = s.players[P1]!.deck.length;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ph-1', zone: 1 }, deps));
    expect(s.players[P1]!.deck.length).toBe(2);
    expect(s.players[P1]!.discard.length).toBe(deckSizeBefore);
    expect(s.instances['d-1']!.location).toBe('deck');
  });

  it('buffed-potion heals 2, adds +2 ATK, and draws 1 when attack >= 5', () => {
    let s = putField(makeStarted(), P1, 0, 'c1', 'vanilla-corn'); // 3/7
    s = produce(s, (d) => { d.instances['c1']!.damage = 3; });
    s = putHand(s, P1, 'bp-1', buffedPotion.id);
    const handBefore = s.players[P1]!.hand.length - 1;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'bp-1', targets: [{ kind: 'creature', instanceId: 'c1' }] }, deps));
    expect(s.instances['c1']!.damage).toBe(1);
    expect(s.instances['c1']!.bonusAttack).toBe(2);
    expect(s.players[P1]!.hand.length).toBe(handBefore + 1);
  });

  it('chronos-drake reveals top 5, discards creatures, puts non-creatures back, gains +⚔ per creature', () => {
    let s = putHand(makeStarted(), P1, 'cd-1', chronosDrake.id);
    s = produce(s, (d) => {
      const top5 = d.players[P2]!.deck.slice(0, 5);
      d.instances[top5[0]!]!.cardId = 'vanilla-corn';
      d.instances[top5[1]!]!.cardId = 'spell-plain';
      d.instances[top5[2]!]!.cardId = 'vanilla-swamp';
      d.instances[top5[3]!]!.cardId = 'spell-plain';
      d.instances[top5[4]!]!.cardId = 'vanilla-sand';
    });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'cd-1', zone: 0 }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } }, deps));
    expect(s.instances['cd-1']!.bonusAttack).toBe(3);
    expect(s.players[P2]!.discard.length).toBe(3);
  });

  it('croc-o-stretch gives +1 action when discarded on own turn and draws 1 on opponent turn', () => {
    let s = putHand(makeStarted(), P1, 'cr-1', crocOStretch.id);
    const actsBefore = s.players[P1]!.actions;
    s = mustOk(applyCommand(s, { type: 'discard_from_hand', player: P1, instanceId: 'cr-1' }, deps));
    expect(s.players[P1]!.actions).toBe(actsBefore + 1);

    let s2 = putField(makeStarted(), P2, 0, 'fragile', 'vanilla-sand');
    s2 = produce(s2, (d) => { d.instances['fragile']!.damage = 2; d.players[P2]!.hand = []; });
    s2 = putHand(s2, P2, 'cr-2', crocOStretch.id);
    s2 = putHand(s2, P1, 'sg-x', swampGas.id);
    s2 = mustOk(applyCommand(s2, { type: 'play_card', player: P1, instanceId: 'sg-x', targets: [{ kind: 'creature', instanceId: 'fragile' }] }, deps));
    s2 = mustOk(applyCommand(s2, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: 'cr-2' }] } }, deps));
    expect(s2.players[P2]!.hand.length).toBe(1);
  });

  it('dune-buggy reveals top card and arms free play if non-sand', () => {
    let s = putHand(makeStarted(), P1, 'db-1', duneBuggy.id);
    const topId = s.players[P1]!.deck[0]!;
    s = produce(s, (d) => { d.instances[topId]!.cardId = 'vanilla-corn'; });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'db-1', zone: 1 }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(s.players[P1]!.hand).toContain(topId);
    expect(s.armedFreePlays.some((a) => a.instanceId === topId)).toBe(true);
  });

  it('bull-statue grants +1 ATK and draws when bonusAttack reaches 2', () => {
    let s = putField(makeStarted(), P1, 0, 'c1', 'vanilla-corn');
    s = putHand(s, P1, 'b1', bullStatue.id);
    s = putHand(s, P1, 'b2', bullStatue.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'b1', targets: [{ kind: 'creature', instanceId: 'c1' }] }, deps));
    const handBefore = s.players[P1]!.hand.length - 1;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'b2', targets: [{ kind: 'creature', instanceId: 'c1' }] }, deps));
    expect(s.instances['c1']!.bonusAttack).toBe(2);
    expect(s.players[P1]!.hand.length).toBe(handBefore + 1);
  });

  it('mathematical-potion draws 3 then puts 1 chosen hand card on top of deck', () => {
    let s = putHand(makeStarted(), P1, 'mp-1', mathPotion.id);
    const startHand = s.players[P1]!.hand.length - 1;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'mp-1' }, deps));
    expect(s.pending).not.toBeNull();
    const putId = s.players[P1]!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: putId }] } }, deps));
    expect(s.players[P1]!.hand.length).toBe(startHand + 2);
    expect(s.players[P1]!.deck[0]).toBe(putId);
  });

  it('molten-ritualist draws 1 for every player with <=1 card in hand', () => {
    let s = putField(makeStarted(), P1, 0, 'mr-1', moltenRitualist.id);
    s = produce(s, (d) => { d.players[P1]!.hand = []; });
    const p2Hand = s.players[P2]!.hand.length;
    s = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: 'mr-1' }, deps));
    expect(s.players[P1]!.hand.length).toBe(1);
    expect(s.players[P2]!.hand.length).toBe(p2Hand);
  });

  it('swamp-stalker returns to hand with armed free play when discarded', () => {
    let s = putHand(makeStarted(), P1, 'st-1', swampStalker.id);
    s = mustOk(applyCommand(s, { type: 'discard_from_hand', player: P1, instanceId: 'st-1' }, deps));
    expect(s.pending).not.toBeNull();
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(s.players[P1]!.hand).toContain('st-1');
    expect(s.armedFreePlays.some((a) => a.instanceId === 'st-1')).toBe(true);
  });

  it('nurse reveals spells in hand and heals chosen player 2 per spell', () => {
    let s = produce(makeStarted(), (d) => { d.players[P1]!.hand = []; d.players[P1]!.lives = 15; });
    s = putHand(s, P1, 'n-1', nurse.id);
    s = putHand(s, P1, 'sp-a', 'spell-plain');
    s = putHand(s, P1, 'sp-b', 'spell-plain');
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'n-1', zone: 2 }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P1 }] } }, deps));
    expect(s.players[P1]!.lives).toBe(19);
  });

  it('swamp-cyclone returns 2 from discard, puts rest on bottom of deck, and banishes self', () => {
    let s = putHand(makeStarted(), P1, 'sc-1', swampCyclone.id);
    s = putDiscard(s, P1, 'd1', 'vanilla-corn');
    s = putDiscard(s, P1, 'd2', 'vanilla-corn');
    s = putDiscard(s, P1, 'd3', 'vanilla-corn');
    const handBefore = s.players[P1]!.hand.length - 1;
    const deckBefore = s.players[P1]!.deck.length;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sc-1' }, deps));
    expect(s.instances['sc-1']!.location).toBe('removed');
    expect(s.players[P1]!.hand.length).toBe(handBefore + 2);
    expect(s.players[P1]!.deck.length).toBe(deckBefore + 1);
    expect(s.players[P1]!.discard.length).toBe(0);
  });

  it('swamp-gas deals 3 damage and forces victim owner to discard 1 if killed', () => {
    let s = putField(makeStarted(), P2, 0, 'fragile', 'vanilla-sand'); // 4/4
    s = produce(s, (d) => { d.instances['fragile']!.damage = 2; });
    s = putHand(s, P1, 'sg-1', swampGas.id);
    const p2Hand = s.players[P2]!.hand.length;
    const discId = s.players[P2]!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sg-1', targets: [{ kind: 'creature', instanceId: 'fragile' }] }, deps));
    expect(s.pending?.player).toBe(P2);
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: discId }] } }, deps));
    expect(s.players[P2]!.hand.length).toBe(p2Hand - 1);
  });

  it('renegade discards entire hand on entry', () => {
    let s = putHand(makeStarted(), P1, 'rn-1', renegade.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'rn-1', zone: 0 }, deps));
    expect(s.players[P1]!.hand.length).toBe(0);
  });

  it('unicorn-chaos mills creatures from bottom 4 and returns self to bottom of deck on death', () => {
    let s = putHand(makeStarted(), P1, 'uc-1', unicornChaos.id);
    s = produce(s, (d) => {
      const bot4 = d.players[P2]!.deck.slice(-4);
      d.instances[bot4[0]!]!.cardId = 'vanilla-corn';
      d.instances[bot4[1]!]!.cardId = 'spell-plain';
      d.instances[bot4[2]!]!.cardId = 'vanilla-swamp';
      d.instances[bot4[3]!]!.cardId = 'spell-plain';
    });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'uc-1', zone: 0 }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } }, deps));
    expect(s.players[P2]!.discard.length).toBe(2);
    // Kill uc-1 in combat -> returns to bottom of P1 deck
    s = putField(s, P2, 3, 'killer', 'big-swamp'); // 5/10 facing zone 0
    s = produce(s, (d) => { d.instances['uc-1']!.damage = 5; });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.instances['uc-1']!.location).toBe('deck');
    expect(s.players[P1]!.deck[s.players[P1]!.deck.length - 1]).toBe('uc-1');
  });
});
