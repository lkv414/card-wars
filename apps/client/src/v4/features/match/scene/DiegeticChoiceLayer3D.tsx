import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { LandType } from '@card-wars/content';
import type { DamageDistributionView, PlayerView, TargetChoice } from '@card-wars/protocol';
import { LAND_META } from '../../../../decks/landImages';
import type { TargetAsk } from '../../../../game/targeting';
import {
  NO_RAYCAST,
  worldOfHero,
  worldOfInstance,
} from '../../../../game/scene/layout';
import { registerTextureDisposer } from '../../../../game/scene/textures';
import { boardRaycastRef } from '../boardRaycastRef';

const PLATE_GEO = new THREE.PlaneGeometry(78, 30);
const NUM_PLATE_GEO = new THREE.PlaneGeometry(34, 30);
const STEP_BTN_GEO = new THREE.PlaneGeometry(24, 24);
const AIM_SEGMENTS = 24;

const plateCache = new Map<string, THREE.CanvasTexture>();
registerTextureDisposer(() => {
  for (const tex of plateCache.values()) tex.dispose();
  plateCache.clear();
});

function getPlateTexture(label: string, bg: string, border: string, width = 256): THREE.CanvasTexture {
  const key = `${width}:${bg}:${border}:${label}`;
  const cached = plateCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, width, 96);
  ctx.beginPath();
  ctx.roundRect(6, 8, width - 12, 80, 20);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = border;
  ctx.stroke();

  ctx.fillStyle = '#fffdf9';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, width / 2, 50, width - 28);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  plateCache.set(key, tex);
  return tex;
}

const BOARD_TARGET_KINDS = new Set([
  'own_creature',
  'opponent_creature',
  'any_creature',
  'lane_creature',
  'lane_opponent_creature',
  'adjacent_creature',
  'adjacent_any_creature',
  'own_building',
  'opponent_building',
  'any_building',
  'lane_building',
  'opponent_player',
  'any_player',
  'creature_or_player',
  'landscape',
  'own_landscape',
  'lane_landscape',
]);

function BillboardPlate({
  position,
  label,
  bg,
  border,
  compact = false,
  onClick,
}: {
  position: [number, number, number];
  label: string;
  bg: string;
  border: string;
  compact?: boolean;
  onClick: () => void;
}) {
  const { camera, invalidate } = useThree();
  const meshRef = useRef<THREE.Mesh>(null);
  const tex = useMemo(
    () => getPlateTexture(label, bg, border, compact ? 128 : 256),
    [bg, border, compact, label],
  );

  useFrame(() => {
    if (meshRef.current) {
      meshRef.current.quaternion.copy(camera.quaternion);
    }
  });

  return (
    <mesh
      ref={meshRef}
      position={position}
      geometry={compact ? NUM_PLATE_GEO : PLATE_GEO}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
        invalidate();
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'auto';
        invalidate();
      }}
    >
      <meshBasicMaterial map={tex} transparent side={THREE.DoubleSide} depthTest={false} />
    </mesh>
  );
}

/**
 * 3D Diegetic Choice Layer:
 * - Bezier aiming arc from source card/hero to cursor/finger for board targets
 * - Floating clickable 3D plates above source card for optional / heal_or_damage / choose_option (<=5) / amount (<=6)
 * - Direct 3D `-` / `+` buttons beside each creature during `damage_distribution`
 */
export function DiegeticChoiceLayer3D({
  view,
  activeAsk,
  sourceInstanceId,
  damageDistSpec,
  damageDraft,
  onPickTarget,
  onResolveOptional,
  onAdjustDamage,
}: {
  view: PlayerView;
  activeAsk: TargetAsk | null;
  sourceInstanceId: string | null;
  damageDistSpec: DamageDistributionView | null;
  damageDraft: Record<string, number> | null;
  onPickTarget: (choice: TargetChoice) => void;
  onResolveOptional: (proceed: boolean) => void;
  onAdjustDamage: (instanceId: string, delta: number) => void;
}) {
  const { invalidate } = useThree();

  const sourceAnchor = useMemo<[number, number, number]>(() => {
    if (sourceInstanceId) {
      const pos = worldOfInstance(view, sourceInstanceId);
      if (pos) return [pos[0], 48, pos[2]];
    }
    const heroPos = worldOfHero(view, view.me);
    return heroPos ? [heroPos[0], 68, heroPos[2]] : [0, 60, 120];
  }, [sourceInstanceId, view]);

  const showAimArc = Boolean(activeAsk && BOARD_TARGET_KINDS.has(activeAsk.kind));

  const arcGeometry = useMemo(() => {
    const positions = new Float32Array((AIM_SEGMENTS + 1) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return geo;
  }, []);

  const lineObj = useMemo(() => {
    const mat = new THREE.LineBasicMaterial({ color: '#EE8B5E', linewidth: 2 });
    return new THREE.Line(arcGeometry, mat);
  }, [arcGeometry]);

  const ringRef = useRef<THREE.Mesh>(null);

  useEffect(() => {
    return () => {
      arcGeometry.dispose();
      (lineObj.material as THREE.Material).dispose();
    };
  }, [arcGeometry, lineObj]);

  // Update Bezier arc vertices imperatively when pointer moves (zero React re-renders)
  useFrame(() => {
    if (!showAimArc) return;
    const pt = boardRaycastRef.getPointerWorld();
    if (!pt) {
      lineObj.visible = false;
      if (ringRef.current) ringRef.current.visible = false;
      return;
    }
    lineObj.visible = true;
    const attr = arcGeometry.getAttribute('position') as THREE.BufferAttribute;
    const [sx, sy, sz] = sourceAnchor;
    const ex = pt.x;
    const ey = 10;
    const ez = pt.z;
    const mx = (sx + ex) / 2;
    const mz = (sz + ez) / 2;
    const dist = Math.hypot(ex - sx, ez - sz);
    const my = Math.max(sy, ey) + Math.min(180, 48 + dist * 0.25);

    for (let i = 0; i <= AIM_SEGMENTS; i++) {
      const t = i / AIM_SEGMENTS;
      const inv = 1 - t;
      const x = inv * inv * sx + 2 * inv * t * mx + t * t * ex;
      const y = inv * inv * sy + 2 * inv * t * my + t * t * ey;
      const z = inv * inv * sz + 2 * inv * t * mz + t * t * ez;
      attr.setXYZ(i, x, y, z);
    }
    attr.needsUpdate = true;
    if (ringRef.current) {
      ringRef.current.visible = true;
      ringRef.current.position.set(ex, 8, ez);
    }
  });

  useEffect(() => {
    if (!showAimArc) return;
    const onMove = (e: PointerEvent) => {
      const pt = boardRaycastRef.projectScreenToTable(e.clientX, e.clientY);
      boardRaycastRef.setPointerWorld(pt);
      invalidate();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      boardRaycastRef.setPointerWorld(null);
    };
  }, [invalidate, showAimArc]);

  const isMyOptional = Boolean(view.pending?.player === view.me && view.pending.kind === 'optional');

  const plates: Array<{
    key: string;
    label: string;
    bg: string;
    border: string;
    compact?: boolean;
    onClick: () => void;
  }> = [];

  if (isMyOptional) {
    plates.push(
      { key: 'yes', label: 'Да', bg: '#C64D22', border: '#F5F0E6', onClick: () => onResolveOptional(true) },
      { key: 'no', label: 'Нет', bg: '#35312D', border: '#A69F93', onClick: () => onResolveOptional(false) },
    );
  } else if (activeAsk?.kind === 'heal_or_damage') {
    plates.push(
      {
        key: 'heal',
        label: 'Лечение',
        bg: '#23533A',
        border: '#4ade80',
        onClick: () => onPickTarget({ kind: 'mode', mode: 'heal' }),
      },
      {
        key: 'damage',
        label: 'Урон',
        bg: '#8C2D19',
        border: '#EE8B5E',
        onClick: () => onPickTarget({ kind: 'mode', mode: 'damage' }),
      },
    );
  } else if (activeAsk?.kind === 'choose_option' && activeAsk.options && activeAsk.options.length <= 5) {
    activeAsk.options.forEach((opt, i) => {
      const displayOpt = LAND_META[opt as LandType]?.shortLabel ?? opt;
      plates.push({
        key: `opt-${i}`,
        label: displayOpt.length > 14 ? `${displayOpt.slice(0, 13)}…` : displayOpt,
        bg: '#2B2825',
        border: '#EE8B5E',
        onClick: () => onPickTarget({ kind: 'option', option: opt }),
      });
    });
  } else if (
    activeAsk?.kind === 'amount' &&
    activeAsk.min !== undefined &&
    activeAsk.max !== undefined &&
    activeAsk.max - activeAsk.min <= 6
  ) {
    for (let v = activeAsk.min; v <= activeAsk.max; v++) {
      plates.push({
        key: `amt-${v}`,
        label: String(v),
        bg: '#2B2825',
        border: '#EE8B5E',
        compact: true,
        onClick: () => onPickTarget({ kind: 'amount', value: v }),
      });
    }
  }

  const plateSpacing = plates.some((p) => !p.compact) ? 86 : 42;

  return (
    <group>
      {/* Aiming arc for board-target picks */}
      {showAimArc && (
        <group raycast={NO_RAYCAST}>
          <primitive object={lineObj} raycast={NO_RAYCAST} />
          <mesh ref={ringRef} visible={false} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <ringGeometry args={[12, 18, 24]} />
            <meshBasicMaterial color="#EE8B5E" transparent opacity={0.85} side={THREE.DoubleSide} />
          </mesh>
        </group>
      )}

      {/* Floating 3D choice plates directly above the source card/hero */}
      {plates.length > 0 && (
        <group>
          {plates.map((plate, i) => {
            const offsetX = (i - (plates.length - 1) / 2) * plateSpacing;
            return (
              <BillboardPlate
                key={plate.key}
                position={[sourceAnchor[0] + offsetX, sourceAnchor[1] + 54, sourceAnchor[2]]}
                label={plate.label}
                bg={plate.bg}
                border={plate.border}
                compact={plate.compact}
                onClick={plate.onClick}
              />
            );
          })}
        </group>
      )}

      {/* Direct 3D `-` / `+` buttons for damage_distribution */}
      {damageDistSpec && damageDraft && (
        <group>
          {damageDistSpec.targetIds.map((instanceId) => {
            const pos = worldOfInstance(view, instanceId);
            if (!pos) return null;
            return (
              <group key={instanceId} position={[pos[0], 44, pos[2]]}>
                <mesh
                  position={[-26, 0, 0]}
                  rotation={[-Math.PI / 3, 0, 0]}
                  geometry={STEP_BTN_GEO}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdjustDamage(instanceId, -1);
                  }}
                >
                  <meshBasicMaterial map={getPlateTexture('−', '#35312D', '#F5F0E6', 96)} transparent />
                </mesh>
                <mesh
                  position={[26, 0, 0]}
                  rotation={[-Math.PI / 3, 0, 0]}
                  geometry={STEP_BTN_GEO}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdjustDamage(instanceId, 1);
                  }}
                >
                  <meshBasicMaterial map={getPlateTexture('+', '#C64D22', '#F5F0E6', 96)} transparent />
                </mesh>
              </group>
            );
          })}
        </group>
      )}
    </group>
  );
}
