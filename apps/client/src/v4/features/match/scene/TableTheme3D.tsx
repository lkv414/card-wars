import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { LandType } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import type { Quality } from '../../../../quality';
import { LAND_H, LAND_W, NO_RAYCAST, playmatSizeFor } from '../../../../game/scene/layout';
import type { SceneThemeId } from '../../../themes/types';

const HOLO_BIOME_COLOR: Record<LandType, string> = {
  corn: '#f5b841',
  blue: '#38bdf8',
  good: '#f48fb1',
  ice: '#7dd3fc',
  sand: '#e6c87a',
  swamp: '#76c86b',
  rainbow: '#c084fc',
  lava: '#ff6b4a',
};

const HOLO_FRAME_W = LAND_W + 6;
const HOLO_FRAME_H = LAND_H + 6;
const HOLO_CORNER_GEO = new THREE.BoxGeometry(6, 12, 6);
const HOLO_RING_GEO = new THREE.RingGeometry(12, 16, 20);
const HOLO_SHARD_GEO = new THREE.ConeGeometry(4.5, 16, 4);
const HOLO_BAR_H_GEO = new THREE.BoxGeometry(HOLO_FRAME_W, 1.5, 2.5);
const HOLO_BAR_V_GEO = new THREE.BoxGeometry(2.5, 1.5, HOLO_FRAME_H);

function createHoloGridTexture(highQuality: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#041016';
  ctx.fillRect(0, 0, size, size);

  const minorStep = highQuality ? 64 : 128;
  ctx.strokeStyle = 'rgba(31, 182, 166, 0.22)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= size; i += minorStep) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(94, 234, 217, 0.48)';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

  ctx.fillStyle = 'rgba(167, 243, 232, 0.55)';
  for (const x of [0, size]) {
    for (const y of [0, size]) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.anisotropy = 4;
  return tex;
}

function createSlateMatTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1E1C1A';
  ctx.fillRect(0, 0, size, size);

  // Subtle architectural stone grain
  for (let i = 0; i < 4000; i++) {
    const x = (i * 197) % size;
    const y = (i * 353) % size;
    const a = (i % 7) * 0.008;
    ctx.fillStyle = i % 2 === 0 ? `rgba(245, 240, 230, ${a})` : `rgba(0, 0, 0, ${a * 1.6})`;
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

/** Lightweight translucent 3D perimeter & biome accent for a holographic land tile. */
export function HoloLandAccent({
  type,
  quality,
  flipped,
}: {
  type: LandType;
  quality: Quality;
  flipped: boolean;
}) {
  const color = flipped ? '#4a6572' : (HOLO_BIOME_COLOR[type] ?? '#2cd0bf');
  const corners: Array<[number, number]> = [
    [-HOLO_FRAME_W / 2, -HOLO_FRAME_H / 2],
    [HOLO_FRAME_W / 2, -HOLO_FRAME_H / 2],
    [-HOLO_FRAME_W / 2, HOLO_FRAME_H / 2],
    [HOLO_FRAME_W / 2, HOLO_FRAME_H / 2],
  ];

  return (
    <group raycast={NO_RAYCAST}>
      {/* Glowing perimeter frame */}
      <mesh position={[0, 0.8, -HOLO_FRAME_H / 2]} geometry={HOLO_BAR_H_GEO} raycast={NO_RAYCAST}>
        <meshBasicMaterial color={color} transparent opacity={0.72} />
      </mesh>
      <mesh position={[0, 0.8, HOLO_FRAME_H / 2]} geometry={HOLO_BAR_H_GEO} raycast={NO_RAYCAST}>
        <meshBasicMaterial color={color} transparent opacity={0.72} />
      </mesh>
      <mesh position={[-HOLO_FRAME_W / 2, 0.8, 0]} geometry={HOLO_BAR_V_GEO} raycast={NO_RAYCAST}>
        <meshBasicMaterial color={color} transparent opacity={0.72} />
      </mesh>
      <mesh position={[HOLO_FRAME_W / 2, 0.8, 0]} geometry={HOLO_BAR_V_GEO} raycast={NO_RAYCAST}>
        <meshBasicMaterial color={color} transparent opacity={0.72} />
      </mesh>

      {quality === 'high' && !flipped && (
        <>
          {type === 'blue' || type === 'swamp' ? (
            <>
              <mesh
                position={[-HOLO_FRAME_W / 2 + 12, 1.5, -HOLO_FRAME_H / 2 + 14]}
                rotation={[-Math.PI / 2, 0, 0]}
                geometry={HOLO_RING_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color={color} transparent opacity={0.5} side={THREE.DoubleSide} />
              </mesh>
              <mesh
                position={[HOLO_FRAME_W / 2 - 12, 1.5, HOLO_FRAME_H / 2 - 14]}
                rotation={[-Math.PI / 2, 0, 0]}
                geometry={HOLO_RING_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color={color} transparent opacity={0.5} side={THREE.DoubleSide} />
              </mesh>
            </>
          ) : type === 'ice' || type === 'lava' || type === 'rainbow' ? (
            corners.map(([cx, cz], idx) => (
              <mesh
                key={idx}
                position={[cx, 8, cz]}
                rotation={[0, (idx * Math.PI) / 4, 0]}
                geometry={HOLO_SHARD_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color={color} transparent opacity={0.55} />
              </mesh>
            ))
          ) : (
            corners.map(([cx, cz], idx) => (
              <mesh
                key={idx}
                position={[cx, 6, cz]}
                geometry={HOLO_CORNER_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color={color} transparent opacity={0.45} />
              </mesh>
            ))
          )}
        </>
      )}
    </group>
  );
}

/**
 * Pluggable 3D tabletop theme layer (`graphite-slate` PBR stone vs `hologram-ooo` infinite grid).
 * Zero picnic clutter, zero raycasting overhead on decorative geometry.
 */
export function TableTheme3D({
  view,
  themeId,
  quality,
  accentColor = '#c64d22',
}: {
  view: PlayerView;
  themeId: SceneThemeId;
  quality: Quality;
  accentColor?: string;
}) {
  const matSize = playmatSizeFor(view);
  const isHolo = themeId === 'hologram-ooo';

  const holoGridTex = useMemo(
    () => (isHolo ? createHoloGridTexture(quality === 'high') : null),
    [isHolo, quality],
  );
  const slateMatTex = useMemo(
    () => (!isHolo ? createSlateMatTexture() : null),
    [isHolo],
  );

  useEffect(() => {
    return () => {
      holoGridTex?.dispose();
    };
  }, [holoGridTex]);

  useEffect(() => {
    return () => {
      slateMatTex?.dispose();
    };
  }, [slateMatTex]);

  if (isHolo) {
    return (
      <group raycast={NO_RAYCAST}>
        <color attach="background" args={['#040A10']} />
        <fogExp2 attach="fog" args={['#040A10', 0.00058]} />

        <hemisphereLight args={['#a8f5ff', '#082433', 0.98]} />
        <directionalLight position={[180, 640, 260]} intensity={1.15} color="#e8fbff" />
        <directionalLight position={[-220, 320, -280]} intensity={0.4} color="#2cd0bf" />

        {/* Infinite receding holographic floor grid */}
        <mesh position={[0, -6, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[9000, 9000]} />
          <meshBasicMaterial map={holoGridTex} />
        </mesh>

        {/* Subtle glowing arena perimeter ring */}
        <mesh position={[0, -4.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <ringGeometry args={[matSize * 0.56, matSize * 0.575, quality === 'high' ? 64 : 24]} />
          <meshBasicMaterial color="#2cd0bf" transparent opacity={0.55} side={THREE.DoubleSide} />
        </mesh>
        <mesh position={[0, -4.6, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <ringGeometry args={[matSize * 0.62, matSize * 0.626, quality === 'high' ? 64 : 24]} />
          <meshBasicMaterial color="#5cead9" transparent opacity={0.22} side={THREE.DoubleSide} />
        </mesh>
        {/* Center line */}
        <mesh position={[0, -4.2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[matSize * 0.92, 3]} />
          <meshBasicMaterial color="#5cead9" transparent opacity={0.35} />
        </mesh>
      </group>
    );
  }

  return (
    <group raycast={NO_RAYCAST}>
      <color attach="background" args={['#22201E']} />
      <fog attach="fog" args={['#22201E', 1300, 2800]} />

      <hemisphereLight args={['#fff4e6', '#3b342e', 0.92]} />
      <directionalLight position={[220, 640, 320]} intensity={1.12} color="#fff6eb" />
      <directionalLight position={[-280, 360, -240]} intensity={0.38} color="#d9e4f5" />

      {/* Warm matte charcoal-stone tabletop */}
      <mesh position={[0, -18, 0]} raycast={NO_RAYCAST}>
        <boxGeometry args={[matSize + 720, 24, matSize + 720]} />
        <meshStandardMaterial color="#2A2724" roughness={0.92} metalness={0.04} />
      </mesh>

      {/* Recessed slate felt playmat */}
      <mesh position={[0, -4, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
        <planeGeometry args={[matSize, matSize]} />
        <meshStandardMaterial map={slateMatTex} roughness={0.96} metalness={0.02} />
      </mesh>

      {/* Subtle architectural trim frame */}
      <mesh position={[0, -5.2, 0]} raycast={NO_RAYCAST}>
        <boxGeometry args={[matSize + 18, 2.2, matSize + 18]} />
        <meshStandardMaterial color="#4B4036" roughness={0.78} metalness={0.18} />
      </mesh>

      {/* Center combat divider line */}
      <mesh position={[0, -3.2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
        <planeGeometry args={[matSize * 0.88, 3]} />
        <meshBasicMaterial color={accentColor} transparent opacity={0.34} />
      </mesh>
    </group>
  );
}
