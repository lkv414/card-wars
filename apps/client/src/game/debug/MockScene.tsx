import { useEffect, useMemo, useRef } from 'react';
import type { CardView, Command, PlayerView } from '@card-wars/protocol';
import { cards as catalog } from '@card-wars/content';
import { MatchScreenV4 } from '../../v4/features/match';
import { Button } from '../../v4/shared/ui';
import { useConnectionStore } from '../../v4/stores';
import type { MatchTransport, MatchTransportListener } from '../../v4/transport';

const firstOf = (type: string, index = 0): string =>
  catalog.filter((c) => c.type === type)[index]?.id ?? catalog[0]?.id ?? '';

function cardView(instanceId: string, cardId: string, damage = 0, flipped = false): CardView {
  const meta = catalog.find((c) => c.id === cardId);
  return {
    instanceId,
    cardId,
    damage,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    burnTokens: 0,
    flipped,
    effAttack: meta?.attack ?? 0,
    effDefense: meta?.defense ?? 0,
    absorbed: [],
    muted: false,
  };
}

const landTypes = ['corn', 'blue', 'ice', 'swamp'];

function buildView(): PlayerView {
  const handIds = [
    firstOf('creature', 3),
    firstOf('building', 0),
    firstOf('spell', 0),
    firstOf('creature', 4),
    firstOf('creature', 5),
  ];
  const hand = handIds.map((cardId, i) => ({ instanceId: `h${i}`, cardId }));
  const player = (id: string, nickname: string, heroId: string, d0: number, d1: number) => {
    const b2 = id === 'p1' ? cardView(`${id}-b2`, firstOf('building', 0)) : null;
    return {
      id,
      nickname,
      heroId,
      lives: 23,
      maxLives: 25,
      actions: 2,
      burnTokens: 0,
      connected: true,
      lands: landTypes.map((type, i) => ({
        type,
        frozen: i === 2 && id === 'p1',
        flipped: false,
        iceTokens: 0,
      })),
      zones: [
        {
          creature: cardView(`${id}-c0`, firstOf('creature', 0), d0),
          building: null,
          buildings: [],
          facing: { player: id === 'p1' ? 'p2' : 'p1', zone: 3 },
        },
        {
          creature: cardView(`${id}-c1`, firstOf('creature', 1), d1),
          building: null,
          buildings: [],
          facing: { player: id === 'p1' ? 'p2' : 'p1', zone: 2 },
        },
        {
          creature: null,
          building: b2,
          buildings: b2 ? [b2] : [],
          facing: { player: id === 'p1' ? 'p2' : 'p1', zone: 1 },
        },
        {
          creature: null,
          building: null,
          buildings: [],
          facing: { player: id === 'p1' ? 'p2' : 'p1', zone: 0 },
        },
      ],
      deckCount: 31,
      handCount: 5,
      discard: [{ instanceId: `${id}-d0`, cardId: firstOf('creature', 2) }],
      companion: null,
      surrendered: false,
      eliminated: false,
      teamId: null,
      battleReady: false,
      mulliganDecision: null,
      canMulligan: false,
      freeDrawsRemaining: 0,
      heroAbilityUsesThisTurn: 0,
      heroOncePerGameUsed: false,
    };
  };

  return {
    status: 'running',
    phase: 'main',
    mode: 'ffa',
    teamVariant: null,
    anyLand: false,
    simplifiedDiscard: false,
    lethalExceedsDefense: false,
    firstRoundRestricted: false,
    canAttackThisTurn: true,
    combatForecast: [
      {
        attackerInstanceId: 'p1-c0',
        attackerZone: 0,
        defenderPlayer: 'p2',
        defenderZone: 3,
        defenderInstanceId: null,
        damage: catalog.find((c) => c.id === firstOf('creature', 0))?.attack ?? 1,
        targetDies: false,
        attackerDies: false,
        retaliationDamage: 0,
        isFace: true,
      },
    ],
    teams: null,
    turn: 3,
    round: 2,
    activePlayers: ['p1'],
    activePlayer: 'p1',
    order: ['p1', 'p2'],
    me: 'p1',
    players: {
      p1: player('p1', 'Я (мок)', 'bmo-f0dc351', 2, 1),
      p2: player('p2', 'Соперник (мок)', 'billy-eebb206', 3, 0),
    },
    myHand: hand,
    playableFreeIds: [],
    castSpells: [],
    revealed: {},
    myPeek: [],
    pending: null,
    eliminationOrder: [],
    winners: null,
    finishReason: null,
    journal: [],
    myWord: null,
  };
}

function applyMockCommand(view: PlayerView, command: Command): PlayerView {
  const next = structuredClone(view);
  const me = next.players[next.me]!;
  const findSlot = (instanceId: string): 'creature' | 'building' | null => {
    for (const zone of me.zones) {
      if (zone.creature?.instanceId === instanceId) return 'creature';
      if (zone.building?.instanceId === instanceId) return 'building';
    }
    return null;
  };
  switch (command.type) {
    case 'play_card': {
      const card = next.myHand.find((c) => c.instanceId === command.instanceId);
      if (!card || command.zone === undefined) break;
      const meta = catalog.find((c) => c.id === card.cardId);
      const slot = meta?.type === 'building' ? 'building' : 'creature';
      me.zones[command.zone]![slot] = cardView(command.instanceId, card.cardId);
      next.myHand = next.myHand.filter((c) => c.instanceId !== command.instanceId);
      break;
    }
    case 'discard_from_hand':
      next.myHand = next.myHand.filter((c) => c.instanceId !== command.instanceId);
      break;
    case 'discard_from_field': {
      const slot = findSlot(command.instanceId);
      if (slot) {
        me.zones = me.zones.map((z) => ({
          ...z,
          [slot]: z[slot]?.instanceId === command.instanceId ? null : z[slot],
        }));
      }
      break;
    }
    case 'floop': {
      const slot = findSlot(command.instanceId);
      if (slot) {
        me.zones = me.zones.map((z) => ({
          ...z,
          [slot]: z[slot]?.instanceId === command.instanceId ? { ...z[slot]!, flipped: true } : z[slot],
        }));
      }
      break;
    }
    default:
      break;
  }
  return next;
}

/** DEV preview of the v4 3D arena without a server (`?scene=1`). */
export function MockScene() {
  const viewRef = useRef<PlayerView>(buildView());
  const listenersRef = useRef(new Set<MatchTransportListener>());

  const transport = useMemo<MatchTransport>(
    () => ({
      mode: 'offline',
      connect() {
        const emit = (ev: Parameters<MatchTransportListener>[0]) => {
          listenersRef.current.forEach((l) => l(ev));
        };
        emit({
          t: 'joined',
          you: { playerId: 'p1', token: 'mock', isHost: true },
          room: {
            code: 'MOCK',
            host: 'p1',
            mode: { kind: 'ffa' },
            hidden: false,
            anyLand: false,
            simplifiedDiscard: true,
            lethalExceedsDefense: false,
            slots: [],
            minPlayers: 2,
            maxPlayers: 4,
            started: true,
          },
        });
        emit({ t: 'snapshot', view: viewRef.current, timer: null });
      },
      close() {
        listenersRef.current.clear();
      },
      sendCommand(command) {
        viewRef.current = applyMockCommand(viewRef.current, command);
        listenersRef.current.forEach((l) => l({ t: 'snapshot', view: viewRef.current, timer: null }));
      },
      sendLobbyCommand() {},
      hurry() {},
      sendTomato() {},
      sendEmote() {},
      onEvent(listener) {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );

  useEffect(() => {
    useConnectionStore.getState().connectCustomTransport(transport);
    return () => {
      useConnectionStore.getState().disconnect();
    };
  }, [transport]);

  const bumpDamage = (pid: 'p1' | 'p2', delta: number) => {
    const next = structuredClone(viewRef.current);
    const creature = next.players[pid]?.zones[0]?.creature;
    if (creature) creature.damage = Math.max(0, creature.damage + delta);
    viewRef.current = next;
    listenersRef.current.forEach((l) => l({ t: 'snapshot', view: next, timer: null }));
  };

  const resetMock = () => {
    const next = buildView();
    viewRef.current = next;
    listenersRef.current.forEach((l) => l({ t: 'snapshot', view: next, timer: null }));
  };

  return (
    <div className="relative h-dvh w-dvw overflow-hidden bg-cw-surface">
      <MatchScreenV4
        onExitToMenu={() => {
          location.href = '/';
        }}
      />
      <div className="fixed left-2 top-2 z-40 flex flex-wrap items-center gap-1.5 rounded-lg border border-cw-border-strong bg-cw-surface-container/92 p-1.5 shadow-cw-panel backdrop-blur-xs">
        <span className="px-1.5 text-[11px] font-bold text-cw-text-muted">МОК-СЦЕНА</span>
        <Button variant="secondary" size="sm" className="h-7 px-2 text-xs" onClick={() => bumpDamage('p1', 1)}>
          +1 урон P1
        </Button>
        <Button variant="secondary" size="sm" className="h-7 px-2 text-xs" onClick={() => bumpDamage('p1', -1)}>
          −1 урон P1
        </Button>
        <Button variant="secondary" size="sm" className="h-7 px-2 text-xs" onClick={() => bumpDamage('p2', 1)}>
          +1 урон P2
        </Button>
        <Button variant="secondary" size="sm" className="h-7 px-2 text-xs" onClick={resetMock}>
          Сброс
        </Button>
      </div>
    </div>
  );
}
