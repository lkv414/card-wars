import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { catalog } from '@card-wars/content';
import type { HandCardView, PlayerView } from '@card-wars/protocol';
import {
  HAND_EFFECT_PALETTE,
  resolveDragHoverVisual,
  resolveHandCardVisual,
} from '../../../game/handEffects';
import { overMyDiscard, zoneFromWorld } from '../../../game/scene/layout';
import { soundEngine } from '../../../sound/SoundEngine';
import { CardImage } from '../../shared/media';
import { cn } from '../../shared/ui';
import { useMatchUiStore, type ZoomedCardState } from '../../stores';
import { boardRaycastRef } from './boardRaycastRef';
import { moveHandCard, orderHandCards } from './handOrder';

const ACTIVATE_UP_PX = -52;
const REORDER_START_PX = 16;
const REORDER_TO_PLAY_UP_PX = -68;
const DEACTIVATE_DOWN_PX = -32;
const TAP_MAX_DIST = 12;

export interface UnoHand2DProps {
  view: PlayerView;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  isMainPhase: boolean;
  canDiscardHand: boolean;
  pickHandMode: boolean;
  unfreezeActive: boolean;
  validHandIds: Set<string>;
  onPlayCard: (instanceId: string, zone?: number) => void;
  onDiscardCard: (instanceId: string) => void;
  onInspect: (info: ZoomedCardState) => void;
}

interface ActiveDragState {
  instanceId: string;
  card: HandCardView;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  mode: 'pending' | 'reorder' | 'play';
}

/**
 * 2D UNO-style hand fan powered by `motion/react` + Pointer Capture:
 * - horizontal drag reorders cards cleanly inside the hand (e.g. 6th card to 1st)
 * - pulling UP activates card & raycasts exact 3D lane / discard
 * - pulling back DOWN springs card cleanly back into hand
 * - short tap picks (in unfreeze/own_hand_card mode) or inspects card
 */
export function UnoHand2D({
  view,
  collapsed,
  onToggleCollapsed,
  isMainPhase,
  canDiscardHand,
  pickHandMode,
  unfreezeActive,
  validHandIds,
  onPlayCard,
  onDiscardCard,
  onInspect,
}: UnoHand2DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const lastHoverSoundRef = useRef<number>(0);

  const handOrder = useMatchUiStore((s) => s.handOrder);
  const setHandOrder = useMatchUiStore((s) => s.setHandOrder);
  const focusedId = useMatchUiStore((s) => s.unoFocusedHandId);
  const hoverZone = useMatchUiStore((s) => s.unoHoverZone);
  const overDiscard = useMatchUiStore((s) => s.unoOverDiscard);
  const patchUi = useMatchUiStore((s) => s.patch);
  const setUnoActive = useMatchUiStore((s) => s.setUnoActive);

  const [dragGhost, setDragGhost] = useState<ActiveDragState | null>(null);
  const [reorderState, setReorderState] = useState<{ id: string; xOffset: number } | null>(null);

  const topDeckCard = view.players[view.me]?.revealedTopDeck ?? null;
  const orderedCards = useMemo(() => {
    const hand = orderHandCards(view.myHand, handOrder);
    return topDeckCard ? [...hand, topDeckCard] : hand;
  }, [view.myHand, handOrder, topDeckCard]);
  const total = orderedCards.length;
  const maxWidth = typeof window !== 'undefined' && window.innerWidth < 760 ? 520 : 760;
  const isShort = typeof window !== 'undefined' && window.innerHeight < 560;
  const cardW = isShort ? 74 : 100;
  const trayHeight = collapsed ? 36 : isShort ? 122 : 162;
  const hoverScale = isShort ? 1.65 : 2.0;
  const hoverLiftY = isShort ? -54 : -92;
  const maxStep = cardW + 10;
  const step = total > 1 ? Math.min(maxStep, (maxWidth - cardW) / (total - 1)) : 0;

  const clearDrag = useCallback(() => {
    dragRef.current = null;
    setDragGhost(null);
    setReorderState(null);
    setUnoActive(null);
    patchUi({ unoFocusedHandId: null, unoHoverZone: null, unoOverDiscard: false });
  }, [patchUi, setUnoActive]);

  useEffect(() => {
    return () => {
      clearDrag();
    };
  }, [clearDrag]);

  const canActivatePlay = (isMainPhase || canDiscardHand) && !pickHandMode && !unfreezeActive;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, card: HandCardView) => {
    if (e.button === 2) {
      e.preventDefault();
      onInspect({ cardId: card.cardId, instanceId: card.instanceId });
      return;
    }
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    const state: ActiveDragState = {
      instanceId: card.instanceId,
      card,
      startX: e.clientX,
      startY: e.clientY,
      curX: e.clientX,
      curY: e.clientY,
      mode: 'pending',
    };
    dragRef.current = state;
    patchUi({ unoFocusedHandId: card.instanceId });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();

    drag.curX = e.clientX;
    drag.curY = e.clientY;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.mode === 'pending') {
      if (dy <= ACTIVATE_UP_PX && canActivatePlay) {
        drag.mode = 'play';
        soundEngine.playCardSelect();
        setUnoActive(drag.instanceId);
        setDragGhost({ ...drag });
      } else if (
        Math.abs(dx) >= REORDER_START_PX &&
        total > 1 &&
        drag.instanceId !== topDeckCard?.instanceId
      ) {
        drag.mode = 'reorder';
        const rect = containerRef.current?.getBoundingClientRect();
        const centerX = rect ? rect.left + rect.width / 2 : e.clientX;
        setReorderState({ id: drag.instanceId, xOffset: e.clientX - centerX });
        return;
      } else {
        return;
      }
    } else if (drag.mode === 'reorder') {
      if (dy <= REORDER_TO_PLAY_UP_PX && canActivatePlay) {
        drag.mode = 'play';
        soundEngine.playCardSelect();
        setReorderState(null);
        setUnoActive(drag.instanceId);
        setDragGhost({ ...drag });
      } else {
        const rect = containerRef.current?.getBoundingClientRect();
        const centerX = rect ? rect.left + rect.width / 2 : e.clientX;
        const xOffset = e.clientX - centerX;
        setReorderState({ id: drag.instanceId, xOffset });

        const currentIds = orderHandCards(
          view.myHand,
          useMatchUiStore.getState().handOrder,
        ).map((c) => c.instanceId);
        const currentIdx = currentIds.indexOf(drag.instanceId);
        if (currentIdx >= 0 && step > 0 && currentIds.length > 1) {
          const rawIdx = Math.round(xOffset / step + (currentIds.length - 1) / 2);
          const targetIdx = Math.max(0, Math.min(currentIds.length - 1, rawIdx));
          if (targetIdx !== currentIdx) {
            setHandOrder(moveHandCard(currentIds, drag.instanceId, targetIdx));
          }
        }
        return;
      }
    } else if (drag.mode === 'play' && dy > DEACTIVATE_DOWN_PX) {
      // Pull back down cancels activation and returns card smoothly to hand
      drag.mode = 'pending';
      setUnoActive(null);
      setDragGhost(null);
      patchUi({ unoHoverZone: null, unoOverDiscard: false });
      return;
    }

    if (drag.mode === 'play') {
      const worldPt = boardRaycastRef.projectScreenToTable(e.clientX, e.clientY);
      const nextZone = worldPt ? zoneFromWorld(view, worldPt.x, worldPt.z) : null;
      const nextDiscard = worldPt ? overMyDiscard(view, worldPt.x, worldPt.z) : false;
      patchUi({ unoHoverZone: nextZone, unoOverDiscard: nextDiscard });
      setDragGhost({ ...drag });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const dist = Math.hypot(dx, dy);
    const activeCard = drag.card;
    const finalMode = drag.mode;
    const finalZone = useMatchUiStore.getState().unoHoverZone;
    const finalDiscard = useMatchUiStore.getState().unoOverDiscard;

    clearDrag();

    if (finalMode === 'reorder') {
      return;
    }

    if (finalMode === 'pending' && dist < TAP_MAX_DIST) {
      const isTopDeck = activeCard.instanceId === topDeckCard?.instanceId;
      if (!isTopDeck && (unfreezeActive || (pickHandMode && validHandIds.has(activeCard.instanceId)))) {
        onDiscardCard(activeCard.instanceId);
        return;
      }
      onInspect({ cardId: activeCard.cardId, instanceId: activeCard.instanceId });
      return;
    }

    if (finalMode !== 'play') return;

    if (finalDiscard && canDiscardHand) {
      onDiscardCard(activeCard.instanceId);
      return;
    }

    const meta = catalog.getCard(activeCard.cardId);
    if (meta?.type === 'spell' && dy <= ACTIVATE_UP_PX) {
      onPlayCard(activeCard.instanceId);
      return;
    }
    if (finalZone !== null) {
      onPlayCard(activeCard.instanceId, finalZone);
    }
  };

  if (total === 0) return null;

  const focusedIdx = orderedCards.findIndex((c) => c.instanceId === focusedId);

  const ghostMeta = dragGhost ? catalog.getCard(dragGhost.card.cardId) : undefined;
  const ghostVisual =
    dragGhost && hoverZone !== null
      ? resolveDragHoverVisual(
          dragGhost.card,
          ghostMeta?.cost,
          hoverZone,
          view.players[view.me]?.lands[hoverZone]?.frozen,
          view.playableFreeIds.includes(dragGhost.card.instanceId),
        )
      : null;

  return (
    <div
      className="pointer-events-none relative flex w-full flex-col items-center justify-end overflow-visible bg-transparent"
      style={{ height: trayHeight }}
    >
      {/* Collapse / expand pill floating softly above the hand */}
      <button
        type="button"
        onClick={onToggleCollapsed}
        className="pointer-events-auto absolute -top-2.5 left-1/2 z-50 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-cw-border/35 bg-cw-surface-container/65 px-3 py-0.5 text-[11px] font-bold text-cw-text-secondary hover:bg-cw-surface-elevated/85 hover:text-cw-text cursor-pointer backdrop-blur-sm transition-colors"
      >
        {collapsed ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
        Рука ({total})
      </button>

      {/* Hand fan centered cleanly over the bottom of the table */}
      {!collapsed && (
        <div
          ref={containerRef}
          className="pointer-events-none relative flex h-full w-full items-end justify-center overflow-visible select-none touch-none"
          style={{
            maxWidth: Math.min(maxWidth, total > 1 ? (total - 1) * step + cardW + 48 : cardW + 48),
          }}
        >
          {orderedCards.map((card, i) => {
            const meta = catalog.getCard(card.cardId);
            const isFree = view.playableFreeIds.includes(card.instanceId);
            const vis = resolveHandCardVisual(card, meta?.cost, isFree);
            const palette = vis.primaryKind ? HAND_EFFECT_PALETTE[vis.primaryKind] : null;
            const isReorderingThis = reorderState?.id === card.instanceId;
            const isFocused = !reorderState && focusedId === card.instanceId;
            const isDraggingThis = dragGhost?.instanceId === card.instanceId;
            const isTopDeck = card.instanceId === topDeckCard?.instanceId;
            const isPickable = !isTopDeck && (unfreezeActive || (pickHandMode && validHandIds.has(card.instanceId)));

            const center = (total - 1) / 2;
            const offset = i - center;
            let x = isReorderingThis && reorderState ? reorderState.xOffset : offset * step;
            if (!reorderState && focusedIdx >= 0 && i !== focusedIdx) {
              x += i < focusedIdx ? -28 : 28;
            }
            const rot = isReorderingThis || isFocused ? 0 : offset * 1.4;
            const archY = Math.abs(offset) * Math.abs(offset) * 0.65;
            const y = isReorderingThis
              ? -28
              : isFocused
                ? hoverLiftY
                : isPickable
                  ? -12 + archY
                  : archY;
            const scale = isReorderingThis ? 1.15 : isFocused ? hoverScale : 1;

            return (
              <motion.div
                key={card.instanceId}
                animate={{
                  x,
                  y,
                  rotate: rot,
                  scale,
                  opacity: isDraggingThis ? 0.25 : 1,
                }}
                transition={
                  isReorderingThis
                    ? { type: 'spring', stiffness: 900, damping: 52 }
                    : { type: 'spring', stiffness: 420, damping: 32 }
                }
                style={{
                  position: 'absolute',
                  bottom: 8,
                  width: cardW,
                  zIndex: isReorderingThis ? 80 : isFocused ? 60 : 10 + i,
                  borderColor: isPickable
                    ? '#EE8B5E'
                    : palette?.border ?? 'transparent',
                }}
                className={cn(
                  'pointer-events-auto aspect-[63/89] rounded-lg border overflow-hidden bg-transparent cursor-grab active:cursor-grabbing',
                  isFocused || isReorderingThis ? 'shadow-2xl' : 'shadow-cw-card',
                  isPickable && 'ring-2 ring-cw-focus',
                )}
                onPointerDown={(e) => handlePointerDown(e, card)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={clearDrag}
                onPointerEnter={() => {
                  if (!dragRef.current) {
                    patchUi({ unoFocusedHandId: card.instanceId });
                    const now = performance.now();
                    if (now - lastHoverSoundRef.current > 90) {
                      lastHoverSoundRef.current = now;
                      soundEngine.playCardHover();
                    }
                  }
                }}
                onPointerLeave={() => {
                  if (!dragRef.current && focusedId === card.instanceId) {
                    patchUi({ unoFocusedHandId: null });
                  }
                }}
                onContextMenu={(e) => e.preventDefault()}
              >
                <CardImage
                  src={meta?.image}
                  alt={meta?.name ?? card.cardId}
                  quality={isFocused ? 'full' : 'thumb'}
                  className="h-full w-full pointer-events-none"
                />

                {/* Compact cost / discount / bypass pill */}
                {(vis.costBadgeText || vis.frozenBadgeText || card.instanceId === topDeckCard?.instanceId) && (
                  <div className="absolute top-1 left-1 flex flex-wrap items-center gap-1 pointer-events-none">
                    {card.instanceId === topDeckCard?.instanceId && (
                      <span className="rounded bg-amber-600/95 px-1.5 py-0.5 text-[9px] font-extrabold leading-none text-white">
                        Колода · +1 ОД
                      </span>
                    )}
                    {vis.costBadgeText && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-extrabold leading-none"
                        style={{
                          backgroundColor:
                            vis.costBadgeKind ? HAND_EFFECT_PALETTE[vis.costBadgeKind].badgeBg : '#1a1816',
                          color:
                            vis.costBadgeKind ? HAND_EFFECT_PALETTE[vis.costBadgeKind].badgeText : '#fffdf9',
                        }}
                      >
                        {vis.costBadgeText}
                      </span>
                    )}
                    {vis.frozenBadgeText && (
                      <span className="rounded bg-[#0c4a6e] px-1 py-0.5 text-[10px] font-extrabold leading-none text-[#e0f2fe]">
                        {vis.frozenBadgeText}
                      </span>
                    )}
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Active drag ghost following pointer */}
      {dragGhost && (
        <div
          className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2"
          style={{ left: dragGhost.curX, top: dragGhost.curY }}
        >
          <div
            className="relative w-24 aspect-[63/89] rounded-lg border-2 overflow-hidden shadow-2xl"
            style={{
              borderColor: overDiscard
                ? '#ef4444'
                : ghostVisual?.borderKind
                  ? HAND_EFFECT_PALETTE[ghostVisual.borderKind].border
                  : '#EE8B5E',
            }}
          >
            <CardImage
              src={ghostMeta?.image}
              alt={ghostMeta?.name ?? dragGhost.card.cardId}
              quality="thumb"
              className="h-full w-full"
            />
          </div>
          {(overDiscard || ghostVisual?.zoneLabel) && (
            <div
              className="mt-1 rounded-md px-2 py-0.5 text-center text-[11px] font-bold text-cw-text shadow-md"
              style={{ backgroundColor: overDiscard ? '#991b1b' : '#2B2825' }}
            >
              {overDiscard ? 'В сброс' : ghostVisual?.zoneLabel}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
