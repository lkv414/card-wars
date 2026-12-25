import rawTrainedData from './bot-weights.json' with { type: 'json' };

// Data-driven evaluation weights and offline self-play priors loaded from JSON.
// Zero hardcoded card IDs or names appear here; regenerate via `pnpm run bot:train`.

export interface BotEvalWeights {
  myLifeNormal: number;
  myLifeDanger: number;
  oppLifeNormal: number;
  oppLifeKill: number;
  incomingNormal: number;
  incomingDanger: number;
  playerBurn: number;
  allyAttack: number;
  allyDefense: number;
  enemyAttack: number;
  enemyDefense: number;
  enemyCreatureBurn: number;
  myCreatureBurn: number;
  allyEngineMult: number;
  cardDraw: number;
  hellbentBonus: number;
  handCard: number;
  oppHandDisruption: number;
  buildingWithCreature: number;
  buildingEmpty: number;
  frozenLand: number;
}

export interface BotTrainedData {
  version: number;
  generatedAt: string;
  gamesSimulated: number;
  evalWeights: BotEvalWeights;
  boardThreat: Record<string, number>;
  cardPlayValue: Record<string, number>;
  pairSynergies: Record<string, number>;
  heroCardSynergies: Record<string, number>;
}

export const DEFAULT_EVAL_WEIGHTS: BotEvalWeights = {
  myLifeNormal: 10,
  myLifeDanger: 16,
  oppLifeNormal: 14,
  oppLifeKill: 20,
  incomingNormal: 9,
  incomingDanger: 14,
  playerBurn: 22,
  allyAttack: 4,
  allyDefense: 2.5,
  enemyAttack: 4.5,
  enemyDefense: 2.5,
  enemyCreatureBurn: 7,
  myCreatureBurn: 4,
  allyEngineMult: 0.7,
  cardDraw: 11,
  hellbentBonus: 18,
  handCard: 4,
  oppHandDisruption: 4,
  buildingWithCreature: 10,
  buildingEmpty: 6,
  frozenLand: 6,
};

function sanitizeWeights(raw: Partial<BotEvalWeights> | undefined): BotEvalWeights {
  const out: BotEvalWeights = { ...DEFAULT_EVAL_WEIGHTS };
  if (!raw) return out;
  for (const key of Object.keys(DEFAULT_EVAL_WEIGHTS) as Array<keyof BotEvalWeights>) {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out[key] = val;
    }
  }
  return out;
}

const parsed = rawTrainedData as Partial<BotTrainedData>;

export const ACTIVE_BOT_DATA: BotTrainedData = {
  version: typeof parsed.version === 'number' ? parsed.version : 1,
  generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '',
  gamesSimulated: typeof parsed.gamesSimulated === 'number' ? parsed.gamesSimulated : 0,
  evalWeights: sanitizeWeights(parsed.evalWeights),
  boardThreat: parsed.boardThreat ?? {},
  cardPlayValue: parsed.cardPlayValue ?? {},
  pairSynergies: parsed.pairSynergies ?? {},
  heroCardSynergies: parsed.heroCardSynergies ?? {},
};

export function getBotEvalWeights(override?: Partial<BotEvalWeights>): BotEvalWeights {
  if (!override) return ACTIVE_BOT_DATA.evalWeights;
  return { ...ACTIVE_BOT_DATA.evalWeights, ...override };
}

export function learnedBoardThreat(cardId: string): number {
  return ACTIVE_BOT_DATA.boardThreat[cardId] ?? 0;
}

export function learnedCardPlayValue(cardId: string): number {
  return ACTIVE_BOT_DATA.cardPlayValue[cardId] ?? 0;
}

export function pairSynergyKey(cardIdA: string, cardIdB: string): string {
  return cardIdA < cardIdB ? `${cardIdA}|${cardIdB}` : `${cardIdB}|${cardIdA}`;
}

export function learnedPairSynergy(cardIdA: string, cardIdB: string): number {
  if (cardIdA === cardIdB) return 0;
  return ACTIVE_BOT_DATA.pairSynergies[pairSynergyKey(cardIdA, cardIdB)] ?? 0;
}

export function heroCardSynergyKey(heroId: string, cardId: string): string {
  return `${heroId}|${cardId}`;
}

export function learnedHeroCardSynergy(heroId: string, cardId: string): number {
  return ACTIVE_BOT_DATA.heroCardSynergies[heroCardSynergyKey(heroId, cardId)] ?? 0;
}
