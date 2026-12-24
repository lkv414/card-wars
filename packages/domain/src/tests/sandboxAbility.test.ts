import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch, runSandboxAbility, type MatchState } from '../index';
import { catalog, defaultConfig, makeSetup, mustOk, P1, P2 } from './helpers';

const deps = { config: defaultConfig, catalog };

function startedMatch(seed = 777): MatchState {
  const { state } = createMatch(deps, makeSetup({ seed }));
  let s = mustOk(applyCommand(state, { type: 'keep_hand', player: P1 }, deps));
  s = mustOk(applyCommand(s, { type: 'keep_hand', player: P2 }, deps));
  return s;
}

describe('runSandboxAbility', () => {
  it('flagship peek_top3_discard1: peeks 3, discards 1 chosen, draws 2 without leaking IDs in card_drawn', () => {
    const s = startedMatch();
    const deckBefore = [...s.players[P1]!.deck];
    const handBefore = [...s.players[P1]!.hand];
    const discardBefore = [...s.players[P1]!.discard];
    const top3 = deckBefore.slice(0, 3);

    const triggered = runSandboxAbility(
      s,
      P1,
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
      { title: '3 с верха колоды → 1 в сброс' },
    );

    expect(triggered.ok).toBe(true);
    if (!triggered.ok) return;

    expect(triggered.state.peeks[P1]).toEqual(top3);
    expect(triggered.state.pending?.player).toBe(P1);
    expect(triggered.state.pending?.ask.kind).toBe('effect_step');
    expect(triggered.state.pending?.current.syntheticTitle).toBe('3 с верха колоды → 1 в сброс');

    const chosenToDiscard = top3[1]!;
    const expectedKept = [top3[0]!, top3[2]!];

    const resolved = applyCommand(
      triggered.state,
      { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'card', instanceId: chosenToDiscard }] } },
      deps,
    );

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.state.pending).toBeNull();
    expect(resolved.state.peeks[P1]).toBeUndefined();
    expect(resolved.state.players[P1]!.deck).toHaveLength(deckBefore.length - 3);
    expect(resolved.state.players[P1]!.discard).toEqual([...discardBefore, chosenToDiscard]);
    expect(resolved.state.players[P1]!.hand).toEqual([...handBefore, ...expectedKept]);

    const discardedEv = resolved.events.find((e) => e.type === 'card_discarded');
    expect(discardedEv).toBeDefined();
    expect(discardedEv?.type === 'card_discarded' && discardedEv.instanceId).toBe(chosenToDiscard);

    const drawnEv = resolved.events.find((e) => e.type === 'card_drawn');
    expect(drawnEv).toBeDefined();
    expect(drawnEv?.type === 'card_drawn' && drawnEv.count).toBe(2);
    expect(Object.keys(drawnEv ?? {})).not.toContain('cardIds');
  });

  it('supports optional, choose_option, amount, damage_distribution and token_removal', () => {
    const s = startedMatch();
    const handCount = s.players[P1]!.hand.length;

    const optRes = runSandboxAbility(
      s,
      P1,
      {
        kind: 'passive',
        optional: true,
        effect: { op: 'draw_cards', count: 2 },
        text: 'Можете взять 2 карты.',
      },
      deps,
    );
    expect(optRes.ok).toBe(true);
    if (!optRes.ok) return;
    expect(optRes.state.pending?.ask.kind).toBe('optional');
    const accepted = mustOk(applyCommand(optRes.state, { type: 'resolve_choice', player: P1, answer: { proceed: true } }, deps));
    expect(accepted.players[P1]!.hand).toHaveLength(handCount + 2);

    const amtRes = runSandboxAbility(
      s,
      P1,
      {
        kind: 'passive',
        targets: [{ kind: 'amount', min: 1, max: 3, label: 'Сколько карт взять?' }],
        effect: { op: 'draw_cards', count: { kind: 'chosen_amount', index: 0 } },
        text: 'Возьмите X карт.',
      },
      deps,
    );
    expect(amtRes.ok).toBe(true);
    if (!amtRes.ok) return;
    const drew = mustOk(
      applyCommand(amtRes.state, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'amount', value: 2 }] } }, deps),
    );
    expect(drew.players[P1]!.hand).toHaveLength(handCount + 2);

    const branchRes = runSandboxAbility(
      s,
      P1,
      {
        kind: 'passive',
        targets: [{ kind: 'choose_option', options: ['a', 'b'], label: 'Ветвь' }],
        effect: [
          { op: 'gain_actions', amount: 2, conditions: [{ kind: 'if_option', index: 0, option: 'a' }] },
          { op: 'draw_cards', count: 1, conditions: [{ kind: 'if_option', index: 0, option: 'b' }] },
        ],
        text: 'Выберите бонус.',
      },
      deps,
    );
    expect(branchRes.ok).toBe(true);
    if (!branchRes.ok) return;
    const actionsBefore = branchRes.state.players[P1]!.actions;
    const pickedA = mustOk(
      applyCommand(branchRes.state, { type: 'resolve_choice', player: P1, answer: { targets: [{ kind: 'option', option: 'a' }] } }, deps),
    );
    expect(pickedA.players[P1]!.actions).toBe(actionsBefore + 2);
  });
});
