import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { countsAsTypes } from '../mechanics/modifiers';
import { computeEff } from '../stats';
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

const titanAmulet: CardData = {
  id: 'w2d-titan-amulet',
  name: 'Амулет гибели титанов тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'titan_amulet_destroy', targets: [{ kind: 'any_creature' }], text: '' }],
};

const bigBeast: CardData = {
  id: 'w2d-big-beast',
  name: 'Здоровяк тест',
  type: 'creature',
  landType: 'corn',
  cost: 1,
  attack: 5,
  defense: 8,
};

const smallBlue: CardData = {
  id: 'w2d-small-blue',
  name: 'Заяц равнинный',
  type: 'creature',
  landType: 'blue',
  cost: 1,
  attack: 1,
  defense: 6,
};

const smallCornA: CardData = {
  id: 'w2d-corn-a',
  name: 'Злой гоблин',
  type: 'creature',
  landType: 'corn',
  cost: 1,
  attack: 2,
  defense: 6,
};

const smallSand: CardData = {
  id: 'w2d-sand',
  name: 'Песочный краб',
  type: 'creature',
  landType: 'sand',
  cost: 1,
  attack: 2,
  defense: 6,
};

const chameleonCard: CardData = {
  id: 'w2d-chameleon',
  name: 'Хамелеон тест',
  type: 'creature',
  landType: 'rainbow',
  cost: 0,
  attack: 2,
  defense: 2,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_enters_play',
      mechanic: 'chameleon_choose_land',
      targets: [{ kind: 'choose_option', options: ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava'] }],
      text: '',
    },
  ],
};

const cheatsheetCard: CardData = {
  id: 'w2d-cheatsheet',
  name: 'Шпаргалка тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'cheatsheet_potion_discount', text: '' }],
};

const potionSpell: CardData = {
  id: 'w2d-potion',
  name: 'Тестовое зелье силы',
  type: 'spell',
  landType: 'rainbow',
  cost: 1,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', effect: { op: 'draw_cards', count: 1 }, text: '' },
  ],
};

const beakerCard: CardData = {
  id: 'w2d-beaker',
  name: 'Химический стакан тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 1,
  defense: 8,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_spell_cast',
      optional: true,
      conditions: [
        { kind: 'while_counter_at_most', counter: 'spell_cast', max: 1, scope: 'own' },
        { kind: 'if_payload_player_self' },
      ],
      mechanic: 'chemical_beaker_duplicate_spell',
      text: '',
    },
  ],
};

const pingSpell: CardData = {
  id: 'w2d-ping-spell',
  name: 'Тычок тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', targets: [{ kind: 'opponent_creature' }], effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 }, text: '' },
  ],
};

const cornChancellor: CardData = {
  id: 'w2d-chancellor',
  name: 'Кукуканцлер тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 3,
  defense: 10,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_enters_play',
      mechanic: 'corn_chancellor_choose_letter',
      targets: [{ kind: 'choose_option', options: ['З', 'П', 'К'] }],
      text: '',
    },
    { kind: 'passive', mechanic: 'corn_chancellor_buff', text: '' },
  ],
};

const cornFuryTotem: CardData = {
  id: 'w2d-totem',
  name: 'Тотем ярокорна тест',
  type: 'spell',
  landType: 'corn',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'corn_fury_totem_buff', targets: [{ kind: 'own_creature' }], text: '' },
    { kind: 'passive', trigger: 'on_death', conditions: [{ kind: 'if_payload_other' }], mechanic: 'corn_fury_totem_on_kill', text: '' },
  ],
};

const cornGoblinKing: CardData = {
  id: 'w2d-goblin-king',
  name: 'Король кукугоблин тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 2,
  defense: 10,
  abilities: [{ kind: 'passive', trigger: 'on_leave_play', mechanic: 'corn_goblin_king_replace', text: '' }],
};

const creepingVine: CardData = {
  id: 'w2d-vine',
  name: 'Ползущий куст тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 1,
  defense: 6,
  abilities: [{ kind: 'passive', trigger: 'start_of_turn', mechanic: 'creeping_vine_threat', text: '' }],
};

const crowBar: CardData = {
  id: 'w2d-crow-bar',
  name: 'Вороний Бар тест',
  type: 'building',
  landType: 'rainbow',
  cost: 4,
  abilities: [
    {
      kind: 'passive',
      effect: { op: 'cost_mod', self: true, amount: { kind: 'per_target', target: { kind: 'each_building' }, amount: -1 } },
      text: '',
    },
    {
      kind: 'passive',
      trigger: 'on_enters_play',
      conditions: [{ kind: 'if_payload_zone_matches_self' }, { kind: 'if_payload_creature' }],
      mechanic: 'crow_bar_buff_punish',
      text: '',
    },
  ],
};

const dirtyPlay: CardData = {
  id: 'w2d-dirty-play',
  name: 'Грязная Игра тест',
  type: 'spell',
  landType: 'sand',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'dirty_play_coinflip', targets: [{ kind: 'opponent_player' }], text: '' }],
};

const frenziedBakery: CardData = {
  id: 'w2d-bakery',
  name: 'Неистовая пекарня тест',
  type: 'building',
  landType: 'corn',
  cost: 0,
  abilities: [{ kind: 'active', cost: 0, maxUsesPerTurn: 2, mechanic: 'frenzied_bakery_bake', text: '' }],
};

const tornadoCard: CardData = {
  id: 'w2d-tornado',
  name: 'Колюще-режущее торнадо тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'cutting_tornado_token_wipe', targets: [{ kind: 'any_creature' }], text: '' }],
};

const relayRunners: CardData = {
  id: 'w2d-relay',
  name: 'Знатоки эстафеты тест',
  type: 'creature',
  landType: 'blue',
  cost: 0,
  attack: 1,
  defense: 8,
  abilities: [{ kind: 'passive', trigger: 'end_of_turn', mechanic: 'relay_runners_end_turn', text: '' }],
};

const sharpMind: CardData = {
  id: 'w2d-sharp-mind',
  name: 'Острый ум тест',
  type: 'spell',
  landType: 'blue',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'sharp_mind_buff', targets: [{ kind: 'any_creature' }], text: '' }],
};

const toolsOfTheTrade: CardData = {
  id: 'w2d-tools',
  name: 'Инструменты торговли тест',
  type: 'spell',
  landType: 'good',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'tools_of_the_trade_effect', text: '' },
    { kind: 'passive', trigger: 'on_death', conditions: [{ kind: 'if_payload_player_opponent' }], mechanic: 'tools_of_the_trade_on_kill', text: '' },
  ],
};

const willCard: CardData = {
  id: 'w2d-will',
  name: 'Завещание тест',
  type: 'spell',
  landType: 'blue',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'will_death_curse', targets: [{ kind: 'opponent_creature' }], text: '' }],
};

const honeyBadger: CardData = {
  id: 'w2d-badger',
  name: 'Медоед тест',
  type: 'creature',
  landType: 'rainbow',
  cost: 0,
  attack: 1,
  defense: 4,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'honey_badger_buff', text: '' },
    { kind: 'passive', mechanic: 'honey_badger_def_aura', text: '' },
  ],
};

const rainbowFiller: CardData = {
  id: 'w2d-rb',
  name: 'Радужный друг',
  type: 'creature',
  landType: 'rainbow',
  cost: 0,
  attack: 1,
  defense: 5,
};

const coolCone: CardData = {
  id: 'w2d-cool-cone',
  name: 'Кафе холодный рожок тест',
  type: 'building',
  landType: 'ice',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_enters_play', mechanic: 'cool_cone_cafe', text: '' }],
};

const tectonicTardigrade: CardData = {
  id: 'w2d-tardigrade',
  name: 'Тектоническая тихоходка тест',
  type: 'creature',
  landType: 'lava',
  cost: 0,
  attack: 1,
  defense: 5,
  abilities: [{ kind: 'passive', mechanic: 'tectonic_tardigrade_immunity', text: '' }],
};

const pingerCreature: CardData = {
  id: 'w2d-pinger',
  name: 'Стрелок тест',
  type: 'creature',
  landType: 'rainbow',
  cost: 0,
  attack: 1,
  defense: 5,
  abilities: [
    {
      kind: 'active',
      cost: 0,
      targets: [{ kind: 'opponent_creature' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 3 },
      text: '',
    },
  ],
};

const extras = new Map<string, CardData>(
  [
    titanAmulet, bigBeast, smallBlue, smallCornA, smallSand, chameleonCard,
    cheatsheetCard, potionSpell, beakerCard, pingSpell, cornChancellor,
    cornFuryTotem, cornGoblinKing, creepingVine, crowBar, dirtyPlay,
    frenziedBakery, tornadoCard, relayRunners, sharpMind, toolsOfTheTrade,
    willCard, honeyBadger, rainbowFiller, coolCone, tectonicTardigrade, pingerCreature,
  ].map((c) => [c.id, c]),
);

const catalog: CardCatalog = {
  getCard: (id) => extras.get(id) ?? baseCatalog.getCard(id),
  getHero: (id) => baseCatalog.getHero(id),
};

const deps = { config: defaultConfig, catalog };

function makeRunning(seed = 42): MatchState {
  const { state } = createMatch(deps, {
    ...makeSetup(),
    seed,
    players: [
      { id: P1, nickname: 'P1', heroId: 'hero-bimo', deck: buildDeck(P1_POOL), lands: ['corn', 'blue', 'sand', 'swamp'] },
      { id: P2, nickname: 'P2', heroId: 'hero-bimo', deck: buildDeck(P2_POOL), lands: ['corn', 'blue', 'sand', 'swamp'] },
    ],
  });
  return produce(state, (d) => {
    d.status = 'running';
    d.round = 2;
    d.turn = 3;
    d.activePlayers = [P1];
    d.activePlayer = P1;
    d.phase = 'main';
    d.players[P1]!.actions = 5;
    d.players[P2]!.actions = 5;
    d.players[P1]!.lands.forEach((l) => { l.type = 'rainbow'; l.flipped = false; l.frozen = false; l.iceTokens = 0; });
    d.players[P2]!.lands.forEach((l) => { l.type = 'rainbow'; l.flipped = false; l.frozen = false; l.iceTokens = 0; });
  });
}

function putInHand(d: MatchState, pid: string, cardId: string, suffix: string): string {
  const id = `test-${cardId}-${suffix}`;
  d.instances[id] = {
    id, cardId, controller: pid, owner: pid, location: 'hand', zone: null, slot: null,
    flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, burnTokens: 0, playedTurn: null,
  };
  d.players[pid]!.hand.push(id);
  return id;
}

function putOnField(d: MatchState, pid: string, cardId: string, zone: number, slot: 'creature' | 'building', suffix: string): string {
  const id = `test-${cardId}-${suffix}`;
  d.instances[id] = {
    id, cardId, controller: pid, owner: pid, location: 'field', zone, slot,
    flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, burnTokens: 0, playedTurn: 1,
  };
  if (slot === 'creature') d.players[pid]!.zones[zone]!.creature = id;
  else {
    d.players[pid]!.zones[zone]!.building = id;
    d.players[pid]!.zones[zone]!.buildings = [id];
  }
  return id;
}

describe('wave 2d movement-board mechanics', () => {
  it('amulet-gibeli-titanov destroys target creature and loses lives equal to its effective attack', () => {
    let beastId = '';
    let amuletId = '';
    const s = produce(makeRunning(), (d) => {
      beastId = putOnField(d, P2, bigBeast.id, 0, 'creature', 'b1');
      d.instances[beastId]!.bonusAttack = 2;
      amuletId = putInHand(d, P1, titanAmulet.id, 'am1');
    });
    const prevLives = s.players[P1]!.lives;
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: amuletId,
      targets: [{ kind: 'creature', instanceId: beastId }],
    }, deps));
    expect(next.players[P2]!.zones[0]!.creature).toBeNull();
    expect(next.players[P1]!.lives).toBe(prevLives - 7);
  });

  it('chameleon sets chosenLandType which countsAsTypes exposes', () => {
    let chId = '';
    const s = produce(makeRunning(), (d) => {
      chId = putInHand(d, P1, chameleonCard.id, 'ch1');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: chId, zone: 0 }, deps));
    expect(next.pending?.ask.kind).toBe('target');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'corn' }] } }, deps));
    expect(next.instances[chId]!.chosenLandType).toBe('corn');
    expect(countsAsTypes(next, deps, chId)).toContain('corn');
  });

  it('cheatsheet draws 1 and discounts next 2 potion cards by 1', () => {
    let csId = '';
    let p1Id = '';
    let p2Id = '';
    const s = produce(makeRunning(), (d) => {
      csId = putInHand(d, P1, cheatsheetCard.id, 'cs1');
      p1Id = putInHand(d, P1, potionSpell.id, 'p1');
      p2Id = putInHand(d, P1, potionSpell.id, 'p2');
    });
    const handBefore = s.players[P1]!.hand.length;
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: csId }, deps));
    expect(next.players[P1]!.hand.length).toBe(handBefore);
    expect(next.discounts.filter((d) => d.nameContains === 'зелье')).toHaveLength(2);
    const apBefore = next.players[P1]!.actions;
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: p1Id }, deps));
    expect(next.players[P1]!.actions).toBe(apBefore);
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: p2Id }, deps));
    expect(next.players[P1]!.actions).toBe(apBefore);
    expect(next.discounts.filter((d) => d.nameContains === 'зелье')).toHaveLength(0);
  });

  it('chemical-beaker duplicates first spell cast with fresh target selection', () => {
    let oppA = '';
    let oppB = '';
    let spId = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, beakerCard.id, 0, 'creature', 'bk1');
      oppA = putOnField(d, P2, bigBeast.id, 0, 'creature', 'oa');
      oppB = putOnField(d, P2, bigBeast.id, 1, 'creature', 'ob');
      spId = putInHand(d, P1, pingSpell.id, 'sp1');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: spId,
      targets: [{ kind: 'creature', instanceId: oppA }],
    }, deps));
    expect(next.instances[oppA]!.damage).toBe(2);
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: oppB }] } }, deps));
    expect(next.instances[oppB]!.damage).toBe(2);
  });

  it('corn-chancellor grants +3 ATK aura to other own creatures starting with chosen letter', () => {
    let zId = '';
    let nId = '';
    let ccId = '';
    const s = produce(makeRunning(), (d) => {
      zId = putOnField(d, P1, smallCornA.id, 1, 'creature', 'z1');
      nId = putOnField(d, P1, smallSand.id, 2, 'creature', 'n1');
      ccId = putInHand(d, P1, cornChancellor.id, 'cc1');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: ccId, zone: 0 }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'З' }] } }, deps));
    expect(computeEff(next, deps, zId).attack).toBe(5);
    expect(computeEff(next, deps, nId).attack).toBe(2);
    expect(computeEff(next, deps, ccId).attack).toBe(3);
  });

  it('corn-fury-totem buffs +2 ATK and draws 1 when that creature kills another', () => {
    let ownId = '';
    let oppId = '';
    let totemId = '';
    const s = produce(makeRunning(), (d) => {
      ownId = putOnField(d, P1, bigBeast.id, 0, 'creature', 'own');
      oppId = putOnField(d, P2, smallBlue.id, 3, 'creature', 'opp');
      totemId = putInHand(d, P1, cornFuryTotem.id, 'tot1');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: totemId,
      targets: [{ kind: 'creature', instanceId: ownId }],
    }, deps));
    expect(computeEff(next, deps, ownId).attack).toBe(7);
    const handBefore = next.players[P1]!.hand.length;
    next = mustOk(applyCommand(next, { type: 'go_battle', player: P1 }, deps));
    expect(next.instances[oppId]!.location).toBe('discard');
    expect(next.players[P1]!.hand.length).toBeGreaterThanOrEqual(handBefore + 1);
  });

  it('corn-goblin-king moves to an empty own zone when replaced', () => {
    let gkId = '';
    let repId = '';
    const s = produce(makeRunning(), (d) => {
      gkId = putOnField(d, P1, cornGoblinKing.id, 0, 'creature', 'gk1');
      repId = putInHand(d, P1, smallCornA.id, 'rep1');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: repId, zone: 0 }, deps));
    expect(next.pending?.ask.kind).toBe('target');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 2 }] } }, deps));
    expect(next.players[P1]!.zones[2]!.creature).toBe(gkId);
    expect(next.instances[gkId]!.movedThisTurn).toBe(true);
  });

  it('creeping-vine grants +3 ATK if opponent declines to discard, or cancels if opponent discards', () => {
    let vineId = '';
    const s = produce(makeRunning(), (d) => {
      vineId = putOnField(d, P2, creepingVine.id, 0, 'creature', 'v1');
    });
    const next = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(next.pending?.player).toBe(P1);
    const decline = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'keep' }] } }, deps));
    expect(computeEff(decline, deps, vineId).attack).toBe(4);

    const discStart = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'discard' }] } }, deps));
    const handCard = discStart.players[P1]!.hand[0]!;
    const discDone = mustOk(applyCommand(discStart, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: handCard }] } }, deps));
    expect(computeEff(discDone, deps, vineId).attack).toBe(1);
  });

  it('crow-bar discounts cost per building and deals 2x non-damage tokens to entering creature', () => {
    let cbId = '';
    let enterId = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P2, coolCone.id, 2, 'building', 'cb-other');
      cbId = putInHand(d, P1, crowBar.id, 'cb1');
      enterId = putInHand(d, P1, bigBeast.id, 'eb1');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: cbId, zone: 0 }, deps));
    expect(next.players[P1]!.actions).toBe(2);
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: enterId, zone: 0 }, deps));
    expect(next.pending?.ask.kind).toBe('target');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'amount', value: 3 }] } }, deps));
    expect(next.instances[enterId]!.bonusAttack).toBe(3);
    expect(next.instances[enterId]!.damage).toBe(6);
  });

  it('dirty-play flips a coin, applies action delta or +1 AP, and banishes itself', () => {
    let dpId = '';
    const s = produce(makeRunning(1), (d) => {
      dpId = putInHand(d, P1, dirtyPlay.id, 'dp1');
    });
    const apBefore = s.players[P1]!.actions;
    const res = applyCommand(s, {
      type: 'play_card', player: P1, instanceId: dpId,
      targets: [{ kind: 'player', playerId: P2 }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.instances[dpId]!.location).toBe('removed');
    const coinEvt = res.events.find((e) => e.type === 'coin_flipped');
    expect(coinEvt).toBeDefined();
    if (coinEvt?.type === 'coin_flipped' && coinEvt.result === 'heads') {
      expect(res.state.players[P2]!.nextTurnActionDelta).toBe(-1);
    } else {
      expect(res.state.players[P1]!.actions).toBe(apBefore + 1);
    }
  });

  it('frenzied-bakery bakes damage token without flipping then floops to deal stacked damage', () => {
    let bkId = '';
    let oppId = '';
    const s = produce(makeRunning(), (d) => {
      bkId = putOnField(d, P1, frenziedBakery.id, 0, 'building', 'bk1');
      oppId = putOnField(d, P2, bigBeast.id, 3, 'creature', 'opp1');
    });
    const handCard = s.players[P1]!.hand[0]!;
    let next = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: bkId }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'bake' }] } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: handCard }] } }, deps));
    expect(next.instances[bkId]!.damage).toBe(1);
    expect(next.instances[bkId]!.flipped).toBe(false);
    next = mustOk(applyCommand(next, { type: 'floop', player: P1, instanceId: bkId }, deps));
    expect(next.instances[bkId]!.flipped).toBe(true);
    expect(next.instances[oppId]!.damage).toBe(1);
  });

  it('cutting-tornado wipes all non-damage tokens and deals 2x removed damage', () => {
    let srcId = '';
    let targetId = '';
    let torId = '';
    const s = produce(makeRunning(), (d) => {
      srcId = putOnField(d, P1, bigBeast.id, 0, 'creature', 't1');
      targetId = putOnField(d, P2, bigBeast.id, 0, 'creature', 't2');
      d.instances[srcId]!.bonusAttack = 2;
      d.instances[srcId]!.shield = 1;
      d.players[P2]!.lands[0]!.iceTokens = 1;
      d.players[P2]!.lands[0]!.frozen = true;
      torId = putInHand(d, P1, tornadoCard.id, 'tor1');
    });
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: torId,
      targets: [{ kind: 'creature', instanceId: targetId }],
    }, deps));
    expect(next.instances[srcId]!.bonusAttack).toBe(0);
    expect(next.instances[srcId]!.shield).toBe(0);
    expect(next.players[P2]!.lands[0]!.iceTokens).toBe(0);
    // 2 ATK + 1 shield + 1 ice = 4 tokens wiped -> 8 damage kills 8-DEF bigBeast
    expect(next.instances[targetId]!.location).toBe('discard');
  });

  it('relay-runners draws 1 at end_of_turn when >= 2 non-blue creatures were played', () => {
    let c1 = '';
    let c2 = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, relayRunners.id, 0, 'creature', 'rr1');
      c1 = putInHand(d, P1, smallCornA.id, 'c1');
      c2 = putInHand(d, P1, smallSand.id, 'c2');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: c1, zone: 1 }, deps));
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: c2, zone: 2 }, deps));
    const handBeforeBattle = next.players[P1]!.hand.length;
    next = mustOk(applyCommand(next, { type: 'go_battle', player: P1 }, deps));
    expect(next.players[P1]!.hand.length).toBe(handBeforeBattle + 1);
  });

  it('sharp-mind adds 1 + other hand cards as permanent attack tokens', () => {
    let targetId = '';
    let smId = '';
    const s = produce(makeRunning(), (d) => {
      targetId = putOnField(d, P1, smallBlue.id, 0, 'creature', 'sm-t');
      smId = putInHand(d, P1, sharpMind.id, 'sm1');
    });
    const otherHand = s.players[P1]!.hand.length - 1;
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: smId,
      targets: [{ kind: 'creature', instanceId: targetId }],
    }, deps));
    expect(next.instances[targetId]!.bonusAttack).toBe(1 + otherHand);
  });

  it('tools-of-the-trade buffs own creatures +1 ATK and heals 2 for kills before and after cast', () => {
    let ownId = '';
    let oppId = '';
    let toolId = '';
    let killId = '';
    const s = produce(makeRunning(), (d) => {
      ownId = putOnField(d, P1, bigBeast.id, 0, 'creature', 'own');
      oppId = putOnField(d, P2, smallBlue.id, 0, 'creature', 'opp');
      d.players[P1]!.lives = 15;
      d.turnCounters[`creature_died:${P2}`] = 1;
      toolId = putInHand(d, P1, toolsOfTheTrade.id, 'tl1');
      killId = putInHand(d, P1, titanAmulet.id, 'kill1');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: toolId }, deps));
    expect(computeEff(next, deps, ownId).attack).toBe(6);
    expect(next.players[P1]!.lives).toBe(17);
    next = mustOk(applyCommand(next, {
      type: 'play_card', player: P1, instanceId: killId,
      targets: [{ kind: 'creature', instanceId: oppId }],
    }, deps));
    expect(next.players[P1]!.lives).toBe(18);
  });

  it('will attaches to opponent creature and deals 4 damage to opponent when that creature dies', () => {
    let oppId = '';
    let willId = '';
    let killId = '';
    const s = produce(makeRunning(), (d) => {
      oppId = putOnField(d, P2, smallBlue.id, 0, 'creature', 'will-t');
      willId = putInHand(d, P1, willCard.id, 'w1');
      killId = putInHand(d, P1, titanAmulet.id, 'wk');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: willId,
      targets: [{ kind: 'creature', instanceId: oppId }],
    }, deps));
    expect(next.instances[oppId]!.attached).toContain(willId);
    const p2LivesBefore = next.players[P2]!.lives;
    next = mustOk(applyCommand(next, {
      type: 'play_card', player: P1, instanceId: killId,
      targets: [{ kind: 'creature', instanceId: oppId }],
    }, deps));
    expect(next.players[P2]!.lives).toBe(p2LivesBefore - 4);
  });

  it('megoeg gains +4 ATK tokens with 3 other rainbow creatures and +1 DEF per ATK token', () => {
    let bId = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, rainbowFiller.id, 0, 'creature', 'r0');
      putOnField(d, P1, rainbowFiller.id, 1, 'creature', 'r1');
      putOnField(d, P1, rainbowFiller.id, 2, 'creature', 'r2');
      bId = putInHand(d, P1, honeyBadger.id, 'hb1');
    });
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: bId, zone: 3 }, deps));
    expect(next.instances[bId]!.bonusAttack).toBe(4);
    expect(computeEff(next, deps, bId).defense).toBe(8);
  });

  it('cool-cone freezes only facing opponent land and forces extra discard on unfreeze', () => {
    let ccId = '';
    const s = produce(makeRunning(), (d) => {
      ccId = putInHand(d, P1, coolCone.id, 'cc-b');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: ccId, zone: 0 }, deps));
    expect(next.players[P1]!.lands[0]!.frozen).toBe(false);
    expect(next.players[P2]!.lands[3]!.frozen).toBe(true);
    next = mustOk(applyCommand(next, { type: 'go_battle', player: P1 }, deps));
    const disc1 = next.players[P2]!.hand[0]!;
    next = mustOk(applyCommand(next, {
      type: 'discard_from_hand', player: P2, instanceId: disc1, unfreezeZone: 3,
    }, deps));
    expect(next.pending?.player).toBe(P2);
    expect(next.pending?.ask.kind).toBe('target');
    const disc2 = next.players[P2]!.hand[0]!;
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: disc2 }] } }, deps));
    expect(next.players[P2]!.lands[3]!.frozen).toBe(false);
  });

  it('tectonic-tardigrade blocks opponent creature ability damage when >= 2 non-lava cards played', () => {
    let tdId = '';
    let pingId = '';
    const s = produce(makeRunning(), (d) => {
      tdId = putOnField(d, P2, tectonicTardigrade.id, 0, 'creature', 'td1');
      pingId = putOnField(d, P1, pingerCreature.id, 0, 'creature', 'pg1');
      d.turnPlayedCardIds = [smallBlue.id, smallSand.id];
    });
    const next = mustOk(applyCommand(s, {
      type: 'floop', player: P1, instanceId: pingId,
      targets: [{ kind: 'creature', instanceId: tdId }],
    }, deps));
    expect(next.instances[tdId]!.damage).toBe(0);
  });
});
