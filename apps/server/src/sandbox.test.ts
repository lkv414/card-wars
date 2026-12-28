import { describe, expect, it, vi } from 'vitest';
import { applyCommand } from '@card-wars/domain';
import { viewFor } from '@card-wars/application';
import { catalog } from '@card-wars/content';
import { PlayerViewSchema } from '@card-wars/protocol';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { CONFIG as config } from '@card-wars/protocol';
import { SANDBOX_MECHANICS, buildSandboxMatch, triggerSandboxMechanic } from './sandbox';
import worker from './index';

const deps = { config, catalog };

describe('server sandbox', () => {
  it('rejects /ws-sandbox on non-local hostnames with 404', async () => {
    const req = new Request('https://card-wars.lkv414.workers.dev/ws-sandbox?session=test', {
      headers: { Upgrade: 'websocket' },
    }) as Request<unknown, IncomingRequestCfProperties<unknown>>;
    const res = await worker.fetch(req, {} as Env);
    expect(res.status).toBe(404);
  });

  it('builds rich fixtures for all 4 layouts without hardcoded IDs', () => {
    for (const layout of ['1v1', 'ffa4', '2v2_wall', '2v2_neighbors'] as const) {
      const state = buildSandboxMatch(layout, deps);
      const expectedPlayers = layout === '1v1' ? 2 : 4;
      expect(state.order).toHaveLength(expectedPlayers);
      expect(state.status).toBe('running');
      expect(state.players.p1!.zones[0]!.creature).toBeTruthy();
      expect(state.players.p1!.zones[0]!.buildings).toHaveLength(2);
      expect(state.players.p1!.lands[1]!.frozen).toBe(true);
      expect(state.players.p1!.lands[1]!.iceTokens).toBe(2);
      expect(state.players.p1!.lands[2]!.flipped).toBe(true);
      expect(state.players.p1!.hand).toHaveLength(5);
      expect(state.players.p1!.deck.length).toBeGreaterThanOrEqual(10);
      expect(state.players.p1!.discard.length).toBeGreaterThanOrEqual(3);
      expect(state.players.p1!.companion).toBeTruthy();

      const view = viewFor(deps, state, 'p1');
      expect(() => PlayerViewSchema.parse(view)).not.toThrow();
    }
  });

  it('executes every registered sandbox mechanic cleanly on a fresh fixture', () => {
    for (const mech of SANDBOX_MECHANICS) {
      const state = buildSandboxMatch('1v1', deps);
      const res = triggerSandboxMechanic(state, mech.id, deps);
      expect(res.ok, `mechanic ${mech.id} failed`).toBe(true);
      if (!res.ok) continue;
      const view = viewFor(deps, res.state, 'p1');
      expect(() => PlayerViewSchema.parse(view)).not.toThrow();
    }
  });

  it('runs the flagship peek_top3_discard1 full loop through viewFor and resolve_choice', () => {
    const base = buildSandboxMatch('1v1', deps);
    const deckBefore = base.players.p1!.deck.length;
    const handBefore = base.players.p1!.hand.length;
    const discardBefore = base.players.p1!.discard.length;

    const triggered = triggerSandboxMechanic(base, 'peek_top3_discard1', deps);
    expect(triggered.ok).toBe(true);
    if (!triggered.ok) return;

    const peekView = viewFor(deps, triggered.state, 'p1');
    expect(peekView.myPeek).toHaveLength(3);
    expect(peekView.pending?.askKind).toBe('peek_card');
    expect(peekView.pending?.validTargets).toHaveLength(3);
    expect(viewFor(deps, triggered.state, 'p2').myPeek).toHaveLength(0);

    const pickId = peekView.myPeek[1]!.instanceId;
    const resolved = applyCommand(
      triggered.state,
      { type: 'resolve_choice', player: 'p1', answer: { targets: [{ kind: 'card', instanceId: pickId }] } },
      deps,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.state.players.p1!.deck).toHaveLength(deckBefore - 3);
    expect(resolved.state.players.p1!.hand).toHaveLength(handBefore + 2);
    expect(resolved.state.players.p1!.discard).toHaveLength(discardBefore + 1);
    expect(resolved.events.some((e) => e.type === 'card_discarded')).toBe(true);
    expect(resolved.events.some((e) => e.type === 'card_drawn' && e.count === 2)).toBe(true);
  });
});
