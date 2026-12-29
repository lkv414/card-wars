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
  kind: 'fly' | 'number';
  cardId?: string;
  text?: string;
  color?: string;
  from: [number, number, number];
  to: [number, number, number];
  start: number;
  duration: number;
}

const FLY_CARD_GEO = new THREE.BoxGeometry(CARD_W, 1.4, CARD_H);

function worldPan(pos: [number, number, number] | null | undefined): number {
  if (!pos) return 0;
  return Math.max(-0.8, Math.min(0.8, pos[0] / 620));
}

/**
 * Lightweight event-driven 3D animations driven exclusively by `useConnectionStore.eventsLog`.
 * Zero legacy `src/store.ts` dependencies.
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
          addCameraTrauma(0.28);
          added = true;
        }
        soundEngine.playCreatureDestroyed(worldPan(pos));
      } else if (ev.type === 'floop_used') {
        soundEngine.playFloop(worldPan(worldOfInstance(view, ev.instanceId)));
      } else if (ev.type === 'hero_ability_used') {
        soundEngine.playHeroAbility(worldPan(worldOfHero(view, ev.player)));
      } else if (ev.type === 'land_changed') {
        const pos = getLiveWorldOfSlot(view, ev.player, ev.zone, 'creature');
        if (ev.change === 'frozen' || ev.change === 'ice_added') {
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
        soundEngine.playBurn(worldPan(pos));
      } else if (ev.type === 'shield_changed' && ev.shield > 0) {
        soundEngine.playShield(worldPan(worldOfInstance(view, ev.instanceId)));
      } else if (ev.type === 'coin_flipped') {
        soundEngine.playCoinFlip();
      } else if (ev.type === 'dice_rolled') {
        soundEngine.playDiceRoll();
      } else if (ev.type === 'match_finished') {
        if (ev.winners.includes(view.me)) soundEngine.playVictoryFanfare();
        else soundEngine.playDefeatSound();
      }
    }

    if (itemsRef.current.length > 24) {
      itemsRef.current = itemsRef.current.slice(-24);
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
      const x = THREE.MathUtils.lerp(item.from[0], item.to[0], ease);
      const y =
        THREE.MathUtils.lerp(item.from[1], item.to[1], ease) +
        (item.kind === 'fly' ? Math.sin(clamped * Math.PI) * 90 : 0);
      const z = THREE.MathUtils.lerp(item.from[2], item.to[2], ease);
      obj.position.set(x, y, z);
      if (item.kind === 'number') {
        const s = 0.8 + (1 - clamped) * 0.45;
        obj.scale.set(58 * s, 29 * s, 1);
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
      {itemsRef.current.map((item) =>
        item.kind === 'fly' ? (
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
        ) : (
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
        ),
      )}
    </group>
  );
}
