import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { LandType } from '@card-wars/content';
import type { PlayerView } from '@card-wars/protocol';
import type { Quality } from '../../../stores/settingsStore';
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

function createLichRuneTexture(highQuality: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#090C0A';
  ctx.fillRect(0, 0, size, size);

  const step = highQuality ? 128 : 256;
  ctx.strokeStyle = 'rgba(92, 184, 59, 0.2)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(132, 223, 92, 0.36)';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  // Subtle corner rune diamonds
  ctx.fillStyle = 'rgba(132, 223, 92, 0.45)';
  for (const [x, y] of [
    [size / 2, size / 2],
    [0, 0],
    [size, 0],
    [0, size],
    [size, size],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(x, y - 8);
    ctx.lineTo(x + 8, y);
    ctx.lineTo(x, y + 8);
    ctx.lineTo(x - 8, y);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(30, 30);
  tex.anisotropy = 4;
  return tex;
}

function createCandyMatTexture(): THREE.CanvasTexture {
  return createSlateMatTexture('#34202B');
}

function createSlateMatTexture(baseColor: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, size, size);

  // Subtle deterministic hashed micro-grain (no periodic stripe aliasing)
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const px = (i >> 2);
    let h = Math.imul(px ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    const delta = (((h ^ (h >>> 16)) >>> 0) % 9) - 4; // subtle +-4 luma variation
    data[i] = Math.max(0, Math.min(255, data[i]! + delta));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1]! + delta));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2]! + delta));
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 4;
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
  surfaceColor,
  isLightTheme = false,
}: {
  view: PlayerView;
  themeId: SceneThemeId;
  quality: Quality;
  accentColor?: string;
  surfaceColor?: string;
  isLightTheme?: boolean;
}) {
  const matSize = playmatSizeFor(view);
  const isHolo = themeId === 'hologram-ooo';
  const isLich = themeId === 'lich-shadow';
  const isCandy = themeId === 'candy-kingdom';
  const matBaseColor = isLightTheme ? '#2D2A27' : '#201E1C';

  const holoGridTex = useMemo(
    () => (isHolo ? createHoloGridTexture(quality === 'high') : null),
    [isHolo, quality],
  );
  const lichRuneTex = useMemo(
    () => (isLich ? createLichRuneTexture(quality === 'high') : null),
    [isLich, quality],
  );
  const candyMatTex = useMemo(
    () => (isCandy ? createCandyMatTexture() : null),
    [isCandy],
  );
  const slateMatTex = useMemo(
    () => (!isHolo && !isLich && !isCandy ? createSlateMatTexture(matBaseColor) : null),
    [isHolo, isLich, isCandy, matBaseColor],
  );

  useEffect(() => {
    return () => {
      holoGridTex?.dispose();
    };
  }, [holoGridTex]);

  useEffect(() => {
    return () => {
      lichRuneTex?.dispose();
    };
  }, [lichRuneTex]);

  useEffect(() => {
    return () => {
      candyMatTex?.dispose();
    };
  }, [candyMatTex]);

  useEffect(() => {
    return () => {
      slateMatTex?.dispose();
    };
  }, [slateMatTex]);

  if (isHolo) {
    return (
      <>
        <color attach="background" args={['#040A10']} />
        <fogExp2 attach="fog" args={['#040A10', 0.00058]} />

        <group raycast={NO_RAYCAST}>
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
          <mesh position={[0, -3.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[matSize * 0.92, 3]} />
            <meshBasicMaterial color="#5cead9" transparent opacity={0.35} />
          </mesh>
        </group>
      </>
    );
  }

  if (isLich) {
    return (
      <>
        <color attach="background" args={['#080B09']} />
        <fogExp2 attach="fog" args={['#080B09', 0.00055]} />

        <group raycast={NO_RAYCAST}>
          <hemisphereLight args={['#c6f5b8', '#0c1b10', 0.92]} />
          <directionalLight position={[180, 620, 260]} intensity={1.1} color="#e8fce2" />
          <directionalLight position={[-240, 320, -260]} intensity={0.45} color="#5CB83B" />

          {/* Infinite receding obsidian rune grid */}
          <mesh position={[0, -6, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[9000, 9000]} />
            <meshBasicMaterial map={lichRuneTex} />
          </mesh>

          {/* Double glowing emerald arena perimeter rings */}
          <mesh position={[0, -4.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <ringGeometry args={[matSize * 0.56, matSize * 0.576, quality === 'high' ? 64 : 24]} />
            <meshBasicMaterial color="#5CB83B" transparent opacity={0.58} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, -4.6, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <ringGeometry args={[matSize * 0.62, matSize * 0.627, quality === 'high' ? 64 : 24]} />
            <meshBasicMaterial color="#84DF5C" transparent opacity={0.25} side={THREE.DoubleSide} />
          </mesh>

          {/* Center emerald divider line */}
          <mesh position={[0, -3.5, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[matSize * 0.9, 3]} />
            <meshBasicMaterial color="#84DF5C" transparent opacity={0.42} />
          </mesh>
        </group>
      </>
    );
  }

  if (isCandy) {
    return (
      <>
        <color attach="background" args={['#F4E4EC']} />
        <fog attach="fog" args={['#F4E4EC', 1450, 3150]} />

        <group raycast={NO_RAYCAST}>
          <hemisphereLight args={['#fff8fc', '#b6849c', 1.0]} />
          <directionalLight position={[220, 640, 320]} intensity={1.12} color="#fff7fb" />
          <directionalLight position={[-280, 360, -240]} intensity={0.4} color="#f5d0e2" />

          {/* Frosted pink tabletop slab */}
          <mesh position={[0, -24, 0]} raycast={NO_RAYCAST}>
            <boxGeometry args={[matSize + 920, 24, matSize + 920]} />
            <meshStandardMaterial color="#F0D3E1" roughness={0.88} metalness={0.02} />
          </mesh>

          {/* Berry icing trim frame */}
          <mesh position={[0, -10.5, 0]} raycast={NO_RAYCAST}>
            <boxGeometry args={[matSize + 24, 4, matSize + 24]} />
            <meshStandardMaterial color="#D680A6" roughness={0.68} metalness={0.08} />
          </mesh>

          {/* Velvet plum-cocoa recessed playmat */}
          <mesh position={[0, -4, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[matSize, matSize]} />
            <meshStandardMaterial map={candyMatTex} roughness={0.96} metalness={0.01} />
          </mesh>

          {/* Berry-pink center divider line */}
          <mesh position={[0, -3.2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
            <planeGeometry args={[matSize * 0.88, 3]} />
            <meshBasicMaterial color="#D94682" transparent opacity={0.55} />
          </mesh>
        </group>
      </>
    );
  }

  const bgColor = surfaceColor ?? (isLightTheme ? '#EFECE6' : '#22201E');
  const tabletopColor = isLightTheme ? '#D9D1C5' : '#2D2926';
  const trimColor = isLightTheme ? '#9C8D7B' : '#50463C';

  return (
    <>
      <color attach="background" args={[bgColor]} />
      <fog attach="fog" args={[bgColor, 1400, 3100]} />

      <group raycast={NO_RAYCAST}>
        <hemisphereLight args={['#fff4e6', '#3b342e', 0.96]} />
        <directionalLight position={[220, 640, 320]} intensity={1.14} color="#fff6eb" />
        <directionalLight position={[-280, 360, -240]} intensity={0.4} color="#d9e4f5" />

        {/* Outer tabletop slab (top face at y = -12) */}
        <mesh position={[0, -24, 0]} raycast={NO_RAYCAST}>
          <boxGeometry args={[matSize + 920, 24, matSize + 920]} />
          <meshStandardMaterial color={tabletopColor} roughness={0.94} metalness={0.03} />
        </mesh>

        {/* Trim frame slab (top face at y = -8.5) */}
        <mesh position={[0, -10.5, 0]} raycast={NO_RAYCAST}>
          <boxGeometry args={[matSize + 24, 4, matSize + 24]} />
          <meshStandardMaterial color={trimColor} roughness={0.78} metalness={0.14} />
        </mesh>

        {/* Recessed playmat (well separated at y = -4, zero Z-fighting) */}
        <mesh position={[0, -4, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[matSize, matSize]} />
          <meshStandardMaterial map={slateMatTex} roughness={0.97} metalness={0.01} />
        </mesh>

        {/* Center combat divider line (y = -3.2) */}
        <mesh position={[0, -3.2, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
          <planeGeometry args={[matSize * 0.88, 3]} />
          <meshBasicMaterial color={accentColor} transparent opacity={0.42} />
        </mesh>
      </group>
    </>
  );
}
