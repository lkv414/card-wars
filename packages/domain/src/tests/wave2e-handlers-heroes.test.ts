import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { freezeLand } from '../mechanics/primitives';
import { computeEff } from '../stats';
import type { CardData, HeroData, MatchState } from '../types';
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

const bigUnit: CardData = {
  id: 'w2e-big',
  name: 'Богатырь тест',
  type: 'creature',
  landType: 'corn',
  cost: 1,
  attack: 3,
  defense: 10,
};

const lowDefUnit: CardData = {
  id: 'w2e-low-def',
  name: 'Хрупкий жук тест',
  type: 'creature',
  landType: 'sand',
  cost: 1,
  attack: 1,
  defense: 2,
};

const sandUnit: CardData = {
  id: 'w2e-sand',
  name: 'Песочный друг тест',
  type: 'creature',
  landType: 'sand',
  cost: 1,
  attack: 1,
  defense: 8,
};

const blueCard: CardData = {
  id: 'w2e-blue',
  name: 'Синяя карта тест',
  type: 'spell',
  landType: 'blue',
  cost: 1,
  abilities: [{ kind: 'passive', trigger: 'on_cast', effect: { op: 'draw_cards', count: 1 }, text: '' }],
};

const applePieclops: CardData = {
  id: 'w2e-apple-pieclops',
  name: 'Яблочный пироклоп тест',
  type: 'creature',
  landType: 'good',
  cost: 0,
  attack: 2,
  defense: 8,
  abilities: [{ kind: 'passive', trigger: 'start_of_turn', mechanic: 'per_creature_heal_or_damage', params: { amount: 1 }, text: '' }],
};

const doctorSoftenstein: CardData = {
  id: 'w2e-softenstein',
  name: 'Доктор Мягкенштейн тест',
  type: 'creature',
  landType: 'good',
  cost: 0,
  attack: 1,
  defense: 10,
  abilities: [{ kind: 'active', cost: 0, mechanic: 'dr_kukolstein_heal', params: { amount: 2, threshold: 5 }, text: '' }],
};

const duetCard: CardData = {
  id: 'w2e-duet',
  name: 'Дуэт тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      mechanic: 'duet_heal_own_and_other',
      targets: [
        { kind: 'own_creature' },
        { kind: 'any_creature', filter: { controller: 'not_own' } },
      ],
      text: '',
    },
  ],
};

const matchyCard: CardData = {
  id: 'w2e-matchy',
  name: 'Точь-в-Точь тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'draw_two_and_deal_if_match_and_pass_self', targets: [{ kind: 'opponent_player' }], text: '' }],
};

const monocyclopsCard: CardData = {
  id: 'w2e-monocyclops',
  name: 'Моноциклоп тест',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 2,
  defense: 8,
  abilities: [{ kind: 'passive', trigger: 'start_of_turn', mechanic: 'each_player_draw_then_discard_choice', text: '' }],
};

const shadowPyramid: CardData = {
  id: 'w2e-shadow-pyramid',
  name: 'Теневая пирамида тест',
  type: 'building',
  landType: 'swamp',
  cost: 0,
  abilities: [{ kind: 'active', cost: 0, mechanic: 'draw_and_discard_if_creature_on_lane', text: '' }],
};

const sherbetBlast: CardData = {
  id: 'w2e-sherbet',
  name: 'Шербетный залп тест',
  type: 'spell',
  landType: 'ice',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'freeze_and_optional_redistribute_tokens', targets: [{ kind: 'landscape' }], text: '' }],
};

const volcanoCard: CardData = {
  id: 'w2e-volcano',
  name: 'Вулкан тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'volcano_destroy_and_erupt', targets: [{ kind: 'any_building' }], text: '' }],
};

const zazoSeeds: CardData = {
  id: 'w2e-zazo',
  name: 'Семена Зазо тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'zazo_seeds_buff', targets: [{ kind: 'own_creature', filter: { landType: 'sand' } }], text: '' }],
};

const twinsCard: CardData = {
  id: 'w2e-twins',
  name: 'Близнецы тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [{ kind: 'passive', trigger: 'on_cast', mechanic: 'twins_compare_top_deck', targets: [{ kind: 'any_player', filter: { excludeSelf: true } }], text: '' }],
};

const ladyBug: CardData = {
  id: 'w2e-lady-bug',
  name: 'Леди Жук тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 1,
  defense: 6,
  abilities: [{ kind: 'passive', trigger: 'start_of_turn', optional: true, mechanic: 'bounce_own_creature_with_low_def', targets: [{ kind: 'own_creature', filter: { maxDefense: 2 } }], text: '' }],
};

const vanillaBuilding: CardData = {
  id: 'w2e-bld',
  name: 'Сарай тест',
  type: 'building',
  landType: 'corn',
  cost: 0,
};

const bananaManHero: HeroData = {
  id: 'w2e-hero-banana',
  name: 'Бананочел тест',
  text: '',
  ability: { kind: 'active', cost: 0, oncePerTurn: true, mechanic: 'banana_man_bottom_peek', text: '' },
};

const gooseHero: HeroData = {
  id: 'w2e-hero-goose',
  name: 'Гусь Выберусь тест',
  text: '',
  wordSetup: { min: 1, max: 1, label: 'Буква' },
  ability: { kind: 'passive', mechanic: 'goose_goose_letter_discount', text: '' },
};

const marsHero: HeroData = {
  id: 'w2e-hero-mars',
  name: 'Король Марса тест',
  text: '',
  ability: { kind: 'passive', oncePerGame: true, mechanic: 'king_of_mars_coin_save', text: '' },
};

const muscleHero: HeroData = {
  id: 'w2e-hero-muscle',
  name: 'Принцесса Мускул тест',
  text: '',
  ability: { kind: 'active', cost: 1, oncePerTurn: true, mechanic: 'muscle_princess_buff_or_move', text: '' },
};

const pimmHero: HeroData = {
  id: 'w2e-hero-pimm',
  name: 'Терпеливая Святая Пим тест',
  text: '',
  ability: { kind: 'passive', mechanic: 'patient_saint_pimm_ice_win', text: '' },
};

const prismoHero: HeroData = {
  id: 'w2e-hero-prismo',
  name: 'Призмо тест',
  text: '',
  ability: {
    kind: 'passive',
    trigger: 'on_card_played',
    optional: true,
    oncePerTurn: true,
    conditions: [{ kind: 'while_played_distinct_land_types', min: 2 }],
    mechanic: 'prismo_land_variety_buff',
    targets: [{ kind: 'own_creature' }],
    text: '',
  },
};

const vampireKingHero: HeroData = {
  id: 'w2e-hero-vk',
  name: 'Король Вампиров тест',
  text: '',
  ability: { kind: 'passive', trigger: 'on_heal', mechanic: 'vampire_king_heal_redirect', text: '' },
};

const teleportCard: CardData = {
  id: 'teleport-cf2091e',
  name: 'Телепорт',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      effect: { op: 'move_creature', target: { kind: 'choice', index: 0 }, destination: { kind: 'choice', index: 1 }, side: 'own' },
      targets: [{ kind: 'own_creature' }, { kind: 'own_landscape', filter: { empty: true } }],
      text: '',
    },
  ],
};

const breakNewGroundCard: CardData = {
  id: 'break-new-ground-3ab3b06',
  name: 'Поднятие целины',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    { kind: 'passive', trigger: 'on_cast', mechanic: 'break_new_ground', text: '' },
  ],
};

const rockSlingerCard: CardData = {
  id: 'rock-slinger-4b86777',
  name: 'Камнемес',
  type: 'creature',
  landType: 'corn',
  cost: 1,
  attack: 1,
  defense: 6,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_enters_play',
      targets: [{ kind: 'lane_landscape' }],
      effect: { op: 'flip_land', target: { kind: 'choice', index: 0 }, down: true, rememberLinked: true },
      text: '',
    },
    {
      kind: 'passive',
      trigger: 'on_leave_play',
      effect: { op: 'flip_land', target: { kind: 'linked_land' }, down: false },
      text: '',
    },
  ],
};

const bounceSpellCard: CardData = {
  id: 'w2e-bounce-spell',
  name: 'Возврат тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      effect: { op: 'return_to_owner', target: { kind: 'choice', index: 0 } },
      targets: [{ kind: 'any_creature' }],
      text: '',
    },
  ],
};

const extraCards = new Map<string, CardData>(
  [
    bigUnit, lowDefUnit, sandUnit, blueCard, applePieclops, doctorSoftenstein,
    duetCard, matchyCard, monocyclopsCard, shadowPyramid, sherbetBlast,
    volcanoCard, zazoSeeds, twinsCard, ladyBug, vanillaBuilding, teleportCard,
    breakNewGroundCard, rockSlingerCard, bounceSpellCard,
  ].map((c) => [c.id, c]),
);

const extraHeroes = new Map<string, HeroData>(
  [bananaManHero, gooseHero, marsHero, muscleHero, pimmHero, prismoHero, vampireKingHero].map((h) => [h.id, h]),
);

const catalog: CardCatalog = {
  getCard: (id) => extraCards.get(id) ?? baseCatalog.getCard(id),
  getHero: (id) => extraHeroes.get(id) ?? baseCatalog.getHero(id),
};

const deps = { config: defaultConfig, catalog };

function makeRunning(opts?: { p1Hero?: string; p2Hero?: string; seed?: number }): MatchState {
  const { state } = createMatch(deps, {
    ...makeSetup(),
    seed: opts?.seed ?? 7,
    players: [
      { id: P1, nickname: 'P1', heroId: opts?.p1Hero ?? 'hero-bimo', deck: buildDeck(P1_POOL), lands: ['corn', 'blue', 'sand', 'swamp'] },
      { id: P2, nickname: 'P2', heroId: opts?.p2Hero ?? 'hero-bimo', deck: buildDeck(P2_POOL), lands: ['corn', 'blue', 'sand', 'swamp'] },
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

describe('wave 2e handlers & heroes', () => {
  it('apple-pieclops prompts per own creature to heal, damage, or skip', () => {
    let pieId = '';
    let allyId = '';
    const s = produce(makeRunning(), (d) => {
      pieId = putOnField(d, P2, applePieclops.id, 0, 'creature', 'p1');
      allyId = putOnField(d, P2, bigUnit.id, 1, 'creature', 'a1');
      d.instances[allyId]!.damage = 2;
    });
    let next = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(next.pending?.player).toBe(P2);
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'option', option: 'damage' }] } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'option', option: 'heal' }] } }, deps));
    expect(next.instances[pieId]!.damage).toBe(1);
    expect(next.instances[allyId]!.damage).toBe(1);
  });

  it('doctor-softenstein heals one adjacent creature under 5 dmg and heals all own creatures at >=5 dmg', () => {
    let docId = '';
    let allyA = '';
    let allyB = '';
    const s = produce(makeRunning(), (d) => {
      docId = putOnField(d, P1, doctorSoftenstein.id, 1, 'creature', 'doc');
      allyA = putOnField(d, P1, bigUnit.id, 0, 'creature', 'a');
      allyB = putOnField(d, P1, bigUnit.id, 2, 'creature', 'b');
      d.instances[allyA]!.damage = 3;
      d.instances[allyB]!.damage = 3;
    });
    let next = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: docId }, deps));
    expect(next.pending?.ask.kind).toBe('target');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: allyA }] } }, deps));
    expect(next.instances[allyA]!.damage).toBe(1);
    expect(next.instances[allyB]!.damage).toBe(3);

    const s2 = produce(s, (d) => { d.instances[docId]!.damage = 5; });
    const next2 = mustOk(applyCommand(s2, { type: 'floop', player: P1, instanceId: docId }, deps));
    expect(next2.instances[allyA]!.damage).toBe(1);
    expect(next2.instances[allyB]!.damage).toBe(1);
    expect(next2.instances[docId]!.damage).toBe(3);
  });

  it('duet heals own creature and not_own creature (rejecting own creature as 2nd target)', () => {
    let ownA = '';
    let ownB = '';
    let opp = '';
    let duetId = '';
    const s = produce(makeRunning(), (d) => {
      ownA = putOnField(d, P1, bigUnit.id, 0, 'creature', 'a');
      ownB = putOnField(d, P1, bigUnit.id, 1, 'creature', 'b');
      opp = putOnField(d, P2, bigUnit.id, 0, 'creature', 'o');
      d.instances[ownA]!.damage = 2;
      d.instances[ownB]!.damage = 2;
      d.instances[opp]!.damage = 2;
      duetId = putInHand(d, P1, duetCard.id, 'd1');
    });
    const bad = applyCommand(s, {
      type: 'play_card', player: P1, instanceId: duetId,
      targets: [{ kind: 'creature', instanceId: ownA }, { kind: 'creature', instanceId: ownB }],
    }, deps);
    expect(bad.ok).toBe(false);
    const ok = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: duetId,
      targets: [{ kind: 'creature', instanceId: ownA }, { kind: 'creature', instanceId: opp }],
    }, deps));
    expect(ok.instances[ownA]!.damage).toBe(1);
    expect(ok.instances[opp]!.damage).toBe(1);
  });

  it('matchy-matchy mills top 2 and deals their summed cost when costs match', () => {
    let mmId = '';
    const s = produce(makeRunning(), (d) => {
      const top2 = d.players[P1]!.deck.slice(0, 2);
      d.instances[top2[0]!]!.cardId = bigUnit.id;
      d.instances[top2[1]!]!.cardId = sandUnit.id;
      mmId = putInHand(d, P1, matchyCard.id, 'mm1');
    });
    const p2Before = s.players[P2]!.lives;
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: mmId,
      targets: [{ kind: 'player', playerId: P2 }],
    }, deps));
    expect(next.players[P2]!.lives).toBe(p2Before - 2);
  });

  it('monocyclops lets each alive player draw 1 and choose which card to discard', () => {
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P2, monocyclopsCard.id, 0, 'creature', 'mc1');
    });
    let next = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(next.pending?.player).toBe(P2);
    const p2Pick = next.players[P2]!.hand[0]!;
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: p2Pick }] } }, deps));
    expect(next.pending?.player).toBe(P1);
    const p1Pick = next.players[P1]!.hand[0]!;
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: p1Pick }] } }, deps));
    expect(next.players[P2]!.discard).toContain(p2Pick);
    expect(next.players[P1]!.discard).toContain(p1Pick);
  });

  it('shadow-pyramid draws 1 and prompts player to choose discard if own creature is in lane', () => {
    let spId = '';
    const s = produce(makeRunning(), (d) => {
      spId = putOnField(d, P1, shadowPyramid.id, 0, 'building', 'sp1');
      putOnField(d, P1, bigUnit.id, 0, 'creature', 'g1');
    });
    let next = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: spId }, deps));
    expect(next.pending?.ask.kind).toBe('target');
    const chosen = next.players[P1]!.hand[0]!;
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: chosen }] } }, deps));
    expect(next.players[P1]!.discard).toContain(chosen);
  });

  it('sherbet-blast freezes target land and optionally moves ice token to unfrozen land', () => {
    let sbId = '';
    const s = produce(makeRunning(), (d) => {
      sbId = putInHand(d, P1, sherbetBlast.id, 'sb1');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: sbId,
      targets: [{ kind: 'landscape', player: P2, zone: 0 }],
    }, deps));
    expect(next.players[P2]!.lands[0]!.iceTokens).toBe(1);
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, {
      type: 'resolve_choice',
      player: P1,
      answer: {
        targets: [
          { kind: 'token_removal', removals: [{ kind: 'land', playerId: P2, zone: 0, token: 'ice', count: 1 }] },
        ],
      },
    }, deps));
    next = mustOk(applyCommand(next, {
      type: 'resolve_choice',
      player: P1,
      answer: {
        targets: [{ kind: 'landscape', player: P2, zone: 1 }],
      },
    }, deps));
    expect(next.players[P2]!.lands[0]!.iceTokens).toBe(0);
    expect(next.players[P2]!.lands[1]!.iceTokens).toBe(1);
  });

  it('volcano destroys building, flips caster own land in that lane, and optionally deals 3 dmg', () => {
    let bldId = '';
    let oppC = '';
    let volId = '';
    const s = produce(makeRunning(), (d) => {
      bldId = putOnField(d, P2, vanillaBuilding.id, 3, 'building', 'vb'); // faces P1 zone 0
      oppC = putOnField(d, P2, bigUnit.id, 3, 'creature', 'vc');
      volId = putInHand(d, P1, volcanoCard.id, 'vol1');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: volId,
      targets: [{ kind: 'creature', instanceId: bldId }],
    }, deps));
    expect(next.instances[bldId]!.location).toBe('discard');
    expect(next.players[P1]!.lands[0]!.flipped).toBe(true);
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(next.instances[oppC]!.damage).toBe(3);
  });

  it('zazo-s-magic-seeds grants +2 ATK this turn per creature entered in adjacent zones', () => {
    let sandId = '';
    let zzId = '';
    const s = produce(makeRunning(), (d) => {
      sandId = putOnField(d, P1, sandUnit.id, 1, 'creature', 's1');
      d.zoneEntersThisTurn[`${P1}:0`] = 1;
      d.zoneEntersThisTurn[`${P2}:1`] = 2; // faces P1 zone 2 (adjacent to zone 1)
      zzId = putInHand(d, P1, zazoSeeds.id, 'zz1');
    });
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: zzId,
      targets: [{ kind: 'creature', instanceId: sandId }],
    }, deps));
    expect(computeEff(next, deps, sandId).attack).toBe(7); // 1 + 3*2
    expect(next.instances[sandId]!.bonusAttack).toBe(0);
  });

  it('twins compares costs and only gives opponent their top card on match', () => {
    let twId = '';
    const s = produce(makeRunning(), (d) => {
      d.instances[d.players[P1]!.deck[0]!]!.cardId = bigUnit.id;
      d.instances[d.players[P2]!.deck[0]!]!.cardId = lowDefUnit.id;
      twId = putInHand(d, P1, twinsCard.id, 'tw1');
    });
    const p2Hand = s.players[P2]!.hand.length;
    const next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: twId,
      targets: [{ kind: 'player', playerId: P2 }],
    }, deps));
    expect(next.players[P2]!.hand.length).toBe(p2Hand + 1);

    const sNo = produce(makeRunning(), (d) => {
      d.instances[d.players[P1]!.deck[0]!]!.cardId = bigUnit.id;
      d.instances[d.players[P2]!.deck[0]!]!.cardId = vanillaBuilding.id;
      twId = putInHand(d, P1, twinsCard.id, 'tw2');
    });
    const nextNo = mustOk(applyCommand(sNo, {
      type: 'play_card', player: P1, instanceId: twId,
      targets: [{ kind: 'player', playerId: P2 }],
    }, deps));
    expect(nextNo.players[P2]!.hand.length).toBe(sNo.players[P2]!.hand.length);
  });

  it('lady-bug bounces own creature with DEF <= 2', () => {
    let lowId = '';
    const s = produce(makeRunning(), (d) => {
      putOnField(d, P2, ladyBug.id, 0, 'creature', 'lb1');
      lowId = putOnField(d, P2, lowDefUnit.id, 1, 'creature', 'ld1');
    });
    let next = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'creature', instanceId: lowId }] } }, deps));
    expect(next.instances[lowId]!.location).toBe('hand');
  });

  it('banana-man peeks bottom card privately before letting player keep top or discard', () => {
    const s = makeRunning({ p1Hero: bananaManHero.id });
    const bottomId = s.players[P1]!.deck[s.players[P1]!.deck.length - 1]!;
    let next = mustOk(applyCommand(s, { type: 'hero_ability', player: P1 }, deps));
    expect(next.peeks[P1]).toEqual([bottomId]);
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'deck_top' }] } }, deps));
    expect(next.peeks[P1]).toBeUndefined();
    expect(next.players[P1]!.deck[0]).toBe(bottomId);
  });

  it('goose-goose discounts the first card starting with chosen letter each turn', () => {
    let fillerId = '';
    let matchId = '';
    const s = produce(makeRunning({ p1Hero: gooseHero.id }), (d) => {
      d.chosenWord[P1] = 'Б';
      fillerId = putInHand(d, P1, blueCard.id, 'f1'); // Синяя...
      matchId = putInHand(d, P1, bigUnit.id, 'm1'); // Богатырь...
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: fillerId }, deps));
    expect(next.players[P1]!.actions).toBe(4);
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: matchId, zone: 0 }, deps));
    expect(next.players[P1]!.actions).toBe(4); // discounted 1 -> 0
  });

  it('king-of-mars saves at 0 lives once per game and wipes tokens on heads', () => {
    const s = produce(makeRunning({ p2Hero: marsHero.id, seed: 3 }), (d) => {
      d.players[P2]!.lives = 1;
      const cid = putOnField(d, P1, bigUnit.id, 0, 'creature', 'atk');
      d.instances[cid]!.bonusAttack = 2;
      d.players[P2]!.lands[0]!.iceTokens = 1;
      d.players[P2]!.lands[0]!.frozen = true;
    });
    const res = applyCommand(s, { type: 'go_battle', player: P1 }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.players[P2]!.heroOncePerGameUsed).toBe(true);
    const coin = res.events.find((e) => e.type === 'coin_flipped');
    expect(coin).toBeDefined();
    if (coin?.type === 'coin_flipped' && coin.result === 'heads') {
      expect(res.state.players[P2]!.lives).toBe(1);
      expect(res.state.players[P2]!.lands[0]!.iceTokens).toBe(0);
    } else {
      expect(res.state.players[P2]!.lives).toBe(7);
    }
  });

  it('muscle-princess gives +1 ATK token and optionally moves an opponent creature', () => {
    let ownId = '';
    let oppId = '';
    const s = produce(makeRunning({ p1Hero: muscleHero.id }), (d) => {
      ownId = putOnField(d, P1, bigUnit.id, 0, 'creature', 'o1');
      oppId = putOnField(d, P2, bigUnit.id, 0, 'creature', 'e1');
    });
    let next = mustOk(applyCommand(s, { type: 'hero_ability', player: P1 }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: ownId }] } }, deps));
    expect(next.instances[ownId]!.bonusAttack).toBe(1);
    expect(next.instances[ownId]!.bonusDefense).toBe(0);
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: oppId }] } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: '2' }] } }, deps));
    expect(next.players[P2]!.zones[1]!.creature).toBe(oppId);
  });

  it('patient-saint-pimm redirects a freeze token onto the hero', () => {
    const s = makeRunning({ p1Hero: pimmHero.id });
    let sbId = '';
    const s2 = produce(s, (d) => {
      sbId = putInHand(d, P1, sherbetBlast.id, 'sb-pimm');
    });
    void freezeLand;
    let next = mustOk(applyCommand(s2, {
      type: 'play_card', player: P1, instanceId: sbId,
      targets: [{ kind: 'landscape', player: P1, zone: 0 }],
    }, deps));
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(next.players[P1]!.heroIceTokens).toBe(1);
    expect(next.players[P1]!.lands[0]!.iceTokens).toBe(0);
  });

  it('prismo buffs +1 ATK once per turn after playing 2 cards of distinct land types', () => {
    let c1 = '';
    let c2 = '';
    const s = produce(makeRunning({ p1Hero: prismoHero.id }), (d) => {
      c1 = putInHand(d, P1, bigUnit.id, 'p1');
      c2 = putInHand(d, P1, sandUnit.id, 'p2');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: c1, zone: 0 }, deps));
    expect(next.pending).toBeNull();
    next = mustOk(applyCommand(next, { type: 'play_card', player: P1, instanceId: c2, zone: 1 }, deps));
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: c1 }] } }, deps));
    expect(next.instances[c1]!.bonusAttack).toBe(1);
  });

  it('vampire-king redirects a creature heal into damage on another creature', () => {
    let ownId = '';
    let oppId = '';
    let duetId = '';
    const s = produce(makeRunning({ p1Hero: vampireKingHero.id }), (d) => {
      ownId = putOnField(d, P1, bigUnit.id, 0, 'creature', 'vk-own');
      oppId = putOnField(d, P2, bigUnit.id, 0, 'creature', 'vk-opp');
      d.instances[ownId]!.damage = 3;
      duetId = putInHand(d, P1, duetCard.id, 'vk-duet');
    });
    let next = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: duetId,
      targets: [{ kind: 'creature', instanceId: ownId }, { kind: 'creature', instanceId: oppId }],
    }, deps));
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: oppId }] } }, deps));
    expect(next.instances[ownId]!.damage).toBe(3);
    expect(next.instances[oppId]!.damage).toBe(1);
  });

  it('teleport-cf2091e rejects occupied own zones and moves creature to an empty own zone', () => {
    let c0 = '';
    let c2 = '';
    let tpId = '';
    const s = produce(makeRunning(), (d) => {
      c0 = putOnField(d, P1, bigUnit.id, 0, 'creature', 'tp-c0');
      c2 = putOnField(d, P1, sandUnit.id, 2, 'creature', 'tp-c2');
      tpId = putInHand(d, P1, 'teleport-cf2091e', 'tp-spell');
    });
    const badSame = applyCommand(s, {
      type: 'play_card', player: P1, instanceId: tpId,
      targets: [{ kind: 'creature', instanceId: c0 }, { kind: 'landscape', player: P1, zone: 0 }],
    }, deps);
    expect(badSame.ok).toBe(false);
    const badOther = applyCommand(s, {
      type: 'play_card', player: P1, instanceId: tpId,
      targets: [{ kind: 'creature', instanceId: c0 }, { kind: 'landscape', player: P1, zone: 2 }],
    }, deps);
    expect(badOther.ok).toBe(false);
    const ok = mustOk(applyCommand(s, {
      type: 'play_card', player: P1, instanceId: tpId,
      targets: [{ kind: 'creature', instanceId: c0 }, { kind: 'landscape', player: P1, zone: 3 }],
    }, deps));
    expect(ok.players[P1]!.zones[0]!.creature).toBeNull();
    expect(ok.players[P1]!.zones[3]!.creature).toBe(c0);
    expect(ok.players[P1]!.zones[2]!.creature).toBe(c2);
  });

  it('break-new-ground flips flipped land and moves ONLY building to zone with no buildings', () => {
    let b0 = '';
    let b1 = '';
    let c0 = '';
    let spId = '';
    const s = produce(makeRunning(), (d) => {
      d.players[P1]!.lands[2]!.flipped = true;
      b0 = putOnField(d, P1, vanillaBuilding.id, 0, 'building', 'bng-b0');
      b1 = putOnField(d, P1, vanillaBuilding.id, 1, 'building', 'bng-b1');
      c0 = putOnField(d, P1, bigUnit.id, 0, 'creature', 'bng-c0');
      spId = putInHand(d, P1, breakNewGroundCard.id, 'bng-sp');
    });
    let next = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: spId }, deps));
    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 2 }] } }, deps));
    expect(next.players[P1]!.lands[2]!.flipped).toBe(false);

    expect(next.pending?.ask.kind).toBe('optional');
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    // Pick building b0
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'creature', instanceId: b0 }] } }, deps));
    // Reject zone 1 (already has building b1)
    const bad = applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 1 }] } }, deps);
    expect(bad.ok).toBe(false);
    // Accept zone 3 (no buildings)
    next = mustOk(applyCommand(next, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'landscape', player: P1, zone: 3 }] } }, deps));
    expect(next.players[P1]!.zones[0]!.building).toBeNull();
    expect(next.players[P1]!.zones[3]!.building).toBe(b0);
    expect(next.players[P1]!.zones[1]!.building).toBe(b1);
    expect(next.players[P1]!.zones[0]!.creature).toBe(c0);

    // No flipped land and no building: resolves cleanly with zero prompts
    const sEmpty = produce(makeRunning(), (d) => {
      putOnField(d, P1, bigUnit.id, 0, 'creature', 'bng-only-c');
      spId = putInHand(d, P1, breakNewGroundCard.id, 'bng-sp2');
    });
    const afterEmpty = mustOk(applyCommand(sEmpty, { type: 'play_card', player: P1, instanceId: spId }, deps));
    expect(afterEmpty.pending).toBeNull();
  });

  it('rock-slinger unflips its linked land on death, discard_from_field, bounce, and owner elimination', () => {
    // 1. Combat/lethal death
    let rsId = '';
    const s1 = produce(makeRunning(), (d) => {
      rsId = putOnField(d, P1, rockSlingerCard.id, 0, 'creature', 'rs1');
      d.players[P2]!.lands[3]!.flipped = true;
      d.instances[rsId]!.linkedLand = { player: P2, zone: 3 };
      d.instances[rsId]!.damage = 6;
      d.simplifiedDiscard = true;
    });
    const afterDiscard = mustOk(applyCommand(s1, { type: 'discard_from_field', player: P1, instanceId: rsId }, deps));
    expect(afterDiscard.players[P2]!.lands[3]!.flipped).toBe(false);

    // 2. Bounce to hand via return_to_owner spell
    let rs2 = '';
    let bpId = '';
    const s2 = produce(makeRunning(), (d) => {
      rs2 = putOnField(d, P1, rockSlingerCard.id, 0, 'creature', 'rs2');
      d.players[P2]!.lands[3]!.flipped = true;
      d.instances[rs2]!.linkedLand = { player: P2, zone: 3 };
      bpId = putInHand(d, P1, bounceSpellCard.id, 'bp-rs');
    });
    const afterBounce = mustOk(applyCommand(s2, {
      type: 'play_card', player: P1, instanceId: bpId,
      targets: [{ kind: 'creature', instanceId: rs2 }],
    }, deps));
    expect(afterBounce.instances[rs2]!.location).toBe('hand');
    expect(afterBounce.players[P2]!.lands[3]!.flipped).toBe(false);

    // 3. Death by lethal combat damage (P1 attacks P2's rock-slinger)
    let rs3 = '';
    const s3 = produce(makeRunning(), (d) => {
      rs3 = putOnField(d, P2, rockSlingerCard.id, 0, 'creature', 'rs3');
      d.players[P1]!.lands[3]!.flipped = true;
      d.instances[rs3]!.linkedLand = { player: P1, zone: 3 };
      putOnField(d, P1, bigUnit.id, 3, 'creature', 'atk3');
      d.instances[rs3]!.damage = 4;
    });
    const afterCombat = mustOk(applyCommand(s3, { type: 'go_battle', player: P1 }, deps));
    expect(afterCombat.instances[rs3]!.location).toBe('discard');
    expect(afterCombat.players[P1]!.lands[3]!.flipped).toBe(false);

    // 4. Owner elimination (P2 surrenders) unflips P1's linked land
    const s4 = produce(makeRunning(), (d) => {
      const rs4 = putOnField(d, P2, rockSlingerCard.id, 0, 'creature', 'rs4');
      d.players[P1]!.lands[3]!.flipped = true;
      d.instances[rs4]!.linkedLand = { player: P1, zone: 3 };
    });
    const afterElim = mustOk(applyCommand(s4, { type: 'surrender', player: P2 }, deps));
    expect(afterElim.players[P1]!.lands[3]!.flipped).toBe(false);
  });
});
