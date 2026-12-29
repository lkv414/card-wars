import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { PlayerView } from '@card-wars/protocol';
import {
  CARD_H,
  CARD_W,
  NO_RAYCAST,
  getLiveDeckWorld,
  getLiveDiscardWorld,
  getLiveWorldOfSlot,
  handWorldPos,
  worldOfHero,
  worldOfInstance,
} from '../../../../game/scene/layout';
import { cardTexture, textSprite } from '../../../../game/scene/textures';
import { addCameraTrauma } from '../../../../game/scene/cameraTrauma';
import { soundEngine } from '../../../../sound/SoundEngine';
import { useConnectionStore } from '../../../stores';

interface AnimItem {
  id: number;
  kind: 'fly' | 'number' | 'ring' | 'spell';
  cardId?: string;
  text?: string;
  color?: string;
  maxScale?: number;
  from: [number, number, number];
  to: [number, number, number];
  start: number;
  duration: number;
}

const FLY_CARD_GEO = new THREE.BoxGeometry(CARD_W, 1.4, CARD_H);
const SPELL_CARD_GEO = new THREE.BoxGeometry(CARD_W * 1.15, 1.8, CARD_H * 1.15);
const RING_VFX_GEO = new THREE.RingGeometry(18, 28, 24);

function worldPan(pos: [number, number, number] | null | undefined): number {
  if (!pos) return 0;
  return Math.max(-0.8, Math.min(0.8, pos[0] / 620));
}

/**
 * Lightweight event-driven 3D animations & spatial SFX driven exclusively by
 * `useConnectionStore.eventsLog`. Zero legacy `src/store.ts` dependencies.
 */
export function AnimLayerV4({ view }: { view: PlayerView }) {
  const invalidate = useThree((s) => s.invalidate);
  const eventsLog = useConnectionStore((s) => s.eventsLog);
  const lastEventsSeq = useConnectionStore((s) => s.lastEventsSeq);

  const seenSeqRef = useRef<number>(lastEventsSeq);
  const animIdRef = useRef<number>(1);
  const itemsRef = useRef<AnimItem[]>([]);
  const meshMapRef = useRef<Map<number, THREE.Object3D>>(new Map());
  const [, setVersion] = useState(0);

  useEffect(() => {
    const delta = lastEventsSeq - seenSeqRef.current;
    if (delta <= 0) return;
    seenSeqRef.current = lastEventsSeq;

    const fresh = eventsLog.slice(Math.max(0, eventsLog.length - delta));
    const now = performance.now();
    let added = false;

    const pushRing = (
      pos: [number, number, number],
      color: string,
      duration: number,
      maxScale: number,
    ) => {
      itemsRef.current.push({
        id: animIdRef.current++,
        kind: 'ring',
        color,
        maxScale,
        from: pos,
        to: pos,
        start: now,
        duration,
      });
      added = true;
    };

    for (const ev of fresh) {
      if (ev.type === 'turn_started') {
        soundEngine.playTurnStart(ev.player === view.me);
      } else if (ev.type === 'phase_changed') {
        if (ev.phase === 'combat') soundEngine.playGong();
      } else if (ev.type === 'card_played') {
        const from = handWorldPos(view, 'self');
        const to =
          getLiveWorldOfSlot(view, ev.player, ev.zone, ev.slot) ?? [0, 8, 0];
        itemsRef.current.push({
          id: animIdRef.current++,
          kind: 'fly',
          cardId: ev.cardId,
          from,
          to: [to[0], 14, to[2]],
          start: now,
          duration: 360,
        });
        soundEngine.playCardPlay(worldPan(to));
        added = true;
      } else if (ev.type === 'companion_played') {
        const to = worldOfHero(view, ev.player);
        soundEngine.playCardPlay(worldPan(to));
      } else if (ev.type === 'spell_cast') {
        itemsRef.current.push({
          id: animIdRef.current++,
          kind: 'spell',
          cardId: ev.cardId,
          from: [0, 52, 0],
          to: [0, 128, 0],
          start: now,
          duration: 780,
        });
        pushRing([0, 12, 0], '#c084fc', 540, 5.5);
        soundEngine.playSpellCast(0);
      } else if (ev.type === 'card_drawn') {
        const from = getLiveDeckWorld(view, ev.player) ?? [0, 8, 0];
        const to = handWorldPos(view, 'self');
        itemsRef.current.push({
          id: animIdRef.current++,
          kind: 'fly',
          from,
          to,
          start: now,
          duration: 340,
        });
        soundEngine.playCardDraw(worldPan(from));
        added = true;
      } else if (ev.type === 'card_discarded') {
        soundEngine.playCardDiscard(worldPan(getLiveDiscardWorld(view, ev.player)));
      } else if (ev.type === 'damage_dealt') {
        const pos = ev.targetInstanceId
          ? worldOfInstance(view, ev.targetInstanceId)
          : ev.targetPlayer
            ? worldOfHero(view, ev.targetPlayer)
            : null;
        if (ev.absorbedByShield > 0) {
          if (pos) {
            pushRing([pos[0], 14, pos[2]], '#38bdf8', 420, 3.2);
            itemsRef.current.push({
              id: animIdRef.current++,
              kind: 'number',
              text: '🛡',
              color: '#7dd3fc',
              from: [pos[0], 46, pos[2]],
              to: [pos[0], 98, pos[2]],
              start: now,
              duration: 700,
            });
            added = true;
          }
          soundEngine.playShield(worldPan(pos));
        }
        if (ev.toTarget > 0) {
          if (pos) {
            itemsRef.current.push({
              id: animIdRef.current++,
              kind: 'number',
              text: `-${ev.toTarget}`,
              color: '#ff6b57',
              from: [pos[0], 42, pos[2]],
              to: [pos[0], 110, pos[2]],
              start: now,
              duration: 900,
            });
            pushRing(
              [pos[0], 14, pos[2]],
              '#ff6b57',
              380,
              Math.min(4.2, 2.2 + ev.toTarget * 0.25),
            );
            if (ev.toTarget >= 4 || ev.targetPlayer) {
              addCameraTrauma(Math.min(0.65, 0.22 + ev.toTarget * 0.05));
            }
            added = true;
          }
          if (ev.targetPlayer) soundEngine.playHeroDamage(ev.toTarget, worldPan(pos));
          else soundEngine.playAttackHit(ev.toTarget, worldPan(pos));
        }
      } else if (ev.type === 'creature_healed' && ev.amount > 0) {
        const pos = worldOfInstance(view, ev.instanceId);
        if (pos) {
          itemsRef.current.push({
            id: animIdRef.current++,
            kind: 'number',
            text: `+${ev.amount}`,
            color: '#4ade80',
            from: [pos[0], 42, pos[2]],
            to: [pos[0], 108, pos[2]],
            start: now,
            duration: 850,
          });
          added = true;
        }
        soundEngine.playHeal(worldPan(pos));
      } else if (ev.type === 'lives_changed' && ev.delta > 0) {
        soundEngine.playHeal(worldPan(worldOfHero(view, ev.player)));
      } else if (ev.type === 'creature_destroyed') {
        const pos = worldOfInstance(view, ev.instanceId) ?? getLiveDiscardWorld(view, view.me);
        if (pos) {
          itemsRef.current.push({
            id: animIdRef.current++,
            kind: 'number',
            text: '✕',
            color: '#fca5a5',
            from: [pos[0], 30, pos[2]],
            to: [pos[0], 95, pos[2]],
            start: now,
            duration: 650,
          });
          pushRing([pos[0], 12, pos[2]], '#f87171', 520, 3.8);
          addCameraTrauma(0.28);
          added = true;
        }
        soundEngine.playCreatureDestroyed(worldPan(pos));
      } else if (ev.type === 'floop_used') {
        const pos = worldOfInstance(view, ev.instanceId);
        if (pos) {
          pushRing([pos[0], 12, pos[2]], '#f5b841', 460, 3.2);
        }
        soundEngine.playFloop(worldPan(pos));
      } else if (ev.type === 'hero_ability_used') {
        const pos = worldOfHero(view, ev.player);
        if (pos) {
          pushRing([pos[0], 14, pos[2]], '#f5b841', 520, 3.6);
        }
        soundEngine.playHeroAbility(worldPan(pos));
      } else if (ev.type === 'land_changed') {
        const pos = getLiveWorldOfSlot(view, ev.player, ev.zone, 'creature');
        if (ev.change === 'frozen' || ev.change === 'ice_added') {
          if (pos) pushRing([pos[0], 10, pos[2]], '#7dd3fc', 520, 3.4);
          soundEngine.playFreeze(worldPan(pos));
        } else if (ev.change === 'flipped' || ev.change === 'unflipped') {
          soundEngine.playLandFlip(worldPan(pos));
        }
      } else if (ev.type === 'burn_changed' && ev.burnTokens > 0) {
        const pos = ev.instanceId
          ? worldOfInstance(view, ev.instanceId)
          : ev.player
            ? worldOfHero(view, ev.player)
            : null;
        if (pos) pushRing([pos[0], 14, pos[2]], '#fb923c', 460, 3.0);
        soundEngine.playBurn(worldPan(pos));
      } else if (ev.type === 'shield_changed' && ev.shield > 0) {
        const pos = worldOfInstance(view, ev.instanceId);
        if (pos) pushRing([pos[0], 14, pos[2]], '#38bdf8', 420, 3.0);
        soundEngine.playShield(worldPan(pos));
      } else if (ev.type === 'coin_flipped') {
        soundEngine.playCoinFlip();
      } else if (ev.type === 'dice_rolled') {
        soundEngine.playDiceRoll();
      } else if (ev.type === 'match_finished') {
        if (ev.winners.includes(view.me)) soundEngine.playVictoryFanfare();
        else soundEngine.playDefeatSound();
      }
    }

    if (itemsRef.current.length > 32) {
      itemsRef.current = itemsRef.current.slice(-32);
    }
    if (added) {
      setVersion((v) => v + 1);
      invalidate();
    }
  }, [eventsLog, invalidate, lastEventsSeq, view]);

  useFrame(() => {
    const list = itemsRef.current;
    if (list.length === 0) return;

    const now = performance.now();
    let expired = false;
    let stillActive = false;

    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i]!;
      const t = (now - item.start) / item.duration;
      if (t >= 1) {
        meshMapRef.current.delete(item.id);
        list.splice(i, 1);
        expired = true;
        continue;
      }
      stillActive = true;
      const clamped = Math.max(0, t);
      const ease = 1 - Math.pow(1 - clamped, 3);
      const obj = meshMapRef.current.get(item.id);
      if (!obj) continue;

      if (item.kind === 'ring') {
        const sc = THREE.MathUtils.lerp(0.6, item.maxScale ?? 3.2, ease);
        obj.scale.set(sc, sc, 1);
        const mat = (obj as THREE.Mesh).material;
        if (mat instanceof THREE.MeshBasicMaterial) {
          mat.opacity = Math.max(0, (1 - clamped) * 0.85);
        }
        continue;
      }

      const x = THREE.MathUtils.lerp(item.from[0], item.to[0], ease);
      const y =
        THREE.MathUtils.lerp(item.from[1], item.to[1], ease) +
        (item.kind === 'fly' ? Math.sin(clamped * Math.PI) * 90 : 0);
      const z = THREE.MathUtils.lerp(item.from[2], item.to[2], ease);
      obj.position.set(x, y, z);

      if (item.kind === 'number') {
        const s = 0.8 + (1 - clamped) * 0.45;
        obj.scale.set(58 * s, 29 * s, 1);
      } else if (item.kind === 'spell') {
        const pop = clamped < 0.25 ? THREE.MathUtils.lerp(0.65, 1.12, clamped / 0.25) : THREE.MathUtils.lerp(1.12, 0.25, Math.max(0, (clamped - 0.65) / 0.35));
        obj.scale.setScalar(pop);
        obj.rotation.set(0, Math.sin(clamped * Math.PI) * 0.18, 0);
      } else {
        obj.rotation.set(0, Math.sin(clamped * Math.PI) * 0.2, 0);
      }
    }

    if (expired) setVersion((v) => v + 1);
    if (stillActive) invalidate();
  });

  if (itemsRef.current.length === 0) return null;

  return (
    <group raycast={NO_RAYCAST}>
      {itemsRef.current.map((item) => {
        if (item.kind === 'ring') {
          return (
            <mesh
              key={item.id}
              ref={(o) => {
                if (o) meshMapRef.current.set(item.id, o);
                else meshMapRef.current.delete(item.id);
              }}
              position={item.from}
              rotation={[-Math.PI / 2, 0, 0]}
              geometry={RING_VFX_GEO}
              raycast={NO_RAYCAST}
            >
              <meshBasicMaterial
                color={item.color ?? '#f5b841'}
                transparent
                opacity={0.85}
                side={THREE.DoubleSide}
                depthWrite={false}
              />
            </mesh>
          );
        }
        if (item.kind === 'spell') {
          return (
            <mesh
              key={item.id}
              ref={(o) => {
                if (o) meshMapRef.current.set(item.id, o);
                else meshMapRef.current.delete(item.id);
              }}
              position={item.from}
              geometry={SPELL_CARD_GEO}
              raycast={NO_RAYCAST}
            >
              <meshLambertMaterial
                map={item.cardId ? cardTexture(item.cardId) : undefined}
                color="#ffffff"
              />
            </mesh>
          );
        }
        if (item.kind === 'fly') {
          return (
            <mesh
              key={item.id}
              ref={(o) => {
                if (o) meshMapRef.current.set(item.id, o);
                else meshMapRef.current.delete(item.id);
              }}
              position={item.from}
              geometry={FLY_CARD_GEO}
              raycast={NO_RAYCAST}
            >
              <meshLambertMaterial
                map={item.cardId ? cardTexture(item.cardId) : undefined}
                color={item.cardId ? '#ffffff' : '#2a3748'}
              />
            </mesh>
          );
        }
        return (
          <sprite
            key={item.id}
            ref={(o) => {
              if (o) meshMapRef.current.set(item.id, o);
              else meshMapRef.current.delete(item.id);
            }}
            position={item.from}
            scale={[58, 29, 1]}
            raycast={NO_RAYCAST}
          >
            <spriteMaterial map={textSprite(item.text ?? '', item.color ?? '#ffffff')} transparent />
          </sprite>
        );
      })}
    </group>
  );
}
