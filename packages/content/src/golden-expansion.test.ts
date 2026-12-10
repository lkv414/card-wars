import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  computeEff,
  createMatch,
  type CardCatalog,
  type GameConfig,
} from '@card-wars/domain';
import { catalog, deckPresets } from './index';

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
  copyLimit: 3,
};

const deps = {
  config,
  catalog: catalog as CardCatalog,
};

function mustOk<T extends { ok: boolean }>(res: T): Extract<T, { ok: true }> {
  if (!res.ok) throw new Error(`Expected ok, got ${JSON.stringify(res)}`);
  return res as Extract<T, { ok: true }>;
}

describe('golden: expansion mechanics audit fixes', () => {
  it('hotColdSynergy burns creatures on frozen lands and freezes lands with burning creatures', () => {
    const preset = deckPresets[0]!;
    const deck = ['hot-cold-08ac76c', ...preset.deck.slice(1)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 101,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['ice', 'lava', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: ['ice', 'corn', 'corn', 'corn'], deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;

    const m: typeof s = JSON.parse(JSON.stringify(s));
    const spellId = Object.keys(m.instances).find((id) => m.instances[id]!.cardId === 'hot-cold-08ac76c' && m.instances[id]!.owner === 'p1')!;
    m.instances[spellId]!.location = 'hand';
    if (!m.players.p1!.hand.includes(spellId)) m.players.p1!.hand.push(spellId);
    m.players.p1!.actions = 5;

    // Put a creature on p2's frozen land 0, and a burning creature on p1's unfrozen land 2
    const p2c = m.players.p2!.deck.find((id) => catalog.getCard(m.instances[id]!.cardId)?.type === 'creature')!;
    m.instances[p2c]!.location = 'field';
    m.instances[p2c]!.zone = 0;
    m.instances[p2c]!.slot = 'creature';
    m.players.p2!.zones[0]!.creature = p2c;
    m.players.p2!.lands[0]!.frozen = true;

    const p1c = m.players.p1!.deck.find((id) => catalog.getCard(m.instances[id]!.cardId)?.type === 'creature')!;
    m.instances[p1c]!.location = 'field';
    m.instances[p1c]!.zone = 2;
    m.instances[p1c]!.slot = 'creature';
    m.instances[p1c]!.burnTokens = 1;
    m.players.p1!.zones[2]!.creature = p1c;

    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: spellId }, deps)).state;
    expect(after.instances[p2c]!.burnTokens).toBe(1);
    expect(after.players.p1!.lands[2]!.frozen).toBe(true);
  });

  it('frostbittenTokenHeal removes ice tokens and heals 2 lives per token', () => {
    const preset = deckPresets[0]!;
    const deck = ['frostbitten-98c4682', ...preset.deck.slice(1)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 102,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['ice', 'ice', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: ['corn', 'corn', 'corn', 'corn'], deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;

    const m: typeof s = JSON.parse(JSON.stringify(s));
    const spellId = Object.keys(m.instances).find((id) => m.instances[id]!.cardId === 'frostbitten-98c4682' && m.instances[id]!.owner === 'p1')!;
    m.instances[spellId]!.location = 'hand';
    if (!m.players.p1!.hand.includes(spellId)) m.players.p1!.hand.push(spellId);
    m.players.p1!.lives = 15;
    m.players.p1!.lands[0]!.iceTokens = 2;
    m.players.p1!.lands[1]!.iceTokens = 1;
    m.players.p1!.actions = 5;

    const after = mustOk(
      applyCommand(
        m,
        {
          type: 'play_card',
          player: 'p1',
          instanceId: spellId,
          targets: [
            {
              kind: 'token_removal',
              removals: [
                { kind: 'land', playerId: 'p1', zone: 0, token: 'ice', count: 2 },
                { kind: 'land', playerId: 'p1', zone: 1, token: 'ice', count: 1 },
              ],
            },
          ],
        },
        deps,
      ),
    ).state;
    expect(after.players.p1!.lands[0]!.iceTokens).toBe(0);
    expect(after.players.p1!.lands[1]!.iceTokens).toBe(0);
    expect(after.players.p1!.lives).toBe(21);
  });

  it('frostPumpkinBuff grants +2 ATK on ice-token land', () => {
    const preset = deckPresets[0]!;
    const deck = ['khladnaya-tykva-6d49939', ...preset.deck.slice(1)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed: 103,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: ['ice', 'corn', 'corn', 'corn'], deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: ['corn', 'corn', 'corn', 'corn'], deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;

    const m: typeof s = JSON.parse(JSON.stringify(s));
    const spellId = Object.keys(m.instances).find((id) => m.instances[id]!.cardId === 'khladnaya-tykva-6d49939' && m.instances[id]!.owner === 'p1')!;
    m.instances[spellId]!.location = 'hand';
    if (!m.players.p1!.hand.includes(spellId)) m.players.p1!.hand.push(spellId);
    m.players.p1!.actions = 5;

    const cid = m.players.p1!.deck.find((id) => catalog.getCard(m.instances[id]!.cardId)?.type === 'creature')!;
    m.instances[cid]!.location = 'field';
    m.instances[cid]!.zone = 0;
    m.instances[cid]!.slot = 'creature';
    m.players.p1!.zones[0]!.creature = cid;
    m.players.p1!.lands[0]!.iceTokens = 1;
    const baseAtk = computeEff(m, deps, cid).attack;

    const after = mustOk(
      applyCommand(
        m,
        { type: 'play_card', player: 'p1', instanceId: spellId, targets: [{ kind: 'creature', instanceId: cid }] },
        deps,
      ),
    ).state;
    expect(computeEff(after, deps, cid).attack).toBeGreaterThanOrEqual(baseAtk + 2);
  });
});
