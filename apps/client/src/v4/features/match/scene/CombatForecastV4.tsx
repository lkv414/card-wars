import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PlayerView } from '@card-wars/protocol';
import { NO_RAYCAST, worldOfSlot } from '../../../../game/scene/layout';
import { useMatchUiStore } from '../../../stores';

interface ForecastItem {
  key: string;
  startPos: [number, number, number];
  endPos: [number, number, number];
  damage: number;
  targetDies: boolean;
  attackerDies: boolean;
  retaliationDamage: number;
  isFace: boolean;
}

function createForecastBadgeTexture(text: string, lethal: boolean, isFace: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 96);
  ctx.beginPath();
  ctx.roundRect(6, 6, 244, 84, 18);
  ctx.fillStyle = lethal ? 'rgba(185, 28, 28, 0.94)' : 'rgba(34, 32, 30, 0.92)';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = lethal ? '#fca5a5' : '#EE8B5E';
  ctx.stroke();

  const label = `${isFace ? '♥ ' : ''}${text}${lethal ? ' ✕' : ''}`;
  ctx.font = 'bold 42px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fffdf9';
  ctx.fillText(label, 128, 50, 212);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function ForecastIndicator({ item }: { item: ForecastItem }) {
  const badgeTex = useMemo(
    () => createForecastBadgeTexture(`-${item.damage}`, item.targetDies, item.isFace),
    [item.damage, item.isFace, item.targetDies],
  );
  const attackerTex = useMemo(
    () => (item.attackerDies ? createForecastBadgeTexture(`-${item.retaliationDamage}`, true, false) : null),
    [item.attackerDies, item.retaliationDamage],
  );

  useEffect(() => {
    return () => {
      badgeTex.dispose();
      attackerTex?.dispose();
    };
  }, [attackerTex, badgeTex]);

  const { startPos, endPos } = item;
  const dx = endPos[0] - startPos[0];
  const dz = endPos[2] - startPos[2];
  const len = Math.max(10, Math.hypot(dx, dz));
  const angle = Math.atan2(dx, dz);
  const midX = (startPos[0] + endPos[0]) / 2;
  const midZ = (startPos[2] + endPos[2]) / 2;
  const color = item.targetDies ? '#ef4444' : '#f97316';
  const shaftLen = Math.max(10, len - 36);

  return (
    <group raycast={NO_RAYCAST}>
      <group position={[midX, 16, midZ]} rotation={[0, angle, 0]}>
        <mesh position={[0, 0, -6]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[6, shaftLen]} />
          <meshBasicMaterial color={color} transparent opacity={0.88} side={THREE.DoubleSide} />
        </mesh>
        <mesh position={[0, 0, len / 2 - 18]} rotation={[Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <coneGeometry args={[10, 22, 4]} />
          <meshBasicMaterial color={color} transparent opacity={0.92} />
        </mesh>
      </group>
      <sprite position={[endPos[0], 30, endPos[2]]} scale={[120, 45, 1]} raycast={NO_RAYCAST}>
        <spriteMaterial map={badgeTex} transparent />
      </sprite>
      {attackerTex && (
        <sprite position={[startPos[0], 30, startPos[2]]} scale={[106, 40, 1]} raycast={NO_RAYCAST}>
          <spriteMaterial map={attackerTex} transparent />
        </sprite>
      )}
    </group>
  );
}

export function CombatForecastV4({ view }: { view: PlayerView }) {
  const forecastHover = useMatchUiStore((s) => s.combatForecastHover);
  const hoveredCreature = useMatchUiStore((s) => s.hoveredCreatureId);

  const items = useMemo<ForecastItem[]>(() => {
    if (!forecastHover && !hoveredCreature) return [];
    if (view.status !== 'running' || !view.combatForecast?.length) return [];

    const list: ForecastItem[] = [];
    for (const entry of view.combatForecast) {
      if (hoveredCreature && entry.attackerInstanceId !== hoveredCreature) continue;
      const startPos = worldOfSlot(view, view.me, entry.attackerZone, 'creature');
      const endPos = worldOfSlot(view, entry.defenderPlayer, entry.defenderZone, 'creature');
      if (!startPos || !endPos) continue;
      list.push({
        key: entry.defenderInstanceId
          ? `${entry.attackerInstanceId}->${entry.defenderInstanceId}`
          : `${entry.attackerInstanceId}->face-${entry.defenderPlayer}`,
        startPos,
        endPos,
        damage: entry.damage,
        targetDies: entry.targetDies,
        attackerDies: entry.attackerDies,
        retaliationDamage: entry.retaliationDamage,
        isFace: entry.isFace,
      });
    }
    return list;
  }, [forecastHover, hoveredCreature, view]);

  if (items.length === 0) return null;

  return (
    <group>
      {items.map((item) => (
        <ForecastIndicator key={item.key} item={item} />
      ))}
    </group>
  );
}
