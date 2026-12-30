import {
  applyCommand,
  createMatch,
  runSandboxAbility,
  type AbilitySpec,
  type ApplyResult,
  type CardData,
  type CardInstance,
  type DomainDeps,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
import { cards as catalogCards, heroes as catalogHeroes } from '@card-wars/content';
import type { SandboxLayout, SandboxMechanicMeta } from '@card-wars/protocol';

interface SandboxMechanicDef extends SandboxMechanicMeta {
  ability: AbilitySpec;
  /** True when the ability uses lane-relative TargetRefs and benefits from a field creature source. */
  needsCreatureSource?: boolean;
}

function makeInstance(
  state: MatchState,
  cardId: string,
  owner: string,
  location: CardInstance['location'],
  zone: number | null = null,
  slot: CardInstance['slot'] = null,
  overrides: Partial<CardInstance> = {},
): string {
  const id = `sbx_${Object.keys(state.instances).length + 1}`;
  state.instances[id] = {
    id,
    cardId,
    controller: owner,
    owner,
    location,
    zone,
    slot,
    flipped: false,
    damage: 0,
    shield: 0,
    bonusAttack: 0,
    bonusDefense: 0,
    playedTurn: location === 'field' || location === 'companion' ? 1 : null,
    ...overrides,
  };
  return id;
}

function pickCards(predicate: (c: CardData) => boolean, count: number, fallback: CardData[]): string[] {
  const matched = catalogCards.filter(predicate);
  const pool = matched.length >= count ? matched : [...matched, ...fallback];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(pool[i % pool.length]!.id);
  }
  return out;
}

/**
 * Build a rich, deterministic MatchState dynamically from catalog data (zero hardcoded card IDs)
 * covering healthy/damaged/shielded/burned/flipped/absorbed creatures, stacked buildings,
 * frozen/flipped lands, companions, hand, non-empty deck, and discard piles.
 */
export function buildSandboxMatch(layout: SandboxLayout, deps: DomainDeps): MatchState {
  const allCreatures = catalogCards.filter((c) => c.type === 'creature' && (c.defense ?? 0) >= 4);
  const tankCreatures = catalogCards.filter((c) => c.type === 'creature' && (c.defense ?? 0) >= 7);
  const lowCreatures = catalogCards.filter((c) => c.type === 'creature' && c.cost <= 1);
  const rumbleCreatures = catalogCards.filter((c) => c.type === 'creature' && c.rumble);
  const absorbCreatures = catalogCards.filter((c) => c.type === 'creature' && c.absorb);
  const buildings = catalogCards.filter((c) => c.type === 'building');
  const spells = catalogCards.filter((c) => c.type === 'spell');
  const companions = catalogCards.filter((c) => c.type === 'companion');

  const unrestrictedHeroes = catalogHeroes.filter((h) => !h.deckRules);
  const heroPool = unrestrictedHeroes.length > 0 ? unrestrictedHeroes : catalogHeroes;
  const safeHero = (idx: number) => heroPool[idx % heroPool.length]!.id;
  const dummyDeck = (offset: number): string[] => {
    const ids: string[] = [];
    const pool = allCreatures.length > 0 ? allCreatures : catalogCards;
    for (let i = 0; i < deps.config.deckSize; i++) {
      ids.push(pool[(offset + Math.floor(i / 2)) % pool.length]!.id);
    }
    return ids;
  };

  const landPalette: LandType[] = ['corn', 'blue', 'swamp', 'good'];
  const oppLandPalette: LandType[] = ['ice', 'sand', 'lava', 'corn'];

  const isFour = layout !== '1v1';
  const mode = layout === '2v2_wall' || layout === '2v2_neighbors' ? 'teams' : 'ffa';
  const teamVariant = layout === '2v2_wall' ? 'wall' : layout === '2v2_neighbors' ? 'neighbors' : null;

  const playersSetup = [
    { id: 'p1', nickname: 'Тестер', heroId: safeHero(0), deck: dummyDeck(0), lands: landPalette },
    { id: 'p2', nickname: 'Соперник', heroId: safeHero(1), deck: dummyDeck(5), lands: oppLandPalette },
    ...(isFour
      ? [
          {
            id: 'p3',
            nickname: mode === 'teams' ? 'Союзник' : 'Игрок 3',
            heroId: safeHero(2),
            deck: dummyDeck(10),
            lands: ['good', 'corn', 'blue', 'sand'] as LandType[],
          },
          {
            id: 'p4',
            nickname: 'Игрок 4',
            heroId: safeHero(3),
            deck: dummyDeck(15),
            lands: ['swamp', 'ice', 'lava', 'corn'] as LandType[],
          },
        ]
      : []),
  ];

  // Create structurally valid base MatchState, then populate rich deterministic sandbox zones.
  const { state: base } = createMatch(deps, {
    players: playersSetup,
    seed: 424242,
    mode,
    teamVariant,
    simplifiedDiscard: true,
    anyLand: false,
  });

  // Skip mulligan cleanly via real domain commands? No, we re-seat instances directly for exact testing fixtures.
  const state: MatchState = structuredClone(base);
  state.status = 'running';
  state.phase = 'main';
  state.turn = 2;
  state.round = 2;
  state.activePlayers = mode === 'teams' ? ['p1', 'p3'] : ['p1'];
  state.activePlayer = 'p1';
  state.instances = {};
  state.pending = null;
  state.peeks = {};
  state.revealed = {};
  state.castSpells = [];
  state.turnBuffs = [];
  state.turnCounters = {};
  state.turnModifiers = [];
  state.lastHits = {};
  state.turnPlayedCardIds = [];
  state.protections = [];
  state.discounts = [];
  state.spellBansArmed = [];
  state.spellBansActive = [];
  state.landFlipEffects = [];
  state.abilityUses = {};
  state.abilityUseCounts = {};
  state.armedFreePlays = [];
  state.armedDamageEcho = [];
  state.armedReplacements = [];
  state.borrowedCreatures = [];
  state.zoneEntersThisTurn = {};
  state.combatCursor = null;
  state.startTurnCursor = null;
  state.endingTurn = false;

  const tankIds = pickCards((c) => c.type === 'creature' && (c.defense ?? 0) >= 7, 8, tankCreatures.length ? tankCreatures : allCreatures);
  const dmgIds = pickCards((c) => c.type === 'creature' && (c.defense ?? 0) >= 6, 8, allCreatures);
  const lowIds = pickCards((c) => c.type === 'creature' && c.cost <= 1, 8, lowCreatures.length ? lowCreatures : allCreatures);
  const rumbleId = rumbleCreatures[0]?.id ?? lowIds[0]!;
  const absorbId = absorbCreatures[0]?.id ?? lowIds[1]!;
  const bldIds = pickCards((c) => c.type === 'building', 8, buildings.length ? buildings : allCreatures);
  const spellIds = pickCards((c) => c.type === 'spell', 8, spells.length ? spells : allCreatures);
  const compIds = pickCards((c) => c.type === 'companion', 4, companions.length ? companions : allCreatures);
  const deckPoolIds = pickCards((c) => c.type === 'creature' || c.type === 'spell' || c.type === 'building', 24, catalogCards);

  const populatePlayer = (pid: string, isTester: boolean, idx: number) => {
    const p = state.players[pid]!;
    p.hand = [];
    p.deck = [];
    p.discard = [];
    p.companion = null;
    p.zones = Array.from({ length: deps.config.landsPerPlayer }, () => ({
      creature: null,
      building: null,
      buildings: [],
    }));
    p.lives = isTester ? 20 : 22;
    p.maxLives = deps.config.startingLives;
    p.actions = isTester ? 6 : 2;
    p.burnTokens = isTester ? 1 : 1;
    p.heroIceTokens = isTester ? 1 : 0;
    p.battleReady = false;
    p.surrendered = false;
    p.eliminated = false;

    if (isTester) {
      p.lands = [
        { type: 'corn', frozen: false, flipped: false, iceTokens: 0 },
        { type: 'blue', frozen: true, flipped: false, iceTokens: 2 },
        { type: 'swamp', frozen: false, flipped: true, iceTokens: 0 },
        { type: 'good', frozen: false, flipped: false, iceTokens: 0 },
      ];

      // Zone 0: healthy tank creature (shield + ATK token + absorbed stack) + 2 stacked buildings
      const absorbed = makeInstance(state, absorbId, pid, 'removed');
      const z0c = makeInstance(state, tankIds[0]!, pid, 'field', 0, 'creature', {
        shield: 2,
        bonusAttack: 1,
        absorbed: [absorbed],
      });
      const z0b0 = makeInstance(state, bldIds[0]!, pid, 'field', 0, 'building');
      const z0b1 = makeInstance(state, bldIds[1]!, pid, 'field', 0, 'building');
      p.zones[0] = { creature: z0c, building: z0b0, buildings: [z0b0, z0b1] };

      // Zone 1: damaged + burned ready creature + 1 building
      const z1c = makeInstance(state, dmgIds[0]!, pid, 'field', 1, 'creature', {
        damage: 3,
        burnTokens: 2,
      });
      const z1b = makeInstance(state, bldIds[2]!, pid, 'field', 1, 'building');
      p.zones[1] = { creature: z1c, building: z1b, buildings: [z1b] };

      // Zone 2: flipped creature with 1 damage (ready target for ready_creature / swap / redistribute)
      const z2c = makeInstance(state, dmgIds[1]!, pid, 'field', 2, 'creature', {
        flipped: true,
        damage: 1,
      });
      p.zones[2] = { creature: z2c, building: null, buildings: [] };

      // Zone 3: empty (ready for play_card / move_creature / rumble)
      p.companion = makeInstance(state, compIds[0]!, pid, 'companion');

      p.hand = [
        makeInstance(state, lowIds[0]!, pid, 'hand'),
        makeInstance(state, rumbleId, pid, 'hand'),
        makeInstance(state, bldIds[3]!, pid, 'hand'),
        makeInstance(state, spellIds[0]!, pid, 'hand'),
        makeInstance(state, tankIds[1]!, pid, 'hand'),
      ];
      p.discard = [
        makeInstance(state, lowIds[2]!, pid, 'discard'),
        makeInstance(state, bldIds[4]!, pid, 'discard'),
        makeInstance(state, spellIds[1]!, pid, 'discard'),
        makeInstance(state, dmgIds[2]!, pid, 'discard'),
      ];
      for (let i = 0; i < 14; i++) {
        p.deck.push(makeInstance(state, deckPoolIds[(i + 2) % deckPoolIds.length]!, pid, 'deck'));
      }
      return;
    }

    p.lands = p.lands.map((l, z) => ({
      type: l.type,
      frozen: z === 1,
      flipped: z === 2,
      iceTokens: z === 1 ? 1 : 0,
    }));
    const c0 = makeInstance(state, tankIds[(idx + 2) % tankIds.length]!, pid, 'field', 0, 'creature');
    const c1 = makeInstance(state, dmgIds[(idx + 3) % dmgIds.length]!, pid, 'field', 1, 'creature', {
      damage: 2,
      burnTokens: 1,
      shield: 1,
    });
    const c2 = makeInstance(state, dmgIds[(idx + 4) % dmgIds.length]!, pid, 'field', 2, 'creature', {
      flipped: true,
    });
    const b0 = makeInstance(state, bldIds[(idx + 5) % bldIds.length]!, pid, 'field', 0, 'building');
    p.zones[0] = { creature: c0, building: b0, buildings: [b0] };
    p.zones[1] = { creature: c1, building: null, buildings: [] };
    p.zones[2] = { creature: c2, building: null, buildings: [] };

    p.hand = [
      makeInstance(state, lowIds[(idx + 3) % lowIds.length]!, pid, 'hand'),
      makeInstance(state, spellIds[(idx + 2) % spellIds.length]!, pid, 'hand'),
      makeInstance(state, dmgIds[(idx + 5) % dmgIds.length]!, pid, 'hand'),
    ];
    p.discard = [
      makeInstance(state, lowIds[(idx + 4) % lowIds.length]!, pid, 'discard'),
      makeInstance(state, spellIds[(idx + 3) % spellIds.length]!, pid, 'discard'),
      makeInstance(state, bldIds[(idx + 6) % bldIds.length]!, pid, 'discard'),
    ];
    for (let i = 0; i < 10; i++) {
      p.deck.push(makeInstance(state, deckPoolIds[(i + idx * 3) % deckPoolIds.length]!, pid, 'deck'));
    }
  };

  state.order.forEach((pid, idx) => populatePlayer(pid, pid === 'p1', idx));
  return state;
}

export const SANDBOX_MECHANICS: SandboxMechanicDef[] = [
  // 1. Колода и просмотр
  {
    id: 'peek_top3_discard1',
    category: 'Колода и просмотр',
    title: '3 с верха колоды → 1 в сброс',
    description: '3 карты вылетают из колоды на экран; кликните 1 для сброса — 2 летят в руку, 1 в сброс.',
    featured: true,
    ability: {
      kind: 'passive',
      targets: [{ kind: 'peek_card', label: 'Выберите 1 карту для сброса (2 остальных уйдут в руку)' }],
      effect: [
        { op: 'peek_deck_top', count: 3 },
        { op: 'resolve_peek_discard_draw', card: { kind: 'choice', index: 0 } },
      ],
      text: 'Возьмите 3 карты с верха колоды: отправьте 1 в сброс, остальные 2 в руку.',
    },
  },
  {
    id: 'peek_top1_keep_or_discard',
    category: 'Колода и просмотр',
    title: 'Подсмотреть верхнюю: оставить / сброс',
    description: 'Приватное окно просмотра 1 верхней карты колоды с выбором действия.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'choose_option', options: ['keep', 'discard'], label: 'Оставить карту сверху или сбросить?' }],
      effect: [{ op: 'peek_deck_top', count: 1 }, { op: 'resolve_peek' }],
      text: 'Посмотрите верхнюю карту своей колоды: оставьте её или сбросьте.',
    },
  },
  {
    id: 'reveal_top3_pick_hand',
    category: 'Колода и просмотр',
    title: 'Раскрыть 3 → 1 в руку',
    description: 'Публичное раскрытие 3 верхних карт колоды: 1 идёт в руку, 2 в сброс.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'revealed_card', label: 'Выберите 1 открытую карту в руку (остальные в сброс)' }],
      effect: [
        { op: 'reveal_deck_top', count: 3 },
        { op: 'resolve_revealed', target: { kind: 'choice', index: 0 }, to: 'hand', rest: 'discard' },
      ],
      text: 'Раскройте 3 верхние карты колоды: 1 возьмите в руку, остальные сбросьте.',
    },
  },
  {
    id: 'reveal_top3_to_deck_bottom',
    category: 'Колода и просмотр',
    title: 'Раскрыть 3 → 1 вниз колоды',
    description: 'Публичное раскрытие: 1 карта уходит вниз колоды, остальные в сброс.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'revealed_card', label: 'Выберите 1 карту, чтобы положить её вниз колоды' }],
      effect: [
        { op: 'reveal_deck_top', count: 3 },
        { op: 'resolve_revealed', target: { kind: 'choice', index: 0 }, to: 'deck_bottom', rest: 'discard' },
      ],
      text: 'Раскройте 3 верхние карты: 1 отправьте вниз колоды, остальные в сброс.',
    },
  },
  {
    id: 'draw_2_cards',
    category: 'Колода и просмотр',
    title: 'Добор 2 карт',
    description: 'Обычный добор 2 карт из колоды с анимацией полёта.',
    ability: {
      kind: 'passive',
      effect: { op: 'draw_cards', count: 2 },
      text: 'Возьмите 2 карты.',
    },
  },
  {
    id: 'mill_top_2',
    category: 'Колода и просмотр',
    title: 'Сбросить 2 с верха колоды',
    description: 'Сброс верхних карт колоды напрямую в стопку сброса (мельница).',
    ability: {
      kind: 'passive',
      effect: { op: 'discard_top_deck', count: 2 },
      text: 'Отправьте 2 верхние карты вашей колоды в сброс.',
    },
  },

  // 2. Выбор целей на столе
  {
    id: 'damage_opponent_creature',
    category: 'Выбор целей на столе',
    title: 'Урон существу соперника (3)',
    description: 'Подсветка opponent_creature на 3D-поле с нанесением 3 урона.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'opponent_creature', label: 'Выберите существо соперника (3 урона)' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 3 },
      text: 'Нанесите 3 урона существу соперника.',
    },
  },
  {
    id: 'heal_own_creature',
    category: 'Выбор целей на столе',
    title: 'Лечение своего существа (3)',
    description: 'Выбор own_creature и снятие до 3 ед. урона.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'own_creature', label: 'Выберите своё существо для лечения (+3)' }],
      effect: { op: 'heal', target: { kind: 'choice', index: 0 }, amount: 3 },
      text: 'Восстановите 3 урона выбранному своему существу.',
    },
  },
  {
    id: 'buff_any_creature',
    category: 'Выбор целей на столе',
    title: 'Усиление существа (+2 АТК)',
    description: 'Выбор any_creature и постоянный бонус +2 к атаке.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'any_creature', label: 'Выберите любое существо (+2 АТК)' }],
      effect: { op: 'stat_buff', target: { kind: 'choice', index: 0 }, stat: 'attack', amount: 2, duration: 'permanent' },
      text: 'Выбранное существо получает +2 АТК.',
    },
  },
  {
    id: 'destroy_opponent_building',
    category: 'Выбор целей на столе',
    title: 'Уничтожить строение соперника',
    description: 'Выбор opponent_building и отправка в сброс.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'opponent_building', label: 'Выберите строение соперника для уничтожения' }],
      effect: { op: 'destroy', target: { kind: 'choice', index: 0 } },
      text: 'Уничтожьте выбранное строение соперника.',
    },
  },
  {
    id: 'bounce_own_creature',
    category: 'Выбор целей на столе',
    title: 'Вернуть своё существо в руку',
    description: 'Выбор own_creature и возврат владельцу в руку.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'own_creature', label: 'Выберите своё существо для возврата в руку' }],
      effect: { op: 'return_to_owner', target: { kind: 'choice', index: 0 } },
      text: 'Верните выбранное своё существо в руку.',
    },
  },
  {
    id: 'damage_creature_or_player',
    category: 'Выбор целей на столе',
    title: 'Урон существу или герою (2)',
    description: 'Комбинированный выбор creature_or_player на 3D-столе и стендах героев.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'creature_or_player', label: 'Выберите существо или 3D-стенд игрока (2 урона)' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 },
      text: 'Нанесите 2 урона выбранному существу или игроку.',
    },
  },
  {
    id: 'target_opponent_player',
    category: 'Выбор целей на столе',
    title: 'Соперник сбрасывает карту',
    description: 'Выбор opponent_player (3D-стенд) — соперник сбрасывает случайную карту.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'opponent_player', label: 'Выберите 3D-стенд соперника' }],
      effect: { op: 'opponent_discards', target: { kind: 'choice', index: 0 }, count: 1 },
      text: 'Выбранный соперник сбрасывает 1 случайную карту с руки.',
    },
  },
  {
    id: 'move_own_creature',
    category: 'Выбор целей на столе',
    title: 'Передвинуть своё существо',
    description: 'Двухшаговый выбор: own_creature → свободная своя земля.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'own_creature', label: 'Выберите существо для перемещения' },
        { kind: 'own_landscape', label: 'Выберите пустую свою землю' },
      ],
      effect: {
        op: 'move_creature',
        target: { kind: 'choice', index: 0 },
        destination: { kind: 'choice', index: 1 },
        side: 'own',
      },
      text: 'Передвиньте своё существо на другую свою свободную землю.',
    },
  },
  {
    id: 'swap_two_creatures',
    category: 'Выбор целей на столе',
    title: 'Поменять местами 2 существа',
    description: 'Двухшаговый выбор двух существ и обмен позициями.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'own_creature', label: 'Выберите первое своё существо' },
        { kind: 'own_creature', label: 'Выберите второе своё существо' },
      ],
      effect: {
        op: 'swap_field_cards',
        a: { kind: 'choice', index: 0 },
        b: { kind: 'choice', index: 1 },
      },
      text: 'Поменяйте местами два ваших существа.',
    },
  },
  {
    id: 'lane_creature_damage',
    category: 'Выбор целей на столе',
    title: 'Существо на линии источника',
    description: 'Проверка lane_creature с привязкой к линии существа в зоне 0.',
    needsCreatureSource: true,
    ability: {
      kind: 'passive',
      targets: [{ kind: 'lane_creature', label: 'Выберите существо на линии (2 урона)' }],
      effect: { op: 'deal_damage', target: { kind: 'choice', index: 0 }, amount: 2 },
      text: 'Нанесите 2 урона существу на этой линии.',
    },
  },

  // 3. Урон и жетоны
  {
    id: 'distribute_damage_add',
    category: 'Урон и жетоны',
    title: 'Распределить 4 урона (add)',
    description: 'Интерактивное распределение 4 новых ед. урона по существам соперника.',
    ability: {
      kind: 'passive',
      targets: [
        {
          kind: 'damage_distribution',
          mode: 'add',
          label: 'Распределите 4 урона между существами соперника',
        },
      ],
      effect: {
        op: 'distribute_damage',
        among: { kind: 'each_creature_opponent' },
        amount: 4,
        cap: 'none',
      },
      text: 'Распределите 4 урона между существами соперника.',
    },
  },
  {
    id: 'redistribute_damage_own',
    category: 'Урон и жетоны',
    title: 'Перераспределить урон (reassign)',
    description: 'Перенос существующих жетонов урона между своими существами без гибели.',
    ability: {
      kind: 'passive',
      targets: [
        {
          kind: 'damage_distribution',
          mode: 'reassign',
          label: 'Перераспределите урон между своими существами',
        },
      ],
      effect: {
        op: 'redistribute_damage',
        among: { kind: 'each_creature_yours' },
        cap: 'defense',
      },
      text: 'Перераспределите урон между своими существами (нельзя убить).',
    },
  },
  {
    id: 'remove_tokens_up_to_n',
    category: 'Урон и жетоны',
    title: 'Снять до 3 жетонов (up_to_n)',
    description: 'Интерактивный режим снятия ожогов, льда, урона или щитов (0–3).',
    ability: {
      kind: 'passive',
      targets: [
        {
          kind: 'token_removal',
          label: 'Снимите до 3 жетонов (ожог, лёд, урон, щит)',
          tokenRemoval: {
            mode: 'up_to_n',
            tokenTypes: ['burn', 'ice', 'damage', 'shield'],
            min: 0,
            max: 3,
          },
        },
      ],
      effect: {
        op: 'remove_tokens',
        removal: { kind: 'choice', index: 0 },
      },
      text: 'Снимите до 3 жетонов со стола.',
    },
  },
  {
    id: 'remove_tokens_exact_k',
    category: 'Урон и жетоны',
    title: 'Снять ровно 2 жетона (exact_k)',
    description: 'Автоматическая отправка после клика по 2 жетонам ожога/льда/урона.',
    ability: {
      kind: 'passive',
      targets: [
        {
          kind: 'token_removal',
          label: 'Снимите ровно 2 жетона (ожог, лёд или урон)',
          tokenRemoval: {
            mode: 'exact_k',
            tokenTypes: ['burn', 'ice', 'damage'],
            min: 2,
            max: 2,
          },
        },
      ],
      effect: {
        op: 'remove_tokens',
        removal: { kind: 'choice', index: 0 },
      },
      text: 'Снимите ровно 2 жетона (ожог, лёд или урон).',
    },
  },
  {
    id: 'burn_creature',
    category: 'Урон и жетоны',
    title: 'Поджечь существо (+2 ожога)',
    description: 'Добавление 2 жетонов ожога на выбранное существо.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'any_creature', label: 'Выберите существо (+2 жетона ожога)' }],
      effect: { op: 'burn_creature', target: { kind: 'choice', index: 0 }, amount: 2 },
      text: 'Положите 2 жетона ожога на выбранное существо.',
    },
  },
  {
    id: 'grant_shield',
    category: 'Урон и жетоны',
    title: 'Дать щит (+3)',
    description: 'Наложение 3 ед. щита на выбранное своё существо.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'own_creature', label: 'Выберите своё существо (+3 щит)' }],
      effect: { op: 'gain_shield', target: { kind: 'choice', index: 0 }, amount: 3 },
      text: 'Выбранное своё существо получает 3 щита.',
    },
  },

  // 4. Земли и статусы
  {
    id: 'freeze_land',
    category: 'Земли и статусы',
    title: 'Заморозить землю',
    description: 'Добавляет жетон мороза и замораживает выбранную землю.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'landscape', label: 'Выберите землю для заморозки' }],
      effect: { op: 'freeze_land', target: { kind: 'choice', index: 0 }, frozen: true },
      text: 'Заморозьте выбранную землю.',
    },
  },
  {
    id: 'flip_land',
    category: 'Земли и статусы',
    title: 'Перевернуть землю рубашкой вверх',
    description: 'Выбор landscape и переворот земли (до следующего хода).',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'landscape', label: 'Выберите землю для переворота' }],
      effect: { op: 'flip_land', target: { kind: 'choice', index: 0 }, down: true, until: 'next_own_turn' },
      text: 'Переверните выбранную землю рубашкой вверх.',
    },
  },
  {
    id: 'set_land_type',
    category: 'Земли и статусы',
    title: 'Сменить тип земли',
    description: 'Двухшаговый выбор: земля + выбор стихии из списка.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'choose_option', options: ['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava'], label: 'Выберите новый тип земли' },
        { kind: 'landscape', label: 'Выберите землю для смены типа' },
      ],
      effect: { op: 'set_land_type', target: { kind: 'choice', index: 1 }, landType: 'chosen', until: 'next_own_turn' },
      text: 'Выберите тип земли и преобразуйте выбранную землю.',
    },
  },
  {
    id: 'freeze_creature',
    category: 'Земли и статусы',
    title: 'Заморозить существо соперника',
    description: 'Флюпает существо и пропускает его следующее поднятие.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'opponent_creature', label: 'Выберите существо соперника для заморозки' }],
      effect: { op: 'freeze_creature', target: { kind: 'choice', index: 0 } },
      text: 'Заморозьте выбранное существо соперника.',
    },
  },
  {
    id: 'ready_creature',
    category: 'Земли и статусы',
    title: 'Поднять флюпнутое существо',
    description: 'Фильтрованный выбор own_creature (только flipped).',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'own_creature', filter: { flipped: true }, label: 'Выберите флюпнутое существо' }],
      effect: { op: 'ready_creature', target: { kind: 'choice', index: 0 } },
      text: 'Поднимите выбранное флюпнутое существо.',
    },
  },

  // 5. Выборы и модалки
  {
    id: 'optional_draw_2',
    category: 'Выборы и модалки',
    title: 'Опциональный выбор (Да / Нет)',
    description: 'Модальное подтверждение optional: взять 2 карты или пропустить.',
    ability: {
      kind: 'passive',
      optional: true,
      effect: { op: 'draw_cards', count: 2 },
      text: 'Вы можете взять 2 карты из колоды.',
    },
  },
  {
    id: 'choose_option_branch',
    category: 'Выборы и модалки',
    title: 'Ветвление choose_option (ИЛИ)',
    description: 'Выбор ветки: вылечить существо на 3 ИЛИ нанести 3 урона.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'choose_option', options: ['heal', 'damage'], label: 'Выберите эффект' },
        { kind: 'any_creature', label: 'Выберите цель на столе' },
      ],
      effect: [
        { op: 'heal', target: { kind: 'choice', index: 1 }, amount: 3, conditions: [{ kind: 'if_option', index: 0, option: 'heal' }] },
        { op: 'deal_damage', target: { kind: 'choice', index: 1 }, amount: 3, conditions: [{ kind: 'if_option', index: 0, option: 'damage' }] },
      ],
      text: 'Восстановите 3 урона существу ИЛИ нанесите ему 3 урона.',
    },
  },
  {
    id: 'choose_amount_draw',
    category: 'Выборы и модалки',
    title: 'Выбор числа amount (1–4)',
    description: 'Степпер/кнопки выбора числа карт для добора.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'amount', min: 1, max: 4, label: 'Сколько карт взять? (1–4)' }],
      effect: { op: 'draw_cards', count: { kind: 'chosen_amount', index: 0 } },
      text: 'Выберите число от 1 до 4 и возьмите столько карт.',
    },
  },
  {
    id: 'heal_or_damage_ask',
    category: 'Выборы и модалки',
    title: 'Режим heal_or_damage',
    description: 'Специализированный выбор «Лечение / Урон» + цель на столе.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'heal_or_damage', label: 'Лечить или нанести урон?' },
        { kind: 'any_creature', label: 'Выберите существо' },
      ],
      effect: { op: 'heal_or_damage', mode: { kind: 'choice', index: 0 }, target: { kind: 'choice', index: 1 }, amount: 3 },
      text: 'Восстановите или нанесите 3 урона выбранному существу.',
    },
  },

  // 6. Рука, сброс и бой
  {
    id: 'discard_from_hand_pick',
    category: 'Рука, сброс и бой',
    title: 'Сбросить карту из руки',
    description: 'Витрина руки (own_hand_card) с отправкой выбранной карты в сброс.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'own_hand_card', label: 'Выберите карту из руки для сброса' }],
      effect: { op: 'discard_chosen', card: { kind: 'choice', index: 0 }, from: 'own_hand' },
      text: 'Сбросьте выбранную карту с руки.',
    },
  },
  {
    id: 'play_from_discard',
    category: 'Рука, сброс и бой',
    title: 'Сыграть карту из сброса',
    description: 'Витрина своего сброса (own_discard_card) + выбор земли.',
    ability: {
      kind: 'passive',
      targets: [
        { kind: 'own_discard_card', label: 'Выберите карту из своего сброса' },
        { kind: 'own_landscape', label: 'Выберите землю (для существа/строения)' },
      ],
      effect: [
        { op: 'play_from_discard', target: { kind: 'choice', index: 0 }, destination: { kind: 'choice', index: 1 }, from: 'own' },
      ],
      text: 'Сыграйте выбранную карту из своего сброса бесплатно.',
    },
  },
  {
    id: 'banish_discard_card',
    category: 'Рука, сброс и бой',
    title: 'Изгнать карту из сброса',
    description: 'Выбор any_discard_card из витрины сбросов всех игроков и удаление из игры.',
    ability: {
      kind: 'passive',
      targets: [{ kind: 'any_discard_card', label: 'Выберите карту из любого сброса для удаления из игры' }],
      effect: { op: 'banish_card', card: { kind: 'choice', index: 0 } },
      text: 'Удалите выбранную карту из любого сброса из игры.',
    },
  },
  {
    id: 'lane_strike_all_demo',
    category: 'Рука, сброс и бой',
    title: 'Удар всеми существами по линиям',
    description: 'Каждое ваше существо наносит удар противоположному врагу/герою.',
    ability: {
      kind: 'passive',
      effect: { op: 'lane_strike_all' },
      text: 'Каждое ваше существо атакует на своей линии.',
    },
  },
];

export const SANDBOX_MECHANICS_META: SandboxMechanicMeta[] = SANDBOX_MECHANICS.map((m) => ({
  id: m.id,
  category: m.category,
  title: m.title,
  description: m.description,
  ...(m.featured ? { featured: true } : {}),
}));

export function triggerSandboxMechanic(
  state: MatchState,
  mechanicId: string,
  deps: DomainDeps,
): ApplyResult {
  const def = SANDBOX_MECHANICS.find((m) => m.id === mechanicId);
  if (!def) {
    return {
      ok: false,
      rejected: { code: 'mechanic_unknown', message: `Неизвестная механика: ${mechanicId}` },
    };
  }
  const sourceInstanceId = def.needsCreatureSource
    ? (state.players.p1?.zones.find((z) => z.creature)?.creature ?? null)
    : null;
  return runSandboxAbility(state, 'p1', def.ability, deps, {
    title: def.title,
    sourceInstanceId,
  });
}

/** Convenience helper so sandbox users can recover turn control after pressing «В бой». */
export function passTurnBackToP1(state: MatchState, deps: DomainDeps): MatchState {
  let cur = state;
  let guard = 0;
  while (
    cur.status === 'running' &&
    !cur.pending &&
    !cur.activePlayers.includes('p1') &&
    guard < 8
  ) {
    guard += 1;
    const actor = cur.activePlayers[0];
    if (!actor) break;
    const res = applyCommand(cur, { type: 'go_battle', player: actor }, deps);
    if (!res.ok) break;
    cur = res.state;
  }
  return cur;
}
