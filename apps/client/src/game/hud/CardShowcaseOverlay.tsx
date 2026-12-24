import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { catalog } from '@card-wars/content';
import type { CardView, HandCardView, PlayerView, TargetChoice } from '@card-wars/protocol';
import { isPossumDiscardPending, sendCommand, setUi, useGame } from '../../store';
import { resolveHandCardVisual } from '../handEffects';
import { validTargets, type TargetAsk, type TargetingState } from '../targeting';
import { soundEngine } from '../../sound/SoundEngine';
import { createLongPressController } from './useLongPress';
import { OPTION_LABELS, pendingSourceInfoOf } from './AnchoredPromptLayer';
import { IconBolt, IconClose, IconEye, IconSearch } from '../../components/Icons';

type ShowcaseCardItem = {
  instanceId: string;
  cardId: string;
  handCard?: HandCardView;
  dimmed?: boolean;
  statusTag?: string;
};

type ShowcaseGroup = {
  id: string;
  label: string;
  cards: ShowcaseCardItem[];
};

export interface CardShowcaseOverlayProps {
  view: PlayerView;
  activeAsk: TargetAsk | null;
  targeting: TargetingState | null;
  visibleDiscardOpen: boolean;
  onCloseVisibleDiscard: () => void;
  possumShowcaseOpen?: boolean;
  onClosePossumShowcase?: () => void;
  onSubmitChoice: (candidate: TargetChoice) => void;
}

const LAND_CLASS_SAFE = new Set(['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava']);

function CardArtworkTile({
  card,
  isReadOnly,
  cardIndex,
  isPeekEntrance,
  onPick,
  onZoom,
}: {
  card: ShowcaseCardItem;
  isReadOnly: boolean;
  cardIndex?: number;
  isPeekEntrance?: boolean;
  onPick: () => void;
  onZoom: () => void;
}) {
  const [imgError, setImgError] = useState(false);
  const didLongPressRef = useRef(false);
  const meta = catalog.getCard(card.cardId);
  const name = meta?.name ?? card.cardId;
  const landType = meta?.landType && LAND_CLASS_SAFE.has(meta.landType) ? meta.landType : 'rainbow';
  const handVisual = card.handCard ? resolveHandCardVisual(card.handCard, meta?.cost) : null;
  const handTitle =
    handVisual && handVisual.reasons.length > 0
      ? handVisual.reasons.map((r) => r.label).join(' • ')
      : undefined;

  const longPressRef = useRef<ReturnType<typeof createLongPressController> | null>(null);
  if (!longPressRef.current) {
    longPressRef.current = createLongPressController(
      () => {
        didLongPressRef.current = true;
        onZoom();
      },
      { thresholdMs: 450 },
    );
  }

  useEffect(() => {
    setImgError(false);
  }, [card.cardId]);

  useEffect(() => {
    return () => longPressRef.current?.clear();
  }, []);

  const handleClick = () => {
    if (didLongPressRef.current) {
      didLongPressRef.current = false;
      return;
    }
    if (isReadOnly) {
      onZoom();
      return;
    }
    if (card.dimmed) return;
    onPick();
  };

  return (
    <div
      className={`cw-showcase-card-slot ${card.dimmed ? 'is-dimmed' : ''} ${isPeekEntrance ? 'cw-showcase-card-slot--peek' : ''}`}
      style={cardIndex !== undefined ? ({ '--card-idx': cardIndex } as React.CSSProperties) : undefined}
    >
      <button
        type="button"
        className={`cw-showcase-card ${card.dimmed ? 'is-dimmed' : ''} ${isReadOnly ? 'is-readonly' : ''} ${handVisual?.primaryKind ? `cw-showcase-card--${handVisual.primaryKind}` : ''}`}
        title={handTitle}
        disabled={Boolean(card.dimmed)}
        aria-disabled={card.dimmed ? 'true' : undefined}
        aria-label={
          card.dimmed
            ? `${name} — недоступно`
            : isReadOnly
              ? `${name} — осмотреть`
              : `Выбрать ${name}`
        }
        onPointerDown={(e) => {
          didLongPressRef.current = false;
          longPressRef.current?.onPointerDown(e.nativeEvent);
        }}
        onPointerMove={(e) => longPressRef.current?.onPointerMove(e.nativeEvent)}
        onPointerUp={() => longPressRef.current?.onPointerUp()}
        onPointerCancel={() => longPressRef.current?.onPointerCancel()}
        onContextMenu={(e) => {
          e.preventDefault();
          onZoom();
        }}
        onClick={handleClick}
      >
        <div className={`cw-showcase-card-visual land-${landType}`}>
          {handVisual && (handVisual.costBadgeText || handVisual.frozenBadgeText) && (
            <div className="cw-showcase-hand-badges">
              {handVisual.costBadgeText && handVisual.costBadgeKind && (
                <span className={`cw-showcase-hand-badge is-${handVisual.costBadgeKind}`}>
                  {handVisual.costBadgeText}
                </span>
              )}
              {handVisual.frozenBadgeText && (
                <span className="cw-showcase-hand-badge is-frozen_bypass">
                  {handVisual.frozenBadgeText}
                </span>
              )}
            </div>
          )}
          {meta?.image && !imgError ? (
            <img
              src={meta.image}
              alt={name}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setImgError(true)}
            />
          ) : (
            <div className="cw-showcase-card-fallback">
              <span className="cw-showcase-fallback-cost">
                <IconBolt size={12} /> {meta?.cost ?? 0}
              </span>
              <span className="cw-showcase-fallback-name">{name}</span>
              {meta?.type === 'creature' && (
                <span className="cw-showcase-fallback-stats">
                  {meta.attack ?? 0}/{meta.defense ?? 0}
                </span>
              )}
            </div>
          )}
        </div>
        <span className="cw-showcase-card-caption">{name}</span>
        {card.statusTag && <span className="cw-showcase-card-badge">{card.statusTag}</span>}
      </button>
      <button
        type="button"
        className="cw-showcase-zoom-btn"
        aria-label={`Увеличить карту ${name}`}
        title="Увеличить карту"
        onClick={(e) => {
          e.stopPropagation();
          onZoom();
        }}
      >
        <IconSearch size={14} />
      </button>
    </div>
  );
}

export function CardShowcaseOverlay({
  view,
  activeAsk,
  targeting,
  visibleDiscardOpen,
  onCloseVisibleDiscard,
  possumShowcaseOpen = false,
  onClosePossumShowcase,
  onSubmitChoice,
}: CardShowcaseOverlayProps) {
  const discardModalPlayer = useGame((s) => s.ui.discardModalPlayer);
  const showcaseMinimized = useGame((s) => s.ui.showcaseMinimized);
  const zoomedCard = useGame((s) => s.ui.zoomedCard);

  const isMyPending = view.pending?.player === view.me;
  const isMyActive = !view.pending && targeting?.mode === 'active';
  const sourceInstanceId = isMyPending
    ? (view.pending?.instanceId ?? null)
    : (targeting?.sourceInstanceId ?? null);
  const collected = useMemo(
    () => (isMyActive && targeting ? targeting.collected : []),
    [isMyActive, targeting],
  );

  const sourceInfo = useMemo(() => pendingSourceInfoOf(view), [view]);

  const descriptor = useMemo(() => {
    // 1. Read-only discard pile browser
    if (discardModalPlayer && view.players[discardModalPlayer]) {
      const p = view.players[discardModalPlayer]!;
      return {
        mode: 'discard_browser' as const,
        title: `Сброс: ${p.nickname} (${p.discard.length})`,
        subtitle: p.discard.length === 0 ? 'Сброс пуст' : 'Нажмите на карту для просмотра',
        canMinimize: false,
        canClose: true,
        isReadOnly: true,
        emptyText: 'Сброс пуст',
        groups: [
          {
            id: p.id,
            label: p.nickname,
            cards: [...p.discard].reverse().map((c) => ({
              instanceId: c.instanceId,
              cardId: c.cardId,
            })),
          },
        ] as ShowcaseGroup[],
      };
    }

    // 2. Peek window (peek_card OR any pending moment when myPeek is non-empty, incl. resolve_peek choose_option)
    if (
      (isMyPending && view.myPeek.length > 0) ||
      activeAsk?.kind === 'peek_card'
    ) {
      const validIds =
        activeAsk?.kind === 'peek_card'
          ? new Set(
              validTargets(view, activeAsk, sourceInstanceId, collected)
                .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
                .map((c) => c.instanceId),
            )
          : null;
      const selectable = activeAsk?.kind === 'peek_card';
      return {
        mode: 'peek' as const,
        title: sourceInfo ? `«${sourceInfo.name}»` : (targeting?.label ?? 'Просмотр карт'),
        subtitle:
          activeAsk?.label ??
          sourceInfo?.text ??
          (selectable ? 'Выберите карту' : 'Подсмотренные карты'),
        canMinimize: true,
        canClose: false,
        isReadOnly: !selectable,
        emptyText: 'Нет открытых карт',
        groups: [
          {
            id: 'peek',
            label: 'Открытые карты',
            cards: view.myPeek.map((c) => ({
              instanceId: c.instanceId,
              cardId: c.cardId,
              dimmed: validIds ? !validIds.has(c.instanceId) : false,
            })),
          },
        ] as ShowcaseGroup[],
      };
    }

    // 3. Hand card pick (dim ineligible cards while preserving hand context)
    if (activeAsk?.kind === 'own_hand_card') {
      const possumMode = isPossumDiscardPending(view);
      if (possumMode && !possumShowcaseOpen) {
        return null;
      }
      const validIds = new Set(
        validTargets(view, activeAsk, sourceInstanceId, collected)
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const pickedIds = new Set(
        collected
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const title = isMyPending
        ? sourceInfo
          ? `«${sourceInfo.name}»`
          : 'Выбор из руки'
        : (targeting?.label ?? 'Выбор из руки');
      return {
        mode: possumMode ? ('possum_hand' as const) : ('own_hand_card' as const),
        title,
        subtitle: activeAsk.label ?? sourceInfo?.text ?? 'Выберите карту из руки',
        canMinimize: !possumMode,
        canClose: possumMode,
        isReadOnly: false,
        emptyText: 'В руке нет карт',
        groups: [
          {
            id: 'hand',
            label: 'Ваша рука',
            cards: view.myHand.map((c) => {
              const eligible = validIds.has(c.instanceId);
              const alreadyPicked = pickedIds.has(c.instanceId) || c.instanceId === sourceInstanceId;
              return {
                instanceId: c.instanceId,
                cardId: c.cardId,
                handCard: c,
                dimmed: !eligible,
                statusTag: alreadyPicked ? 'Выбрано' : !eligible ? 'Не подходит' : undefined,
              };
            }),
          },
        ] as ShowcaseGroup[],
      };
    }

    // 4. Revealed card pick (when deciding)
    if (activeAsk?.kind === 'revealed_card' && (isMyPending || isMyActive)) {
      const validIds = new Set(
        validTargets(view, activeAsk, sourceInstanceId, collected)
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const pool = view.order.flatMap((pid) => view.revealed[pid] ?? []);
      return {
        mode: 'revealed_card' as const,
        title: sourceInfo ? `«${sourceInfo.name}»` : (targeting?.label ?? 'Открытые карты'),
        subtitle: activeAsk.label ?? sourceInfo?.text ?? 'Выберите открытую карту',
        canMinimize: true,
        canClose: false,
        isReadOnly: false,
        emptyText: 'Нет открытых карт',
        groups: [
          {
            id: 'revealed',
            label: 'Открытые карты',
            cards: pool
              .filter((c) => validIds.has(c.instanceId))
              .map((c) => ({ instanceId: c.instanceId, cardId: c.cardId })),
          },
        ] as ShowcaseGroup[],
      };
    }

    // 5. Own discard pick
    if (activeAsk?.kind === 'own_discard_card') {
      const validIds = new Set(
        validTargets(view, activeAsk, sourceInstanceId, collected)
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const cards = (view.players[view.me]?.discard ?? [])
        .filter((c) => validIds.has(c.instanceId))
        .reverse()
        .map((c) => ({ instanceId: c.instanceId, cardId: c.cardId }));
      return {
        mode: 'own_discard_card' as const,
        title: sourceInfo ? `«${sourceInfo.name}»` : (targeting?.label ?? 'Ваш сброс'),
        subtitle: activeAsk.label ?? sourceInfo?.text ?? 'Выберите карту из вашего сброса',
        canMinimize: true,
        canClose: false,
        isReadOnly: false,
        emptyText: 'В вашем сбросе нет подходящих карт',
        groups: cards.length > 0 ? [{ id: view.me, label: 'Ваш сброс', cards }] : [],
      };
    }

    // 6. Any discard pick (grouped by player)
    if (activeAsk?.kind === 'any_discard_card') {
      const validIds = new Set(
        validTargets(view, activeAsk, sourceInstanceId, collected)
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const groups: ShowcaseGroup[] = [];
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        const cards = p.discard
          .filter((c) => validIds.has(c.instanceId))
          .reverse()
          .map((c) => ({ instanceId: c.instanceId, cardId: c.cardId }));
        if (cards.length > 0) {
          groups.push({ id: pid, label: `Сброс: ${p.nickname}`, cards });
        }
      }
      return {
        mode: 'any_discard_card' as const,
        title: sourceInfo ? `«${sourceInfo.name}»` : (targeting?.label ?? 'Выбор из сбросов'),
        subtitle: activeAsk.label ?? sourceInfo?.text ?? 'Выберите карту из любого сброса',
        canMinimize: true,
        canClose: false,
        isReadOnly: false,
        emptyText: 'В сбросах нет подходящих карт',
        groups,
      };
    }

    // 7. Visible card discard picker (opened explicitly via AnchoredPromptLayer button)
    if (activeAsk?.kind === 'visible_card' && visibleDiscardOpen) {
      const validIds = new Set(
        validTargets(view, activeAsk, sourceInstanceId, collected)
          .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
          .map((c) => c.instanceId),
      );
      const groups: ShowcaseGroup[] = [];
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        const cards = p.discard
          .filter((c) => validIds.has(c.instanceId))
          .reverse()
          .map((c) => ({ instanceId: c.instanceId, cardId: c.cardId }));
        if (cards.length > 0) {
          groups.push({ id: pid, label: `Сброс: ${p.nickname}`, cards });
        }
      }
      return {
        mode: 'visible_discard' as const,
        title: sourceInfo ? `«${sourceInfo.name}»` : (targeting?.label ?? 'Видимые карты в сбросах'),
        subtitle: activeAsk.label ?? 'Выберите видимую карту из сброса',
        canMinimize: false,
        canClose: true,
        isReadOnly: false,
        emptyText: 'В сбросах нет подходящих карт',
        groups,
      };
    }

    return null;
  }, [
    discardModalPlayer,
    view,
    isMyPending,
    isMyActive,
    activeAsk,
    sourceInstanceId,
    collected,
    sourceInfo,
    targeting?.label,
    visibleDiscardOpen,
    possumShowcaseOpen,
  ]);

  const isVisible = descriptor !== null && (descriptor.mode === 'discard_browser' || !showcaseMinimized);
  const overlayRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasVisibleRef = useRef(false);
  const prevZoomedRef = useRef<typeof zoomedCard>(null);

  const handleCloseAction = useCallback(() => {
    if (!descriptor) return;
    if (descriptor.mode === 'discard_browser') {
      setUi({ discardModalPlayer: null });
    } else if (descriptor.mode === 'visible_discard') {
      onCloseVisibleDiscard();
    } else if (descriptor.mode === 'possum_hand') {
      onClosePossumShowcase?.();
    } else if (targeting?.mode === 'active') {
      setUi({ targeting: null });
    } else if (descriptor.canMinimize) {
      setUi({ showcaseMinimized: true });
    }
  }, [descriptor, targeting?.mode, onCloseVisibleDiscard, onClosePossumShowcase]);

  // Focus entry & restoration
  useEffect(() => {
    if (isVisible && !wasVisibleRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      soundEngine.playModalOpen();
      requestAnimationFrame(() => {
        const root = overlayRef.current;
        if (!root) return;
        const firstFocusable = root.querySelector<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        );
        (firstFocusable ?? root).focus();
      });
    } else if (!isVisible && wasVisibleRef.current) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus());
      }
    }
    wasVisibleRef.current = isVisible;
  }, [isVisible]);

  // Restore focus to showcase when CardZoomModal closes
  useEffect(() => {
    if (prevZoomedRef.current !== null && zoomedCard === null && isVisible) {
      requestAnimationFrame(() => {
        const root = overlayRef.current;
        if (!root) return;
        const firstFocusable = root.querySelector<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        );
        (firstFocusable ?? root).focus();
      });
    }
    prevZoomedRef.current = zoomedCard;
  }, [zoomedCard, isVisible]);

  // Focus trap & Escape guard (yields completely while CardZoomModal is open)
  useEffect(() => {
    if (!isVisible) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (useGame.getState().ui.zoomedCard !== null) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleCloseAction();
        return;
      }

      if (e.key === 'Tab') {
        const root = overlayRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          e.preventDefault();
          root.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (!root.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isVisible, handleCloseAction]);

  if (!descriptor) return null;

  // Minimized floating restore pill
  if (showcaseMinimized && descriptor.mode !== 'discard_browser') {
    return (
      <div
        className="cw-showcase-minimized-pill cw-felt-box"
        role="region"
        aria-label="Свёрнутый выбор карт"
      >
        <span className="cw-showcase-min-title">{descriptor.title}</span>
        <div className="cw-showcase-min-actions">
          <button
            type="button"
            className="cw-btn-3d btn-green btn-sm"
            onClick={() => setUi({ showcaseMinimized: false })}
          >
            <IconEye size={14} /> Вернуться к выбору карт
          </button>
          {targeting?.mode === 'active' && (
            <button
              type="button"
              className="cw-btn-3d btn-dark btn-sm"
              onClick={() => setUi({ targeting: null })}
            >
              Отмена
            </button>
          )}
        </div>
      </div>
    );
  }

  const totalCards = descriptor.groups.reduce((sum, g) => sum + g.cards.length, 0);
  const showPeekChooseOptions =
    descriptor.mode === 'peek' && activeAsk?.kind === 'choose_option';
  const showPeekOptional =
    descriptor.mode === 'peek' && isMyPending && view.pending?.kind === 'optional';

  const findBoardCard = (instanceId: string): CardView | undefined => {
    for (const pid of view.order) {
      const p = view.players[pid];
      if (!p) continue;
      for (const z of p.zones) {
        if (z.creature?.instanceId === instanceId) return z.creature;
        if (z.building?.instanceId === instanceId) return z.building;
        const b = z.buildings?.find((x) => x.instanceId === instanceId);
        if (b) return b;
      }
      if (p.companion?.instanceId === instanceId) return p.companion;
    }
    return undefined;
  };

  const openZoom = (card: ShowcaseCardItem) => {
    const live = findBoardCard(card.instanceId);
    setUi({
      zoomedCard: live
        ? {
            cardId: live.cardId,
            instanceId: live.instanceId,
            damage: live.damage,
            shield: live.shield,
            bonusAttack: live.bonusAttack,
            bonusDefense: live.bonusDefense,
            effAttack: live.effAttack,
            effDefense: live.effDefense,
            burnTokens: live.burnTokens,
            flipped: live.flipped,
            absorbed: live.absorbed,
            muted: live.muted,
          }
        : { cardId: card.cardId, instanceId: card.instanceId },
    });
  };

  const handlePick = (card: ShowcaseCardItem) => {
    onSubmitChoice({ kind: 'card', instanceId: card.instanceId });
    if (descriptor.mode === 'visible_discard') {
      onCloseVisibleDiscard();
    } else if (descriptor.mode === 'possum_hand') {
      onClosePossumShowcase?.();
    }
  };

  return (
    <div
      ref={overlayRef}
      className="cw-showcase-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cw-showcase-title"
      tabIndex={-1}
      onClick={(e) => {
        if (e.target === e.currentTarget && descriptor.canClose) {
          handleCloseAction();
        }
      }}
    >
      <div className="cw-showcase-shell cw-felt-box">
        <header className="cw-showcase-header">
          <div className="cw-showcase-heading">
            <h2 id="cw-showcase-title" className="cw-ink-title cw-showcase-title">
              {descriptor.title}
            </h2>
            <p className="cw-showcase-subtitle">{descriptor.subtitle}</p>
          </div>
          <div className="cw-showcase-header-actions">
            {descriptor.canMinimize && (
              <button
                type="button"
                className="cw-btn-3d btn-paper btn-sm"
                onClick={() => setUi({ showcaseMinimized: true })}
              >
                <IconEye size={14} /> Посмотреть стол
              </button>
            )}
            {descriptor.canClose && (
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                aria-label="Закрыть"
                onClick={handleCloseAction}
              >
                <IconClose size={14} /> Закрыть
              </button>
            )}
            {!descriptor.canClose && targeting?.mode === 'active' && (
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                onClick={() => setUi({ targeting: null })}
              >
                Отмена
              </button>
            )}
          </div>
        </header>

        <div className="cw-showcase-content">
          {totalCards === 0 ? (
            <div className="cw-showcase-empty">{descriptor.emptyText}</div>
          ) : (
            descriptor.groups.map((group) => (
              <section key={group.id} className="cw-showcase-group" aria-label={group.label}>
                {descriptor.groups.length > 1 && (
                  <h3 className="cw-showcase-group-title">{group.label}</h3>
                )}
                <div className="cw-showcase-cards">
                  {group.cards.map((card, idx) => (
                    <CardArtworkTile
                      key={card.instanceId}
                      card={card}
                      cardIndex={idx}
                      isPeekEntrance={descriptor.mode === 'peek' || descriptor.mode === 'revealed_card'}
                      isReadOnly={descriptor.isReadOnly}
                      onPick={() => handlePick(card)}
                      onZoom={() => openZoom(card)}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        {(showPeekChooseOptions || showPeekOptional) && (
          <footer className="cw-showcase-footer">
            {showPeekChooseOptions && activeAsk && (
              <div className="cw-showcase-footer-actions">
                {(activeAsk.options ?? []).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="cw-btn-3d btn-paper btn-sm"
                    onClick={() => onSubmitChoice({ kind: 'option', option })}
                  >
                    {OPTION_LABELS[option] ?? option}
                  </button>
                ))}
              </div>
            )}
            {showPeekOptional && (
              <div className="cw-showcase-footer-actions">
                <button
                  type="button"
                  className="cw-btn-3d btn-green btn-sm"
                  onClick={() => {
                    soundEngine.playCardSelect();
                    sendCommand({
                      type: 'resolve_choice',
                      player: view.me,
                      answer: { proceed: true },
                    });
                  }}
                >
                  Применить
                </button>
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() =>
                    sendCommand({
                      type: 'resolve_choice',
                      player: view.me,
                      answer: { proceed: false },
                    })
                  }
                >
                  Пропустить
                </button>
              </div>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
