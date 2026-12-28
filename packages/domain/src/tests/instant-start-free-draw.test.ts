import { describe, expect, it } from 'vitest';
import { applyCommand, createMatch } from '../index';
import { P1, P2, catalog, defaultConfig, makeSetup } from './helpers';

const deps = { config: defaultConfig, catalog };

describe('instantStart & manualFreeDraw', () => {
  it('starts immediately in running with 5 cards, 1 free draw, and optional round-1 mulligan', () => {
    const setup = makeSetup({ seed: 42 });
    const { state } = createMatch(deps, {
      ...setup,
      instantStart: true,
      manualFreeDraw: true,
    });

    expect(state.status).toBe('running');
    expect(state.phase).toBe('main');
    expect(state.players[P1]!.hand.length).toBe(5);
    expect(state.players[P1]!.actions).toBe(2);
    expect(state.players[P1]!.freeDrawsRemaining).toBe(1);
    expect(state.players[P1]!.mulliganLocked).toBe(false);

    // Optional mulligan works during round 1 before taking an action
    const mullRes = applyCommand(state, { type: 'mulligan', player: P1 }, deps);
    expect(mullRes.ok).toBe(true);
    if (!mullRes.ok) return;
    expect(mullRes.state.players[P1]!.hand.length).toBe(5);
    expect(mullRes.state.players[P1]!.mulligansUsed).toBe(1);
    expect(mullRes.state.players[P1]!.mulliganLocked).toBe(true);

    // Second mulligan rejected
    const mull2 = applyCommand(mullRes.state, { type: 'mulligan', player: P1 }, deps);
    expect(mull2.ok).toBe(false);
    if (!mull2.ok) expect(mull2.rejected.code).toBe('mulligan_unavailable');

    // Manual free draw draws 1 card for 0 AP
    const drawRes = applyCommand(mullRes.state, { type: 'draw_free', player: P1 }, deps);
    expect(drawRes.ok).toBe(true);
    if (!drawRes.ok) return;
    expect(drawRes.state.players[P1]!.hand.length).toBe(6);
    expect(drawRes.state.players[P1]!.actions).toBe(2);
    expect(drawRes.state.players[P1]!.freeDrawsRemaining).toBe(0);

    // Second free draw in the same turn is rejected
    const draw2 = applyCommand(drawRes.state, { type: 'draw_free', player: P1 }, deps);
    expect(draw2.ok).toBe(false);
    if (!draw2.ok) expect(draw2.rejected.code).toBe('free_draw_unavailable');

    // Paid extra draw still costs 1 AP
    const extraRes = applyCommand(drawRes.state, { type: 'draw_extra', player: P1 }, deps);
    expect(extraRes.ok).toBe(true);
    if (!extraRes.ok) return;
    expect(extraRes.state.players[P1]!.hand.length).toBe(7);
    expect(extraRes.state.players[P1]!.actions).toBe(1);

    // Advancing turn grants P2 1 manual free draw without auto-drawing
    const battleRes = applyCommand(extraRes.state, { type: 'go_battle', player: P1 }, deps);
    expect(battleRes.ok).toBe(true);
    if (!battleRes.ok) return;
    expect(battleRes.state.activePlayer).toBe(P2);
    expect(battleRes.state.players[P2]!.hand.length).toBe(5);
    expect(battleRes.state.players[P2]!.freeDrawsRemaining).toBe(1);
  });

  it('locks optional mulligan once the player claims their free draw', () => {
    const setup = makeSetup({ seed: 77 });
    const { state } = createMatch(deps, {
      ...setup,
      instantStart: true,
      manualFreeDraw: true,
    });

    const drawn = applyCommand(state, { type: 'draw_free', player: P1 }, deps);
    expect(drawn.ok).toBe(true);
    if (!drawn.ok) return;
    expect(drawn.state.players[P1]!.mulliganLocked).toBe(true);

    const mullRes = applyCommand(drawn.state, { type: 'mulligan', player: P1 }, deps);
    expect(mullRes.ok).toBe(false);
    if (!mullRes.ok) expect(mullRes.rejected.code).toBe('mulligan_unavailable');
  });
});
