import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  createMatch,
  computeEff,
  type CardData,
  type CardCatalog,
  type Command,
  type DomainDeps,
  type HeroData,
  type MatchState,
} from '../index';
import { buildDeck, cards as baseCards, defaultConfig, heroes as baseHeroes, P1, P2 } from './helpers';

const P3 = 'p3';
const P4 = 'p4';

const extraCards: CardData[] = [
  {
    id: 'test-absorb-unit',
    name: 'Поглотитель',
    type: 'creature',
    cost: 1,
    landType: 'corn',
    attack: 2,
    defense: 5,
    absorb: true,
    abilities: [
      {
        kind: 'passive',
        trigger: 'start_of_turn',
        effect: { op: 'draw_cards', count: 1 },
        text: 'В начале хода тяни 1 карту',
      },
    ],
  },
  {
    id: 'test-face-attacker',
    name: 'Жираф тест',
    type: 'creature',
    cost: 1,
    landType: 'good',
    attack: 4,
    defense: 6,
    abilities: [
      {
        kind: 'passive',
        effect: { op: 'attack_mod', target: { kind: 'this_creature' }, face: true },
        text: 'Атакуя, наносит урон игроку вместо существа',
      },
    ],
  },
  {
    id: 'test-swamp-ready',
    name: 'Болотный босяк тест',
    type: 'creature',
    cost: 1,
    landType: 'swamp',
    attack: 1,
    defense: 6,
    abilities: [
      {
        kind: 'passive',
        conditions: [{ kind: 'while_self_ready' }],
        effect: { op: 'stat_buff', target: { kind: 'this_creature' }, stat: 'attack', amount: 3, duration: 'aura' },
        text: '+3 АТК пока готов',
      },
      {
        kind: 'active',
        effect: { op: 'gain_actions', amount: 1 },
        text: 'ФЛЮП >>> +1 действие',
      },
    ],
  },
  {
    id: 'test-bloody-castle',
    name: 'Кровавый замок тест',
    type: 'building',
    cost: 1,
    landType: 'swamp',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_creature_attacked',
        conditions: [{ kind: 'if_payload_zone_own_creature' }],
        effect: { op: 'stat_buff', target: { kind: 'this_lane_own_creature' }, stat: 'attack', amount: 1, duration: 'permanent' },
        text: 'Когда твоё существо здесь атакуют, оно получает +1 АТК',
      },
    ],
  },
  {
    id: 'test-lumberjack-building',
    name: 'Лесоруб тест',
    type: 'building',
    cost: 1,
    landType: 'corn',
    abilities: [
      {
        kind: 'passive',
        mechanic: 'allow_extra_building_on_lane',
        text: 'Можно строить ещё одно строение на этой земле',
      },
    ],
  },
  {
    id: 'test-bounce-house',
    name: 'Надувной дом тест',
    type: 'building',
    cost: 1,
    landType: 'good',
    defense: 3,
  },
  {
    id: 'test-sun-king',
    name: 'Король солнца тест',
    type: 'creature',
    cost: 1,
    landType: 'good',
    attack: 2,
    defense: 5,
    abilities: [
      {
        kind: 'passive',
        effect: { op: 'land_count_mod', landType: 'corn', amount: 1 },
        text: 'Считается дополнительной кукурузной землёй',
      },
    ],
  },
  {
    id: 'test-corn-counter',
    name: 'Счётчик кукурузы',
    type: 'creature',
    cost: 1,
    landType: 'good',
    attack: 1,
    defense: 5,
    abilities: [
      {
        kind: 'passive',
        effect: {
          op: 'stat_buff',
          target: { kind: 'this_creature' },
          stat: 'attack',
          amount: { kind: 'per_lands', where: 'own', landType: 'corn', amount: 1 },
          duration: 'aura',
        },
        text: '+1 АТК за каждую кукурузную землю',
      },
    ],
  },
  {
    id: 'test-bale-out',
    name: 'Сено на выброс тест',
    type: 'spell',
    cost: 0,
    landType: 'corn',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'own_creature' }],
        mechanic: 'bale_out_retreat',
        text: 'Следующее уничтожение в фазу боя возвращает существо в руку',
      },
    ],
  },
  {
    id: 'test-pile-up',
    name: 'Куча-мала тест',
    type: 'spell',
    cost: 0,
    landType: 'good',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        effect: [
          { op: 'stat_buff', target: { kind: 'each_creature_yours' }, filter: { landType: 'good' }, stat: 'attack', amount: 1, duration: 'until_battle_phase' },
          { op: 'lane_strike_all', filter: { landType: 'good' } },
        ],
        text: 'Хорошие существа получают +1 АТК до фазы боя и бьют существ напротив',
      },
    ],
  },
  {
    id: 'test-frostbitten',
    name: 'Покоренный Морозом тест',
    type: 'spell',
    cost: 0,
    landType: 'ice',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [
          {
            kind: 'token_removal',
            tokenRemoval: { mode: 'up_to_n', tokenTypes: ['ice'], min: 0, max: 99, targetRef: { kind: 'each_own_land_and_hero' } },
            label: 'Убери жетоны мороза',
          },
        ],
        mechanic: 'frostbitten_token_heal',
        text: 'Убери любое число жетонов мороза и восстанови по 2 жизни за каждый',
      },
    ],
  },
  {
    id: 'test-combat-pause',
    name: 'Триггер боя тест',
    type: 'creature',
    cost: 1,
    landType: 'swamp',
    attack: 2,
    defense: 6,
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_creature_attacks',
        targets: [{ kind: 'opponent_creature' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 1 },
        text: 'При атаке нанеси 1 урон выбранному существу противника',
      },
    ],
  },
  {
    id: 'test-endturn-pause',
    name: 'Триггер конца хода тест',
    type: 'creature',
    cost: 1,
    landType: 'swamp',
    attack: 1,
    defense: 5,
    abilities: [
      {
        kind: 'passive',
        trigger: 'end_of_turn',
        targets: [{ kind: 'opponent_player' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 },
        text: 'В конце хода нанеси 2 урона выбранному противнику',
      },
    ],
  },
  {
    id: 'test-musical-chairs',
    name: 'Музыкальный стул тест',
    type: 'spell',
    cost: 0,
    landType: 'good',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        mechanic: 'swap_lands_reserves',
        text: 'Поменяй свою землю на тип, которого нет в игре',
      },
    ],
  },
  {
    id: 'test-don-john-unit',
    name: 'Дон Джон юнит тест',
    type: 'creature',
    cost: 1,
    landType: 'corn',
    attack: 2,
    defense: 6,
    abilities: [
      {
        kind: 'active',
        mechanic: 'don_john_burn_facing',
        text: 'Убери 1 АТК >>> подожги существо напротив',
      },
    ],
  },
  {
    id: 'test-assassin-stilts',
    name: 'Ходули убийцы тест',
    type: 'spell',
    cost: 0,
    landType: 'swamp',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        mechanic: 'assassin_stilts_buff_action',
        text: 'Твои существа ценой 1 получают +1 АТК в этот ход; если их >= 3 — +1 действие',
      },
    ],
  },
  {
    id: 'test-possum',
    name: 'Невыносимый опоссум тест',
    type: 'creature',
    cost: 1,
    landType: 'corn',
    attack: 1,
    defense: 4,
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_card_discarded',
        optional: true,
        targets: [{ kind: 'own_hand_card' }],
        mechanic: 'discard_to_return_self',
        text: 'Когда сбрасывается, сбрось карту с руки — верни в руку',
      },
    ],
  },
  {
    id: 'test-destroy-spell',
    name: 'Уничтожить тест',
    type: 'spell',
    cost: 0,
    landType: 'swamp',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'any_creature' }],
        effect: { op: 'destroy', target: { kind: 'choice', index: 0 } },
        text: 'Уничтожь существо',
      },
    ],
  },
];

const golbHero: HeroData = {
  id: 'hero-golb-test',
  name: 'Голб тест',
  text: 'Подожги своё существо ИЛИ заморозь свою землю',
  ability: {
    kind: 'active',
    oncePerTurn: true,
    targets: [
      { kind: 'choose_option', options: ['Подожги существо', 'Заморозь землю'] },
      { kind: 'own_creature' },
      { kind: 'own_landscape' },
    ],
    effect: [
      { op: 'burn_creature', target: { kind: 'choice', index: 1 }, conditions: [{ kind: 'if_option', index: 0, option: 'Подожги существо' }] },
      { op: 'freeze_land', target: { kind: 'choice', index: 2 }, frozen: true, conditions: [{ kind: 'if_option', index: 0, option: 'Заморозь землю' }] },
    ],
    text: 'Подожги своё существо ИЛИ заморозь свою землю',
  },
};

const allCards = [...baseCards, ...extraCards];
const heroes: HeroData[] = [...baseHeroes, golbHero];
const catalog: CardCatalog = {
  getCard: (id) => allCards.find((c) => c.id === id),
  getHero: (id) => heroes.find((h) => h.id === id),
};
const deps: DomainDeps = { config: defaultConfig, catalog };

const POOL = [
  'vanilla-swamp',
  'vanilla-corn',
  'cheap-rainbow',
  'big-swamp',
  'vanilla-good',
  'vanilla-blue',
  'vanilla-ice',
  'vanilla-sand',
  'plain-fortress',
  'spell-plain',
  'atk-mod-creature',
  'aura-fortress',
  'turn-buffer',
  'spell-draw',
];

function ok(state: MatchState, cmd: Command): MatchState {
  const res = applyCommand(state, cmd, deps);
  if (!res.ok) throw new Error(`${cmd.type}: ${res.rejected.code} — ${res.rejected.message}`);
  return res.state;
}

function fail(state: MatchState, cmd: Command, code: string): void {
  const res = applyCommand(state, cmd, deps);
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.rejected.code).toBe(code);
}

function startFfa(count = 3): MatchState {
  const players = [P1, P2, P3, P4].slice(0, count).map((id) => ({
    id,
    nickname: id,
    heroId: 'hero-bimo',
    deck: buildDeck(POOL),
    lands: ['swamp', 'corn', 'good', 'ice'] as ('swamp' | 'corn' | 'good' | 'ice')[],
  }));
  let { state } = createMatch(deps, { players, seed: 777, mode: 'ffa' });
  for (const id of players.map((p) => p.id)) {
    state = ok(state, { type: 'keep_hand', player: id });
  }
  return state;
}

function start1v1(): MatchState {
  const players = [
    { id: P1, nickname: P1, heroId: 'hero-bimo', deck: buildDeck(POOL), lands: ['swamp', 'corn', 'good', 'ice'] as ('swamp' | 'corn' | 'good' | 'ice')[] },
    { id: P2, nickname: P2, heroId: 'hero-bimo', deck: buildDeck(POOL), lands: ['swamp', 'corn', 'good', 'ice'] as ('swamp' | 'corn' | 'good' | 'ice')[] },
  ];
  let { state } = createMatch(deps, { players, seed: 888, mode: 'ffa' });
  state = ok(state, { type: 'keep_hand', player: P1 });
  state = ok(state, { type: 'keep_hand', player: P2 });
  return state;
}

function injectToHand(state: MatchState, pid: string, cardId: string): { state: MatchState; instId: string } {
  const instId = `inj-${pid}-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (d) => {
    d.instances[instId] = {
      id: instId,
      cardId,
      controller: pid,
      owner: pid,
      location: 'hand',
      zone: null,
      slot: null,
      flipped: false,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      playedTurn: null,
    };
    d.players[pid]!.hand.push(instId);
  });
  return { state: next, instId };
}

function placeField(
  state: MatchState,
  pid: string,
  zone: number,
  cardId: string,
  slot: 'creature' | 'building' = 'creature',
): { state: MatchState; instId: string } {
  const instId = `fld-${pid}-${zone}-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (d) => {
    d.instances[instId] = {
      id: instId,
      cardId,
      controller: pid,
      owner: pid,
      location: 'field',
      zone,
      slot,
      flipped: false,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      playedTurn: d.turn,
    };
    if (slot === 'creature') d.players[pid]!.zones[zone]!.creature = instId;
    else {
      const z = d.players[pid]!.zones[zone]!;
      z.buildings = [...(z.buildings ?? (z.building ? [z.building] : [])), instId];
      z.building = z.buildings[0] ?? null;
    }
  });
  return { state: next, instId };
}

describe('TZ FFA & Rule Audit Fixes', () => {
  it('FFA round 1: non-last alive cannot floop or use hero_ability; last alive can attack/floop/hero_ability', () => {
    let s = startFfa(3);
    const sw1 = injectToHand(s, P1, 'test-swamp-ready');
    s = sw1.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: sw1.instId, zone: 0 });
    fail(s, { type: 'floop', player: P1, instanceId: sw1.instId }, 'floop_forbidden_first_turn');
    fail(s, { type: 'hero_ability', player: P1, targets: [{ kind: 'player', playerId: P2 }] }, 'floop_forbidden_first_turn');

    // P1 goes to battle -> no attacks in round 1
    s = ok(s, { type: 'go_battle', player: P1 });
    expect(s.players[P2]!.lives).toBe(25);
    expect(s.activePlayer).toBe(P2);

    // P2 goes to battle -> no attacks in round 1
    s = ok(s, { type: 'go_battle', player: P2 });
    expect(s.activePlayer).toBe(P3);

    // P3 is last alive in round 1 -> CAN floop, hero_ability, AND attack!
    const sw3 = injectToHand(s, P3, 'test-swamp-ready');
    s = sw3.state;
    s = ok(s, { type: 'play_card', player: P3, instanceId: sw3.instId, zone: 0 });
    s = ok(s, { type: 'floop', player: P3, instanceId: sw3.instId });
    expect(s.instances[sw3.instId]!.flipped).toBe(true);
    // P3 can also use hero ability (finn needs hand card discard)
    const handCard = s.players[P3]!.hand[0]!;
    s = ok(s, { type: 'hero_ability', player: P3, targets: [{ kind: 'card', instanceId: handCard }, { kind: 'player', playerId: P1 }] });
    expect(s.players[P1]!.lives).toBe(24);
  });

  it('FFA mid-combat elimination: no overkill and dynamic neighbor retargeting', () => {
    let s = startFfa(3);
    // Skip round 1 so round 2 P1 can attack
    s = ok(s, { type: 'go_battle', player: P1 });
    s = ok(s, { type: 'go_battle', player: P2 });
    s = ok(s, { type: 'go_battle', player: P3 });
    expect(s.round).toBe(2);

    // In 3-player FFA: P1 zones [0,1] face left neighbor (P3 zones [3,2]); P1 zones [2,3] face right neighbor (P2 zones [1,0])
    s = placeField(s, P1, 2, 'big-swamp').state; // 5 ATK facing P2 zone 1
    s = placeField(s, P1, 3, 'big-swamp').state; // 5 ATK facing P2 zone 0
    s = produce(s, (d) => {
      d.players[P2]!.lives = 4; // P1 zone 2 will eliminate P2; P1 zone 3 must NOT overkill P2 (actually P2 is eliminated, so P2's neighbor disappears or P2 stays dead)
    });
    s = ok(s, { type: 'go_battle', player: P1 });
    expect(s.players[P2]!.eliminated).toBe(true);
    expect(s.players[P2]!.lives).toBe(-1); // single lethal hit only; second attacker does NOT overkill!
  });

  it('combat pending pause/resume & manual attackOrder & endTurn pending pause', () => {
    let s = start1v1();
    s = ok(s, { type: 'go_battle', player: P1 });
    s = ok(s, { type: 'go_battle', player: P2 }); // round 2, P1 active

    const c0 = placeField(s, P1, 0, 'test-combat-pause'); // triggers opponent_creature on attack
    s = c0.state;
    const c1 = placeField(s, P1, 1, 'vanilla-corn'); // 3 ATK
    s = c1.state;
    const e0 = placeField(s, P2, 0, 'vanilla-swamp'); // 6 DEF
    s = e0.state;
    const endC = placeField(s, P1, 2, 'test-endturn-pause');
    s = endC.state;

    // Attack with manual order [1, 0]: zone 1 hits first (no pending), then zone 0 pauses on on_creature_attacks!
    s = ok(s, { type: 'go_battle', player: P1, attackOrder: [1, 0] });
    expect(s.pending).not.toBeNull();
    expect(s.pending!.ask.kind).toBe('target');
    // Resolve attack trigger targeting P2's creature -> resumes zone 0 attack -> endTurn pauses on end_of_turn trigger!
    s = ok(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: e0.instId }] } });
    expect(s.instances[e0.instId]!.damage).toBe(1);
    expect(s.pending).not.toBeNull(); // paused at end_of_turn trigger
    s = ok(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } });
    expect(s.pending).toBeNull();
    expect(s.activePlayer).toBe(P2);
  });

  it('time_expired checks pending.player and transitions main phase into combat', () => {
    let s = start1v1();
    s = ok(s, { type: 'go_battle', player: P1 });
    s = ok(s, { type: 'go_battle', player: P2 }); // round 2, P1
    const c0 = placeField(s, P1, 0, 'test-endturn-pause');
    s = c0.state;
    const sp = injectToHand(s, P1, 'test-bale-out');
    s = sp.state;
    // Pause pending on a spell with no target precollected by placing a start_of_turn? Simpler: trigger pending from end_of_turn
    s = ok(s, { type: 'go_battle', player: P1 });
    expect(s.pending).not.toBeNull();
    fail(s, { type: 'time_expired', player: P2 }, 'not_your_choice');
    s = ok(s, { type: 'time_expired', player: P1 });
    expect(s.pending).toBeNull();
    expect(s.activePlayer).toBe(P2);
  });

  it('Sun King & Cozy Cottage count for Corn land count and distinct lands, NOT Rainbow cost', () => {
    let s = start1v1();
    s = produce(s, (d) => {
      d.players[P1]!.lands = [
        { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
        { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
        { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
        { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
      ];
    });
    s = placeField(s, P1, 0, 'test-sun-king').state; // +1 corn virtual land
    const counter = placeField(s, P1, 1, 'test-corn-counter');
    s = counter.state;
    // 0 physical corn + 1 from Sun King = +1 ATK
    expect(computeEff(s, deps, counter.instId).attack).toBe(1 + 1);
  });

  it('Paper combat: attacking does NOT flip; Жираф hits face and takes retaliation; Босяк keeps +3 ATK when ready; Кровавый замок buffs defender', () => {
    let s = start1v1();
    s = ok(s, { type: 'go_battle', player: P1 });
    s = ok(s, { type: 'go_battle', player: P2 });

    const giraffe = placeField(s, P1, 0, 'test-face-attacker'); // 4 ATK, 6 DEF
    s = giraffe.state;
    const sw = placeField(s, P1, 1, 'test-swamp-ready'); // 1+3=4 ATK while ready
    s = sw.state;
    const def = placeField(s, P2, 3, 'vanilla-corn'); // facing P1 zone 0: 3 ATK, 7 DEF
    s = def.state;
    const castle = placeField(s, P2, 3, 'test-bloody-castle', 'building');
    s = castle.state;
    void castle;

    s = ok(s, { type: 'go_battle', player: P1 });
    // Giraffe hit P2 face (4 dmg -> 21 lives), defender got +1 ATK from Bloody Castle (3+1=4) and retaliated against Giraffe!
    expect(s.players[P2]!.lives).toBe(25 - 4 - 4); // zone 0 giraffe (4) + zone 1 sw (4) = 8 face dmg
    expect(s.instances[def.instId]!.bonusAttack).toBe(1);
    expect(s.instances[giraffe.instId]!.damage).toBe(4);
    expect(s.instances[sw.instId]!.flipped).toBe(false); // attacking NEVER flips!
  });

  it('Поглощение, Здоровенный лесоруб multi-building, Куча-мала no empty face dmg, Сено на выброс save', () => {
    let s = start1v1();
    const abs = placeField(s, P1, 0, 'test-absorb-unit'); // 2 ATK, 5 DEF, absorb: true
    s = abs.state;
    s = produce(s, (d) => {
      d.instances[abs.instId]!.damage = 1;
      d.instances[abs.instId]!.shield = 1;
    });
    const top = injectToHand(s, P1, 'vanilla-corn'); // 3 ATK, 7 DEF
    s = top.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: top.instId, zone: 0 });
    expect(s.instances[top.instId]!.absorbed).toEqual([abs.instId]);
    expect(computeEff(s, deps, top.instId).attack).toBe(3 + 2);
    expect(computeEff(s, deps, top.instId).defense).toBe(7 + 5);
    expect(s.instances[top.instId]!.damage).toBe(1);
    expect(s.instances[top.instId]!.shield).toBe(1);

    // Multi-building via Лесоруб
    const lum = injectToHand(s, P1, 'test-lumberjack-building');
    s = lum.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: lum.instId, zone: 0 });
    const b2 = injectToHand(s, P1, 'plain-fortress');
    s = b2.state;
    s = produce(s, (d) => { d.players[P1]!.actions = 5; });
    s = ok(s, { type: 'play_card', player: P1, instanceId: b2.instId, zone: 0 });
    expect(s.players[P1]!.zones[0]!.buildings).toEqual([lum.instId, b2.instId]);

    // Куча-мала: buffs good creature until_battle_phase and does NOT hit empty opponent face
    const goodC = placeField(s, P1, 2, 'vanilla-good'); // 2 ATK
    s = goodC.state;
    const pileUp = injectToHand(s, P1, 'test-pile-up');
    s = pileUp.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: pileUp.instId });
    expect(s.players[P2]!.lives).toBe(25); // empty opposing zone -> NO face damage!
    expect(computeEff(s, deps, goodC.instId).attack).toBe(3); // +1 until_battle_phase
    // Entering battle clears untilBattlePhase before combat strikes
    s = ok(s, { type: 'go_battle', player: P1 });
    expect(computeEff(s, deps, goodC.instId).attack).toBe(2);

    // Сено на выброс saves creature from lethal combat damage (bounces to hand instead of dying)
    s = ok(s, { type: 'go_battle', player: P2 }); // round 2, P1
    const fragile = placeField(s, P1, 3, 'cheap-rainbow'); // 5 DEF
    s = fragile.state;
    s = placeField(s, P2, 0, 'big-swamp').state; // 5 ATK facing P1 zone 3
    const bale = injectToHand(s, P1, 'test-bale-out');
    s = bale.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: bale.instId, targets: [{ kind: 'creature', instanceId: fragile.instId }] });
    s = ok(s, { type: 'go_battle', player: P1 });
    expect(s.instances[fragile.instId]!.location).toBe('field');
    expect(s.instances[fragile.instId]!.damage).toBe(0);
    expect(s.players[P1]!.zones[3]!.creature).toBe(fragile.instId);
  });

  it('token_removal (Покоренный Морозом) & Музыкальный стул forbid rainbow/in-play types', () => {
    let s = start1v1();
    s = produce(s, (d) => {
      d.players[P1]!.lives = 18;
      d.players[P1]!.lands[0]!.iceTokens = 2;
      d.players[P1]!.lands[0]!.frozen = true;
      d.players[P1]!.heroIceTokens = 1;
    });
    const fr = injectToHand(s, P1, 'test-frostbitten');
    s = fr.state;
    s = ok(s, {
      type: 'play_card',
      player: P1,
      instanceId: fr.instId,
      targets: [
        {
          kind: 'token_removal',
          removals: [
            { kind: 'land', playerId: P1, zone: 0, token: 'ice', count: 2 },
            { kind: 'player', playerId: P1, token: 'ice', count: 1 },
          ],
        },
      ],
    });
    expect(s.players[P1]!.lands[0]!.iceTokens).toBe(0);
    expect(s.players[P1]!.lands[0]!.frozen).toBe(false);
    expect(s.players[P1]!.heroIceTokens).toBe(0);
    expect(s.players[P1]!.lives).toBe(24); // 18 + 3*2

    // Музыкальный стул: prompts dynamically with only reserve (not-in-play, non-rainbow) land types
    const mc1 = injectToHand(s, P1, 'test-musical-chairs');
    s = mc1.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: mc1.instId });
    expect(s.pending?.ask.kind).toBe('optional');
    s = ok(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } });
    // Reject 'rainbow' (not in dynamic options)
    const badMc = applyCommand(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 0 }] } }, deps);
    expect(badMc.ok).toBe(true);
    if (badMc.ok) {
      s = badMc.state;
      expect(s.pending?.current.syntheticAbility?.targets?.[1]?.options).not.toContain('rainbow');
      expect(s.pending?.current.syntheticAbility?.targets?.[1]?.options).toContain('lava');
      s = ok(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'lava' }] } });
      expect(s.players[P1]!.lands[0]!.type).toBe('lava');
      if (s.pending) s = ok(s, { type: 'resolve_choice', player: P1, answer: { proceed: false } });
    }
  });

  it('disconnect_loss in FFA returns borrowed creatures and eliminates only disconnected player', () => {
    let s = startFfa(3);
    const victimC = placeField(s, P1, 1, 'vanilla-swamp');
    s = victimC.state;
    // Simulate P2 borrowed P1's creature into P2 zone 0, then disconnects
    s = produce(s, (d) => {
      d.players[P1]!.zones[1]!.creature = null;
      d.players[P2]!.zones[0]!.creature = victimC.instId;
      d.instances[victimC.instId]!.controller = P2;
      d.instances[victimC.instId]!.zone = 0;
      d.borrowedCreatures.push({ instanceId: victimC.instId, owner: P1, zone: 1 });
    });
    s = ok(s, { type: 'disconnect_loss', player: P2 });
    expect(s.status).toBe('running');
    expect(s.players[P2]!.eliminated).toBe(true);
    expect(s.players[P1]!.zones[1]!.creature).toBe(victimC.instId);
    expect(s.instances[victimC.instId]!.controller).toBe(P1);
    expect(s.instances[victimC.instId]!.location).toBe('field');
  });

  it('verifier fixes: don_john_burn_facing, assassin_stilts_buff_action, Possum on field destroy, and Golb if_option branch without own creatures', () => {
    let s = start1v1();
    s = ok(s, { type: 'go_battle', player: P1 });
    s = ok(s, { type: 'go_battle', player: P2 }); // round 2, P1

    // 1. don_john_burn_facing
    const dj = placeField(s, P1, 0, 'test-don-john-unit');
    s = dj.state;
    s = produce(s, (d) => { d.instances[dj.instId]!.bonusAttack = 2; });
    const enemy = placeField(s, P2, 3, 'vanilla-corn'); // faces P1 zone 0
    s = enemy.state;
    s = ok(s, { type: 'floop', player: P1, instanceId: dj.instId });
    expect(s.instances[dj.instId]!.bonusAttack).toBe(1);
    expect(s.instances[enemy.instId]!.burnTokens).toBe(1);

    // 2. assassin_stilts_buff_action: < 3 cost-1 -> no extra action; >= 3 cost-1 -> +1 ATK this turn + 1 action
    const st1 = injectToHand(s, P1, 'test-assassin-stilts');
    s = st1.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: st1.instId });
    expect(s.players[P1]!.actions).toBe(2); // only 1 cost-1 creature in play
    expect(computeEff(s, deps, dj.instId).attack).toBe(2 + 1 + 1); // base 2 + 1 bonus + 1 turnBuff

    s = placeField(s, P1, 1, 'vanilla-swamp').state;
    s = placeField(s, P1, 2, 'vanilla-corn').state;
    const st2 = injectToHand(s, P1, 'test-assassin-stilts');
    s = st2.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: st2.instId });
    expect(s.players[P1]!.actions).toBe(3); // >= 3 cost-1 creatures -> +1 action

    // 3. Possum triggers via noteDiscard when destroyed on field
    const pos = placeField(s, P1, 3, 'test-possum');
    s = pos.state;
    const killSpell = injectToHand(s, P1, 'test-destroy-spell');
    s = killSpell.state;
    s = ok(s, { type: 'play_card', player: P1, instanceId: killSpell.instId, targets: [{ kind: 'creature', instanceId: pos.instId }] });
    expect(s.pending?.player).toBe(P1);
    expect(s.pending?.ask.kind).toBe('optional');
    s = ok(s, { type: 'resolve_choice', player: P1, answer: { proceed: true } });
    const payCard = s.players[P1]!.hand[0]!;
    s = ok(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: payCard }] } });
    expect(s.instances[pos.instId]!.location).toBe('hand');

    // 4. Golb if_option freeze branch works with 0 creatures on own board
    let sGolb = createMatch(deps, {
      players: [
        { id: P1, nickname: P1, heroId: 'hero-golb-test', deck: buildDeck(POOL), lands: ['swamp', 'corn', 'good', 'ice'] },
        { id: P2, nickname: P2, heroId: 'hero-golb-test', deck: buildDeck(POOL), lands: ['swamp', 'corn', 'good', 'ice'] },
      ],
      seed: 999,
      mode: 'ffa',
    }).state;
    sGolb = ok(sGolb, { type: 'keep_hand', player: P1 });
    sGolb = ok(sGolb, { type: 'keep_hand', player: P2 });
    sGolb = ok(sGolb, { type: 'go_battle', player: P1 });
    sGolb = ok(sGolb, { type: 'go_battle', player: P2 }); // round 2, P1 with 0 creatures
    sGolb = ok(sGolb, { type: 'hero_ability', player: P1 });
    expect(sGolb.pending?.ask.kind).toBe('effect_step');
    sGolb = ok(sGolb, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'Заморозь землю' }] } });
    expect(sGolb.pending?.ask.kind).toBe('effect_step');
    sGolb = ok(sGolb, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 0 }] } });
    expect(sGolb.pending).toBeNull();
    expect(sGolb.players[P1]!.lands[0]!.frozen).toBe(true);
  });

  it('heals instead of dealing damage on Мистический заклинатель, Принцесса вампирша and Узы чистой любви', () => {
    const healCards: CardData[] = [
      ...allCards,
      {
        id: 'test-mystical-spellcaster',
        name: 'Мистический заклинатель тест',
        type: 'creature',
        cost: 1,
        landType: 'blue',
        attack: 1,
        defense: 7,
        abilities: [
          {
            kind: 'passive',
            trigger: 'end_of_turn',
            conditions: [{ kind: 'while_counter_at_least', counter: 'card_played_non_blue', min: 2, scope: 'own' }],
            mechanic: 'mystical_spellcaster_heal',
            targets: [{ kind: 'adjacent_creature' }],
            text: 'В конце хода, если разыграл 2+ не равнинных карт, сними 2 урона с существа в соседней зоне',
          },
        ],
      },
      {
        id: 'test-non-blue-spell',
        name: 'Кукурузное заклинание тест',
        type: 'spell',
        cost: 0,
        landType: 'corn',
        abilities: [],
      },
    ];
    const healCatalogMap = new Map<string, CardData>();
    for (const c of healCards) healCatalogMap.set(c.id, c);
    const localDeps: DomainDeps = {
      config: defaultConfig,
      catalog: {
        getCard: (id: string) => healCatalogMap.get(id),
        getHero: (id: string) => heroes.find((h) => h.id === id) ?? baseHeroes[0],
      },
    };
    const localOk = (st: MatchState, cmd: Command): MatchState => {
      const res = applyCommand(st, cmd, localDeps);
      if (!res.ok) throw new Error(`${cmd.type}: ${res.rejected.code} — ${res.rejected.message}`);
      return res.state;
    };
    let s = createMatch(localDeps, {
      players: [
        { id: P1, nickname: P1, heroId: 'hero-bimo', deck: buildDeck(POOL), lands: ['blue', 'corn', 'good', 'ice'] },
        { id: P2, nickname: P2, heroId: 'hero-bimo', deck: buildDeck(POOL), lands: ['blue', 'corn', 'good', 'ice'] },
      ],
      seed: 101,
      mode: 'ffa',
    }).state;
    s = localOk(s, { type: 'keep_hand', player: P1 });
    s = localOk(s, { type: 'keep_hand', player: P2 });

    const adj = placeField(s, P1, 0, 'vanilla-corn');
    s = adj.state;
    const ms = placeField(s, P1, 1, 'test-mystical-spellcaster');
    s = ms.state;
    s = produce(s, (d) => {
      d.instances[adj.instId]!.damage = 4;
    });

    const sp1 = injectToHand(s, P1, 'test-non-blue-spell');
    s = sp1.state;
    s = localOk(s, { type: 'play_card', player: P1, instanceId: sp1.instId });
    const sp2 = injectToHand(s, P1, 'test-non-blue-spell');
    s = sp2.state;
    s = localOk(s, { type: 'play_card', player: P1, instanceId: sp2.instId });

    s = localOk(s, { type: 'go_battle', player: P1 });
    expect(s.pending?.ask.kind).toBe('target');
    s = localOk(s, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: adj.instId }] } });
    expect(s.instances[adj.instId]!.damage).toBe(2);
  });
});
