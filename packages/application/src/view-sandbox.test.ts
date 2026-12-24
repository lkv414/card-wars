import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, runSandboxAbility, type MatchState } from '@card-wars/domain';
import { catalog, deckPresets } from '@card-wars/content';
import { PlayerViewSchema } from '@card-wars/protocol';
import { viewFor } from './view';

const deps = {
  config: {
    startingLives: 25,
    teamStartingLives: 40,
    teamSize: 2,
    minPlayers: 2,
    maxPlayers: 4,
    deckSize: 40,
    startingHandSize: 5,
    mulliganCount: 1,
    actionsPerTurn: 2,
    landsPerPlayer: 4,
    landRequirementPerCard: 1,
    freeDrawsPerTurn: 1,
    extraDrawCost: 1,
    companionMaxInPlay: 1,
    copyLimit: 3,
  },
  catalog,
};

function startedMatch(): MatchState {
  const { state } = createMatch(deps, {
    players: [
      { id: 'p1', nickname: 'Тестер', heroId: deckPresets[0]!.heroId, deck: [...deckPresets[0]!.deck], lands: [...deckPresets[0]!.lands] },
      { id: 'p2', nickname: 'Соперник', heroId: deckPresets[1]!.heroId, deck: [...deckPresets[1]!.deck], lands: [...deckPresets[1]!.lands] },
    ],
    seed: 99,
  });
  const k1 = applyCommand(state, { type: 'keep_hand', player: 'p1' }, deps);
  if (!k1.ok) throw new Error(k1.rejected.message);
  const k2 = applyCommand(k1.state, { type: 'keep_hand', player: 'p2' }, deps);
  if (!k2.ok) throw new Error(k2.rejected.message);
  return k2.state;
}

describe('viewFor synthetic pending choice', () => {
  it('serializes syntheticTitle, syntheticText, validTargets, and keeps myPeek strictly owner-only', () => {
    const s = startedMatch();
    const res = runSandboxAbility(
      s,
      'p1',
      {
        kind: 'passive',
        targets: [{ kind: 'peek_card', label: 'Выберите карту для сброса' }],
        effect: [
          { op: 'peek_deck_top', count: 3 },
          { op: 'resolve_peek_discard_draw', card: { kind: 'choice', index: 0 } },
        ],
        text: 'Возьмите 3 карты с верха колоды: 1 в сброс, 2 в руку.',
      },
      deps,
      { title: 'Эталонный просмотр' },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const ownerView = viewFor(deps, res.state, 'p1');
    const parsedOwner = PlayerViewSchema.parse(ownerView);
    expect(parsedOwner.myPeek).toHaveLength(3);
    expect(parsedOwner.pending?.syntheticTitle).toBe('Эталонный просмотр');
    expect(parsedOwner.pending?.syntheticText).toBe('Возьмите 3 карты с верха колоды: 1 в сброс, 2 в руку.');
    expect(parsedOwner.pending?.askKind).toBe('peek_card');
    expect(parsedOwner.pending?.validTargets).toHaveLength(3);

    const oppView = viewFor(deps, res.state, 'p2');
    const parsedOpp = PlayerViewSchema.parse(oppView);
    expect(parsedOpp.myPeek).toHaveLength(0);
    expect(parsedOpp.pending?.validTargets).toBeUndefined();
  });
});
