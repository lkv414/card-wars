import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { CARD_H, CARD_W, LAND_H, LAND_W, NO_RAYCAST, TOKEN_D, TOKEN_T } from '../../../../game/scene/layout';
import { tokenTexture } from '../../../../game/scene/textures';

const GRAVITY = 3200;
const DT = 1 / 60;
const RESTITUTION = 0.38;
const LEAVING_S = 0.42;
const CARD_REST_Y = 1.2 / 2 + TOKEN_T / 2;
const LAND_REST_Y = CARD_REST_Y - 1.2;

const DAMAGE_TOKEN_GEO = new THREE.CylinderGeometry(TOKEN_D / 2, TOKEN_D / 2, TOKEN_T, 20);
const TOKEN_RING_GEO = new THREE.RingGeometry(TOKEN_D / 2 + 1.2, TOKEN_D / 2 + 4.4, 24);
const TOKEN_HITBOX_GEO = new THREE.CylinderGeometry(TOKEN_D / 2 + 4, TOKEN_D / 2 + 4, TOKEN_T + 8, 16);
const TOKEN_HITBOX_MAT = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });

function decomposition(damage: number): Array<{ key: string; face: 1 | 3 }> {
  const tokens: Array<{ key: string; face: 1 | 3 }> = [];
  for (let i = 0; i < Math.floor(damage / 3); i++) tokens.push({ key: `3-${i}`, face: 3 });
  for (let i = 0; i < damage % 3; i++) tokens.push({ key: `1-${i}`, face: 1 });
  return tokens;
}

function hashString(s: string): number {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TokenState {
  key: string;
  face: 1 | 3;
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  vy: number;
  angle: number;
  spin: number;
  settled: boolean;
}

interface LeavingToken {
  key: string;
  face: 1 | 3;
  x: number;
  z: number;
  y: number;
  t: number;
}

function spawnToken(t: { key: string; face: 1 | 3 }, seedBase: string): TokenState {
  const rnd = mulberry32(hashString(`${seedBase}|${t.key}`));
  return {
    key: t.key,
    face: t.face,
    x: (rnd() - 0.5) * 20,
    z: (rnd() - 0.5) * 24,
    y: 55 + rnd() * 35,
    vx: (rnd() - 0.5) * 120,
    vz: (rnd() - 0.5) * 120,
    vy: -60 - rnd() * 90,
    angle: (rnd() - 0.5) * 0.8,
    spin: (rnd() - 0.5) * 5,
    settled: false,
  };
}

function stepTokens(tokens: TokenState[], dt: number, zOrigin: number): boolean {
  let active = false;
  const isCompanion = zOrigin < -LAND_H / 2;
  const minX = -(LAND_W / 2 - TOKEN_D / 2);
  const maxX = LAND_W / 2 - TOKEN_D / 2;
  const minZ = isCompanion ? -(CARD_H / 2 - TOKEN_D / 2) : -LAND_H / 2 - zOrigin + TOKEN_D / 2;
  const maxZ = isCompanion ? CARD_H / 2 - TOKEN_D / 2 : LAND_H / 2 - zOrigin - TOKEN_D / 2;

  for (const t of tokens) {
    if (t.settled) continue;
    t.vy -= GRAVITY * dt;
    t.x += t.vx * dt;
    t.z += t.vz * dt;
    t.y += t.vy * dt;
    t.angle += t.spin * dt;
    t.spin *= 1 - 2.2 * dt;

    if (t.x < minX || t.x > maxX) {
      t.x = Math.max(minX, Math.min(maxX, t.x));
      t.vx *= -0.3;
    }
    if (t.z < minZ || t.z > maxZ) {
      t.z = Math.max(minZ, Math.min(maxZ, t.z));
      t.vz *= -0.3;
    }

    const onCard = Math.abs(t.x) <= CARD_W / 2 && Math.abs(t.z) <= CARD_H / 2;
    const rest = onCard ? CARD_REST_Y : LAND_REST_Y;
    if (t.y <= rest) {
      t.y = rest;
      if (t.vy < -110) {
        t.vy = -t.vy * RESTITUTION;
        t.vx *= 0.55;
        t.vz *= 0.55;
      } else {
        t.vy = 0;
        t.vx *= 0.75;
        t.vz *= 0.75;
        if (Math.hypot(t.vx, t.vz) < 8) {
          t.vx = 0;
          t.vz = 0;
          t.spin = 0;
          t.settled = true;
        }
      }
    }
    if (!t.settled) active = true;
  }

  for (let i = 0; i < tokens.length; i++) {
    for (let j = i + 1; j < tokens.length; j++) {
      const a = tokens[i]!;
      const b = tokens[j]!;
      if (a.settled && b.settled) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d >= TOKEN_D || d === 0) continue;
      const overlap = TOKEN_D - d;
      const nx = dx / d;
      const nz = dz / d;
      if (!a.settled) {
        const share = b.settled ? overlap : overlap / 2;
        a.x -= nx * share;
        a.z -= nz * share;
      }
      if (!b.settled) {
        const share = a.settled ? overlap : overlap / 2;
        b.x += nx * share;
        b.z += nz * share;
      }
    }
  }
  return active;
}

/** Deterministic physical damage token pile with zero legacy store dependencies. */
export function DamagePileV4({
  instanceId,
  damage,
  slotZ,
  removable = false,
  draftRemoved = 0,
  onRemoveToken,
  onPointerInteract,
}: {
  instanceId: string;
  damage: number;
  slotZ: number;
  removable?: boolean;
  draftRemoved?: number;
  onRemoveToken?: (face: 1 | 3) => void;
  onPointerInteract?: () => void;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const [tokens, setTokens] = useState<TokenState[]>([]);
  const [leaving, setLeaving] = useState<LeavingToken[]>([]);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const simRef = useRef<Map<string, TokenState>>(new Map());
  const simListRef = useRef<TokenState[]>([]);
  const meshesRef = useRef<Map<string, THREE.Group>>(new Map());
  const leavingMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map());
  const accRef = useRef(0);
  const prevStateRef = useRef({ instanceId, damage, draftRemoved: 0 });
  const pendingClickRef = useRef<{ key: string; face: 1 | 3 } | null>(null);
  const splitSeqRef = useRef(1);
  const leaveTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const timers = leaveTimersRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!removable) setHoveredKey(null);
    return () => {
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [removable]);

  useEffect(() => {
    const prev = prevStateRef.current;
    const effectiveDamage = Math.max(0, damage - draftRemoved);
    const sameInstance = prev.instanceId === instanceId;
    const sameServerDamage = prev.damage === damage;
    const deltaRemoved = draftRemoved - prev.draftRemoved;
    prevStateRef.current = { instanceId, damage, draftRemoved };

    const gone: LeavingToken[] = [];

    if (sameInstance && sameServerDamage && deltaRemoved === 1 && pendingClickRef.current) {
      const clicked = pendingClickRef.current;
      pendingClickRef.current = null;
      const st = simRef.current.get(clicked.key);
      if (st) {
        gone.push({ key: `${st.key}-leave-${splitSeqRef.current}`, face: st.face, x: st.x, y: st.y, z: st.z, t: 0 });
        simRef.current.delete(st.key);
        if (st.face === 3) {
          const seq = splitSeqRef.current++;
          for (const side of [-1, 1] as const) {
            const splitKey = `split-${seq}-${side > 0 ? 'r' : 'l'}`;
            simRef.current.set(splitKey, {
              key: splitKey,
              face: 1,
              x: st.x + side * 4,
              z: st.z - side * 2,
              y: st.y + 18,
              vx: side * 62,
              vz: -side * 28,
              vy: 75,
              angle: st.angle + side * 0.25,
              spin: side * 3.5,
              settled: false,
            });
          }
        }
      }
    } else {
      pendingClickRef.current = null;
      const currentTotal = Array.from(simRef.current.values()).reduce((sum, t) => sum + t.face, 0);
      const keepExisting =
        sameInstance && !sameServerDamage && draftRemoved === 0 && currentTotal === effectiveDamage && simRef.current.size > 0;
      if (!keepExisting) {
        const next = decomposition(effectiveDamage);
        const nextKeys = new Set(next.map((t) => t.key));
        for (const t of next) {
          if (!simRef.current.has(t.key)) {
            simRef.current.set(t.key, spawnToken(t, `${instanceId}|${effectiveDamage}`));
          }
        }
        for (const [key, st] of simRef.current) {
          if (!nextKeys.has(key)) {
            gone.push({ key: `${key}-leave-${splitSeqRef.current++}`, face: st.face, x: st.x, y: st.y, z: st.z, t: 0 });
            simRef.current.delete(key);
          }
        }
      }
    }

    const nextList = Array.from(simRef.current.values());
    simListRef.current = nextList;
    setTokens(nextList);
    invalidate();
    if (gone.length > 0) {
      setLeaving((l) => [...l, ...gone].slice(-10));
      const timeoutId = setTimeout(() => {
        leaveTimersRef.current.delete(timeoutId);
        setLeaving((l) => l.filter((t) => t.t <= LEAVING_S));
      }, (LEAVING_S + 0.1) * 1000);
      leaveTimersRef.current.add(timeoutId);
    }
  }, [damage, draftRemoved, instanceId, invalidate]);

  useFrame((_, delta) => {
    const now = simListRef.current;
    let hasUnsettled = false;
    for (let i = 0; i < now.length; i++) {
      if (!now[i]!.settled) {
        hasUnsettled = true;
        break;
      }
    }
    let hasActiveLeaving = false;
    for (let i = 0; i < leaving.length; i++) {
      if (leaving[i]!.t <= LEAVING_S) {
        hasActiveLeaving = true;
        break;
      }
    }
    if (!hasUnsettled && !hasActiveLeaving) return;

    let moving = false;
    if (hasUnsettled) {
      accRef.current += Math.min(delta, 0.1);
      while (accRef.current >= DT) {
        accRef.current -= DT;
        moving = stepTokens(now, DT, slotZ) || moving;
      }
      for (let i = 0; i < now.length; i++) {
        const t = now[i]!;
        const group = meshesRef.current.get(t.key);
        if (!group) continue;
        group.position.set(t.x, t.y, t.z);
        const tiltX = t.settled ? 0 : Math.max(-0.28, Math.min(0.28, -t.vz * 0.004));
        const tiltZ = t.settled ? 0 : Math.max(-0.28, Math.min(0.28, t.vx * 0.004));
        group.rotation.set(tiltX, t.angle, tiltZ);
      }
    }

    let leavingStillActive = false;
    for (let i = 0; i < leaving.length; i++) {
      const l = leaving[i]!;
      if (l.t > LEAVING_S) continue;
      l.t += delta;
      l.y += 170 * delta;
      if (l.t <= LEAVING_S) leavingStillActive = true;
      const mesh = leavingMeshesRef.current.get(l.key);
      if (mesh) {
        mesh.position.set(l.x, l.y, l.z);
        const mat = mesh.material as THREE.MeshLambertMaterial;
        const opacity = Math.max(0, 1 - l.t / LEAVING_S);
        mat.opacity = opacity;
        mesh.visible = opacity > 0;
      }
    }
    if (moving || leavingStillActive) invalidate();
  });

  const handleClick = (e: ThreeEvent<MouseEvent>, t: TokenState) => {
    if (!removable || e.nativeEvent.button !== 0) return;
    onPointerInteract?.();
    e.stopPropagation();
    pendingClickRef.current = { key: t.key, face: t.face };
    onRemoveToken?.(t.face);
  };

  return (
    <group>
      {tokens.map((t) => {
        const isHovered = removable && hoveredKey === t.key;
        const scale = isHovered ? 1.16 : 1;
        return (
          <group
            key={t.key}
            ref={(g) => {
              if (g) meshesRef.current.set(t.key, g);
              else meshesRef.current.delete(t.key);
            }}
            position={[t.x, t.y, t.z]}
            scale={[scale, scale, scale]}
          >
            <mesh raycast={NO_RAYCAST} geometry={DAMAGE_TOKEN_GEO}>
              <meshLambertMaterial
                map={tokenTexture(t.face)}
                emissive={removable ? '#fbbf24' : '#000000'}
                emissiveIntensity={isHovered ? 0.52 : removable ? 0.22 : 0}
              />
            </mesh>
            {removable && (
              <>
                <mesh
                  position={[0, -TOKEN_T / 2 + 0.2, 0]}
                  rotation={[-Math.PI / 2, 0, 0]}
                  raycast={NO_RAYCAST}
                  geometry={TOKEN_RING_GEO}
                >
                  <meshBasicMaterial
                    color={isHovered ? '#fef08a' : '#facc15'}
                    transparent
                    opacity={isHovered ? 0.95 : 0.65}
                    side={THREE.DoubleSide}
                  />
                </mesh>
                <mesh
                  position={[0, 1.5, 0]}
                  geometry={TOKEN_HITBOX_GEO}
                  material={TOKEN_HITBOX_MAT}
                  onPointerDown={(e) => {
                    if (e.nativeEvent.button !== 0) return;
                    onPointerInteract?.();
                    e.stopPropagation();
                  }}
                  onClick={(e) => handleClick(e, t)}
                  onPointerOver={(e) => {
                    e.stopPropagation();
                    setHoveredKey(t.key);
                    document.body.style.cursor = 'pointer';
                    invalidate();
                  }}
                  onPointerOut={(e) => {
                    e.stopPropagation();
                    setHoveredKey((cur) => (cur === t.key ? null : cur));
                    document.body.style.cursor = 'auto';
                    invalidate();
                  }}
                />
              </>
            )}
          </group>
        );
      })}
      {leaving.map((l) => (
        <mesh
          key={l.key}
          ref={(m) => {
            if (m) leavingMeshesRef.current.set(l.key, m);
            else leavingMeshesRef.current.delete(l.key);
          }}
          position={[l.x, l.y, l.z]}
          raycast={NO_RAYCAST}
          geometry={DAMAGE_TOKEN_GEO}
        >
          <meshLambertMaterial map={tokenTexture(l.face)} transparent />
        </mesh>
      ))}
    </group>
  );
}
