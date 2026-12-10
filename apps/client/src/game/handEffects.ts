import type { HandCardEffectKind, HandCardView } from '@card-wars/protocol';

export interface HandEffectPaletteEntry {
  border: string;
  glow: string;
  badgeBg: string;
  badgeStroke: string;
  badgeText: string;
  title: string;
}

export const HAND_EFFECT_PALETTE: Record<HandCardEffectKind, HandEffectPaletteEntry> = {
  free: {
    border: '#4ade80',
    glow: 'rgba(74, 222, 128, 0.72)',
    badgeBg: '#14532d',
    badgeStroke: '#fde047',
    badgeText: '#fef08a',
    title: 'Бесплатно',
  },
  discount: {
    border: '#facc15',
    glow: 'rgba(250, 204, 21, 0.68)',
    badgeBg: '#422006',
    badgeStroke: '#fde047',
    badgeText: '#fef08a',
    title: 'Скидка',
  },
  rumble: {
    border: '#fb923c',
    glow: 'rgba(251, 146, 60, 0.68)',
    badgeBg: '#431407',
    badgeStroke: '#fdba74',
    badgeText: '#ffedd5',
    title: 'Грохот',
  },
  frozen_bypass: {
    border: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.68)',
    badgeBg: '#0c4a6e',
    badgeStroke: '#bae6fd',
    badgeText: '#e0f2fe',
    title: 'Через мороз',
  },
  increase: {
    border: '#f87171',
    glow: 'rgba(248, 113, 113, 0.65)',
    badgeBg: '#450a0a',
    badgeStroke: '#fca5a5',
    badgeText: '#fecaca',
    title: 'Удорожание',
  },
};

export interface HandCardVisualState {
  primaryKind: HandCardEffectKind | null;
  hasFrozenBypass: boolean;
  costBadgeKind: Exclude<HandCardEffectKind, 'frozen_bypass'> | null;
  costBadgeText: string | null;
  frozenBadgeText: string | null;
  baseCost: number | undefined;
  effectiveCost: number | undefined;
  rumbleMinCost: number | null;
  reasons: Array<{ kind: HandCardEffectKind; label: string }>;
}

/** Resolves consistent visual badges, glow priority, and reasons for a hand card across 3D and 2D views. */
export function resolveHandCardVisual(
  card: HandCardView | undefined,
  printedCost?: number,
  isPlayableFree?: boolean,
): HandCardVisualState {
  const baseCost = card?.baseCost ?? printedCost;
  const effectiveCost = card?.effectiveCost ?? baseCost;
  const reasons = card?.effectReasons ?? [];

  let costBadgeKind: Exclude<HandCardEffectKind, 'frozen_bypass'> | null = null;
  let costBadgeText: string | null = null;
  let rumbleMinCost: number | null = null;

  if (isPlayableFree === true) {
    costBadgeKind = 'free';
    costBadgeText = '0⚡';
  } else if (baseCost !== undefined && effectiveCost !== undefined) {
    if (baseCost > 0 && effectiveCost === 0) {
      costBadgeKind = 'free';
      costBadgeText = '0⚡';
    } else if (effectiveCost < baseCost) {
      costBadgeKind = 'discount';
      costBadgeText = `${effectiveCost}⚡`;
    } else if (effectiveCost > baseCost) {
      costBadgeKind = 'increase';
      costBadgeText = `${effectiveCost}⚡`;
    }
  }

  const rumbleZones = card?.rumbleZones ?? [];
  if (
    effectiveCost !== undefined &&
    effectiveCost > 0 &&
    rumbleZones.some((rz) => rz.cost < effectiveCost)
  ) {
    rumbleMinCost = Math.min(...rumbleZones.map((rz) => rz.cost));
    if (!costBadgeKind) {
      costBadgeKind = 'rumble';
      costBadgeText = `от ${rumbleMinCost}⚡`;
    }
  }

  const hasFrozenBypass = (card?.frozenBypassZones?.length ?? 0) > 0;
  const frozenBadgeText = hasFrozenBypass ? '❄' : null;
  const primaryKind: HandCardEffectKind | null =
    costBadgeKind ?? (hasFrozenBypass ? 'frozen_bypass' : null);

  return {
    primaryKind,
    hasFrozenBypass,
    costBadgeKind,
    costBadgeText,
    frozenBadgeText,
    baseCost,
    effectiveCost,
    rumbleMinCost,
    reasons,
  };
}

export interface DragHoverVisualState {
  borderKind: HandCardEffectKind | null;
  badgeKind: HandCardEffectKind | null;
  badgeText: string | null;
  frozenBadgeText: string | null;
  zoneLabel: string | null;
  zoneLabelKind: HandCardEffectKind | null;
}

/** Resolves live preview visuals on DragGhost and the hovered board zone during card drag. */
export function resolveDragHoverVisual(
  card: HandCardView | undefined,
  printedCost: number | undefined,
  hoveredZone: number | null,
  landFrozen: boolean | undefined,
  isPlayableFree?: boolean,
): DragHoverVisualState {
  const base = resolveHandCardVisual(card, printedCost, isPlayableFree);
  if (hoveredZone === null) {
    return {
      borderKind: base.primaryKind,
      badgeKind: base.costBadgeKind ?? (base.hasFrozenBypass ? 'frozen_bypass' : null),
      badgeText: base.costBadgeText,
      frozenBadgeText: base.costBadgeText ? base.frozenBadgeText : null,
      zoneLabel: null,
      zoneLabelKind: null,
    };
  }

  const rumbleMatch = card?.rumbleZones?.find((rz) => rz.zone === hoveredZone);
  const frozenBypass = Boolean(landFrozen && card?.frozenBypassZones?.includes(hoveredZone));
  const currentCost = base.effectiveCost ?? printedCost ?? 0;

  if (rumbleMatch && rumbleMatch.cost < currentCost) {
    const kind: HandCardEffectKind = rumbleMatch.cost === 0 ? 'free' : 'rumble';
    return {
      borderKind: kind,
      badgeKind: kind,
      badgeText: `${rumbleMatch.cost}⚡`,
      frozenBadgeText: frozenBypass ? '❄' : null,
      zoneLabel: rumbleMatch.cost === 0 ? 'Грохот: 0⚡' : `Грохот: ${rumbleMatch.cost}⚡`,
      zoneLabelKind: kind,
    };
  }

  if (frozenBypass) {
    return {
      borderKind: base.costBadgeKind ?? 'frozen_bypass',
      badgeKind: base.costBadgeKind ?? 'frozen_bypass',
      badgeText: base.costBadgeText ?? '❄',
      frozenBadgeText: base.costBadgeText ? '❄' : null,
      zoneLabel: 'Без сброса ❄',
      zoneLabelKind: 'frozen_bypass',
    };
  }

  return {
    borderKind: base.primaryKind,
    badgeKind: base.costBadgeKind ?? (base.hasFrozenBypass ? 'frozen_bypass' : null),
    badgeText: base.costBadgeText,
    frozenBadgeText: base.costBadgeText ? base.frozenBadgeText : null,
    zoneLabel: null,
    zoneLabelKind: null,
  };
}
