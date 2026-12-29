import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { CardCatalog } from '../catalog';
import { applyCommand } from '../match/apply';
import { createMatch } from '../match/create';
import { costPicks, costPicksCount, handCostPicksCount } from '../mechanics/costs';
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

const discountCard: CardData = {
  id: 'w1-discount-floop',
  name: 'Скидка тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 1,
  defense: 2,
  abilities: [
    {
      kind: 'active',
      text: 'Следующее заклинание стоит на 2 меньше.',
      cost: 0,
      effect: { op: 'grant_discount', cardType: 'spell', amount: -2 },
    },
  ],
};

const playFromHandCreature: CardData = {
  id: 'w1-play-from-hand',
  name: 'Бревнорыцарь тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 1,
  defense: 2,
  abilities: [
    {
      kind: 'active',
      text: 'Положи строение с руки на эту землю.',
      cost: 0,
      targets: [{ kind: 'own_hand_card', filter: { cardType: 'building' } }],
      effect: {
        op: 'play_from_hand',
        target: { kind: 'choice', index: 0 },
        match: { type: 'building' },
        destination: { kind: 'this_lane_land' },
      },
    },
  ],
};

const negateAuraCreature: CardData = {
  id: 'w1-negate-aura',
  name: 'Опорник тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 1,
  defense: 4,
  abilities: [
    {
      kind: 'passive',
      text: 'Все не песчаные существа получают +1 к атаке.',
      effect: {
        op: 'stat_buff',
        target: { kind: 'each_creature_yours' },
        stat: 'attack',
        amount: 1,
        duration: 'aura',
        filter: { landType: 'sand', negate: true },
      },
    },
  ],
};

const linkedLandCreature: CardData = {
  id: 'w1-linked-land',
  name: 'Дрифтер тест',
  type: 'creature',
  landType: 'corn',
  cost: 0,
  attack: 2,
  defense: 3,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_enters_play',
      targets: [{ kind: 'lane_landscape' }],
      effect: { op: 'flip_land', target: { kind: 'choice', index: 0 }, down: true, rememberLinked: true },
      text: 'Переверни землю в зоне вниз.',
    },
    {
      kind: 'passive',
      trigger: 'on_leave_play',
      effect: { op: 'flip_land', target: { kind: 'linked_land' }, down: false },
      text: 'Переверни её обратно вверх.',
    },
  ],
};

const drawByDamageCreature: CardData = {
  id: 'w1-draw-by-dmg',
  name: 'Грамотей тест',
  type: 'creature',
  landType: 'blue',
  cost: 0,
  attack: 2,
  defense: 3,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_damage_dealt',
      conditions: [{ kind: 'if_payload_to_player' }],
      effect: { op: 'draw_cards', count: { kind: 'payload_damage' } },
      text: 'Возьми столько карт, сколько нанёс урона игроку.',
    },
  ],
};

const damageUntilDefSpell: CardData = {
  id: 'w1-staff',
  name: 'Посох тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      targets: [{ kind: 'any_creature' }],
      mechanic: 'damage_until_def',
      params: { floor: 1 },
      text: 'Наноси урон пока не останется 1 DEF.',
    },
  ],
};

const swapBuildingsSpell: CardData = {
  id: 'w1-swap-b',
  name: 'Обмен строений тест',
  type: 'spell',
  landType: 'rainbow',
  cost: 0,
  abilities: [
    {
      kind: 'passive',
      trigger: 'on_cast',
      targets: [{ kind: 'own_building' }, { kind: 'own_building' }],
      effect: { op: 'swap_field_cards', a: { kind: 'choice', index: 0 }, b: { kind: 'choice', index: 1 } },
      text: 'Поменяй местами два строения.',
    },
  ],
};

const oncePerGameHero: HeroData = {
  id: 'w1-hero-opg',
  name: 'Принцесса Тест',
  text: 'Раз за игру: +1 действие.',
  ability: {
    kind: 'active',
    cost: 0,
    oncePerGame: true,
    effect: { op: 'gain_actions', amount: 1 },
    text: 'Раз за игру: +1 действие.',
  },
};

const sandCostCard: CardData = {
  id: 'w1-sand-cost',
  name: 'Шакал тест',
  type: 'creature',
  landType: 'sand',
  cost: 0,
  attack: 1,
  defense: 2,
  abilities: [
    {
      kind: 'active',
      cost: 0,
      additionalCost: { discardFromHand: 1, landType: 'sand' },
      effect: { op: 'gain_actions', amount: 1 },
      text: 'Сбрось песчаную карту >>> +1 действие.',
    },
  ],
};

const extraCards: CardData[] = [
  discountCard,
  playFromHandCreature,
  negateAuraCreature,
  linkedLandCreature,
  drawByDamageCreature,
  damageUntilDefSpell,
  swapBuildingsSpell,
  sandCostCard,
];

const catalog: CardCatalog = {
  getCard: (id) => extraCards.find((c) => c.id === id) ?? baseCatalog.getCard(id),
  getHero: (id) => (id === oncePerGameHero.id ? oncePerGameHero : baseCatalog.getHero(id)),
};

const deps = { config: defaultConfig, catalog };

function makeStarted(heroP1 = 'hero-bimo'): MatchState {
  const { state: s } = createMatch(deps, {
    ...makeSetup(),
    players: [
      { id: P1, nickname: 'P1', heroId: heroP1, deck: buildDeck(P1_POOL), lands: ['corn', 'corn', 'corn', 'corn'] },
      { id: P2, nickname: 'P2', heroId: 'hero-bimo', deck: buildDeck(P2_POOL), lands: ['corn', 'corn', 'corn', 'corn'] },
    ],
  });
  // Skip round 1 restriction by advancing to P1 turn 3 (round 2).
  const cur = produce(s, (d) => {
    d.status = 'running';
    d.phase = 'main';
    d.round = 2;
    d.turn = 3;
    d.activePlayers = [P1];
    d.activePlayer = P1;
    d.players[P1]!.actions = 2;
    d.players[P2]!.actions = 2;
  });
  return cur;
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

describe('wave 1 audit regression fixes', () => {
  it('grant_discount with negative amount reduces next spell cost', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'disc-1', discountCard.id);
    s = putHand(s, P1, 'sp-1', 'spell-draw');
    s = mustOk(applyCommand(s, { type: 'floop', player: P1, instanceId: 'disc-1' }, deps));
    expect(s.discounts[0]?.amount).toBe(-2);
    const before = s.players[P1]!.actions;
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'sp-1' }, deps));
    expect(s.players[P1]!.actions).toBe(before);
  });

  it('play_from_hand removes the played card from hand', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'lk-1', playFromHandCreature.id);
    s = putHand(s, P1, 'b-hand', 'plain-fortress');
    s = mustOk(
      applyCommand(
        s,
        { type: 'floop', player: P1, instanceId: 'lk-1', targets: [{ kind: 'card', instanceId: 'b-hand' }] },
        deps,
      ),
    );
    expect(s.players[P1]!.hand).not.toContain('b-hand');
    expect(s.players[P1]!.zones[0]!.building).toBe('b-hand');
  });

  it('targetMatchesFilter respects negate: true on stat_buff auras', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'neg-1', negateAuraCreature.id);
    s = putField(s, P1, 1, 'creature', 'corn-1', 'vanilla-corn');
    s = putField(s, P1, 2, 'creature', 'sand-1', 'vanilla-sand');
    expect(computeEff(s, deps, 'corn-1').attack).toBe((baseCatalog.getCard('vanilla-corn')!.attack ?? 0) + 1);
    expect(computeEff(s, deps, 'sand-1').attack).toBe(baseCatalog.getCard('vanilla-sand')!.attack ?? 0);
  });

  it('linked_land survives resetInstanceState and unflips when creature leaves play', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'dr-1', linkedLandCreature.id);
    s = produce(s, (d) => {
      d.players[P2]!.lands[3]!.flipped = true;
      d.instances['dr-1']!.linkedLand = { player: P2, zone: 3 };
    });
    expect(s.players[P2]!.lands[3]!.flipped).toBe(true);
    s = putHand(s, P1, 'sp-kill', damageUntilDefSpell.id);
    s = produce(s, (d) => {
      d.instances['dr-1']!.damage = 3; // lethal on next state-based pass
    });
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.players[P2]!.lands[3]!.flipped).toBe(false);
  });

  it('additionalCost.landType rejects wrong landType discard and accepts matching one', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'sh-1', sandCostCard.id);
    s = putHand(s, P1, 'h-corn', 'vanilla-corn');
    s = putHand(s, P1, 'h-sand', 'vanilla-sand');
    const bad = applyCommand(
      s,
      { type: 'floop', player: P1, instanceId: 'sh-1', targets: [{ kind: 'card', instanceId: 'h-corn' }] },
      deps,
    );
    expect(bad.ok).toBe(false);
    const ok = mustOk(
      applyCommand(
        s,
        { type: 'floop', player: P1, instanceId: 'sh-1', targets: [{ kind: 'card', instanceId: 'h-sand' }] },
        deps,
      ),
    );
    expect(ok.players[P1]!.discard).toContain('h-sand');
  });

  it('discardFromHandOrName counts only leading card picks when followed by landscape target', () => {
    const cost = { discardFromHandOrName: { count: 2, nameCount: 1, name: 'тыкв' } };
    const s = putHand(makeStarted(), P1, 'h-pump', 'vanilla-corn');
    const customCatalog: CardCatalog = {
      getCard: (id) =>
        id === 'vanilla-corn'
          ? { ...baseCatalog.getCard('vanilla-corn')!, name: 'Тыква тест' }
          : baseCatalog.getCard(id),
      getHero: baseCatalog.getHero,
    };
    const targets = [
      { kind: 'card' as const, instanceId: 'h-pump' },
      { kind: 'landscape' as const, player: P2, zone: 0 },
    ];
    expect(costPicksCount(cost, targets)).toBe(1);
    expect(handCostPicksCount(cost, targets)).toBe(1);
    expect(costPicks(targets, 1, P1, s, { catalog: customCatalog }, cost)).toEqual(['h-pump']);
  });

  it('oncePerGame hero ability cannot be activated twice in the same match', () => {
    let s = makeStarted(oncePerGameHero.id);
    s = mustOk(applyCommand(s, { type: 'hero_ability', player: P1 }, deps));
    expect(s.players[P1]!.heroOncePerGameUsed).toBe(true);
    // Advance to P1's next turn (round 3)
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));
    const again = applyCommand(s, { type: 'hero_ability', player: P1 }, deps);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.rejected.code).toBe('ability_already_used');
  });

  it('damageUntilDef stops at 1 remaining defense instead of killing the creature', () => {
    let s = putField(makeStarted(), P2, 0, 'creature', 'target-c', 'big-swamp');
    const maxDef = computeEff(s, deps, 'target-c').defense;
    expect(maxDef).toBeGreaterThan(1);
    s = putHand(s, P1, 'sp-staff', damageUntilDefSpell.id);
    s = mustOk(
      applyCommand(
        s,
        { type: 'play_card', player: P1, instanceId: 'sp-staff', targets: [{ kind: 'creature', instanceId: 'target-c' }] },
        deps,
      ),
    );
    expect(s.instances['target-c']!.location).toBe('field');
    expect(s.instances['target-c']!.damage).toBe(maxDef - 1);
  });

  it('swap_field_cards keeps zone.buildings in sync when swapping two buildings', () => {
    let s = putField(makeStarted(), P1, 0, 'building', 'b-a', 'plain-fortress');
    s = putField(s, P1, 2, 'building', 'b-b', 'plain-fortress');
    s = putHand(s, P1, 'sp-swap', swapBuildingsSpell.id);
    s = mustOk(
      applyCommand(
        s,
        {
          type: 'play_card',
          player: P1,
          instanceId: 'sp-swap',
          targets: [
            { kind: 'creature', instanceId: 'b-a' },
            { kind: 'creature', instanceId: 'b-b' },
          ],
        },
        deps,
      ),
    );
    expect(s.players[P1]!.zones[0]!.building).toBe('b-b');
    expect(s.players[P1]!.zones[0]!.buildings).toEqual(['b-b']);
    expect(s.players[P1]!.zones[2]!.building).toBe('b-a');
    expect(s.players[P1]!.zones[2]!.buildings).toEqual(['b-a']);
  });

  it('draw_cards forwards payload_damage on combat damage dealt to player', () => {
    let s = putField(makeStarted(), P1, 0, 'creature', 'gd-1', drawByDamageCreature.id);
    const handBefore = s.players[P1]!.hand.length;
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(s.players[P1]!.hand.length).toBe(handBefore + 2);
  });
});
