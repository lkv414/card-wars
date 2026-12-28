import { describe, expect, it } from 'vitest';
import { LocalMatchEngine, type OfflineMatchAutosave } from './LocalMatchEngine';
import type { MatchTransportEvent } from './types';

describe('LocalMatchEngine (offline bot engine)', () => {
  it('runs lobby -> start -> mulligan -> bot turns -> autosave restore cleanly', () => {
    const events: MatchTransportEvent[] = [];
    let latestSave: OfflineMatchAutosave | null = null;

    const engine = new LocalMatchEngine(
      'Финн',
      (ev) => events.push(ev),
      (saved) => {
        latestSave = saved;
      },
      '1234',
    );

    engine.startSession(true);
    const lastLobby = [...events].reverse().find((e) => e.t === 'lobby');
    expect(lastLobby?.t).toBe('lobby');
    if (lastLobby?.t === 'lobby') {
      expect(lastLobby.room.slots.filter(Boolean)).toHaveLength(2);
    }

    engine.handleLobbyCommand({ type: 'ready', ready: true });
    engine.handleLobbyCommand({ type: 'start' });
    expect(engine.getMatchStatus()).toBe('running');
    expect(latestSave).not.toBeNull();

    // Host claims the manual free draw and passes to the bot turn
    const drew = engine.handleCommand({ type: 'draw_free', player: engine.hostId });
    expect(drew).toBe(true);
    expect(engine.handleCommand({ type: 'go_battle', player: engine.hostId })).toBe(true);

    // Let bot take up to 15 actions safely
    let botSteps = 0;
    while (engine.hasPendingBotAction() && botSteps < 15) {
      expect(engine.stepBot()).toBe(true);
      botSteps += 1;
    }
    expect(botSteps).toBeGreaterThan(0);
    expect(engine.getMatchStatus()).toBe('running');
    expect(latestSave).not.toBeNull();

    // Restore autosave into a fresh engine instance
    const restoredEvents: MatchTransportEvent[] = [];
    const engine2 = new LocalMatchEngine('Финн', (ev) => restoredEvents.push(ev));
    expect(engine2.restoreAutosave(latestSave!)).toBe(true);
    expect(engine2.getMatchStatus()).toBe('running');
    expect(restoredEvents.some((e) => e.t === 'snapshot')).toBe(true);
  });

  it('stops requesting bot actions once teammate bot is battleReady in 2v2 wall mode', () => {
    const engine = new LocalMatchEngine('Финн', () => {}, undefined, '2222');
    engine.startSession(false);
    engine.handleLobbyCommand({ type: 'add_bot' });
    engine.handleLobbyCommand({ type: 'add_bot' });
    engine.handleLobbyCommand({ type: 'add_bot' });
    engine.handleLobbyCommand({ type: 'set_mode', mode: { kind: 'teams', variant: 'wall' } });
    engine.handleLobbyCommand({ type: 'ready', ready: true });
    engine.handleLobbyCommand({ type: 'start' });
    expect(engine.getMatchStatus()).toBe('running');

    let guard = 0;
    while (engine.hasPendingBotAction() && guard < 40) {
      expect(engine.stepBot()).toBe(true);
      guard += 1;
    }
    // Must exit cleanly instead of looping infinitely once bots are battleReady
    expect(guard).toBeLessThan(40);
    expect(engine.hasPendingBotAction()).toBe(false);
  });
});
