import { describe, expect, it } from 'vitest';
import type { PlayerView } from '@card-wars/protocol';
import {
  CARD_H,
  CARD_W,
  HALF_H,
  HALF_W,
  LAND_GAP,
  LAND_H,
  LAND_W,
  ROW_LEN,
  ROW_Z,
  ZONE_COUNT,
  boardTransform,
  buildingSlotOffset,
  deckLocalFor,
  discardLocalFor,
  heroLocalFor,
  livesLocalFor,
  localToWorld,
  overMyDiscard,
  overMyDiscardRay,
  picnicPropOffsetsFor,
  playerAccessoriesTransform,
  playerSeatPose,
  playmatSizeFor,
  slotLocalZ,
  worldOfCompanion,
  worldOfDeck,
  worldOfDiscard,
  worldOfHero,
  worldOfInstance,
  worldOfSlot,
  worldToLocal,
  zoneFromWorld,
  zoneWorldTransform,
  zoneX,
} from './layout';

function makeMockView(players: string[], me: string = players[0]!): PlayerView {
  return {
    gameId: 'test-game',
    status: 'running',
    round: 1,
    turn: 1,
    activePlayer: me,
    activePlayers: [me],
    priorityPlayer: me,
    phase: 'main',
    mode: 'ffa',
    order: players,
    me,
    players: Object.fromEntries(
      players.map((pid) => [
        pid,
        {
          id: pid,
          nickname: pid,
          heroId: 'finn',
          lives: 25,
          actions: 2,
          maxActions: 2,
          deckCount: 30,
          discard: [],
          lands: [
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
            { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
          ],
          zones: [
            { creature: null, building: null },
            { creature: null, building: null },
            { creature: null, building: null },
            { creature: null, building: null },
          ],
          companion: null,
          battleReady: false,
          eliminated: false,
        },
      ]),
    ),
    myHand: [],
    winner: null,
    castSpells: [],
    events: [],
  } as unknown as PlayerView;
}

/** Helper: computes the 3D world position of a land's top (combat front) edge. */
function landTopEdge(t: { x: number; z: number; rotation: number }) {
  const sin = Math.sin(t.rotation);
  const cos = Math.cos(t.rotation);
  return {
    x: t.x + (LAND_H / 2) * (-sin),
    z: t.z + (LAND_H / 2) * (-cos),
  };
}

describe('Table geometry and dimensions', () => {
  it('has correct land dimensions matching real land art aspect ratio 489:706', () => {
    expect(LAND_W).toBe(133);
    expect(LAND_H).toBe(192);
    expect(HALF_W).toBe(133);
    expect(HALF_H).toBe(96);
    expect(CARD_W).toBe(63);
    expect(CARD_H).toBe(89);
    // Aspect ratio matches original scans (~0.6926)
    expect(Math.abs(LAND_W / LAND_H - 133 / 192)).toBeLessThan(1e-6);
    expect(Math.abs(LAND_W / LAND_H - 489 / 706)).toBeLessThan(0.001);
  });

  it('creature and building slots fit within 133x96 halves with comfortable margins', () => {
    expect(slotLocalZ('creature')).toBe(-48);
    expect(slotLocalZ('building')).toBe(48);
    // 63x89 cards inside 133x96 half: margins in X = (133 - 63)/2 = 35mm, Z = (96 - 89)/2 = 3.5mm
    expect(HALF_W - CARD_W).toBe(70);
    expect(HALF_H - CARD_H).toBe(7);
  });

  it('ROW_LEN and ROW_Z calculations are correct', () => {
    expect(ROW_LEN).toBe(ZONE_COUNT * LAND_W + (ZONE_COUNT - 1) * LAND_GAP); // 562
    expect(ROW_LEN).toBe(562);
    expect(ROW_Z).toBe(LAND_H / 2); // 96
  });

  it('zoneX calculates centered coordinates for 4 zones', () => {
    const x0 = zoneX(0);
    const x1 = zoneX(1);
    const x2 = zoneX(2);
    const x3 = zoneX(3);
    // Symmetric around 0
    expect(x0).toBe(-x3);
    expect(x1).toBe(-x2);
    expect(x1 - x0).toBe(LAND_W + LAND_GAP);
    expect(x2 - x1).toBe(LAND_W + LAND_GAP);
    expect(x3 - x2).toBe(LAND_W + LAND_GAP);
    // Outer edges match ROW_LEN
    expect(x0 - LAND_W / 2).toBe(-ROW_LEN / 2);
    expect(x3 + LAND_W / 2).toBe(ROW_LEN / 2);
  });
});

describe('1v1 (2 players) head-to-head touching lands', () => {
  it('opponent and local lands touch head-to-head at Z = 0 with zero gap across all 4 zones', () => {
    const view = makeMockView(['p1', 'p2']);

    for (let z = 0; z < 4; z++) {
      const opposingZ = 3 - z;
      const t1 = zoneWorldTransform(view, 'p1', z)!;
      const t2 = zoneWorldTransform(view, 'p2', opposingZ)!;

      const top1 = landTopEdge(t1);
      const top2 = landTopEdge(t2);

      expect(top1.z).toBeCloseTo(0, 5);
      expect(top2.z).toBeCloseTo(0, 5);
      expect(top1.x).toBeCloseTo(top2.x, 5);
      expect(Math.hypot(top1.x - top2.x, top1.z - top2.z)).toBeLessThan(1e-5);

      // Rotations are opposite (differ by PI)
      const diffRot = Math.abs(t1.rotation - t2.rotation);
      expect(diffRot).toBeCloseTo(Math.PI, 5);
    }
  });
});

describe('FFA 3 (3 players) closed triangle arena with head-to-head touching lands', () => {
  it('zones 0-1 touch left opponent head-to-head, and zones 2-3 touch right opponent head-to-head', () => {
    const view = makeMockView(['p1', 'p2', 'p3']);

    // P1 zones 0 & 1 face P3 (left neighbor, -1) zones 3 & 2
    // P1 zones 2 & 3 face P2 (right neighbor, +1) zones 1 & 0
    // P2 zones 2 & 3 face P3 zones 1 & 0
    const pairs: Array<[[string, number], [string, number]]> = [
      [['p1', 0], ['p3', 3]], // P1 zone 0 <-> P3 zone 3 (outer left)
      [['p1', 1], ['p3', 2]], // P1 zone 1 <-> P3 zone 2 (inner left)
      [['p1', 2], ['p2', 1]], // P1 zone 2 <-> P2 zone 1 (inner right)
      [['p1', 3], ['p2', 0]], // P1 zone 3 <-> P2 zone 0 (outer right)
      [['p2', 2], ['p3', 1]], // P2 zone 2 <-> P3 zone 1 (inner top)
      [['p2', 3], ['p3', 0]], // P2 zone 3 <-> P3 zone 0 (outer top)
    ];

    for (const [[pA, zA], [pB, zB]] of pairs) {
      const tA = zoneWorldTransform(view, pA, zA)!;
      const tB = zoneWorldTransform(view, pB, zB)!;

      const topA = landTopEdge(tA);
      const topB = landTopEdge(tB);

      const distance = Math.hypot(topA.x - topB.x, topA.z - topB.z);
      expect(distance).toBeLessThan(1e-5);

      // Opposing lands face each other (rotations differ by PI)
      const deltaAngle = Math.atan2(Math.sin(tA.rotation - tB.rotation), Math.cos(tA.rotation - tB.rotation));
      expect(Math.abs(Math.abs(deltaAngle) - Math.PI)).toBeLessThan(1e-5);
    }
  });

  it('places player accessory stations evenly around the table center', () => {
    const view = makeMockView(['p1', 'p2', 'p3']);
    const a0 = playerAccessoriesTransform(view, 'p1')!;
    const a1 = playerAccessoriesTransform(view, 'p2')!;
    const a2 = playerAccessoriesTransform(view, 'p3')!;

    const r0 = Math.hypot(a0.x, a0.z);
    const r1 = Math.hypot(a1.x, a1.z);
    const r2 = Math.hypot(a2.x, a2.z);

    // All players are equidistant from the center
    expect(r0).toBeCloseTo(r1, 3);
    expect(r1).toBeCloseTo(r2, 3);

    // Angular spacing is 120 degrees (2*PI/3)
    const angle01 = Math.abs(a0.rotation - a1.rotation);
    const angle12 = Math.abs(a1.rotation - a2.rotation);
    expect(angle01).toBeCloseTo((2 * Math.PI) / 3, 5);
    expect(angle12).toBeCloseTo((2 * Math.PI) / 3, 5);
  });
});

describe('FFA 4 (4 players) closed square arena with head-to-head touching lands', () => {
  it('all 4 players have their lands touch their neighbors head-to-head with zero gap', () => {
    const view = makeMockView(['p1', 'p2', 'p3', 'p4']);
    const players = ['p1', 'p2', 'p3', 'p4'];

    const lanePairs: Array<[number, number]> = [[0, 3], [1, 2]];
    for (let s = 0; s < 4; s++) {
      const leftIdx = (s - 1 + 4) % 4;
      const pCurrent = players[s]!;
      const pLeft = players[leftIdx]!;

      // Zones 0 and 1 touch left neighbor's zones 3 and 2
      for (const [zA, zB] of lanePairs) {
        const tA = zoneWorldTransform(view, pCurrent, zA)!;
        const tB = zoneWorldTransform(view, pLeft, zB)!;

        const topA = landTopEdge(tA);
        const topB = landTopEdge(tB);

        const distance = Math.hypot(topA.x - topB.x, topA.z - topB.z);
        expect(distance).toBeLessThan(1e-5);
      }
    }
  });
});

describe('Coordinate transformations and zone hit testing', () => {
  it('localToWorld and worldToLocal are exact inverses', () => {
    const transform = { x: 120, z: -250, rotation: 1.25 };
    const lx = 45;
    const lz = -75;
    const world = localToWorld(transform, lx, lz);
    const recovered = worldToLocal(transform, world.x, world.z);
    expect(recovered.x).toBeCloseTo(lx, 5);
    expect(recovered.z).toBeCloseTo(lz, 5);
  });

  it('zoneFromWorld identifies zones correctly in 1v1', () => {
    const view = makeMockView(['p1', 'p2']);

    for (let z = 0; z < 4; z++) {
      const t = zoneWorldTransform(view, 'p1', z)!;
      expect(zoneFromWorld(view, t.x, t.z)).toBe(z);
    }

    // Outside bounds
    expect(zoneFromWorld(view, 5000, 0)).toBeNull();
    expect(zoneFromWorld(view, 0, 5000)).toBeNull();
  });

  it('zoneFromWorld identifies zones correctly in FFA 3', () => {
    const view = makeMockView(['p1', 'p2', 'p3']);

    for (let z = 0; z < 4; z++) {
      const t = zoneWorldTransform(view, 'p1', z)!;
      expect(zoneFromWorld(view, t.x, t.z)).toBe(z);
    }
  });

  it('world slot helpers return valid coordinates', () => {
    const view = makeMockView(['p1', 'p2']);
    const creatureSlot = worldOfSlot(view, 'p1', 0, 'creature');
    const buildingSlot = worldOfSlot(view, 'p1', 0, 'building');
    const hero = worldOfHero(view, 'p1');
    const deck = worldOfDeck(view, 'p1');
    const discard = worldOfDiscard(view, 'p1');

    expect(creatureSlot).not.toBeNull();
    expect(buildingSlot).not.toBeNull();
    expect(hero).not.toBeNull();
    expect(deck).not.toBeNull();
    expect(discard).not.toBeNull();

    // Creature is closer to center (smaller Z) than building
    expect(creatureSlot![2]).toBeLessThan(buildingSlot![2]);
    // Hero is behind building
    expect(hero![2]).toBeGreaterThan(buildingSlot![2]);
  });

  it('worldOfInstance locates creatures, buildings, and companions across players with y = 40', () => {
    const view = makeMockView(['p1', 'p2']);
    const cardBase = {
      cardId: 'test',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      flipped: false,
      effAttack: 1,
      effDefense: 1,
      absorbed: [],
      muted: false,
    };
    view.players.p1!.zones[1]!.creature = { ...cardBase, instanceId: 'cr-1' };
    view.players.p2!.zones[2]!.building = { ...cardBase, instanceId: 'bd-2' };
    view.players.p1!.companion = { ...cardBase, instanceId: 'comp-1' };

    const crSlot = worldOfSlot(view, 'p1', 1, 'creature')!;
    const bdSlot = worldOfSlot(view, 'p2', 2, 'building')!;
    const compSlot = worldOfCompanion(view, 'p1')!;

    expect(worldOfInstance(view, 'cr-1')).toEqual([crSlot[0], 40, crSlot[2]]);
    expect(worldOfInstance(view, 'bd-2')).toEqual([bdSlot[0], 40, bdSlot[2]]);
    expect(worldOfInstance(view, 'comp-1')).toEqual([compSlot[0], 40, compSlot[2]]);
    expect(worldOfInstance(view, 'missing')).toBeNull();

    view.players.p2!.eliminated = true;
    expect(worldOfInstance(view, 'bd-2')).toBeNull();
  });
});

describe('Coordinate transformations and zone hit testing', () => {
  it('localToWorld and worldToLocal are exact inverses', () => {
    const transform = { x: 120, z: -250, rotation: 1.25 };
    const lx = 45;
    const lz = -75;
    const world = localToWorld(transform, lx, lz);
    const recovered = worldToLocal(transform, world.x, world.z);
    expect(recovered.x).toBeCloseTo(lx, 5);
    expect(recovered.z).toBeCloseTo(lz, 5);
  });

  it('zoneFromWorld identifies zones correctly', () => {
    const view = makeMockView(['p1', 'p2']);
    const t = boardTransform(view, 'p1')!;

    for (let z = 0; z < 4; z++) {
      const world = localToWorld(t, zoneX(z), 0);
      expect(zoneFromWorld(view, world.x, world.z)).toBe(z);
    }

    // Outside bounds
    expect(zoneFromWorld(view, 5000, 0)).toBeNull();
    expect(zoneFromWorld(view, 0, 5000)).toBeNull();
  });

  it('world slot helpers return valid coordinates', () => {
    const view = makeMockView(['p1', 'p2']);
    const creatureSlot = worldOfSlot(view, 'p1', 0, 'creature');
    const buildingSlot = worldOfSlot(view, 'p1', 0, 'building');
    const hero = worldOfHero(view, 'p1');
    const deck = worldOfDeck(view, 'p1');
    const discard = worldOfDiscard(view, 'p1');

    expect(creatureSlot).not.toBeNull();
    expect(buildingSlot).not.toBeNull();
    expect(hero).not.toBeNull();
    expect(deck).not.toBeNull();
    expect(discard).not.toBeNull();

    // Creature is closer to center (smaller Z) than building
    expect(creatureSlot![2]).toBeLessThan(buildingSlot![2]);
    // Hero is behind building
    expect(hero![2]).toBeGreaterThan(buildingSlot![2]);
  });

  it('worldOfInstance locates creatures, buildings, and companions across players with y = 40', () => {
    const view = makeMockView(['p1', 'p2']);
    const cardBase = {
      cardId: 'test',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      flipped: false,
      effAttack: 1,
      effDefense: 1,
      absorbed: [],
      muted: false,
    };
    view.players.p1!.zones[1]!.creature = { ...cardBase, instanceId: 'cr-1' };
    view.players.p2!.zones[2]!.building = { ...cardBase, instanceId: 'bd-2' };
    view.players.p1!.companion = { ...cardBase, instanceId: 'comp-1' };

    const crSlot = worldOfSlot(view, 'p1', 1, 'creature')!;
    const bdSlot = worldOfSlot(view, 'p2', 2, 'building')!;
    const compSlot = worldOfCompanion(view, 'p1')!;

    expect(worldOfInstance(view, 'cr-1')).toEqual([crSlot[0], 40, crSlot[2]]);
    expect(worldOfInstance(view, 'bd-2')).toEqual([bdSlot[0], 40, bdSlot[2]]);
    expect(worldOfInstance(view, 'comp-1')).toEqual([compSlot[0], 40, compSlot[2]]);
    expect(worldOfInstance(view, 'missing')).toBeNull();

    view.players.p2!.eliminated = true;
    expect(worldOfInstance(view, 'bd-2')).toBeNull();
  });
});

function makeTeamView(teamVariant: 'neighbors' | 'wall'): PlayerView {
  const view = makeMockView(['p1', 'p2', 'p3', 'p4'], 'p1');
  view.mode = 'teams';
  view.teamVariant = teamVariant;
  view.players.p1!.teamId = 'team-a';
  view.players.p3!.teamId = 'team-a';
  view.players.p2!.teamId = 'team-b';
  view.players.p4!.teamId = 'team-b';
  view.teams = {
    'team-a': { id: 'team-a', playerIds: ['p1', 'p3'], lives: 50, maxLives: 50, eliminated: false },
    'team-b': { id: 'team-b', playerIds: ['p2', 'p4'], lives: 50, maxLives: 50, eliminated: false },
  };
  return view;
}

describe('Playmat sizing and picnic prop offsets', () => {
  it('returns expected playmatSizeFor across all game modes', () => {
    expect(playmatSizeFor(null)).toBe(960);
    expect(playmatSizeFor(makeMockView(['p1', 'p2']))).toBe(960);
    expect(playmatSizeFor(makeMockView(['p1', 'p2', 'p3']))).toBe(1600);
    expect(playmatSizeFor(makeMockView(['p1', 'p2', 'p3', 'p4']))).toBe(1600);
    expect(playmatSizeFor(makeTeamView('neighbors'))).toBe(1600);
    expect(playmatSizeFor(makeTeamView('wall'))).toBe(1760);
  });

  it('places 2v2 wall accessories strictly below the land row', () => {
    const view = makeTeamView('wall');
    expect(deckLocalFor(view)).toEqual([-140, 4, LAND_H / 2 + 78]);
    expect(discardLocalFor(view)).toEqual([140, 4, LAND_H / 2 + 78]);
    expect(heroLocalFor(view)).toEqual([0, 0, LAND_H / 2 + 78]);
    expect(livesLocalFor(view)).toEqual([60, 2, LAND_H / 2 + 78]);
  });

  it('keeps all zones & accessories inside ±(matSize / 2) and props strictly outside matSize / 2', () => {
    const scenarios: Array<{ label: string; view: PlayerView; expectedSize: number }> = [
      { label: '1v1', view: makeMockView(['p1', 'p2']), expectedSize: 960 },
      { label: 'FFA 3', view: makeMockView(['p1', 'p2', 'p3']), expectedSize: 1600 },
      { label: 'FFA 4', view: makeMockView(['p1', 'p2', 'p3', 'p4']), expectedSize: 1600 },
      { label: '2v2 neighbors', view: makeTeamView('neighbors'), expectedSize: 1600 },
      { label: '2v2 wall', view: makeTeamView('wall'), expectedSize: 1760 },
    ];

    for (const { view, expectedSize } of scenarios) {
      const matSize = playmatSizeFor(view);
      expect(matSize).toBe(expectedSize);
      const halfMat = matSize / 2;

      for (const pid of view.order) {
        // Every land zone corner must stay within ±halfMat
        for (let z = 0; z < ZONE_COUNT; z++) {
          const t = zoneWorldTransform(view, pid, z)!;
          expect(t).not.toBeNull();
          for (const lx of [-LAND_W / 2, LAND_W / 2]) {
            for (const lz of [-LAND_H / 2, LAND_H / 2]) {
              const corner = localToWorld(t, lx, lz);
              expect(Math.abs(corner.x)).toBeLessThanOrEqual(halfMat);
              expect(Math.abs(corner.z)).toBeLessThanOrEqual(halfMat);
            }
          }
        }

        // Player accessories (hero, deck, discard, lives) must stay within ±halfMat
        const acc = playerAccessoriesTransform(view, pid)!;
        expect(acc).not.toBeNull();
        const hero = worldOfHero(view, pid)!;
        const deck = worldOfDeck(view, pid)!;
        const discard = worldOfDiscard(view, pid)!;
        const livesLocal = livesLocalFor(view);
        const lives = localToWorld(acc, livesLocal[0], livesLocal[2]);

        for (const pt of [
          { x: hero[0], z: hero[2] },
          { x: deck[0], z: deck[2] },
          { x: discard[0], z: discard[2] },
          lives,
        ]) {
          expect(Math.abs(pt.x)).toBeLessThanOrEqual(halfMat);
          expect(Math.abs(pt.z)).toBeLessThanOrEqual(halfMat);
        }
      }

      // All 4 picnic props (±propX, ±propZ) sit strictly outside the ±halfMat playmat square
      const props = picnicPropOffsetsFor(matSize);
      expect(Math.max(Math.abs(props.x), Math.abs(props.z))).toBeGreaterThan(halfMat);
    }

    expect(picnicPropOffsetsFor(960)).toEqual({ x: 560, z: 420 });
    expect(picnicPropOffsetsFor(1600)).toEqual({ x: 880, z: 880 });
    expect(picnicPropOffsetsFor(1760)).toEqual({ x: 960, z: 960 });
  });
});

describe('Multi-building stagger & FFA playerSeatPose transitions', () => {
  it('centers single building and staggers >=2 buildings side-by-side inside land bounds', () => {
    expect(buildingSlotOffset(0, 1)).toEqual([0, 0, 0]);
    const b0 = buildingSlotOffset(0, 2);
    const b1 = buildingSlotOffset(1, 2);
    expect(b0[0]).toBeLessThan(0);
    expect(b1[0]).toBeGreaterThan(0);
    expect(b1[1]).toBeGreaterThan(b0[1]);
    // Both cards stay completely inside ±LAND_W/2 = ±66.5
    expect(Math.abs(b0[0]) + CARD_W / 2).toBeLessThanOrEqual(LAND_W / 2);
    expect(Math.abs(b1[0]) + CARD_W / 2).toBeLessThanOrEqual(LAND_W / 2);

    const view = makeMockView(['p1', 'p2']);
    const base = {
      cardId: 'test-b',
      damage: 0,
      shield: 0,
      bonusAttack: 0,
      bonusDefense: 0,
      burnTokens: 0,
      flipped: false,
      effAttack: 0,
      effDefense: 0,
      absorbed: [],
      muted: false,
    };
    const m0 = { ...base, instanceId: 'b-early' };
    const m1 = { ...base, instanceId: 'b-late' };
    view.players.p1!.zones[0] = { creature: null, building: m0, buildings: [m0, m1] };
    const w0 = worldOfInstance(view, 'b-early')!;
    const w1 = worldOfInstance(view, 'b-late')!;
    expect(w0[0]).toBeLessThan(w1[0]);
  });

  it('recomputes playerSeatPose cleanly across FFA 4 -> 3 -> 2 eliminations', () => {
    const view = makeMockView(['p1', 'p2', 'p3', 'p4'], 'p1');
    const pose4 = playerSeatPose(view, 'p2')!;
    expect(pose4).not.toBeNull();
    expect(pose4.zones).toHaveLength(4);
    expect(pose4.rotationY).toBeCloseTo(Math.PI / 2, 4);

    // Eliminate p4 -> 3-player triangle
    view.players.p4!.eliminated = true;
    expect(playerSeatPose(view, 'p4')).toBeNull();
    const pose3 = playerSeatPose(view, 'p2')!;
    expect(pose3.rotationY).toBeCloseTo((2 * Math.PI) / 3, 4);

    // Eliminate p3 -> 1v1
    view.players.p3!.eliminated = true;
    expect(playerSeatPose(view, 'p3')).toBeNull();
    const pose2 = playerSeatPose(view, 'p2')!;
    expect(pose2.rotationY).toBeCloseTo(Math.PI, 4);
    expect(pose2.zones[0]!.rotation).toBeCloseTo(Math.PI, 4);
  });

  it('requires pointer/ray directly over discard pile bounds (no 95mm spillover)', () => {
    const view = makeMockView(['p1', 'p2']);
    const d = worldOfDiscard(view, 'p1')!;
    expect(overMyDiscard(view, d[0], d[2])).toBe(true);
    expect(overMyDiscard(view, d[0] + 24, d[2] + 30)).toBe(true);
    // Outside card dimensions (65mm away from center) must reject drop
    expect(overMyDiscard(view, d[0] - 65, d[2])).toBe(false);
    expect(overMyDiscard(view, d[0], d[2] + 65)).toBe(false);
    // Ray straight down onto discard pile vs 65mm left of center
    expect(overMyDiscardRay(view, d[0], 400, d[2], 0, -1, 0)).toBe(true);
    expect(overMyDiscardRay(view, d[0] - 65, 400, d[2], 0, -1, 0)).toBe(false);
  });
});
