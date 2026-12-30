import {
  applyCommand,
  createMatch,
  type Command as DomainCommand,
  type LandType,
  type MatchState,
} from '@card-wars/domain';
import { journalLines, viewFor } from '@card-wars/application';
import { catalog, deckPresets, officialDecks } from '@card-wars/content';
import {
  CONFIG,
  type BotDifficulty,
  type Command,
  type GameEvent,
  type LobbyCommand,
  type LobbyDeck,
  type LobbyMode,
  type LobbySlot,
  type LobbyView,
  type PlayerView,
} from '@card-wars/protocol';
import { chooseBotCandidatesForDifficulty, decideBotCandidates } from '@card-wars/bot-core/bot';
import { buildBotDeckForDifficulty } from '@card-wars/bot-core/bot-deck-builder';
import { validateDeck } from '@card-wars/bot-core/deck';
import { REJECT_RU } from './WebSocketTransport';
import type { MatchTransportEvent } from './types';

const BOT_NAMES = ['Бот Джейк', 'Бот Бубльгум', 'Бот Марселин', 'Бот Лимонохват'];

export interface OfflineMatchAutosave {
  version: 1;
  savedAt: number;
  hostId: string;
  lobby: LobbyView;
  matchState: MatchState;
  journal: string[];
}

export class LocalMatchEngine {
  readonly hostId = 'local-host';
  private lobby: LobbyView;
  private matchState: MatchState | null = null;
  private journal: string[] = [];
  private botCounter = 1;
  private manualDeckBotIds = new Set<string>();
  private emit: (event: MatchTransportEvent) => void;
  private onAutosave?: (saved: OfflineMatchAutosave | null) => void;

  constructor(
    nickname: string,
    emit: (event: MatchTransportEvent) => void,
    onAutosave?: (saved: OfflineMatchAutosave | null) => void,
    code = '0000',
  ) {
    this.emit = emit;
    this.onAutosave = onAutosave;
    const defaultDeck = this.pickDefaultDeck(0);
    this.lobby = {
      code,
      host: this.hostId,
      mode: { kind: 'ffa' },
      hidden: false,
      anyLand: false,
      simplifiedDiscard: false,
      lethalExceedsDefense: false,
      slots: [
        {
          id: this.hostId,
          nickname: nickname.trim().slice(0, 20) || 'Игрок',
          connected: true,
          ready: false,
          isBot: false,
          deck: defaultDeck,
        },
        null,
        null,
        null,
      ],
      minPlayers: 2,
      maxPlayers: CONFIG.maxPlayers,
      started: false,
    };
  }

  private pickDefaultDeck(index: number): LobbyDeck {
    const official = officialDecks[index % officialDecks.length];
    if (official) {
      return {
        heroId: official.heroId,
        lands: [...official.lands],
        cards: [...official.deck],
      };
    }
    const preset = deckPresets[0]!;
    return {
      heroId: preset.heroId,
      lands: [...preset.lands],
      cards: [...preset.deck],
    };
  }

  private cryptoEntropy4(): [number, number, number, number] {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const buf = new Uint32Array(4);
      globalThis.crypto.getRandomValues(buf);
      return [buf[0]!, buf[1]!, buf[2]!, buf[3]!];
    }
    const base = Date.now() >>> 0;
    return [base, (base * 1664525 + 1013904223) >>> 0, (base ^ 0x9e3779b9) >>> 0, (base + this.botCounter * 31) >>> 0];
  }

  private buildBotDeck(difficulty: BotDifficulty, opponentDecks: LobbyDeck[], seed: number): LobbyDeck {
    try {
      const oppSetup = opponentDecks.map((d) => ({
        heroId: d.heroId,
        lands: d.lands as LandType[],
        landIds: d.landIds,
        cards: d.cards,
      }));
      const built = buildBotDeckForDifficulty(difficulty, oppSetup, { config: CONFIG, catalog }, seed);
      return {
        heroId: built.heroId,
        lands: [...built.lands],
        ...(built.landIds ? { landIds: [...built.landIds] } : {}),
        cards: [...built.cards],
      };
    } catch {
      return this.pickDefaultDeck(seed);
    }
  }

  private refreshAutoBotDecks(): void {
    const oppDecks = this.lobby.slots
      .filter((s): s is LobbySlot => s !== null && !s.isBot && s.deck !== null)
      .map((s) => s.deck!);
    const [baseSeed] = this.cryptoEntropy4();
    this.lobby.slots.forEach((slot, idx) => {
      if (!slot || !slot.isBot || this.manualDeckBotIds.has(slot.id)) return;
      const diff: BotDifficulty = slot.botDifficulty ?? 'master';
      slot.deck = this.buildBotDeck(diff, oppDecks, (baseSeed + idx * 7919) >>> 0);
    });
  }

  private emitJoined(): void {
    this.emit({
      t: 'joined',
      you: { playerId: this.hostId, token: 'offline-local', isHost: true },
      room: structuredClone(this.lobby),
    });
  }

  private emitLobby(): void {
    this.emit({ t: 'lobby', room: structuredClone(this.lobby) });
  }

  private emitSnapshot(events: GameEvent[] = []): void {
    if (!this.matchState) return;
    const deps = { catalog, config: CONFIG };
    if (events.length > 0) {
      const lines = journalLines(deps, this.matchState, events);
      if (lines.length > 0) {
        this.journal = [...this.journal, ...lines].slice(-2000);
      }
      this.emit({ t: 'events', events: events as unknown as MatchTransportEvent extends { t: 'events'; events: infer E } ? E : never });
    }
    const rawView = viewFor(deps, this.matchState, this.hostId, {
      journal: this.journal,
    });
    const view: PlayerView = {
      ...rawView,
      journal: this.journal,
    } as unknown as PlayerView;
    this.emit({ t: 'snapshot', view, timer: null });

    if (this.matchState.status === 'finished') {
      this.onAutosave?.(null);
    } else {
      this.onAutosave?.(this.exportAutosave());
    }
  }

  startSession(autoAddBot = false, tutorial = false): void {
    this.emitJoined();
    if (autoAddBot || tutorial) {
      this.handleLobbyCommand({ type: 'add_bot' });
    }
    if (tutorial) {
      const botSlot = this.lobby.slots.find((s) => s?.isBot);
      if (botSlot) {
        this.handleLobbyCommand({
          type: 'set_bot_difficulty',
          player: botSlot.id,
          difficulty: 'novice',
        });
      }
      this.handleLobbyCommand({ type: 'ready', ready: true });
      this.handleLobbyCommand({ type: 'start' });
    }
  }

  getMatchStatus(): MatchState['status'] | null {
    return this.matchState?.status ?? null;
  }

  exportAutosave(): OfflineMatchAutosave | null {
    if (!this.matchState || this.matchState.status === 'finished') return null;
    return {
      version: 1,
      savedAt: Date.now(),
      hostId: this.hostId,
      lobby: structuredClone(this.lobby),
      matchState: structuredClone(this.matchState),
      journal: [...this.journal],
    };
  }

  restoreAutosave(saved: OfflineMatchAutosave): boolean {
    if (!saved || saved.version !== 1 || !saved.matchState || !saved.lobby) return false;
    this.lobby = structuredClone(saved.lobby);
    this.matchState = structuredClone(saved.matchState);
    this.journal = [...(saved.journal ?? [])];
    this.emitJoined();
    this.emitSnapshot();
    return true;
  }

  handleLobbyCommand(command: LobbyCommand): void {
    switch (command.type) {
      case 'ready': {
        const slot = this.lobby.slots.find((s) => s?.id === this.hostId);
        if (slot) slot.ready = command.ready;
        this.emitLobby();
        return;
      }
      case 'set_deck': {
        const validated = validateDeck(command.deck, { config: CONFIG, catalog });
        if (!validated.ok) {
          this.emit({ t: 'error', code: 'invalid_deck', message: validated.error });
          return;
        }
        const slot = this.lobby.slots.find((s) => s?.id === this.hostId);
        if (slot) {
          slot.deck = {
            heroId: validated.deck.heroId,
            lands: [...validated.deck.lands],
            ...(validated.deck.landIds ? { landIds: [...validated.deck.landIds] } : {}),
            cards: [...validated.deck.cards],
          };
        }
        this.emitLobby();
        return;
      }
      case 'set_mode': {
        this.lobby.mode = command.mode as LobbyMode;
        this.emitLobby();
        return;
      }
      case 'set_hidden':
        this.lobby.hidden = command.hidden;
        this.emitLobby();
        return;
      case 'set_any_land':
        this.lobby.anyLand = command.anyLand;
        this.emitLobby();
        return;
      case 'set_simplified_discard':
        this.lobby.simplifiedDiscard = command.simplifiedDiscard;
        this.emitLobby();
        return;
      case 'set_lethal_rule':
        this.lobby.lethalExceedsDefense = command.lethalExceedsDefense;
        this.emitLobby();
        return;
      case 'add_bot': {
        const freeIdx = this.lobby.slots.findIndex((s) => s === null);
        if (freeIdx < 0) return;
        const botId = `bot-${this.botCounter++}`;
        const oppDecks = this.lobby.slots
          .filter((s): s is LobbySlot => s !== null && !s.isBot && s.deck !== null)
          .map((s) => s.deck!);
        const [botSeed] = this.cryptoEntropy4();
        const botSlot: LobbySlot = {
          id: botId,
          nickname: BOT_NAMES[(this.botCounter - 2) % BOT_NAMES.length]!,
          connected: true,
          ready: true,
          isBot: true,
          botDifficulty: 'master',
          deck: this.buildBotDeck('master', oppDecks, (botSeed + this.botCounter * 31) >>> 0),
        };
        this.lobby.slots[freeIdx] = botSlot;
        this.emitLobby();
        return;
      }
      case 'remove_bot': {
        const idx = this.lobby.slots.findIndex((s) => s?.id === command.player && s.isBot);
        if (idx >= 0) {
          this.manualDeckBotIds.delete(command.player);
          this.lobby.slots[idx] = null;
        }
        this.emitLobby();
        return;
      }
      case 'set_bot_deck': {
        const slot = this.lobby.slots.find((s) => s?.id === command.player && s.isBot);
        if (slot) {
          slot.deck = structuredClone(command.deck);
          this.manualDeckBotIds.add(command.player);
        }
        this.emitLobby();
        return;
      }
      case 'set_bot_difficulty': {
        const slot = this.lobby.slots.find((s) => s?.id === command.player && s.isBot);
        if (slot) {
          slot.botDifficulty = command.difficulty;
          if (!this.manualDeckBotIds.has(slot.id)) {
            const oppDecks = this.lobby.slots
              .filter((s): s is LobbySlot => s !== null && !s.isBot && s.deck !== null)
              .map((s) => s.deck!);
            const [seed] = this.cryptoEntropy4();
            slot.deck = this.buildBotDeck(command.difficulty, oppDecks, seed);
          }
        }
        this.emitLobby();
        return;
      }
      case 'move_player': {
        const fromIdx = this.lobby.slots.findIndex((s) => s?.id === command.player);
        const toIdx = command.seat;
        if (fromIdx < 0 || toIdx < 0 || toIdx >= this.lobby.slots.length || fromIdx === toIdx) return;
        const tmp = this.lobby.slots[toIdx] ?? null;
        this.lobby.slots[toIdx] = this.lobby.slots[fromIdx] ?? null;
        this.lobby.slots[fromIdx] = tmp;
        this.emitLobby();
        return;
      }
      case 'start': {
        const occupied = this.lobby.slots.filter((s): s is LobbySlot => s !== null);
        if (occupied.length < this.lobby.minPlayers) {
          this.emit({ t: 'error', message: 'Добавьте хотя бы одного бота для начала партии' });
          return;
        }
        if (this.lobby.mode.kind === 'teams' && occupied.length !== CONFIG.teamSize * 2) {
          this.emit({ t: 'error', message: `Для режима 2×2 нужно ${CONFIG.teamSize * 2} игрока` });
          return;
        }
        const players = occupied.map((s) => {
          const deck = s.deck ?? this.pickDefaultDeck(0);
          return {
            id: s.id,
            nickname: s.nickname,
            heroId: deck.heroId,
            deck: [...deck.cards],
            lands: [...deck.lands] as LandType[],
          };
        });
        try {
          const [s0, s1, s2, s3] = this.cryptoEntropy4();
          const { state, events } = createMatch(
            { config: CONFIG, catalog },
            {
              players,
              seed: s0,
              seedEntropy: [s1, s2, s3],
              mode: this.lobby.mode.kind === 'teams' ? 'teams' : 'ffa',
              teamVariant: this.lobby.mode.kind === 'teams' ? this.lobby.mode.variant : null,
              anyLand: this.lobby.anyLand,
              simplifiedDiscard: this.lobby.simplifiedDiscard,
              lethalExceedsDefense: this.lobby.lethalExceedsDefense,
              instantStart: true,
              manualFreeDraw: true,
              is31DayMonth: (() => {
                const d = new Date();
                return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() === 31;
              })(),
            },
          );
          this.matchState = state;
          this.journal = [];
          this.lobby.started = true;
          this.emitLobby();
          this.emitSnapshot(events);
        } catch (err) {
          this.emit({ t: 'error', message: err instanceof Error ? err.message : 'Не удалось начать матч' });
        }
        return;
      }
      case 'rematch': {
        this.matchState = null;
        this.journal = [];
        this.lobby.started = false;
        for (const s of this.lobby.slots) {
          if (s && !s.isBot) s.ready = false;
        }
        this.refreshAutoBotDecks();
        this.onAutosave?.(null);
        this.emitLobby();
        return;
      }
      case 'leave':
        this.onAutosave?.(null);
        this.emit({ t: 'closed' });
        return;
      default:
        return;
    }
  }

  handleCommand(command: Command): boolean {
    if (!this.matchState) return false;
    const result = applyCommand(
      this.matchState,
      command as unknown as DomainCommand,
      { config: CONFIG, catalog },
    );
    if (!result.ok) {
      const code = result.rejected.code;
      const msg = REJECT_RU[code] || result.rejected.message;
      this.emit({ t: 'error', code, message: msg });
      return false;
    }
    this.matchState = result.state;
    this.emitSnapshot(result.events);
    return true;
  }

  /**
   * Executes a single legal step for the next bot requiring action (mulligan, pending choice, or active turn).
   * Returns `true` if a bot acted, `false` when it is strictly the human player's turn or match ended.
   */
  stepBot(): boolean {
    if (!this.matchState || this.matchState.status === 'finished') return false;
    const botIds = this.lobby.slots
      .filter((s): s is LobbySlot => s !== null && s.isBot)
      .map((s) => s.id);
    if (botIds.length === 0) return false;

    const botSet = new Set(botIds);
    let actor: string | null = null;

    if (this.matchState.status === 'mulligan') {
      actor = botIds.find((id) => this.matchState!.mulliganDecisions[id] === undefined) ?? null;
    } else if (this.matchState.pending && botSet.has(this.matchState.pending.player)) {
      actor = this.matchState.pending.player;
    } else {
      const wordBot = botIds.find((id) => {
        const p = this.matchState!.players[id];
        return Boolean(p && !p.eliminated && catalog.getHero(p.heroId)?.wordSetup && !this.matchState!.chosenWord[id]);
      });
      if (wordBot) {
        actor = wordBot;
      } else {
        actor =
          this.matchState.activePlayers.find(
            (id) => botSet.has(id) && !this.matchState!.players[id]?.battleReady,
          ) ?? null;
      }
    }

    if (!actor) return false;

    const deps = { config: CONFIG, catalog };
    const botView = viewFor(deps, this.matchState, actor, {
      journal: [],
      skipCombatForecast: true,
    }) as unknown as PlayerView;

    const difficulty: BotDifficulty =
      this.lobby.slots.find((s) => s?.id === actor)?.botDifficulty ?? 'master';
    const candidates = chooseBotCandidatesForDifficulty(
      this.matchState,
      actor,
      botView,
      deps,
      difficulty,
    );

    const fallbackList = candidates.length > 0 ? candidates : decideBotCandidates(botView, deps);
    for (const candidate of fallbackList) {
      const res = applyCommand(this.matchState, candidate as unknown as DomainCommand, deps);
      if (res.ok) {
        this.matchState = res.state;
        this.emitSnapshot(res.events);
        return true;
      }
    }

    // Safe fallback if a bot ran out of playable candidates during its main phase or pending choice
    if (this.matchState.status === 'running') {
      if (this.matchState.pending && this.matchState.pending.player === actor) {
        const res = applyCommand(this.matchState, { type: 'time_expired', player: actor }, deps);
        if (res.ok) {
          this.matchState = res.state;
          this.emitSnapshot(res.events);
          return true;
        }
      } else if (this.matchState.phase === 'main' && !this.matchState.players[actor]?.battleReady) {
        const res = applyCommand(this.matchState, { type: 'go_battle', player: actor }, deps);
        if (res.ok) {
          this.matchState = res.state;
          this.emitSnapshot(res.events);
          return true;
        }
      }
    }

    return false;
  }

  hasPendingBotAction(): boolean {
    if (!this.matchState || this.matchState.status === 'finished') return false;
    const botIds = this.lobby.slots
      .filter((s): s is LobbySlot => s !== null && s.isBot)
      .map((s) => s.id);
    if (botIds.length === 0) return false;
    const botSet = new Set(botIds);
    if (this.matchState.status === 'mulligan') {
      return botIds.some((id) => this.matchState!.mulliganDecisions[id] === undefined);
    }
    if (this.matchState.pending && botSet.has(this.matchState.pending.player)) return true;
    const hasWordBot = botIds.some((id) => {
      const p = this.matchState!.players[id];
      return Boolean(p && !p.eliminated && catalog.getHero(p.heroId)?.wordSetup && !this.matchState!.chosenWord[id]);
    });
    if (hasWordBot) return true;
    return this.matchState.activePlayers.some(
      (id) => botSet.has(id) && !this.matchState!.players[id]?.battleReady,
    );
  }
}
