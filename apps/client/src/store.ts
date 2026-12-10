import { create } from 'zustand';
import { catalog } from '@card-wars/content';
import type {
  AbsorbedCardView,
  Command,
  GameEvent,
  LobbyCommand,
  LobbyView,
  PlayerView,
  TargetChoice,
  TimerInfo,
  TokenKindView,
} from '@card-wars/protocol';
import {
  isValidTokenRemovalPicks,
  pick as targetingPick,
  resolveTokenRemovalSpec,
  selectActiveAsk,
  type TargetingState,
} from './game/targeting';
export { registerSourceAnchorElement, sourceAnchorSlot, type AnchorSlot } from './game/scene/sourceAnchorRef';

/** Parses a snap identifier into its layer and optional player target ID (pure, no Three.js import). */
export function parseSnapTarget(snap?: string): {
  layer: 'top' | 'combat' | 'player' | 'follow' | 'opponents';
  playerId: string | null;
} {
  if (!snap || snap === 'follow') return { layer: 'follow', playerId: null };
  if (snap === 'opponents') return { layer: 'opponents', playerId: null };
  if (snap === 'top') return { layer: 'top', playerId: null };
  if (snap.startsWith('top_')) return { layer: 'top', playerId: snap.slice(4) };
  if (snap === 'combat') return { layer: 'combat', playerId: null };
  if (snap.startsWith('combat_')) return { layer: 'combat', playerId: snap.slice(7) };
  if (snap === 'self') return { layer: 'player', playerId: null };
  if (snap.startsWith('player_')) return { layer: 'player', playerId: snap.slice(7) };
  return { layer: 'player', playerId: snap };
}

// Client state (docs/TECH.md «Клиент»): the snapshot is the single source of
// truth for the scene; events only feed animations and the log. UI state
// (selections, pick modes, quality) lives here and never touches match state.
// Target picking returns with mechanics v2 (docs/TECH.md № 2).

export type Quality = 'low' | 'high';
export type CameraMode = 'follow' | 'self' | 'top' | 'opponents' | 'manual';
export type CameraSnap = 'top' | 'self' | 'combat' | 'opponents' | 'follow' | `player_${string}` | string;

export interface EmoteToast {
  id: string;
  sender: string;
  text: string;
  emoji?: string;
  at: number;
}

export type TokenKind = TokenKindView;

export interface LaneCloseUpTarget {
  playerId: string;
  zone: number;
}

export interface TokenRemovalTargetRef {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId?: string;
  zone?: number;
}

export interface TokenRemovalDraftEntry {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId?: string;
  zone?: number;
  token: TokenKind;
  count: number;
}

export interface TokenRemovalDraft {
  removals: TokenRemovalDraftEntry[];
  mode: 'up_to_n' | 'exact_k';
  tokenTypes: TokenKind[];
  min: number;
  max: number;
}

export interface ZoomedCardInfo {
  cardId: string;
  instanceId?: string;
  damage?: number;
  shield?: number;
  bonusAttack?: number;
  bonusDefense?: number;
  effAttack?: number;
  effDefense?: number;
  burnTokens?: number;
  flipped?: boolean;
  isHero?: boolean;
  absorbed?: AbsorbedCardView[];
  muted?: boolean;
}

export interface TomatoFlight {
  id: number;
  from: string;
  target: string;
  startedAt: number;
}

export interface TomatoSplat {
  id: number;
  x: number;
  y: number;
  rot: number;
  scale: number;
}

export interface UiState {
  quality: Quality;
  cameraMode: CameraMode;
  cameraSnap?: CameraSnap;
  activeEmote?: EmoteToast | null;
  tomatoMode: boolean;
  tomatoFlights: TomatoFlight[];
  tomatoSplats: TomatoSplat[];
  selectedHand: string | null;
  hoveredHand: string | null;
  dragging: string | null;
  draggingFrom: 'hand' | 'field';
  draggingOverZone: number | null;
  draggingOverDiscard: boolean;
  /** World coordinates of the pointer while dragging (raycast on table plane). */
  dragPoint: { x: number; z: number } | null;
  holdingFloop: { instanceId: string; startedAt: number; startX: number; startY: number } | null;
  targeting: TargetingState | null;
  journalOpen: boolean;
  zoomedCard: ZoomedCardInfo | null;
  discardModalPlayer: string | null;
  combatForecastHover: boolean;
  hoveredCreatureInstanceId: string | null;
  unfreezeMode: { zone: number; playInstanceId?: string } | null;
  damageDraft: Record<string, number> | null;
  damageInputStep: 1 | -1;
  laneCloseUp: LaneCloseUpTarget | null;
  tokenRemovalDraft: TokenRemovalDraft | null;
  showcaseMinimized: boolean;
  handCollapsed: boolean;
  watchMode: boolean;
}

interface GameStore {
  // connection mirror
  status: 'connecting' | 'lobby' | 'match' | 'closed';
  you: { playerId: string; token: string; isHost: boolean } | null;
  lobby: LobbyView | null;
  view: PlayerView | null;
  timer: TimerInfo | null;
  error: { code?: string; message: string } | null;
  hint: string | null;
  eventsLog: GameEvent[];
  lastEventsSeq: number;
  // ui
  ui: UiState;
  // commands are injected by the connection owner
  sendCommand: (command: Command) => void;
  lobbyCommand: (command: LobbyCommand) => void;
  hurry: (target: string) => void;
  sendTomato: (target: string) => void;
  sendEmote: (kind: 'phrase' | 'dice', text?: string) => void;
}

function safeGetItem(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {}
}

export const useGame = create<GameStore>(() => ({
  status: 'connecting',
  you: null,
  lobby: null,
  view: null,
  timer: null,
  error: null,
  hint: null,
  eventsLog: [],
  lastEventsSeq: 0,
  ui: {
    quality: (safeGetItem('cw-quality') as Quality) ?? 'high',
    cameraMode: (safeGetItem('cw-camera-mode') as CameraMode) === 'self' ? 'self' : 'follow',
    cameraSnap: (safeGetItem('cw-camera-snap') as CameraSnap) ?? 'follow',
    activeEmote: null,
    selectedHand: null,
    hoveredHand: null,
    dragging: null,
    draggingFrom: 'hand',
    draggingOverZone: null,
    draggingOverDiscard: false,
    dragPoint: null,
    holdingFloop: null,
    targeting: null,
    journalOpen: false,
    zoomedCard: null,
    discardModalPlayer: null,
    combatForecastHover: false,
    hoveredCreatureInstanceId: null,
    unfreezeMode: null,
    damageDraft: null,
    damageInputStep: 1,
    laneCloseUp: null,
    tokenRemovalDraft: null,
    showcaseMinimized: false,
    handCollapsed: false,
    watchMode: false,
    tomatoMode: false,
    tomatoFlights: [],
    tomatoSplats: [],
  },
  sendCommand: () => {},
  lobbyCommand: () => {},
  hurry: () => {},
  sendTomato: (target: string) => {
    const view = useGame.getState().view;
    if (view) triggerTomato(view.me, target);
  },
  sendEmote: () => {},
}));

export function setConnectionSink(
  sink: Partial<Pick<GameStore, 'sendCommand' | 'lobbyCommand' | 'hurry' | 'sendTomato' | 'sendEmote'>>,
): void {
  useGame.setState(sink);
}

let tomatoSeq = 1;
let lastCardPointerDownAt = 0;

export function markCardPointerDown(): void {
  lastCardPointerDownAt = performance.now();
}

export function isRecentCardPointerDown(): boolean {
  return performance.now() - lastCardPointerDownAt < 80;
}

export function toggleTomatoMode(): void {
  useGame.setState((s) => ({
    ui: { ...s.ui, tomatoMode: !s.ui.tomatoMode },
  }));
}

export function triggerTomato(from: string, target: string): void {
  const flight: TomatoFlight = {
    id: tomatoSeq++,
    from,
    target,
    startedAt: performance.now(),
  };
  useGame.setState((s) => ({
    ui: { ...s.ui, tomatoFlights: [...s.ui.tomatoFlights.slice(-12), flight] },
  }));
}

export function removeTomatoFlight(id: number): void {
  useGame.setState((s) => ({
    ui: { ...s.ui, tomatoFlights: s.ui.tomatoFlights.filter((f) => f.id !== id) },
  }));
}

export function addTomatoSplat(): void {
  const splat: TomatoSplat = {
    id: tomatoSeq++,
    x: 18 + Math.random() * 64,
    y: 16 + Math.random() * 64,
    rot: Math.round(Math.random() * 360),
    scale: 0.85 + Math.random() * 0.45,
  };
  useGame.setState((s) => ({
    ui: { ...s.ui, tomatoSplats: [...s.ui.tomatoSplats.slice(-6), splat] },
  }));
  setTimeout(() => {
    useGame.setState((s) => ({
      ui: { ...s.ui, tomatoSplats: s.ui.tomatoSplats.filter((sp) => sp.id !== splat.id) },
    }));
  }, 2400);
}

export function sendTomato(target: string): void {
  useGame.getState().sendTomato(target);
}

export function sendEmote(kind: 'phrase' | 'dice', text?: string): void {
  useGame.getState().sendEmote(kind, text);
}

export function patchConnection(part: Partial<GameStore>): void {
  useGame.setState(part);
}

export function setUi(part: Partial<UiState>): void {
  useGame.setState((state) => ({ ui: { ...state.ui, ...part } }));
}

export function setQuality(quality: Quality): void {
  safeSetItem('cw-quality', quality);
  setUi({ quality });
}

export function setCameraMode(cameraMode: CameraMode): void {
  safeSetItem('cw-camera-mode', cameraMode);
  setUi({ cameraMode, cameraSnap: cameraMode as CameraSnap });
}

export function setCameraSnap(snap: CameraSnap): void {
  safeSetItem('cw-camera-snap', snap);
  if (snap === 'follow' || snap === 'self' || snap === 'top' || snap === 'opponents') {
    setUi({ cameraSnap: snap, cameraMode: snap });
  } else {
    setUi({ cameraSnap: snap, cameraMode: 'manual' });
  }
}

function resolveSnapPid(v: PlayerView, pid?: string): string | undefined {
  if (pid) return pid;
  const parsed = parseSnapTarget(useGame.getState().ui.cameraSnap);
  if (parsed.playerId) return parsed.playerId;
  if (parsed.layer === 'follow') {
    return v.activePlayers.includes(v.me) ? v.me : (v.activePlayers[0] ?? v.me);
  }
  return undefined;
}

export function snapCameraTop(pid?: string): void {
  const v = useGame.getState().view;
  if (!v) {
    setCameraSnap('top');
    return;
  }
  const targetPid = resolveSnapPid(v, pid);
  const p = targetPid ? v.players[targetPid] : null;
  if (targetPid && p && !p.eliminated) {
    setCameraSnap(targetPid === v.me ? 'top' : `top_${targetPid}`);
  } else {
    setCameraSnap('top');
  }
}

export function snapCameraPlayer(pid?: string): void {
  const v = useGame.getState().view;
  if (!v) return;
  const target = resolveSnapPid(v, pid) ?? v.me ?? 'me';
  setCameraSnap(target === v.me ? 'self' : `player_${target}`);
}

export function snapCameraCombat(pid?: string): void {
  const v = useGame.getState().view;
  if (!v) {
    setCameraSnap('combat');
    return;
  }
  const targetPid = resolveSnapPid(v, pid);
  const p = targetPid ? v.players[targetPid] : null;
  if (targetPid && p && !p.eliminated) {
    setCameraSnap(targetPid === v.me ? 'combat' : `combat_${targetPid}`);
  } else {
    setCameraSnap('combat');
  }
}

export function cycleCameraPlayer(direction: 'next' | 'prev' = 'next'): void {
  const v = useGame.getState().view;
  if (!v) return;
  const alive = v.order.filter((id) => !v.players[id]?.eliminated);
  if (alive.length === 0) return;
  const meIndex = alive.indexOf(v.me);
  const ordered = meIndex >= 0 ? [...alive.slice(meIndex), ...alive.slice(0, meIndex)] : alive;

  const parsed = parseSnapTarget(useGame.getState().ui.cameraSnap ?? 'self');
  const isTop = parsed.layer === 'top';
  const isCombat = parsed.layer === 'combat';

  let currentPid = v.me;
  if (parsed.playerId && v.players[parsed.playerId]) {
    currentPid = parsed.playerId;
  } else if (parsed.layer === 'opponents') {
    const enemies = ordered.filter((id) => id !== v.me);
    currentPid = enemies[0] ?? v.me;
  } else if (parsed.layer === 'follow') {
    currentPid = v.activePlayers.includes(v.me) ? v.me : (v.activePlayers[0] ?? v.me);
  }

  const idx = ordered.indexOf(currentPid);
  const nextIdx =
    idx < 0
      ? 0
      : direction === 'next'
        ? (idx + 1) % ordered.length
        : (idx - 1 + ordered.length) % ordered.length;
  const nextPid = ordered[nextIdx]!;

  if (isTop) {
    setCameraSnap(nextPid === v.me ? 'top' : `top_${nextPid}`);
  } else if (isCombat) {
    setCameraSnap(nextPid === v.me ? 'combat' : `combat_${nextPid}`);
  } else {
    setCameraSnap(nextPid === v.me ? 'self' : `player_${nextPid}`);
  }
}

let emoteTimeout: ReturnType<typeof setTimeout> | null = null;
export function emitEmote(sender: string, text: string, emoji?: string): void {
  if (emoteTimeout) clearTimeout(emoteTimeout);
  const toast: EmoteToast = {
    id: String(Date.now()),
    sender,
    text,
    emoji,
    at: Date.now(),
  };
  setUi({ activeEmote: toast });
  emoteTimeout = setTimeout(() => {
    if (useGame.getState().ui.activeEmote?.id === toast.id) {
      setUi({ activeEmote: null });
    }
  }, 4200);
}

let hintTimeout: ReturnType<typeof setTimeout> | null = null;
export function showHint(message: string): void {
  if (hintTimeout) clearTimeout(hintTimeout);
  if (useGame.getState().status !== 'match') {
    useGame.setState({ error: { message } });
    hintTimeout = setTimeout(() => {
      if (useGame.getState().error?.message === message) {
        useGame.setState({ error: null });
      }
    }, 3200);
    return;
  }
  useGame.setState({ hint: message });
  hintTimeout = setTimeout(() => {
    if (useGame.getState().hint === message) {
      useGame.setState({ hint: null });
    }
  }, 3200);
}

export function showError(message: string): void {
  if (hintTimeout) clearTimeout(hintTimeout);
  useGame.setState({ error: { message } });
  hintTimeout = setTimeout(() => {
    if (useGame.getState().error?.message === message) {
      useGame.setState({ error: null });
    }
  }, 3600);
}

export function pushEvents(events: GameEvent[]): void {
  if (events.length === 0) return;
  useGame.setState((state) => ({
    eventsLog: [...state.eventsLog.slice(-60), ...events],
    lastEventsSeq: state.lastEventsSeq + events.length,
  }));
}

export function toggleHandCollapsed(): void {
  useGame.setState((s) => ({
    ui: { ...s.ui, handCollapsed: !s.ui.handCollapsed },
  }));
}

export function setHandCollapsed(collapsed: boolean): void {
  useGame.setState((s) => ({
    ui: { ...s.ui, handCollapsed: collapsed },
  }));
}

export function toggleWatchMode(): void {
  const current = useGame.getState().ui.watchMode;
  const next = !current;
  const view = useGame.getState().view;
  if (next && view) {
    setCameraMode('follow');
    const target = view.activePlayer ?? view.activePlayers[0];
    if (target) {
      snapCameraPlayer(target);
    }
    useGame.setState((s) => ({
      ui: { ...s.ui, watchMode: true, handCollapsed: true },
    }));
  } else {
    if (view) {
      snapCameraPlayer(view.me);
    }
    useGame.setState((s) => ({
      ui: { ...s.ui, watchMode: false, handCollapsed: false },
    }));
  }
}

export function sendCommand(command: Command): void {
  useGame.getState().sendCommand(command);
}

export function sendLobbyCommand(command: LobbyCommand): void {
  useGame.getState().lobbyCommand(command);
}

function sameRemovalTarget(
  a: TokenRemovalTargetRef,
  b: TokenRemovalTargetRef,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'creature') return a.instanceId === b.instanceId;
  if (a.kind === 'land') return a.playerId === b.playerId && a.zone === b.zone;
  return a.playerId === b.playerId;
}

export function totalDraftedRemovals(draft: TokenRemovalDraft | null): number {
  if (!draft) return 0;
  return draft.removals.reduce((sum, r) => sum + r.count, 0);
}

export function draftedTokenRemovalCount(
  draft: TokenRemovalDraft | null,
  target: TokenRemovalTargetRef,
  token: TokenKind,
): number {
  if (!draft) return 0;
  return draft.removals.find((r) => r.token === token && sameRemovalTarget(r, target))?.count ?? 0;
}

export function setLaneCloseUp(target: LaneCloseUpTarget | null): void {
  setUi({ laneCloseUp: target });
}

function dispatchTokenRemovalCandidate(
  view: PlayerView,
  targeting: TargetingState | null,
  removals: TokenRemovalDraftEntry[],
): boolean {
  const candidate: TargetChoice = { kind: 'token_removal', removals };
  if (targeting) {
    const result = targetingPick(view, targeting, candidate);
    if (!result.accepted) return false;
    if (result.command) {
      sendCommand(result.command);
    }
    setUi({
      targeting: result.nextState ?? null,
      tokenRemovalDraft: null,
      laneCloseUp: null,
    });
    return true;
  }
  const activeAsk = selectActiveAsk(view, null);
  const spec = resolveTokenRemovalSpec(view, activeAsk, view.pending?.instanceId ?? null, []);
  if (!view.pending || view.pending.player !== view.me || !isValidTokenRemovalPicks(spec, removals)) {
    return false;
  }
  sendCommand({
    type: 'resolve_choice',
    player: view.me,
    answer: { targets: [candidate] },
  });
  setUi({ tokenRemovalDraft: null, laneCloseUp: null });
  return true;
}

/**
 * Increment (or decrement with delta = -1) a token removal in `ui.tokenRemovalDraft`.
 * In `'exact_k'` mode, reaching `max` auto-commits & dispatches immediately via `targeting.pick`.
 */
export function stepTokenRemovalDraft(
  target: TokenRemovalTargetRef,
  token: TokenKind,
  delta: 1 | -1 = 1,
): boolean {
  const { view, ui } = useGame.getState();
  if (!view) return false;
  const ask = selectActiveAsk(view, ui.targeting);
  if (!ask || ask.kind !== 'token_removal') return false;
  const sourceInstanceId =
    view.pending?.player === view.me
      ? (view.pending.instanceId ?? null)
      : (ui.targeting?.sourceInstanceId ?? null);
  const collected = !view.pending && ui.targeting?.mode === 'active' ? ui.targeting.collected : [];
  const spec = resolveTokenRemovalSpec(view, ask, sourceInstanceId, collected);
  if (!spec || !spec.tokenTypes.includes(token)) return false;

  const matched = spec.targets.find((t) => sameRemovalTarget(t, target));
  const avail = matched?.available[token] ?? 0;
  if (!matched || avail <= 0) return false;

  const draft: TokenRemovalDraft = ui.tokenRemovalDraft ?? {
    removals: [],
    mode: spec.mode,
    tokenTypes: spec.tokenTypes,
    min: spec.min,
    max: spec.max,
  };

  const total = totalDraftedRemovals(draft);
  const idx = draft.removals.findIndex((r) => r.token === token && sameRemovalTarget(r, matched));
  const curCount = idx >= 0 ? draft.removals[idx]!.count : 0;

  let nextRemovals: TokenRemovalDraftEntry[];
  if (delta > 0) {
    if (curCount + 1 > avail) return false;
    if (total + 1 > draft.max) return false;
    if (idx >= 0) {
      nextRemovals = draft.removals.map((r, i) => (i === idx ? { ...r, count: r.count + 1 } : r));
    } else {
      nextRemovals = [
        ...draft.removals,
        {
          kind: matched.kind,
          ...(matched.instanceId !== undefined ? { instanceId: matched.instanceId } : {}),
          ...(matched.playerId !== undefined ? { playerId: matched.playerId } : {}),
          ...(matched.zone !== undefined ? { zone: matched.zone } : {}),
          token,
          count: 1,
        },
      ];
    }
  } else {
    if (curCount <= 0) return false;
    if (curCount === 1) {
      nextRemovals = draft.removals.filter((_, i) => i !== idx);
    } else {
      nextRemovals = draft.removals.map((r, i) => (i === idx ? { ...r, count: r.count - 1 } : r));
    }
  }

  const nextDraft: TokenRemovalDraft = { ...draft, removals: nextRemovals };
  const nextTotal = totalDraftedRemovals(nextDraft);

  if (nextDraft.mode === 'exact_k' && nextTotal >= nextDraft.max) {
    return dispatchTokenRemovalCandidate(view, ui.targeting, nextRemovals);
  }

  setUi({ tokenRemovalDraft: nextDraft });
  return true;
}

export function confirmTokenRemovalDraft(): boolean {
  const { view, ui } = useGame.getState();
  if (!view || !ui.tokenRemovalDraft) return false;
  const total = totalDraftedRemovals(ui.tokenRemovalDraft);
  if (total < ui.tokenRemovalDraft.min || total > ui.tokenRemovalDraft.max) return false;
  return dispatchTokenRemovalCandidate(view, ui.targeting, ui.tokenRemovalDraft.removals);
}

export function resetTokenRemovalDraft(): void {
  const { ui } = useGame.getState();
  if (!ui.tokenRemovalDraft) return;
  setUi({ tokenRemovalDraft: { ...ui.tokenRemovalDraft, removals: [] } });
}

export function cancelLaneCloseUp(): void {
  const { ui } = useGame.getState();
  if (ui.targeting?.mode === 'active') {
    setUi({ laneCloseUp: null, tokenRemovalDraft: null, targeting: null });
    return;
  }
  setUi({ laneCloseUp: null });
}

/** True when awaiting own hand card discard to return `Невыносимый опоссум` (`discard_to_return_self`). */
export function isPossumDiscardPending(view: PlayerView | null | undefined): boolean {
  if (!view?.pending || view.pending.player !== view.me) return false;
  if (view.pending.kind === 'optional') return false;
  if (!view.pending.cardId) return false;
  const card = catalog.getCard(view.pending.cardId);
  const ability = card?.abilities?.[view.pending.abilityIndex ?? 0];
  if (!ability) return false;
  const askKind = view.pending.askKind ?? ability.targets?.[view.pending.askIndex ?? 0]?.kind;
  return (
    ability.trigger === 'on_card_discarded' &&
    ability.mechanic === 'discard_to_return_self' &&
    askKind === 'own_hand_card'
  );
}
