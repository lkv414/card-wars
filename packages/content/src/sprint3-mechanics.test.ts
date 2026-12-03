import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  createMatch,
  MECHANICS,
  type CardCatalog,
  type GameConfig,
} from '@card-wars/domain';
import { cards, catalog, deckPresets, heroes } from './index';

const config: GameConfig = {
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
  copyLimit: 4,
};

const deps = {
  config,
  catalog: catalog as CardCatalog,
};

function mustOk<T extends { ok: boolean }>(res: T): Extract<T, { ok: true }> {
  if (!res.ok) throw new Error(`Expected ok, got ${JSON.stringify(res)}`);
  return res as Extract<T, { ok: true }>;
}

describe('sprint 3 mechanics completeness', () => {
  it('every mechanic referenced in cards and heroes is registered in MECHANICS', () => {
    const missing: string[] = [];
    for (const card of cards) {
      for (const ab of card.abilities ?? []) {
        if (ab.mechanic && !MECHANICS[ab.mechanic]) {
          missing.push(`card:${card.id}:${ab.mechanic}`);
        }
      }
    }
    for (const hero of heroes) {
      if (hero.ability?.mechanic && !MECHANICS[hero.ability.mechanic]) {
        missing.push(`hero:${hero.id}:${hero.ability.mechanic}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the_lich_sacrifice_action destroys own creature and grants 1 action', () => {
    const preset = deckPresets[0]!;
    const creatureIds = cards.filter((c) => c.type === 'creature' && c.cost <= 1 && c.landType === 'corn').slice(0, 10).map((c) => c.id);
    const deck = creatureIds.flatMap((id) => [id, id, id, id]);
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 123,
      players: [
        { id: 'p1', nickname: 'A', heroId: 'the-lich-599b4e0', lands: ['corn', 'corn', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;

    const cid = s.players.p1!.hand[0]!;
    s = mustOk(applyCommand(s, { type: 'play_card', player: 'p1', instanceId: cid, zone: 0 }, deps)).state;
    const beforeActions = s.players.p1!.actions;
    s = mustOk(
      applyCommand(
        s,
        { type: 'hero_ability', player: 'p1', targets: [{ kind: 'creature', instanceId: cid }] },
        deps,
      ),
    ).state;
    expect(s.players.p1!.zones[0]!.creature).toBeNull();
    expect(s.players.p1!.actions).toBe(beforeActions + 1);
  });

  it('play_restriction blocks bone-wand without a swamp creature', () => {
    const preset = deckPresets[0]!;
    const deck = ['bone-wand-afea2ab', ...preset.deck.slice(1)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 42,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['swamp', 'corn', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: preset.lands, deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    let wandId = s.players.p1!.hand.find((id) => s.instances[id]!.cardId === 'bone-wand-afea2ab');
    if (!wandId) {
      s = JSON.parse(JSON.stringify(s));
      wandId = s.players.p1!.deck.find((id) => s.instances[id]!.cardId === 'bone-wand-afea2ab')!;
      s.players.p1!.deck = s.players.p1!.deck.filter((id) => id !== wandId);
      s.players.p1!.hand.push(wandId);
      s.instances[wandId]!.location = 'hand';
    }
    const res = applyCommand(
      s,
      {
        type: 'play_card',
        player: 'p1',
        instanceId: wandId,
        targets: [{ kind: 'player', playerId: 'p2' }],
      },
      deps,
    );
    expect(res.ok).toBe(false);
  });
});
