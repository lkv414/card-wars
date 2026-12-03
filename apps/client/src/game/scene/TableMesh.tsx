import { useMemo } from 'react';
import * as THREE from 'three';
import { NO_RAYCAST, picnicPropOffsetsFor, playmatSizeFor } from './layout';
import { useGame } from '../../store';

let cachedWoodTexture: THREE.CanvasTexture | null = null;
let cachedFeltTexture: THREE.CanvasTexture | null = null;

function getFeltMatTexture(): THREE.CanvasTexture {
  if (cachedFeltTexture) return cachedFeltTexture;

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  // Green felt base with rounded corners
  ctx.fillStyle = '#5c7a59';
  ctx.beginPath();
  ctx.roundRect(12, 12, canvas.width - 24, canvas.height - 24, 28);
  ctx.fill();

  // Subtle woven cross-hatch fabric grain clipped inside felt
  ctx.save();
  ctx.clip();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  for (let i = 12; i < canvas.width - 12; i += 8) {
    ctx.beginPath();
    ctx.moveTo(i, 12);
    ctx.lineTo(i, canvas.height - 12);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.04)';
  for (let j = 12; j < canvas.height - 12; j += 8) {
    ctx.beginPath();
    ctx.moveTo(12, j);
    ctx.lineTo(canvas.width - 12, j);
    ctx.stroke();
  }
  ctx.restore();

  // Dark ink border
  ctx.beginPath();
  ctx.roundRect(12, 12, canvas.width - 24, canvas.height - 24, 28);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#3b2921';
  ctx.stroke();

  // Dashed craft stitching border (docs/AUDIT-KIBERBUS-UIUX.md §4.3)
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(179, 204, 163, 0.9)';
  ctx.setLineDash([16, 12]);
  ctx.beginPath();
  ctx.roundRect(28, 28, 968, 968, 22);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  cachedFeltTexture = texture;
  return texture;
}

function getWoodTableTexture(): THREE.CanvasTexture {
  if (cachedWoodTexture) return cachedWoodTexture;

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  const planks = ['#7a5236', '#875c3b', '#704a30'];
  const seamColor = '#3d261a';
  const plankH = 128;

  // Draw alternating wooden planks
  for (let y = 0; y < canvas.height; y += plankH) {
    const plankIdx = Math.floor(y / plankH) % planks.length;
    ctx.fillStyle = planks[plankIdx]!;
    ctx.fillRect(0, y, canvas.width, plankH);

    // Dark seam line between planks
    ctx.fillStyle = seamColor;
    ctx.fillRect(0, y + plankH - 4, canvas.width, 4);

    // Subtle wood grain lines
    ctx.strokeStyle = 'rgba(40, 24, 15, 0.12)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      const lineY = y + 16 + i * 18;
      ctx.moveTo(0, lineY);
      for (let x = 0; x <= canvas.width; x += 40) {
        const wave = Math.sin(x * 0.015 + y * 0.05) * 5;
        ctx.lineTo(x, lineY + wave);
      }
      ctx.stroke();
    }
  }

  // Soft vignette around edges
  const grad = ctx.createRadialGradient(512, 512, 350, 512, 512, 720);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  grad.addColorStop(1, 'rgba(30, 15, 8, 0.45)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  cachedWoodTexture = texture;
  return texture;
}

/**
 * Grounded 3D Wooden Tabletop, Felt Playmat & Low-Poly Picnic Props around the battlefield.
 */
export function TableMesh() {
  const matSize = useGame((s) => playmatSizeFor(s.view));
  const { x: propX, z: propZ } = picnicPropOffsetsFor(matSize);

  const woodTexture = useMemo(() => getWoodTableTexture(), []);
  const feltTexture = useMemo(() => getFeltMatTexture(), []);

  return (
    <group position={[0, -2, 0]} raycast={NO_RAYCAST}>
      {/* Wooden Table Base Plane (separated below felt so zero z-fighting) */}
      <mesh position={[0, -9, 0]} receiveShadow>
        <boxGeometry args={[3200, 10, 3200]} />
        <meshLambertMaterial map={woodTexture} />
      </mesh>

      {/* Craft Stitched Green Felt Playmat Mat enclosing card lanes & decks */}
      <mesh position={[0, 0.2, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[matSize, matSize]} />
        <meshLambertMaterial map={feltTexture} transparent depthWrite={false} />
      </mesh>

      {/* Grounded Low-Poly 3D Picnic Props at table corners */}
      {/* Total Soda Can - Top Left */}
      <group position={[-propX, -4, -propZ]} rotation={[0, 0.4, 0]}>
        <mesh position={[0, 20, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[14, 14, 40, 16]} />
          <meshLambertMaterial color="#dc2626" />
        </mesh>
        <mesh position={[0, 22, 0]}>
          <cylinderGeometry args={[14.3, 14.3, 12, 16]} />
          <meshLambertMaterial color="#f8fafc" />
        </mesh>
        <mesh position={[0, 40.5, 0]}>
          <cylinderGeometry args={[13, 14, 2, 16]} />
          <meshLambertMaterial color="#cbd5e1" />
        </mesh>
      </group>

      {/* Crunch Chips Bag - Bottom Left */}
      <group position={[-propX, -4, propZ]} rotation={[0, 0.35, 0]}>
        <mesh position={[0, 14, 0]} rotation={[0.15, 0, -0.1]} castShadow receiveShadow>
          <boxGeometry args={[38, 26, 16]} />
          <meshLambertMaterial color="#f59e0b" />
        </mesh>
        <mesh position={[0, 15, 0]} rotation={[0.15, 0, -0.1]}>
          <boxGeometry args={[39, 10, 16.5]} />
          <meshLambertMaterial color="#fef3c7" />
        </mesh>
      </group>

      {/* Cool Guy Mug - Top Right */}
      <group position={[propX, -4, -propZ]} rotation={[0, -0.5, 0]}>
        <mesh position={[0, 16, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[15, 13, 32, 16]} />
          <meshLambertMaterial color="#f3f4f6" />
        </mesh>
        <mesh position={[0, 31, 0]}>
          <cylinderGeometry args={[12.5, 12.5, 2, 16]} />
          <meshLambertMaterial color="#451a03" />
        </mesh>
        <mesh position={[15, 16, 0]} rotation={[0, 0, -Math.PI / 2]}>
          <torusGeometry args={[8, 2.5, 8, 16, Math.PI]} />
          <meshLambertMaterial color="#e5e7eb" />
        </mesh>
      </group>

      {/* Waving Snail Easter Egg - Bottom Right Corner */}
      <group position={[propX, -4, propZ]} rotation={[0, -0.6, 0]}>
        <mesh position={[0, 7, 0]} scale={[1.5, 0.7, 0.8]} castShadow>
          <sphereGeometry args={[12, 12, 10]} />
          <meshLambertMaterial color="#84cc16" />
        </mesh>
        <mesh position={[-4, 16, 0]} castShadow>
          <sphereGeometry args={[12, 14, 12]} />
          <meshLambertMaterial color="#d97706" />
        </mesh>
        <mesh position={[14, 14, 0]} castShadow>
          <sphereGeometry args={[6.5, 12, 10]} />
          <meshLambertMaterial color="#84cc16" />
        </mesh>
      </group>
    </group>
  );
}

export function disposeTableTextures(): void {
  cachedWoodTexture?.dispose();
  cachedWoodTexture = null;
  cachedFeltTexture?.dispose();
  cachedFeltTexture = null;
}
