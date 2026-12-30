import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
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

const bigUnit: CardData = { id: 'w2f-big', name: 'Громила', type: 'creature', landType: 'corn', cost: 2, attack: 3, defense: 10 };
const sandUnit: CardData = { id: 'w2f-sand', name: 'Песчаный шееглаз', type: 'creature', landType: 'sand', cost: 1, attack: 1, defense: 8 };
const rainbowSpell0: CardData = {
  id: 'w2f-rb-spell0',
  name: 'Радужный фокус',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', effect: { op: 'draw_cards', count: 1 }, text: '' }],
};
const cometCard: CardData = {
  id: 'w2f-comet',
  name: 'Древняя комета',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'ancient_comet_coinflip', text: '' }],
};
const azureCard: CardData = {
  id: 'w2f-azure',
  name: 'Лазурный шееглаз',
  type: 'creature',
  landType: 'blue',
  cost: 1,
  attack: 1,
  defense: 6,
  abilities: [{ kind: 'passive', trigger: 'on_enters_play', mechanic: 'azure_weeglas_draw', text: '' }],
};
const beetrootCard: CardData = {
  id: 'w2f-beetroot',
  name: 'Битрот',
  type: 'creature',
  landType: 'corn',
  cost: 2,
  attack: 1,
  defense: 8,
  abilities: [
    { kind: 'passive', mechanic: 'beetroot_attack_and_draw', text: '' },
    { kind: 'passive', trigger: 'on_death', conditions: [{ kind: 'if_payload_killer_self' }], effect: { op: 'draw_cards', count: 1 }, text: '' },
  ],
};
const blizzardCard: CardData = {
  id: 'w2f-blizzard',
  name: 'Лавинопард метели',
  type: 'creature',
  landType: 'ice',
  cost: 1,
  attack: 2,
  defense: 6,
  abilities: [{ kind: 'passive', trigger: 'on_enters_play', mechanic: 'blizzard_leopard_tax', text: '' }],
};
const champCard: CardData = {
  id: 'w2f-champ',
  name: 'Эмблема чемпиона',
  type: 'spell',
  landType: 'good',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'champions_emblem_heal', targets: [{ kind: 'any_creature' }], text: '' }],
};
const cloneCard: CardData = {
  id: 'w2f-clone',
  name: 'Клон',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'arm_free_play', params: { matchAnyInPlayName: true, expires: 'this_turn' }, text: '' }],
};
const cozyKilnCard: CardData = {
  id: 'w2f-kiln',
  name: 'Уютная печная',
  type: 'building',
  landType: 'lava',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_leave_play', conditions: [{ kind: 'if_payload_other' }, { kind: 'if_payload_zone_matches_self' }], mechanic: 'cozy_kiln_burn_owner', text: '' }],
};
const energyPotion: CardData = {
  id: 'w2f-energy',
  name: 'Зелье энергии',
  type: 'spell',
  landType: 'rainbow',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'energy_potion_next_turn', text: '' }],
};
const familyFeast: CardData = {
  id: 'w2f-feast',
  name: 'Семейное застолье',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'family_feast_draw', targets: [{ kind: 'any_player', filter: { excludeSelf: true } }, { kind: 'own_landscape', filter: { flipped: false } }], text: '' }],
};
const fieryCrater: CardData = {
  id: 'w2f-crater',
  name: 'Крепость огненного жерла',
  type: 'building',
  landType: 'lava',
  cost: 1,
  abilities: [{ kind: 'active', cost: 0, mechanic: 'fiery_crater_remove_burn_damage', targets: [{ kind: 'token_removal', tokenRemoval: { mode: 'exact_k', tokenTypes: ['burn'], min: 1, max: 1 } }], text: '' }],
};
const hugsCard: CardData = {
  id: 'w2f-hugs',
  name: 'Обнимашки',
  type: 'spell',
  landType: 'rainbow',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'hugs_mutual_destroy', targets: [{ kind: 'own_creature' }, { kind: 'lane_opponent_creature' }], text: '' }],
};
const ironNanny: CardData = {
  id: 'w2f-nanny',
  name: 'Железная няня',
  type: 'creature',
  landType: 'good',
  cost: 2,
  attack: 0,
  defense: 15,
  abilities: [{ kind: 'passive', trigger: 'on_enters_play', conditions: [{ kind: 'if_payload_other' }], mechanic: 'iron_nanny_buff', text: '' }],
};
const livingSands: CardData = {
  id: 'w2f-living-sands',
  name: 'Живая пустыня',
  type: 'creature',
  landType: 'sand',
  cost: 2,
  attack: 2,
  defense: 12,
  abilities: [{ kind: 'passive', mechanic: 'living_sands_taunt_and_restrict', text: '' }],
};
const neuromancer: CardData = {
  id: 'w2f-neuro',
  name: 'Нейромант',
  type: 'creature',
  landType: 'swamp',
  cost: 1,
  attack: 1,
  defense: 6,
  abilities: [{ kind: 'active', cost: 0, mechanic: 'neuromancer_play_and_banish', targets: [{ kind: 'own_discard_card', filter: { maxCost: 0 } }], text: '' }],
};
const zeroCreature: CardData = { id: 'w2f-zero', name: 'Мелочь', type: 'creature', landType: 'corn', cost: 0, attack: 1, defense: 3 };
const overboard: CardData = {
  id: 'w2f-overboard',
  name: 'За борт!',
  type: 'spell',
  landType: 'rainbow',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'overboard_bounce_free_play', targets: [{ kind: 'any_creature' }], text: '' }],
};
const plainsDrifter: CardData = {
  id: 'w2f-drifter',
  name: 'Равнинный скиталец',
  type: 'creature',
  landType: 'blue',
  cost: 1,
  attack: 2,
  defense: 6,
  abilities: [{ kind: 'active', cost: 0, maxUsesPerTurn: 1, mechanic: 'plains_drifter_swap', targets: [{ kind: 'own_creature', filter: { excludeSelf: true } }], text: '' }],
};
const quadronin: CardData = {
  id: 'w2f-quad',
  name: 'Квадронин',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 1,
  defense: 5,
  abilities: [{ kind: 'passive', trigger: 'start_of_turn', mechanic: 'quadronin_damage', text: '' }],
};
const sandCastle: CardData = {
  id: 'w2f-castle',
  name: 'Песчаный замок',
  type: 'building',
  landType: 'sand',
  cost: 1,
  abilities: [{ kind: 'active', cost: 0, conditions: [{ kind: 'while_zone_has_creature' }], additionalCost: { destroySelf: true }, mechanic: 'sand_castle_bounce_replay', text: '' }],
};
const sandboxPlay: CardData = {
  id: 'w2f-sandbox',
  name: 'Игра в песочнице',
  type: 'spell',
  landType: 'rainbow',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'sandbox_play_draw', text: '' }],
};
const tailGator: CardData = {
  id: 'w2f-tailgator',
  name: 'ХвостоКрок',
  type: 'creature',
  landType: 'swamp',
  cost: 1,
  attack: 2,
  defense: 5,
  abilities: [{ kind: 'passive', trigger: 'on_enters_play', effect: { op: 'draw_cards', count: { kind: 'per_counter', counter: 'creature_discarded', scope: 'own', amount: 1 } }, text: '' }],
};
const plumpPara: CardData = {
  id: 'w2f-plump',
  name: 'Пухлый арашютист',
  type: 'creature',
  landType: 'rainbow',
  cost: 2,
  attack: 2,
  defense: 8,
  abilities: [
    { kind: 'passive', trigger: 'on_enters_play', mechanic: 'enter_move_to_empty', params: { flipLand: true }, text: '' },
    { kind: 'passive', trigger: 'on_enters_play', effect: { op: 'set_instance_flag', target: { kind: 'this_creature' }, flag: 'cannotReplace' }, text: '' },
    { kind: 'passive', trigger: 'on_leave_play', effect: { op: 'flip_land', target: { kind: 'linked_land' }, down: false }, text: '' },
  ],
};

const extra = new Map<string, CardData>(
  [
    bigUnit, sandUnit, rainbowSpell0, cometCard, azureCard, beetrootCard,
    blizzardCard, champCard, cloneCard, cozyKilnCard, energyPotion,
    familyFeast, fieryCrater, hugsCard, ironNanny, livingSands, neuromancer,
    zeroCreature, overboard, plainsDrifter, quadronin, sandCastle, sandboxPlay,
    tailGator, plumpPara,
  ].map((c) => [c.id, c]),
);

const catalog: CardCatalog = {
  getCard: (id) => extra.get(id) ?? baseCatalog.getCard(id),
  getHero: (id) => baseCatalog.getHero(id),
};
const deps = { config: defaultConfig, catalog };

function makeRunning(seed = 11): MatchState {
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
    d.players[P1]!.lands.forEach((l) => { l.type = 'sand'; l.flipped = false; l.frozen = false; l.iceTokens = 0; });
    d.players[P2]!.lands.forEach((l) => { l.type = 'sand'; l.flipped = false; l.frozen = false; l.iceTokens = 0; });
    d.anyLand = true;
  });
}

function putInHand(d: MatchState, pid: string, cardId: string, suffix: string): string {
  const id = `t-${cardId}-${suffix}`;
  d.instances[id] = {
    id, cardId, controller: pid, owner: pid, location: 'hand', zone: null, slot: null,
    flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, burnTokens: 0, playedTurn: null,
  };
  d.players[pid]!.hand.push(id);
  return id;
}

function putOnField(d: MatchState, pid: string, cardId: string, zone: number, slot: 'creature' | 'building', suffix: string): string {
  const id = `t-${cardId}-${suffix}`;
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

describe('wave 2f non-trivial cards', () => {
  it('ancient-comet flips coin and either damages all own creatures or buffs +2 ATK', () => {
    let c1 = '';
    let sp = '';
    const s = produce(makeRunning(42), (d) => {
      c1 = putOnField(d, P1, bigUnit.id, 0, 'creature', 'c1');
      sp = putInHand(d, P1, cometCard.id, 'sp');
    });
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: sp }, deps));
    const damaged = next.instances[c1]!.damage === 2;
    const buffed = computeEff(next, deps, c1).attack === 5;
    expect(damaged || buffed).toBe(true);
  });

  it('azure-weeglas draws per sheeglaz each alive player controls', () => {
    let az = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, sandUnit.id, 0, 'creature', 'sh1');
      putOnField(d, P2, sandUnit.id, 0, 'creature', 'sh2');
      az = putInHand(d, P1, azureCard.id, 'az');
    });
    const p1Before = s.players[P1]!.hand.length - 1;
    const p2Before = s.players[P2]!.hand.length;
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: az, zone: 1 }, deps));
    expect(next.players[P1]!.hand.length).toBe(p1Before + 2);
    expect(next.players[P2]!.hand.length).toBe(p2Before + 1);
  });

  it('blizzard-leopard draws 2 if opponent declines to freeze a land', () => {
    let bl = '';
    const s = produce(makeRunning(), (d) => {
      bl = putInHand(d, P1, blizzardCard.id, 'bl');
    });
    const p1Before = s.players[P1]!.hand.length - 1;
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: bl, zone: 0 }, deps));
    expect(next.pending?.player).toBe(P2);
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'option', option: 'skip' }] } }, deps));
    expect(next.players[P1]!.hand.length).toBe(p1Before + 2);
  });

  it('champions-emblem heals 3 and grants +1 action if creature remains damaged', () => {
    let c1 = '';
    let sp = '';
    const s = produce(makeRunning(), (d) => {
      c1 = putOnField(d, P1, bigUnit.id, 0, 'creature', 'ce1');
      d.instances[c1]!.damage = 5;
      sp = putInHand(d, P1, champCard.id, 'ce-sp');
    });
    const actBefore = s.players[P1]!.actions;
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: sp, targets: [{ kind: 'creature', instanceId: c1 }] }, deps));
    expect(next.instances[c1]!.damage).toBe(2);
    expect(next.players[P1]!.actions).toBe(actBefore); // -1 cost +1 refund
  });

  it('clone makes next creature sharing a name with any in-play card free', () => {
    let cl = '';
    let copy = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P2, bigUnit.id, 0, 'creature', 'orig');
      cl = putInHand(d, P1, cloneCard.id, 'cl');
      copy = putInHand(d, P1, bigUnit.id, 'copy');
    });
    const actBefore = s.players[P1]!.actions;
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: cl }, deps));
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: copy, zone: 0 }, deps));
    expect(next.players[P1]!.actions).toBe(actBefore);
  });

  it('cozy-kiln burns opponent when burning opponent creature in its lane leaves play', () => {
    let oppC = '';
    let hg = '';
    let ownC = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, cozyKilnCard.id, 0, 'building', 'k1');
      ownC = putOnField(d, P1, bigUnit.id, 0, 'creature', 'oc1');
      oppC = putOnField(d, P2, bigUnit.id, 3, 'creature', 'op1'); // faces P1 zone 0
      d.instances[oppC]!.burnTokens = 1;
      hg = putInHand(d, P1, hugsCard.id, 'hg');
    });
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: hg,
      targets: [{ kind: 'creature', instanceId: ownC }, { kind: 'creature', instanceId: oppC }],
    }, deps));
    expect(next.players[P2]!.burnTokens).toBe(1);
  });

  it('energy-potion adds +2 actions on next turn', () => {
    let sp = '';
    const s = produce(makeRunning(), (d) => {
      sp = putInHand(d, P1, energyPotion.id, 'ep');
    });
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: sp }, deps));
    expect(next.players[P1]!.nextTurnActionDelta).toBe(2);
  });

  it('fiery-crater removes 1 burn token via token_removal and deals 3 damage', () => {
    let fc = '';
    let target = '';
    const s = produce(makeRunning(), (d) => {
      fc = putOnField(d, P1, fieryCrater.id, 0, 'building', 'fc');
      target = putOnField(d, P2, bigUnit.id, 0, 'creature', 'tg');
      d.instances[target]!.burnTokens = 2;
    });
    const next = mustOk(applyCommand(s, {
      type: 'floop', player: P1, instanceId: fc,
      targets: [{ kind: 'token_removal', removals: [{ kind: 'creature', instanceId: target, token: 'burn', count: 1 }] }],
    }, deps));
    expect(next.instances[target]!.burnTokens).toBe(1);
    expect(next.instances[target]!.damage).toBe(3);
  });

  it('iron-nanny gains +2 permanent ATK when another creature with ATK <= 3 enters play', () => {
    let nn = '';
    let small = '';
    const s = produce(makeRunning(), (d) => {
      nn = putOnField(d, P1, ironNanny.id, 0, 'creature', 'nn');
      small = putInHand(d, P1, sandUnit.id, 'sm');
    });
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: small, zone: 1 }, deps));
    expect(next.instances[nn]!.bonusAttack).toBe(2);
  });

  it('living-sands blocks controller from playing creatures', () => {
    let c = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, livingSands.id, 0, 'creature', 'ls');
      c = putInHand(d, P1, sandUnit.id, 'blocked');
    });
    const res = applyCommand(s, { type: 'play_card', player: P1, instanceId: c, zone: 1 }, deps);
    expect(res.ok).toBe(false);
  });

  it('neuromancer plays 0-cost creature from discard and banishes it at end of turn', () => {
    let nm = '';
    const zId = 'd-zero-1';
    const s = produce(makeRunning(), (d) => {
      nm = putOnField(d, P1, neuromancer.id, 0, 'creature', 'nm');
      d.instances[zId] = {
        id: zId, cardId: zeroCreature.id, controller: P1, owner: P1, location: 'discard', zone: null, slot: null,
        flipped: false, damage: 0, shield: 0, bonusAttack: 0, bonusDefense: 0, burnTokens: 0, playedTurn: null,
      };
      d.players[P1]!.discard.push(zId);
    });
    let next = mustOk(applyCommand(s, {
      type: 'floop', player: P1, instanceId: nm,
      targets: [{ kind: 'card', instanceId: zId }],
    }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 1 }] } }, deps));
    expect(next.instances[zId]!.location).toBe('field');
    expect(next.instances[zId]!.banishAtEndOfTurn).toBe(next.turn);
  });

  it('overboard bounces own creature and makes replaying it free this turn', () => {
    let c1 = '';
    let ob = '';
    const s = produce(makeRunning(), (d) => {
      c1 = putOnField(d, P1, bigUnit.id, 0, 'creature', 'ob-c1');
      ob = putInHand(d, P1, overboard.id, 'ob');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: ob, targets: [{ kind: 'creature', instanceId: c1 }] }, deps));
    const actBefore = next.players[P1]!.actions;
    expect(next.instances[c1]!.location).toBe('hand');
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: c1, zone: 2 }, deps));
    expect(next.players[P1]!.actions).toBe(actBefore);
  });

  it('plains-drifter swaps with another own creature (non-floop) and buffs both +1 ATK', () => {
    let dr = '';
    let ally = '';
    const s = produce(makeRunning(), (d) => {
      dr = putOnField(d, P1, plainsDrifter.id, 0, 'creature', 'dr');
      ally = putOnField(d, P1, bigUnit.id, 2, 'creature', 'al');
    });
    const next = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: dr, targets: [{ kind: 'creature', instanceId: ally }] }, deps));
    expect(next.instances[dr]!.zone).toBe(2);
    expect(next.instances[ally]!.zone).toBe(0);
    expect(next.instances[dr]!.flipped).toBe(false);
    expect(computeEff(next, deps, dr).attack).toBe(3);
    expect(computeEff(next, deps, ally).attack).toBe(4);
  });

  it('sandbox-play draws 1 per unique creature landType in play', () => {
    let sp = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P1, bigUnit.id, 0, 'creature', 'sb-c'); // corn
      putOnField(d, P1, sandUnit.id, 1, 'creature', 'sb-s'); // sand
      putOnField(d, P2, bigUnit.id, 0, 'creature', 'sb-c2'); // corn (dup)
      putOnField(d, P2, azureCard.id, 1, 'creature', 'sb-b'); // blue
      sp = putInHand(d, P1, sandboxPlay.id, 'sb-sp');
    });
    const before = s.players[P1]!.hand.length - 1;
    const next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: sp }, deps));
    expect(next.players[P1]!.hand.length).toBe(before + 3);
  });

  it('plump-parachutist moves to chosen empty land, flips it down, and unflips on leave play', () => {
    let pp = '';
    const s = produce(makeRunning(), (d) => {
      pp = putInHand(d, P1, plumpPara.id, 'pp');
      d.simplifiedDiscard = true;
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: pp, zone: 0 }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P2, zone: 2 }] } }, deps));
    expect(next.instances[pp]!.controller).toBe(P2);
    expect(next.instances[pp]!.zone).toBe(2);
    expect(next.players[P2]!.lands[2]!.flipped).toBe(true);
    next = produce(next, (d) => {
      d.activePlayer = P2;
      d.activePlayers = [P2];
    });
    next = mustOk(applyCommand(next, { type: 'discard_from_field', player: P2, instanceId: pp }, deps));
    expect(next.players[P2]!.lands[2]!.flipped).toBe(false);
  });

  it('beetroot buffs ATK by hand size, family-feast draws per matching opponent creature, tail-gator counts own discarded creatures', () => {
    let bt = '';
    let ff = '';
    let tg = '';
    const s = produce(makeRunning(), (d) => {
      bt = putOnField(d, P1, beetrootCard.id, 0, 'creature', 'bt');
      putOnField(d, P2, sandUnit.id, 0, 'creature', 'ff-s');
      putOnField(d, P2, azureCard.id, 1, 'creature', 'ff-b');
      ff = putInHand(d, P1, familyFeast.id, 'ff');
      tg = putInHand(d, P1, tailGator.id, 'tg');
      d.turnCounters[`creature_discarded:${P1}`] = 2;
      putOnField(d, P1, quadronin.id, 1, 'creature', 'q1');
      putOnField(d, P1, sandCastle.id, 2, 'building', 'sc1');
      putInHand(d, P1, rainbowSpell0.id, 'rb0-extra');
    });
    expect(computeEff(s, deps, bt).attack).toBe(1 + s.players[P1]!.hand.length);
    const beforeFf = s.players[P1]!.hand.length - 1;
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: ff,
      targets: [{ kind: 'player', playerId: P2 }, { kind: 'landscape', player: P1, zone: 0 }],
    }, deps));
    expect(next.players[P1]!.hand.length).toBe(beforeFf + 1);
    const beforeTg = next.players[P1]!.hand.length - 1;
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: tg, zone: 3 }, deps));
    expect(next.players[P1]!.hand.length).toBe(beforeTg + 2);
  });
});
