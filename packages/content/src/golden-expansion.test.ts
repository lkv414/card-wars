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

  function setupHumanBugMatch(seed: number, extraP1: string[], p1Lands: ['corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava', 'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava', 'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava', 'corn' | 'blue' | 'good' | 'ice' | 'sand' | 'swamp' | 'lava']) {
    const preset = deckPresets[0]!;
    const deck = [...extraP1, ...preset.deck.slice(extraP1.length)];
    let s = createMatch(deps, {
      mode: 'ffa',
      seed,
      players: [
        { id: 'p1', nickname: 'A', heroId: preset.heroId, lands: p1Lands, deck },
        { id: 'p2', nickname: 'B', heroId: preset.heroId, lands: ['corn', 'corn', 'corn', 'corn'], deck: preset.deck },
      ],
    }).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p1' }, deps)).state;
    s = mustOk(applyCommand(s, { type: 'keep_hand', player: 'p2' }, deps)).state;
    const m: typeof s = JSON.parse(JSON.stringify(s));
    m.players.p1!.actions = 10;
    return m;
  }

  function putInHand(m: ReturnType<typeof setupHumanBugMatch>, pid: 'p1' | 'p2', cardId: string): string {
    const p = m.players[pid]!;
    const alreadyInHand = p.hand.find((k) => m.instances[k]?.cardId === cardId);
    if (alreadyInHand) return alreadyInHand;
    const id = Object.keys(m.instances).find((k) => m.instances[k]!.cardId === cardId && m.instances[k]!.owner === pid && m.instances[k]!.location !== 'hand' && m.instances[k]!.location !== 'field')!;
    p.deck = p.deck.filter((x) => x !== id);
    p.discard = p.discard.filter((x) => x !== id);
    m.instances[id]!.location = 'hand';
    p.hand.push(id);
    return id;
  }

  function putCreature(m: ReturnType<typeof setupHumanBugMatch>, pid: 'p1' | 'p2', cardId: string, zone: number, damage = 0): string {
    const id = `test_${pid}_${zone}_${cardId}`;
    m.instances[id] = {
      id,
      cardId,
      owner: pid,
      controller: pid,
      location: 'field',
      zone,
      slot: 'creature',
      damage,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      flipped: false,
      playedTurn: 1,
    };
    m.players[pid]!.zones[zone]!.creature = id;
    return id;
  }

  it('sky-castle-05c8090 grants +3 DEF (not +2 ATK) even on odd lives', () => {
    const m = setupHumanBugMatch(201, ['sky-castle-05c8090'], ['corn', 'corn', 'corn', 'corn']);
    m.players.p1!.lives = 23; // odd
    const cId = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5
    const bId = putInHand(m, 'p1', 'sky-castle-05c8090');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: bId, zone: 0 }, deps)).state;
    const eff = computeEff(after, deps, cId);
    expect(eff.attack).toBe(1);
    expect(eff.defense).toBe(8);
  });

  it('holy-corn-cb1d49f grants +1 ATK per flipped land in play to every own creature', () => {
    const m = setupHumanBugMatch(202, ['holy-corn-cb1d49f'], ['corn', 'corn', 'corn', 'corn']);
    m.players.p1!.lands[1]!.flipped = true;
    m.players.p2!.lands[0]!.flipped = true;
    m.players.p2!.lands[2]!.flipped = true; // 3 flipped lands total
    const c1 = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5
    const c2 = putCreature(m, 'p1', 'cow-f986abe', 2); // 1/5 (no building)
    const sp = putInHand(m, 'p1', 'holy-corn-cb1d49f');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: sp }, deps)).state;
    expect(computeEff(after, deps, c1).attack).toBe(4);
    expect(computeEff(after, deps, c2).attack).toBe(4);
  });

  it('subconscious-power-84974ae grants +2 ATK per spell cast this turn (including itself)', () => {
    const m = setupHumanBugMatch(203, ['subconscious-power-84974ae', 'subconscious-power-84974ae'], ['blue', 'blue', 'corn', 'corn']);
    const c1 = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5
    const sp1 = putInHand(m, 'p1', 'subconscious-power-84974ae');
    const s1 = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: sp1, targets: [{ kind: 'creature', instanceId: c1 }] }, deps)).state;
    expect(computeEff(s1, deps, c1).attack).toBe(3); // 1 + 2

    const sp2 = putInHand(s1, 'p1', 'subconscious-power-84974ae');
    const s2 = mustOk(applyCommand(s1, { type: 'play_card', player: 'p1', instanceId: sp2, targets: [{ kind: 'creature', instanceId: c1 }] }, deps)).state;
    expect(computeEff(s2, deps, c1).attack).toBe(7); // 1 + 2 + 4
  });

  it('pie-rain-ca1d4d3 grants +2 ATK only to undamaged own creatures', () => {
    const m = setupHumanBugMatch(204, ['pie-rain-ca1d4d3'], ['good', 'good', 'corn', 'corn']);
    const healthy = putCreature(m, 'p1', 'cow-f986abe', 0, 0); // 1/5
    const damaged = putCreature(m, 'p1', 'cow-f986abe', 1, 2); // 1/5, 2 dmg
    const sp = putInHand(m, 'p1', 'pie-rain-ca1d4d3');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: sp }, deps)).state;
    expect(computeEff(after, deps, healthy).attack).toBe(3);
    expect(computeEff(after, deps, damaged).attack).toBe(1);
  });

  it('dynamite-bf36632 deals 1 damage to every opponent creature on leaving play', () => {
    const m = setupHumanBugMatch(205, ['dynamite-bf36632'], ['corn', 'corn', 'corn', 'corn']);
    m.simplifiedDiscard = true;
    const dyn = putCreature(m, 'p1', 'dynamite-bf36632', 0);
    const e0 = putCreature(m, 'p2', 'cow-f986abe', 0);
    const e3 = putCreature(m, 'p2', 'cow-f986abe', 3); // far lane
    const after = mustOk(applyCommand(m, { type: 'discard_from_field', player: 'p1', instanceId: dyn }, deps)).state;
    expect(after.instances[e0]!.damage).toBe(1);
    expect(after.instances[e3]!.damage).toBe(1);
  });

  it('corn-dog-e086a1f grants flat +1 ATK with <=3 corn lands and +0 ATK with 4 corn lands', () => {
    const m3 = setupHumanBugMatch(206, ['corn-dog-e086a1f'], ['corn', 'corn', 'corn', 'sand']);
    const d3 = putCreature(m3, 'p1', 'corn-dog-e086a1f', 0);
    expect(computeEff(m3, deps, d3).attack).toBe(1);
    expect(computeEff(m3, deps, d3).defense).toBe(15);

    const m4 = setupHumanBugMatch(207, ['corn-dog-e086a1f'], ['corn', 'corn', 'corn', 'corn']);
    const d4 = putCreature(m4, 'p1', 'corn-dog-e086a1f', 0);
    expect(computeEff(m4, deps, d4).attack).toBe(0);
    expect(computeEff(m4, deps, d4).defense).toBe(16);
  });

  it('sand-eye-bat-733effe gains permanent +1 DEF when another own creature enters play', () => {
    const m = setupHumanBugMatch(208, ['sand-eye-bat-733effe', 'cow-f986abe'], ['sand', 'sand', 'corn', 'corn']);
    const batHand = putInHand(m, 'p1', 'sand-eye-bat-733effe');
    const cowHand = putInHand(m, 'p1', 'cow-f986abe');

    const s1 = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: batHand, zone: 0 }, deps)).state;
    expect(computeEff(s1, deps, batHand).defense).toBe(10); // self-enter does NOT trigger

    const s2 = mustOk(applyCommand(s1, { type: 'play_card', player: 'p1', instanceId: cowHand, zone: 1 }, deps)).state;
    expect(computeEff(s2, deps, batHand).defense).toBe(11);
    expect(s2.instances[batHand]!.bonusDefense).toBe(1);
  });

  it('damage-ring-2b1ae98 grants +2 ATK to every own creature regardless of land type', () => {
    const m = setupHumanBugMatch(209, ['damage-ring-2b1ae98'], ['corn', 'sand', 'blue', 'swamp']);
    const c1 = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5 rainbow
    const c2 = putCreature(m, 'p1', 'corn-dog-e086a1f', 1); // corn
    const base1 = computeEff(m, deps, c1).attack;
    const base2 = computeEff(m, deps, c2).attack;
    const sp = putInHand(m, 'p1', 'damage-ring-2b1ae98');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: sp }, deps)).state;
    expect(computeEff(after, deps, c1).attack).toBe(base1 + 2);
    expect(computeEff(after, deps, c2).attack).toBe(base2 + 2);
  });

  it('dessertation-ed1ad82 grants +2 ATK on even lives and +0 on odd lives', () => {
    const m = setupHumanBugMatch(210, ['dessertation-ed1ad82'], ['corn', 'corn', 'corn', 'corn']);
    const cId = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5
    const bId = putInHand(m, 'p1', 'dessertation-ed1ad82');
    m.players.p1!.lives = 24;
    const evenState = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: bId, zone: 0 }, deps)).state;
    expect(computeEff(evenState, deps, cId).attack).toBe(3);

    const oddState: typeof evenState = JSON.parse(JSON.stringify(evenState));
    oddState.players.p1!.lives = 23;
    expect(computeEff(oddState, deps, cId).attack).toBe(1);
  });

  it('krov-vampira-7ce3e8f grants +2 ATK only to damaged own creatures', () => {
    const m = setupHumanBugMatch(211, ['krov-vampira-7ce3e8f'], ['corn', 'corn', 'corn', 'corn']);
    const healthy = putCreature(m, 'p1', 'cow-f986abe', 0, 0);
    const damaged = putCreature(m, 'p1', 'cow-f986abe', 1, 2);
    const sp = putInHand(m, 'p1', 'krov-vampira-7ce3e8f');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: sp }, deps)).state;
    expect(computeEff(after, deps, healthy).attack).toBe(1);
    expect(computeEff(after, deps, damaged).attack).toBe(3);
  });

  it('temple-of-the-damned-07d1113 gives -2 ATK to opposing creature in lane (not +3 to own)', () => {
    const m = setupHumanBugMatch(212, ['temple-of-the-damned-07d1113'], ['swamp', 'corn', 'corn', 'corn']);
    const own = putCreature(m, 'p1', 'cow-f986abe', 0); // 1/5
    const opp = putCreature(m, 'p2', 'rock-drifter-46312d6', 3); // 2/8 facing zone 0
    const bId = putInHand(m, 'p1', 'temple-of-the-damned-07d1113');
    const after = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: bId, zone: 0 }, deps)).state;
    expect(computeEff(after, deps, own).attack).toBe(1);
    expect(computeEff(after, deps, opp).attack).toBe(0);
  });

  it('mudana-oppressor-d23663c grants +2 ATK per player with <= 1 hand card', () => {
    const m = setupHumanBugMatch(213, ['mudana-oppressor-d23663c'], ['swamp', 'corn', 'corn', 'corn']);
    const id = putCreature(m, 'p1', 'mudana-oppressor-d23663c', 0); // base 2/2
    m.players.p1!.hand = [];
    m.players.p2!.hand = m.players.p2!.hand.slice(0, 1);
    expect(computeEff(m, deps, id).attack).toBe(6); // 2 + 2*2

    m.players.p2!.hand = [...m.players.p2!.hand, m.players.p2!.deck[0]!];
    expect(computeEff(m, deps, id).attack).toBe(4); // 2 + 1*2
  });

  it('peschanyy-vampir-db7bfcd returns self to hand, deals 2 to all enemy creatures, and heals for damage dealt', () => {
    const m = setupHumanBugMatch(214, ['peschanyy-vampir-db7bfcd'], ['sand', 'corn', 'corn', 'corn']);
    const vId = putCreature(m, 'p1', 'peschanyy-vampir-db7bfcd', 0);
    const e1 = putCreature(m, 'p2', 'cow-f986abe', 0);
    const e2 = putCreature(m, 'p2', 'cow-f986abe', 2);
    m.players.p1!.lives = 15;
    m.activePlayer = 'p2';
    m.activePlayers = ['p2'];
    m.round = 2;
    m.turn = 2;

    // Pass p2 turn so p1's start_of_turn triggers optional sand_vampire_bounce_drain.
    let s = mustOk(applyCommand(m, { type: 'go_battle', player: 'p2' }, deps)).state;
    expect(s.pending?.player).toBe('p1');
    s = mustOk(applyCommand(s, { type: 'resolve_choice', player: 'p1', answer: { proceed: true } }, deps)).state;
    expect(s.players.p1!.hand).toContain(vId);
    expect(s.instances[e1]!.damage).toBe(2);
    expect(s.instances[e2]!.damage).toBe(2);
    // 15 - 2 (p2's two 1/5 cows attacking empty lanes on round 2) + 4 (vampire drain) = 17
    expect(s.players.p1!.lives).toBe(17);
  });

  it('dapper-armadillo-87ab3cd heals 3 and draws 1 only when target still has damage > 0', () => {
    const m = setupHumanBugMatch(215, ['dapper-armadillo-87ab3cd'], ['good', 'corn', 'corn', 'corn']);
    const light = putCreature(m, 'p1', 'cow-f986abe', 0, 2); // 2 dmg -> 0 after heal (no draw)
    const arm1 = putInHand(m, 'p1', 'dapper-armadillo-87ab3cd');
    const handBefore1 = m.players.p1!.hand.length;
    let s1 = mustOk(applyCommand(m, { type: 'play_card', player: 'p1', instanceId: arm1, zone: 1 }, deps)).state;
    if (s1.pending) {
      s1 = mustOk(applyCommand(s1, { type: 'resolve_choice', player: 'p1', answer: { proceed: true, targets: [{ kind: 'creature', instanceId: light }] } }, deps)).state;
    }
    if (s1.pending) {
      s1 = mustOk(applyCommand(s1, { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: light }] } }, deps)).state;
    }
    expect(s1.instances[light]!.damage).toBe(0);
    expect(s1.players.p1!.hand.length).toBe(handBefore1 - 1);

    const m2 = setupHumanBugMatch(216, ['dapper-armadillo-87ab3cd'], ['good', 'corn', 'corn', 'corn']);
    const heavy = putCreature(m2, 'p1', 'cow-f986abe', 0, 4); // 4 dmg -> 1 after heal (draw 1!)
    const arm2 = putInHand(m2, 'p1', 'dapper-armadillo-87ab3cd');
    const handBefore2 = m2.players.p1!.hand.length;
    let s2 = mustOk(applyCommand(m2, { type: 'play_card', player: 'p1', instanceId: arm2, zone: 1 }, deps)).state;
    if (s2.pending) {
      s2 = mustOk(applyCommand(s2, { type: 'resolve_choice', player: 'p1', answer: { proceed: true, targets: [{ kind: 'creature', instanceId: heavy }] } }, deps)).state;
    }
    if (s2.pending) {
      s2 = mustOk(applyCommand(s2, { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'creature', instanceId: heavy }] } }, deps)).state;
    }
    expect(s2.instances[heavy]!.damage).toBe(1);
    expect(s2.players.p1!.hand.length).toBe(handBefore2);
  });

  it('bounce-house-742c381 preserves defense=8 in catalog and is destroyed after absorbing 8 damage', () => {
    expect(catalog.getCard('bounce-house-742c381')?.defense).toBe(8);

    const m = setupHumanBugMatch(217, ['bounce-house-742c381', 'giant-red-salamander-cb355ff', 'giant-red-salamander-cb355ff'], ['sand', 'sand', 'lava', 'lava']);
    const bhId = putInHand(m, 'p1', 'bounce-house-742c381');
    const bhInst = m.instances[bhId]!;
    bhInst.location = 'field';
    bhInst.zone = 0;
    bhInst.slot = 'building';
    m.players.p1!.hand = m.players.p1!.hand.filter((id) => id !== bhId);
    m.players.p1!.zones[0]!.building = bhId;

    // Two 4-ATK p2 attackers hit empty lanes -> redirected to p1's Bounce House (4 + 4 = 8 >= 8 -> destroyed).
    putCreature(m, 'p2', 'giant-red-salamander-cb355ff', 0);
    putCreature(m, 'p2', 'giant-red-salamander-cb355ff', 1);
    m.activePlayer = 'p2';
    m.activePlayers = ['p2'];
    m.round = 2;
    m.turn = 2;
    const livesBefore = m.players.p1!.lives;

    const after = mustOk(applyCommand(m, { type: 'go_battle', player: 'p2' }, deps)).state;
    expect(after.players.p1!.lives).toBe(livesBefore);
    expect(after.players.p1!.zones[0]!.building).toBeNull();
    expect(after.players.p1!.discard).toContain(bhId);
  });
});
