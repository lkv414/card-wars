import { CONFIG } from '@card-wars/protocol';
import { cards, catalog, heroes, type LandType } from '@card-wars/content';
import { getEffectiveCopyLimit } from '../decks';

type PhysicalLand = Exclude<LandType, 'rainbow'>;
const PHYSICAL_LANDS: PhysicalLand[] = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'];

export interface SmartComboEntry {
  cards: string[];
  score: number;
  wr: number;
  loop?: string;
}

export interface SmartDeckData {
  version: number;
  gamesSimulated: number;
  cardPower: Record<string, number>;
  pairs: Array<[string, string, number]>;
  combos: SmartComboEntry[];
  heroCards: Record<string, Array<[string, number]>>;
  landCounters: Record<string, Array<[string, number]>>;
}

export interface SmartDeckOptions {
  seedCards: readonly string[];
  heroId: string;
  lands: readonly LandType[];
  lockHeroAndLands: boolean;
  poolLimits?: ReadonlyMap<string, number> | null;
  data: SmartDeckData;
}

export interface SmartDeckResult {
  heroId: string;
  lands: PhysicalLand[];
  cards: string[];
  addedCount: number;
  matchedComboNames: string[];
  matchedLoopKinds: string[];
  landsAdjusted: boolean;
  heroAdjusted: boolean;
}

let cachedPromise: Promise<SmartDeckData> | null = null;

/** Lazy-load compact empirical smart-deck data (~22-60 KB) only when the user clicks «Умный подбор». */
export function loadSmartDeckData(): Promise<SmartDeckData> {
  if (!cachedPromise) {
    cachedPromise = import('./smart-deck-data.json').then((mod) => {
      const raw = (mod as unknown as { default?: SmartDeckData }).default ?? (mod as unknown as SmartDeckData);
      return raw;
    });
  }
  return cachedPromise;
}

function extractCardLandHints(cardId: string): {
  refs: Set<PhysicalLand>;
  wantsDistinct: boolean;
} {
  const meta = catalog.getCard(cardId);
  const refs = new Set<PhysicalLand>();
  let wantsDistinct = false;
  if (!meta?.abilities) return { refs, wantsDistinct };
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec.kind === 'while_distinct_lands' || rec.kind === 'per_distinct_lands') wantsDistinct = true;
    if (rec.kind === 'per_lands' && !rec.landType) wantsDistinct = true;
    for (const [k, v] of Object.entries(rec)) {
      if ((k === 'landType' || k === 'zoneLandType') && typeof v === 'string' && v !== 'rainbow' && v !== 'chosen') {
        const pl = v as PhysicalLand;
        if (PHYSICAL_LANDS.includes(pl) && pl !== meta.landType) refs.add(pl);
      } else {
        walk(v);
      }
    }
  };
  walk(meta.abilities);
  return { refs, wantsDistinct };
}

function normalizeLands(lands: readonly LandType[]): PhysicalLand[] {
  const out: PhysicalLand[] = lands.slice(0, CONFIG.landsPerPlayer).map((l) => (l === 'rainbow' ? 'blue' : l));
  while (out.length < CONFIG.landsPerPlayer) out.push(out[0] ?? 'blue');
  return out;
}

function costBucket(cost: number): 0 | 1 | 2 | 3 {
  if (cost <= 0) return 0;
  if (cost === 1) return 1;
  if (cost === 2) return 2;
  return 3;
}

function buildPairLookup(data: SmartDeckData): Map<string, Map<string, number>> {
  const map = new Map<string, Map<string, number>>();
  const add = (a: string, b: string, val: number) => {
    let inner = map.get(a);
    if (!inner) {
      inner = new Map();
      map.set(a, inner);
    }
    inner.set(b, Math.max(inner.get(b) ?? 0, val));
  };
  for (const [a, b, val] of data.pairs) {
    add(a, b, val);
    add(b, a, val);
  }
  return map;
}

/**
 * Pure, data-driven smart deck autocompletion around player's chosen seed cards.
 * Zero hardcoded card IDs; respects official rules (40 cards, <=3 copies, 4 physical lands)
 * and optional Official 5 Sets poolLimits.
 */
export function buildSmartDeck(opts: SmartDeckOptions): SmartDeckResult {
  const { data, lockHeroAndLands, poolLimits } = opts;
  const maxCopy = (cid: string) => getEffectiveCopyLimit(cid, poolLimits);

  // 1) Preserve valid seed cards (respecting copy limit & optional poolLimits).
  const initialLands = normalizeLands(opts.lands);
  const kept: string[] = [];
  const counts = new Map<string, number>();
  for (const cid of opts.seedCards) {
    const meta = catalog.getCard(cid);
    if (!meta || meta.type === 'companion') continue;
    const limit = maxCopy(cid);
    if (limit <= 0) continue;
    const cur = counts.get(cid) ?? 0;
    if (cur >= limit) continue;
    counts.set(cid, cur + 1);
    kept.push(cid);
  }
  const seedSet = new Set(kept);
  const pairMap = buildPairLookup(data);

  // 2) Match best 2-5 card combos/loops against seed cards (or current lands when empty).
  const isComboLegalInPool = (combo: SmartComboEntry) => combo.cards.every((cid) => maxCopy(cid) > 0 && catalog.getCard(cid)?.type !== 'companion');

  const scoredCombos = data.combos
    .filter(isComboLegalInPool)
    .map((combo) => {
      let overlap = 0;
      let landMatch = 0;
      const landSet = new Set<LandType>([...initialLands, 'rainbow']);
      for (const cid of combo.cards) {
        if (seedSet.has(cid)) overlap++;
        const meta = catalog.getCard(cid);
        if (meta && landSet.has(meta.landType)) landMatch++;
      }
      const allFitInitial = landMatch === combo.cards.length;
      if (lockHeroAndLands && !allFitInitial) return { combo, rank: -1, overlap };
      if (kept.length > 0 && overlap === 0 && !allFitInitial) return { combo, rank: -1, overlap };
      const rank =
        overlap * 40 +
        (allFitInitial ? 12 : 0) +
        (combo.loop ? 10 : 0) +
        combo.score * 0.8 +
        (combo.wr - 50) * 0.25;
      return { combo, rank, overlap };
    })
    .filter((x) => x.rank > 0)
    .sort((a, b) => b.rank - a.rank);

  const chosenCombos: SmartComboEntry[] = [];
  const chosenComboCards = new Set<string>();
  const targetCombos = kept.length > 0 ? 3 : 2;
  for (const sc of scoredCombos) {
    if (chosenCombos.length >= targetCombos) break;
    if (lockHeroAndLands) {
      const landSet = new Set<LandType>([...initialLands, 'rainbow']);
      if (!sc.combo.cards.every((cid) => landSet.has(catalog.getCard(cid)?.landType ?? 'rainbow'))) continue;
    } else if (chosenCombos.length > 0) {
      // Avoid cramming too many incompatible physical lands when adding secondary combos.
      const trialLands = new Set<PhysicalLand>();
      for (const cid of [...kept, ...chosenComboCards, ...sc.combo.cards]) {
        const lt = catalog.getCard(cid)?.landType;
        if (lt && lt !== 'rainbow') trialLands.add(lt as PhysicalLand);
      }
      if (trialLands.size > CONFIG.landsPerPlayer) continue;
    }
    chosenCombos.push(sc.combo);
    for (const cid of sc.combo.cards) chosenComboCards.add(cid);
  }

  // 3) Compute optimal 4 physical lands (supports 1, 2, 3, or 4 distinct lands!) unless locked.
  let nextLands: PhysicalLand[] = [...initialLands];
  let landsAdjusted = false;
  if (!lockHeroAndLands && (kept.length > 0 || chosenCombos.length > 0)) {
    const reqMin = new Map<PhysicalLand, number>();
    const weightByLand = new Map<PhysicalLand, number>();
    let wantsDistinct = false;

    const noteCard = (cid: string, isSeed: boolean) => {
      const meta = catalog.getCard(cid);
      if (!meta) return;
      const w = isSeed ? 3 : 1.5;
      if (meta.landType !== 'rainbow') {
        const pl = meta.landType as PhysicalLand;
        reqMin.set(pl, Math.max(reqMin.get(pl) ?? 0, Math.max(1, meta.cost)));
        weightByLand.set(pl, (weightByLand.get(pl) ?? 0) + w);
      }
      const { refs, wantsDistinct: wd } = extractCardLandHints(cid);
      if (wd) wantsDistinct = true;
      for (const rl of refs) {
        reqMin.set(rl, Math.max(reqMin.get(rl) ?? 0, 1));
        weightByLand.set(rl, (weightByLand.get(rl) ?? 0) + w * 0.7);
      }
    };

    for (const cid of kept) noteCard(cid, true);
    for (const cid of chosenComboCards) {
      if (!seedSet.has(cid)) noteCard(cid, false);
    }

    if (reqMin.size > 0 || wantsDistinct) {
      const ordered = [...reqMin.entries()].sort((a, b) => {
        const wa = weightByLand.get(a[0]) ?? 0;
        const wb = weightByLand.get(b[0]) ?? 0;
        return wb - wa || b[1] - a[1];
      });
      const built: PhysicalLand[] = [];

      // Allocate minimum required copies per needed land up to 4 slots.
      for (const [lt, need] of ordered) {
        if (built.length >= CONFIG.landsPerPlayer) break;
        const add = Math.min(need, CONFIG.landsPerPlayer - built.length);
        for (let i = 0; i < add; i++) built.push(lt);
      }

      // If a card explicitly wants distinct lands, fill remaining slots with distinct initial lands or strong lands.
      if (wantsDistinct) {
        const used = new Set(built);
        for (const lt of initialLands) {
          if (built.length >= CONFIG.landsPerPlayer) break;
          if (!used.has(lt)) {
            built.push(lt);
            used.add(lt);
          }
        }
        for (const lt of PHYSICAL_LANDS) {
          if (built.length >= CONFIG.landsPerPlayer) break;
          if (!used.has(lt)) {
            built.push(lt);
            used.add(lt);
          }
        }
      } else if (built.length < CONFIG.landsPerPlayer) {
        const fill = ordered[0]?.[0] ?? initialLands[0] ?? 'blue';
        while (built.length < CONFIG.landsPerPlayer) built.push(fill);
      }

      if (built.length === CONFIG.landsPerPlayer) {
        nextLands = built;
        landsAdjusted = nextLands.some((l, i) => l !== initialLands[i]);
      }
    }
  }

  const landSet = new Set<LandType>([...nextLands, 'rainbow']);
  const landCounts = new Map<PhysicalLand, number>();
  for (const l of nextLands) landCounts.set(l, (landCounts.get(l) ?? 0) + 1);

  // 4) Pick synergistic hero ONLY when unlocked and deck is empty or current hero lacks synergy.
  let nextHeroId = opts.heroId;
  let heroAdjusted = false;
  if (!lockHeroAndLands) {
    const heroScoreFor = (hId: string): number => {
      const list = data.heroCards[hId] ?? [];
      let score = 0;
      for (const [cid, val] of list) {
        if (seedSet.has(cid) || chosenComboCards.has(cid)) score += val * 3;
        else if (landSet.has(catalog.getCard(cid)?.landType ?? 'rainbow')) score += val * 0.4;
      }
      return score;
    };
    const curScore = heroScoreFor(nextHeroId);
    if (kept.length === 0 || curScore <= 0) {
      let bestHero = nextHeroId;
      let bestScore = curScore;
      for (const h of heroes) {
        const s = heroScoreFor(h.id);
        if (s > bestScore + 0.5) {
          bestScore = s;
          bestHero = h.id;
        }
      }
      if (bestHero !== nextHeroId) {
        nextHeroId = bestHero;
        heroAdjusted = true;
      }
    }
  }

  const heroCardScores = new Map<string, number>();
  for (const [cid, val] of data.heroCards[nextHeroId] ?? []) {
    heroCardScores.set(cid, val);
  }

  // 5) Insert missing pieces of matched combos/loops first (flexible 2-3 copies).
  const deck: string[] = [...kept];
  const typeCounts: Record<'creature' | 'spell' | 'building', number> = { creature: 0, spell: 0, building: 0 };
  const costCounts: [number, number, number, number] = [0, 0, 0, 0];
  for (const cid of deck) {
    const meta = catalog.getCard(cid);
    if (!meta) continue;
    if (meta.type === 'creature' || meta.type === 'spell' || meta.type === 'building') typeCounts[meta.type]++;
    costCounts[costBucket(meta.cost)]++;
  }

  const isPlayableOnLands = (cid: string): boolean => {
    const meta = catalog.getCard(cid);
    if (!meta || meta.type === 'companion') return false;
    if (!landSet.has(meta.landType)) return false;
    if (meta.landType === 'rainbow' || meta.cost <= 0) return true;
    return meta.cost <= (landCounts.get(meta.landType as PhysicalLand) ?? 0);
  };

  const addOne = (cid: string): boolean => {
    if (deck.length >= CONFIG.deckSize) return false;
    const limit = maxCopy(cid);
    const cur = counts.get(cid) ?? 0;
    if (cur >= limit) return false;
    const meta = catalog.getCard(cid);
    if (!meta) return false;
    counts.set(cid, cur + 1);
    deck.push(cid);
    if (meta.type === 'creature' || meta.type === 'spell' || meta.type === 'building') typeCounts[meta.type]++;
    costCounts[costBucket(meta.cost)]++;
    return true;
  };

  for (const cid of chosenComboCards) {
    if (deck.length >= CONFIG.deckSize) break;
    if (!isPlayableOnLands(cid)) continue;
    const meta = catalog.getCard(cid);
    if (!meta) continue;
    const want = meta.cost <= 2 ? 2 : 1;
    while ((counts.get(cid) ?? 0) < Math.min(want, maxCopy(cid)) && deck.length < CONFIG.deckSize) {
      if (!addOne(cid)) break;
    }
  }

  // 6) Greedy synergy-aware fill up to CONFIG.deckSize (40 cards) with flexible 1x/2x/3x copies.
  const targetType: Record<'creature' | 'spell' | 'building', number> = {
    creature: 26,
    spell: 10,
    building: 4,
  };
  const targetCost: [number, number, number, number] = [5, 18, 11, 6];

  const eligible = cards.filter(
    (c) =>
      c.type !== 'companion' &&
      (c.type === 'creature' || c.type === 'spell' || c.type === 'building') &&
      maxCopy(c.id) > 0 &&
      isPlayableOnLands(c.id),
  );

  // Fallback if pool is tiny (e.g. restrictive poolLimits)
  const fillPool =
    eligible.length > 0
      ? eligible
      : cards.filter(
          (c) =>
            c.type !== 'companion' &&
            (c.type === 'creature' || c.type === 'spell' || c.type === 'building') &&
            maxCopy(c.id) > 0,
        );

  const scoreCandidate = (cid: string): number => {
    const meta = catalog.getCard(cid);
    if (!meta) return -999;
    const cur = counts.get(cid) ?? 0;
    let score = (data.cardPower[cid] ?? 0) * 1.1;
    score += (heroCardScores.get(cid) ?? 0) * 1.2;

    // Pair synergy with cards already in the deck
    const synInner = pairMap.get(cid);
    if (synInner) {
      for (const existingId of counts.keys()) {
        if (existingId === cid) continue;
        score += (synInner.get(existingId) ?? 0) * 1.3;
      }
    }

    // Cross-land bridge bonus when deck uses >= 2 physical lands
    if (landCounts.size >= 2) {
      const { refs, wantsDistinct } = extractCardLandHints(cid);
      if (wantsDistinct && landCounts.size >= 3) score += 8;
      for (const rl of refs) {
        if (landCounts.has(rl)) score += 6;
      }
    }

    // Mana curve & type balance
    const cb = costBucket(meta.cost);
    const costDeficit = targetCost[cb] - costCounts[cb];
    score += costDeficit > 0 ? Math.min(8, costDeficit * 1.4) : -2.5;
    if (meta.type === 'creature' || meta.type === 'spell' || meta.type === 'building') {
      const typeDeficit = targetType[meta.type] - typeCounts[meta.type];
      score += typeDeficit > 0 ? Math.min(6, typeDeficit * 0.7) : -2.0;
    }

    // Flexible copy counts: discourage blind 3x on high-cost cards, encourage diverse strong core
    if (cur === 1 && meta.cost <= 2 && (data.cardPower[cid] ?? 0) >= 4) score += 1.5;
    else if (cur >= 2 && meta.cost >= 3) score -= 9;
    else if (cur >= 2 && (data.cardPower[cid] ?? 0) < 6) score -= 4;
    else if (cur >= 1) score -= 1.5;

    // Basic stat sanity when empirical power is absent
    if (data.cardPower[cid] === undefined && meta.type === 'creature') {
      score += ((meta.attack ?? 0) + (meta.defense ?? 0)) * 0.35;
    }

    return score;
  };

  while (deck.length < CONFIG.deckSize) {
    let bestId: string | null = null;
    let bestScore = -Infinity;
    for (const c of fillPool) {
      if ((counts.get(c.id) ?? 0) >= maxCopy(c.id)) continue;
      const s = scoreCandidate(c.id);
      if (s > bestScore) {
        bestScore = s;
        bestId = c.id;
      }
    }
    if (!bestId) break;
    if (!addOne(bestId)) break;
  }

  const matchedComboNames = chosenCombos.map((combo) =>
    combo.cards
      .slice(0, 3)
      .map((cid) => catalog.getCard(cid)?.name ?? cid)
      .join(' + '),
  );
  const matchedLoopKinds = [...new Set(chosenCombos.map((c) => c.loop).filter((x): x is string => Boolean(x)))];

  return {
    heroId: nextHeroId,
    lands: nextLands,
    cards: deck,
    addedCount: Math.max(0, deck.length - kept.length),
    matchedComboNames,
    matchedLoopKinds,
    landsAdjusted,
    heroAdjusted,
  };
}
