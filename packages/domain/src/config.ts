// Rule parameters (docs/CONFIG.md). The domain has no default values — the caller provides them.

export interface GameConfig {
  startingLives: number;
  teamStartingLives: number;
  /** Optional explicit FFA life ceiling (defaults to startingLives, docs/CONFIG.md). */
  maxLives?: number;
  teamSize: number;
  minPlayers: number;
  maxPlayers: number;
  deckSize: number;
  startingHandSize: number;
  mulliganCount: number;
  actionsPerTurn: number;
  landsPerPlayer: number;
  landRequirementPerCard: number;
  freeDrawsPerTurn: number;
  extraDrawCost: number;
  companionMaxInPlay: number;
  copyLimit: number;
}
