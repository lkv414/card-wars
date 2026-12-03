import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { GameEvent, PlayerView } from '@card-wars/protocol';
import {
  CARD_H,
  CARD_W,
  NO_RAYCAST,
  SPRITE_SCALE,
  boardTransform,
  handWorldPos,
  localToWorld,
  worldOfCompanion,
  worldOfDeck,
  worldOfDiscard,
  worldOfHero,
  worldOfSlot,
  zoneX,
} from './layout';
import { cardTexture, comicBurstSprite, textSprite } from './textures';
import { addTomatoSplat, removeTomatoFlight, useGame, type TomatoFlight } from '../../store';
import { soundEngine } from '../../sound/SoundEngine';
import { addCameraTrauma } from './cameraTrauma';

// Анимации-«призраки» поверх снапшота: сцена уже показывает итоговое состояние,
// призраки только проигрывают переходы (docs/UI-3D.md «Анимации по событиям»).

interface Anim {
  id: number;
  kind: 'fly' | 'number' | 'flash' | 'burst';
  cardId?: string;
  from: [number, number, number];
  to: [number, number, number];
  start: number;
  duration: number;
  color?: string;
  text?: string;
}

let animId = 0;
const anims: Anim[] = [];
const listeners = new Set<() => void>();
let sceneInvalidator: (() => void) | null = null;

export function registerAnimInvalidator(cb: () => void): () => void {
  sceneInvalidator = cb;
  return () => {
    if (sceneInvalidator === cb) sceneInvalidator = null;
  };
}

function pushAnim(anim: Omit<Anim, 'id' | 'start'>, delayMs = 0): void {
  if (delayMs <= 0) {
    anims.push({ ...anim, id: animId++, start: performance.now() });
    if (anims.length > 40) anims.splice(0, anims.length - 40);
    for (const listener of listeners) listener();
    sceneInvalidator?.();
  } else {
    setTimeout(() => {
      anims.push({ ...anim, id: animId++, start: performance.now() });
      if (anims.length > 40) anims.splice(0, anims.length - 40);
      for (const listener of listeners) listener();
      sceneInvalidator?.();
    }, delayMs);
  }
}

function zoneOfInstance(view: PlayerView | null, instanceId: string | null | undefined): number | null {
  if (!view || !instanceId) return null;
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (let z = 0; z < p.zones.length; z++) {
      const zone = p.zones[z];
      if (zone?.creature?.instanceId === instanceId || zone?.building?.instanceId === instanceId) {
        return z;
      }
    }
  }
  return null;
}

function positionOfInstance(view: PlayerView | null, instanceId: string | null): [number, number, number] | null {
  if (!view || !instanceId) return null;
  for (const pid of view.order) {
    const p = view.players[pid]!;
    for (let z = 0; z < p.zones.length; z++) {
      const zone = p.zones[z]!;
      if (zone.creature?.instanceId === instanceId) return worldOfSlot(view, pid, z, 'creature');
      if (zone.building?.instanceId === instanceId) return worldOfSlot(view, pid, z, 'building');
    }
    if (p.companion?.instanceId === instanceId) return worldOfCompanion(view, pid);
  }
  return null;
}

function ownerOf(view: PlayerView | null, instanceId: string): string | null {
  if (!view) return null;
  for (const pid of view.order) {
    const p = view.players[pid]!;
    for (const zone of p.zones) {
      if (zone.creature?.instanceId === instanceId || zone.building?.instanceId === instanceId) return pid;
    }
    if (p.companion?.instanceId === instanceId) return pid;
    if (p.discard.some((card) => card.instanceId === instanceId)) return pid;
  }
  return null;
}

function heroAt(view: PlayerView | null, pid: string | null | undefined): [number, number, number] {
  if (!view || !pid) return [0, 20, 0];
  return worldOfHero(view, pid) ?? [0, 20, 0];
}

function deckAt(view: PlayerView | null, pid: string | null | undefined): [number, number, number] {
  if (!view || !pid) return [0, 4, 0];
  return worldOfDeck(view, pid) ?? [0, 4, 0];
}

function discardAt(view: PlayerView | null, pid: string | null | undefined): [number, number, number] {
  if (!view || !pid) return [0, 4, 0];
  return worldOfDiscard(view, pid) ?? [0, 4, 0];
}

function landAt(view: PlayerView | null, pid: string | null | undefined, zone: number): [number, number, number] {
  if (!view || !pid) return [0, 4, 0];
  const transform = boardTransform(view, pid);
  if (!transform) return [0, 4, 0];
  const world = localToWorld(transform, zoneX(zone), 0);
  return [world.x, 4, world.z];
}

// Событие с точки зрения анимаций: поля приходят из домена как passthrough JSON.
interface AnimEvent {
  type: string;
  player?: string;
  cardId?: string;
  instanceId?: string | null;
  targetInstanceId?: string | null;
  targetPlayer?: string | null;
  amount?: number;
  delta?: number;
  zone?: number;
  slot?: 'creature' | 'building';
  change?: string;
  phase?: string;
  winners?: string[];
}

/** Map incoming server events to visual ghosts. */
export function eventsToAnims(
  view: PlayerView | null,
  events: GameEvent[],
  prevView?: PlayerView | null,
): void {
  if (!view) return;
  const handPos = handWorldPos(view, useGame.getState().ui.cameraMode);
  const isCombat =
    events.some((e) => (e.type === 'phase_changed' && (e as unknown as AnimEvent).phase === 'combat')) ||
    view.phase === 'combat';

  let combatStep = 0;

  for (const raw of events) {
    const event = raw as unknown as AnimEvent;
    const zone = event.zone ?? 0;
    const amount = event.amount ?? 0;
    const instanceId = event.instanceId ?? null;
    const fromHand = event.player === view?.me ? handPos : heroAt(view, event.player);

    switch (event.type) {
      case 'card_played': {
        const to = worldOfSlot(view!, event.player!, zone, event.slot ?? 'creature') ?? [0, 4, 0];
        pushAnim({ kind: 'fly', cardId: event.cardId, from: fromHand, to, duration: 380 });
        soundEngine.playCardPlay();
        break;
      }
      case 'companion_played': {
        const to = worldOfCompanion(view!, event.player!) ?? [0, 8, 0];
        pushAnim({ kind: 'fly', cardId: event.cardId, from: fromHand, to, duration: 380 });
        soundEngine.playCardPlay();
        break;
      }
      case 'creature_destroyed': {
        const from = positionOfInstance(view, instanceId) ?? heroAt(view, ownerOf(view, instanceId ?? ''));
        const to = discardAt(view, ownerOf(view, instanceId ?? ''));
        let delayMs = 0;
        if (isCombat) {
          const z =
            zoneOfInstance(prevView ?? null, instanceId) ??
            zoneOfInstance(view, instanceId);
          delayMs = (z !== null ? Math.min(3, Math.max(0, z)) : Math.min(3, combatStep)) * 300;
        }
        pushAnim({ kind: 'fly', cardId: event.cardId, from, to, duration: 520 }, delayMs);
        if (delayMs > 0) {
          setTimeout(() => soundEngine.playAttackHit(4), delayMs);
        } else {
          soundEngine.playAttackHit(4);
        }
        break;
      }
      case 'damage_dealt': {
        // Падение жетонов показывает кучка DamagePile (физсимуляция на карте);
        // здесь остаётся только всплывающая цифра урона + сочный комиксный взрыв + тряска камеры.
        const target: [number, number, number] = event.targetInstanceId
          ? (positionOfInstance(view, event.targetInstanceId) ?? [0, 20, 0])
          : heroAt(view, event.targetPlayer);

        let delayMs = 0;
        if (isCombat) {
          const z =
            zoneOfInstance(prevView ?? null, event.instanceId) ??
            zoneOfInstance(view, event.instanceId) ??
            zoneOfInstance(prevView ?? null, event.targetInstanceId) ??
            zoneOfInstance(view, event.targetInstanceId);
          const zoneIndex = z !== null ? Math.min(3, Math.max(0, z)) : Math.min(3, combatStep);
          delayMs = zoneIndex * 300;
          combatStep++;
        }

        const isHero = Boolean(event.targetPlayer);
        const playJuice = () => {
          if (isHero) {
            soundEngine.playHeroDamage(amount);
            addCameraTrauma(Math.min(1.0, 0.35 + amount * 0.08));
          } else {
            soundEngine.playAttackHit(amount);
            addCameraTrauma(Math.min(0.7, 0.18 + amount * 0.05));
          }
        };

        if (delayMs > 0) {
          setTimeout(playJuice, delayMs);
        } else {
          playJuice();
        }

        // Всплывающее число урона
        pushAnim(
          {
            kind: 'number',
            text: `-${amount}`,
            color: '#ff8a7a',
            from: [target[0], target[1] + 60, target[2]],
            to: [target[0], target[1] + 130, target[2]],
            duration: 900,
          },
          delayMs,
        );

        // Комиксная вспышка-звезда («POW!», «BAM!», «WHAM!», «KAPOW!») при ощутимом уроне
        if (amount >= 2) {
          const burstWord = isHero
            ? amount >= 5
              ? 'OUCH!'
              : 'BOOM!'
            : amount >= 7
              ? 'KAPOW!'
              : amount >= 4
                ? 'WHAM!'
                : amount >= 3
                  ? 'BAM!'
                  : 'POW!';

          pushAnim(
            {
              kind: 'burst',
              text: burstWord,
              color: isHero ? '#ffdd33' : '#ffe033',
              from: [target[0], target[1] + 35, target[2]],
              to: [target[0], target[1] + 45, target[2]],
              duration: 550,
            },
            delayMs,
          );
        }
        break;
      }
      case 'creature_healed': {
        const at = positionOfInstance(view, instanceId) ?? [0, 20, 0];
        pushAnim({ kind: 'number', text: `+${amount}`, color: '#7fe0a0', from: [at[0], at[1] + 60, at[2]], to: [at[0], at[1] + 130, at[2]], duration: 900 });
        soundEngine.playHeal();
        break;
      }
      case 'lives_changed': {
        const delta = event.delta ?? 0;
        if (delta < 0) break; // уже показано damage_dealt
        const at = heroAt(view, event.player);
        pushAnim({ kind: 'number', text: `+${delta}`, color: '#7fe0a0', from: [at[0], 80, at[2]], to: [at[0], 140, at[2]], duration: 900 });
        soundEngine.playHeal();
        break;
      }
      case 'land_changed': {
        const at = landAt(view, event.player, zone);
        pushAnim({ kind: 'flash', color: event.change === 'frozen' ? '#9fd8ff' : '#ffe9a8', from: at, to: at, duration: 500 });
        if (event.change === 'frozen') {
          soundEngine.playLandFreeze();
        }
        break;
      }
      case 'card_discarded': {
        soundEngine.playCardDiscard();
        break;
      }
      case 'turn_started': {
        soundEngine.playTurnStart(event.player === view.me);
        break;
      }
      case 'match_finished': {
        const winners = event.winners ?? [];
        const myTeamId = view.players[view.me]?.teamId;
        const myTeam = myTeamId ? view.teams?.[myTeamId] : undefined;
        const iWon = winners.includes(view.me) || Boolean(myTeam?.playerIds.some((pid) => winners.includes(pid)));
        if (iWon) {
          soundEngine.playVictory();
        } else if (winners.length > 0) {
          soundEngine.playDefeat();
        }
        break;
      }
      case 'card_drawn': {
        const to = event.player === view?.me ? handPos : heroAt(view, event.player);
        pushAnim({ kind: 'fly', from: deckAt(view, event.player), to, duration: 340 });
        soundEngine.playCardDraw();
        break;
      }
      case 'floop_used': {
        const at = positionOfInstance(view, instanceId);
        if (at) pushAnim({ kind: 'flash', color: '#48d9a0', from: at, to: at, duration: 420 });
        soundEngine.playFloop();
        break;
      }
      case 'battle_ready': {
        const at = heroAt(view, event.player);
        pushAnim({ kind: 'flash', color: '#4c8ee8', from: at, to: at, duration: 520 });
        break;
      }
      case 'spell_cast': {
        const at = landAt(view, event.player, 1);
        pushAnim({ kind: 'flash', color: '#b48cff', from: [at[0], 25, at[2]], to: [at[0], 25, at[2]], duration: 500 });
        soundEngine.playHeal();
        break;
      }
      case 'hero_ability_used': {
        const at = heroAt(view, event.player);
        pushAnim({ kind: 'burst', text: 'ГЕРОЙ!', color: '#facc15', from: [at[0], 60, at[2]], to: [at[0], 90, at[2]], duration: 600 });
        soundEngine.playFloop();
        break;
      }
      case 'card_moved': {
        const to = worldOfSlot(view, event.player!, zone, event.slot ?? 'creature') ?? [0, 8, 0];
        pushAnim({ kind: 'flash', color: '#38bdf8', from: to, to, duration: 420 });
        soundEngine.playCardPlay();
        break;
      }
      case 'bonus_changed': {
        const at = positionOfInstance(view, instanceId);
        const d = event.delta ?? event.amount ?? 0;
        if (at && d !== 0) {
          pushAnim({
            kind: 'number',
            text: d > 0 ? `+${d}` : `${d}`,
            color: d > 0 ? '#a3e635' : '#fb923c',
            from: [at[0], at[1] + 55, at[2]],
            to: [at[0], at[1] + 115, at[2]],
            duration: 800,
          });
        }
        break;
      }
      case 'shield_changed': {
        const at = positionOfInstance(view, instanceId);
        if (at) {
          pushAnim({ kind: 'flash', color: '#7dd3fc', from: at, to: at, duration: 450 });
        }
        break;
      }
      case 'dice_rolled': {
        const at = heroAt(view, event.player);
        const val = event.amount ?? event.delta;
        if (val !== undefined) {
          pushAnim({
            kind: 'burst',
            text: `🎲 ${val}`,
            color: '#fef08a',
            from: [at[0], 70, at[2]],
            to: [at[0], 110, at[2]],
            duration: 750,
          });
        }
        break;
      }
      default:
        break;
    }
  }
}

/** Consumes the store's event stream and feeds the anim list. */
export function AnimDriver() {
  const seq = useGame((s) => s.lastEventsSeq);
  const view = useGame((s) => s.view);
  const processed = useRef(0);
  const prevViewRef = useRef<PlayerView | null>(null);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    return registerAnimInvalidator(() => invalidate());
  }, [invalidate]);

  useEffect(() => {
    const state = useGame.getState();
    const total = state.eventsLog.length;
    if (total > processed.current) {
      const fresh = state.eventsLog.slice(processed.current);
      processed.current = total;
      eventsToAnims(view, fresh as GameEvent[], prevViewRef.current);
    } else if (total < processed.current) {
      processed.current = total; // log trimmed
    }
    prevViewRef.current = view;
  }, [seq, view]);
  return null;
}

export function AnimLayer() {
  const [alive, setAlive] = useState<Anim[]>([]);
  const view = useGame((s) => s.view);
  const tomatoFlights = useGame((s) => s.ui.tomatoFlights);

  useEffect(() => {
    const onUpdate = () => {
      setAlive([...anims]);
    };
    listeners.add(onUpdate);
    setAlive([...anims]);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  useFrame(() => {
    const now = performance.now();
    let pruned = false;
    for (let i = anims.length - 1; i >= 0; i--) {
      if (now - anims[i]!.start > anims[i]!.duration + 60) {
        anims.splice(i, 1);
        pruned = true;
      }
    }
    if (pruned) {
      queueMicrotask(() => setAlive([...anims]));
    }
  });

  return (
    <group>
      {alive.map((anim) => (
        <Ghost key={anim.id} anim={anim} />
      ))}
      {view &&
        tomatoFlights.map((flight) => (
          <TomatoFlightGhost key={flight.id} flight={flight} view={view} />
        ))}
    </group>
  );
}

function TomatoFlightGhost({ flight, view }: { flight: TomatoFlight; view: PlayerView }) {
  const groupRef = useRef<THREE.Group>(null);
  const landedRef = useRef(false);
  const { invalidate } = useThree();
  const fromPos = useMemo<[number, number, number]>(
    () => worldOfHero(view, flight.from) ?? [0, 30, 300],
    [view, flight.from],
  );
  const toPos = useMemo<[number, number, number]>(
    () => worldOfHero(view, flight.target) ?? [0, 30, -300],
    [view, flight.target],
  );
  const duration = 520;

  useEffect(() => {
    invalidate();
    soundEngine.playTomatoThrow();
  }, [invalidate]);

  useFrame(() => {
    if (!groupRef.current) return;
    const t = Math.min(1, Math.max(0, (performance.now() - flight.startedAt) / duration));
    const x = THREE.MathUtils.lerp(fromPos[0], toPos[0], t);
    const z = THREE.MathUtils.lerp(fromPos[2], toPos[2], t);
    const arc = Math.sin(t * Math.PI) * 180;
    const y = 35 + arc;
    groupRef.current.position.set(x, y, z);
    groupRef.current.rotation.x += 0.22;
    groupRef.current.rotation.z += 0.16;

    if (t < 1) {
      invalidate();
    } else if (!landedRef.current) {
      landedRef.current = true;
      removeTomatoFlight(flight.id);
      if (flight.target === view.me) {
        addTomatoSplat();
        addCameraTrauma(0.22);
      }
      soundEngine.playTomatoSplat();
    }
  });

  return (
    <group ref={groupRef} position={[fromPos[0], 35, fromPos[2]]} raycast={NO_RAYCAST}>
      <mesh>
        <sphereGeometry args={[15, 14, 14]} />
        <meshLambertMaterial color="#e53e3e" />
      </mesh>
      <mesh position={[0, 14, 0]}>
        <cylinderGeometry args={[2, 4, 6, 6]} />
        <meshLambertMaterial color="#2f855a" />
      </mesh>
    </group>
  );
}

function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function Ghost({ anim }: { anim: Anim }) {
  if (anim.kind === 'fly') return <FlyGhost anim={anim} />;
  if (anim.kind === 'number') return <NumberGhost anim={anim} />;
  if (anim.kind === 'burst') return <BurstGhost anim={anim} />;
  return <FlashGhost anim={anim} />;
}

function FlyGhost({ anim }: { anim: Anim }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const texture = useMemo(() => (anim.cardId ? cardTexture(anim.cardId) : null), [anim.cardId]);

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const now = performance.now();
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
    const e = ease(t);
    meshRef.current.position.set(
      anim.from[0] + (anim.to[0] - anim.from[0]) * e,
      anim.from[1] + (anim.to[1] - anim.from[1]) * e + Math.sin(Math.PI * t) * 90,
      anim.from[2] + (anim.to[2] - anim.from[2]) * e,
    );
    meshRef.current.rotation.set(-Math.PI / 2 + Math.sin(t * Math.PI) * 0.7, 0, 0);
    matRef.current.opacity = 1 - Math.max(0, t - 0.8) * 5;
  });

  if (!texture) return null;

  return (
    <mesh ref={meshRef} position={anim.from} raycast={NO_RAYCAST}>
      <planeGeometry args={[CARD_W, CARD_H]} />
      <meshBasicMaterial ref={matRef} map={texture} transparent opacity={1} />
    </mesh>
  );
}

function NumberGhost({ anim }: { anim: Anim }) {
  const spriteRef = useRef<THREE.Sprite>(null);
  const matRef = useRef<THREE.SpriteMaterial>(null);
  const texture = useMemo(() => textSprite(anim.text ?? '', anim.color ?? '#ffffff'), [anim.text, anim.color]);

  useFrame(() => {
    if (!spriteRef.current || !matRef.current) return;
    const now = performance.now();
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
    const e = ease(t);
    spriteRef.current.position.set(
      anim.from[0] + (anim.to[0] - anim.from[0]) * e,
      anim.from[1] + (anim.to[1] - anim.from[1]) * e,
      anim.from[2] + (anim.to[2] - anim.from[2]) * e,
    );
    matRef.current.opacity = Math.max(0, 1 - t * t);
  });

  return (
    <sprite
      ref={spriteRef}
      position={anim.from}
      scale={[256 * SPRITE_SCALE * 2, 128 * SPRITE_SCALE * 2, 1]}
      raycast={NO_RAYCAST}
    >
      <spriteMaterial ref={matRef} map={texture} transparent opacity={1} />
    </sprite>
  );
}

function FlashGhost({ anim }: { anim: Anim }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);

  useFrame(() => {
    if (!meshRef.current || !matRef.current) return;
    const now = performance.now();
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
    matRef.current.opacity = 0.5 * (1 - t);
  });

  return (
    <mesh ref={meshRef} position={[anim.from[0], 2, anim.from[2]]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
      <planeGeometry args={[130, 170]} />
      <meshBasicMaterial ref={matRef} color={anim.color ?? '#ffffff'} transparent opacity={0.5} />
    </mesh>
  );
}

function BurstGhost({ anim }: { anim: Anim }) {
  const spriteRef = useRef<THREE.Sprite>(null);
  const matRef = useRef<THREE.SpriteMaterial>(null);
  const texture = useMemo(
    () => comicBurstSprite(anim.text ?? 'POW!', anim.color ?? '#ffe033', '#e62429'),
    [anim.text, anim.color],
  );

  useFrame(() => {
    if (!spriteRef.current || !matRef.current) return;
    const now = performance.now();
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
    // Pop curve: pops up to 1.35x scale quickly, then settles and fades
    const s = t < 0.22 ? 0.4 + (t / 0.22) * 0.95 : Math.max(0.7, 1.35 - (t - 0.22) * 0.6);
    const baseSize = 220 * SPRITE_SCALE * 2.2;
    spriteRef.current.scale.set(baseSize * s, baseSize * s, 1);
    matRef.current.opacity = Math.max(0, 1 - Math.pow(t, 2.2));
  });

  return (
    <sprite
      ref={spriteRef}
      position={[anim.from[0], anim.from[1] + 15, anim.from[2]]}
      raycast={NO_RAYCAST}
    >
      <spriteMaterial ref={matRef} map={texture} transparent opacity={1} />
    </sprite>
  );
}

export function hasActiveAnims(): boolean {
  return anims.length > 0;
}
