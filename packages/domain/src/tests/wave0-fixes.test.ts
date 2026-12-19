import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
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

const activeHero: HeroData = {
  id: 'hero-active-test',
  name: 'Тест Герой',
  text: 'Получи 1 действие.',
  ability: {
    kind: 'active',
    text: 'Получи 1 действие.',
    cost: 0,
    oncePerTurn: true,
    effect: { op: 'gain_actions', amount: 1 },
  },
};

const pimmHero: HeroData = {
  id: 'hero-pimm-test',
  name: 'Пимм Тест',
  text: 'Победа от жетонов льда.',
  ability: {
    kind: 'passive',
    text: 'Победа от жетонов льда.',
    mechanic: 'patient_saint_pimm_ice_win',
  },
};

const startChoiceCard: CardData = {
  id: 'start-choice-creature',
  name: 'Выбор в начале хода',
  type: 'creature',
  landType: 'swamp',
  cost: 0,
  attack: 1,
  defense: 2,
  abilities: [
    {
      kind: 'passive',
      text: 'В начале твоего хода: можешь получить 1 действие.',
      trigger: 'start_of_turn',
      optional: true,
      effect: { op: 'gain_actions', amount: 1 },
    },
  ],
};

const testCatalog: CardCatalog = {
  getCard: (id) => (id === startChoiceCard.id ? startChoiceCard : baseCatalog.getCard(id)),
  getHero: (id) => {
    if (id === activeHero.id) return activeHero;
    if (id === pimmHero.id) return pimmHero;
    return baseCatalog.getHero(id);
  },
};

const deps = { config: defaultConfig, catalog: testCatalog };

describe('wave 0 domain P0 fixes', () => {
  it('rejects rainbow starter lands in createMatch', () => {
    expect(() =>
      createMatch(deps, makeSetup({ p1Lands: ['rainbow', 'corn', 'corn', 'corn'] })),
    ).toThrow(/invalid deck land type "rainbow"/i);
  });

  it('blocks hero ability in round 1 for P1 in 1v1 and allows for P2', () => {
    const { state } = createMatch(deps, makeSetup({ p1Hero: activeHero.id, p2Hero: activeHero.id }));
    let s = mustOk(applyCommand(state, { type: 'keep_hand', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: P2 }, deps));

    const blocked = applyCommand(s, { type: 'hero_ability', player: P1 }, deps);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.rejected.code).toBe('floop_forbidden_first_turn');

    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.round).toBe(1);
    expect(s.activePlayer).toBe(P2);

    const allowed = applyCommand(s, { type: 'hero_ability', player: P2 }, deps);
    expect(allowed.ok).toBe(true);
  });

  it('starts 3p FFA match cleanly when order[0] disconnects during mulligan', () => {
    const { state } = createMatch(deps, {
      players: [
        { id: 'p1', nickname: 'P1', heroId: 'hero-billy', deck: buildDeck(P1_POOL), lands: ['swamp', 'swamp', 'corn', 'corn'] },
        { id: 'p2', nickname: 'P2', heroId: 'hero-billy', deck: buildDeck(P2_POOL), lands: ['corn', 'corn', 'good', 'swamp'] },
        { id: 'p3', nickname: 'P3', heroId: 'hero-billy', deck: buildDeck(P1_POOL), lands: ['swamp', 'swamp', 'good', 'corn'] },
      ],
      seed: 101,
      mode: 'ffa',
    });

    let s = mustOk(applyCommand(state, { type: 'keep_hand', player: 'p2' }, deps));
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p3' }, deps));
    expect(s.status).toBe('mulligan');

    s = mustOk(applyCommand(s, { type: 'disconnect_loss', player: 'p1' }, deps));
    expect(s.status).toBe('running');
    expect(s.activePlayer).toBe('p2');
    expect(s.players.p2!.hand.length).toBeGreaterThanOrEqual(defaultConfig.startingHandSize + 1);
  });

  it('checks opponent team lives in 2v2 for patient_saint_pimm_ice_win and awards both teammates', () => {
    const { state } = createMatch(deps, {
      players: [
        { id: 'p1', nickname: 'P1', heroId: pimmHero.id, deck: buildDeck(P1_POOL), lands: ['ice', 'ice', 'corn', 'corn'] },
        { id: 'p2', nickname: 'P2', heroId: 'hero-billy', deck: buildDeck(P2_POOL), lands: ['corn', 'corn', 'good', 'swamp'] },
        { id: 'p3', nickname: 'P3', heroId: 'hero-billy', deck: buildDeck(P1_POOL), lands: ['ice', 'ice', 'good', 'corn'] },
        { id: 'p4', nickname: 'P4', heroId: 'hero-billy', deck: buildDeck(P2_POOL), lands: ['corn', 'corn', 'good', 'swamp'] },
      ],
      seed: 202,
      mode: 'teams',
      teamVariant: 'wall',
    });

    let s: MatchState = state;
    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      s = mustOk(applyCommand(s, { type: 'keep_hand', player: pid }, deps));
    }

    // Own team lives = 3, enemy team lives = 20, heroIceTokens = 5 -> must NOT win yet.
    s = produce(s, (draft) => {
      draft.teams!['team-a']!.lives = 3;
      draft.teams!['team-b']!.lives = 20;
      draft.players.p1!.heroIceTokens = 5;
    });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p1' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p2' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p3' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p4' }, deps));
    expect(s.status).toBe('running');

    // Now enemy team lives = 4 < heroIceTokens = 5 -> team-a (p1 & p2) wins.
    s = produce(s, (draft) => {
      draft.teams!['team-b']!.lives = 4;
    });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p1' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p2' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p3' }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: 'p4' }, deps));
    expect(s.status).toBe('finished');
    expect(s.winners).toEqual(['p1', 'p2']);
  });

  it('pauses startPlayerTurn on start_of_turn pending choice and resumes draw + main cleanly', () => {
    const { state } = createMatch(deps, makeSetup({ p1Hero: 'hero-billy', p2Hero: 'hero-billy' }));
    let s = mustOk(applyCommand(state, { type: 'keep_hand', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: P2 }, deps));

    // Place start-of-turn optional creature on P1's field.
    s = produce(s, (draft) => {
      const id = 'inst-start-choice';
      draft.instances[id] = {
        id,
        cardId: startChoiceCard.id,
        owner: P1,
        controller: P1,
        location: 'field',
        zone: 0,
        slot: 'creature',
        damage: 0,
        flipped: false,
        bonusAttack: 0,
        bonusDefense: 0,
        shield: 0,
        playedTurn: 1,
      };
      draft.players[P1]!.zones[0]!.creature = id;
    });

    const p1HandBefore = s.players[P1]!.hand.length;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));

    // P1's turn started and paused on optional start_of_turn choice BEFORE free draw.
    expect(s.activePlayer).toBe(P1);
    expect(s.pending?.player).toBe(P1);
    expect(s.players[P1]!.hand.length).toBe(p1HandBefore);
    expect(s.startTurnCursor).toBeTruthy();

    // Declining optional trigger resumes draw (1 free draw) and enters main phase with full actions.
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: P1, answer: { proceed: false } }, deps));
    expect(s.pending).toBeNull();
    expect(s.phase).toBe('main');
    expect(s.players[P1]!.hand.length).toBe(p1HandBefore + defaultConfig.freeDrawsPerTurn);
    expect(s.players[P1]!.actions).toBe(defaultConfig.actionsPerTurn);
    expect(s.startTurnCursor).toBeNull();
  });
});
