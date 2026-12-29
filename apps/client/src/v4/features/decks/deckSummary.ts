import { LAND_TYPES, catalog, type LandType } from '@card-wars/content';

export interface DeckCurveCounts {
  c0: number;
  c1: number;
  c2: number;
  c3p: number;
}

export interface DeckSummary {
  total: number;
  creatures: number;
  spells: number;
  buildings: number;
  avgCost: number;
  curve: DeckCurveCounts;
  /** Formatted Russian summary line matching the user-requested format. */
  line: string;
}

export function computeDeckSummary(cardIds: readonly string[]): DeckSummary {
  let creatures = 0;
  let spells = 0;
  let buildings = 0;
  let costSum = 0;
  let knownCount = 0;
  const curve: DeckCurveCounts = { c0: 0, c1: 0, c2: 0, c3p: 0 };

  for (const id of cardIds) {
    const card = catalog.getCard(id);
    if (!card) continue;
    knownCount += 1;
    costSum += card.cost;

    if (card.type === 'creature') creatures += 1;
    else if (card.type === 'spell') spells += 1;
    else if (card.type === 'building') buildings += 1;

    if (card.cost <= 0) curve.c0 += 1;
    else if (card.cost === 1) curve.c1 += 1;
    else if (card.cost === 2) curve.c2 += 1;
    else curve.c3p += 1;
  }

  const avgCost = knownCount > 0 ? Math.round((costSum / knownCount) * 10) / 10 : 0;
  const line = `Состав: ${creatures} существ / ${spells} заклинаний / ${buildings} строений | ср. цена ${avgCost.toFixed(1)} | кривая 0:${curve.c0} / 1:${curve.c1} / 2:${curve.c2} / 3+:${curve.c3p}`;

  return {
    total: cardIds.length,
    creatures,
    spells,
    buildings,
    avgCost,
    curve,
    line,
  };
}

/** Count cards in deck that cannot be paid for by any of the 4 selected deck lands. */
export function countUnplayableCards(
  cardIds: readonly string[],
  lands: readonly LandType[],
): number {
  const landSet = new Set(lands);
  let count = 0;
  for (const cid of cardIds) {
    const card = catalog.getCard(cid);
    if (card && card.landType !== 'rainbow' && !landSet.has(card.landType)) {
      count += 1;
    }
  }
  return count;
}

export interface LandBalanceEntry {
  landType: LandType;
  cardCount: number;
  landSlots: number;
  warning: 'missing_land' | 'low_lands' | null;
}

/**
 * Compares cards per land type against the 4 chosen land slots so players
 * can spot missing lands or overloaded single-land splashes at a glance.
 */
export function computeLandBalance(
  cardIds: readonly string[],
  lands: readonly LandType[],
): LandBalanceEntry[] {
  const cardCounts = new Map<LandType, number>();
  for (const cid of cardIds) {
    const card = catalog.getCard(cid);
    if (!card) continue;
    cardCounts.set(card.landType, (cardCounts.get(card.landType) ?? 0) + 1);
  }

  const slotCounts = new Map<LandType, number>();
  for (const lt of lands) {
    slotCounts.set(lt, (slotCounts.get(lt) ?? 0) + 1);
  }

  const result: LandBalanceEntry[] = [];
  for (const landType of LAND_TYPES) {
    const cardCount = cardCounts.get(landType) ?? 0;
    const landSlots = slotCounts.get(landType) ?? 0;
    if (cardCount === 0 && landSlots === 0) continue;

    let warning: LandBalanceEntry['warning'] = null;
    if (landType !== 'rainbow' && cardCount > 0 && landSlots === 0) {
      warning = 'missing_land';
    } else if (landType !== 'rainbow' && cardCount >= 12 && landSlots === 1) {
      warning = 'low_lands';
    }
    result.push({ landType, cardCount, landSlots, warning });
  }
  return result;
}
