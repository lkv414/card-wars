import { describe, expect, it } from 'vitest';
import { catalog, deckPresets } from '@card-wars/content';
import { createMatch, type DomainDeps, type MatchState } from '@card-wars/domain';
import { CONFIG } from '@card-wars/protocol';
import { journalLines } from './journal';

const deps: DomainDeps = { config: CONFIG, catalog };

describe('journalLines', () => {
  it('formats detailed Russian entries without leaking hidden info', () => {
    const { state } = createMatch(deps, {
      players: [
        {
          id: 'p1',
          nickname: 'Финн',
          heroId: deckPresets[0]!.heroId,
          deck: [...deckPresets[0]!.deck],
          lands: ['corn', 'blue', 'corn', 'blue'],
        },
        {
          id: 'p2',
          nickname: 'Джейк',
          heroId: deckPresets[1]!.heroId,
          deck: [...deckPresets[1]!.deck],
          lands: ['good', 'corn', 'good', 'corn'],
        },
      ],
      seed: 101,
      instantStart: true,
    });

    const c1 = state.players.p1!.deck[0]!;
    const c2 = state.players.p2!.deck[0]!;
    const c1Card = catalog.getCard(state.instances[c1]!.cardId)!;
    const c2Card = catalog.getCard(state.instances[c2]!.cardId)!;

    const fakeState = JSON.parse(JSON.stringify(state)) as MatchState;
    fakeState.instances[c1]!.location = 'field';
    fakeState.instances[c1]!.zone = 0;
    fakeState.instances[c1]!.damage = 3;
    fakeState.instances[c2]!.location = 'field';
    fakeState.instances[c2]!.zone = 1;
    fakeState.players.p1!.lands[0]!.type = 'lava';
    fakeState.players.p1!.lands[1]!.iceTokens = 2;

    const lines = journalLines(deps, fakeState, [
      { type: 'turn_started', player: 'p1', turn: 2, round: 1 },
      { type: 'card_played', player: 'p1', instanceId: c1, cardId: c1Card.id, zone: 0, slot: 'creature', replacedInstanceId: c2 },
      { type: 'damage_dealt', sourceInstanceId: c2, targetInstanceId: c1, targetPlayer: null, amount: 3, absorbedByShield: 1, toTarget: 2 },
      { type: 'creature_healed', instanceId: c1, amount: 2 },
      { type: 'hero_ability_used', player: 'p1', paidActions: 1 },
      { type: 'land_changed', player: 'p1', zone: 0, change: 'type_changed' },
      { type: 'land_changed', player: 'p1', zone: 1, change: 'ice_added' },
      { type: 'land_changed', player: 'p1', zone: 1, change: 'ice_removed' },
      { type: 'land_changed', player: 'p1', zone: 1, change: 'unfrozen' },
      { type: 'creature_destroyed', instanceId: c1, cardId: c1Card.id },
      { type: 'card_drawn', player: 'p2', count: 1 },
    ]);

    expect(lines[0]).toContain('── Ход 2 (круг 1) · Финн ──');
    expect(lines[1]).toContain(`«${c1Card.name}»`);
    expect(lines[1]).toContain(`замена «${c2Card.name}»`);
    expect(lines[2]).toContain(`«${c2Card.name}»`);
    expect(lines[2]).toContain(`«${c1Card.name}»`);
    expect(lines[2]).toContain('щит поглотил 1');
    expect(lines[3]).toContain(`«${c1Card.name}»`);
    expect(lines[3]).toContain('восстанавливает 2 здоровья');
    expect(lines[4]).toContain(catalog.getHero(deckPresets[0]!.heroId)!.name);
    expect(lines[4]).toContain('−1 ОД');
    expect(lines[5]).toContain('Лавовые земли');
    expect(lines[6]).toContain('получила жетон мороза');
    expect(lines[7]).toContain('потеряла жетон мороза');
    expect(lines[8]).toContain('разморожена');
    expect(lines[9]).toContain(`«${c1Card.name}»`);
    expect(lines[10]).toBe('Джейк тянет карт: 1');
    expect(lines.join('\n')).not.toContain(state.players.p2!.hand[0]!);
  });
});
