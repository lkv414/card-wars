import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PlayerView } from '@card-wars/protocol';
import { useGame } from '../../store';
import { NO_RAYCAST, worldOfSlot } from './layout';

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

function drawHeartGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy + r * 0.72);
  ctx.bezierCurveTo(cx - r * 1.15, cy + r * 0.05, cx - r * 0.95, cy - r * 0.85, cx, cy - r * 0.28);
  ctx.bezierCurveTo(cx + r * 0.95, cy - r * 0.85, cx + r * 1.15, cy + r * 0.05, cx, cy + r * 0.72);
  ctx.closePath();
  ctx.fillStyle = '#fca5a5';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.stroke();
  ctx.restore();
}

function drawSkullGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy - r * 0.12, r * 0.62, Math.PI * 0.8, Math.PI * 2.2);
  ctx.lineTo(cx + r * 0.36, cy + r * 0.58);
  ctx.lineTo(cx - r * 0.36, cy + r * 0.58);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.arc(cx - r * 0.22, cy - r * 0.08, r * 0.14, 0, Math.PI * 2);
  ctx.arc(cx + r * 0.22, cy - r * 0.08, r * 0.14, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function createForecastBadgeTexture(
  text: string,
  lethal: boolean,
  isFace = false,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 256, 96);
  ctx.beginPath();
  ctx.roundRect(6, 6, 244, 84, 18);
  ctx.fillStyle = lethal ? 'rgba(185, 28, 28, 0.94)' : 'rgba(30, 41, 59, 0.92)';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = lethal ? '#fca5a5' : '#fb923c';
  ctx.stroke();

  let centerX = 128;
  if (isFace && lethal) {
    drawHeartGlyph(ctx, 50, 48, 16);
    drawSkullGlyph(ctx, 206, 48, 15);
  } else if (isFace) {
    drawHeartGlyph(ctx, 64, 48, 16);
    centerX = 146;
  } else if (lethal) {
    drawSkullGlyph(ctx, 192, 48, 15);
    centerX = 104;
  }

  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.strokeText(text, centerX, 50, 140);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, centerX, 50, 140);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function ForecastIndicator({ item }: { item: ForecastItem }) {
  const badgeTexture = useMemo(() => {
    return createForecastBadgeTexture(`-${item.damage}`, item.targetDies, item.isFace);
  }, [item.isFace, item.targetDies, item.damage]);

  const attackerBadgeTexture = useMemo(() => {
    if (!item.attackerDies) return null;
    return createForecastBadgeTexture(`-${item.retaliationDamage}`, true, false);
  }, [item.attackerDies, item.retaliationDamage]);

  useEffect(() => {
    return () => {
      badgeTexture.dispose();
      attackerBadgeTexture?.dispose();
    };
  }, [badgeTexture, attackerBadgeTexture]);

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
    <group>
      {/* Стрела атаки между противоположными зонами (+Z в группе смотрит точно от startPos к endPos) */}
      <group position={[midX, 14, midZ]} rotation={[0, angle, 0]}>
        <mesh position={[0, 0, -6]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[6, shaftLen]} />
          <meshBasicMaterial color={color} transparent opacity={0.88} side={THREE.DoubleSide} />
        </mesh>
        <mesh position={[0, 0, len / 2 - 18]} rotation={[Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <coneGeometry args={[10, 22, 4]} />
          <meshBasicMaterial color={color} transparent opacity={0.92} />
        </mesh>
      </group>
      {/* Бейдж цели: рассчитанный урон и значок черепа при смерти */}
      <sprite position={[endPos[0], 28, endPos[2]]} scale={[125, 47, 1]} raycast={NO_RAYCAST}>
        <spriteMaterial map={badgeTexture} transparent />
      </sprite>
      {/* Бейдж атакующего, если тот погибает от одновременной контратаки */}
      {attackerBadgeTexture && (
        <sprite position={[startPos[0], 28, startPos[2]]} scale={[110, 42, 1]} raycast={NO_RAYCAST}>
          <spriteMaterial map={attackerBadgeTexture} transparent />
        </sprite>
      )}
    </group>
  );
}

export function CombatForecastLayer({ view }: { view: PlayerView }) {
  const forecastHover = useGame((s) => s.ui.combatForecastHover);
  const hoveredCreature = useGame((s) => s.ui.hoveredCreatureInstanceId);

  const items = useMemo<ForecastItem[]>(() => {
    if (!forecastHover && !hoveredCreature) return [];
    if (view.status !== 'running') return [];
    if (!view.combatForecast || view.combatForecast.length === 0) return [];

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
