import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { catalog } from '@card-wars/content';
import type { DamageDistributionView, PlayerView, TargetChoice, TokenRemovalView } from '@card-wars/protocol';
import type { TargetAsk } from '../../../../game/targeting';
import { HAND_EFFECT_PALETTE, resolveDragHoverVisual } from '../../../../game/handEffects';
import { disposeAllTextures, subscribeImageLoads } from '../../../../game/scene/textures';
import { disposeRibbonTextures } from '../../../../game/scene/StatusRibbon';
import { useMatchUiStore, useSettingsStore, type DiegeticTokenDraftEntry, type ZoomedCardState } from '../../../stores';
import { deriveCustomThemeVars, getThemePack } from '../../../themes';
import { registerBoardRaycast } from '../boardRaycastRef';
import { AnimLayerV4 } from './AnimLayerV4';
import { CameraRigV4 } from './CameraRigV4';
import { CombatForecastV4 } from './CombatForecastV4';
import { DiegeticChoiceLayer3D } from './DiegeticChoiceLayer3D';
import { PlayerBoardV4 } from './PlayerBoardV4';
import { TableTheme3D } from './TableTheme3D';

const TABLE_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -2);
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _hit = new THREE.Vector3();

function ViewInvalidator({ view }: { view: PlayerView }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    invalidate();
  }, [view, invalidate]);
  return null;
}

function RaycastBridgeBinder() {
  const { camera, gl, invalidate } = useThree();

  useEffect(() => {
    const unregister = registerBoardRaycast((clientX, clientY) => {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      _ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      _raycaster.setFromCamera(_ndc, camera);
      return _raycaster.ray.intersectPlane(TABLE_PLANE, _hit) ? { x: _hit.x, z: _hit.z } : null;
    }, invalidate);

    const unsubLoads = subscribeImageLoads(() => invalidate());
    return () => {
      unregister();
      unsubLoads();
    };
  }, [camera, gl.domElement, invalidate]);

  return null;
}

export interface BattleSceneV4Props {
  view: PlayerView;
  activeAsk: TargetAsk | null;
  sourceInstanceId: string | null;
  validCandidates: TargetChoice[];
  tokenRemovalSpec: TokenRemovalView | null;
  damageDistSpec: DamageDistributionView | null;
  canDiscardField: boolean;
  isMainPhase: boolean;
  unfreezeZone: number | null;
  onRequestUnfreeze: (zone: number) => void;
  onInspect: (info: ZoomedCardState) => void;
  onFloop: (instanceId: string, cardId: string) => void;
  onDiscardField: (instanceId: string) => void;
  onDiscardBlocked: () => void;
  onDrawFree: () => void;
  onDrawExtra: () => void;
  onPickTarget: (choice: TargetChoice) => void;
  onToggleToken: (entry: Omit<DiegeticTokenDraftEntry, 'count'>) => void;
  onResolveOptional: (proceed: boolean) => void;
  onAdjustDamage: (instanceId: string, delta: number) => void;
  onToggleHand: () => void;
  bottomInsetPx?: number;
}

/**
 * Full v4 3D Match Canvas (`frameloop="demand"`, pluggable `graphite-slate` / `hologram-ooo`
 * tabletop themes, Scheme-1 field gestures, 3D diegetic choices, clean VRAM disposal).
 */
export function BattleSceneV4({
  view,
  activeAsk,
  sourceInstanceId,
  validCandidates,
  tokenRemovalSpec,
  damageDistSpec,
  canDiscardField,
  isMainPhase,
  unfreezeZone,
  onRequestUnfreeze,
  onInspect,
  onFloop,
  onDiscardField,
  onDiscardBlocked,
  onDrawFree,
  onDrawExtra,
  onPickTarget,
  onToggleToken,
  onResolveOptional,
  onAdjustDamage,
  onToggleHand,
  bottomInsetPx = 0,
}: BattleSceneV4Props) {
  const themeId = useSettingsStore((s) => s.themeId);
  const customTheme = useSettingsStore((s) => s.customTheme);
  const quality = useSettingsStore((s) => s.quality);
  const sceneTheme = useMemo(() => getThemePack(themeId).sceneTheme, [themeId]);
  const accentColor = themeId === 'custom-slate' ? customTheme.primary : '#c64d22';
  const surfaceColor = themeId === 'custom-slate' ? customTheme.background : '#22201E';
  const isLightTheme = useMemo(
    () => themeId === 'custom-slate' && deriveCustomThemeVars(customTheme)['--cw-text'] === '#181614',
    [customTheme, themeId],
  );
  const unoActiveHandId = useMatchUiStore((s) => s.unoActiveHandId);
  const unoHoverZone = useMatchUiStore((s) => s.unoHoverZone);
  const unoOverDiscard = useMatchUiStore((s) => s.unoOverDiscard);
  const diegeticTokenDraft = useMatchUiStore((s) => s.diegeticTokenDraft);
  const diegeticDamageDraft = useMatchUiStore((s) => s.diegeticDamageDraft);
  const patchUi = useMatchUiStore((s) => s.patch);

  const cardPointerGuardRef = useRef<number>(0);
  const cardPointerActiveRef = useRef<boolean>(false);

  const markCardInteract = useCallback(() => {
    cardPointerGuardRef.current = performance.now();
  }, []);

  const setCardPointerActive = useCallback((active: boolean) => {
    cardPointerActiveRef.current = active;
    cardPointerGuardRef.current = performance.now();
  }, []);

  const handleHoverCreature = useCallback(
    (instanceId: string | null) => {
      patchUi({ hoveredCreatureId: instanceId });
    },
    [patchUi],
  );

  const handleOpenDiscard = useCallback(
    (playerId: string) => {
      patchUi({ discardModalPlayer: playerId });
    },
    [patchUi],
  );

  const [contextLost, setContextLost] = useState(false);
  const cleanupContextListenersRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupContextListenersRef.current?.();
      cleanupContextListenersRef.current = null;
      disposeAllTextures();
      disposeRibbonTextures();
    };
  }, []);

  const hoverVisual = useMemo(() => {
    if (!unoActiveHandId || unoHoverZone === null) {
      return { color: null, label: null };
    }
    const handCard =
      view.myHand.find((c) => c.instanceId === unoActiveHandId) ??
      (view.players[view.me]?.revealedTopDeck?.instanceId === unoActiveHandId
        ? view.players[view.me]!.revealedTopDeck!
        : undefined);
    if (!handCard) return { color: null, label: null };
    const meta = catalog.getCard(handCard.cardId);
    const land = view.players[view.me]?.lands[unoHoverZone];
    const isFree = view.playableFreeIds.includes(handCard.instanceId);
    const resolved = resolveDragHoverVisual(handCard, meta?.cost, unoHoverZone, land?.frozen, isFree);
    const palette = resolved.borderKind ? HAND_EFFECT_PALETTE[resolved.borderKind] : null;
    return {
      color: palette?.border ?? '#4ade80',
      label: resolved.zoneLabel,
    };
  }, [unoActiveHandId, unoHoverZone, view.me, view.myHand, view.playableFreeIds, view.players]);

  return (
    <div
      className="h-full w-full relative touch-none select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <Canvas
        frameloop="demand"
        dpr={quality === 'high' ? [1, 2] : [1, 1.25]}
        camera={{ fov: 44, near: 1, far: 3200, position: [0, 540, 620] }}
        gl={{ antialias: quality === 'high', powerPreference: 'high-performance' }}
        onCreated={({ gl, invalidate }) => {
          cleanupContextListenersRef.current?.();
          const canvas = gl.domElement;
          const handleLost = (e: Event) => {
            e.preventDefault();
            setContextLost(true);
          };
          const handleRestored = () => {
            disposeAllTextures();
            disposeRibbonTextures();
            setContextLost(false);
            invalidate();
          };
          canvas.addEventListener('webglcontextlost', handleLost, false);
          canvas.addEventListener('webglcontextrestored', handleRestored, false);
          cleanupContextListenersRef.current = () => {
            canvas.removeEventListener('webglcontextlost', handleLost, false);
            canvas.removeEventListener('webglcontextrestored', handleRestored, false);
          };
        }}
      >
        <ViewInvalidator view={view} />
        <RaycastBridgeBinder />
        <TableTheme3D
          view={view}
          themeId={sceneTheme}
          quality={quality}
          accentColor={accentColor}
          surfaceColor={surfaceColor}
          isLightTheme={isLightTheme}
        />
        <CameraRigV4
          view={view}
          cardPointerGuardRef={cardPointerGuardRef}
          cardPointerActiveRef={cardPointerActiveRef}
          onToggleHand={onToggleHand}
          bottomInsetPx={bottomInsetPx}
        />

        {view.order.map((pid) => (
          <PlayerBoardV4
            key={pid}
            view={view}
            pid={pid}
            themeId={sceneTheme}
            quality={quality}
            validCandidates={validCandidates}
            tokenRemovalSpec={tokenRemovalSpec}
            tokenDraft={diegeticTokenDraft}
            damageDistSpec={damageDistSpec}
            damageDraft={diegeticDamageDraft}
            hoverZone={pid === view.me ? unoHoverZone : null}
            hoverZoneColor={hoverVisual.color}
            hoverZoneLabel={hoverVisual.label}
            overDiscard={pid === view.me && unoOverDiscard}
            canDiscardField={canDiscardField}
            isMainPhase={isMainPhase}
            hasActiveChoice={Boolean(activeAsk || view.pending)}
            unfreezeZone={pid === view.me ? unfreezeZone : null}
            onRequestUnfreeze={onRequestUnfreeze}
            onInspect={onInspect}
            onFloop={onFloop}
            onDiscardField={onDiscardField}
            onDiscardBlocked={onDiscardBlocked}
            onDrawFree={onDrawFree}
            onDrawExtra={onDrawExtra}
            onPickTarget={onPickTarget}
            onToggleToken={onToggleToken}
            onOpenDiscard={handleOpenDiscard}
            onHoverCreature={handleHoverCreature}
            onPointerInteract={markCardInteract}
            onPointerActiveChange={setCardPointerActive}
          />
        ))}

        <CombatForecastV4 view={view} />
        <AnimLayerV4 view={view} />
        <DiegeticChoiceLayer3D
          view={view}
          activeAsk={activeAsk}
          sourceInstanceId={sourceInstanceId}
          damageDistSpec={damageDistSpec}
          damageDraft={diegeticDamageDraft}
          onPickTarget={onPickTarget}
          onResolveOptional={onResolveOptional}
          onAdjustDamage={onAdjustDamage}
        />
      </Canvas>
      {contextLost && (
        <div className="pointer-events-auto absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-cw-surface/92 p-4 text-center text-cw-text">
          <div className="text-sm font-bold">Потерян контекст 3D-графики (WebGL)</div>
          <div className="text-xs text-cw-text-secondary">Подождите восстановления или обновите страницу</div>
        </div>
      )}
    </div>
  );
}
