import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  canPlayerMulligan,
  createMatch,
  type Command,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
type MatchEvent = Extract<ReturnType<typeof applyCommand>, { ok: true }>['events'][number];
import { viewFor } from '@card-wars/application';
import { catalog, deckPresets } from '@card-wars/content';
import { CONFIG as config } from '@card-wars/protocol';

const deps = { config, catalog };

const P1 = 'p1';
const P2 = 'p2';
const P3 = 'p3';
const DEFAULT_HERO = 'billy-eebb206';

function pickCard(id: string) {
  const c = catalog.getCard(id);
  if (!c) throw new Error(`Missing catalog card: ${id}`);
  return c;
}

function makeFillerDeck(): string[] {
  return [...deckPresets[0]!.deck];
}

function mustOk(res: ReturnType<typeof applyCommand>): MatchState {
  if (!res.ok) throw new Error(`Command rejected: ${res.rejected.code} ${res.rejected.message}`);
  return res.state;
}

function applyWithEvents(state: MatchState, cmd: Command): { state: MatchState; events: MatchEvent[] } {
  const res = applyCommand(state, cmd, deps);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.rejected.code} ${res.rejected.message}`);
  return { state: res.state, events: res.events };
}

function makeFfaMatch(
  playerCount: 2 | 3 = 2,
  opts: {
    instantStart?: boolean;
    manualFreeDraw?: boolean;
    heroes?: Record<string, string>;
    lands?: Record<string, LandType[]>;
  } = {},
): MatchState {
  const ids = playerCount === 3 ? [P1, P2, P3] : [P1, P2];
  const players = ids.map((id) => ({
    id,
    nickname: id.toUpperCase(),
    heroId: opts.heroes?.[id] ?? DEFAULT_HERO,
    deck: makeFillerDeck(),
    lands: opts.lands?.[id] ?? ['corn', 'blue', 'good', 'swamp'],
  }));
  const { state } = createMatch(deps, {
    players,
    seed: 12345,
    mode: 'ffa',
    instantStart: opts.instantStart ?? false,
    manualFreeDraw: opts.manualFreeDraw ?? false,
  });
  let s = state;
  if (!opts.instantStart) {
    for (const id of ids) {
      s = mustOk(applyCommand(s, { type: 'keep_hand', player: id }, deps));
    }
  }
  return s;
}

function cloneState(state: MatchState): MatchState {
  return structuredClone(state);
}

function putInHand(state: MatchState, pid: string, cardId: string, instanceId: string): MatchState {
  const next = cloneState(state);
  next.instances[instanceId] = {
    id: instanceId,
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
    playedTurn: null,
    enteredThisTurn: false,
  };
  next.players[pid]!.hand.push(instanceId);
  return next;
}

function putInDiscard(state: MatchState, pid: string, cardId: string, instanceId: string): MatchState {
  const next = cloneState(state);
  next.instances[instanceId] = {
    id: instanceId,
    cardId,
    owner: pid,
    controller: pid,
    location: 'discard',
    zone: null,
    slot: null,
    damage: 0,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    flipped: false,
    playedTurn: null,
    enteredThisTurn: false,
  };
  next.players[pid]!.discard.push(instanceId);
  return next;
}

function putOnField(
  state: MatchState,
  pid: string,
  zone: number,
  cardId: string,
  instanceId: string,
  slot: 'creature' | 'building' = 'creature',
): MatchState {
  const next = cloneState(state);
  next.instances[instanceId] = {
    id: instanceId,
    cardId,
    owner: pid,
    controller: pid,
    location: 'field',
    zone,
    slot,
    damage: 0,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    flipped: false,
    playedTurn: 1,
    enteredThisTurn: false,
  };
  const z = next.players[pid]!.zones[zone]!;
  if (slot === 'creature') {
    z.creature = instanceId;
    z.creatures = [instanceId];
  } else {
    z.building = instanceId;
    z.buildings = [instanceId];
  }
  return next;
}

function assertZoneInvariants(state: MatchState): void {
  const seenCreatures = new Set<string>();
  const seenBuildings = new Set<string>();
  for (const pid of state.order) {
    const p = state.players[pid]!;
    p.zones.forEach((zone, zIdx) => {
      const creatures = zone.creatures ?? (zone.creature ? [zone.creature] : []);
      expect(zone.creature ?? null).toBe(creatures[0] ?? null);
      const localC = new Set<string>();
      for (const id of creatures) {
        expect(localC.has(id)).toBe(false);
        localC.add(id);
        expect(seenCreatures.has(id)).toBe(false);
        seenCreatures.add(id);
        const inst = state.instances[id]!;
        expect(inst.location).toBe('field');
        expect(inst.controller).toBe(pid);
        expect(inst.zone).toBe(zIdx);
        expect(inst.slot).toBe('creature');
      }

      const buildings = zone.buildings ?? (zone.building ? [zone.building] : []);
      expect(zone.building ?? null).toBe(buildings[0] ?? null);
      const localB = new Set<string>();
      for (const id of buildings) {
        expect(localB.has(id)).toBe(false);
        localB.add(id);
        expect(seenBuildings.has(id)).toBe(false);
        seenBuildings.add(id);
        const inst = state.instances[id]!;
        expect(inst.location).toBe('field');
        expect(inst.controller).toBe(pid);
        expect(inst.zone).toBe(zIdx);
        expect(inst.slot).toBe('building');
      }
    });
  }
}

describe('Issue #1 audit fixes (real catalog)', () => {
  it('Teleport moves a creature with zero ghost copy in zone.creatures and attacks only once', () => {
    let s = makeFfaMatch(2);
    const creatureCard = 'cool-dog-acc282e';
    pickCard(creatureCard);
    pickCard('teleport-cf2091e');

    s = putOnField(s, P1, 0, creatureCard, 'inst-c1', 'creature');
    s = putInHand(s, P1, 'teleport-cf2091e', 'inst-tp');
    s.players[P1]!.actions = 2;
    s.round = 2;
    s.turn = 3;

    const moved = applyWithEvents(s, {
      type: 'play_card',
      player: P1,
      instanceId: 'inst-tp',
      targets: [
        { kind: 'creature', instanceId: 'inst-c1' },
        { kind: 'landscape', player: P1, zone: 2 },
      ],
    });
    s = moved.state;
    assertZoneInvariants(s);
    expect(s.players[P1]!.zones[0]!.creature).toBeNull();
    expect(s.players[P1]!.zones[0]!.creatures ?? []).toEqual([]);
    expect(s.players[P1]!.zones[2]!.creature).toBe('inst-c1');
    expect(s.players[P1]!.zones[2]!.creatures).toEqual(['inst-c1']);

    const livesBefore = s.players[P2]!.lives;
    const atk = pickCard(creatureCard).attack ?? 0;
    const battled = applyWithEvents(s, { type: 'go_battle', player: P1 });
    expect(battled.state.players[P2]!.lives).toBe(livesBefore - atk);
    assertZoneInvariants(battled.state);
  });

  it('mid-game mulligan is allowed on round 2+ before draw_free and keeps hand size', () => {
    let s = makeFfaMatch(2, { instantStart: true, manualFreeDraw: true });
    s = mustOk(applyCommand(s, { type: 'draw_free', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'draw_free', player: P2 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));

    expect(s.round).toBe(2);
    expect(s.activePlayer).toBe(P1);
    const handBefore = s.players[P1]!.hand.length;
    expect(canPlayerMulligan(s, config, P1)).toBe(true);
    expect(viewFor(deps, s, P1).players[P1]!.canMulligan).toBe(true);

    s = mustOk(applyCommand(s, { type: 'mulligan', player: P1 }, deps));
    expect(s.players[P1]!.hand.length).toBe(handBefore);
    expect(s.players[P1]!.mulligansUsed).toBe(1);
    expect(canPlayerMulligan(s, config, P1)).toBe(false);

    s = mustOk(applyCommand(s, { type: 'draw_free', player: P1 }, deps));
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    expect(canPlayerMulligan(s, config, P2)).toBe(true);
    s = mustOk(applyCommand(s, { type: 'draw_free', player: P2 }, deps));
    expect(canPlayerMulligan(s, config, P2)).toBe(false);
  });

  it('Fly Swatter lets opponent choose which cost-0 card to discard when >1, auto-discards when 1, reveals when 0', () => {
    const cost0Card = 'teleport-cf2091e';
    const cost1Card = 'cool-dog-acc282e';
    expect(pickCard(cost0Card).cost).toBe(0);

    // Case 1: 2 cost-0 cards -> prompt choice
    let s1 = makeFfaMatch(2);
    s1 = putOnField(s1, P1, 0, 'fly-swatter-b07169f', 'fs-1', 'creature');
    s1.round = 2;
    s1.turn = 3;
    s1.players[P2]!.hand = [];
    s1 = putInHand(s1, P2, cost0Card, 'p2-z0-a');
    s1 = putInHand(s1, P2, cost0Card, 'p2-z0-b');
    s1 = mustOk(applyCommand(s1, { type: 'floop', player: P1, instanceId: 'fs-1' }, deps));
    expect(s1.pending).not.toBeNull();
    expect(s1.pending!.player).toBe(P2);
    expect(s1.pending!.current.syntheticAbility?.targets?.[0]?.kind).toBe('own_hand_card');

    s1 = mustOk(
      applyCommand(
        s1,
        { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: 'p2-z0-b' }] } },
        deps,
      ),
    );
    expect(s1.players[P2]!.hand).toEqual(['p2-z0-a']);
    expect(s1.players[P2]!.discard).toContain('p2-z0-b');

    // Case 2: 1 cost-0 card -> auto-discards without pending
    let s2 = makeFfaMatch(2);
    s2 = putOnField(s2, P1, 0, 'fly-swatter-b07169f', 'fs-2', 'creature');
    s2.round = 2;
    s2.turn = 3;
    s2.players[P2]!.hand = [];
    s2 = putInHand(s2, P2, cost0Card, 'p2-only0');
    s2 = putInHand(s2, P2, cost1Card, 'p2-c1');
    s2 = mustOk(applyCommand(s2, { type: 'floop', player: P1, instanceId: 'fs-2' }, deps));
    expect(s2.pending).toBeNull();
    expect(s2.players[P2]!.discard).toContain('p2-only0');
    expect(s2.players[P2]!.hand).toEqual(['p2-c1']);

    // Case 3: 0 cost-0 cards -> emits hand_revealed
    let s3 = makeFfaMatch(2);
    s3 = putOnField(s3, P1, 0, 'fly-swatter-b07169f', 'fs-3', 'creature');
    s3.round = 2;
    s3.turn = 3;
    s3.players[P2]!.hand = [];
    s3 = putInHand(s3, P2, cost1Card, 'p2-only1');
    const res3 = applyWithEvents(s3, { type: 'floop', player: P1, instanceId: 'fs-3' });
    expect(res3.state.pending).toBeNull();
    expect(res3.events.some((e) => e.type === 'hand_revealed' && e.player === P2)).toBe(true);
  });

  it('single-opponent cards hit only the chosen opponent in 3-player FFA', () => {
    // 1. Sand Witch
    let sw = makeFfaMatch(3, { lands: { [P1]: ['sand', 'sand', 'good', 'corn'] } });
    sw = putInHand(sw, P1, 'sand-witch-ecdf058', 'sw-1');
    sw = mustOk(applyCommand(sw, { type: 'play_card', player: P1, instanceId: 'sw-1', zone: 0 }, deps));
    expect(sw.pending).not.toBeNull();
    sw = mustOk(
      applyCommand(
        sw,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } },
        deps,
      ),
    );
    expect(sw.players[P2]!.lives).toBe(config.startingLives - 1);
    expect(sw.players[P3]!.lives).toBe(config.startingLives);

    // 2. Corntaur
    let ct = makeFfaMatch(3, { lands: { [P1]: ['corn', 'corn', 'good', 'blue'] } });
    ct = putInHand(ct, P1, 'corntaur-d0f85fb', 'ct-1');
    ct = mustOk(applyCommand(ct, { type: 'play_card', player: P1, instanceId: 'ct-1', zone: 0 }, deps));
    expect(ct.pending).not.toBeNull();
    ct = mustOk(
      applyCommand(
        ct,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P3 }] } },
        deps,
      ),
    );
    expect(ct.players[P2]!.lives).toBe(config.startingLives);
    expect(ct.players[P3]!.lives).toBe(config.startingLives - 2);

    // 3. Strong Lumberjack
    let sl = makeFfaMatch(3, { lands: { [P1]: ['corn', 'corn', 'good', 'blue'] } });
    sl = putOnField(sl, P1, 1, 'cave-of-solitude-6f0a699', 'b1', 'building');
    sl = putInHand(sl, P1, 'strong-lumberjack-6a292b7', 'sl-1');
    sl = mustOk(applyCommand(sl, { type: 'play_card', player: P1, instanceId: 'sl-1', zone: 0 }, deps));
    expect(sl.pending).not.toBeNull();
    sl = mustOk(
      applyCommand(
        sl,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } },
        deps,
      ),
    );
    expect(sl.players[P2]!.lives).toBe(config.startingLives - 1);
    expect(sl.players[P3]!.lives).toBe(config.startingLives);

    // 4. Ice Touch freezes ONLY the chosen opponent's lands
    let itMatch = makeFfaMatch(3, { lands: { [P1]: ['ice', 'ice', 'blue', 'corn'] } });
    itMatch = putInHand(itMatch, P1, 'ice-touch-f355487', 'it-1');
    itMatch = mustOk(
      applyCommand(
        itMatch,
        {
          type: 'play_card',
          player: P1,
          instanceId: 'it-1',
          targets: [{ kind: 'player', playerId: P2 }],
        },
        deps,
      ),
    );
    expect(itMatch.players[P2]!.lands.every((l) => l.frozen)).toBe(true);
    expect(itMatch.players[P3]!.lands.every((l) => !l.frozen)).toBe(true);

    // 5. Beach Ball passing prompts opponent_player in 3p FFA
    let bb = makeFfaMatch(3);
    bb = putInHand(bb, P1, 'beach-ball-a1d5468', 'bb-1');
    bb = mustOk(
      applyCommand(
        bb,
        {
          type: 'play_card',
          player: P1,
          instanceId: 'bb-1',
          targets: [{ kind: 'option', option: 'pass' }],
        },
        deps,
      ),
    );
    expect(bb.pending).not.toBeNull();
    expect(bb.pending!.current.syntheticAbility?.targets?.[0]?.kind).toBe('opponent_player');
    bb = mustOk(
      applyCommand(
        bb,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P3 }] } },
        deps,
      ),
    );
    expect(bb.players[P3]!.hand).toContain('bb-1');
    expect(bb.players[P2]!.hand).not.toContain('bb-1');

    // 6. James Baxter prompts only the chosen opponent
    let jb = makeFfaMatch(3, { heroes: { [P1]: 'james-baxter-81427ad' } });
    jb.round = 2;
    jb.turn = 3;
    jb = mustOk(
      applyCommand(
        jb,
        { type: 'hero_ability', player: P1, targets: [{ kind: 'player', playerId: P3 }] },
        deps,
      ),
    );
    expect(jb.pending).not.toBeNull();
    expect(jb.pending!.player).toBe(P3);
    jb = mustOk(applyCommand(jb, { type: 'resolve_choice', player: P3, answer: { proceed: false } }, deps));
    expect(jb.pending).toBeNull();

    // 7. Unicycle Farmer on_leave_play prompts opponent_player
    let uf = makeFfaMatch(3, { lands: { [P1]: ['corn', 'corn', 'blue', 'good'] } });
    uf = putOnField(uf, P1, 0, 'unicycle-farmer-506a831', 'uf-1', 'creature');
    uf.players[P2]!.hand = [];
    uf.players[P3]!.hand = [];
    uf = putInHand(uf, P2, 'teleport-cf2091e', 'h2-1');
    uf = putInHand(uf, P2, 'teleport-cf2091e', 'h2-2');
    uf = putInHand(uf, P3, 'teleport-cf2091e', 'h3-1');
    uf.simplifiedDiscard = true;
    uf = mustOk(applyCommand(uf, { type: 'discard_from_field', player: P1, instanceId: 'uf-1' }, deps));
    expect(uf.pending).not.toBeNull();
    uf = mustOk(
      applyCommand(
        uf,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P2 }] } },
        deps,
      ),
    );
    expect(uf.players[P2]!.lives).toBe(config.startingLives - 2);
    expect(uf.players[P3]!.lives).toBe(config.startingLives);
  });

  it('awesome-non-human-spider skips prompting when discard < 5 and prompts when >= 5', () => {
    let sLow = makeFfaMatch(3);
    sLow = putOnField(sLow, P1, 0, 'awesome-non-human-spider-dc5d0c7', 'sp-1', 'creature');
    sLow = mustOk(applyCommand(sLow, { type: 'go_battle', player: P1 }, deps));
    sLow = mustOk(applyCommand(sLow, { type: 'go_battle', player: P2 }, deps));
    sLow = mustOk(applyCommand(sLow, { type: 'go_battle', player: P3 }, deps));
    expect(sLow.activePlayer).toBe(P1);
    expect(sLow.pending).toBeNull();

    let sHigh = makeFfaMatch(3);
    sHigh = putOnField(sHigh, P1, 0, 'awesome-non-human-spider-dc5d0c7', 'sp-2', 'creature');
    for (let i = 0; i < 5; i++) {
      sHigh = putInDiscard(sHigh, P1, 'teleport-cf2091e', `disc-${i}`);
    }
    sHigh = mustOk(applyCommand(sHigh, { type: 'go_battle', player: P1 }, deps));
    sHigh = mustOk(applyCommand(sHigh, { type: 'go_battle', player: P2 }, deps));
    sHigh = mustOk(applyCommand(sHigh, { type: 'go_battle', player: P3 }, deps));
    expect(sHigh.activePlayer).toBe(P1);
    expect(sHigh.pending).not.toBeNull();
    sHigh = mustOk(
      applyCommand(
        sHigh,
        { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'player', playerId: P3 }] } },
        deps,
      ),
    );
    expect(sHigh.players[P3]!.lives).toBe(config.startingLives - 1);
    expect(sHigh.players[P2]!.lives).toBe(config.startingLives);
  });

  it('Necromantus triggers on_enters_play and returns a creature from each player discard', () => {
    const ab = pickCard('necromantus-c1631c6').abilities?.[0];
    expect(ab?.kind).toBe('passive');
    expect(ab?.trigger).toBe('on_enters_play');

    let s = makeFfaMatch(2);
    s = putInDiscard(s, P1, 'cool-dog-acc282e', 'd1-c');
    s = putInDiscard(s, P2, 'sand-witch-ecdf058', 'd2-c');
    s = putInHand(s, P1, 'necromantus-c1631c6', 'necro-1');
    s = mustOk(applyCommand(s, { type: 'play_card', player: P1, instanceId: 'necro-1', zone: 3 }, deps));
    expect(s.players[P1]!.hand).toContain('d1-c');
    expect(s.players[P2]!.hand).toContain('d2-c');
  });

  it('Cave of Solitude does not flip, sets protected in viewFor, protects Cool Dog, and keeps adjacent creatures protected from attacks', () => {
    let s = makeFfaMatch(2);
    s = putOnField(s, P1, 1, 'cool-dog-acc282e', 'cd-1', 'creature');
    s = putOnField(s, P1, 0, 'sand-witch-ecdf058', 'adj-1', 'creature');
    s = putOnField(s, P1, 1, 'cave-of-solitude-6f0a699', 'cave-1', 'building');
    s = putInHand(s, P1, 'teleport-cf2091e', 'cost-card');
    s = putOnField(s, P2, 2, 'corntaur-d0f85fb', 'opp-facing-cd', 'creature');
    s = putOnField(s, P2, 3, 'corntaur-d0f85fb', 'opp-facing-adj', 'creature');
    s.round = 2;
    s.turn = 3;

    s = mustOk(
      applyCommand(
        s,
        {
          type: 'floop',
          player: P1,
          instanceId: 'cave-1',
          targets: [{ kind: 'card', instanceId: 'cost-card' }],
        },
        deps,
      ),
    );
    expect(s.instances['cave-1']!.flipped).toBe(false);
    expect(s.protections.some((pr) => pr.instanceId === 'cd-1')).toBe(true);
    expect(viewFor(deps, s, P2).players[P1]!.zones[1]!.creature?.protected).toBe(true);

    // P1 goes to battle (Cool Dog attacks P2's Corntaur and takes retaliation)
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P1 }, deps));
    const cdDmgBeforeP2 = s.instances['cd-1']!.damage;
    const adjDmgBeforeP2 = s.instances['adj-1']!.damage;
    const p1LivesBeforeP2 = s.players[P1]!.lives;

    // P2 tries to attack both Cool Dog (protected by Cave) and adjacent creature (protected by Cool Dog)
    s = mustOk(applyCommand(s, { type: 'go_battle', player: P2 }, deps));
    expect(s.instances['cd-1']!.damage).toBe(cdDmgBeforeP2);
    expect(s.instances['adj-1']!.damage).toBe(adjDmgBeforeP2);
    // Attack against protected Cool Dog goes to hero (2 dmg from Corntaur); adjacent lane is blocked by Cool Dog passive
    expect(s.players[P1]!.lives).toBe(p1LivesBeforeP2 - (pickCard('corntaur-d0f85fb').attack ?? 0));
  });

  it('stat_buff (this_turn) does not emit bogus bonus_changed (+0/+0) and respects noFlip', () => {
    let s = makeFfaMatch(2);
    s = putOnField(s, P1, 0, 'cool-dog-acc282e', 'c-buff', 'creature');
    s = putOnField(s, P1, 0, 'lighthouse-3731207', 'lh-1', 'building');
    for (let i = 0; i < 5; i++) {
      s = putInDiscard(s, P1, 'teleport-cf2091e', `lh-d-${i}`);
    }
    s.round = 2;
    s.turn = 3;
    s.players[P1]!.actions = 2;
    const res = applyWithEvents(s, {
      type: 'floop',
      player: P1,
      instanceId: 'lh-1',
      targets: [{ kind: 'creature', instanceId: 'c-buff' }],
    });
    expect(res.events.some((e) => e.type === 'bonus_changed')).toBe(false);
    expect(res.state.instances['lh-1']!.flipped).toBe(false);

    const caveAb = pickCard('cave-of-solitude-6f0a699').abilities?.[0];
    expect(caveAb?.noFlip).toBe(true);
    expect(caveAb?.oncePerTurn).toBe(true);
    const pdAb = pickCard('plains-drifter-6cc2abb').abilities?.[0];
    expect(pdAb?.noFlip).toBe(true);
    expect(pdAb?.oncePerTurn).toBe(true);
  });

  it('Bloody Bathtub lets opponent choose discard (2+) or take 5 damage', () => {
    const cost2 = 'cool-dog-acc282e';
    const cost0 = 'teleport-cf2091e';
    expect(pickCard(cost2).cost).toBe(2);

    // Case A: opponent declines discard -> takes 5 damage
    let s1 = makeFfaMatch(2, { lands: { [P1]: ['swamp', 'swamp', 'blue', 'corn'] } });
    s1 = putInHand(s1, P1, 'bloody-bathtub-6190dd9', 'bb-a');
    s1.players[P2]!.hand = [];
    s1 = putInHand(s1, P2, cost2, 'p2-c2-a');
    s1 = putInHand(s1, P2, cost2, 'p2-c2-b');
    s1 = putInHand(s1, P2, cost0, 'p2-c0');
    const p2Lives = s1.players[P2]!.lives;
    s1 = mustOk(
      applyCommand(s1, { type: 'play_card', player: P1, instanceId: 'bb-a', targets: [{ kind: 'player', playerId: P2 }] }, deps),
    );
    expect(s1.pending?.player).toBe(P2);
    expect(s1.pending?.current.syntheticAbility?.targets?.[0]?.kind).toBe('choose_option');
    s1 = mustOk(
      applyCommand(s1, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'option', option: 'take_damage' }] } }, deps),
    );
    expect(s1.pending).toBeNull();
    expect(s1.players[P2]!.lives).toBe(p2Lives - 5);
    expect(s1.players[P2]!.hand.length).toBe(3);

    // Case B: opponent chooses discard -> picks specific 2+ card
    let s2 = makeFfaMatch(2, { lands: { [P1]: ['swamp', 'swamp', 'blue', 'corn'] } });
    s2 = putInHand(s2, P1, 'bloody-bathtub-6190dd9', 'bb-b');
    s2.players[P2]!.hand = [];
    s2 = putInHand(s2, P2, cost2, 'p2-keep');
    s2 = putInHand(s2, P2, cost2, 'p2-drop');
    s2 = putInHand(s2, P2, cost0, 'p2-low');
    s2 = mustOk(
      applyCommand(s2, { type: 'play_card', player: P1, instanceId: 'bb-b', targets: [{ kind: 'player', playerId: P2 }] }, deps),
    );
    s2 = mustOk(
      applyCommand(s2, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'option', option: 'discard' }] } }, deps),
    );
    expect(s2.pending?.player).toBe(P2);
    expect(s2.pending?.current.syntheticAbility?.targets?.[0]?.kind).toBe('own_hand_card');
    expect(s2.pending?.current.syntheticAbility?.targets?.[0]?.filter?.minCost).toBe(2);
    s2 = mustOk(
      applyCommand(s2, { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: 'p2-drop' }] } }, deps),
    );
    expect(s2.pending).toBeNull();
    expect(s2.players[P2]!.discard).toContain('p2-drop');
    expect(s2.players[P2]!.hand).toContain('p2-keep');
    expect(s2.players[P2]!.hand).toContain('p2-low');
  });

  it('Witch Slap prompts opponent to choose discarded cards when hand > 5 and deals exact damage', () => {
    let s = makeFfaMatch(2);
    s = putInHand(s, P1, 'witch-slap-15e0096', 'ws-1');
    s.players[P2]!.hand = [];
    for (let i = 0; i < 6; i++) {
      s = putInHand(s, P2, 'teleport-cf2091e', `p2-h-${i}`);
    }
    const p2Lives = s.players[P2]!.lives;
    s = mustOk(
      applyCommand(s, { type: 'play_card', player: P1, instanceId: 'ws-1', targets: [{ kind: 'player', playerId: P2 }] }, deps),
    );
    // Must prompt P2 for 5 picks (hand has 6 > 5)
    for (let step = 0; step < 5; step++) {
      expect(s.pending?.player).toBe(P2);
      expect(s.pending?.current.syntheticAbility?.targets?.[0]?.kind).toBe('own_hand_card');
      s = mustOk(
        applyCommand(
          s,
          { type: 'resolve_choice', player: P2, answer: { targets: [{ kind: 'card', instanceId: `p2-h-${step}` }] } },
          deps,
        ),
      );
    }
    expect(s.pending).toBeNull();
    expect(s.players[P2]!.hand).toEqual(['p2-h-5']);
    expect(s.players[P2]!.lives).toBe(p2Lives - 5);
  });

  it('audit Round-1 noFlip active cards and Pyromancer/Wandering Infinity fixes', () => {
    const ids = [
      'bald-squatter-4cf7511', 'blacksmith-7fbf96a', 'dragon-foot-0a74539', 'flame-wheel-086348e',
      'geocroc-e5df0ff', 'patchwork-puppy-6061d5b', 'pink-undine-5633017', 'pyosik-eae1c71',
      'pyromancer-3e11d49', 'shakedown-jerk-8b07c52', 'snowball-thrower-1336be3', 'swole-eye-4a5fa62',
      'trash-bonfire-6db6c37', 'wandering-infinity-8b1d506',
    ];
    for (const id of ids) {
      const ab = pickCard(id).abilities?.find((a) => a.kind === 'active');
      expect(ab?.noFlip, `${id} should have noFlip: true`).toBe(true);
    }
    const pyro = pickCard('pyromancer-3e11d49');
    expect(pyro.abilities?.[0]?.text).toContain('2 урона');
    expect(pyro.abilities?.[1]?.text).toContain('2 урона');

    const wi = pickCard('wandering-infinity-8b1d506');
    expect(wi.abilities?.[0]?.targets?.[0]?.kind).toBe('lane_creature');
    expect(wi.abilities?.[0]?.targets?.[0]?.filter?.excludeSelf).toBe(true);
  });

  it('records eliminationOrder chronologically in 3-player FFA for final rankings', () => {
    let s = makeFfaMatch(3);
    s = mustOk(applyCommand(s, { type: 'surrender', player: P3 }, deps));
    expect(s.status).toBe('running');
    expect(s.eliminationOrder).toEqual([P3]);
    expect(viewFor(deps, s, P3).players[P3]!.eliminated).toBe(true);

    s = mustOk(applyCommand(s, { type: 'surrender', player: P1 }, deps));
    expect(s.status).toBe('finished');
    expect(s.winners).toEqual([P2]);
    expect(s.eliminationOrder).toEqual([P3, P1]);
    expect(viewFor(deps, s, P1).eliminationOrder).toEqual([P3, P1]);
  });
});
