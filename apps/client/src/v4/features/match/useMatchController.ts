import { useCallback, useEffect, useMemo } from 'react';
import { catalog } from '@card-wars/content';
import type {
  DamageDistributionView,
  TargetChoice,
  TokenKindView,
  TokenRemovalView,
} from '@card-wars/protocol';
import {
  isValidTokenRemovalPicks,
  pick as targetingPick,
  resolveTokenRemovalSpec,
  selectActiveAsk,
  startForActive,
  startForPending,
  validTargets,
  type TargetAsk,
} from '../../../game/targeting';
import { soundEngine } from '../../../sound/SoundEngine';
import {
  useConnectionStore,
  useMatchUiStore,
  type DiegeticTokenDraftEntry,
  type ZoomedCardState,
} from '../../stores';

function tokenDraftKey(entry: {
  kind: 'creature' | 'land' | 'player';
  instanceId?: string;
  playerId?: string;
  zone?: number;
  token: TokenKindView;
}): string {
  if (entry.kind === 'creature') return `c:${entry.instanceId ?? ''}:${entry.token}`;
  if (entry.kind === 'land') return `l:${entry.playerId ?? ''}:${entry.zone ?? ''}:${entry.token}`;
  return `p:${entry.playerId ?? ''}:${entry.token}`;
}

export interface MatchController {
  activeAsk: TargetAsk | null;
  validCandidates: TargetChoice[];
  tokenRemovalSpec: TokenRemovalView | null;
  damageDistSpec: DamageDistributionView | null;
  effectiveSourceId: string | null;
  isMyTurn: boolean;
  isMainPhase: boolean;
  canDiscardHandCard: boolean;
  canDiscardFieldCard: boolean;
  playHandCard: (instanceId: string, zone?: number) => void;
  discardHandCard: (instanceId: string) => void;
  floopFieldCard: (instanceId: string, cardId: string) => void;
  discardFieldCard: (instanceId: string) => void;
  startUnfreezeLand: (zone: number) => void;
  notifyDiscardBlocked: () => void;
  activateHeroAbility: () => void;
  pickTarget: (candidate: TargetChoice) => void;
  resolveOptional: (proceed: boolean) => void;
  cancelTargeting: () => void;
  toggleTokenDraft: (entry: Omit<DiegeticTokenDraftEntry, 'count'>) => void;
  resetTokenDraft: () => void;
  confirmTokenDraft: () => void;
  adjustDamageDraft: (instanceId: string, delta: number) => void;
  resetDamageDraft: () => void;
  confirmDamageDraft: () => void;
  goBattle: () => void;
  drawFree: () => void;
  drawExtra: () => void;
  mulligan: () => void;
  chooseWord: (word: string) => void;
  surrender: () => void;
  rematch: () => void;
  inspectCard: (info: ZoomedCardState) => void;
}

export function useMatchController(): MatchController {
  const view = useConnectionStore((s) => s.view);
  const sendCommand = useConnectionStore((s) => s.sendCommand);
  const sendLobbyCommand = useConnectionStore((s) => s.sendLobbyCommand);
  const showHint = useConnectionStore((s) => s.showHint);

  const targeting = useMatchUiStore((s) => s.targeting);
  const unfreezeMode = useMatchUiStore((s) => s.unfreezeMode);
  const diegeticTokenDraft = useMatchUiStore((s) => s.diegeticTokenDraft);
  const diegeticDamageDraft = useMatchUiStore((s) => s.diegeticDamageDraft);
  const setTargeting = useMatchUiStore((s) => s.setTargeting);
  const patchUi = useMatchUiStore((s) => s.patch);

  // Sync pending server target asks once per pending signature change.
  const pendingKey = useMemo(() => {
    const p = view?.pending;
    if (!p || !view || p.player !== view.me) return null;
    if (p.kind !== 'target' && p.kind !== 'effect_step') return null;
    return `${p.player}:${p.kind}:${p.cardId ?? ''}:${p.instanceId ?? ''}:${p.abilityIndex ?? 0}:${p.askIndex ?? 0}:${p.askKind ?? ''}`;
  }, [view]);

  useEffect(() => {
    if (!view) {
      if (useMatchUiStore.getState().targeting) setTargeting(null);
      return;
    }
    const p = view.pending;
    if (p && p.player === view.me && (p.kind === 'target' || p.kind === 'effect_step')) {
      const next = startForPending(view, p);
      setTargeting(next);
      return;
    }
    const current = useMatchUiStore.getState().targeting;
    if (current && current.mode === 'pending') {
      setTargeting(null);
    }
  }, [pendingKey, setTargeting, view]);

  // Clear stale unfreeze mode if turn ends or phase leaves main.
  useEffect(() => {
    if (!view || view.status !== 'running' || view.phase !== 'main' || !view.activePlayers.includes(view.me)) {
      if (useMatchUiStore.getState().unfreezeMode) {
        patchUi({ unfreezeMode: null });
      }
    }
  }, [patchUi, view]);

  const activeAsk = useMemo(() => selectActiveAsk(view, targeting), [targeting, view]);
  const effectiveSourceId =
    view && view.pending?.player === view.me
      ? (view.pending.instanceId ?? targeting?.sourceInstanceId ?? null)
      : (targeting?.sourceInstanceId ?? null);
  const effectiveCollected = useMemo(
    () => (targeting && targeting.mode === 'active' ? targeting.collected : []),
    [targeting],
  );

  const validCandidates = useMemo(() => {
    if (!view || !activeAsk) return [];
    return validTargets(
      view,
      activeAsk,
      effectiveSourceId,
      effectiveCollected,
      targeting?.mode === 'active' ? targeting.asks : undefined,
    );
  }, [activeAsk, effectiveCollected, effectiveSourceId, targeting, view]);

  const tokenRemovalSpec = useMemo(() => {
    if (!view) return null;
    return resolveTokenRemovalSpec(view, activeAsk, effectiveSourceId, effectiveCollected);
  }, [activeAsk, effectiveCollected, effectiveSourceId, view]);

  const damageDistSpec = useMemo(() => {
    if (!view?.pending || view.pending.player !== view.me) return null;
    return view.pending.damageDistribution ?? null;
  }, [view]);

  // Initialize damage distribution draft cleanly when entering that ask.
  useEffect(() => {
    if (!view || !damageDistSpec) return;
    if (useMatchUiStore.getState().diegeticDamageDraft !== null) return;
    const init: Record<string, number> = {};
    for (const id of damageDistSpec.targetIds) {
      let currentDmg = 0;
      for (const pid of view.order) {
        const p = view.players[pid];
        if (!p) continue;
        for (const z of p.zones) {
          if (z.creature?.instanceId === id) {
            currentDmg = z.creature.damage;
          }
        }
      }
      init[id] = damageDistSpec.mode === 'add' ? 0 : currentDmg;
    }
    patchUi({ diegeticDamageDraft: init });
  }, [damageDistSpec, patchUi, view]);

  const isMyTurn = Boolean(view && view.status === 'running' && view.activePlayers.includes(view.me));
  const isMainPhase = Boolean(isMyTurn && view?.phase === 'main');
  const canDiscardHandCard = Boolean(
    isMainPhase && (unfreezeMode !== null || view?.simplifiedDiscard || activeAsk?.kind === 'own_hand_card'),
  );
  const canDiscardFieldCard = Boolean(
    isMainPhase && view?.simplifiedDiscard && !activeAsk && (!unfreezeMode || !unfreezeMode.playInstanceId),
  );

  const pickTarget = useCallback(
    (candidate: TargetChoice) => {
      const currentView = useConnectionStore.getState().view;
      const currentTargeting = useMatchUiStore.getState().targeting;
      if (!currentView || !currentTargeting) return;
      const result = targetingPick(currentView, currentTargeting, candidate);
      if (!result.accepted) {
        soundEngine.playError();
        showHint('Неподходящая цель');
        return;
      }
      if (result.command) {
        sendCommand(result.command);
        useMatchUiStore.getState().resetInteraction();
      } else if (result.nextState) {
        setTargeting(result.nextState);
      }
    },
    [sendCommand, setTargeting, showHint],
  );

  const playHandCard = useCallback(
    (instanceId: string, zone?: number) => {
      if (!view || !isMainPhase) return;
      const handCard =
        view.myHand.find((c) => c.instanceId === instanceId) ??
        (view.players[view.me]?.revealedTopDeck?.instanceId === instanceId
          ? view.players[view.me]!.revealedTopDeck!
          : undefined);
      if (!handCard) return;
      const meta = catalog.getCard(handCard.cardId);
      if (!meta) return;

      if (meta.type === 'creature' || meta.type === 'building') {
        if (zone === undefined) {
          soundEngine.playError();
          showHint('Перетащите карту на свободную землю');
          return;
        }
        const land = view.players[view.me]?.lands[zone];
        if (!land) return;
        const canBypassFreeze = Boolean(handCard.frozenBypassZones?.includes(zone));
        if (land.frozen && !canBypassFreeze) {
          patchUi({ unfreezeMode: { zone, playInstanceId: instanceId } });
          showHint('Земля заморожена — выберите карту в руке для сброса');
          return;
        }
      }

      const nextTargeting = startForActive(view, 'play_card', instanceId, handCard.cardId, zone);
      if (nextTargeting) {
        setTargeting(nextTargeting);
        return;
      }
      sendCommand({
        type: 'play_card',
        player: view.me,
        instanceId,
        ...(zone !== undefined ? { zone } : {}),
      });
    },
    [isMainPhase, patchUi, sendCommand, setTargeting, showHint, view],
  );

  const discardHandCard = useCallback(
    (instanceId: string) => {
      if (!view) return;
      const activeUnfreeze = useMatchUiStore.getState().unfreezeMode;
      if (activeUnfreeze) {
        if (activeUnfreeze.playInstanceId) {
          const playId = activeUnfreeze.playInstanceId;
          const handCard =
            view.myHand.find((c) => c.instanceId === playId) ??
            (view.players[view.me]?.revealedTopDeck?.instanceId === playId
              ? view.players[view.me]!.revealedTopDeck!
              : undefined);
          patchUi({ unfreezeMode: null });
          if (handCard) {
            const nextTargeting = startForActive(
              view,
              'play_card',
              playId,
              handCard.cardId,
              activeUnfreeze.zone,
              instanceId,
            );
            if (nextTargeting) {
              setTargeting(nextTargeting);
              return;
            }
          }
          sendCommand({
            type: 'play_card',
            player: view.me,
            instanceId: playId,
            zone: activeUnfreeze.zone,
            unfreezeWith: instanceId,
          });
        } else {
          sendCommand({
            type: 'discard_from_hand',
            player: view.me,
            instanceId,
            unfreezeZone: activeUnfreeze.zone,
          });
          patchUi({ unfreezeMode: null });
        }
        return;
      }
      if (activeAsk?.kind === 'own_hand_card') {
        pickTarget({ kind: 'card', instanceId });
        return;
      }
      sendCommand({ type: 'discard_from_hand', player: view.me, instanceId });
    },
    [activeAsk, patchUi, pickTarget, sendCommand, setTargeting, view],
  );

  const floopFieldCard = useCallback(
    (instanceId: string, cardId: string) => {
      if (!view || !isMainPhase) return;
      const next = startForActive(view, 'floop', instanceId, cardId);
      if (next) {
        setTargeting(next);
        return;
      }
      sendCommand({ type: 'floop', player: view.me, instanceId });
    },
    [isMainPhase, sendCommand, setTargeting, view],
  );

  const discardFieldCard = useCallback(
    (instanceId: string) => {
      if (!view || !canDiscardFieldCard) return;
      const activeUnfreeze = useMatchUiStore.getState().unfreezeMode;
      if (activeUnfreeze && !activeUnfreeze.playInstanceId && view.simplifiedDiscard) {
        sendCommand({
          type: 'discard_from_field',
          player: view.me,
          instanceId,
          unfreezeZone: activeUnfreeze.zone,
        });
        patchUi({ unfreezeMode: null });
        return;
      }
      sendCommand({ type: 'discard_from_field', player: view.me, instanceId });
    },
    [canDiscardFieldCard, patchUi, sendCommand, view],
  );

  const startUnfreezeLand = useCallback(
    (zone: number) => {
      if (!view || !isMainPhase || activeAsk || view.pending) return;
      const me = view.players[view.me];
      const land = me?.lands[zone];
      if (!me || !land || (!land.frozen && (land.iceTokens ?? 0) <= 0)) return;
      const hasHandCard = view.myHand.length > 0;
      const hasOtherFieldCard =
        Boolean(view.simplifiedDiscard) &&
        me.zones.some(
          (z, idx) =>
            idx !== zone &&
            Boolean(z.creature || (z.creatures && z.creatures.length > 0) || z.building || (z.buildings && z.buildings.length > 0)),
        );
      if (!hasHandCard && !hasOtherFieldCard) {
        soundEngine.playError();
        showHint('Нет карты для сброса, чтобы снять мороз');
        return;
      }
      patchUi({ unfreezeMode: { zone } });
      showHint(
        view.simplifiedDiscard
          ? `Земля ${zone + 1}: выберите карту в руке или на поле для снятия мороза`
          : `Земля ${zone + 1}: выберите карту в руке, чтобы снять мороз`,
      );
    },
    [activeAsk, isMainPhase, patchUi, showHint, view],
  );

  const notifyDiscardBlocked = useCallback(() => {
    soundEngine.playError();
    showHint('Включите «Упрощённый сброс» в лобби, чтобы сбрасывать карты с поля');
  }, [showHint]);

  const activateHeroAbility = useCallback(() => {
    if (!view || !isMainPhase) return;
    const myHeroId = view.players[view.me]?.heroId;
    if (!myHeroId) return;
    const next = startForActive(view, 'hero_ability', null, myHeroId);
    if (next) {
      setTargeting(next);
      return;
    }
    sendCommand({ type: 'hero_ability', player: view.me });
  }, [isMainPhase, sendCommand, setTargeting, view]);

  const resolveOptional = useCallback(
    (proceed: boolean) => {
      if (!view) return;
      sendCommand({
        type: 'resolve_choice',
        player: view.me,
        answer: { proceed },
      });
    },
    [sendCommand, view],
  );

  const cancelTargeting = useCallback(() => {
    const current = useMatchUiStore.getState().targeting;
    if (current?.mode === 'active') {
      setTargeting(null);
    }
    if (useMatchUiStore.getState().unfreezeMode) {
      patchUi({ unfreezeMode: null });
    }
  }, [patchUi, setTargeting]);

  const toggleTokenDraft = useCallback(
    (entry: Omit<DiegeticTokenDraftEntry, 'count'>) => {
      if (!tokenRemovalSpec) return;
      const target = tokenRemovalSpec.targets.find(
        (t) =>
          t.kind === entry.kind &&
          t.instanceId === entry.instanceId &&
          t.playerId === entry.playerId &&
          t.zone === entry.zone,
      );
      const maxAvail = target?.available[entry.token] ?? 0;
      if (maxAvail <= 0) return;

      const current = useMatchUiStore.getState().diegeticTokenDraft;
      const totalSelected = current.reduce((sum, item) => sum + item.count, 0);
      const key = tokenDraftKey(entry);
      const idx = current.findIndex((item) => tokenDraftKey(item) === key);

      if (idx >= 0) {
        const existing = current[idx]!;
        if (existing.count < maxAvail && totalSelected < tokenRemovalSpec.max) {
          const next = [...current];
          next[idx] = { ...existing, count: existing.count + 1 };
          patchUi({ diegeticTokenDraft: next });
        } else {
          // Wrap back to 0 on extra click so single-tap correction works nicely
          const next = current.filter((_, i) => i !== idx);
          patchUi({ diegeticTokenDraft: next });
        }
        return;
      }

      if (totalSelected >= tokenRemovalSpec.max) {
        soundEngine.playError();
        showHint(`Можно снять не более ${tokenRemovalSpec.max}`);
        return;
      }
      patchUi({ diegeticTokenDraft: [...current, { ...entry, count: 1 }] });
    },
    [patchUi, showHint, tokenRemovalSpec],
  );

  const resetTokenDraft = useCallback(() => {
    patchUi({ diegeticTokenDraft: [] });
  }, [patchUi]);

  const confirmTokenDraft = useCallback(() => {
    if (!tokenRemovalSpec) return;
    if (!isValidTokenRemovalPicks(tokenRemovalSpec, diegeticTokenDraft)) {
      soundEngine.playError();
      showHint(`Выберите от ${tokenRemovalSpec.min} до ${tokenRemovalSpec.max} жетонов`);
      return;
    }
    pickTarget({ kind: 'token_removal', removals: diegeticTokenDraft });
  }, [diegeticTokenDraft, pickTarget, showHint, tokenRemovalSpec]);

  const adjustDamageDraft = useCallback(
    (instanceId: string, delta: number) => {
      if (!damageDistSpec || !view) return;
      const current = useMatchUiStore.getState().diegeticDamageDraft ?? {};
      const nextVal = Math.max(0, (current[instanceId] ?? 0) + delta);
      if (damageDistSpec.mode === 'add' && damageDistSpec.totalToAdd !== undefined) {
        const otherSum = Object.entries(current).reduce(
          (sum, [id, val]) => (id === instanceId ? sum : sum + val),
          0,
        );
        if (otherSum + nextVal > damageDistSpec.totalToAdd) return;
      }
      patchUi({ diegeticDamageDraft: { ...current, [instanceId]: nextVal } });
    },
    [damageDistSpec, patchUi, view],
  );

  const resetDamageDraft = useCallback(() => {
    patchUi({ diegeticDamageDraft: null });
  }, [patchUi]);

  const confirmDamageDraft = useCallback(() => {
    if (!damageDistSpec || !diegeticDamageDraft) return;
    const values = damageDistSpec.targetIds.map((id) => diegeticDamageDraft[id] ?? 0);
    if (damageDistSpec.mode === 'add' && damageDistSpec.totalToAdd !== undefined) {
      const sum = values.reduce((a, b) => a + b, 0);
      if (sum !== damageDistSpec.totalToAdd) {
        soundEngine.playError();
        showHint(`Распределите ровно ${damageDistSpec.totalToAdd} ед. урона`);
        return;
      }
    }
    pickTarget({ kind: 'amounts', values });
  }, [damageDistSpec, diegeticDamageDraft, pickTarget, showHint]);

  const goBattle = useCallback(() => {
    if (!view) return;
    sendCommand({ type: 'go_battle', player: view.me });
  }, [sendCommand, view]);

  const drawFree = useCallback(() => {
    if (!view) return;
    sendCommand({ type: 'draw_free', player: view.me });
  }, [sendCommand, view]);

  const drawExtra = useCallback(() => {
    if (!view) return;
    sendCommand({ type: 'draw_extra', player: view.me });
  }, [sendCommand, view]);

  const mulligan = useCallback(() => {
    if (!view) return;
    sendCommand({ type: 'mulligan', player: view.me });
  }, [sendCommand, view]);

  const chooseWord = useCallback(
    (word: string) => {
      if (!view) return;
      const trimmed = word.trim();
      if (!trimmed) return;
      sendCommand({ type: 'choose_word', player: view.me, word: trimmed });
    },
    [sendCommand, view],
  );

  const surrender = useCallback(() => {
    if (!view) return;
    sendCommand({ type: 'surrender', player: view.me });
  }, [sendCommand, view]);

  const rematch = useCallback(() => {
    sendLobbyCommand({ type: 'rematch' });
  }, [sendLobbyCommand]);

  const inspectCard = useCallback(
    (info: ZoomedCardState) => {
      patchUi({ zoomedCard: info });
    },
    [patchUi],
  );

  return {
    activeAsk,
    validCandidates,
    tokenRemovalSpec,
    damageDistSpec,
    effectiveSourceId,
    isMyTurn,
    isMainPhase,
    canDiscardHandCard,
    canDiscardFieldCard,
    playHandCard,
    discardHandCard,
    floopFieldCard,
    discardFieldCard,
    startUnfreezeLand,
    notifyDiscardBlocked,
    activateHeroAbility,
    pickTarget,
    resolveOptional,
    cancelTargeting,
    toggleTokenDraft,
    resetTokenDraft,
    confirmTokenDraft,
    adjustDamageDraft,
    resetDamageDraft,
    confirmDamageDraft,
    goBattle,
    drawFree,
    drawExtra,
    mulligan,
    chooseWord,
    surrender,
    rematch,
    inspectCard,
  };
}
