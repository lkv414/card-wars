import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import type { CardCatalog } from '../catalog';
import { computeEff } from '../stats';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { drawCards } from '../draw';
import { dealToPlayer } from '../damage';
import { enqueueTrigger, drainTriggers } from '../mechanics/dispatch';
import { afterEffects } from '../deaths';
import type { CardData, HeroData, MatchState } from '../types';
import { defaultConfig, mustOk } from './helpers';

const makeCreature = (
  id: string,
  landType: CardData['landType'],
  cost: number,
  attack: number,
  defense: number,
  extra: Partial<CardData> = {},
): CardData => ({
  id,
  name: extra.name ?? id,
  type: 'creature',
  cost,
  landType,
  attack,
  defense,
  ...extra,
});

const testCards: Record<string, CardData> = {
  'vanilla-corn-1': makeCreature('vanilla-corn-1', 'corn', 0, 2, 10, { name: 'Corn Man' }),
  'vanilla-corn-2': makeCreature('vanilla-corn-2', 'corn', 2, 3, 10, { name: 'Big Corn' }),
  'vanilla-rainbow': makeCreature('vanilla-rainbow', 'rainbow', 0, 2, 10, { name: 'Rainbow Buddy' }),
  'co-occ': makeCreature('co-occ', 'corn', 0, 1, 5, { name: 'Twin Spirit', coOccupant: true }),
  'ping-1': {
    id: 'ping-1',
    name: 'Ping 1',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'opponent_creature' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 1 },
        text: 'Deal 1 damage',
      },
    ],
  },
  'ping-2': {
    id: 'ping-2',
    name: 'Ping 2',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        targets: [{ kind: 'opponent_creature' }],
        effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 },
        text: 'Deal 2 damage',
      },
    ],
  },
  'draw-3': {
    id: 'draw-3',
    name: 'Draw 3',
    type: 'spell',
    cost: 0,
    landType: 'blue',
    abilities: [
      {
        kind: 'passive',
        trigger: 'on_cast',
        effect: { op: 'draw_cards', target: { kind: 'self_player' }, count: 3 },
        text: 'Draw 3',
      },
    ],
  },
};

const makeCtx = () => ({ ...deps, events: [], frame: { queue: [], steps: 0 } });

const testHeroes: Record<string, HeroData> = {
  'hero-plain': { id: 'hero-plain', name: 'Plain', text: '' },
  'hero-flipped-aura': {
    id: 'hero-flipped-aura',
    name: 'Jake Spec',
    text: '+2 ATK on flipped lands',
    ability: {
      kind: 'passive',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'attack',
        amount: 2,
        duration: 'aura',
        filter: { zoneFlipped: true },
      },
      text: '+2 ATK on flipped lands',
    },
  },
  'hero-single-land-rainbow': {
    id: 'hero-single-land-rainbow',
    name: 'Fionna Spec',
    text: '+1 ATK to rainbow if 1 land type',
    ability: {
      kind: 'passive',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'attack',
        amount: 1,
        duration: 'aura',
        filter: { landType: 'rainbow' },
      },
      conditions: [{ kind: 'while_distinct_lands', min: 1, max: 1 }],
      text: '+1 ATK to rainbow if 1 land type',
    },
  },
  'hero-ice-aura': {
    id: 'hero-ice-aura',
    name: 'Gunter Spec',
    text: '+1 ATK on lands with frost token',
    ability: {
      kind: 'passive',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'attack',
        amount: 1,
        duration: 'aura',
        filter: { zoneToken: true },
      },
      text: '+1 ATK on lands with frost token',
    },
  },
  'hero-damaged-aura': {
    id: 'hero-damaged-aura',
    name: 'Marceline Spec',
    text: '+1 ATK when damage >= 5',
    ability: {
      kind: 'passive',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'attack',
        amount: 1,
        duration: 'aura',
      },
      conditions: [{ kind: 'while_damage_at_least', amount: 5, scope: 'target' }],
      text: '+1 ATK when damage >= 5',
    },
  },
  'hero-distinct-def': {
    id: 'hero-distinct-def',
    name: 'Prismo Spec',
    text: '+1 DEF when no duplicate lands',
    ability: {
      kind: 'passive',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'defense',
        amount: 1,
        duration: 'aura',
      },
      conditions: [{ kind: 'while_no_duplicate_land_types' }],
      text: '+1 DEF when no duplicate lands',
    },
  },
  'hero-same-name': {
    id: 'hero-same-name',
    name: 'Banana Guard Spec',
    text: '+2 ATK if another creature shares name',
    ability: {
      kind: 'passive',
      mechanic: 'banana_guard_aura',
      text: '+2 ATK if another creature shares name',
    },
  },
  'hero-4c8cost': {
    id: 'hero-4c8cost',
    name: 'GGGG Spec',
    text: '+3 ATK with 4 creatures total cost >= 8 on own turn',
    ability: {
      kind: 'passive',
      mechanic: 'grob_gob_glob_grod_aura',
      text: '+3 ATK with 4 creatures total cost >= 8 on own turn',
    },
  },
  'hero-opp-turn-undam': {
    id: 'hero-opp-turn-undam',
    name: 'Ice Queen Spec',
    text: '+1 ATK to undamaged creatures on opponents turns',
    ability: {
      kind: 'passive',
      mechanic: 'ice_queen_aura',
      text: '+1 ATK to undamaged creatures on opponents turns',
    },
  },
  'hero-football': {
    id: 'hero-football',
    name: 'Football Spec',
    text: 'Heal 1 after first draw',
    ability: {
      kind: 'passive',
      trigger: 'on_draw',
      mechanic: 'football_draw_heal',
      optional: true,
      conditions: [
        { kind: 'while_own_turn' },
        { kind: 'if_payload_player_self' },
        { kind: 'while_counter_at_least', counter: 'cards_drawn', min: 2, scope: 'own' },
      ],
      targets: [{ kind: 'any_creature' }],
      text: 'Heal 1 after first draw',
    },
  },
  'hero-memow': {
    id: 'hero-memow',
    name: 'Me-Mow Spec',
    text: 'Banish bottom deck card on 1 damage to enemy creature',
    ability: {
      kind: 'passive',
      trigger: 'on_damage_dealt',
      mechanic: 'me_mow_mill_timeout',
      optional: false,
      conditions: [
        { kind: 'while_own_turn' },
        { kind: 'if_payload_player_self' },
        { kind: 'if_payload_targets_creature' },
        { kind: 'if_payload_opponent_target' },
      ],
      text: 'Banish bottom deck card on 1 damage to enemy creature',
    },
  },
  'hero-snail': {
    id: 'hero-snail',
    name: 'Snail Spec',
    text: 'Draw 1 at <=15, 2 at <=5',
    ability: {
      kind: 'passive',
      trigger: 'start_of_turn',
      mechanic: 'snail_low_life_draw',
      text: 'Draw 1 at <=15, 2 at <=5',
    },
  },
  'hero-simon': {
    id: 'hero-simon',
    name: 'Simon Spec',
    text: 'Draw 1 when another player removes ice token on their turn',
    ability: {
      kind: 'passive',
      trigger: 'on_ice_token_removed',
      mechanic: 'simon_petrikov_ice_draw',
      conditions: [{ kind: 'if_payload_other' }],
      text: 'Draw 1 when another player removes ice token on their turn',
    },
  },
  'hero-death': {
    id: 'hero-death',
    name: 'Death Spec',
    text: 'Flip own land -> deal 4',
    ability: {
      kind: 'active',
      oncePerTurn: true,
      mechanic: 'death_flip_land_burn',
      targets: [
        { kind: 'own_landscape', filter: { flipped: false } },
        { kind: 'opponent_player' },
      ],
      text: 'Flip own land -> deal 4',
    },
  },
  'hero-darren': {
    id: 'hero-darren',
    name: 'Darren Spec',
    text: 'Flip land down',
    ability: {
      kind: 'active',
      oncePerTurn: true,
      mechanic: 'darren_flip_land',
      targets: [{ kind: 'landscape', filter: { flipped: false } }],
      text: 'Flip land down',
    },
  },
};

for (let i = 0; i < 14; i += 1) {
  const id = `filler-${i}`;
  testCards[id] = makeCreature(id, 'corn', 0, 1, 5, { name: `Filler ${i}` });
}

const catalog: CardCatalog = {
  getCard: (id) => testCards[id],
  getHero: (id) => testHeroes[id],
};

const deps = { config: defaultConfig, catalog };

function makeDeck(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 14; i += 1) {
    for (let c = 0; c < 3 && out.length < 40; c += 1) out.push(`filler-${i}`);
  }
  return out;
}

function makeRunningMatch(
  p1Hero: string,
  p2Hero = 'hero-plain',
  p1Lands: ('corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava')[] = ['corn', 'corn', 'corn', 'corn'],
): MatchState {
  const { state: s } = createMatch(deps, {
    seed: 42,
    instantStart: true,
    manualFreeDraw: true,
    players: [
      { id: 'p1', nickname: 'P1', heroId: p1Hero, lands: p1Lands, deck: makeDeck() },
      { id: 'p2', nickname: 'P2', heroId: p2Hero, lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
    ],
  });
  return {
    ...s,
    round: 2,
    turn: 3,
    activePlayers: ['p1'],
    phase: 'main',
    players: {
      ...s.players,
      p1: { ...s.players.p1!, actions: 4 },
    },
  };
}

function placeCreature(state: MatchState, pid: string, zone: number, cardId: string): [MatchState, string] {
  const id = `test-${pid}-${zone}-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (draft) => {
    draft.instances[id] = {
      id,
      cardId,
      owner: pid,
      controller: pid,
      location: 'field',
      zone,
      slot: 'creature',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: state.turn,
    };
    const z = draft.players[pid]!.zones[zone]!;
    if (!z.creature) {
      z.creature = id;
    } else {
      z.creatures = [...(z.creatures ?? [z.creature]), id];
    }
  });
  return [next, id];
}

function putInHand(state: MatchState, pid: string, cardId: string): [MatchState, string] {
  const id = `hand-${pid}-${cardId}-${Object.keys(state.instances).length}`;
  const next = produce(state, (draft) => {
    draft.instances[id] = {
      id,
      cardId,
      owner: pid,
      controller: pid,
      location: 'hand',
      zone: null,
      slot: null,
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: state.turn,
    };
    draft.players[pid]!.hand.push(id);
  });
  return [next, id];
}

describe('Hero and passive aura audit regressions', () => {
  it('flipped-land aura (Jake): grants +2 ATK only on own flipped land, incl. co-occupant, and applies in combat', () => {
    const s0 = makeRunningMatch('hero-flipped-aura');
    const [s1, c1] = placeCreature(s0, 'p1', 0, 'vanilla-corn-1');
    const [s2, co] = placeCreature(s1, 'p1', 0, 'co-occ');
    const [s3, c2] = placeCreature(s2, 'p1', 1, 'vanilla-corn-1');
    let state = s3;

    // Face-up lands: base ATK
    expect(computeEff(state, deps, c1).attack).toBe(2);
    expect(computeEff(state, deps, co).attack).toBe(1);
    expect(computeEff(state, deps, c2).attack).toBe(2);

    // Flip opponent's land in zone 1: must NOT buff p1's creature on face-up land
    state = produce(state, (d) => {
      d.players.p2!.lands[1]!.flipped = true;
    });
    expect(computeEff(state, deps, c2).attack).toBe(2);

    // Flip p1's zone 0 face-down: both c1 and co-occupant gain +2 ATK, c2 stays base
    state = produce(state, (d) => {
      d.players.p1!.lands[0]!.flipped = true;
    });
    expect(computeEff(state, deps, c1).attack).toBe(4);
    expect(computeEff(state, deps, co).attack).toBe(3);
    expect(computeEff(state, deps, c2).attack).toBe(2);

    // Verify combat damage reflects the +2 ATK aura (4 + 3 = 7 + 2 = 9)
    const p2StartLives = state.players.p2!.lives;
    const afterBattle = mustOk(applyCommand(state, { type: 'go_battle', player: 'p1' }, deps));
    expect(afterBattle.players.p2!.lives).toBe(p2StartLives - 9);

    // Flipping zone 0 back face-up removes the bonus immediately
    const unflipped = produce(state, (d) => {
      d.players.p1!.lands[0]!.flipped = false;
    });
    expect(computeEff(unflipped, deps, c1).attack).toBe(2);
    expect(computeEff(unflipped, deps, co).attack).toBe(1);
  });

  it('passive aura heroes: single-land rainbow, frost token, damaged >=5, distinct lands, same-name (incl. co-occupant), 4c/8cost, opp-turn undamaged', () => {
    // Single-land rainbow (Fionna)
    const [f0, fr] = placeCreature(makeRunningMatch('hero-single-land-rainbow', 'hero-plain', ['corn', 'corn', 'corn', 'corn']), 'p1', 0, 'vanilla-rainbow');
    let f = f0;
    expect(computeEff(f, deps, fr).attack).toBe(3);
    f = produce(f, (d) => {
      d.players.p1!.lands[1]!.type = 'blue';
    });
    expect(computeEff(f, deps, fr).attack).toBe(2);

    // Frost token aura (Gunter)
    const [g0, gc] = placeCreature(makeRunningMatch('hero-ice-aura'), 'p1', 0, 'vanilla-corn-1');
    let g = g0;
    expect(computeEff(g, deps, gc).attack).toBe(2);
    g = produce(g, (d) => {
      d.players.p1!.lands[0]!.iceTokens = 1;
    });
    expect(computeEff(g, deps, gc).attack).toBe(3);

    // Damaged >= 5 aura (Marceline)
    const [m0, mc] = placeCreature(makeRunningMatch('hero-damaged-aura'), 'p1', 0, 'vanilla-corn-1');
    let m = m0;
    expect(computeEff(m, deps, mc).attack).toBe(2);
    m = produce(m, (d) => {
      d.instances[mc]!.damage = 5;
    });
    expect(computeEff(m, deps, mc).attack).toBe(3);

    // No duplicate land types (Prismo)
    const [pr0, pc] = placeCreature(makeRunningMatch('hero-distinct-def', 'hero-plain', ['corn', 'blue', 'sand', 'swamp']), 'p1', 0, 'vanilla-corn-1');
    let pr = pr0;
    expect(computeEff(pr, deps, pc).defense).toBe(11);
    pr = produce(pr, (d) => {
      d.players.p1!.lands[1]!.type = 'corn';
    });
    expect(computeEff(pr, deps, pc).defense).toBe(10);

    // Same-name aura (Banana Guard): co-occupant counts, eliminated opponent excluded
    const [bg1, bc1] = placeCreature(makeRunningMatch('hero-same-name'), 'p1', 0, 'vanilla-corn-1');
    expect(computeEff(bg1, deps, bc1).attack).toBe(2);
    const [bg2, bc2] = placeCreature(bg1, 'p1', 0, 'vanilla-corn-1');
    expect(computeEff(bg2, deps, bc1).attack).toBe(4);
    expect(computeEff(bg2, deps, bc2).attack).toBe(4);

    const [bgE1, be1] = placeCreature(makeRunningMatch('hero-same-name'), 'p1', 0, 'vanilla-corn-1');
    const [bgE2] = placeCreature(bgE1, 'p2', 0, 'vanilla-corn-1');
    expect(computeEff(bgE2, deps, be1).attack).toBe(4);
    const bgElim = produce(bgE2, (d) => {
      d.players.p2!.eliminated = true;
    });
    expect(computeEff(bgElim, deps, be1).attack).toBe(2);

    // 4 creatures total cost >= 8 on own turn (GGGG)
    let gg = makeRunningMatch('hero-4c8cost');
    const gIds: string[] = [];
    for (let z = 0; z < 4; z++) {
      const [nextGg, id] = placeCreature(gg, 'p1', z, 'vanilla-corn-2');
      gg = nextGg;
      gIds.push(id);
    }
    expect(computeEff(gg, deps, gIds[0]!).attack).toBe(6);
    gg = produce(gg, (d) => {
      d.activePlayers = ['p2'];
    });
    expect(computeEff(gg, deps, gIds[0]!).attack).toBe(3);

    // Opponents turn undamaged (Ice Queen)
    const [iq0, ic] = placeCreature(makeRunningMatch('hero-opp-turn-undam'), 'p1', 0, 'vanilla-corn-1');
    let iq = iq0;
    expect(computeEff(iq, deps, ic).attack).toBe(2);
    iq = produce(iq, (d) => {
      d.activePlayers = ['p2'];
    });
    expect(computeEff(iq, deps, ic).attack).toBe(3);
    iq = produce(iq, (d) => {
      d.instances[ic]!.damage = 1;
    });
    expect(computeEff(iq, deps, ic).attack).toBe(2);
  });

  it('football draw heal: skips 1st draw, prompts on 2nd draw, and queues extra prompts for batch draw', () => {
    const [s0, cId] = placeCreature(makeRunningMatch('hero-football'), 'p1', 0, 'vanilla-corn-1');
    let state = produce(s0, (d) => {
      d.instances[cId]!.damage = 4;
    });

    // 1st draw of turn: no pending prompt
    state = produce(state, (draft) => {
      const ctx = makeCtx();
      drawCards(draft, ctx, 'p1', 1);
      drainTriggers(draft, ctx);
    });
    expect(state.pending).toBeNull();

    // 2nd draw of turn: triggers optional heal prompt (2-step: proceed, then target)
    state = produce(state, (draft) => {
      const ctx = makeCtx();
      drawCards(draft, ctx, 'p1', 1);
      drainTriggers(draft, ctx);
    });
    expect(state.pending?.player).toBe('p1');
    expect(state.pending?.ask.kind).toBe('optional');
    state = mustOk(
      applyCommand(state, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps),
    );
    expect(state.pending?.ask.kind).toBe('target');
    state = mustOk(
      applyCommand(
        state,
        { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: cId }] } },
        deps,
      ),
    );
    expect(state.instances[cId]!.damage).toBe(3);

    // Batch draw of 2 after already drawing 2 -> 2 heal prompts
    state = produce(state, (draft) => {
      const ctx = makeCtx();
      drawCards(draft, ctx, 'p1', 2);
      drainTriggers(draft, ctx);
    });
    expect(state.pending?.player).toBe('p1');
    state = mustOk(
      applyCommand(state, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps),
    );
    state = mustOk(
      applyCommand(
        state,
        { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: cId }] } },
        deps,
      ),
    );
    expect(state.instances[cId]!.damage).toBe(2);
    expect(state.pending?.player).toBe('p1');
    state = mustOk(
      applyCommand(state, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps),
    );
    state = mustOk(
      applyCommand(
        state,
        { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: cId }] } },
        deps,
      ),
    );
    expect(state.instances[cId]!.damage).toBe(1);
    expect(state.pending).toBeNull();
  });

  it('me-mow: ignores 2+ damage and player damage, banishes bottom deck card on 1 damage to enemy creature once per creature per turn', () => {
    const [s0, oppC] = placeCreature(makeRunningMatch('hero-memow'), 'p2', 0, 'vanilla-corn-1');
    const deckStart = s0.players.p2!.deck.length;

    // 2 damage to enemy creature -> must NOT banish
    const [s1, p2Spell] = putInHand(s0, 'p1', 'ping-2');
    let state = mustOk(
      applyCommand(s1, { type: 'play_card', player: 'p1', instanceId: p2Spell, targets: [{ kind: 'creature', instanceId: oppC }] }, deps),
    );
    expect(state.players.p2!.deck.length).toBe(deckStart);
    expect(state.pending).toBeNull();

    // 1 damage to enemy player -> must NOT banish
    state = produce(state, (draft) => {
      const ctx = makeCtx();
      dealToPlayer(draft, ctx, 'p2', 1, null);
      afterEffects(draft, ctx);
    });
    expect(state.players.p2!.deck.length).toBe(deckStart);

    // 1 damage to enemy creature -> banishes 1 bottom card directly in 1v1
    const [s2, p1Spell] = putInHand(state, 'p1', 'ping-1');
    state = mustOk(
      applyCommand(s2, { type: 'play_card', player: 'p1', instanceId: p1Spell, targets: [{ kind: 'creature', instanceId: oppC }] }, deps),
    );
    expect(state.players.p2!.deck.length).toBe(deckStart - 1);

    // Second 1 damage to the SAME enemy creature this turn -> does NOT trigger again
    const [s3, p1Spell2] = putInHand(state, 'p1', 'ping-1');
    state = mustOk(
      applyCommand(s3, { type: 'play_card', player: 'p1', instanceId: p1Spell2, targets: [{ kind: 'creature', instanceId: oppC }] }, deps),
    );
    expect(state.players.p2!.deck.length).toBe(deckStart - 1);
  });

  it('snail uses shared team lives in 2v2 and simon only triggers on active player turn', () => {
    // Snail in 2v2: team lives = 14 -> draws 1 card even if p1.lives is higher/stale
    const { state: s2v2 } = createMatch(deps, {
      seed: 9,
      mode: 'teams',
      teamVariant: 'wall',
      instantStart: true,
      manualFreeDraw: true,
      players: [
        { id: 'p1', nickname: 'P1', heroId: 'hero-snail', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
        { id: 'p2', nickname: 'P2', heroId: 'hero-plain', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
        { id: 'p3', nickname: 'P3', heroId: 'hero-plain', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
        { id: 'p4', nickname: 'P4', heroId: 'hero-plain', lands: ['corn', 'corn', 'corn', 'corn'], deck: makeDeck() },
      ],
    });
    const snailHandBefore = s2v2.players.p1!.hand.length;
    const afterSnail = produce(s2v2, (draft) => {
      draft.teams![draft.players.p1!.teamId!]!.lives = 14;
      draft.players.p1!.lives = 40; // stale mirror
      const ctx = makeCtx();
      enqueueTrigger(draft, ctx, 'start_of_turn', { player: 'p1' });
      drainTriggers(draft, ctx);
    });
    expect(afterSnail.players.p1!.hand.length).toBe(snailHandBefore + 1);

    // Simon Petrikov: does NOT draw if p2 removes ice token off-turn (while p1 is active)
    let sim = makeRunningMatch('hero-simon');
    const simHandBefore = sim.players.p1!.hand.length;
    sim = produce(sim, (draft) => {
      const ctx = makeCtx();
      enqueueTrigger(draft, ctx, 'on_ice_token_removed', { player: 'p2', zone: 0 });
      drainTriggers(draft, ctx);
    });
    expect(sim.players.p1!.hand.length).toBe(simHandBefore);

    // When p2 IS active and removes an ice token, Simon draws 1
    sim = produce(sim, (draft) => {
      draft.activePlayers = ['p2'];
      const ctx = makeCtx();
      enqueueTrigger(draft, ctx, 'on_ice_token_removed', { player: 'p2', zone: 0 });
      drainTriggers(draft, ctx);
    });
    expect(sim.players.p1!.hand.length).toBe(simHandBefore + 1);
  });

  it('death and darren respect cannotFlipUntilTurn land flip protection', () => {
    let dState = makeRunningMatch('hero-death');
    dState = produce(dState, (d) => {
      d.players.p1!.lands[0]!.cannotFlipUntilTurn = d.turn;
    });
    const p2Start = dState.players.p2!.lives;
    dState = mustOk(
      applyCommand(
        dState,
        {
          type: 'hero_ability',
          player: 'p1',
          targets: [
            { kind: 'landscape', player: 'p1', zone: 0 },
            { kind: 'player', playerId: 'p2' },
          ],
        },
        deps,
      ),
    );
    expect(dState.players.p1!.lands[0]!.flipped).toBe(false);
    expect(dState.players.p2!.lives).toBe(p2Start);

    let drState = makeRunningMatch('hero-darren');
    drState = produce(drState, (d) => {
      d.players.p2!.lands[0]!.cannotFlipUntilTurn = d.turn;
      d.players.p2!.lands[1]!.cannotFlipUntilTurn = d.turn;
      d.players.p2!.lands[2]!.cannotFlipUntilTurn = d.turn;
      d.players.p2!.lands[3]!.cannotFlipUntilTurn = d.turn;
    });
    drState = mustOk(
      applyCommand(
        drState,
        {
          type: 'hero_ability',
          player: 'p1',
          targets: [{ kind: 'landscape', player: 'p2', zone: 0 }],
        },
        deps,
      ),
    );
    expect(drState.players.p2!.lands[0]!.flipped).toBe(false);
  });
});
