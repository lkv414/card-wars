import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, type GameEvent as DomainGameEvent, type MatchState } from '@card-wars/domain';
import { catalog, deckPresets } from '@card-wars/content';
import { GameEventWireSchema, PlayerViewSchema, type GameEvent as ProtocolGameEvent } from '@card-wars/protocol';
import { journalLines } from './journal';
import { viewFor } from './view';

// Compile-time check: every domain GameEvent must satisfy the strict wire schema type.
type AssertAssignable<T extends U, U> = T;
type _DomainEventsMatchWire = AssertAssignable<DomainGameEvent, ProtocolGameEvent>;
const _eventTypeCheck: _DomainEventsMatchWire | null = null;
void _eventTypeCheck;

const deps = { config: {
  startingLives: 25,
  teamStartingLives: 40,
  teamSize: 2,
  minPlayers: 2,
  maxPlayers: 4,
  deckSize: 40,
  startingHandSize: 5,
  mulliganCount: 1,
  actionsPerTurn: 2,
  landsPerPlayer: 4,
  landRequirementPerCard: 1,
  freeDrawsPerTurn: 1,
  extraDrawCost: 1,
  companionMaxInPlay: 1,
  copyLimit: 3,
}, catalog };

function newMatch(): MatchState {
  const { state } = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'Бимо', heroId: deckPresets[0]!.heroId, deck: [...deckPresets[0]!.deck], lands: [...deckPresets[0]!.lands] },
      { id: 'p2', nickname: 'Билли', heroId: deckPresets[1]!.heroId, deck: [...deckPresets[1]!.deck], lands: [...deckPresets[1]!.lands] },
    ],
    seed: 42,
  });
  const keep1 = applyCommand(state, { type: 'keep_hand', player: 'p1' }, deps);
  if (!keep1.ok) throw new Error(keep1.rejected.message);
  const keep2 = applyCommand(keep1.state, { type: 'keep_hand', player: 'p2' }, deps);
  if (!keep2.ok) throw new Error(keep2.rejected.message);
  return keep2.state;
}

describe('viewFor', () => {
  it('скрывает руку и колоду соперника — утечек нет', () => {
    const s = newMatch();
    const view = viewFor(deps, s, 'p1', { journal: [] });
    expect(view.me).toBe('p1');
    // 5 стартовых + добор (способности героев вернутся с механиками v2 — docs/TECH.md № 2)
    expect(view.myHand).toHaveLength(6);
    // чужая рука представлена только счётчиком (p2 ещё не ходил — добора не было)
    expect(view.players.p2!.handCount).toBe(5);
    // ни один id карты из руки/колоды p2 не встречается в JSON вида
    const json = JSON.stringify(view);
    for (const id of s.players.p2!.hand) expect(json).not.toContain(`"${id}"`);
    for (const id of s.players.p2!.deck) expect(json).not.toContain(`"${id}"`);
    // карточные id в руке вида — только собственные
    for (const card of view.myHand) {
      expect(s.players.p1!.hand).toContain(card.instanceId);
    }
  });

  it('пробрасывает публичное вскрытие колоды в вид', () => {
    const s = newMatch();
    const instanceId = s.players.p1!.deck[0]!;
    const edited = JSON.parse(JSON.stringify(s)) as MatchState;
    edited.revealed = { p1: [instanceId] };
    const view = viewFor(deps, edited, 'p2');
    expect(view.revealed.p1).toEqual([
      { instanceId, cardId: s.instances[instanceId]!.cardId },
    ]);
  });

  it('сброс и поле открыты, эффективные статы посчитаны', () => {
    const s = JSON.parse(JSON.stringify(newMatch())) as MatchState;
    s.players.p1!.lands[0]!.frozen = true;
    s.players.p1!.lands[0]!.iceTokens = 1;
    const handId = s.players.p1!.hand[0]!;
    const play = applyCommand(s, { type: 'discard_from_hand', player: 'p1', instanceId: handId, unfreezeZone: 0 }, deps);
    expect(play.ok).toBe(true);
    if (!play.ok) return;
    const view = viewFor(deps, play.state, 'p2');
    expect(view.players.p1!.discard).toHaveLength(1);
    expect(view.players.p1!.discard[0]!.instanceId).toBe(handId);
    expect(view.players.p1!.heroAbilityUsesThisTurn).toBe(0);
    expect(view.players.p1!.heroOncePerGameUsed).toBe(false);
  });

  it('пробрасывает heroAbilityUsesThisTurn, heroOncePerGameUsed и pending.damageDistribution', () => {
    const s = newMatch();
    const edited = JSON.parse(JSON.stringify(s)) as MatchState;
    edited.abilityUses['p1:hero:0'] = edited.turn;
    edited.players.p2!.heroOncePerGameUsed = true;

    const c0 = edited.players.p1!.deck[0]!;
    const c1 = edited.players.p1!.deck[1]!;
    const spellId = edited.players.p1!.hand[0]!;
    edited.instances[c0]!.location = 'field';
    edited.instances[c0]!.zone = 0;
    edited.instances[c0]!.slot = 'creature';
    edited.instances[c0]!.damage = 2;
    edited.players.p1!.zones[0]!.creature = c0;
    edited.instances[c1]!.location = 'field';
    edited.instances[c1]!.zone = 1;
    edited.instances[c1]!.slot = 'creature';
    edited.players.p1!.zones[1]!.creature = c1;
    edited.instances[spellId]!.cardId = 'patch-6f8fdd1';
    edited.instances[spellId]!.location = 'discard';
    edited.pending = {
      player: 'p1',
      ask: { kind: 'target', askIndex: 0, collected: [] },
      current: {
        player: 'p1',
        instanceId: spellId,
        cardId: 'patch-6f8fdd1',
        abilityIndex: 0,
        trigger: 'on_cast',
      },
      queue: [],
    };

    const view = viewFor(deps, edited, 'p1');
    expect(view.players.p1!.heroAbilityUsesThisTurn).toBe(1);
    expect(view.players.p2!.heroOncePerGameUsed).toBe(true);
    expect(view.pending?.damageDistribution).toEqual({
      mode: 'reassign',
      targetIds: [c0, c1],
      allowLethal: false,
    });

    const addCatalog = {
      ...deps.catalog,
      getCard: (id: string) =>
        id === 'test-add-dmg'
          ? {
              id: 'test-add-dmg',
              name: 'Test Add',
              type: 'spell' as const,
              cost: 0,
              landType: 'good' as const,
              abilities: [
                {
                  kind: 'passive' as const,
                  trigger: 'on_cast' as const,
                  text: 'test',
                  targets: [
                    { kind: 'amount' as const, min: 0, max: 3 },
                    { kind: 'damage_distribution' as const, mode: 'add' as const },
                  ],
                  effect: [
                    { op: 'heal' as const, target: { kind: 'self_player' as const }, amount: { kind: 'chosen_amount' as const, index: 0 } },
                    {
                      op: 'distribute_damage' as const,
                      among: { kind: 'each_creature_yours' as const },
                      amount: { kind: 'chosen_amount' as const, index: 0 },
                      cap: 'none' as const,
                    },
                  ],
                },
              ],
            }
          : deps.catalog.getCard(id),
    };
    edited.instances[spellId]!.cardId = 'test-add-dmg';
    edited.pending = {
      player: 'p1',
      ask: { kind: 'effect_step', askIndex: 1, collected: [{ kind: 'amount', value: 3 }] },
      current: {
        player: 'p1',
        instanceId: spellId,
        cardId: 'test-add-dmg',
        abilityIndex: 0,
        trigger: 'on_cast',
      },
      queue: [],
      resumeEffects: [
        {
          op: 'distribute_damage',
          among: { kind: 'each_creature_yours' },
          amount: { kind: 'chosen_amount', index: 0 },
          cap: 'none',
        },
      ],
    };
    const addView = viewFor({ ...deps, catalog: addCatalog }, edited, 'p1');
    expect(addView.pending?.damageDistribution).toEqual({
      mode: 'add',
      targetIds: [c0, c1],
      totalToAdd: 3,
      allowLethal: true,
    });
  });
});

describe('viewFor — 2 на 2', () => {
  it('отдаёт режим, команды и обоих активных союзников', () => {
    const { state } = createMatch(deps, {
      players: [0, 1, 2, 3].map((i) => ({
        id: `p${i + 1}`,
        nickname: `Игрок ${i + 1}`,
        heroId: deckPresets[i % 2]!.heroId,
        deck: [...deckPresets[i % 2]!.deck],
        lands: [...deckPresets[i % 2]!.lands],
      })),
      seed: 7,
      mode: 'teams',
      teamVariant: 'wall',
    });
    let s = state;
    for (const pid of state.order) {
      const res = applyCommand(s, { type: 'keep_hand', player: pid }, deps);
      if (!res.ok) throw new Error(res.rejected.message);
      s = res.state;
    }
    const view = viewFor(deps, s, 'p1');
    expect(view.mode).toBe('teams');
    expect(view.teamVariant).toBe('wall');
    expect(view.teams!['team-a']!.playerIds).toEqual(['p1', 'p2']);
    expect(view.activePlayers).toEqual(['p1', 'p2']);
    expect(view.players.p1!.teamId).toBe('team-a');
    expect(view.players.p1!.lives).toBe(40);
    expect(view.players.p1!.battleReady).toBe(false);

    const json = JSON.stringify(view);
    for (const id of s.players.p2!.hand) expect(json).not.toContain(`"${id}"`);
  });
});

describe('journalLines', () => {
  it('формирует русские строки для ключевых событий', () => {
    const s = newMatch();
    const res = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const lines = journalLines(deps, res.state, res.events);
    expect(lines.some((l) => l.includes('Ход 2') && l.includes('Билли'))).toBe(true);
    const revealEvent = [{ type: 'cards_revealed' as const, player: 'p1' as const, cardIds: [s.players.p1!.deck[0]!] }];
    expect(journalLines(deps, s, revealEvent)[0]).toContain('открывает');
    const started = journalLines(deps, s, [{ type: 'match_started', players: [
      { id: 'p1', nickname: 'Бимо', heroId: 'bmo-f0dc351' },
      { id: 'p2', nickname: 'Билли', heroId: 'billy-eebb206' },
    ], firstPlayer: 'p1', mode: 'ffa', teamVariant: null, teams: null }]);
    expect(started[0]).toContain('Партия начата');
    expect(started[0]).toContain('Бимо');
    expect(started[0]).toContain('Билли');
  });

  it('широковещательные события не раскрывают скрытые карты из рук, колод и приватных peeks', () => {
    const s = newMatch();
    const p1DeckCard = s.players.p1!.deck[0]!;
    const p2HandCard = s.players.p2!.hand[0]!;
    const p2DeckCard = s.players.p2!.deck[0]!;

    const drawRes = applyCommand(s, { type: 'draw_extra', player: 'p1' }, deps);
    expect(drawRes.ok).toBe(true);
    if (!drawRes.ok) return;

    const battleRes = applyCommand(drawRes.state, { type: 'go_battle', player: 'p1' }, deps);
    expect(battleRes.ok).toBe(true);
    if (!battleRes.ok) return;

    const allEventsJson = JSON.stringify([...drawRes.events, ...battleRes.events]);
    expect(allEventsJson).not.toContain(`"${p1DeckCard}"`);
    expect(allEventsJson).not.toContain(`"${p2HandCard}"`);
    expect(allEventsJson).not.toContain(`"${p2DeckCard}"`);
  });

  it('cards_revealed и hand_revealed передают cardId без утечки instanceId скрытых карт', () => {
    const { state } = createMatch(deps, {
      players: [
        { id: 'p1', nickname: 'Абра', heroId: 'abracadaniel-8760145', deck: [...deckPresets[0]!.deck], lands: [...deckPresets[0]!.lands] },
        { id: 'p2', nickname: 'Билли', heroId: deckPresets[1]!.heroId, deck: [...deckPresets[1]!.deck], lands: [...deckPresets[1]!.lands] },
      ],
      seed: 42,
    });
    const k1 = applyCommand(state, { type: 'keep_hand', player: 'p1' }, deps);
    if (!k1.ok) throw new Error(k1.rejected.message);
    const k2 = applyCommand(k1.state, { type: 'keep_hand', player: 'p2' }, deps);
    if (!k2.ok) throw new Error(k2.rejected.message);
    // Advance to round 2 so P1 can legally use their hero ability (forbidden for first player in round 1).
    const b1 = applyCommand(k2.state, { type: 'go_battle', player: 'p1' }, deps);
    if (!b1.ok) throw new Error(b1.rejected.message);
    const b2 = applyCommand(b1.state, { type: 'go_battle', player: 'p2' }, deps);
    if (!b2.ok) throw new Error(b2.rejected.message);
    const s = b2.state;
    const res = applyCommand(
      s,
      { type: 'hero_ability', player: 'p1' },
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const revealedEvents = res.events.filter((e) => e.type === 'cards_revealed');
    for (const ev of revealedEvents) {
      if (ev.type !== 'cards_revealed') continue;
      for (const cid of ev.cardIds) {
        expect(s.players.p1!.deck).not.toContain(cid);
        expect(catalog.getCard(cid)).toBeDefined();
      }
    }
  });

  it('передаёт effectiveCost и эффекты карт руки только владельцу (без утечки сопернику)', () => {
    const s = newMatch();
    const p1CardId = s.players.p1!.hand[0]!;
    const p1Card = catalog.getCard(s.instances[p1CardId]!.cardId)!;
    const withDiscount = {
      ...s,
      armedFreePlays: [
        {
          player: 'p1',
          landType: p1Card.landType,
          maxCost: p1Card.cost,
          expiresTurn: s.turn,
        },
      ],
    };
    const p1View = viewFor(deps, withDiscount, 'p1');
    const entry = p1View.myHand.find((h) => h.instanceId === p1CardId);
    expect(entry?.effectiveCost).toBe(0);
    expect(entry?.baseCost).toBe(p1Card.cost);
    expect(entry?.effectReasons?.some((r) => r.kind === 'free')).toBe(true);

    const p2View = viewFor(deps, withDiscount, 'p2');
    const p2Json = JSON.stringify(p2View);
    expect(p2Json).not.toContain(`"${p1CardId}"`);
  });

  it('отдаёт server-computed facing, combatForecast, canFloop и приватный pending.validTargets', () => {
    const s = newMatch();
    // p1 is active in round 1 (first player) -> restricted from attacking/flooping
    const r1View = viewFor(deps, s, 'p1');
    expect(r1View.firstRoundRestricted).toBe(true);
    expect(r1View.canAttackThisTurn).toBe(false);
    expect(r1View.players.p1!.zones[0]!.facing).toEqual({ player: 'p2', zone: 3 });
    expect(r1View.combatForecast).toEqual([]);
    expect(PlayerViewSchema.safeParse(r1View).success).toBe(true);

    // Advance to round 2 so p1 can attack and floop
    const b1 = applyCommand(s, { type: 'go_battle', player: 'p1' }, deps);
    if (!b1.ok) throw new Error(b1.rejected.message);
    for (const ev of b1.events) {
      expect(() => GameEventWireSchema.parse(ev)).not.toThrow();
    }
    const b2 = applyCommand(b1.state, { type: 'go_battle', player: 'p2' }, deps);
    if (!b2.ok) throw new Error(b2.rejected.message);
    const edited = JSON.parse(JSON.stringify(b2.state)) as MatchState;
    const c0 = edited.players.p1!.deck[0]!;
    edited.instances[c0]!.location = 'field';
    edited.instances[c0]!.zone = 0;
    edited.instances[c0]!.slot = 'creature';
    edited.instances[c0]!.flipped = false;
    edited.players.p1!.zones[0]!.creature = c0;
    // Set up a private own_hand_card pending choice for p1
    edited.pending = {
      player: 'p1',
      ask: { kind: 'target', askIndex: 0, collected: [] },
      current: {
        player: 'p1',
        instanceId: null,
        cardId: 'patch-6f8fdd1',
        abilityIndex: 0,
        trigger: 'on_cast',
      },
      queue: [],
    };
    const p1View = viewFor(deps, edited, 'p1');
    expect(p1View.firstRoundRestricted).toBe(false);
    expect(p1View.canAttackThisTurn).toBe(true);
    expect(p1View.combatForecast).toHaveLength(1);
    expect(p1View.combatForecast[0]!.defenderPlayer).toBe('p2');
    expect(p1View.combatForecast[0]!.defenderZone).toBe(3);
    expect(p1View.players.p1!.zones[0]!.creature!.canFloop).toBeDefined();

    // Opponent MUST NOT receive validTargets for p1's pending choice
    const p2View = viewFor(deps, edited, 'p2');
    expect(p2View.pending?.validTargets).toBeUndefined();
  });

  it('раскрывает revealedTopDeck только при активной ауре и отдаёт co-occupant creatures', () => {
    const base = newMatch();
    const hiddenView = viewFor(deps, base, 'p1');
    expect(hiddenView.players.p1!.revealedTopDeck).toBeUndefined();
    expect(hiddenView.players.p2!.revealedTopDeck).toBeUndefined();

    const active = JSON.parse(JSON.stringify(base)) as MatchState;
    active.topDeckPlayPlayers = ['p1'];
    const c1 = active.players.p1!.deck[0]!;
    const c2 = active.players.p1!.deck[1]!;
    const c3 = active.players.p1!.deck[2]!;
    active.players.p1!.deck = [c1];
    active.instances[c2]!.location = 'field';
    active.instances[c2]!.zone = 0;
    active.instances[c2]!.slot = 'creature';
    active.instances[c3]!.location = 'field';
    active.instances[c3]!.zone = 0;
    active.instances[c3]!.slot = 'creature';
    active.players.p1!.zones[0]!.creature = c2;
    active.players.p1!.zones[0]!.creatures = [c2, c3];

    const v1 = viewFor(deps, active, 'p1');
    const v2 = viewFor(deps, active, 'p2');
    expect(v1.players.p1!.revealedTopDeck?.instanceId).toBe(c1);
    expect(v1.players.p1!.revealedTopDeck?.effectiveCost).toBeDefined();
    expect(v2.players.p1!.revealedTopDeck?.instanceId).toBe(c1);
    expect(v2.players.p1!.revealedTopDeck?.effectiveCost).toBeUndefined();
    expect(v2.players.p2!.revealedTopDeck).toBeUndefined();
    expect(v1.players.p1!.zones[0]!.creatures?.map((c) => c.instanceId)).toEqual([c2, c3]);
  });
});
