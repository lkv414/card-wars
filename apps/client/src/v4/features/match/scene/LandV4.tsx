import { useEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { LandType } from '@card-wars/content';
import type { LandView, TargetChoice, TokenKindView } from '@card-wars/protocol';
import type { Quality } from '../../../stores/settingsStore';
import {
  FROST_D,
  LAND_H,
  LAND_W,
  NO_RAYCAST,
  TOKEN_T,
  frostLocalZ,
} from '../../../../game/scene/layout';
import { frostTexture, landTexture } from '../../../../game/scene/textures';
import type { SceneThemeId } from '../../../themes/types';
import { HoloLandAccent } from './TableTheme3D';

const LAND_TILE_GEO = new THREE.BoxGeometry(LAND_W, 3, LAND_H);
const FROST_DISC_GEO = new THREE.CylinderGeometry(FROST_D / 2, FROST_D / 2, TOKEN_T, 20);
const TARGET_GLOW_GEO = new THREE.PlaneGeometry(LAND_W + 14, LAND_H + 14);
const ICE_RING_GEO = new THREE.RingGeometry(FROST_D / 2 + 1, FROST_D / 2 + 4.5, 24);

function makeZoneLabelTexture(label: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 64);
  ctx.beginPath();
  ctx.roundRect(6, 6, 244, 52, 14);
  ctx.fillStyle = 'rgba(20, 18, 16, 0.92)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.fillStyle = '#fffdf9';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 33, 224);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function LandV4({
  ownerId,
  zone,
  land,
  themeId,
  quality,
  isTargetable,
  hoverColor,
  hoverLabel,
  iceRemovable,
  iceDraftRemoved,
  onPickTarget,
  onToggleIceToken,
  onPointerInteract,
}: {
  ownerId: string;
  zone: number;
  land: LandView;
  themeId: SceneThemeId;
  quality: Quality;
  isTargetable: boolean;
  hoverColor: string | null;
  hoverLabel: string | null;
  iceRemovable: boolean;
  iceDraftRemoved: number;
  onPickTarget: (choice: TargetChoice) => void;
  onToggleIceToken: (entry: { kind: 'land'; playerId: string; zone: number; token: TokenKindView }) => void;
  onPointerInteract: () => void;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const pointerDownTargetableRef = useRef(false);
  const type = (land.type as LandType) || 'rainbow';
  const tileTex = useMemo(
    () => landTexture(type, land.frozen, land.flipped, land.artId),
    [type, land.frozen, land.flipped, land.artId],
  );
  const frostTex = useMemo(() => frostTexture(), []);

  const labelTex = useMemo(() => {
    if (!hoverLabel || !hoverColor) return null;
    return makeZoneLabelTexture(hoverLabel, hoverColor);
  }, [hoverColor, hoverLabel]);

  useEffect(() => {
    return () => {
      labelTex?.dispose();
    };
  }, [labelTex]);

  const highlightColor = hoverColor ?? (isTargetable ? '#EE8B5E' : null);
  const visibleIceTokens = Math.max(0, land.iceTokens - iceDraftRemoved);

  return (
    <group>
      {/* Main tile */}
      <mesh
        position={[0, -0.5, 0]}
        geometry={LAND_TILE_GEO}
        onPointerDown={(e) => {
          if (!isTargetable || e.nativeEvent.button !== 0) {
            pointerDownTargetableRef.current = false;
            return;
          }
          pointerDownTargetableRef.current = true;
          onPointerInteract();
          e.stopPropagation();
        }}
        onClick={(e) => {
          const wasDown = pointerDownTargetableRef.current;
          pointerDownTargetableRef.current = false;
          if (!wasDown || !isTargetable || e.nativeEvent.button !== 0) return;
          e.stopPropagation();
          onPickTarget({ kind: 'landscape', player: ownerId, zone });
        }}
        onPointerOver={() => {
          if (isTargetable) {
            document.body.style.cursor = 'pointer';
            invalidate();
          }
        }}
        onPointerOut={() => {
          pointerDownTargetableRef.current = false;
          if (isTargetable) {
            document.body.style.cursor = 'auto';
            invalidate();
          }
        }}
      >
        <meshLambertMaterial attach="material-0" color="#2e2a27" />
        <meshLambertMaterial attach="material-1" color="#2e2a27" />
        <meshLambertMaterial attach="material-2" map={tileTex} />
        <meshLambertMaterial attach="material-3" color="#1e1c1a" />
        <meshLambertMaterial attach="material-4" color="#2e2a27" />
        <meshLambertMaterial attach="material-5" color="#2e2a27" />
      </mesh>

      {/* Hologram theme land perimeter & biome accent */}
      {themeId === 'hologram-ooo' && (
        <HoloLandAccent type={type} quality={quality} flipped={land.flipped} />
      )}

      {/* Drag-hover or targeting highlight plane */}
      {highlightColor && (
        <mesh
          position={[0, 1.35, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          geometry={TARGET_GLOW_GEO}
          raycast={NO_RAYCAST}
        >
          <meshBasicMaterial
            color={highlightColor}
            transparent
            opacity={hoverColor ? 0.34 : 0.24}
            depthWrite={false}
          />
        </mesh>
      )}

      {/* Floating zone label during drag (e.g. Rumble discount / Frozen bypass) */}
      {labelTex && (
        <sprite position={[0, 32, 0]} scale={[118, 30, 1]} raycast={NO_RAYCAST}>
          <spriteMaterial map={labelTex} transparent depthWrite={false} />
        </sprite>
      )}

      {/* Ice tokens */}
      {visibleIceTokens > 0 && (
        <group position={[LAND_W / 2 - 22, 1.5, frostLocalZ]}>
          {Array.from({ length: Math.min(visibleIceTokens, 4) }).map((_, i) => (
            <group key={i} position={[0, i * (TOKEN_T + 0.6) + TOKEN_T / 2, 0]}>
              <mesh
                geometry={FROST_DISC_GEO}
                onPointerDown={(e) => {
                  if (!iceRemovable || e.nativeEvent.button !== 0) return;
                  onPointerInteract();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  if (!iceRemovable || e.nativeEvent.button !== 0) return;
                  e.stopPropagation();
                  onToggleIceToken({ kind: 'land', playerId: ownerId, zone, token: 'ice' });
                }}
              >
                <meshLambertMaterial
                  map={frostTex}
                  emissive={iceRemovable ? '#fbbf24' : '#000000'}
                  emissiveIntensity={iceRemovable ? 0.45 : 0}
                />
              </mesh>
              {iceRemovable && i === Math.min(visibleIceTokens, 4) - 1 && (
                <mesh
                  position={[0, TOKEN_T / 2 + 0.3, 0]}
                  rotation={[-Math.PI / 2, 0, 0]}
                  geometry={ICE_RING_GEO}
                  raycast={NO_RAYCAST}
                >
                  <meshBasicMaterial color="#facc15" transparent opacity={0.9} side={THREE.DoubleSide} />
                </mesh>
              )}
            </group>
          ))}
        </group>
      )}
    </group>
  );
}
