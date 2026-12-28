import { create } from 'zustand';
import type { AbsorbedCardView, TargetChoice, TokenKindView } from '@card-wars/protocol';
import type { TargetingState } from '../../game/targeting';

export type CameraMode = 'follow' | 'self' | 'top' | 'opponents' | 'manual';
export type CameraSnap = 'top' | 'self' | 'combat' | 'opponents' | 'follow' | `player_${string}` | string;

export interface ZoomedCardState {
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

export interface EmoteToast {
  id: string;
  sender: string;
  text: string;
  at: number;
}

export interface DiegeticTokenDraftEntry {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId?: string;
  zone?: number;
  token: TokenKindView;
  count: number;
}

export interface FieldDragGhost {
  cardId: string;
  x: number;
  y: number;
  overDiscard: boolean;
  allowed: boolean;
}

export interface MatchUiStore {
  cameraMode: CameraMode;
  cameraSnap: CameraSnap;
  sidebarCollapsed: boolean;
  journalOpen: boolean;
  zoomedCard: ZoomedCardState | null;
  discardModalPlayer: string | null;
  activeEmote: EmoteToast | null;

  /** UNO 2D hand interaction state */
  handOrder: string[];
  unoFocusedHandId: string | null;
  unoActiveHandId: string | null;
  unoHoverZone: number | null;
  unoOverDiscard: boolean;
  fieldDragGhost: FieldDragGhost | null;

  /** Active 3D targeting & diegetic choice state */
  targeting: TargetingState | null;
  dragTargetFrom: { instanceId: string; x: number; y: number } | null;
  diegeticTokenDraft: DiegeticTokenDraftEntry[];
  diegeticDamageDraft: Record<string, number> | null;
  laneCloseUp: { playerId: string; zone: number } | null;
  unfreezeMode: { zone: number; playInstanceId?: string } | null;
  hoveredCreatureId: string | null;
  combatForecastHover: boolean;
  tomatoMode: boolean;

  patch: (partial: Partial<MatchUiStore>) => void;
  setCameraSnap: (snap: CameraSnap) => void;
  toggleSidebar: () => void;
  setHandOrder: (order: string[]) => void;
  setUnoActive: (instanceId: string | null) => void;
  setTargeting: (targeting: TargetingState | null) => void;
  resetInteraction: () => void;
  addEmote: (sender: string, text: string) => void;
  applyQuickTargetPick: (candidate: TargetChoice) => void;
}

let emoteTimer: ReturnType<typeof setTimeout> | null = null;

export const useMatchUiStore = create<MatchUiStore>((set, get) => ({
  cameraMode: 'follow',
  cameraSnap: 'follow',
  sidebarCollapsed: false,
  journalOpen: false,
  zoomedCard: null,
  discardModalPlayer: null,
  activeEmote: null,

  handOrder: [],
  unoFocusedHandId: null,
  unoActiveHandId: null,
  unoHoverZone: null,
  unoOverDiscard: false,
  fieldDragGhost: null,

  targeting: null,
  dragTargetFrom: null,
  diegeticTokenDraft: [],
  diegeticDamageDraft: null,
  laneCloseUp: null,
  unfreezeMode: null,
  hoveredCreatureId: null,
  combatForecastHover: false,
  tomatoMode: false,

  patch: (partial) => set(partial),

  setCameraSnap: (snap) => {
    const mode: CameraMode =
      snap === 'follow' || snap === 'self' || snap === 'top' || snap === 'opponents'
        ? snap
        : 'manual';
    set({ cameraSnap: snap, cameraMode: mode });
  },

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  setHandOrder: (handOrder) => set({ handOrder }),

  setUnoActive: (unoActiveHandId) =>
    set({
      unoActiveHandId,
      ...(unoActiveHandId === null ? { unoHoverZone: null, unoOverDiscard: false } : {}),
    }),

  setTargeting: (targeting) =>
    set({
      targeting,
      ...(targeting === null
        ? { dragTargetFrom: null, diegeticTokenDraft: [], diegeticDamageDraft: null, laneCloseUp: null }
        : {}),
    }),

  resetInteraction: () =>
    set({
      unoFocusedHandId: null,
      unoActiveHandId: null,
      unoHoverZone: null,
      unoOverDiscard: false,
      fieldDragGhost: null,
      targeting: null,
      dragTargetFrom: null,
      diegeticTokenDraft: [],
      diegeticDamageDraft: null,
      laneCloseUp: null,
      unfreezeMode: null,
    }),

  addEmote: (sender, text) => {
    if (emoteTimer) clearTimeout(emoteTimer);
    const toast: EmoteToast = { id: String(Date.now()), sender, text, at: Date.now() };
    set({ activeEmote: toast });
    emoteTimer = setTimeout(() => {
      if (get().activeEmote?.id === toast.id) {
        set({ activeEmote: null });
      }
    }, 4000);
  },

  applyQuickTargetPick: () => {
    // Wired by MatchController in Stage 6
  },
}));
