import type { CardCatalog, CardData, GameConfig, HeroData, LandType } from '@card-wars/domain';
import type { BotDifficulty } from '@card-wars/protocol';
import { cards as allCatalogCards, deckPresets, heroes as allCatalogHeroes, officialDecks } from '@card-wars/content';
import {
  learnedBoardThreat,
  learnedCardPlayValue,
  learnedHeroCardSynergy,
  learnedPairSynergy,
} from './bot-weights';
import { presetDeck, validateDeck, type DeckSetup } from './deck';

// 100% data-driven counter-deck builder for lobby bots.
// Zero hardcoded card IDs or hero IDs: derives traits strictly from catalog
// metadata and empirical offline weights from bot-weights.json.

type PhysicalLand = Exclude<LandType, 'rainbow'>;

const PHYSICAL_LANDS: PhysicalLand[] = ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'lava'];

interface OppProfile {
  burn: number;
  swarm: number;
  control: number;
  bigBody: number;
  lands: Map<PhysicalLand, number>;
}

interface CardTraits {
  healShield: number;
  burn: number;
  removal: number;
  drawRecursion: number;
  lowCostTempo: number;
  highAtk: number;
  landHateTargets: Set<PhysicalLand>;
}

function makeRng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function abilityTextOf(card: CardData | HeroData): string {
  const desc = 'description' in card && typeof card.description === 'string' ? card.description : '';
  if ('abilities' in card && Array.isArray(card.abilities)) {
    return `${desc} ${card.abilities.map((a) => a.text ?? '').join(' ')}`.toLowerCase();
  }
  if ('ability' in card && card.ability) {
    return `${desc} ${card.ability.text ?? ''}`.toLowerCase();
  }
  return desc.toLowerCase();
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function cardPower(cardId: string): number {
  return learnedCardPlayValue(cardId) + 0.7 * learnedBoardThreat(cardId);
}

function classifyCardTraits(card: CardData): CardTraits {
  const txt = abilityTextOf(card);
  const ops = (card.abilities ?? []).flatMap((a) =>
    Array.isArray(a.effect) ? a.effect.map((e) => e.op) : a.effect ? [a.effect.op] : [],
  );

  const hasHealOrShield =
    ops.includes('heal') ||
    ops.includes('gain_shield') ||
    ops.includes('guard_player') ||
    /восстанов|сними.*урон|вместо себя нанеси|щит|предотврат/.test(txt);

  const hasBurn =
    ops.includes('burn_creature') ||
    /подожг|ожог|горящ/.test(txt);

  const hasRemoval =
    ops.includes('destroy') ||
    ops.includes('deal_damage') ||
    ops.includes('remove_from_game') ||
    /уничтож|нанеси \d+ урон|удали из игры|соседн.*урон|каждому существу/.test(txt);

  const hasDrawOrRecursion =
    ops.includes('draw_cards') ||
    ops.includes('return_from_discard') ||
    ops.includes('play_from_discard') ||
    ops.includes('gain_actions') ||
    /возьми|берёт|из твоего сброса|из сброса|получи \d+ действи/.test(txt);

  const landHateTargets = new Set<PhysicalLand>();
  if (/кукуруз/.test(txt)) landHateTargets.add('corn');
  if (/син(ие|их|ей)|равнин/.test(txt)) landHateTargets.add('blue');
  if (/добр(ые|ой|ую|ых)/.test(txt)) landHateTargets.add('good');
  if (/мороз|ледян/.test(txt)) landHateTargets.add('ice');
  if (/песчан/.test(txt)) landHateTargets.add('sand');
  if (/болот/.test(txt)) landHateTargets.add('swamp');
  if (/лав|призрак/.test(txt)) landHateTargets.add('lava');

  const highDef = card.type === 'creature' && (card.defense ?? 0) >= 8;
  return {
    healShield: hasHealOrShield ? 1 : highDef ? 0.35 : 0,
    burn: hasBurn ? 1 : 0,
    removal: hasRemoval ? 1 : 0,
    drawRecursion: hasDrawOrRecursion ? 1 : 0,
    lowCostTempo: card.cost <= 1 && card.type === 'creature' ? 1 : 0,
    highAtk: card.type === 'creature' && (card.attack ?? 0) >= 3 ? 1 : 0,
    landHateTargets,
  };
}

// Lazy cache of card traits (immutable catalog data).
let traitsCache: Map<string, CardTraits> | null = null;
function getCardTraits(card: CardData): CardTraits {
  if (!traitsCache) {
    traitsCache = new Map();
    for (const c of allCatalogCards) traitsCache.set(c.id, classifyCardTraits(c));
  }
  let cached = traitsCache.get(card.id);
  if (!cached) {
    cached = classifyCardTraits(card);
    traitsCache.set(card.id, cached);
  }
  return cached;
}

function analyzeOpponents(opponentDecks: DeckSetup[], catalog: CardCatalog): OppProfile {
  const lands = new Map<PhysicalLand, number>();
  if (opponentDecks.length === 0) {
    return { burn: 0.3, swarm: 0.3, control: 0.3, bigBody: 0.3, lands };
  }

  let totalCards = 0;
  let totalCreatures = 0;
  let lowCreatures = 0;
  let burnCards = 0;
  let spells = 0;
  let controlCards = 0;
  let totalDef = 0;
  let highCostCards = 0;
  let totalCost = 0;
  let totalLands = 0;

  for (const deck of opponentDecks) {
    for (const l of deck.lands) {
      if (l === 'rainbow') continue;
      lands.set(l, (lands.get(l) ?? 0) + 1);
      totalLands++;
    }
    for (const cid of deck.cards) {
      const card = catalog.getCard(cid);
      if (!card) continue;
      totalCards++;
      totalCost += card.cost;
      if (card.cost >= 2) highCostCards++;
      const txt = abilityTextOf(card);
      if (card.landType === 'lava' || /подожг|ожог|горящ/.test(txt)) burnCards++;
      if (card.type === 'spell') spells++;
      if (/мороз|сброс|удали/.test(txt)) controlCards++;
      if (card.type === 'creature') {
        totalCreatures++;
        if (card.cost <= 1) lowCreatures++;
        totalDef += card.defense ?? 0;
      }
    }
  }

  const lavaShare = totalLands > 0 ? (lands.get('lava') ?? 0) / totalLands : 0;
  const avgCost = totalCards > 0 ? totalCost / totalCards : 1.2;
  const avgDef = totalCreatures > 0 ? totalDef / totalCreatures : 6;

  return {
    burn: clamp01(lavaShare * 0.7 + (totalCards > 0 ? (burnCards / totalCards) * 1.4 : 0)),
    swarm: clamp01(
      (totalCards > 0 ? lowCreatures / totalCards : 0) * 1.15 + (avgCost <= 1.15 ? 0.35 : 0),
    ),
    control: clamp01(
      totalCards > 0 ? (spells / totalCards) * 0.9 + (controlCards / totalCards) * 1.5 : 0,
    ),
    bigBody: clamp01(
      (avgDef >= 8 ? 0.45 : Math.max(0, (avgDef - 5) * 0.12)) +
        (totalCards > 0 ? (highCostCards / totalCards) * 1.3 : 0),
    ),
    lands,
  };
}

function counterTraitBonus(card: CardData, opp: OppProfile): number {
  const t = getCardTraits(card);
  let bonus = 0;
  bonus += t.healShield * opp.burn * 6.5;
  bonus += (t.lowCostTempo + t.drawRecursion * 0.8 + t.burn * 0.6) * opp.control * 4.5;
  bonus += (t.removal * 1.1 + t.burn * 0.7 + t.healShield * 0.4) * opp.swarm * 5.0;
  bonus += (t.burn * 1.0 + t.removal * 0.8 + t.highAtk * 0.7) * opp.bigBody * 4.5;
  for (const hated of t.landHateTargets) {
    if ((opp.lands.get(hated) ?? 0) > 0) bonus += 2.2;
  }
  return bonus;
}

function curvePreference(cost: number): number {
  if (cost === 0) return 3.2;
  if (cost === 1) return 2.4;
  if (cost === 2) return 0.6;
  return -3.0;
}

function heroAbilityCounterBonus(hero: HeroData, opp: OppProfile): number {
  const txt = abilityTextOf(hero);
  let score = 0;
  if (/смертельн|жизн|восстанов|предотврат/.test(txt)) {
    score += (opp.burn + opp.swarm) * 8;
  }
  if (/возьми|действи/.test(txt)) {
    score += (opp.control + opp.bigBody) * 6 + 3;
  }
  if (/урон|подожг|ожог|уничтож/.test(txt)) {
    score += (opp.swarm + opp.bigBody) * 5;
  }
  return score;
}

function isCastable(card: CardData, landCounts: Map<PhysicalLand, number>): boolean {
  if (card.type === 'companion') return false;
  if (card.landType === 'rainbow') return true;
  return card.cost <= (landCounts.get(card.landType) ?? 0);
}

function landCountsOf(lands: PhysicalLand[]): Map<PhysicalLand, number> {
  const m = new Map<PhysicalLand, number>();
  for (const lt of lands) m.set(lt, (m.get(lt) ?? 0) + 1);
  return m;
}

function heroMaxAttackLimit(hero: HeroData): number | null {
  if (hero.deckRules?.maxCreatureAttack !== undefined) {
    return hero.deckRules.maxCreatureAttack;
  }
  const txt = abilityTextOf(hero);
  const match = txt.match(/атакой больше (\d+)/);
  return match ? Number.parseInt(match[1]!, 10) : null;
}

/**
 * Automatically assemble a legal, competitive, opponent-aware 40-card deck
 * for a lobby bot using catalog traits and offline-trained weights.
 */
export function buildCounterBotDeck(
  opponentDecks: DeckSetup[],
  deps: { config: GameConfig; catalog: CardCatalog },
  seed: number,
): DeckSetup {
  const { config, catalog } = deps;
  const rand = makeRng(seed);
  const opp = analyzeOpponents(opponentDecks, catalog);

  const playableCards = allCatalogCards.filter((c) => c.type !== 'companion');

  // 1) Score each physical land by top-15 card power + counter fit + small jitter.
  const landScores = PHYSICAL_LANDS.map((land) => {
    const lc = playableCards.filter((c) => c.landType === land && c.cost <= 2);
    const scored = lc
      .map((c) => cardPower(c.id) + counterTraitBonus(c, opp) + curvePreference(c.cost))
      .sort((a, b) => b - a);
    const top15 = scored.slice(0, 15);
    const meanTop = top15.length > 0 ? top15.reduce((s, v) => s + v, 0) / top15.length : 0;
    const jitter = (rand() - 0.5) * 3.2;
    return { land, score: meanTop + jitter };
  }).sort((a, b) => b.score - a.score);

  const l1 = landScores[0]!.land;
  const l2 = landScores[1]!.land;
  const gap = landScores[0]!.score - landScores[1]!.score;

  // Choose land split maximizing castable top-card value.
  const candidateSplits: PhysicalLand[][] =
    gap > 5.0
      ? [[l1, l1, l1, l1], [l1, l1, l1, l2]]
      : [[l1, l1, l1, l2], [l1, l1, l2, l2], [l1, l1, l1, l1]];

  let bestLands: PhysicalLand[] = candidateSplits[0]!;
  let bestSplitScore = -Infinity;
  for (const split of candidateSplits) {
    const counts = landCountsOf(split);
    const castableTop = playableCards
      .filter((c) => isCastable(c, counts))
      .map((c) => cardPower(c.id) + counterTraitBonus(c, opp) + curvePreference(c.cost))
      .sort((a, b) => b - a)
      .slice(0, 20);
    const total = castableTop.reduce((s, v) => s + v, 0) + (rand() - 0.5) * 4;
    if (total > bestSplitScore) {
      bestSplitScore = total;
      bestLands = split;
    }
  }

  const landCounts = landCountsOf(bestLands);
  const castablePool = playableCards.filter((c) => isCastable(c, landCounts));
  const top25Ids = [...castablePool]
    .sort((a, b) => (cardPower(b.id) + counterTraitBonus(b, opp)) - (cardPower(a.id) + counterTraitBonus(a, opp)))
    .slice(0, 25)
    .map((c) => c.id);

  // 2) Pick best hero from synergy + counter ability fit + small top-3 variety.
  const heroRanked = allCatalogHeroes
    .map((hero) => {
      let syn = 0;
      for (const cid of top25Ids) {
        const v = learnedHeroCardSynergy(hero.id, cid);
        if (v > 0) syn += v;
      }
      return {
        hero,
        score: syn * 1.1 + heroAbilityCounterBonus(hero, opp) + (rand() - 0.5) * 2.5,
      };
    })
    .sort((a, b) => b.score - a.score);

  const chosenHero = heroRanked[Math.floor(rand() * Math.min(3, heroRanked.length))]?.hero ?? allCatalogHeroes[0]!;
  const maxAtk = heroMaxAttackLimit(chosenHero);
  const targetDeckSize = config.deckSize + (chosenHero.deckRules?.minDeckSizeDelta ?? 0);
  const researchNotesRule = chosenHero.deckRules?.startingResearchNotes;

  // 3) Greedily assemble castable cards with curve targets & live pair synergies.
  const usablePool =
    maxAtk === null
      ? castablePool
      : castablePool.filter((c) => c.type !== 'creature' || (c.attack ?? 0) <= maxAtk);

  const baseScores = new Map<string, number>();
  for (const c of usablePool) {
    const score =
      cardPower(c.id) +
      learnedHeroCardSynergy(chosenHero.id, c.id) * 1.2 +
      counterTraitBonus(c, opp) +
      curvePreference(c.cost) +
      (rand() - 0.5) * 1.8;
    baseScores.set(c.id, score);
  }

  const chosenCards: string[] = [];
  const counts = new Map<string, number>();
  const costCounts = new Map<number, number>();
  const uniqueChosen: string[] = [];

  if (researchNotesRule) {
    const noteCandidates = [...usablePool]
      .filter((c) => c.type === researchNotesRule.cardType && c.cost === researchNotesRule.exactCost)
      .sort((a, b) => (baseScores.get(b.id) ?? 0) - (baseScores.get(a.id) ?? 0));
    const seenNotes = new Set<string>();
    for (const c of noteCandidates) {
      if (seenNotes.size >= researchNotesRule.count) break;
      if (researchNotesRule.distinct && seenNotes.has(c.id)) continue;
      seenNotes.add(c.id);
      chosenCards.push(c.id);
      counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
      costCounts.set(c.cost, (costCounts.get(c.cost) ?? 0) + 1);
      uniqueChosen.push(c.id);
    }
  }
  const curveCap = (cost: number): number => {
    if (cost === 0) return 12;
    if (cost === 1) return 22;
    if (cost === 2) return 10;
    return 3;
  };
  const curveTargetPenalty = (cost: number): number => {
    const cur = costCounts.get(cost) ?? 0;
    if (cur >= curveCap(cost)) return -14;
    if (cost === 0 && cur < 8) return 2.8;
    if (cost === 1 && cur < 18) return 1.8;
    if (cost === 2 && cur < 6) return 0.6;
    return 0;
  };

  while (chosenCards.length < targetDeckSize) {
    let bestCard: CardData | null = null;
    let bestScore = -Infinity;

    for (const c of usablePool) {
      const curCopies = counts.get(c.id) ?? 0;
      if (curCopies >= config.copyLimit) continue;
      let syn = 0;
      for (const pid of uniqueChosen) syn += learnedPairSynergy(c.id, pid);
      const total = (baseScores.get(c.id) ?? 0) + syn * 0.45 + curveTargetPenalty(c.cost);
      if (total > bestScore) {
        bestScore = total;
        bestCard = c;
      }
    }

    if (!bestCard) break;
    const rankPos = bestScore;
    const curCopies = counts.get(bestCard.id) ?? 0;
    const remaining = targetDeckSize - chosenCards.length;
    const wantedTotalCopies = rankPos >= 14 ? Math.min(config.copyLimit, 3) : rankPos >= 8 ? 2 : 1;
    const addQty = Math.min(
      remaining,
      config.copyLimit - curCopies,
      Math.max(1, wantedTotalCopies - curCopies),
    );
    for (let i = 0; i < addQty; i++) {
      chosenCards.push(bestCard.id);
      costCounts.set(bestCard.cost, (costCounts.get(bestCard.cost) ?? 0) + 1);
    }
    if (curCopies === 0) uniqueChosen.push(bestCard.id);
    counts.set(bestCard.id, curCopies + addQty);
  }

  // Deterministic refill if curve caps ever prevented reaching targetDeckSize.
  if (chosenCards.length < targetDeckSize) {
    const fallbackSorted = [...usablePool].sort((a, b) => (baseScores.get(b.id) ?? 0) - (baseScores.get(a.id) ?? 0));
    for (const c of fallbackSorted) {
      while (chosenCards.length < targetDeckSize && (counts.get(c.id) ?? 0) < config.copyLimit) {
        chosenCards.push(c.id);
        counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
      }
      if (chosenCards.length >= targetDeckSize) break;
    }
  }

  const deck: DeckSetup = {
    heroId: chosenHero.id,
    lands: bestLands,
    cards: chosenCards,
  };
  const check = validateDeck(deck, deps);
  if (check.ok) return check.deck;
  return presetDeck(deckPresets[0]!);
}

/**
 * Assemble an auto-deck matching the bot's difficulty tier:
 * - `novice`: random thematic starter deck from `officialDecks` (zero counter-picking).
 * - `standard`: cohesive legal deck without opponent counter-picking.
 * - `master`: full opponent-aware counter-deck.
 */
export function buildBotDeckForDifficulty(
  difficulty: BotDifficulty,
  opponentDecks: DeckSetup[],
  deps: { config: GameConfig; catalog: CardCatalog },
  seed: number,
): DeckSetup {
  if (difficulty === 'novice') {
    const pool = officialDecks;
    if (pool.length > 0) {
      const idx = (seed >>> 0) % pool.length;
      const chosen = pool[idx]!;
      const deck: DeckSetup = {
        heroId: chosen.heroId,
        lands: [...chosen.lands],
        cards: [...chosen.deck],
      };
      const check = validateDeck(deck, deps);
      if (check.ok) return check.deck;
    }
    return presetDeck(deckPresets[(seed >>> 0) % deckPresets.length]!);
  }
  if (difficulty === 'standard') {
    return buildCounterBotDeck([], deps, seed);
  }
  return buildCounterBotDeck(opponentDecks, deps, seed);
}
