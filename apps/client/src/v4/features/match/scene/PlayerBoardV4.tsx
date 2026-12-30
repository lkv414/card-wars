import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { soundEngine } from '../../../../sound/SoundEngine';
import type {
  CardView,
  DamageDistributionView,
  PlayerView,
  TargetChoice,
  TokenKindView,
  TokenRemovalView,
  ZoneView,
} from '@card-wars/protocol';
import type { Quality } from '../../../stores/settingsStore';
import {
  CARD_H,
  CARD_W,
  NO_RAYCAST,
  buildingSlotOffset,
  clearLivePlayerAnchors,
  creatureSlotOffset,
  deckWorldTransform,
  discardWorldTransform,
  heroLocalFor,
  playerAccessoriesTransform,
  setLiveAccessoryAnchor,
  setLiveDeckAnchor,
  setLiveDiscardAnchor,
  setLiveZoneAnchor,
  slotLocalZ,
  zoneWorldTransform,
} from '../../../../game/scene/layout';
import {
  DECK_CARD_GEO,
  OPPONENT_CARD_GEO,
} from '../../../../game/scene/sharedResources';
import {
  cardBackTexture,
  cardTexture,
  heroTexture,
  registerTextureDisposer,
} from '../../../../game/scene/textures';
import type { SceneThemeId } from '../../../themes/types';
import { CardMeshV4 } from './CardMeshV4';
import { LandV4 } from './LandV4';
import type { DiegeticTokenDraftEntry, ZoomedCardState } from '../../../stores';

const HERO_STAND_GEO = new THREE.BoxGeometry(58, 72, 6);
const TARGET_RING_GEO = new THREE.RingGeometry(36, 44, 28);
const DISCARD_RING_GEO = new THREE.PlaneGeometry(CARD_W + 16, CARD_H + 16);

const MAX_BADGE_CACHE = 64;
const badgeCache = new Map<string, THREE.CanvasTexture>();
registerTextureDisposer(() => {
  for (const tex of badgeCache.values()) tex.dispose();
  badgeCache.clear();
});

function getPileBadgeTexture(text: string, bg: string): THREE.CanvasTexture {
  const key = `${bg}:${text}`;
  const cached = badgeCache.get(key);
  if (cached) {
    badgeCache.delete(key);
    badgeCache.set(key, cached);
    return cached;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 160, 64);
  ctx.beginPath();
  ctx.roundRect(6, 6, 148, 52, 16);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(245, 240, 230, 0.7)';
  ctx.stroke();
  ctx.fillStyle = '#fffdf9';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 80, 33, 134);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  badgeCache.set(key, tex);
  while (badgeCache.size > MAX_BADGE_CACHE) {
    const oldestKey = badgeCache.keys().next().value;
    if (oldestKey === undefined) break;
    badgeCache.get(oldestKey)?.dispose();
    badgeCache.delete(oldestKey);
  }
  return tex;
}

function zoneCreaturesView(zone: ZoneView): CardView[] {
  if (zone.creatures && zone.creatures.length > 0) return zone.creatures;
  return zone.creature ? [zone.creature] : [];
}

function zoneBuildings(zone: ZoneView): CardView[] {
  if (zone.buildings && zone.buildings.length > 0) return zone.buildings;
  return zone.building ? [zone.building] : [];
}

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export interface PlayerBoardV4Props {
  view: PlayerView;
  pid: string;
  themeId: SceneThemeId;
  quality: Quality;
  validCandidates: TargetChoice[];
  tokenRemovalSpec: TokenRemovalView | null;
  tokenDraft: DiegeticTokenDraftEntry[];
  damageDistSpec: DamageDistributionView | null;
  damageDraft: Record<string, number> | null;
  hoverZone: number | null;
  hoverZoneColor: string | null;
  hoverZoneLabel: string | null;
  overDiscard: boolean;
  canDiscardField: boolean;
  isMainPhase: boolean;
  hasActiveChoice?: boolean;
  unfreezeZone?: number | null;
  onRequestUnfreeze?: (zone: number) => void;
  onInspect: (info: ZoomedCardState) => void;
  onFloop: (instanceId: string, cardId: string) => void;
  onDiscardField: (instanceId: string) => void;
  onDiscardBlocked: () => void;
  onDrawFree: () => void;
  onDrawExtra: () => void;
  onPickTarget: (choice: TargetChoice) => void;
  onToggleToken: (entry: Omit<DiegeticTokenDraftEntry, 'count'>) => void;
  onOpenDiscard: (playerId: string) => void;
  onHoverCreature: (instanceId: string | null) => void;
  onPointerInteract: () => void;
  onPointerActiveChange?: (active: boolean) => void;
}

/**
 * Renders one living player's 4 lands, creatures, buildings, companion, hero stand,
 * deck, discard pile, and opponent face-down hand fan. Smoothly interpolates seat
 * poses on FFA 4->3->2 eliminations via refs (zero `setState` in `useFrame`).
 */
export function PlayerBoardV4({
  view,
  pid,
  themeId,
  quality,
  validCandidates,
  tokenRemovalSpec,
  tokenDraft,
  damageDistSpec,
  damageDraft,
  hoverZone,
  hoverZoneColor,
  hoverZoneLabel,
  overDiscard,
  canDiscardField,
  isMainPhase,
  hasActiveChoice = false,
  unfreezeZone = null,
  onRequestUnfreeze,
  onInspect,
  onFloop,
  onDiscardField,
  onDiscardBlocked,
  onDrawFree,
  onDrawExtra,
  onPickTarget,
  onToggleToken,
  onOpenDiscard,
  onHoverCreature,
  onPointerInteract,
  onPointerActiveChange,
}: PlayerBoardV4Props) {
  const invalidate = useThree((s) => s.invalidate);
  const [deckHovered, setDeckHovered] = useState(false);
  const player = view.players[pid];
  const isOwn = pid === view.me;

  const zoneGroupRefs = useRef<Array<THREE.Group | null>>([]);
  const accGroupRef = useRef<THREE.Group | null>(null);
  const deckGroupRef = useRef<THREE.Group | null>(null);
  const discardGroupRef = useRef<THREE.Group | null>(null);
  const poseCacheRef = useRef<{
    zones: Array<{ x: number; z: number; rotation: number }>;
    acc: { x: number; z: number; rotation: number } | null;
    deck: { x: number; z: number; rotation: number } | null;
    discard: { x: number; z: number; rotation: number } | null;
  }>({ zones: [], acc: null, deck: null, discard: null });

  useEffect(() => {
    return () => {
      clearLivePlayerAnchors(pid);
    };
  }, [pid]);

  const targetZones = useMemo(
    () => [0, 1, 2, 3].map((z) => zoneWorldTransform(view, pid, z)),
    [pid, view],
  );
  const targetAcc = useMemo(() => playerAccessoriesTransform(view, pid), [pid, view]);
  const targetDeck = useMemo(() => deckWorldTransform(view, pid), [pid, view]);
  const targetDiscard = useMemo(() => discardWorldTransform(view, pid), [pid, view]);

  useFrame((_, delta) => {
    const k = 1 - Math.exp(-8 * Math.min(delta, 0.08));
    let moving = false;

    const lerpObj = (
      group: THREE.Group | null,
      cur: { x: number; z: number; rotation: number } | null,
      tgt: { x: number; z: number; rotation: number } | null,
    ) => {
      if (!group || !tgt) return cur;
      if (!cur) {
        const init = { x: tgt.x, z: tgt.z, rotation: tgt.rotation };
        group.position.set(init.x, 0, init.z);
        group.rotation.set(0, init.rotation, 0);
        return init;
      }
      const dx = tgt.x - cur.x;
      const dz = tgt.z - cur.z;
      const dr = shortestAngleDiff(cur.rotation, tgt.rotation);
      if (Math.abs(dx) > 0.25 || Math.abs(dz) > 0.25 || Math.abs(dr) > 0.002) {
        cur.x += dx * k;
        cur.z += dz * k;
        cur.rotation += dr * k;
        moving = true;
      } else {
        cur.x = tgt.x;
        cur.z = tgt.z;
        cur.rotation = tgt.rotation;
      }
      group.position.set(cur.x, 0, cur.z);
      group.rotation.set(0, cur.rotation, 0);
      return cur;
    };

    for (let z = 0; z < 4; z++) {
      const next = lerpObj(zoneGroupRefs.current[z] ?? null, poseCacheRef.current.zones[z] ?? null, targetZones[z] ?? null);
      if (next) {
        poseCacheRef.current.zones[z] = next;
        setLiveZoneAnchor(pid, z, next.x, next.z, next.rotation);
      }
    }

    poseCacheRef.current.acc = lerpObj(accGroupRef.current, poseCacheRef.current.acc, targetAcc);
    if (poseCacheRef.current.acc) {
      setLiveAccessoryAnchor(pid, poseCacheRef.current.acc.x, poseCacheRef.current.acc.z, poseCacheRef.current.acc.rotation);
    }

    poseCacheRef.current.deck = lerpObj(deckGroupRef.current, poseCacheRef.current.deck, targetDeck);
    if (poseCacheRef.current.deck) {
      setLiveDeckAnchor(pid, poseCacheRef.current.deck.x, poseCacheRef.current.deck.z, poseCacheRef.current.deck.rotation);
    }

    poseCacheRef.current.discard = lerpObj(discardGroupRef.current, poseCacheRef.current.discard, targetDiscard);
    if (poseCacheRef.current.discard) {
      setLiveDiscardAnchor(pid, poseCacheRef.current.discard.x, poseCacheRef.current.discard.z, poseCacheRef.current.discard.rotation);
    }

    if (moving) invalidate();
  });

  if (!player || player.eliminated) return null;

  const isCreatureTargetable = (instanceId: string) =>
    validCandidates.some((c) => c.kind === 'creature' && c.instanceId === instanceId);
  const isLandTargetable = (zone: number) =>
    validCandidates.some((c) => c.kind === 'landscape' && c.player === pid && c.zone === zone);
  const isPlayerTargetable = validCandidates.some((c) => c.kind === 'player' && c.playerId === pid);

  const creatureRemovableTokens = (instanceId: string): TokenKindView[] => {
    const t = tokenRemovalSpec?.targets.find((x) => x.kind === 'creature' && x.instanceId === instanceId);
    if (!t) return [];
    return Object.entries(t.available)
      .filter(([, count]) => count > 0)
      .map(([tok]) => tok as TokenKindView);
  };

  const creatureDraftMap = (instanceId: string): Partial<Record<TokenKindView, number>> => {
    const map: Partial<Record<TokenKindView, number>> = {};
    for (const d of tokenDraft) {
      if (d.kind === 'creature' && d.instanceId === instanceId) {
        map[d.token] = (map[d.token] ?? 0) + d.count;
      }
    }
    return map;
  };

  const landIceRemovable = (zone: number) =>
    Boolean(
      tokenRemovalSpec?.targets.some(
        (x) => x.kind === 'land' && x.playerId === pid && x.zone === zone && (x.available.ice ?? 0) > 0,
      ),
    );

  const landIceDraftRemoved = (zone: number) =>
    tokenDraft
      .filter((d) => d.kind === 'land' && d.playerId === pid && d.zone === zone && d.token === 'ice')
      .reduce((sum, d) => sum + d.count, 0);

  const heroLoc = heroLocalFor(view);
  const backTex = cardBackTexture();
  const topDeckTex = player.revealedTopDeck ? cardTexture(player.revealedTopDeck.cardId) : backTex;
  const heroTex = heroTexture(player.heroId);
  const topDiscard = player.discard[player.discard.length - 1];
  const deckLayers = Math.max(1, Math.min(18, Math.ceil(player.deckCount / 3)));
  const discardLayers = Math.max(0, Math.min(14, Math.ceil(player.discard.length / 3)));
  const isActive = view.activePlayers.includes(pid);
  const hasFreeDraw =
    isOwn && isMainPhase && (player.freeDrawsRemaining ?? 0) > 0 && player.deckCount > 0;
  const canPaidDraw =
    isOwn && isMainPhase && !hasFreeDraw && player.actions >= 1 && player.deckCount > 0;
  const canClickDeck = hasFreeDraw || canPaidDraw;

  const isTargetableForDamageDist = (instanceId: string) =>
    Boolean(damageDistSpec?.targetIds.includes(instanceId));

  return (
    <group>
      {/* 4 land zones with creatures & buildings */}
      {[0, 1, 2, 3].map((z) => {
        const land = player.lands[z];
        const zoneView = player.zones[z];
        const zt = targetZones[z];
        if (!land || !zoneView || !zt) return null;
        const creatures = zoneCreaturesView(zoneView);
        const buildings = zoneBuildings(zoneView);
        const canQuickUnfreeze = Boolean(
          isOwn &&
            isMainPhase &&
            !hasActiveChoice &&
            !isLandTargetable(z) &&
            !landIceRemovable(z) &&
            (land.frozen || land.iceTokens > 0),
        );
        const isUnfreezeTarget = Boolean(isOwn && unfreezeZone === z);

        return (
          <group
            key={z}
            ref={(g) => {
              zoneGroupRefs.current[z] = g;
            }}
            position={[zt.x, 0, zt.z]}
            rotation={[0, zt.rotation, 0]}
          >
            <LandV4
              ownerId={pid}
              zone={z}
              land={land}
              themeId={themeId}
              quality={quality}
              isTargetable={isLandTargetable(z)}
              hoverColor={isOwn && hoverZone === z ? hoverZoneColor : null}
              hoverLabel={isOwn && hoverZone === z ? hoverZoneLabel : null}
              iceRemovable={landIceRemovable(z)}
              iceDraftRemoved={landIceDraftRemoved(z)}
              canQuickUnfreeze={canQuickUnfreeze}
              isUnfreezeTarget={isUnfreezeTarget}
              onPickTarget={onPickTarget}
              onToggleIceToken={onToggleToken}
              onRequestUnfreeze={onRequestUnfreeze ? () => onRequestUnfreeze(z) : undefined}
              onPointerInteract={onPointerInteract}
            />

            {creatures.map((c, cIdx) => {
              const [ox, oy, oz] = creatureSlotOffset(cIdx, creatures.length);
              return (
                <group key={c.instanceId} position={[ox, oy, oz]}>
                  <CardMeshV4
                    view={view}
                    card={c}
                    slotZ={slotLocalZ('creature')}
                    isOwn={isOwn}
                    isTargetable={isCreatureTargetable(c.instanceId)}
                    canFloop={Boolean(isOwn && isMainPhase && c.canFloop)}
                    canDiscard={canDiscardField}
                    isCreature
                    removableTokens={creatureRemovableTokens(c.instanceId)}
                    draftRemovedByToken={creatureDraftMap(c.instanceId)}
                    draftDamage={
                      isTargetableForDamageDist(c.instanceId) && damageDraft
                        ? damageDraft[c.instanceId]
                        : undefined
                    }
                    onInspect={onInspect}
                    onFloop={onFloop}
                    onDiscard={onDiscardField}
                    onDiscardBlocked={onDiscardBlocked}
                    onPickTarget={onPickTarget}
                    onPickUnderlyingLand={
                      isLandTargetable(z)
                        ? () => onPickTarget({ kind: 'landscape', player: pid, zone: z })
                        : undefined
                    }
                    onToggleToken={onToggleToken}
                    onHoverCreature={onHoverCreature}
                    onPointerInteract={onPointerInteract}
                    onPointerActiveChange={onPointerActiveChange}
                  />
                </group>
              );
            })}

            {buildings.map((b, bIdx) => {
              const [ox, oy, oz] = buildingSlotOffset(bIdx, buildings.length);
              return (
                <group key={b.instanceId} position={[ox, oy, oz]}>
                  <CardMeshV4
                    view={view}
                    card={b}
                    slotZ={slotLocalZ('building')}
                    isOwn={isOwn}
                    isTargetable={isCreatureTargetable(b.instanceId)}
                    canFloop={Boolean(isOwn && isMainPhase && b.canFloop)}
                    canDiscard={canDiscardField}
                    isCreature={false}
                    removableTokens={creatureRemovableTokens(b.instanceId)}
                    draftRemovedByToken={creatureDraftMap(b.instanceId)}
                    onInspect={onInspect}
                    onFloop={onFloop}
                    onDiscard={onDiscardField}
                    onDiscardBlocked={onDiscardBlocked}
                    onPickTarget={onPickTarget}
                    onPickUnderlyingLand={
                      isLandTargetable(z)
                        ? () => onPickTarget({ kind: 'landscape', player: pid, zone: z })
                        : undefined
                    }
                    onToggleToken={onToggleToken}
                    onHoverCreature={onHoverCreature}
                    onPointerInteract={onPointerInteract}
                    onPointerActiveChange={onPointerActiveChange}
                  />
                </group>
              );
            })}
          </group>
        );
      })}

      {/* Deck pile */}
      {targetDeck && (
        <group
          ref={deckGroupRef}
          position={[targetDeck.x, 0, targetDeck.z]}
          rotation={[0, targetDeck.rotation, 0]}
        >
          {hasFreeDraw && (
            <>
              <mesh
                position={[0, 1.4, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
                geometry={DISCARD_RING_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color="#4ade80" transparent opacity={0.55} depthWrite={false} />
              </mesh>
              <mesh
                position={[0, 1.8, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
                raycast={NO_RAYCAST}
              >
                <planeGeometry args={[CARD_W + 6, CARD_H + 6]} />
                <meshBasicMaterial color="#fbbf24" transparent opacity={0.35} depthWrite={false} />
              </mesh>
            </>
          )}
          {!hasFreeDraw && canPaidDraw && deckHovered && (
            <mesh
              position={[0, 1.6, 0]}
              rotation={[-Math.PI / 2, 0, 0]}
              geometry={DISCARD_RING_GEO}
              raycast={NO_RAYCAST}
            >
              <meshBasicMaterial color="#EE8B5E" transparent opacity={0.38} depthWrite={false} />
            </mesh>
          )}
          {player.deckCount > 0 && (
            <group
              position={[0, deckHovered && canClickDeck ? 5 : 0, 0]}
              onPointerOver={(e) => {
                if (!canClickDeck) return;
                e.stopPropagation();
                setDeckHovered(true);
                document.body.style.cursor = 'pointer';
                invalidate();
              }}
              onPointerOut={(e) => {
                if (!isOwn) return;
                e.stopPropagation();
                setDeckHovered(false);
                document.body.style.cursor = 'auto';
                invalidate();
              }}
              onPointerDown={(e) => {
                if (!canClickDeck || e.nativeEvent.button !== 0) return;
                onPointerInteract();
                e.stopPropagation();
              }}
              onClick={(e) => {
                if (!canClickDeck || e.nativeEvent.button !== 0) return;
                e.stopPropagation();
                soundEngine.playCardDraw();
                if (hasFreeDraw) onDrawFree();
                else onDrawExtra();
              }}
            >
              <mesh
                position={[0, deckLayers * 0.7, 0]}
                scale={[1, deckLayers * 1.4, 1]}
                geometry={DECK_CARD_GEO}
                raycast={isOwn ? undefined : NO_RAYCAST}
              >
                <meshLambertMaterial
                  color={hasFreeDraw ? '#1e4631' : '#1f2937'}
                  emissive={hasFreeDraw ? '#22c55e' : '#000000'}
                  emissiveIntensity={hasFreeDraw ? 0.3 : 0}
                />
              </mesh>
              <mesh
                position={[0, deckLayers * 1.4 + 0.5, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
                raycast={isOwn ? undefined : NO_RAYCAST}
              >
                <planeGeometry args={[CARD_W, CARD_H]} />
                <meshLambertMaterial
                  map={topDeckTex}
                  emissive={hasFreeDraw ? '#4ade80' : '#000000'}
                  emissiveIntensity={hasFreeDraw ? (deckHovered ? 0.35 : 0.2) : 0}
                />
              </mesh>
            </group>
          )}
          <sprite
            position={[0, deckLayers * 1.4 + (hasFreeDraw ? 24 : 20), 0]}
            scale={hasFreeDraw ? [96, 22, 1] : [46, 18, 1]}
            raycast={NO_RAYCAST}
          >
            <spriteMaterial
              map={
                hasFreeDraw
                  ? getPileBadgeTexture(`+1 БЕСПЛ. · ${player.deckCount}`, 'rgba(22, 128, 61, 0.96)')
                  : getPileBadgeTexture(String(player.deckCount), 'rgba(34, 32, 30, 0.9)')
              }
              transparent
            />
          </sprite>
        </group>
      )}

      {/* Discard pile */}
      {targetDiscard && (
        <group
          ref={discardGroupRef}
          position={[targetDiscard.x, 0, targetDiscard.z]}
          rotation={[0, targetDiscard.rotation, 0]}
        >
          {isOwn && overDiscard && (
            <mesh position={[0, 1.8, 0]} rotation={[-Math.PI / 2, 0, 0]} geometry={DISCARD_RING_GEO} raycast={NO_RAYCAST}>
              <meshBasicMaterial color="#ef4444" transparent opacity={0.45} depthWrite={false} />
            </mesh>
          )}
          {discardLayers > 0 && topDiscard ? (
            <group
              onPointerDown={(e) => {
                if (e.nativeEvent.button !== 0) return;
                onPointerInteract();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenDiscard(pid);
              }}
            >
              <mesh position={[0, discardLayers * 0.7, 0]} scale={[1, discardLayers * 1.4, 1]} geometry={DECK_CARD_GEO}>
                <meshLambertMaterial color="#322e2a" />
              </mesh>
              <mesh position={[0, discardLayers * 1.4 + 0.6, 0]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[CARD_W, CARD_H]} />
                <meshLambertMaterial map={cardTexture(topDiscard.cardId)} />
              </mesh>
            </group>
          ) : (
            <mesh position={[0, 0.6, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={NO_RAYCAST}>
              <planeGeometry args={[CARD_W, CARD_H]} />
              <meshBasicMaterial color={themeId === 'hologram-ooo' ? '#1fb6a6' : '#f5f0e6'} transparent opacity={0.12} />
            </mesh>
          )}
          <sprite position={[0, discardLayers * 1.4 + 20, 0]} scale={[46, 18, 1]} raycast={NO_RAYCAST}>
            <spriteMaterial map={getPileBadgeTexture(String(player.discard.length), 'rgba(72, 34, 28, 0.9)')} transparent />
          </sprite>
        </group>
      )}

      {/* Accessory station: hero stand, companion & opponent hand fan */}
      {targetAcc && (
        <group
          ref={accGroupRef}
          position={[targetAcc.x, 0, targetAcc.z]}
          rotation={[0, targetAcc.rotation, 0]}
        >
          {/* Hero stand */}
          <group position={[heroLoc[0], 0, heroLoc[2]]}>
            {isPlayerTargetable && (
              <mesh
                position={[0, 1.5, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
                geometry={TARGET_RING_GEO}
                raycast={NO_RAYCAST}
              >
                <meshBasicMaterial color="#EE8B5E" transparent opacity={0.9} side={THREE.DoubleSide} />
              </mesh>
            )}
            <mesh
              position={[0, 36, 0]}
              rotation={[-0.22, 0, 0]}
              geometry={HERO_STAND_GEO}
              onPointerDown={(e) => {
                onPointerInteract();
                e.stopPropagation();
                if (e.nativeEvent.button === 2) {
                  onInspect({ cardId: player.heroId, isHero: true });
                } else if (e.nativeEvent.button === 0 && isPlayerTargetable) {
                  onPickTarget({ kind: 'player', playerId: pid });
                } else if (e.nativeEvent.button === 0) {
                  onInspect({ cardId: player.heroId, isHero: true });
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              <meshLambertMaterial attach="material-0" color="#3b3530" />
              <meshLambertMaterial attach="material-1" color="#3b3530" />
              <meshLambertMaterial attach="material-2" color="#3b3530" />
              <meshLambertMaterial attach="material-3" color="#3b3530" />
              <meshLambertMaterial attach="material-4" map={heroTex} />
              <meshLambertMaterial attach="material-5" map={heroTex} />
            </mesh>
            <sprite position={[0, 82, 0]} scale={[62, 24, 1]} raycast={NO_RAYCAST}>
              <spriteMaterial
                map={getPileBadgeTexture(
                  `♥ ${player.lives}`,
                  isActive ? 'rgba(198, 77, 34, 0.94)' : 'rgba(34, 32, 30, 0.9)',
                )}
                transparent
              />
            </sprite>
          </group>

          {/* Companion card */}
          {player.companion && (
            <CardMeshV4
              view={view}
              card={player.companion}
              slotZ={slotLocalZ('companion')}
              isOwn={isOwn}
              isTargetable={isCreatureTargetable(player.companion.instanceId)}
              canFloop={Boolean(isOwn && isMainPhase && player.companion.canFloop)}
              canDiscard={canDiscardField}
              isCreature={false}
              removableTokens={creatureRemovableTokens(player.companion.instanceId)}
              draftRemovedByToken={creatureDraftMap(player.companion.instanceId)}
              onInspect={onInspect}
              onFloop={onFloop}
              onDiscard={onDiscardField}
              onDiscardBlocked={onDiscardBlocked}
              onPickTarget={onPickTarget}
              onToggleToken={onToggleToken}
              onHoverCreature={onHoverCreature}
              onPointerInteract={onPointerInteract}
              onPointerActiveChange={onPointerActiveChange}
            />
          )}

          {/* Opponent face-down hand fan */}
          {!isOwn && player.handCount > 0 && (
            <group position={[0, 32, heroLoc[2] + 56]} raycast={NO_RAYCAST}>
              {Array.from({ length: Math.min(player.handCount, 8) }).map((_, i, arr) => {
                const offset = i - (arr.length - 1) / 2;
                return (
                  <mesh
                    key={i}
                    position={[offset * 24, Math.abs(offset) * -0.4, Math.abs(offset) * 2]}
                    rotation={[0.48, 0, -offset * 0.08]}
                    geometry={OPPONENT_CARD_GEO}
                    raycast={NO_RAYCAST}
                  >
                    <meshLambertMaterial attach="material-0" color="#2b2724" />
                    <meshLambertMaterial attach="material-1" color="#2b2724" />
                    <meshLambertMaterial attach="material-2" map={backTex} />
                    <meshLambertMaterial attach="material-3" map={backTex} />
                    <meshLambertMaterial attach="material-4" color="#2b2724" />
                    <meshLambertMaterial attach="material-5" color="#2b2724" />
                  </mesh>
                );
              })}
            </group>
          )}
        </group>
      )}
    </group>
  );
}
