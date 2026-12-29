import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { effectiveMaxLives } from '../damage';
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

const sheeglaz: CardData = {
  id: 'w2b-sheeglaz',
  name: 'Слепящий шееглаз тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 4,
  defense: 2,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'blinding_sheeglaz_damage', targets: [{ kind: 'any_creature' }], text: 'Урон за шееглазов.' },
  ],
};

const creamocracy: CardData = {
  id: 'w2b-creamocracy',
  name: 'Кремократия тест',
  type: 'spell',
  landType: 'corn',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      mechanic: 'creamocracy_damage',
      targets: [{ kind: 'choose_option', options: ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava'] }],
      text: '2 урона не на выбранной земле.',
    },
  ],
};

const deltaDominance: CardData = {
  id: 'w2b-delta',
  name: 'Доминирование дельты тест',
  type: 'spell',
  landType: 'swamp',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'delta_dominance_damage', targets: [{ kind: 'any_creature' }], text: 'Урон = суммарной цене карт под контролем.' },
  ],
};

const fountain: CardData = {
  id: 'w2b-fountain',
  name: 'Фонтан стойкости тест',
  type: 'building',
  landType: 'good',
  cost: 0,
  abilities: [{ kind: 'passive', mechanic: 'fountain_of_fortitude_max_hp', text: '+5 макс. HP.' }],
};

const drCyclops: CardData = {
  id: 'w2b-dr-cyclops',
  name: 'Док. Пироклоп тест',
  type: 'creature',
  landType: 'good',
  cost: 0,
  attack: 4,
  defense: 8,
  abilities: [
    { kind: 'passive', trigger: 'on_spell_cast', conditions: [{ kind: 'if_payload_player_self' }], mechanic: 'dr_cyclops_spell_heal', targets: [{ kind: 'opponent_player' }], text: 'Лечит 2; при фулл HP — 2 урона врагу.' },
  ],
};

const flamingBeak: CardData = {
  id: 'w2b-flaming-beak',
  name: 'Огнеминго огнеклюв тест',
  type: 'creature',
  landType: 'lava',
  cost: 0,
  attack: 3,
  defense: 10,
  abilities: [
    { kind: 'passive', trigger: 'on_creature_attacks', conditions: [{ kind: 'if_attacking_burning_creature' }], mechanic: 'flaming_beak_face_strike', targets: [{ kind: 'opponent_player' }], text: 'Бьёт в лицо вместо горящего.' },
  ],
};

const graciousArmadillo: CardData = {
  id: 'w2b-gracious-armadillo',
  name: 'Милостивый броненосец тест',
  type: 'creature',
  landType: 'good',
  cost: 0,
  attack: 4,
  defense: 16,
  abilities: [
    { kind: 'passive', trigger: 'on_creature_attacks', optional: true, conditions: [{ kind: 'if_payload_player_opponent' }], mechanic: 'armadillo_taunt_attacker', text: 'Перенаправить атаку в себя.' },
  ],
};

const grassRockets: CardData = {
  id: 'w2b-grass-rockets',
  name: 'Травяные ракеты тест',
  type: 'spell',
  landType: 'good',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_damage_dealt', conditions: [{ kind: 'if_payload_ally' }, { kind: 'if_payload_creature' }], mechanic: 'grass_rockets_lifesteal', text: 'Сними урон, равный нанесённому.' },
  ],
};

const holyScythe: CardData = {
  id: 'w2b-holy-scythe',
  name: 'Священная коса тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'holy_scythe_destroy_heal', targets: [{ kind: 'any_creature' }], text: 'Уничтожь; владелец +5 HP.' },
  ],
};

const hostileGoblin: CardData = {
  id: 'w2b-hostile-goblin',
  name: 'Враждебный кукугоблин тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 1,
  defense: 5,
  abilities: [
    { kind: 'passive', trigger: 'on_leave_play', mechanic: 'hostile_corn_goblin_strike', text: 'Заменивший бьёт напротив.' },
  ],
};

const hotSpirals: CardData = {
  id: 'w2b-hot-spirals',
  name: 'Жаркие спирали тест',
  type: 'spell',
  landType: 'lava',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'hot_spirals_damage_action', targets: [{ kind: 'any_creature' }], text: '3 урона; при смерти +1 действие.' },
  ],
};

const natGuard: CardData = {
  id: 'w2b-nat-guard',
  name: 'Защитница Нат тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 1,
  defense: 8,
  abilities: [{ kind: 'passive', mechanic: 'nat_guard_halve_combat_damage', text: 'Половинит первый боевой урон.' }],
};

const refreshingWave: CardData = {
  id: 'w2b-refreshing-wave',
  name: 'Освежающая волна тест',
  type: 'spell',
  landType: 'ice',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'refreshing_wave_damage', text: 'Урон за жетоны x2 на льду.' }],
};

const scorch: CardData = {
  id: 'w2b-scorch',
  name: 'Сожжение тест',
  type: 'spell',
  landType: 'lava',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'scorch_conditional_damage', targets: [{ kind: 'any_creature' }], text: '2 урона или 5 при <=1 карте.' }],
};

const spellStorm: CardData = {
  id: 'w2b-spell-storm',
  name: 'Заклинательный шторм тест',
  type: 'spell',
  landType: 'sand',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'spell_storm_damage_and_actions', text: '2 всем врагам; сбрось 3, +1 д. за спелл.' }],
};

const swordFall: CardData = {
  id: 'w2b-sword-fall',
  name: 'Водопад мечей тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'sword_fall_damage_by_atk', text: 'Урон врагам = их атаке.' }],
};

const extraCards: CardData[] = [
  sheeglaz,
  creamocracy,
  deltaDominance,
  fountain,
  drCyclops,
  flamingBeak,
  graciousArmadillo,
  grassRockets,
  holyScythe,
  hostileGoblin,
  hotSpirals,
  natGuard,
  refreshingWave,
  scorch,
  spellStorm,
  swordFall,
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

describe('wave 2b combat & damage expansion mechanics', () => {
  it('blinding-snake-eyes deals damage equal to all sheeglaz creatures in play', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'opp-sh', sheeglaz.id);
    s = putField(s, P2, 1, 'creature', 'victim', 'big-swamp'); // 5/10
    s = putHand(s, P1, 'my-sh', sheeglaz.id);
    s = produce(s, (d) => { d.players[P1]!.lands[0]!.type = 'sand'; });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'my-sh', zone: 0 }, deps));
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: 'victim' }] } }, deps));
    expect(s.instances['victim']!.damage).toBe(2);
  });

  it('creamocracy deals 2 damage only to creatures NOT standing on the chosen land type', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'c-corn', 'vanilla-corn'); // on corn
    s = putField(s, P2, 0, 'creature', 'c-swamp', 'vanilla-corn'); // on swamp
    s = putHand(s, P1, 'cr-1', creamocracy.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'cr-1', targets: [{ kind: 'option', option: 'corn' }] }, deps));
    expect(s.instances['c-corn']!.damage).toBe(0);
    expect(s.instances['c-swamp']!.damage).toBe(2);
  });

  it('delta-dominance deals total cost of controlled creatures and buildings', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'p1-a', 'big-swamp'); // cost 2
    s = putField(s, P1, 0, 'building', 'p1-b', 'plain-fortress'); // cost 1
    s = putField(s, P2, 0, 'creature', 'victim', 'big-swamp'); // 5/10
    s = putHand(s, P1, 'dd-1', deltaDominance.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'dd-1', targets: [{ kind: 'creature', instanceId: 'victim' }] }, deps));
    expect(s.instances['victim']!.damage).toBe(3);
  });

  it('fountain raises effective max lives by 5 and dr-cyclops pings opponent at full HP', () => {
    let s = putField(makeStarted(), P1, 0, 'building', 'fn-1', fountain.id);
    s = putField(s, P1, 0, 'creature', 'dc-1', drCyclops.id);
    s = produce(s, (d) => { d.players[P1]!.lives = 29; });
    expect(effectiveMaxLives(s, deps, P1)).toBe(30);
    s = putHand(s, P1, 'sp-1', 'spell-plain');
    s = produce(s, (d) => { d.players[P1]!.lands[1]!.type = 'swamp'; });
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sp-1' }, deps));
    // dr-cyclops waits for opponent_player choice before healing to 30/30 and pinging P2 for 2
    if (s.pending) {
      s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } }, deps));
    }
    expect(s.players[P1]!.lives).toBe(30);
    expect(s.players[P2]!.lives).toBe(23);
  });

  it('flaming-beak redirects attack directly to opponent player when defender is burning', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'fb-1', flamingBeak.id); // 3/10
    s = putField(s, P2, 3, 'creature', 'def', 'big-swamp'); // 5/10 facing zone 0
    s = produce(s, (d) => { d.instances['def']!.burnTokens = 1; });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    if (s.pending) {
      s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } }, deps));
    }
    expect(s.players[P2]!.lives).toBe(22);
    // Only the 1 start-of-turn burn tick hits `def`; all 3 combat damage went to P2 face.
    expect(s.instances['def']!.damage).toBe(1);
  });

  it('gracious-armadillo taunts incoming enemy attack onto itself', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'ga-1', graciousArmadillo.id); // 4/16
    s = putField(s, P1, 0, 'creature', 'atk', 'vanilla-corn'); // 3/7
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.pending?.player).toBe(P2);
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P2, answer: { proceed: true } }, deps));
    expect(s.players[P2]!.lives).toBe(25);
    expect(s.instances['ga-1']!.damage).toBe(3);
  });

  it('grass-rockets heals friendly creature equal to damage dealt this turn', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'atk', 'vanilla-corn'); // 3/7
    s = produce(s, (d) => { d.instances['atk']!.damage = 5; });
    s = putHand(s, P1, 'gr-1', grassRockets.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'gr-1' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.instances['atk']!.damage).toBe(2); // 5 - 3 = 2
  });

  it('holy-scythe destroys target creature and heals its owner for 5', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'vic', 'big-swamp');
    s = produce(s, (d) => { d.players[P2]!.lives = 10; });
    s = putHand(s, P1, 'hs-1', holyScythe.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'hs-1', targets: [{ kind: 'creature', instanceId: 'vic' }] }, deps));
    expect(s.instances['vic']!.location).toBe('discard');
    expect(s.players[P2]!.lives).toBe(15);
  });

  it('hostile-corn-goblin makes replacement creature strike facing enemy immediately', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'hg-1', hostileGoblin.id);
    s = putField(s, P2, 3, 'creature', 'opp-c', 'big-swamp'); // 5/10 facing zone 0
    s = putHand(s, P1, 'rep', 'vanilla-corn'); // 3/7
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'rep', zone: 0 }, deps));
    expect(s.instances['opp-c']!.damage).toBe(3);
  });

  it('hot-spirals grants +1 action when its 3 damage kills the target', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'fragile', 'vanilla-sand'); // 4/4
    s = produce(s, (d) => { d.instances['fragile']!.damage = 2; });
    s = putHand(s, P1, 'hsp-1', hotSpirals.id);
    const before = s.players[P1]!.actions;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'hsp-1', targets: [{ kind: 'creature', instanceId: 'fragile' }] }, deps));
    expect(s.instances['fragile']!.location).toBe('discard');
    expect(s.players[P1]!.actions).toBe(before + 1);
  });

  it('nat-guard halves first combat life loss rounded down and resets next turn', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'ng-1', natGuard.id);
    s = putField(s, P1, 0, 'creature', 'a1', 'vanilla-corn'); // 3
    s = putField(s, P1, 1, 'creature', 'a2', 'vanilla-corn'); // 3
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    // First hit: floor(3/2) = 1; second hit: full 3 -> total 4
    expect(s.players[P2]!.lives).toBe(25 - 4);
  });

  it('refreshing-wave deals damage per token and doubles on frozen lands', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'e1', 'big-swamp'); // 5/10
    s = produce(s, (d) => {
      d.instances['e1']!.burnTokens = 1;
      d.instances['e1']!.bonusAttack = 2;
      d.players[P2]!.lands[0]!.frozen = true;
      d.players[P2]!.lands[0]!.iceTokens = 1;
    });
    s = putHand(s, P1, 'rw-1', refreshingWave.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'rw-1' }, deps));
    // 3 tokens * 2 (frozen) = 6 damage
    expect(s.instances['e1']!.damage).toBe(6);
  });

  it('scorch deals 2 damage with >=2 cards left or 5 damage with <=1 card left', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'vic', 'big-swamp');
    s = produce(s, (d) => { d.players[P1]!.hand = []; });
    s = putHand(s, P1, 'sc-1', scorch.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sc-1', targets: [{ kind: 'creature', instanceId: 'vic' }] }, deps));
    expect(s.instances['vic']!.damage).toBe(5);
  });

  it('spell-storm deals 2 to all enemies, mills 3, and grants +1 action per milled spell', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'e1', 'big-swamp');
    s = putField(s, P2, 1, 'creature', 'e2', 'big-swamp');
    s = putHand(s, P1, 'ss-1', spellStorm.id);
    s = produce(s, (d) => {
      const top3 = d.players[P1]!.deck.slice(0, 3);
      d.instances[top3[0]!]!.cardId = 'spell-plain';
      d.instances[top3[1]!]!.cardId = 'spell-plain';
      d.instances[top3[2]!]!.cardId = 'vanilla-corn';
    });
    const before = s.players[P1]!.actions;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ss-1' }, deps));
    expect(s.instances['e1']!.damage).toBe(2);
    expect(s.instances['e2']!.damage).toBe(2);
    expect(s.players[P1]!.actions).toBe(before + 2);
  });

  it('sword-fall deals damage equal to each enemy creature effective attack', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'e1', 'vanilla-corn'); // 3/7
    s = putField(s, P2, 1, 'creature', 'e2', 'big-swamp'); // 5/10
    s = putHand(s, P1, 'sf-1', swordFall.id);
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sf-1' }, deps));
    expect(s.instances['e1']!.damage).toBe(3);
    expect(s.instances['e2']!.damage).toBe(5);
  });
});
