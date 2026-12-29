import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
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

const blindingFlash: CardData = {
  id: 'w2a-blinding-flash',
  name: 'Ослепительная вспышка тест',
  type: 'spell',
  landType: 'lava',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', effect: { op: 'draw_cards', count: 5 }, text: 'Возьми 5 карт.' },
    {
      kind: 'passive',
      trigger: 'end_of_turn',
      conditions: [{ kind: 'if_payload_player_self' }, { kind: 'while_hand_at_least', min: 2 }],
      targets: [{ kind: 'own_hand_card', label: 'Выбери карту, которую оставишь' }],
      mechanic: 'keep_one_hand_card',
      text: 'В конце хода сбрось все карты, кроме 1.',
    },
  ],
};

const blueFlameRunner: CardData = {
  id: 'w2a-flame-runner',
  name: 'Синюшный пламенный бегун тест',
  type: 'creature',
  landType: 'lava',
  cost: 0,
  attack: 3,
  defense: 10,
  abilities: [
    { kind: 'passive', conditions: [{ kind: 'while_rightmost_zone' }], text: 'Только в правой крайней зоне.' },
    { kind: 'active', cost: 0, mechanic: 'flame_runner_step', text: 'Шаг влево +1 АТК.' },
  ],
};

const deadlyClash: CardData = {
  id: 'w2a-deadly-clash',
  name: 'Смертельная схватка тест',
  type: 'spell',
  landType: 'lava',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'deadly_clash_fight_to_death', targets: [{ kind: 'landscape' }], text: 'Дерутся до смерти.' },
  ],
};

const feedTheFlame: CardData = {
  id: 'w2a-feed-flame',
  name: 'Подпитай Пламя тест',
  type: 'spell',
  landType: 'lava',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'feed_the_flame_buff', targets: [{ kind: 'own_creature' }], text: '+3 АТК при 2 горящих у врага.' },
  ],
};

const flamingCaptain: CardData = {
  id: 'w2a-flaming-cpt',
  name: 'Огнеминго капитан тест',
  type: 'creature',
  landType: 'lava',
  cost: 0,
  attack: 2,
  defense: 4,
  abilities: [
    { kind: 'passive', trigger: 'on_damage_dealt', conditions: [{ kind: 'if_payload_to_player' }], mechanic: 'flaming_captain_burn_player', text: 'Подожги соперника.' },
  ],
};

const phoenixFire: CardData = {
  id: 'w2a-phoenix-fire',
  name: 'Костёр феникса тест',
  type: 'building',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_death',
      optional: true,
      conditions: [{ kind: 'if_payload_zone_matches_self' }, { kind: 'if_payload_creature' }],
      mechanic: 'phoenix_fire_resurrect_lane',
      text: 'Уничтожь себя, верни существо.',
    },
  ],
};

const phoenixTalisman: CardData = {
  id: 'w2a-phoenix-talisman',
  name: 'Талисман Феникса тест',
  type: 'spell',
  landType: 'good',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_death',
      conditions: [{ kind: 'if_payload_ally' }, { kind: 'if_payload_creature' }],
      mechanic: 'phoenix_talisman_recycle',
      text: 'Верни дружественное существо на руку.',
    },
  ],
};

const avalancheBorn: CardData = {
  id: 'w2a-avalanche-born',
  name: 'Лавиннорождённый тест',
  type: 'creature',
  landType: 'ice',
  cost: 0,
  attack: 6,
  defense: 5,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'avalanche_born_freeze', targets: [{ kind: 'opponent_player' }], text: 'Заморозь все свои и земли соперника.' },
  ],
};

const blizzard: CardData = {
  id: 'w2a-blizzard',
  name: 'Белоснежный шторм тест',
  type: 'spell',
  landType: 'ice',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'blizzard_discard_cost_1', text: 'Сбрось за 1, возьми 2.' },
  ],
};

const iceBox: CardData = {
  id: 'w2a-ice-box',
  name: 'Ледяная коробка тест',
  type: 'building',
  landType: 'ice',
  cost: 0,
  abilities: [
    { kind: 'passive', mechanic: 'ice_box_tax', text: '1 урон / +1 жизнь при разморозке.' },
  ],
};

const iceWarden: CardData = {
  id: 'w2a-ice-warden',
  name: 'Ледзиратель тест',
  type: 'creature',
  landType: 'ice',
  cost: 0,
  attack: 3,
  defense: 13,
  abilities: [
    { kind: 'passive', mechanic: 'ice_warden_double_damage', text: 'Двойной урон существам врага на льду.' },
  ],
};

const lednerius: CardData = {
  id: 'w2a-lednerius',
  name: 'Леднериус тест',
  type: 'creature',
  landType: 'ice',
  cost: 9,
  attack: 8,
  defense: 5,
  abilities: [
    { kind: 'passive', mechanic: 'lednerius_ice_titan', text: 'Скидка за лёд.' },
    { kind: 'passive', trigger: 'end_of_turn', conditions: [{ kind: 'if_payload_player_self' }], mechanic: 'lednerius_end_turn_drain', text: 'Потеряй max(5, лёд).' },
  ],
};

const kangaroocat: CardData = {
  id: 'w2a-kangaroocat',
  name: 'Кенгукошка тест',
  type: 'creature',
  landType: 'rainbow',
  cost: 0,
  attack: 2,
  defense: 3,
  abilities: [
    { kind: 'passive', trigger: 'on_damage_dealt', conditions: [{ kind: 'if_payload_to_player' }], mechanic: 'kangaroocat_frost_token', text: 'Первый удар: +1 АТК.' },
  ],
};

const thinIce: CardData = {
  id: 'w2a-thin-ice',
  name: 'Тонкий Лёд тест',
  type: 'building',
  landType: 'ice',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_lives_changed',
      optional: true,
      conditions: [{ kind: 'while_own_turn' }],
      mechanic: 'thin_ice_reaction',
      targets: [{ kind: 'landscape', filter: { frozen: false } }],
      text: 'Заморозь землю при потере жизней.',
    },
  ],
};

const extraCards: CardData[] = [
  blindingFlash,
  blueFlameRunner,
  deadlyClash,
  feedTheFlame,
  flamingCaptain,
  phoenixFire,
  phoenixTalisman,
  avalancheBorn,
  blizzard,
  iceBox,
  iceWarden,
  lednerius,
  kangaroocat,
  thinIce,
];

const catalog: CardCatalog = {
  getCard: (id) => extraCards.find((c) => c.id === id) ?? baseCatalog.getCard(id),
  getHero: baseCatalog.getHero,
};

const deps = { config: defaultConfig, catalog };

function makeStarted(): MatchState {
  const { state } = createMatch(deps, {
    ...makeSetup(),
    players: [
      { id: P1, nickname: 'P1', heroId: 'hero-bimo', deck: buildDeck(P1_POOL), lands: ['corn', 'corn', 'corn', 'corn'] },
      { id: P2, nickname: 'P2', heroId: 'hero-bimo', deck: buildDeck(P2_POOL), lands: ['corn', 'corn', 'corn', 'corn'] },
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

function putField(state: MatchState, pid: string, zone: number, slot: 'creature' | 'building', id: string, cardId: string): MatchState {
  return produce(state, (d) => {
    d.instances[id] = {
      id,
      cardId,
      owner: pid,
      controller: pid,
      location: 'field',
      zone,
      slot,
      damage: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      shield: 0,
      flipped: false,
      playedTurn: 1,
    };
    if (slot === 'creature') d.players[pid]!.zones[zone]!.creature = id;
    else {
      d.players[pid]!.zones[zone]!.building = id;
      d.players[pid]!.zones[zone]!.buildings = [id];
    }
  });
}

function putHand(state: MatchState, pid: string, id: string, cardId: string): MatchState {
  return produce(state, (d) => {
    d.instances[id] = {
      id,
      cardId,
      owner: pid,
      controller: pid,
      location: 'hand',
      zone: null,
      slot: null,
      damage: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      shield: 0,
      flipped: false,
      playedTurn: 0,
    };
    d.players[pid]!.hand.push(id);
  });
}

describe('wave 2a burn & ice expansion mechanics', () => {
  it('blinding-flash draws 5 and discards down to 1 chosen card at end_of_turn', () => {
    let s = putHand(makeStarted(), P1, 'bf-1', blindingFlash.id);
    const startHand = s.players[P1]!.hand.length - 1;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'bf-1' }, deps));
    expect(s.players[P1]!.hand.length).toBe(startHand + 5);
    const keepId = s.players[P1]!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.pending).not.toBeNull();
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: keepId }] } }, deps));
    expect(s.players[P1]!.hand).toEqual([keepId]);
  });

  it('blue-flame-runner only enters rightmost zone and steps left with +1 ATK', () => {
    let s = putHand(makeStarted(), P1, 'fr-1', blueFlameRunner.id);
    const bad = applyCommand(s, { type: 'play_card', player: P1, instanceId: 'fr-1', zone: 1 }, deps);
    expect(bad.ok).toBe(false);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'fr-1', zone: 3 }, deps));
    s = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: 'fr-1' }, deps));
    expect(s.players[P1]!.zones[2]!.creature).toBe('fr-1');
    expect(s.instances['fr-1']!.bonusAttack).toBe(1);
  });

  it('deadly-clash fights creatures to death in chosen lane and exits safely at 0 ATK', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'c1', 'vanilla-corn'); // 3/7
    s = putField(s, P2, 3, 'creature', 'c2', 'vanilla-sand'); // 4/4 (facing zone 0 in 1v1)
    s = putHand(s, P1, 'dc-1', deadlyClash.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'dc-1', targets: [{ kind: 'landscape', player: P1, zone: 0 }] }, deps));
    expect(s.instances['c2']!.location).toBe('discard');
    expect(s.instances['c1']!.location).toBe('discard');
  });

  it('feed-the-flame grants +3 ATK only when opponent controls >=2 burning creatures', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'own-c', 'vanilla-corn');
    s = putField(s, P2, 0, 'creature', 'e1', 'vanilla-corn');
    s = putField(s, P2, 1, 'creature', 'e2', 'vanilla-corn');
    s = putHand(s, P1, 'ff-1', feedTheFlame.id);
    s = putHand(s, P1, 'ff-2', feedTheFlame.id);
    s = produce(s, (d) => { d.instances['e1']!.burnTokens = 1; });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ff-1', targets: [{ kind: 'creature', instanceId: 'own-c' }] }, deps));
    expect(s.instances['own-c']!.bonusAttack).toBe(0);
    s = produce(s, (d) => { d.instances['e2']!.burnTokens = 1; });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ff-2', targets: [{ kind: 'creature', instanceId: 'own-c' }] }, deps));
    expect(s.instances['own-c']!.bonusAttack).toBe(3);
  });

  it('flaming-captain burns opponent player on damage dealt', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'fc-1', flamingCaptain.id);
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.players[P2]!.burnTokens).toBe(1);
    expect(s.players[P2]!.lives).toBeLessThan(25);
  });

  it('phoenix-fire destroys self to resurrect creature dying in its lane', () => {
    let s = putField(makeStarted(), P1, 0, 'building', 'pf-1', phoenixFire.id);
    s = putField(s, P1, 0, 'creature', 'p1-c', 'vanilla-sand'); // 4/4
    s = putField(s, P2, 3, 'creature', 'p2-c', 'big-swamp'); // 5/10 facing P1 zone 0
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.pending).not.toBeNull();
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(s.instances['pf-1']!.location).toBe('discard');
    expect(s.players[P1]!.zones[0]!.creature).toBe('p1-c');
    expect(s.instances['p1-c']!.location).toBe('field');
  });

  it('phoenix-talisman returns dying friendly creature to hand for rest of the turn', () => {
    let s = putHand(makeStarted(), P1, 'pt-1', phoenixTalisman.id);
    s = putField(s, P1, 0, 'creature', 'p1-c', 'vanilla-sand'); // 4/4
    s = putField(s, P2, 3, 'creature', 'p2-c', 'big-swamp'); // 5/10 facing P1 zone 0
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'pt-1' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.players[P1]!.hand).toContain('p1-c');
    expect(s.instances['p1-c']!.location).toBe('hand');
  });

  it('avalanche-born freezes all own lands and all chosen opponent lands', () => {
    let s = putHand(makeStarted(), P1, 'ab-1', avalancheBorn.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ab-1', zone: 0 }, deps));
    if (s.pending) {
      s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } }, deps));
    }
    expect(s.players[P1]!.lands.every((l) => l.frozen)).toBe(true);
    expect(s.players[P2]!.lands.every((l) => l.frozen)).toBe(true);
  });

  it('blizzard discards all cost-1 cards from every hand and draws 2 each', () => {
    let s = produce(makeStarted(), (d) => {
      d.players[P1]!.hand = [];
      d.players[P2]!.hand = [];
    });
    s = putHand(s, P1, 'bz-1', blizzard.id);
    s = putHand(s, P1, 'p1-c1', 'vanilla-corn'); // cost 1
    s = putHand(s, P1, 'p1-c0', 'cheap-rainbow'); // cost 0
    s = putHand(s, P2, 'p2-c1', 'vanilla-corn'); // cost 1
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'bz-1' }, deps));
    expect(s.players[P1]!.discard).toContain('p1-c1');
    expect(s.players[P2]!.discard).toContain('p2-c1');
    expect(s.players[P1]!.hand).toContain('p1-c0');
    expect(s.players[P1]!.hand.length).toBe(3); // p1-c0 + 2 drawn
    expect(s.players[P2]!.hand.length).toBe(2);
  });

  it('ice-box deals 1 damage and heals 1 when opponent discards to unfreeze a land', () => {
    let s = putField(makeStarted(), P2, 0, 'building', 'ib-1', iceBox.id);
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.frozen = true;
      d.players[P1]!.lands[0]!.iceTokens = 1;
      d.players[P2]!.lives = 20;
    });
    const handCard = s.players[P1]!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'discard_from_hand', player: P1, instanceId: handCard, unfreezeZone: 0 }, deps));
    expect(s.players[P1]!.lives).toBe(24);
    expect(s.players[P2]!.lives).toBe(21);
  });

  it('ice-warden doubles damage dealt to opponent creatures on lands with ice tokens', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'iw-1', iceWarden.id);
    s = putField(s, P2, 3, 'creature', 'opp-c', 'big-swamp'); // 5/10 facing P1 zone 0
    s = produce(s, (d) => {
      d.players[P2]!.lands[3]!.iceTokens = 1;
      d.players[P2]!.lands[3]!.frozen = true;
    });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    // 3 ATK * 2 = 6 damage on opp-c
    expect(s.instances['opp-c']!.damage).toBe(6);
  });

  it('lednerius reduces cost by top 2 players ice lands and drains max(5, frozenLands) at end_of_turn', () => {
    let s = putHand(makeStarted(), P1, 'ld-1', lednerius.id);
    s = produce(s, (d) => {
      d.players[P1]!.lands[0]!.type = 'ice';
      for (let z = 0; z < 4; z += 1) {
        d.players[P1]!.lands[z]!.iceTokens = 1;
        d.players[P1]!.lands[z]!.frozen = true;
        d.players[P2]!.lands[z]!.iceTokens = 1;
        d.players[P2]!.lands[z]!.frozen = true;
      }
      d.players[P1]!.actions = 1;
    });
    // Cost 9 - (4 + 4) = 1 action
    const played = applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ld-1', zone: 0, unfreezeWith: s.players[P1]!.hand.find((id) => id !== 'ld-1') }, deps);
    expect(played.ok).toBe(true);
    if (!played.ok) return;
    // After unfreezing 1 own land, 7 lands still have ice tokens -> drain 7 at end_of_turn
    const ended = mustOk(applyCommand(played.state, { type: 'go_battle', player: P1 }, deps));
    expect(ended.players[P1]!.lives).toBe(25 - 7);
    expect(computeEff(ended, deps, 'ld-1').attack).toBe(8);
  });

  it('cangurocat grants +1 ATK only on its first damage to an opponent', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'kg-1', kangaroocat.id);
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.instances['kg-1']!.bonusAttack).toBe(1);
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.instances['kg-1']!.bonusAttack).toBe(1);
  });

  it('thin-ice triggers on life loss during own turn and freezes chosen land', () => {
    let s = putField(makeStarted(), P1, 0, 'building', 'ti-1', thinIce.id);
    s = produce(s, (d) => {
      d.players[P1]!.burnTokens = 1;
    });
    // End P1, end P2 -> P1's next turn starts, burn deals 1 damage to P1 during P1's turn!
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));
    expect(s.pending).not.toBeNull();
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P2, zone: 0 }] } }, deps));
    expect(s.players[P2]!.lands[0]!.frozen).toBe(true);
  });
});
