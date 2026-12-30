import { describe, expect, it } from 'vitest';
import { validateDeckRules } from '../deck';
import { produce } from 'immer';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { handCardHints, matchingLandCount } from '../match/play';
import { evaluateFloop } from '../match/floop';
import { canPlayTopOfDeck } from '../mechanics/modifiers';
import type { CardData, HeroData } from '../types';
import { catalog as baseCatalog, defaultConfig, mustOk } from './helpers';

const vanillaCreature = (id: string, landType: CardData['landType'], cost: number, attack: number, defense: number): CardData => ({
  id,
  name: id,
  type: 'creature',
  cost,
  landType,
  attack,
  defense,
});

const vanillaSpell = (id: string, cost: number): CardData => ({
  id,
  name: id,
  type: 'spell',
  cost,
  landType: 'blue',
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      effect: { op: 'draw_cards', target: { kind: 'self_player' }, count: 1 },
      text: 'draw 1',
    },
  ],
});

const testCards: Record<string, CardData> = {
  'c-corn-1': vanillaCreature('c-corn-1', 'corn', 0, 1, 5),
  'c-corn-big': vanillaCreature('c-corn-big', 'corn', 1, 4, 5),
  'c-corn-tiny': vanillaCreature('c-corn-tiny', 'corn', 0, 2, 1),
  'c-corn-tank': vanillaCreature('c-corn-tank', 'corn', 0, 2, 10),
  's-1': vanillaSpell('s-1', 1),
  's-2': vanillaSpell('s-2', 1),
  's-3': vanillaSpell('s-3', 1),
  's-4': vanillaSpell('s-4', 1),
  's-5': vanillaSpell('s-5', 1),
  's-cost-2': vanillaSpell('s-cost-2', 2),
  's-cost-0': vanillaSpell('s-cost-0', 0),
  'holy-knight': {
    id: 'holy-knight',
    name: 'Holy Knight',
    type: 'creature',
    cost: 0,
    landType: 'corn',
    attack: 0,
    defense: 13,
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_death',
        mechanic: 'holy_knight_month_buff',
        conditions: [{ kind: 'if_payload_other' }],
        text: '',
      },
    ],
  },
  'tricky-deals': {
    id: 'tricky-deals',
    name: 'Tricky Deals',
    type: 'spell',
    cost: 0,
    landType: 'swamp',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        mechanic: 'tricky_deals_hand_comparison',
        text: '',
      },
    ],
  },
  'home-field': {
    id: 'home-field',
    name: 'Home Field',
    type: 'building',
    cost: 0,
    landType: 'sand',
    abilities: [
      {
        kind: 'passive',
        mechanic: 'home_field_coinflip_reroll',
        text: '',
      },
    ],
  },
  'ancient-comet': {
    id: 'ancient-comet',
    name: 'Ancient Comet',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        mechanic: 'ancient_comet_coinflip',
        text: '',
      },
    ],
  },
  flickerbug: {
    id: 'flickerbug',
    name: 'Flickerbug',
    type: 'creature',
    cost: 0,
    landType: 'lava',
    attack: 3,
    defense: 9,
    abilities: [
      {
        kind: 'passive',
        mechanic: 'flickerbug_deck_play',
        text: '',
      },
    ],
  },
  'x-ray-vision': {
    id: 'x-ray-vision',
    name: 'X-Ray Vision',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        mechanic: 'x_ray_vision_play',
        text: '',
      },
    ],
  },
  'holographic-bunny': {
    id: 'holographic-bunny',
    name: 'Holographic Bunny',
    type: 'creature',
    cost: 0,
    landType: 'rainbow',
    attack: 0,
    defense: 4,
    coOccupant: true,
    abilities: [
      {
        kind: 'passive',
        effect: {
          op: 'damage_redirect',
          from: { kind: 'this_lane_creature' },
          excludeSelf: true,
        },
        text: '',
      },
    ],
  },
  'crust-crusher': {
    id: 'crust-crusher',
    name: 'Crust Crusher',
    type: 'creature',
    cost: 0,
    landType: 'corn',
    attack: 2,
    defense: 8,
    coOccupant: true,
    abilities: [
      {
        kind: 'passive',
        effect: {
          op: 'damage_redirect',
          from: { kind: 'this_lane_creature' },
          excludeSelf: true,
        },
        text: '',
      },
    ],
  },
  'bolt-2': {
    id: 'bolt-2',
    name: 'Bolt 2',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'any_creature' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 },
        text: '',
      },
    ],
  },
  'bolt-5': {
    id: 'bolt-5',
    name: 'Bolt 5',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'any_creature' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 5 },
        text: '',
      },
    ],
  },
  'freedom-stack': {
    id: 'freedom-stack',
    name: 'Freedom Stack',
    type: 'building',
    cost: 1,
    landType: 'corn',
    abilities: [
      {
        kind: 'active',
        cost: 0,
        noFlip: true,
        additionalCost: { discardFromHand: 1 },
        effect: {
          op: 'set_land_type',
          target: { kind: 'this_lane_land' },
          landType: 'chosen',
          until: 'next_own_turn',
        },
        targets: [
          {
            kind: 'choose_option',
            options: ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'],
          },
        ],
        text: '',
      },
    ],
  },
  'flip-own-land': {
    id: 'flip-own-land',
    name: 'Flip Own Land',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'own_landscape' }],
        effect: { op: 'flip_land', target: { kind: 'choice', index: 0 }, down: true },
        text: '',
      },
    ],
  },
};

const testHeroes: Record<string, HeroData> = {
  'hero-baby': {
    id: 'hero-baby',
    name: 'Baby Finn and Jake',
    text: '',
    deckRules: { maxCreatureAttack: 3 },
  },
  'hero-betty': {
    id: 'hero-betty',
    name: 'Betty',
    text: '',
    deckRules: {
      minDeckSizeDelta: 5,
      startingResearchNotes: { count: 5, cardType: 'spell', exactCost: 1, distinct: true },
    },
    ability: {
      kind: 'active',
      cost: 1,
      oncePerTurn: true,
      mechanic: 'betty_notes_play',
      text: '',
    },
  },
};

const catalog: CardCatalog = {
  getCard: (id) => testCards[id] ?? baseCatalog.getCard(id),
  getHero: (id) => testHeroes[id] ?? baseCatalog.getHero(id),
};

const deps = { config: defaultConfig, catalog };

function makeLegalMixedDeck(size = 40): string[] {
  const pool = [
    'c-corn-1', 'c-corn-tank', 'c-corn-tiny', 'holy-knight', 'tricky-deals',
    'home-field', 'ancient-comet', 'flickerbug', 'x-ray-vision', 'holographic-bunny',
    'crust-crusher', 'bolt-2', 'bolt-5', 's-cost-0', 's-cost-2',
  ];
  const out: string[] = [];
  for (const id of pool) {
    for (let k = 0; k < 3 && out.length < size; k++) out.push(id);
  }
  return out;
}

function setupRunning(opts?: {
  p1Hero?: string;
  p2Hero?: string;
  p1Deck?: string[];
  p2Deck?: string[];
  is31DayMonth?: boolean;
  seed?: number;
}) {
  const { state } = createMatch(deps, {
    players: [
      {
        id: 'p1',
        nickname: 'P1',
        heroId: opts?.p1Hero ?? 'hero-bimo',
        lands: ['corn', 'blue', 'sand', 'swamp'],
        deck: opts?.p1Deck ?? makeLegalMixedDeck(40),
      },
      {
        id: 'p2',
        nickname: 'P2',
        heroId: opts?.p2Hero ?? 'hero-billy',
        lands: ['corn', 'blue', 'sand', 'swamp'],
        deck: opts?.p2Deck ?? makeLegalMixedDeck(40),
      },
    ],
    seed: opts?.seed ?? 42,
    instantStart: true,
    is31DayMonth: opts?.is31DayMonth,
  });
  return state;
}

function putInHand(state: ReturnType<typeof setupRunning>, pid: string, cardId: string): [ReturnType<typeof setupRunning>, string] {
  const id = `test-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (d) => {
    d.instances[id] = {
      id,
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
    d.players[pid]!.hand.push(id);
  });
  return [next, id];
}

function putOnDeckTop(state: ReturnType<typeof setupRunning>, pid: string, cardId: string): [ReturnType<typeof setupRunning>, string] {
  const id = `test-top-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (d) => {
    d.instances[id] = {
      id,
      cardId,
      controller: pid,
      owner: pid,
      location: 'deck',
      zone: null,
      slot: null,
      flipped: false,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      playedTurn: null,
    };
    d.players[pid]!.deck.unshift(id);
  });
  return [next, id];
}

function putOnField(
  state: ReturnType<typeof setupRunning>,
  pid: string,
  cardId: string,
  zone: number,
  slot: 'creature' | 'building' = 'creature',
): [ReturnType<typeof setupRunning>, string] {
  const id = `test-field-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (d) => {
    d.instances[id] = {
      id,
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
    const z = d.players[pid]!.zones[zone]!;
    if (slot === 'creature') {
      const list = z.creatures ? [...z.creatures] : z.creature ? [z.creature] : [];
      list.push(id);
      z.creatures = list;
      z.creature = list[0]!;
    } else {
      const list = z.buildings ? [...z.buildings] : z.building ? [z.building] : [];
      list.push(id);
      z.buildings = list;
      z.building = list[0]!;
    }
  });
  return [next, id];
}

function makeBettyDeck(): string[] {
  const base = makeLegalMixedDeck(40);
  return [...base, 's-1', 's-2', 's-3', 's-4', 's-5'];
}

describe('Wave 3 subsystems', () => {
  it('enforces Baby Finn and Jake maxCreatureAttack <= 3 in validateDeckRules', () => {
    const bad = validateDeckRules(
      { heroId: 'hero-baby', lands: ['corn', 'corn', 'corn', 'corn'], cards: [...makeLegalMixedDeck(39), 'c-corn-big'] },
      deps,
    );
    expect(bad.some((i) => i.code === 'creature_attack_exceeds_hero_limit')).toBe(true);

    const good = validateDeckRules(
      { heroId: 'hero-baby', lands: ['corn', 'corn', 'corn', 'corn'], cards: makeLegalMixedDeck(40) },
      deps,
    );
    expect(good).toEqual([]);
  });

  it('enforces Betty deckRules, extracts 5 distinct 1-cost spells at start, and arms card-specific free play', () => {
    const tooSmall = validateDeckRules(
      { heroId: 'hero-betty', lands: ['blue', 'blue', 'corn', 'corn'], cards: [...makeLegalMixedDeck(35), 's-1', 's-2', 's-3', 's-4', 's-5'] },
      deps,
    );
    expect(tooSmall.some((i) => i.code === 'deck_too_small' && i.minimum === 45)).toBe(true);

    const missingNotes = validateDeckRules(
      { heroId: 'hero-betty', lands: ['blue', 'blue', 'corn', 'corn'], cards: [...makeLegalMixedDeck(40), 's-1', 's-2', 's-3', 's-4', 's-cost-2'] },
      deps,
    );
    expect(missingNotes.some((i) => i.code === 'missing_required_research_notes')).toBe(true);

    const bettyDeck = makeBettyDeck();
    expect(validateDeckRules({ heroId: 'hero-betty', lands: ['blue', 'blue', 'corn', 'corn'], cards: bettyDeck }, deps)).toEqual([]);

    const state = setupRunning({ p1Hero: 'hero-betty', p1Deck: bettyDeck });
    const p1 = state.players.p1!;
    expect(p1.researchNotes).toHaveLength(5);
    expect(p1.deck.length + p1.hand.length + p1.researchNotes!.length).toBe(45);
    const noteCardIds = new Set(p1.researchNotes!.map((id) => state.instances[id]!.cardId));
    expect(noteCardIds.size).toBe(5);
    for (const id of p1.researchNotes!) {
      expect(state.instances[id]!.location).toBe('removed');
      expect(catalog.getCard(state.instances[id]!.cardId)?.cost).toBe(1);
    }

    // Activate Betty hero ability (round 2 so round-1 restriction does not block active hero)
    const [readyState, otherSpellId] = putInHand(
      produce(state, (d) => {
        d.round = 2;
        d.players.p1!.actions = 2;
      }),
      'p1',
      's-cost-2',
    );
    const res = applyCommand(readyState, { type: 'hero_ability', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    const p1After = res.state.players.p1!;
    expect(p1After.researchNotes).toHaveLength(4);
    const drawnNoteId = p1After.hand[p1After.hand.length - 1]!;
    expect(res.events.some((e) => e.type === 'cards_revealed' && e.cardIds[0] === res.state.instances[drawnNoteId]!.cardId)).toBe(true);
    // Revealed note is free, OTHER card in hand is NOT free!
    expect(handCardHints(res.state, deps, 'p1', drawnNoteId).effectiveCost).toBe(0);
    expect(handCardHints(res.state, deps, 'p1', otherSpellId).effectiveCost).toBe(2);
  });

  it('triggers Holy Knight only on 31-day months when another creature dies', () => {
    const [s31a, knight31] = putOnField(setupRunning({ is31DayMonth: true }), 'p1', 'holy-knight', 0);
    const [s31b, victim31] = putOnField(s31a, 'p2', 'c-corn-tiny', 0);
    const [s31, bolt31] = putInHand(s31b, 'p1', 'bolt-2');
    const res31 = mustOk(applyCommand(
      s31,
      { type: 'play_card', player: 'p1', instanceId: bolt31, targets: [{ kind: 'creature', instanceId: victim31 }] },
      deps,
    ));
    expect(res31.instances[knight31]!.bonusAttack).toBe(1);

    const [s30a, knight30] = putOnField(setupRunning({ is31DayMonth: false }), 'p1', 'holy-knight', 0);
    const [s30b, victim30] = putOnField(s30a, 'p2', 'c-corn-tiny', 0);
    const [s30, bolt30] = putInHand(s30b, 'p1', 'bolt-2');
    const res30 = mustOk(applyCommand(
      s30,
      { type: 'play_card', player: 'p1', instanceId: bolt30, targets: [{ kind: 'creature', instanceId: victim30 }] },
      deps,
    ));
    expect(res30.instances[knight30]!.bonusAttack).toBe(0);
  });

  it('resolves Tricky Deals with opponent guess, hand reveal, and correct/wrong rewards', () => {
    const s0 = produce(setupRunning(), (d) => {
      d.players.p1!.hand = [];
      d.players.p2!.hand = [];
    });
    const [s1, td] = putInHand(s0, 'p1', 'tricky-deals');
    const [s2] = putInHand(s1, 'p1', 's-cost-2'); // caster sum after casting td = 2
    const [s3] = putInHand(s2, 'p2', 's-cost-0'); // opp sum = 0
    const [s4, hurt] = putOnField(s3, 'p1', 'c-corn-tank', 0);
    const s = produce(s4, (d) => {
      d.instances[hurt]!.damage = 6;
    });
    const actionsBefore = s.players.p1!.actions;

    // Cast -> asks opponent p2 to guess
    const castState = mustOk(applyCommand(s, { type: 'play_card', player: 'p1', instanceId: td }, deps));
    expect(castState.pending?.player).toBe('p2');
    expect(castState.pending?.ask.kind).toBe('target');

    // Wrong guess ('Ниже', since p1 sum 2 > p2 sum 0) -> +1 AP & mandatory heal 3
    const wrongRes = applyCommand(
      castState,
      { type: 'resolve_choice', player: 'p2', answer: { targets: [{ kind: 'option', option: 'Ниже' }] } },
      deps,
    );
    expect(wrongRes.ok).toBe(true);
    if (!wrongRes.ok) throw new Error(wrongRes.rejected.message);
    expect(wrongRes.events.filter((e) => e.type === 'cards_revealed').length).toBeGreaterThanOrEqual(2);
    expect(wrongRes.state.players.p1!.actions).toBe(actionsBefore + 1);
    const healedWrong = mustOk(applyCommand(
      wrongRes.state,
      { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: hurt }] } },
      deps,
    ));
    expect(healedWrong.instances[hurt]!.damage).toBe(3);

    // Correct guess ('Выше') -> optional heal 5, no +1 AP
    const correctState = mustOk(applyCommand(
      castState,
      { type: 'resolve_choice', player: 'p2', answer: { targets: [{ kind: 'option', option: 'Выше' }] } },
      deps,
    ));
    expect(correctState.players.p1!.actions).toBe(actionsBefore);
    expect(correctState.pending?.ask.kind).toBe('optional');
    const accept = mustOk(applyCommand(correctState, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps));
    const healedCorrect = mustOk(applyCommand(
      accept,
      { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: hurt }] } },
      deps,
    ));
    expect(healedCorrect.instances[hurt]!.damage).toBe(1);
  });

  it('rerolls coin flips with Home Field only when controller has <= 10 lives', () => {
    const [sLow0] = putOnField(setupRunning({ seed: 7 }), 'p1', 'home-field', 2, 'building');
    const sLow1 = produce(sLow0, (d) => {
      d.players.p1!.lives = 8;
    });
    const [sLow, cometLow] = putInHand(sLow1, 'p1', 'ancient-comet');
    const resLow = applyCommand(sLow, { type: 'play_card', player: 'p1', instanceId: cometLow }, deps);
    expect(resLow.ok).toBe(true);
    if (!resLow.ok) throw new Error(resLow.rejected.message);
    const flipsLow = resLow.events.filter((e) => e.type === 'coin_flipped');
    expect(flipsLow).toHaveLength(2);
    if (flipsLow[0]!.type === 'coin_flipped' && flipsLow[1]!.type === 'coin_flipped' && flipsLow[0]!.result === flipsLow[1]!.result) {
      expect(resLow.state.players.p1!.lives).toBe(9);
    }

    const [sHigh0] = putOnField(setupRunning({ seed: 7 }), 'p1', 'home-field', 2, 'building');
    const sHigh1 = produce(sHigh0, (d) => {
      d.players.p1!.lives = 20;
    });
    const [sHigh, cometHigh] = putInHand(sHigh1, 'p1', 'ancient-comet');
    const resHigh = applyCommand(sHigh, { type: 'play_card', player: 'p1', instanceId: cometHigh }, deps);
    expect(resHigh.ok).toBe(true);
    if (!resHigh.ok) throw new Error(resHigh.rejected.message);
    expect(resHigh.events.filter((e) => e.type === 'coin_flipped')).toHaveLength(1);
  });

  it('supports top-of-deck play at +1 AP with Flickerbug (hand <= 1) and X-Ray Vision', () => {
    const [s0] = putOnField(setupRunning(), 'p1', 'flickerbug', 0);
    const s1 = produce(s0, (d) => {
      d.players.p1!.hand = [];
    });
    const [s2, oneCard] = putInHand(s1, 'p1', 'c-corn-1');
    const [s3, topSpell] = putOnDeckTop(s2, 'p1', 's-cost-0');
    expect(canPlayTopOfDeck(s3, deps, 'p1')).toBe(true);
    expect(handCardHints(s3, deps, 'p1', topSpell).effectiveCost).toBe(1);

    // Hand >= 2 disables Flickerbug aura
    const [s4] = putInHand(s3, 'p1', 'c-corn-tank');
    expect(canPlayTopOfDeck(s4, deps, 'p1')).toBe(false);

    // X-Ray Vision enables aura even with >= 2 cards in hand until end of turn
    const s5 = produce(s4, (d) => {
      d.players.p1!.actions = 2;
    });
    const [s6, xr] = putInHand(s5, 'p1', 'x-ray-vision');
    const resXr = mustOk(applyCommand(s6, { type: 'play_card', player: 'p1', instanceId: xr }, deps));
    expect(canPlayTopOfDeck(resXr, deps, 'p1')).toBe(true);
    expect(handCardHints(resXr, deps, 'p1', topSpell).effectiveCost).toBe(1);

    const playTop = mustOk(applyCommand(resXr, { type: 'play_card', player: 'p1', instanceId: topSpell }, deps));
    expect(playTop.players.p1!.actions).toBe(1);
    expect(playTop.players.p1!.deck.includes(topSpell)).toBe(false);
    expect(playTop.turnCounters['non_hand_play:p1']).toBe(1);
    expect(playTop.players.p1!.hand.includes(oneCard)).toBe(true);

    // Expires on next turn
    const passed = mustOk(applyCommand(playTop, { type: 'go_battle', player: 'p1' }, deps));
    expect(canPlayTopOfDeck(passed, deps, 'p1')).toBe(false);
  });

  it('supports creature co-occupancy and damage redirection for Holographic Bunny and Crust Crusher', () => {
    const [s0, tank] = putOnField(setupRunning(), 'p1', 'c-corn-tank', 0);
    const [s, bunny] = putInHand(s0, 'p1', 'holographic-bunny');
    const resPlay = mustOk(applyCommand(s, { type: 'play_card', player: 'p1', instanceId: bunny, zone: 0 }, deps));
    expect(resPlay.players.p1!.zones[0]!.creatures).toEqual([tank, bunny]);
    expect(resPlay.players.p1!.zones[0]!.creature).toBe(tank);

    // Damage to tank redirects to bunny
    const [sDmg, bolt2] = putInHand(resPlay, 'p1', 'bolt-2');
    const resDmg = mustOk(applyCommand(
      sDmg,
      { type: 'play_card', player: 'p1', instanceId: bolt2, targets: [{ kind: 'creature', instanceId: tank }] },
      deps,
    ));
    expect(resDmg.instances[tank]!.damage).toBe(0);
    expect(resDmg.instances[bunny]!.damage).toBe(2);

    // Lethal damage to tank redirects to bunny, killing bunny and keeping tank
    const [sKill, bolt5] = putInHand(resDmg, 'p1', 'bolt-5');
    const resKill = mustOk(applyCommand(
      sKill,
      { type: 'play_card', player: 'p1', instanceId: bolt5, targets: [{ kind: 'creature', instanceId: tank }] },
      deps,
    ));
    expect(resKill.instances[tank]!.location).toBe('field');
    expect(resKill.instances[bunny]!.location).toBe('discard');
    expect(resKill.players.p1!.zones[0]!.creatures).toEqual([tank]);
    expect(resKill.players.p1!.zones[0]!.creature).toBe(tank);

    // Reverse order: Crust Crusher already on land, second creature joins it
    const [s2a, crusher] = putOnField(setupRunning(), 'p1', 'crust-crusher', 0);
    const [s2, joiner] = putInHand(s2a, 'p1', 'c-corn-1');
    const resJoin = mustOk(applyCommand(s2, { type: 'play_card', player: 'p1', instanceId: joiner, zone: 0 }, deps));
    expect(resJoin.players.p1!.zones[0]!.creatures).toEqual([crusher, joiner]);
    const [sJoinDmg, boltJoin] = putInHand(resJoin, 'p1', 'bolt-2');
    const resJoinDmg = mustOk(applyCommand(
      sJoinDmg,
      { type: 'play_card', player: 'p1', instanceId: boltJoin, targets: [{ kind: 'creature', instanceId: joiner }] },
      deps,
    ));
    expect(resJoinDmg.instances[joiner]!.damage).toBe(0);
    expect(resJoinDmg.instances[crusher]!.damage).toBe(2);
  });

  it('allows Freedom Stack on Round 1 without flipping, unflips & changes land type, blocks flip-down, and reverts next own turn', () => {
    const [s0, fsId] = putOnField(setupRunning(), 'p1', 'freedom-stack', 0, 'building');
    const s1 = produce(s0, (d) => {
      d.players.p1!.lands[0]!.flipped = true;
    });
    const [s2, discardId] = putInHand(s1, 'p1', 's-cost-0');
    expect(evaluateFloop(s2, deps, 'p1', fsId)).toEqual({ ok: true, cost: 0 });

    const res = applyCommand(
      s2,
      {
        type: 'floop',
        player: 'p1',
        instanceId: fsId,
        targets: [
          { kind: 'card', instanceId: discardId },
          { kind: 'option', option: 'lava' },
        ],
      },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.instances[fsId]!.flipped).toBe(false);
    expect(res.state.players.p1!.lands[0]!.flipped).toBe(false);
    expect(res.state.players.p1!.lands[0]!.type).toBe('lava');
    expect(res.state.players.p1!.lands[0]!.originalType).toBe('corn');
    expect(matchingLandCount(res.state, deps, 'p1', 'lava')).toBe(1);

    // Cannot be flipped face-down until owner's next turn
    const [sFlip, flipSpell] = putInHand(res.state, 'p1', 'flip-own-land');
    const blockedFlip = mustOk(applyCommand(
      sFlip,
      { type: 'play_card', player: 'p1', instanceId: flipSpell, targets: [{ kind: 'landscape', player: 'p1', zone: 0 }] },
      deps,
    ));
    expect(blockedFlip.players.p1!.lands[0]!.flipped).toBe(false);

    // Reverts at start of owner's next turn
    const p1End = mustOk(applyCommand(blockedFlip, { type: 'go_battle', player: 'p1' }, deps));
    const backToP1 = mustOk(applyCommand(p1End, { type: 'go_battle', player: 'p2' }, deps));
    expect(backToP1.players.p1!.lands[0]!.type).toBe('corn');
    expect(backToP1.players.p1!.lands[0]!.originalType).toBeUndefined();
    expect(backToP1.players.p1!.lands[0]!.cannotFlipUntilTurn).toBeUndefined();
  });

  it('allows standalone unfreeze via discard_from_hand without playing a creature or simplifiedDiscard', () => {
    const s0 = produce(setupRunning(), (d) => {
      d.simplifiedDiscard = false;
      d.players.p1!.lands[2]!.frozen = true;
      d.players.p1!.lands[2]!.iceTokens = 1;
    });
    const [s1, fodder] = putInHand(s0, 'p1', 's-cost-0');
    const res = mustOk(applyCommand(
      s1,
      { type: 'discard_from_hand', player: 'p1', instanceId: fodder, unfreezeZone: 2 },
      deps,
    ));
    expect(res.players.p1!.lands[2]!.frozen).toBe(false);
    expect(res.players.p1!.lands[2]!.iceTokens).toBe(0);
    expect(res.instances[fodder]!.location).toBe('discard');
  });
});
