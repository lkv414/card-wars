import { describe, expect, it } from 'vitest';
import { applyCommand, type CardData, type Command, type MatchState } from '../index';
import { catalog, defaultConfig, forceToHand, handCardId, mustOk, P1, P2 } from './helpers';
import { startedMatch } from './engine.test';

const deps = { config: defaultConfig, catalog };

function edit(state: MatchState, fn: (draft: MatchState) => void): MatchState {
  const draft = JSON.parse(JSON.stringify(state)) as MatchState;
  fn(draft);
  return draft;
}

function turn(s: MatchState, command: Command): MatchState {
  return mustOk(applyCommand(s, command, deps));
}

function battle(s: MatchState, player: string): MatchState {
  return turn(s, { type: 'go_battle', player });
}

function round2(s: MatchState): MatchState {
  return battle(battle(s, P1), P2);
}

describe('ходы-состояния: скидки следующего розыгрыша', () => {
  it('Призрак Джинни: следующее заклинание дешевле, скидка списывается', () => {
    let s = round2(startedMatch());
    s = forceToHand(s, P1, 'ghost-jinni');
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'ghost-jinni'), zone: 0 });
    const jinniId = s.players[P1]!.zones[0]!.creature!;
    s = turn(s, { type: 'floop', player: P1, instanceId: jinniId });
    expect(s.discounts).toHaveLength(1);
    // Заклинание cost 1 при скидке −2 → бесплатно, скидка списана.
    s = forceToHand(s, P1, 'spell-draw');
    const before = s.players[P1]!.actions;
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'spell-draw') });
    expect(s.players[P1]!.actions).toBe(before); // 1 − 2 → 0
    expect(s.discounts).toHaveLength(0);
    // Второе заклинание — по полной.
    s = forceToHand(s, P1, 'spell-draw');
    const before2 = s.players[P1]!.actions;
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'spell-draw') });
    expect(s.players[P1]!.actions).toBe(before2 - 1);
  });

  it('Непустой гроб: следующее существо на 2 действия дешевле', () => {
    let s = round2(startedMatch());
    s = forceToHand(s, P1, 'coffin');
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'coffin') });
    expect(s.discounts).toHaveLength(1);
    s = forceToHand(s, P1, 'vanilla-swamp');
    const before = s.players[P1]!.actions;
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'vanilla-swamp'), zone: 0 });
    expect(s.players[P1]!.actions).toBe(before); // cost 1 − 2 → 0
    expect(s.discounts).toHaveLength(0);
  });
});

describe('ходы-состояния: запрет заклинаний (Дух ниндзя)', () => {
  it('урон в лицо вооружает бан на следующий ход противника', () => {
    let s = round2(startedMatch());
    s = forceToHand(s, P1, 'ninja');
    s = turn(s, { type: 'play_card', player: P1, instanceId: handCardId(s, P1, 'ninja'), zone: 0 });
    const ninjaId = s.players[P1]!.zones[0]!.creature!;
    // Зеркальная зона 3 P2 пуста → удар в лицо, бан вооружается.
    s = battle(s, P1); // конец хода P1 → ход P2 стартует с активным баном
    expect(s.spellBansActive.some((b) => b.player === P2 && b.turn === s.turn)).toBe(true);
    // P2 не может играть заклинания.
    s = forceToHand(s, P2, 'spell-draw');
    const denied = applyCommand(s, { type: 'play_card', player: P2, instanceId: handCardId(s, P2, 'spell-draw') }, deps);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.rejected.code).toBe('spells_banned');
    // Существа играть можно.
    s = forceToHand(s, P2, 'vanilla-corn');
    const okPlay = turn(s, { type: 'play_card', player: P2, instanceId: handCardId(s, P2, 'vanilla-corn'), zone: 0 });
    expect(okPlay.players[P2]!.zones[0]!.creature).not.toBeNull();
    // Ниндзя бьёт в лицо каждый ход, пока жив: на новом ходу P2 бан обновился.
    s = battle(s, P2); // → ход P1
    s = battle(s, P1); // → ход P2, ниндзя снова ударил в лицо
    expect(s.spellBansActive.some((b) => b.player === P2 && b.turn === s.turn)).toBe(true);
    // Убираем ниндзя — на следующем своём ходу P2 играет заклинания.
    s = battle(s, P2);
    s = battle(s, P1);
    s = edit(s, (d) => {
      d.instances[ninjaId]!.location = 'discard';
      const zone = d.players[P1]!.zones[0]!;
      if (zone.creature === ninjaId) zone.creature = null;
      d.spellBansArmed = [];
      d.spellBansActive = [];
    });
    s = battle(s, P2); // → ход P1
    s = battle(s, P1); // → ход P2
    s = forceToHand(s, P2, 'spell-draw');
    const ok = turn(s, { type: 'play_card', player: P2, instanceId: handCardId(s, P2, 'spell-draw') });
    expect(ok.status).toBe('running');
  });
});

describe('ходы-состояния: временный переворот земли в зоне (until: next_own_turn)', () => {
  const laneFlipBuilding: CardData = {
    id: 'test-lane-flip-building',
    name: 'Тестовая лесомойка',
    cost: 0,
    type: 'building',
    landType: 'rainbow',
    description: 'Сбрось карту, ФЛЮП >>> Переверни выбранную землю в этой зоне до начала твоего следующего хода.',
    abilities: [
      {
        kind: 'active',
        cost: 0,
        additionalCost: { discardFromHand: 1 },
        targets: [{ kind: 'lane_landscape' }],
        effect: {
          op: 'flip_land',
          down: true,
          until: 'next_own_turn',
          target: { kind: 'choice', index: 0 },
        },
        text: 'Сбрось карту, ФЛЮП >>> Переверни выбранную землю в этой зоне до начала твоего следующего хода.',
      },
    ],
  };
  const flipDeps = {
    config: defaultConfig,
    catalog: {
      getCard: (id: string) => (id === laneFlipBuilding.id ? laneFlipBuilding : catalog.getCard(id)),
      getHero: (id: string) => catalog.getHero(id),
    },
  };

  function setupMatchWithBuilding(zone: number): { state: MatchState; buildingId: string; costCardId: string } {
    let s = round2(startedMatch());
    s = forceToHand(s, P1, 'vanilla-corn');
    const costCardId = handCardId(s, P1, 'vanilla-corn');
    const buildingId = 'inst-lane-flip-b';
    s = edit(s, (d) => {
      d.instances[buildingId] = {
        id: buildingId,
        cardId: laneFlipBuilding.id,
        owner: P1,
        controller: P1,
        location: 'field',
        zone,
        slot: 'building',
        damage: 0,
        bonusAttack: 0,
        bonusDefense: 0,
        shield: 0,
        flipped: false,
        playedTurn: 1,
      };
      d.players[P1]!.zones[zone]!.building = buildingId;
    });
    return { state: s, buildingId, costCardId };
  }

  it('переворачивает свою землю и возвращает её в начале следующего хода владельца', () => {
    const { state, buildingId, costCardId } = setupMatchWithBuilding(1);
    let s = mustOk(
      applyCommand(
        state,
        {
          type: 'floop',
          player: P1,
          instanceId: buildingId,
          targets: [
            { kind: 'card', instanceId: costCardId },
            { kind: 'landscape', player: P1, zone: 1 },
          ],
        },
        flipDeps,
      ),
    );
    expect(s.players[P1]!.lands[1]!.flipped).toBe(true);
    s = battle(s, P1); // ход P2
    expect(s.players[P1]!.lands[1]!.flipped).toBe(true);
    s = battle(s, P2); // начало следующего хода P1
    expect(s.players[P1]!.lands[1]!.flipped).toBe(false);
  });

  it('переворачивает землю соперника напротив и держит её перевёрнутой весь ход соперника до следующего хода применившего', () => {
    const { state, buildingId, costCardId } = setupMatchWithBuilding(1);
    // In 1v1, P1 zone 1 faces P2 zone 2.
    let s = mustOk(
      applyCommand(
        state,
        {
          type: 'floop',
          player: P1,
          instanceId: buildingId,
          targets: [
            { kind: 'card', instanceId: costCardId },
            { kind: 'landscape', player: P2, zone: 2 },
          ],
        },
        flipDeps,
      ),
    );
    expect(s.players[P2]!.lands[2]!.flipped).toBe(true);
    s = battle(s, P1); // начало хода P2 — земля должна оставаться перевёрнутой!
    expect(s.activePlayer).toBe(P2);
    expect(s.players[P2]!.lands[2]!.flipped).toBe(true);
    s = battle(s, P2); // начало следующего хода P1 — земля переворачивается обратно вверх
    expect(s.activePlayer).toBe(P1);
    expect(s.players[P2]!.lands[2]!.flipped).toBe(false);
  });

  it('отклоняет выбор земли вне этой зоны с кодом invalid_choice', () => {
    const { state, buildingId, costCardId } = setupMatchWithBuilding(1);
    const rejected = applyCommand(
      state,
      {
        type: 'floop',
        player: P1,
        instanceId: buildingId,
        targets: [
          { kind: 'card', instanceId: costCardId },
          { kind: 'landscape', player: P2, zone: 0 }, // zone 0 does not face P1 zone 1
        ],
      },
      flipDeps,
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.rejected.code).toBe('invalid_choice');
  });
});
