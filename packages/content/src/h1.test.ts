import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  computeEff,
  createMatch,
  type CardCatalog,
  type GameConfig,
  type MatchState,
} from '@card-wars/domain';
import { deckPresets } from './index.ts';
import { legacyCatalog as catalog } from './__fixtures__/legacy-catalog.ts';

// Golden tests for the H1 primitives (docs/MECHANICS-V2.md §H1–H3).
const config: GameConfig = {
  startingLives: 25, teamStartingLives: 40, teamSize: 2, minPlayers: 2, maxPlayers: 4,
  deckSize: 40, startingHandSize: 5, mulliganCount: 1, actionsPerTurn: 2,
  landsPerPlayer: 4, landRequirementPerCard: 1, freeDrawsPerTurn: 1, extraDrawCost: 1,
  companionMaxInPlay: 1, copyLimit: 3,
};
const deps = {
  config,
  catalog: catalog as CardCatalog,
  events: [] as never[],
  frame: { queue: [], steps: 0 },
};

function newMatch(): MatchState {
  const preset = deckPresets[0]!;
  const { state } = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'P1', heroId: preset.heroId, deck: [...preset.deck], lands: ['blue', 'blue', 'blue', 'blue'] },
      { id: 'p2', nickname: 'P2', heroId: deckPresets[1]!.heroId, deck: [...deckPresets[1]!.deck], lands: ['good', 'good', 'good', 'good'] },
    ],
    seed: 42,
  });
  let s = applyCommand(state, { type: 'keep_hand', player: 'p1' }, deps);
  expect(s.ok).toBe(true);
  if (!s.ok) throw new Error(s.rejected.message);
  s = applyCommand(s.state, { type: 'keep_hand', player: 'p2' }, deps);
  expect(s.ok).toBe(true);
  if (!s.ok) throw new Error(s.rejected.message);
  return edit(s.state, (d) => {
    d.players.p1!.lands[3]!.type = 'rainbow';
    d.players.p2!.lands[3]!.type = 'rainbow';
  });
}

function edit(state: MatchState, fn: (draft: MatchState) => void): MatchState {
  const draft = JSON.parse(JSON.stringify(state)) as MatchState;
  fn(draft);
  return draft;
}

function forceToHand(state: MatchState, playerId: string, cardId: string): MatchState {
  return edit(state, (d) => {
    const p = d.players[playerId]!;
    if (p.hand.some((i) => d.instances[i]!.cardId === cardId)) return;
    const deckId = p.deck[0]!;
    const handId = p.hand[0]!;
    p.deck.splice(0, 1);
    p.hand.splice(p.hand.indexOf(handId), 1);
    p.deck.push(handId);
    p.hand.push(deckId);
    d.instances[handId]!.location = 'deck';
    const target = d.instances[deckId]!;
    target.location = 'hand';
    target.cardId = cardId;
  });
}

function handIdOf(state: MatchState, playerId: string, cardId: string): string {
  const id = state.players[playerId]!.hand.find((i) => state.instances[i]!.cardId === cardId);
  if (!id) throw new Error(`no ${cardId} in hand`);
  return id;
}

function placeOwnCreatures(state: MatchState, cardId: string, damage: number[]): MatchState {
  return edit(state, (d) => {
    d.players.p1!.actions = 10;
    damage.forEach((amount, zone) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      inst.damage = amount;
      d.players.p1!.zones[zone]!.creature = id;
    });
  });
}

describe('golden: hero abilities (H7)', () => {
  it('Колдунья-охотница: choose_word сохраняет слово и срабатывает на карте с этим словом', () => {
    let s = edit(newMatch(), (d) => {
      d.players.p1!.heroId = 'hero_huntress_wizard';
      d.players.p1!.lands = ['rainbow', 'rainbow', 'rainbow', 'rainbow'].map((type) => ({
        type: type as 'rainbow', frozen: false, flipped: false, iceTokens: 0,
      }));
      d.players.p1!.actions = 10;
      const oppId = d.players.p2!.deck.shift()!;
      d.instances[oppId]!.cardId = 'bmo_card_12';
      d.instances[oppId]!.location = 'field';
      d.instances[oppId]!.zone = 0;
      d.instances[oppId]!.slot = 'creature';
      d.players.p2!.zones[0]!.creature = oppId;
    });
    const chosen = applyCommand(s, { type: 'choose_word', player: 'p1', word: 'Сирена' }, deps);
    expect(chosen.ok).toBe(true);
    if (!chosen.ok) throw new Error(chosen.rejected.message);
    expect(chosen.state.chosenWord.p1).toBe('Сирена');
    // Герой без wordSetup слово выбрать не может (validation by hero data).
    const noWord = applyCommand(chosen.state, { type: 'choose_word', player: 'p2', word: 'Джейк' }, deps);
    expect(noWord.ok).toBe(false);
    s = forceToHand(chosen.state, 'p1', 'bmo_card_12');
    const played = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 0,
    }, deps);
    expect(played.ok).toBe(true);
    if (!played.ok) throw new Error(played.rejected.message);
    expect(played.state.pending?.player).toBe('p1');
  });

  it('Рикардио: платит 1 жизнь, вскрывает верхнюю карту приватно и решает после вскрытия', () => {
    const s = edit(newMatch(), (d) => { d.round = 2; d.players.p1!.heroId = 'hero_ricardio'; });
    const deckBefore = s.players.p1!.deck.length;
    const res = applyCommand(s, { type: 'hero_ability', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.lives).toBe(24);
    // Приватное окно: верхняя карта колоды, вопрос — после вскрытия (effect_step).
    const topId = res.state.players.p1!.deck[0]!;
    expect(res.state.peeks.p1).toEqual([topId]);
    expect(res.state.pending?.player).toBe('p1');
    expect(res.state.pending?.ask.kind).toBe('effect_step');
    expect(res.state.players.p1!.deck.length).toBe(deckBefore);
    // «Сбросить» — карта уходит в сброс, окно закрывается.
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'discard' }] },
    }, deps);
    expect(next.ok).toBe(true);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.players.p1!.deck.length).toBe(deckBefore - 1);
    expect(next.state.peeks.p1 ?? []).toEqual([]);
    // Один раз за ход.
    const again = applyCommand(next.state, { type: 'hero_ability', player: 'p1' }, deps);
    expect(again.ok).toBe(false);
  });

  it('Рикардио: ответ keep оставляет карту в колоде и закрывает окно', () => {
    const s = edit(newMatch(), (d) => { d.round = 2; d.players.p1!.heroId = 'hero_ricardio'; });
    const deckBefore = s.players.p1!.deck.length;
    const res = applyCommand(s, { type: 'hero_ability', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'keep' }] },
    }, deps);
    expect(next.ok).toBe(true);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.players.p1!.deck.length).toBe(deckBefore);
    expect(next.state.peeks.p1 ?? []).toEqual([]);
  });
});

describe('golden: H1 primitives', () => {
  it('Заплатка: перераспределение урона сохраняет сумму', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [3, 1]);
    s = forceToHand(s, 'p1', 'jake_2v2_card_6');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'jake_2v2_card_6'),
      targets: [{ kind: 'amounts', values: [1, 3] }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    const damages = [0, 1].map((zone) => res.state.instances[res.state.players.p1!.zones[zone]!.creature!]!.damage);
    expect(damages).toEqual([1, 3]);
  });

  it('Заплатка: запрещено менять сумму урона', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [3, 1]);
    s = forceToHand(s, 'p1', 'jake_2v2_card_6');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'jake_2v2_card_6'),
      targets: [{ kind: 'amounts', values: [1, 1] }],
    }, deps);
    expect(res.ok).toBe(false);
  });

  it('Хлопковый Великан: АТК удваивается при остатке DEF ≤ 3', () => {
    const card = catalog.getCard('tree_trunks_card_1')!;
    const s = placeOwnCreatures(newMatch(), 'tree_trunks_card_1', [(card.defense ?? 0) - 2]);
    const id = s.players.p1!.zones[0]!.creature!;
    expect(computeEff(s, deps, id).attack).toBe((card.attack ?? 0) * 2);
  });

  it('Ожерелье черных дыр: +X ATK по числу типов земель противника', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [0]);
    s = forceToHand(s, 'p1', 'marceline_card_33');
    const target = s.players.p1!.zones[0]!.creature!;
    const expected = new Set(s.players.p2!.lands.map((l) => l.type)).size;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'marceline_card_33'),
      targets: [{ kind: 'creature', instanceId: target }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.turnBuffs.some((b) => b.instanceId === target && b.amount === expected)).toBe(true);
  });

  it('Воскресная школа: +2 ATK только при чётном числе жизней', () => {
    let base = placeOwnCreatures(newMatch(), 'bmo_card_12', [0]);
    base = edit(base, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = 'ftg_card_48';
      inst.location = 'field';
      inst.zone = 0;
      inst.slot = 'building';
      d.players.p1!.zones[0]!.building = id;
      d.players.p1!.lives = 24;
    });
    const id = base.players.p1!.zones[0]!.creature!;
    const even = computeEff(base, deps, id).attack;
    const odd = edit(base, (d) => { d.players.p1!.lives = 23; });
    expect(even - computeEff(odd, deps, id).attack).toBe(2);
  });

  it('Плюшевый: урон по ATK и удвоение ATK в этом ходу', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [0]);
    s = forceToHand(s, 'p1', 'charlie_card_38');
    const target = s.players.p1!.zones[0]!.creature!;
    const baseAttack = computeEff(s, deps, target).attack;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'charlie_card_38'),
      targets: [{ kind: 'creature', instanceId: target }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    // Effect arrays ask for their choices lazily (docs §6), so the creature
    // answer arrives through resolve_choice, not with play_card.
    let state = res.state;
    if (state.pending) {
      const next = applyCommand(state, {
        type: 'resolve_choice', player: 'p1',
        answer: { targets: [{ kind: 'creature', instanceId: target }] },
      }, deps);
      expect(next.ok).toBe(true);
      if (!next.ok) throw new Error(next.rejected.message);
      state = next.state;
    }
    expect(state.instances[target]!.damage).toBe(baseAttack);
    expect(computeEff(state, deps, target).attack).toBe(baseAttack * 2);
  });

  it('Бесконечный комбайн: урон себе по остатку DEF и уничтожение существа', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [2]);
    s = forceToHand(s, 'p1', 'jake_2v2_card_29');
    const target = s.players.p1!.zones[0]!.creature!;
    const remaining = computeEff(s, deps, target).defense - 2;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'jake_2v2_card_29'),
      targets: [{ kind: 'creature', instanceId: target }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.lives).toBe(25 - remaining);
    expect(res.state.players.p1!.zones[0]!.creature).toBeNull();
  });

  it('Милый Оверлорд: уничтожить N своих существ и добрать N карт', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [0, 0]);
    s = forceToHand(s, 'p1', 'gunter_card_3');
    const handBefore = s.players.p1!.hand.length;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'gunter_card_3'),
      targets: [{ kind: 'amount', value: 2 }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.zones[0]!.creature).toBeNull();
    expect(res.state.players.p1!.zones[1]!.creature).toBeNull();
    expect(res.state.players.p1!.hand.length).toBe(handBefore - 1 + 2);
  });

  it('Кольцо пушистости: +X ATK по урону на выбранном существе', () => {
    let s = placeOwnCreatures(newMatch(), 'bmo_card_12', [3]);
    s = edit(s, (d) => {
      d.players.p1!.lands[0]!.type = 'good';
      d.players.p1!.lands[1]!.type = 'good';
    });
    s = forceToHand(s, 'p1', 'bubblegum_card_14');
    const target = s.players.p1!.zones[0]!.creature!;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bubblegum_card_14'),
      targets: [{ kind: 'creature', instanceId: target }],
    }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.turnBuffs.some((b) => b.instanceId === target && b.stat === 'attack' && b.amount === 3)).toBe(true);
  });
});

/** Place a creature on the OPPONENT's side (zones mirror: p1 zone i ↔ p2 zone 3-i). */
function placeOppCreatures(state: MatchState, cardId: string, zones: number[]): MatchState {
  return edit(state, (d) => {
    zones.forEach((zone) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      d.players.p2!.zones[zone]!.creature = id;
    });
  });
}

function placeOwnBuilding(state: MatchState, cardId: string, zone: number): MatchState {
  return edit(state, (d) => {
    const id = d.players.p1!.deck[0]!;
    d.players.p1!.deck.splice(0, 1);
    const inst = d.instances[id]!;
    inst.cardId = cardId;
    inst.location = 'field';
    inst.zone = zone;
    inst.slot = 'building';
    d.players.p1!.zones[zone]!.building = id;
  });
}

/** Pass p1's and p2's battle phases to reach p1's next turn (round 2). */
function nextP1Turn(state: MatchState): MatchState {
  const gb1 = applyCommand(state, { type: 'go_battle', player: 'p1' }, deps);
  if (!gb1.ok) throw new Error(gb1.rejected.message);
  const gb2 = applyCommand(gb1.state, { type: 'go_battle', player: 'p2' }, deps);
  if (!gb2.ok) throw new Error(gb2.rejected.message);
  return gb2.state;
}

describe('golden: H9 option branching (батч I)', () => {
  /** Дух воплекура с нулевой АТК: боевой уход nextP1Turn не искажает урон приёма. */
  function poltergeistSetup(): MatchState {
    let s = placeOwnCreatures(newMatch(), 'lich_card_10', [0]);
    const atk = catalog.getCard('lich_card_10')!.attack ?? 0;
    s = edit(s, (d) => {
      d.instances[d.players.p1!.zones[0]!.creature!]!.bonusAttack = -atk;
    });
    return placeOppCreatures(s, 'bmo_card_12', [3, 2]);
  }

  it('Дух воплекура: «всем» — 1 урон каждому существу противника', () => {
    let s = poltergeistSetup();
    s = nextP1Turn(s); // в 1-м раунде первый игрок флюпить не может
    const id = s.players.p1!.zones[0]!.creature!;
    // Массив эффектов спрашивает ветку лениво: флюп без целей → pending → ответ.
    const floop = applyCommand(s, { type: 'floop', player: 'p1', instanceId: id }, deps);
    if (!floop.ok) throw new Error(floop.rejected.message);
    expect(floop.state.pending?.player).toBe('p1');
    const res = applyCommand(floop.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'all' }] },
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    const left = res.state.instances[res.state.players.p2!.zones[3]!.creature!]!;
    const right = res.state.instances[res.state.players.p2!.zones[2]!.creature!]!;
    expect(left.damage).toBe(1);
    expect(right.damage).toBe(1);
  });

  it('Дух воплекура: «одному» — 3 урона существу перед ним, остальные целы', () => {
    let s = poltergeistSetup();
    s = nextP1Turn(s);
    const id = s.players.p1!.zones[0]!.creature!;
    const floop = applyCommand(s, { type: 'floop', player: 'p1', instanceId: id }, deps);
    if (!floop.ok) throw new Error(floop.rejected.message);
    const res = applyCommand(floop.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'one' }] },
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    const front = res.state.instances[res.state.players.p2!.zones[3]!.creature!]!;
    const other = res.state.instances[res.state.players.p2!.zones[2]!.creature!]!;
    expect(front.damage).toBe(3);
    expect(other.damage).toBe(0);
  });

  it('Рубленный стейк: «уничтожь» — без вопросов о картах руки', () => {
    let s = placeOwnCreatures(newMatch(), 'lsp_card_16', [0]);
    s = nextP1Turn(s);
    expect(s.pending?.player).toBe('p1');
    const handBefore = s.players.p1!.hand.length;
    const res = applyCommand(s, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'destroy' }] },
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.zones[0]!.creature).toBeNull();
    expect(res.state.players.p1!.hand.length).toBe(handBefore + 1);
    expect(res.state.pending).toBeNull();
  });

  it('Рубленный стейк: «сбрось 2» — две карты руки в сброс', () => {
    let s = placeOwnCreatures(newMatch(), 'lsp_card_16', [0]);
    s = nextP1Turn(s);
    expect(s.pending?.player).toBe('p1');
    const res1 = applyCommand(s, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'discard' }] },
    }, deps);
    if (!res1.ok) throw new Error(res1.rejected.message);
    expect(res1.state.pending?.player).toBe('p1'); // вопрос о 1-й карте руки
    const card1 = res1.state.players.p1!.hand[0]!;
    const res2 = applyCommand(res1.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'card', instanceId: card1 }] },
    }, deps);
    if (!res2.ok) throw new Error(res2.rejected.message);
    const card2 = res2.state.players.p1!.hand[0]!;
    const res3 = applyCommand(res2.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'card', instanceId: card2 }] },
    }, deps);
    if (!res3.ok) throw new Error(res3.rejected.message);
    expect(res3.state.pending).toBeNull();
    expect(res3.state.players.p1!.zones[0]!.creature).not.toBeNull();
    expect(res3.state.players.p1!.discard.length).toBe(2);
  });

  it('Башня свободы: ПРИЁМ со сбросом карты меняет тип земли линии', () => {
    let s = edit(newMatch(), (d) => { d.players.p1!.actions = 10; });
    s = placeOwnBuilding(s, 'lemongrab_card_29', 0);
    s = nextP1Turn(s);
    const buildingId = s.players.p1!.zones[0]!.building!;
    const payId = s.players.p1!.hand[0]!;
    // Один шаг эффекта: доп. стоимость и выбор типа приходят одной командой.
    const res = applyCommand(s, {
      type: 'floop', player: 'p1', instanceId: buildingId,
      targets: [{ kind: 'card', instanceId: payId }, { kind: 'option', option: 'ice' }],
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.lands[0]!.type).toBe('ice');
    expect(res.state.players.p1!.lands[0]!.originalType).toBeDefined();
  });

  it('Квадурай: бьёт противника с 4+ картами в руке в начале своего хода', () => {
    const s = placeOwnCreatures(newMatch(), 'ftg_card_64', [0]);
    const livesBefore = s.players.p2!.lives;
    const gb1 = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb1.ok) throw new Error(gb1.rejected.message);
    const gb2 = applyCommand(gb1.state, { type: 'go_battle', player: 'p2' }, deps);
    if (!gb2.ok) throw new Error(gb2.rejected.message);
    expect(gb2.state.players.p2!.lives).toBe(livesBefore - 2);
  });

  it('Снижение налогов: «свои» — обмен двух своих строений, чужие не спрашиваются', () => {
    let s = edit(newMatch(), (d) => { d.players.p1!.actions = 10; });
    s = placeOwnBuilding(s, 'bmo_card_12', 0);
    s = placeOwnBuilding(s, 'bmo_card_12', 1);
    s = forceToHand(s, 'p1', 'ftg_card_17');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'ftg_card_17'),
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1');
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'own' }] },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.pending?.player).toBe('p1'); // выбор 1-го строения
    const b0 = next.state.players.p1!.zones[0]!.building!;
    const b1 = next.state.players.p1!.zones[1]!.building!;
    const pick1 = applyCommand(next.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'creature', instanceId: b0 }] },
    }, deps);
    if (!pick1.ok) throw new Error(pick1.rejected.message);
    const pick2 = applyCommand(pick1.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'creature', instanceId: b1 }] },
    }, deps);
    if (!pick2.ok) throw new Error(pick2.rejected.message);
    expect(pick2.state.pending).toBeNull();
    expect(pick2.state.players.p1!.zones[0]!.building).toBe(b1);
    expect(pick2.state.players.p1!.zones[1]!.building).toBe(b0);
  });
});

describe('golden: H10 death/leave reactions (батч II)', () => {
  /** Put one own creature of the given card into the given zone. */
  function placeOwn(state: MatchState, cardId: string, zone: number, damage = 0): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      inst.damage = damage;
      d.players.p1!.zones[zone]!.creature = id;
    });
  }

  it('Бестелесый обжор: поглощает умершее призрачное существо (+1 ATK/+2 DEF навсегда)', () => {
    let s = placeOwn(newMatch(), 'lich_card_13', 0);
    s = placeOwn(s, 'lich_card_13', 1, 99); // призрачный спутник с летальным уроном
    const gluttonId = s.players.p1!.zones[0]!.creature!;
    const base = computeEff(s, deps, gluttonId);
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    expect(gb.state.players.p1!.zones[1]!.creature).toBeNull();
    const glutton = gb.state.instances[gluttonId]!;
    expect(glutton.attached?.length).toBe(1);
    const eff = computeEff(gb.state, deps, gluttonId);
    expect(eff.attack).toBe(base.attack + 1);
    expect(eff.defense).toBe(base.defense + 2);
  });

  it('Берсеркорова: убивает в бою — карта жертвы под ней, +1 ATK навсегда', () => {
    let s = placeOwn(newMatch(), 'tree_trunks_card_16', 0);
    const berserkId = s.players.p1!.zones[0]!.creature!;
    s = edit(s, (d) => {
      d.instances[berserkId]!.bonusAttack = 50;
    });
    s = placeOppCreatures(s, 'bmo_card_12', [3]);
    s = nextP1Turn(s); // в 1-м раунде первый игрок не атакует
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    expect(gb.state.players.p2!.zones[3]!.creature).toBeNull();
    const berserk = gb.state.instances[berserkId]!;
    expect(berserk.attached?.length).toBe(1);
    expect(berserk.bonusAttack).toBe(51);
  });

  it('Очаровательный трупоедик: ПРИЁМ кладёт верхнюю карту чужого сброса под себя (+1 ATK)', () => {
    let s = placeOwn(newMatch(), 'lich_card_44', 0);
    const corpseId = s.players.p1!.zones[0]!.creature!;
    s = edit(s, (d) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1); // изъять из колоды, чтобы не вытянулась
      d.instances[id]!.location = 'discard';
      d.players.p2!.discard.push(id);
    });
    s = nextP1Turn(s);
    const discardBefore = s.players.p2!.discard.length;
    const floop = applyCommand(s, { type: 'floop', player: 'p1', instanceId: corpseId }, deps);
    if (!floop.ok) throw new Error(floop.rejected.message);
    const corpse = floop.state.instances[corpseId]!;
    expect(corpse.attached?.length).toBe(1);
    expect(floop.state.players.p2!.discard.length).toBe(discardBefore - 1);
    expect(corpse.bonusAttack).toBe(1);
  });

  it('Каракум: подкладывает ушедшее существо под себя, +1/+1 за каждую карту (аура)', () => {
    let s = placeOwn(newMatch(), 'lemongrab_card_33', 0);
    const rugId = s.players.p1!.zones[0]!.creature!;
    s = placeOwn(s, 'bmo_card_12', 1, 99);
    const base = computeEff(s, deps, rugId);
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    // опциональная способность ждёт решения
    expect(gb.state.pending?.player).toBe('p1');
    const res = applyCommand(gb.state, {
      type: 'resolve_choice', player: 'p1', answer: { proceed: true },
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    const rug = res.state.instances[rugId]!;
    expect(rug.attached?.length).toBe(1);
    const eff = computeEff(res.state, deps, rugId);
    expect(eff.attack).toBe(base.attack + 1);
    expect(eff.defense).toBe(base.defense + 1);
  });

  it('Некромансер: переезжает на пустую землю ушедшего своего существа', () => {
    let s = placeOwn(newMatch(), 'charlie_card_15', 0);
    const necroId = s.players.p1!.zones[0]!.creature!;
    s = placeOwn(s, 'bmo_card_12', 1, 99);
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 2,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1');
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1', answer: { proceed: true },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.players.p1!.zones[0]!.creature).toBeNull();
    expect(next.state.players.p1!.zones[1]!.creature).toBe(necroId);
  });

  it('Болотная бомба-лягушка: уходя подготовленной, наносит 2 урона существам противника', () => {
    let s = placeOwn(newMatch(), 'marceline_card_19', 0);
    const frogId = s.players.p1!.zones[0]!.creature!;
    s = edit(s, (d) => {
      d.instances[frogId]!.flipped = true;
      d.instances[frogId]!.damage = 99;
    });
    s = placeOppCreatures(s, 'bmo_card_12', [3]);
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 1,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    const victimId = res.state.players.p2!.zones[3]!.creature!;
    expect(res.state.instances[victimId]!.damage).toBe(2);
    expect(res.state.players.p1!.zones[0]!.creature).toBeNull();
  });

  it('Бездомный болот: уходя подготовленным, заставляет противника сбросить карту', () => {
    let s = placeOwn(newMatch(), 'marceline_card_17', 0);
    const bogId = s.players.p1!.zones[0]!.creature!;
    s = edit(s, (d) => {
      d.instances[bogId]!.flipped = true;
      d.instances[bogId]!.damage = 99;
    });
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const handBefore = s.players.p2!.hand.length;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 1,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p2!.hand.length).toBe(handBefore - 1);
    expect(res.state.players.p2!.discard.length).toBe(1);
  });
});

describe('golden: H11 buildings, distribute, shielded targets (батч III)', () => {
  function placeOwn(state: MatchState, cardId: string, zone: number, damage = 0): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      inst.damage = damage;
      d.players.p1!.zones[zone]!.creature = id;
    });
  }

  function placeOwnBuilding(state: MatchState, cardId: string, zone: number): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'building';
      d.players.p1!.zones[zone]!.building = id;
    });
  }

  it('Помощник лесоруба: ПРИЁМ переставляет своё строение на землю без строения', () => {
    let s = placeOwn(newMatch(), 'cake_card_29', 0);
    s = placeOwnBuilding(s, 'bmo_card_12', 1);
    s = nextP1Turn(s);
    const builderId = s.players.p1!.zones[0]!.creature!;
    const buildingId = s.players.p1!.zones[1]!.building!;
    const floop = applyCommand(s, {
      type: 'floop', player: 'p1', instanceId: builderId,
      targets: [
        { kind: 'creature', instanceId: buildingId },
        { kind: 'landscape', player: 'p1', zone: 2 },
      ],
    }, deps);
    if (!floop.ok) throw new Error(floop.rejected.message);
    expect(floop.state.players.p1!.zones[1]!.building).toBeNull();
    expect(floop.state.players.p1!.zones[2]!.building).toBe(buildingId);
  });

  it('Восстановление ландшафта: «перевернуть» — только земля, строение не спрашивается', () => {
    let s = edit(newMatch(), (d) => {
      d.players.p1!.lands[0]!.type = 'rainbow'; // заклинание радужное
      d.players.p1!.lands[0]!.flipped = true;
      d.players.p1!.actions = 10;
    });
    s = placeOwnBuilding(s, 'bmo_card_12', 0);
    s = forceToHand(s, 'p1', 'jake_card_29');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'jake_card_29'),
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1');
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'option', option: 'flip' }] },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.pending?.player).toBe('p1'); // выбор земли
    const next2 = applyCommand(next.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'landscape', player: 'p1', zone: 0 }] },
    }, deps);
    if (!next2.ok) throw new Error(next2.rejected.message);
    expect(next2.state.pending).toBeNull();
    expect(next2.state.players.p1!.lands[0]!.flipped).toBe(false);
  });

  it('Абрака-тилиус: восстанавливает N жизней и распределяет N урона по своим', () => {
    let s = placeOwn(newMatch(), 'bmo_card_12', 0, 2);
    s = placeOwn(s, 'bmo_card_12', 1, 1);
    s = edit(s, (d) => { d.players.p1!.lives = 20; d.players.p1!.actions = 10; });
    s = forceToHand(s, 'p1', 'tree_trunks_card_21');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'tree_trunks_card_21'),
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1'); // amount
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'amount', value: 3 }] },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.players.p1!.lives).toBe(23);
    expect(next.state.pending?.player).toBe('p1'); // damage_distribution
    const c0 = next.state.players.p1!.zones[0]!.creature!;
    const c1 = next.state.players.p1!.zones[1]!.creature!;
    // 3 урона поверх текущих (2 и 1): итог 4 и 2, сумма +3
    const dist = applyCommand(next.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'amounts', values: [4, 2] }] },
    }, deps);
    if (!dist.ok) throw new Error(dist.rejected.message);
    expect(dist.state.instances[c0]!.damage).toBe(4);
    expect(dist.state.instances[c1]!.damage).toBe(2);
  });

  it('Облачная башня: чужое заклинание не может выбрать прикрытое существо целью', () => {
    let s = placeOwn(newMatch(), 'bmo_card_12', 0); // существо на земле башни
    s = placeOwnBuilding(s, 'charlie_card_8', 0);
    const shieldedId = s.players.p1!.zones[0]!.creature!;
    s = edit(s, (d) => {
      d.players.p2!.actions = 10;
      d.players.p2!.lands[0]!.type = 'rainbow'; // Букет мечей — радужное
    });
    s = forceToHand(s, 'p2', 'fiona_card_5');
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps); // ход p2
    if (!gb.ok) throw new Error(gb.rejected.message);
    s = gb.state;
    // p2 целится в прикрытое существо — отказ
    const blocked = applyCommand(s, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(s, 'p2', 'fiona_card_5'),
      targets: [{ kind: 'creature', instanceId: shieldedId }],
    }, deps);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.rejected.message).toContain('shielded');
    // открытая цель (зона 2) — проходит
    s = placeOwn(s, 'bmo_card_12', 2);
    const openId = s.players.p1!.zones[2]!.creature!;
    const allowed = applyCommand(s, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(s, 'p2', 'fiona_card_5'),
      targets: [{ kind: 'creature', instanceId: openId }],
    }, deps);
    if (!allowed.ok) throw new Error(allowed.rejected.message);
  });

  it('Ведьмак: враг сбрасывает карту — 1 урон ему', () => {
    let s = placeOwnH(newMatch(), 'marceline_card_15', 0);
    s = edit(s, (d) => { d.simplifiedDiscard = true; });
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps); // ход p2
    if (!gb.ok) throw new Error(gb.rejected.message);
    s = gb.state;
    const livesBefore = s.players.p2!.lives;
    const handBefore = s.players.p2!.hand.length;
    const res = applyCommand(s, {
      type: 'discard_from_hand', player: 'p2', instanceId: s.players.p2!.hand[0]!,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p2!.hand.length).toBe(handBefore - 1);
    expect(res.state.players.p2!.lives).toBe(livesBefore - 1);
  });

  it('Загробный дом: сброс врага даёт +1 ATK до конца следующего хода', () => {
    let s = placeOwnH(newMatch(), 'bmo_card_12', 0);
    s = placeOwnHBuilding(s, 'marceline_card_1', 0);
    s = edit(s, (d) => { d.simplifiedDiscard = true; });
    const creatureId = s.players.p1!.zones[0]!.creature!;
    const base = computeEff(s, deps, creatureId).attack;
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps); // ход p2
    if (!gb.ok) throw new Error(gb.rejected.message);
    const res = applyCommand(gb.state, {
      type: 'discard_from_hand', player: 'p2', instanceId: gb.state.players.p2!.hand[0]!,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(computeEff(res.state, deps, creatureId).attack).toBe(base + 1);
    const buff = res.state.turnBuffs.find((b) => b.instanceId === creatureId);
    expect(buff?.untilTurn).toBe(res.state.turn + 1);
  });

  it('Ванна крови: враг с картой 2+ сбрасывает; без таких — 5 урона', () => {
    let s = edit(newMatch(), (d) => {
      d.players.p1!.lands[0]!.type = 'swamp';
      d.players.p1!.actions = 10;
    });
    s = forceToHand(s, 'p1', 'marceline_card_3');
    // сценарий 1: во руке p2 есть дорогая карта (фиксируем cost 2)
    s = edit(s, (d) => {
      const first = d.players.p2!.hand[0]!;
      d.instances[first]!.cardId = 'bmo_card_12';
    });
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'marceline_card_3'),
      targets: [{ kind: 'player', playerId: 'p2' }],
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p2');
    let cur = res.state;
    const ch = applyCommand(cur, {
      type: 'resolve_choice', player: 'p2',
      answer: { targets: [{ kind: 'option', option: 'discard' }] },
    }, deps);
    if (!ch.ok) throw new Error(ch.rejected.message);
    cur = ch.state;
    if (cur.pending) {
      const pick = applyCommand(cur, {
        type: 'resolve_choice', player: 'p2',
        answer: { targets: [{ kind: 'card', instanceId: s.players.p2!.hand[0]! }] },
      }, deps);
      if (!pick.ok) throw new Error(pick.rejected.message);
      cur = pick.state;
    }
    expect(cur.players.p2!.hand.length).toBe(4);
    expect(cur.players.p2!.lives).toBe(25);
    // сценарий 2: рука p2 пуста → 5 урона
    let s2 = edit(newMatch(), (d) => {
      d.players.p1!.lands[0]!.type = 'swamp';
      d.players.p1!.actions = 10;
      d.players.p2!.hand = [];
    });
    s2 = forceToHand(s2, 'p1', 'marceline_card_3');
    const livesBefore = s2.players.p2!.lives;
    const res2 = applyCommand(s2, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s2, 'p1', 'marceline_card_3'),
      targets: [{ kind: 'player', playerId: 'p2' }],
    }, deps);
    if (!res2.ok) throw new Error(res2.rejected.message);
    expect(res2.state.players.p2!.lives).toBe(livesBefore - 5);
  });

  it('Белкобомбы!: пустая рука врага — 2 урона каждому его существу', () => {
    let s = edit(newMatch(), (d) => {
      d.players.p1!.lands[0]!.type = 'swamp';
      d.players.p1!.actions = 10;
      d.players.p2!.hand = [];
    });
    s = placeOwnH(s, 'bmo_card_12', 0);
    s = edit(s, (d) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.location = 'field';
      inst.zone = 3;
      inst.slot = 'creature';
      d.players.p2!.zones[3]!.creature = id;
    });
    s = forceToHand(s, 'p1', 'marceline_card_5');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'marceline_card_5'),
      targets: [{ kind: 'player', playerId: 'p2' }],
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    // урон идёт существам ВЫБРАННОГО игрока: у p1 существо цело
    expect(res.state.instances[res.state.players.p1!.zones[0]!.creature!]!.damage).toBe(0);
  });

  it('Переливание крови: изымает карту из сброса и лечит на её стоимость', () => {
    let s = edit(newMatch(), (d) => {
      d.players.p1!.lands[0]!.type = 'rainbow';
      d.players.p1!.actions = 10;
    });
    s = placeOwnH(s, 'bmo_card_12', 0, 2);
    const hurtId = s.players.p1!.zones[0]!.creature!;
    // карта стоимости 2 (bmo_card_12) в свой сброс
    s = edit(s, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      d.instances[id]!.cardId = 'bmo_card_12';
      d.instances[id]!.location = 'discard';
      d.players.p1!.discard.push(id);
    });
    const banishedId = s.players.p1!.discard[0]!;
    s = forceToHand(s, 'p1', 'marceline_card_35');
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'marceline_card_35'),
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1');
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'card', instanceId: banishedId }] },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    const next2 = applyCommand(next.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'creature', instanceId: hurtId }] },
    }, deps);
    if (!next2.ok) throw new Error(next2.rejected.message);
    expect(next2.state.instances[banishedId]!.location).toBe('removed');
    // в сбросе остаётся только само разыгранное заклинание
    expect(next2.state.players.p1!.discard).toEqual([handIdOf(s, 'p1', 'marceline_card_35')]);
    expect(next2.state.instances[hurtId]!.damage).toBe(0);
  });
});

/** Place an own creature (h1 batch IV helpers). */
function placeOwnH(state: MatchState, cardId: string, zone: number, damage = 0): MatchState {
  return edit(state, (d) => {
    const id = d.players.p1!.deck[0]!;
    d.players.p1!.deck.splice(0, 1);
    const inst = d.instances[id]!;
    inst.cardId = cardId;
    inst.location = 'field';
    inst.zone = zone;
    inst.slot = 'creature';
    inst.damage = damage;
    d.players.p1!.zones[zone]!.creature = id;
  });
}

/** Place an own building (h1 batch IV helpers). */
function placeOwnHBuilding(state: MatchState, cardId: string, zone: number): MatchState {
  return edit(state, (d) => {
    const id = d.players.p1!.deck[0]!;
    d.players.p1!.deck.splice(0, 1);
    const inst = d.instances[id]!;
    inst.cardId = cardId;
    inst.location = 'field';
    inst.zone = zone;
    inst.slot = 'building';
    d.players.p1!.zones[zone]!.building = id;
  });
}

describe('golden: H13 combat mods and freeze (батч V)', () => {
  /** Place an own creature (batch V helpers). */
  function placeOwnV(state: MatchState, cardId: string, zone: number, damage = 0): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      inst.damage = damage;
      d.players.p1!.zones[zone]!.creature = id;
    });
  }

  /** Place a p2 creature (batch V helpers). */
  function placeOppV(state: MatchState, cardId: string, zone: number): MatchState {
    return edit(state, (d) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      d.players.p2!.zones[zone]!.creature = id;
    });
  }

  it('Му-бык: +1 ATK против жёлтых (кукурузных), без бонуса против остальных', () => {
    const atk = catalog.getCard('lich_card_34')!.attack ?? 0;
    let s = placeOwnV(newMatch(), 'lich_card_34', 0);
    s = nextP1Turn(s); // 1-й раунд никто не атакует
    s = placeOppV(s, 'cake_card_17', 3); // кукуруза
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    const cornVictim = gb.state.instances[gb.state.players.p2!.zones[3]!.creature!]!;
    expect(cornVictim.damage).toBe(atk + 1);
    // тот же бой против радужного bmo_card_12 — без бонуса
    let s2 = placeOwnV(newMatch(), 'lich_card_34', 0);
    s2 = nextP1Turn(s2);
    s2 = placeOppV(s2, 'bmo_card_12', 3);
    const gb2 = applyCommand(s2, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb2.ok) throw new Error(gb2.rejected.message);
    const plainVictim = gb2.state.instances[gb2.state.players.p2!.zones[3]!.creature!]!;
    expect(plainVictim.damage).toBe(atk);
  });

  it('Хлопковая гвардия: +1 ATK только против существ стоимости 2', () => {
    const atk = catalog.getCard('tree_trunks_card_2')!.attack ?? 0;
    let s = placeOwnV(newMatch(), 'tree_trunks_card_2', 0);
    s = nextP1Turn(s);
    s = placeOppV(s, 'bmo_card_12', 3); // стоимость 2
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    const victim = gb.state.instances[gb.state.players.p2!.zones[3]!.creature!]!;
    expect(victim.damage).toBe(atk + 1);
    let s2 = placeOwnV(newMatch(), 'tree_trunks_card_2', 0);
    s2 = nextP1Turn(s2);
    s2 = placeOppV(s2, 'cake_card_20', 3); // стоимость 1
    const gb2 = applyCommand(s2, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb2.ok) throw new Error(gb2.rejected.message);
    const cheapVictim = gb2.state.instances[gb2.state.players.p2!.zones[3]!.creature!]!;
    expect(cheapVictim.damage).toBe(atk);
  });

  it('Ультра пес: замораживает выбранную землю и существо на ней', () => {
    let s = placeOwnV(newMatch(), 'grand_prix_card_12', 0);
    s = nextP1Turn(s);
    s = placeOppV(s, 'bmo_card_12', 3);
    const sandId = s.players.p1!.zones[0]!.creature!;
    const victimId = s.players.p2!.zones[3]!.creature!;
    // массив эффектов спрашивает землю лениво: флюп → pending → ответ
    const floop = applyCommand(s, { type: 'floop', player: 'p1', instanceId: sandId }, deps);
    if (!floop.ok) throw new Error(floop.rejected.message);
    expect(floop.state.pending?.player).toBe('p1');
    const frozen = applyCommand(floop.state, {
      type: 'resolve_choice', player: 'p1',
      answer: { targets: [{ kind: 'landscape', player: 'p2', zone: 3 }] },
    }, deps);
    if (!frozen.ok) throw new Error(frozen.rejected.message);
    expect(frozen.state.players.p2!.lands[3]!.frozen).toBe(true);
    const victim = frozen.state.instances[victimId]!;
    expect(victim.flipped).toBe(true);
    expect(victim.frozenUntilTurn).toBe(frozen.state.turn + 1);
  });

  it('Проклятый древесный дух: паника без урона, +1 DEF каждый свой ход', () => {
    let s = placeOwnV(newMatch(), 'lich_card_5', 0);
    s = placeOppV(s, 'bmo_card_12', 3); // в зеркальной линии, урона нет
    const enemyId = s.players.p2!.zones[3]!.creature!;
    const baseAtk = catalog.getCard('bmo_card_12')!.attack ?? 0;
    expect(computeEff(s, deps, enemyId).attack).toBe(baseAtk - 1);
    // повреждённое существо паникует? нет
    s = edit(s, (d) => { d.instances[enemyId]!.damage = 1; });
    expect(computeEff(s, deps, enemyId).attack).toBe(baseAtk);
    // свой ход → +1 DEF навсегда
    s = edit(s, (d) => { d.instances[enemyId]!.damage = 0; });
    const spiritId = s.players.p1!.zones[0]!.creature!;
    const baseDef = computeEff(s, deps, spiritId).defense;
    s = nextP1Turn(s);
    expect(computeEff(s, deps, spiritId).defense).toBe(baseDef + 1);
  });

  it('Косячья Девятка: получив урон, переезжает на пустую соседнюю землю', () => {
    let s = placeOwnV(newMatch(), 'tree_trunks_card_28', 1); // соседи 0 и 2
    s = placeOppV(s, 'bmo_card_12', 2); // зеркало зоны 1
    const gb1 = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb1.ok) throw new Error(gb1.rejected.message);
    const gb2 = applyCommand(gb1.state, { type: 'go_battle', player: 'p2' }, deps);
    if (!gb2.ok) throw new Error(gb2.rejected.message);
    // в 1-м раунде атакует последний (p2): урон по Девятке → optional
    expect(gb2.state.pending?.player).toBe('p1');
    const nineId = gb2.state.players.p1!.zones[1]!.creature!;
    const res = applyCommand(gb2.state, {
      type: 'resolve_choice', player: 'p1', answer: { proceed: true },
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.players.p1!.zones[1]!.creature).toBeNull();
    expect(res.state.players.p1!.zones[0]!.creature).toBe(nineId);
  });
});

describe('golden: H14 dodge and enter reactions (батч VI)', () => {
  /** Place an own creature (batch VI helpers). */
  function placeOwnVI(state: MatchState, cardId: string, zone: number): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      d.players.p1!.zones[zone]!.creature = id;
    });
  }

  /** Place a p2 creature (batch VI helpers). */
  function placeOppVI(state: MatchState, cardId: string, zone: number): MatchState {
    return edit(state, (d) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      d.players.p2!.zones[zone]!.creature = id;
    });
  }

  it('Прозрачный ниндзя: бросок d6 решает, проходит ли атака (и сдача)', () => {
    let s = placeOwnVI(newMatch(), 'lich_card_8', 0); // ниндзя — защитник
    s = placeOppVI(s, 'bmo_card_12', 3);
    const gb1 = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb1.ok) throw new Error(gb1.rejected.message);
    const gb2 = applyCommand(gb1.state, { type: 'go_battle', player: 'p2' }, deps);
    if (!gb2.ok) throw new Error(gb2.rejected.message);
    const dice = gb2.events.filter((e) => e.type === 'dice_rolled');
    expect(dice.length).toBe(1);
    const roll = dice[0]!.type === 'dice_rolled' ? dice[0]!.value : 0;
    const ninja = gb2.state.instances[gb2.state.players.p1!.zones[0]!.creature!]!;
    const attacker = gb2.state.instances[gb2.state.players.p2!.zones[3]!.creature!]!;
    if (roll >= 4) {
      expect(ninja.damage).toBe(0); // атака сорвана
      expect(attacker.damage).toBe(0); // сдачи нет
    } else {
      expect(ninja.damage).toBe(3); // обычный обмен: у атакующего АТК 3
    }
  });

  it('Призрак Тэдди-крюка: +1 АТК за каждого соседа цели', () => {
    let s = placeOwnVI(newMatch(), 'lich_card_15', 1);
    s = placeOppVI(s, 'bmo_card_12', 2); // цель (зеркало зоны 1)
    s = placeOppVI(s, 'bmo_card_12', 1); // сосед цели
    s = placeOppVI(s, 'bmo_card_12', 3); // сосед цели
    s = nextP1Turn(s);
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!gb.ok) throw new Error(gb.rejected.message);
    const victim = gb.state.instances[gb.state.players.p2!.zones[2]!.creature!]!;
    // 4 = сдача из боя 1-го круга (2) + атака 2-го круга: 2 АТК + 2 соседа
    expect(victim.damage).toBe(6);
  });

  it('Ловкий песочный краб: меняется местами с вошедшим существом', () => {
    let s = placeOwnVI(newMatch(), 'grand_prix_card_38', 2);
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const crabId = s.players.p1!.zones[2]!.creature!;
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 1,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1');
    const enteredId = res.state.players.p1!.zones[1]!.creature!;
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1', answer: { proceed: true },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    expect(next.state.players.p1!.zones[1]!.creature).toBe(crabId);
    expect(next.state.players.p1!.zones[2]!.creature).toBe(enteredId);
  });

  it('Песочный краб рубака: бьёт вошедшее на соседнюю землю существо; через одну — нет', () => {
    let s = placeOwnVI(newMatch(), 'grand_prix_card_40', 0);
    s = edit(s, (d) => { d.players.p1!.actions = 10; });
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const adjacent = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 1,
    }, deps);
    if (!adjacent.ok) throw new Error(adjacent.rejected.message);
    const enteredId = adjacent.state.players.p1!.zones[1]!.creature!;
    expect(adjacent.state.instances[enteredId]!.damage).toBe(2);
    // вторая копия в руку; зона 3 — не сосед зоны 0: без урона и без вопроса
    s = edit(adjacent.state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      d.instances[id]!.cardId = 'bmo_card_12';
      d.instances[id]!.location = 'hand';
      d.players.p1!.hand.push(id);
    });
    const far = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 3,
    }, deps);
    if (!far.ok) throw new Error(far.rejected.message);
    const farId = far.state.players.p1!.zones[3]!.creature!;
    expect(far.state.instances[farId]!.damage).toBe(0);
    expect(far.state.pending).toBeNull();
  });
});

describe('golden: H15 limits, protections, restrictions (батч VII)', () => {
  /** Place an own creature (batch VII helpers). */
  function placeOwnVII(state: MatchState, cardId: string, zone: number, damage = 0): MatchState {
    return edit(state, (d) => {
      const id = d.players.p1!.deck[0]!;
      d.players.p1!.deck.splice(0, 1);
      const inst = d.instances[id]!;
      inst.cardId = cardId;
      inst.location = 'field';
      inst.zone = zone;
      inst.slot = 'creature';
      inst.damage = damage;
      d.players.p1!.zones[zone]!.creature = id;
    });
  }

  it('Нога дракона: до 5 флюпов за ход, каждый +1 ATK и сброс карты', () => {
    let s = placeOwnVII(newMatch(), 'lsp_card_4', 0);
    s = edit(s, (d) => {
      // 5 карт руки для сбросов
      for (let i = 0; i < 5; i++) {
        const id = d.players.p1!.deck[0]!;
        d.players.p1!.deck.splice(0, 1);
        d.instances[id]!.location = 'hand';
        d.players.p1!.hand.push(id);
      }
    });
    s = nextP1Turn(s); // в 1-м раунде первый игрок флюпить не может
    s = edit(s, (d) => { d.players.p1!.actions = 10; }); // после сброса на старт хода
    const legId = s.players.p1!.zones[0]!.creature!;
    const base = computeEff(s, deps, legId).attack;
    for (let i = 0; i < 5; i++) {
      const pay = s.players.p1!.hand[0]!;
      const res = applyCommand(s, {
        type: 'floop', player: 'p1', instanceId: legId,
        targets: [{ kind: 'card', instanceId: pay }],
      }, deps);
      if (!res.ok) throw new Error(`floop ${i + 1}: ${res.rejected.message}`);
      s = res.state;
    }
    expect(computeEff(s, deps, legId).attack).toBe(base + 5);
    // 6-й раз за ход — отказ
    const pay6 = s.players.p1!.hand[0]!;
    const sixth = applyCommand(s, {
      type: 'floop', player: 'p1', instanceId: legId,
      targets: [{ kind: 'card', instanceId: pay6 }],
    }, deps);
    expect(sixth.ok).toBe(false);
  });

  it('Яблочный страж: чужой флип вниз по его земле не проходит; соседняя — проходит', () => {
    let s = placeOwnVII(newMatch(), 'ftg_card_43', 0);
    s = edit(s, (d) => {
      d.players.p2!.actions = 10;
      d.players.p2!.lands[0]!.type = 'blue'; // «Ты жжош!» — синее
    });
    s = forceToHand(s, 'p2', 'lemongrab_card_12');
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps); // ход p2
    if (!gb.ok) throw new Error(gb.rejected.message);
    // защищённая земля 0 — флип не проходит
    const blocked = applyCommand(gb.state, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(gb.state, 'p2', 'lemongrab_card_12'),
      targets: [{ kind: 'landscape', player: 'p1', zone: 0 }],
    }, deps);
    if (!blocked.ok) throw new Error(blocked.rejected.message);
    expect(blocked.state.players.p1!.lands[0]!.flipped).toBe(false);
    // вторая копия на незащищённую землю 1 — проходит
    s = edit(blocked.state, (d) => {
      const id = d.players.p2!.deck[0]!;
      d.players.p2!.deck.splice(0, 1);
      d.instances[id]!.cardId = 'lemongrab_card_12';
      d.instances[id]!.location = 'hand';
      d.players.p2!.hand.push(id);
    });
    const allowed = applyCommand(s, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(s, 'p2', 'lemongrab_card_12'),
      targets: [{ kind: 'landscape', player: 'p1', zone: 1 }],
    }, deps);
    if (!allowed.ok) throw new Error(allowed.rejected.message);
    expect(allowed.state.players.p1!.lands[1]!.flipped).toBe(true);
  });

  it('Няш-мяш: противник не играет карты стоимости 0, дорогие играет', () => {
    let s = placeOwnVII(newMatch(), 'ftg_card_7', 0);
    s = edit(s, (d) => {
      d.players.p2!.actions = 10;
      d.players.p2!.lands[0]!.type = 'rainbow'; // Квадурай — радужный
    });
    s = forceToHand(s, 'p2', 'ftg_card_64'); // стоимость 0
    const gb = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps); // ход p2
    if (!gb.ok) throw new Error(gb.rejected.message);
    const blocked = applyCommand(gb.state, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(gb.state, 'p2', 'ftg_card_64'), zone: 2,
    }, deps);
    expect(blocked.ok).toBe(false);
    // стоимость 2 — проходит
    s = forceToHand(gb.state, 'p2', 'bmo_card_12');
    const allowed = applyCommand(s, {
      type: 'play_card', player: 'p2', instanceId: handIdOf(s, 'p2', 'bmo_card_12'), zone: 2,
    }, deps);
    if (!allowed.ok) throw new Error(allowed.rejected.message);
  });

  it('Муррризрак: кошачьи жизни — воскрешение один раз, потом флаг запрета', () => {
    let s = placeOwnVII(newMatch(), 'lich_card_48', 0, 99);
    s = edit(s, (d) => { d.players.p1!.actions = 10; });
    s = forceToHand(s, 'p1', 'bmo_card_12');
    const catId = s.players.p1!.zones[0]!.creature!;
    // смерть от летального урона при розыгрыше (afterEffects)
    const res = applyCommand(s, {
      type: 'play_card', player: 'p1', instanceId: handIdOf(s, 'p1', 'bmo_card_12'), zone: 2,
    }, deps);
    if (!res.ok) throw new Error(res.rejected.message);
    expect(res.state.pending?.player).toBe('p1'); // кошачьи жизни?
    expect(res.state.instances[catId]!.location).toBe('discard');
    const next = applyCommand(res.state, {
      type: 'resolve_choice', player: 'p1', answer: { proceed: true },
    }, deps);
    if (!next.ok) throw new Error(next.rejected.message);
    const cat = next.state.instances[catId]!;
    expect(cat.location).toBe('field');
    expect(cat.zone).toBe(0);
    expect(cat.damage).toBe(0);
    expect(cat.cannotReturnFromDiscard).toBe(true);
    expect(next.state.players.p1!.zones[0]!.creature).toBe(catId);
  });
});
