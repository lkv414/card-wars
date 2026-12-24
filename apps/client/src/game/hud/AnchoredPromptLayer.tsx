import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { catalog } from '@card-wars/content';
import type { PlayerView, TargetChoice, TokenRemovalView } from '@card-wars/protocol';
import {
  cancelLaneCloseUp,
  confirmTokenRemovalDraft,
  draftedTokenRemovalCount,
  isPossumDiscardPending,
  registerSourceAnchorElement,
  resetTokenRemovalDraft,
  sendCommand,
  setLaneCloseUp,
  setUi,
  stepTokenRemovalDraft,
  toggleTomatoMode,
  totalDraftedRemovals,
  useGame,
  type TokenKind,
  type TokenRemovalTargetRef,
} from '../../store';
import { resolveTokenRemovalSpec, validTargets, type TargetAsk, type TargetingState } from '../targeting';
import { soundEngine } from '../../sound/SoundEngine';
import { IconClose, IconSnowflake, IconTarget } from '../../components/Icons';

/** RU labels for named branches declared in mechanics data (docs §H1). */
export const OPTION_LABELS: Record<string, string> = {
  corn: 'Кукуруза',
  blue: 'Голубая равнина',
  good: 'Добрая земля',
  ice: 'Лёд',
  sand: 'Песок',
  swamp: 'Болото',
  rainbow: 'Радуга',
  lava: 'Лавовая',
  all: 'Все существа',
  one: 'Одно существо',
  heal: 'Восстановить',
  damage: 'Нанести урон',
  deck_top: 'На верх колоды',
  hand: 'В руку',
  keep: 'Оставить',
  discard: 'Сбросить',
};

const ASK_DEFAULT_LABELS: Record<string, string> = {
  own_creature: 'Выберите своё существо на столе',
  opponent_creature: 'Выберите существо соперника на столе',
  any_creature: 'Выберите любое существо на столе',
  lane_creature: 'Выберите существо на линии',
  lane_opponent_creature: 'Выберите существо соперника на линии',
  opponent_player: 'Нажмите на 3D-стенд соперника',
  any_player: 'Нажмите на 3D-стенд игрока на столе',
  opponent_building: 'Выберите строение соперника',
  own_building: 'Выберите своё строение',
  any_building: 'Выберите любое строение на столе',
  lane_building: 'Выберите строение на линии',
  landscape: 'Выберите землю на столе',
  own_landscape: 'Выберите свою землю на столе',
  lane_landscape: 'Выберите землю на линии',
  creature_or_player: 'Выберите существо или 3D-стенд игрока',
  token_removal: 'Нажмите на жетон (убрано 0 из 1)',
  adjacent_creature: 'Выберите соседнее своё существо',
  adjacent_any_creature: 'Выберите существо на соседней линии',
  visible_card: 'Выберите видимую карту на столе',
  choose_option: 'Выберите вариант',
  heal_or_damage: 'Выберите действие',
  amount: 'Выберите число',
  damage_distribution: 'Нажмите на 3D-существо на столе',
};

const TOKEN_LABELS: Record<TokenKind, string> = {
  damage: 'Урон',
  burn: 'Ожог',
  ice: 'Мороз',
  shield: 'Щит',
  attack_token: 'Жетон АТК',
  defense_token: 'Жетон ЗАЩ',
};

export const SHOWCASE_ASK_KINDS = new Set([
  'own_hand_card',
  'peek_card',
  'revealed_card',
  'own_discard_card',
  'any_discard_card',
]);

export function pendingSourceInfoOf(view: PlayerView): { name: string; text: string } | null {
  if (!view.pending) return null;
  if (view.pending.syntheticTitle || view.pending.syntheticText) {
    return {
      name: view.pending.syntheticTitle ?? 'Механика',
      text: view.pending.syntheticText ?? '',
    };
  }
  if (view.pending.cardId) {
    const card = catalog.getCard(view.pending.cardId);
    const ability = card?.abilities?.[view.pending.abilityIndex ?? 0];
    return {
      name: card?.name ?? view.pending.cardId,
      text: ability?.text || card?.description || '',
    };
  }
  const ownerHeroId = view.players[view.pending.player]?.heroId;
  const hero = ownerHeroId ? catalog.getHero(ownerHeroId) : undefined;
  return {
    name: hero?.name ?? 'Герой',
    text: hero?.ability?.text || hero?.text || '',
  };
}

export function findBoardCardStats(
  view: PlayerView,
  instanceId: string,
): { instanceId: string; cardId: string; damage: number; effDefense: number } | null {
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (const z of p.zones) {
      if (z.creature?.instanceId === instanceId) {
        return {
          instanceId,
          cardId: z.creature.cardId,
          damage: z.creature.damage,
          effDefense: z.creature.effDefense,
        };
      }
      if (z.building?.instanceId === instanceId) {
        return {
          instanceId,
          cardId: z.building.cardId,
          damage: z.building.damage,
          effDefense: z.building.effDefense,
        };
      }
      for (const b of z.buildings ?? []) {
        if (b.instanceId === instanceId) {
          return {
            instanceId,
            cardId: b.cardId,
            damage: b.damage,
            effDefense: b.effDefense,
          };
        }
      }
    }
    if (p.companion?.instanceId === instanceId) {
      return {
        instanceId,
        cardId: p.companion.cardId,
        damage: p.companion.damage,
        effDefense: p.companion.effDefense,
      };
    }
  }
  return null;
}

export function hasVisibleDiscardTargets(
  view: PlayerView,
  ask: TargetAsk | null,
  sourceInstanceId: string | null,
  collected: TargetChoice[],
): boolean {
  if (!ask || ask.kind !== 'visible_card') return false;
  const validIds = new Set(
    validTargets(view, ask, sourceInstanceId, collected)
      .filter((c): c is Extract<TargetChoice, { kind: 'card' }> => c.kind === 'card')
      .map((c) => c.instanceId),
  );
  if (validIds.size === 0) return false;
  return view.order.some((pid) =>
    (view.players[pid]?.discard ?? []).some((card) => validIds.has(card.instanceId)),
  );
}

export interface AnchoredPromptLayerProps {
  view: PlayerView;
  activeAsk: TargetAsk | null;
  targeting: TargetingState | null;
  showcaseActive: boolean;
  onSubmitChoice: (candidate: TargetChoice) => void;
  onOpenVisibleDiscard: () => void;
  onOpenPossumHand?: () => void;
}

export function AnchoredPromptLayer({
  view,
  activeAsk,
  targeting,
  showcaseActive,
  onSubmitChoice,
  onOpenVisibleDiscard,
  onOpenPossumHand,
}: AnchoredPromptLayerProps) {
  const unfreezeMode = useGame((s) => s.ui.unfreezeMode);
  const tomatoMode = useGame((s) => s.ui.tomatoMode);
  const damageDraft = useGame((s) => s.ui.damageDraft);
  const damageInputStep = useGame((s) => s.ui.damageInputStep);
  const laneCloseUp = useGame((s) => s.ui.laneCloseUp);
  const tokenRemovalDraft = useGame((s) => s.ui.tokenRemovalDraft);
  const handCollapsed = useGame((s) => s.ui.handCollapsed);

  const me = view.players[view.me]!;
  const wordSetup = catalog.getHero(me.heroId)?.wordSetup;
  const showWordSetup = view.status === 'running' && Boolean(wordSetup) && !view.myWord;

  const isMyPending = view.pending?.player === view.me;
  const isMyActiveTargeting = !view.pending && targeting?.mode === 'active';
  const possumDiscard = isPossumDiscardPending(view);
  const isTokenRemovalAsk = activeAsk?.kind === 'token_removal';
  const showLaneCloseUpBar = !showcaseActive && isTokenRemovalAsk && (isMyPending || isMyActiveTargeting);
  const showAnchoredCard =
    !showcaseActive &&
    !showLaneCloseUpBar &&
    (isMyPending || isMyActiveTargeting || (!view.pending && !targeting && unfreezeMode !== null));

  const setAnchorRef = useCallback((el: HTMLDivElement | null) => {
    registerSourceAnchorElement(el);
    if (el) {
      window.dispatchEvent(new CustomEvent('cw-anchor-update'));
    }
  }, []);

  // Re-sync anchor coordinates whenever prompt text/controls change dimensions
  const askKind = activeAsk?.kind ?? null;
  const pendingKey = view.pending
    ? `${view.pending.player}:${view.pending.kind}:${view.pending.askIndex ?? 0}:${view.pending.instanceId ?? ''}`
    : '';
  const targetingKey = targeting
    ? `${targeting.mode}:${targeting.askIndex}:${targeting.sourceInstanceId ?? ''}`
    : '';
  const unfreezeKey = unfreezeMode
    ? `${unfreezeMode.zone}:${unfreezeMode.playInstanceId ?? ''}`
    : '';

  useLayoutEffect(() => {
    if (!showAnchoredCard) return;
    window.dispatchEvent(new CustomEvent('cw-anchor-update'));
  }, [showAnchoredCard, pendingKey, targetingKey, unfreezeKey, askKind, damageDraft, damageInputStep]);

  // Stepper input state for large `amount` ranges
  const amountMin = activeAsk?.kind === 'amount' ? (activeAsk.min ?? 0) : 0;
  const amountMax = activeAsk?.kind === 'amount' ? (activeAsk.max ?? 99) : 99;
  const [amountStr, setAmountStr] = useState(String(amountMin));
  useEffect(() => {
    if (activeAsk?.kind === 'amount') {
      setAmountStr(String(activeAsk.min ?? 0));
    }
  }, [activeAsk?.kind, amountMin, amountMax, pendingKey, targetingKey]);

  const [wordInput, setWordInput] = useState('');

  // Spectator revealed cards chip when opponent is deciding
  const spectatorRevealed = useMemo(() => {
    if (!view.pending || view.pending.player === view.me) return [];
    const cards: Array<{ instanceId: string; cardId: string; ownerId: string }> = [];
    for (const pid of view.order) {
      for (const c of view.revealed[pid] ?? []) {
        cards.push({ instanceId: c.instanceId, cardId: c.cardId, ownerId: pid });
      }
    }
    return cards;
  }, [view.pending, view.me, view.order, view.revealed]);

  const pendingSourceInfo = useMemo(() => pendingSourceInfoOf(view), [view]);

  const sourceInstanceId = isMyPending
    ? (view.pending?.instanceId ?? null)
    : (targeting?.sourceInstanceId ?? null);
  const collected = useMemo(
    () => (isMyActiveTargeting && targeting ? targeting.collected : []),
    [isMyActiveTargeting, targeting],
  );

  const visibleDiscardAvailable = useMemo(
    () => hasVisibleDiscardTargets(view, activeAsk, sourceInstanceId, collected),
    [view, activeAsk, sourceInstanceId, collected],
  );

  const myRevealedInline = useMemo(() => {
    if (!isMyPending || activeAsk?.kind === 'revealed_card') return [];
    return view.revealed[view.me] ?? [];
  }, [isMyPending, activeAsk?.kind, view.revealed, view.me]);

  const tokenRemovalSpec: TokenRemovalView | null = useMemo(() => {
    if (activeAsk?.kind !== 'token_removal') return null;
    return resolveTokenRemovalSpec(view, activeAsk, sourceInstanceId, collected);
  }, [activeAsk, view, sourceInstanceId, collected]);

  const tokenRemovalTotalAvail = useMemo(() => {
    if (!tokenRemovalSpec) return 0;
    return tokenRemovalSpec.targets.reduce(
      (sum, t) => sum + Object.values(t.available).reduce((s, n) => s + (n ?? 0), 0),
      0,
    );
  }, [tokenRemovalSpec]);

  const tokenRemovalSingleLane = useMemo(() => {
    if (!tokenRemovalSpec) return false;
    if (tokenRemovalSpec.targets.some((t) => t.kind === 'player')) return false;
    const keys = new Set(
      tokenRemovalSpec.targets
        .filter((t) => t.zone !== undefined)
        .map((t) => `${t.playerId}:${t.zone}`),
    );
    return keys.size === 1;
  }, [tokenRemovalSpec]);

  const activeNoValidTargets = useMemo(() => {
    if (!isMyActiveTargeting || !activeAsk) return false;
    if (['amount', 'choose_option', 'heal_or_damage', 'damage_distribution'].includes(activeAsk.kind)) {
      return false;
    }
    if (activeAsk.kind === 'token_removal') {
      const minNeed = tokenRemovalSpec?.min ?? 0;
      return tokenRemovalTotalAvail < minNeed;
    }
    return validTargets(view, activeAsk, sourceInstanceId, collected).length === 0;
  }, [isMyActiveTargeting, activeAsk, view, sourceInstanceId, collected, tokenRemovalSpec, tokenRemovalTotalAvail]);

  // Damage distribution computation
  const distState = useMemo(() => {
    if (activeAsk?.kind !== 'damage_distribution') return null;
    const distMeta = view.pending?.damageDistribution;
    const mode = distMeta?.mode ?? activeAsk.mode ?? 'reassign';
    const allowLethal = distMeta?.allowLethal ?? false;
    const totalToAdd = distMeta?.totalToAdd;
    const targetIds =
      distMeta?.targetIds ??
      me.zones.flatMap((z) => (z.creature ? [z.creature.instanceId] : []));

    const targets = targetIds
      .map((id) => findBoardCardStats(view, id))
      .filter((t): t is NonNullable<typeof t> => t !== null);

    const beforeTotal = targets.reduce((sum, t) => sum + t.damage, 0);
    const values = targets.map((t) => damageDraft?.[t.instanceId] ?? t.damage);
    const draftTotal = values.reduce((sum, v) => sum + v, 0);
    const added = draftTotal - beforeTotal;

    const boundsOk = targets.every((t, idx) => {
      const v = values[idx]!;
      const minV = mode === 'add' ? t.damage : 0;
      if (!Number.isInteger(v) || v < minV) return false;
      if (!allowLethal && v >= t.effDefense) return false;
      return true;
    });

    const sumOk =
      mode === 'add'
        ? totalToAdd !== undefined
          ? added === totalToAdd
          : added >= 0
        : draftTotal === beforeTotal;

    return {
      mode,
      allowLethal,
      totalToAdd,
      targets,
      beforeTotal,
      values,
      draftTotal,
      added,
      valid: targets.length > 0 && boundsOk && sumOk,
    };
  }, [activeAsk, view, me.zones, damageDraft]);

  const resetDamageDraft = () => {
    if (!distState) return;
    const initial: Record<string, number> = {};
    for (const t of distState.targets) {
      initial[t.instanceId] = t.damage;
    }
    setUi({ damageDraft: initial });
  };

  const renderAskControls = () => {
    if (!activeAsk) return null;

    if (activeAsk.kind === 'choose_option') {
      const options = activeAsk.options ?? [];
      return (
        <div className="cw-prompt-body">
          <p className="cw-prompt-instruction">{activeAsk.label ?? 'Выберите вариант'}</p>
          <div className="cw-prompt-pills">
            {options.map((option) => (
              <button
                key={option}
                type="button"
                className="cw-btn-3d btn-paper btn-sm cw-prompt-pill"
                onClick={() => onSubmitChoice({ kind: 'option', option })}
              >
                {OPTION_LABELS[option] ?? option}
              </button>
            ))}
          </div>
        </div>
      );
    }

    if (activeAsk.kind === 'heal_or_damage') {
      return (
        <div className="cw-prompt-body">
          <p className="cw-prompt-instruction">{activeAsk.label ?? 'Выберите действие'}</p>
          <div className="cw-prompt-pills">
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm cw-prompt-pill"
              onClick={() => onSubmitChoice({ kind: 'mode', mode: 'heal' })}
            >
              {OPTION_LABELS.heal ?? 'Восстановить'}
            </button>
            <button
              type="button"
              className="cw-btn-3d btn-red btn-sm cw-prompt-pill"
              onClick={() => onSubmitChoice({ kind: 'mode', mode: 'damage' })}
            >
              {OPTION_LABELS.damage ?? 'Нанести урон'}
            </button>
          </div>
        </div>
      );
    }

    if (activeAsk.kind === 'amount') {
      const min = activeAsk.min ?? 0;
      const max = activeAsk.max ?? 99;
      const smallRange = max >= min && max - min <= 6;

      if (smallRange) {
        const nums = Array.from({ length: max - min + 1 }, (_unused, i) => min + i);
        return (
          <div className="cw-prompt-body">
            <p className="cw-prompt-instruction">{activeAsk.label ?? 'Выберите число'}</p>
            <div className="cw-prompt-pills">
              {nums.map((n) => (
                <button
                  key={n}
                  type="button"
                  className="cw-btn-3d btn-paper btn-sm cw-prompt-num-pill"
                  onClick={() => onSubmitChoice({ kind: 'amount', value: n })}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        );
      }

      const parsed = Number(amountStr);
      const validNum = amountStr.trim() !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max;
      const stepBy = (delta: number) => {
        const base = Number.isInteger(parsed) ? parsed : min;
        const next = Math.min(max, Math.max(min, base + delta));
        setAmountStr(String(next));
      };

      return (
        <div className="cw-prompt-body">
          <p className="cw-prompt-instruction">
            {activeAsk.label ?? 'Введите число'} ({min}–{max})
          </p>
          <div className="cw-prompt-stepper">
            <button
              type="button"
              className="cw-btn-3d btn-paper btn-sm cw-stepper-btn"
              aria-label="Уменьшить число"
              disabled={Number.isInteger(parsed) && parsed <= min}
              onClick={() => stepBy(-1)}
            >
              −
            </button>
            <input
              type="number"
              inputMode="numeric"
              className="cw-stepper-input"
              min={min}
              max={max}
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              aria-label="Число"
            />
            <button
              type="button"
              className="cw-btn-3d btn-paper btn-sm cw-stepper-btn"
              aria-label="Увеличить число"
              disabled={Number.isInteger(parsed) && parsed >= max}
              onClick={() => stepBy(1)}
            >
              +
            </button>
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm"
              disabled={!validNum}
              onClick={() => onSubmitChoice({ kind: 'amount', value: parsed })}
            >
              ОК
            </button>
          </div>
        </div>
      );
    }

    if (activeAsk.kind === 'damage_distribution' && distState) {
      const counterText =
        distState.mode === 'add'
          ? distState.totalToAdd !== undefined
            ? `Добавлено: ${distState.added} / ${distState.totalToAdd} · Осталось: ${Math.max(0, distState.totalToAdd - distState.added)}`
            : `Добавлено: ${distState.added}`
          : `Осталось: ${distState.beforeTotal - distState.draftTotal} · Всего: ${distState.draftTotal}/${distState.beforeTotal}`;

      return (
        <div className="cw-prompt-body">
          <p className="cw-prompt-instruction">
            {activeAsk.label ??
              (distState.mode === 'add'
                ? 'Нажмите на 3D-существо, чтобы добавить урон'
                : 'Перераспределите урон между 3D-существами')}
          </p>
          <div className="cw-damage-dist-row">
            <div className="cw-step-toggle" role="group" aria-label="Режим клика по существу">
              <button
                type="button"
                className={`cw-step-toggle-btn ${damageInputStep === 1 ? 'is-active' : ''}`}
                aria-pressed={damageInputStep === 1}
                onClick={() => setUi({ damageInputStep: 1 })}
              >
                +1
              </button>
              <button
                type="button"
                className={`cw-step-toggle-btn ${damageInputStep === -1 ? 'is-active' : ''}`}
                aria-pressed={damageInputStep === -1}
                onClick={() => setUi({ damageInputStep: -1 })}
              >
                −1
              </button>
            </div>
            <span className="cw-damage-counter">{counterText}</span>
          </div>
          <div className="cw-prompt-actions">
            <button
              type="button"
              className="cw-btn-3d btn-dark btn-sm"
              onClick={resetDamageDraft}
            >
              Сброс
            </button>
            <button
              type="button"
              className="cw-btn-3d btn-green btn-sm"
              disabled={!distState.valid}
              onClick={() => {
                onSubmitChoice({ kind: 'amounts', values: distState.values });
                setUi({ damageDraft: null, damageInputStep: 1 });
              }}
            >
              Подтвердить
            </button>
          </div>
        </div>
      );
    }

    if (possumDiscard) {
      return (
        <div className="cw-prompt-body">
          <p className="cw-prompt-instruction">
            Перетащите любую карту из руки на подсвеченную стопку сброса (или выберите карту вручную), чтобы вернуть карту в руку.
          </p>
          {onOpenPossumHand && (
            <div className="cw-prompt-actions">
              <button
                type="button"
                className="cw-btn-3d btn-paper btn-sm"
                onClick={onOpenPossumHand}
              >
                Выбрать карту с руки
              </button>
            </div>
          )}
        </div>
      );
    }

    const instruction =
      activeNoValidTargets
        ? 'Нет подходящих целей на столе — нажмите «Отмена»'
        : (activeAsk.label ?? ASK_DEFAULT_LABELS[activeAsk.kind] ?? 'Выберите цель на столе');

    return (
      <div className="cw-prompt-body">
        {myRevealedInline.length > 0 && (
          <div className="cw-revealed-inline-list">
            <span className="cw-revealed-inline-label">Раскрыта карта:</span>
            {myRevealedInline.map((rc) => {
              const meta = catalog.getCard(rc.cardId);
              return (
                <button
                  key={rc.instanceId}
                  type="button"
                  className="cw-revealed-inline-chip"
                  onClick={() =>
                    setUi({ zoomedCard: { cardId: rc.cardId, instanceId: rc.instanceId } })
                  }
                  title="Увеличить карту"
                >
                  {meta?.image && (
                    <img
                      src={meta.image}
                      alt=""
                      className="cw-spectator-thumb"
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <span>{meta?.name ?? rc.cardId}</span>
                </button>
              );
            })}
          </div>
        )}
        <p className={`cw-prompt-instruction ${activeNoValidTargets ? 'is-warning' : ''}`}>{instruction}</p>
        {visibleDiscardAvailable && (
          <div className="cw-prompt-actions">
            <button
              type="button"
              className="cw-btn-3d btn-paper btn-sm"
              onClick={onOpenVisibleDiscard}
            >
              Выбрать из сброса
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderAnchoredHeader = () => {
    if (isMyPending && view.pending) {
      const stepLabel =
        view.pending.kind !== 'optional' && view.pending.askCount && view.pending.askCount > 1
          ? `${(view.pending.askIndex ?? 0) + 1}/${view.pending.askCount}`
          : null;
      return (
        <div className="cw-prompt-head">
          <span className="cw-prompt-title">
            {pendingSourceInfo ? `«${pendingSourceInfo.name}»` : 'Способность'}
          </span>
          {stepLabel && <span className="cw-prompt-step">{stepLabel}</span>}
        </div>
      );
    }
    if (isMyActiveTargeting && targeting) {
      const stepLabel =
        targeting.asks.length > 1
          ? `${targeting.askIndex + 1}/${targeting.asks.length}`
          : null;
      return (
        <div className="cw-prompt-head">
          <span className="cw-prompt-title">{targeting.label}</span>
          {stepLabel && <span className="cw-prompt-step">{stepLabel}</span>}
        </div>
      );
    }
    if (unfreezeMode) {
      return (
        <div className="cw-prompt-head">
          <span className="cw-prompt-title cw-prompt-title--frost">
            <IconSnowflake size={15} /> Разморозка зоны {unfreezeMode.zone + 1}
          </span>
        </div>
      );
    }
    return null;
  };

  const wordSetupPill = showWordSetup && wordSetup ? (
    <div
      className={`cw-word-setup-pill cw-felt-box ${showAnchoredCard || showLaneCloseUpBar ? 'is-top-docked' : 'is-bottom-docked'} ${handCollapsed || view.myHand.length === 0 ? 'is-hand-collapsed' : ''}`}
      role="region"
      aria-label="Слово героя"
    >
      <span className="cw-word-setup-label">
        {wordSetup.label ?? `Слово (от ${wordSetup.min} букв):`}
      </span>
      <div className="cw-word-setup-form">
        <input
          className="cw-word-setup-input"
          value={wordInput}
          maxLength={wordSetup.max}
          placeholder="Введите слово..."
          onChange={(e) => setWordInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && wordInput.trim().length >= wordSetup.min) {
              soundEngine.playCardSelect();
              sendCommand({ type: 'choose_word', player: view.me, word: wordInput.trim() });
            }
          }}
          aria-label="Слово героя"
        />
        <button
          type="button"
          className="cw-btn-3d btn-green btn-sm"
          disabled={wordInput.trim().length < wordSetup.min}
          onClick={() => {
            soundEngine.playCardSelect();
            sendCommand({ type: 'choose_word', player: view.me, word: wordInput.trim() });
          }}
        >
          ОК
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div className="cw-anchored-prompt-layer">
      {/* Top floating stack: tomato pill, spectator revealed chip, and wordSetup when bottom is busy */}
      {(tomatoMode || spectatorRevealed.length > 0 || (wordSetupPill && (showAnchoredCard || showLaneCloseUpBar))) && (
        <div className="cw-top-floating-stack">
          {tomatoMode && (
            <div className="cw-tomato-pill cw-felt-box" role="status">
              <span className="cw-tomato-pill-text">
                <IconTarget size={15} /> Нажмите на 3D-стенд соперника
              </span>
              <button
                type="button"
                className="cw-btn-3d btn-dark btn-sm"
                onClick={toggleTomatoMode}
              >
                <IconClose size={13} /> Выйти
              </button>
            </div>
          )}

          {spectatorRevealed.length > 0 && view.pending && (
            <div className="cw-spectator-revealed-chip cw-felt-box" role="status" aria-live="polite">
              <span className="cw-spectator-label">
                Открыто ({view.players[view.pending.player]?.nickname ?? view.pending.player}):
              </span>
              <div className="cw-spectator-cards">
                {spectatorRevealed.map((card) => {
                  const meta = catalog.getCard(card.cardId);
                  return (
                    <button
                      key={card.instanceId}
                      type="button"
                      className="cw-spectator-card-btn"
                      onClick={() =>
                        setUi({ zoomedCard: { cardId: card.cardId, instanceId: card.instanceId } })
                      }
                      title={`Осмотреть карту «${meta?.name ?? card.cardId}»`}
                    >
                      {meta?.image && (
                        <img
                          src={meta.image}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="cw-spectator-thumb"
                        />
                      )}
                      <span>{meta?.name ?? card.cardId}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {(showAnchoredCard || showLaneCloseUpBar) && wordSetupPill}
        </div>
      )}

      {/* Independent bottom wordSetup when no anchored decision occupies bottom-center */}
      {!showAnchoredCard && !showLaneCloseUpBar && wordSetupPill}

      {/* Bottom floating bar for Universal Lane Close-Up & Token Removal */}
      {showLaneCloseUpBar && tokenRemovalSpec && (() => {
        const draft = tokenRemovalDraft ?? {
          removals: [],
          mode: tokenRemovalSpec.mode,
          tokenTypes: tokenRemovalSpec.tokenTypes,
          min: tokenRemovalSpec.min,
          max: tokenRemovalSpec.max,
        };
        const removedTotal = totalDraftedRemovals(draft);
        const cap = Math.min(draft.max, tokenRemovalTotalAvail);
        const canFinish = draft.mode === 'up_to_n' && removedTotal >= draft.min;
        const canCancelActive = isMyActiveTargeting;
        const canZoomOut = !tokenRemovalSingleLane && laneCloseUp !== null && !canCancelActive;
        const headerTitle = isMyPending && pendingSourceInfo
          ? `«${pendingSourceInfo.name}»`
          : (targeting?.label ?? 'Снятие жетонов');

        const describeTarget = (t: TokenRemovalView['targets'][number]) => {
          if (t.kind === 'creature') {
            const cStats = t.instanceId ? findBoardCardStats(view, t.instanceId) : null;
            const meta = cStats ? catalog.getCard(cStats.cardId) : undefined;
            const zoneNum = t.zone !== undefined ? ` (зона ${t.zone + 1})` : '';
            return `${meta?.name ?? 'Существо'}${zoneNum}`;
          }
          if (t.kind === 'land') {
            const owner = view.players[t.playerId]?.nickname ?? t.playerId;
            return `Земля ${(t.zone ?? 0) + 1} (${owner})`;
          }
          const pName = view.players[t.playerId]?.nickname ?? t.playerId;
          return `Герой ${pName}`;
        };

        return (
          <div
            className={`cw-lane-closeup-bar cw-felt-box ${handCollapsed || view.myHand.length === 0 ? 'is-hand-collapsed' : ''}`}
            role="region"
            aria-label="Снятие жетонов"
          >
            <div className="cw-prompt-head">
              <span className="cw-prompt-title">{headerTitle}</span>
              {laneCloseUp && (
                <span className="cw-prompt-step">Зона {laneCloseUp.zone + 1}</span>
              )}
            </div>

            <p className={`cw-prompt-instruction ${activeNoValidTargets ? 'is-warning' : ''}`} aria-live="polite">
              {activeNoValidTargets
                ? 'Нет подходящих жетонов — нажмите «Отмена»'
                : cap > 0
                  ? `Нажми на жетон (убрано ${removedTotal} из ${cap})`
                  : tokenRemovalSpec.label ?? 'Нет жетонов для снятия — можно завершить'}
            </p>

            {/* Accessible keyboard/screen-reader fallback controls for every removable token */}
            {tokenRemovalSpec.targets.length > 0 && (
              <div className="cw-token-fallback-list" role="group" aria-label="Выбор жетонов с клавиатуры">
                {tokenRemovalSpec.targets.map((t) => {
                  const targetRef: TokenRemovalTargetRef = {
                    kind: t.kind,
                    ...(t.instanceId !== undefined ? { instanceId: t.instanceId } : {}),
                    playerId: t.playerId,
                    ...(t.zone !== undefined ? { zone: t.zone } : {}),
                  };
                  const tLabel = describeTarget(t);
                  const canFocusLane =
                    t.zone !== undefined &&
                    (!laneCloseUp || laneCloseUp.playerId !== t.playerId || laneCloseUp.zone !== t.zone);

                  return tokenRemovalSpec.tokenTypes.map((tok) => {
                    const avail = t.available[tok] ?? 0;
                    if (avail <= 0) return null;
                    const picked = draftedTokenRemovalCount(draft, targetRef, tok);
                    const remaining = Math.max(0, avail - picked);
                    const tokenTitle = TOKEN_LABELS[tok] ?? tok;

                    return (
                      <div key={`${t.kind}:${t.instanceId ?? ''}:${t.playerId}:${t.zone ?? ''}:${tok}`} className="cw-token-fallback-chip">
                        <span className="cw-token-fallback-label">
                          {tLabel}: {tokenTitle} ({remaining}/{avail})
                        </span>
                        <div className="cw-token-fallback-btns">
                          {draft.mode === 'up_to_n' && picked > 0 && (
                            <button
                              type="button"
                              className="cw-btn-3d btn-paper btn-sm cw-token-step-btn"
                              aria-label={`Вернуть 1 жетон «${tokenTitle}» (${tLabel})`}
                              onClick={() => {
                                soundEngine.playButtonClick();
                                stepTokenRemovalDraft(targetRef, tok, -1);
                              }}
                            >
                              −1
                            </button>
                          )}
                          <button
                            type="button"
                            className="cw-btn-3d btn-gold btn-sm cw-token-step-btn"
                            disabled={remaining <= 0 || removedTotal >= draft.max}
                            aria-label={`Убрать 1 жетон «${tokenTitle}» (${tLabel})`}
                            onClick={() => {
                              soundEngine.playCardSelect();
                              stepTokenRemovalDraft(targetRef, tok, 1);
                            }}
                          >
                            {draft.mode === 'exact_k' ? 'Убрать' : '−жетон'}
                          </button>
                          {canFocusLane && t.zone !== undefined && (
                            <button
                              type="button"
                              className="cw-btn-3d btn-dark btn-sm cw-token-step-btn"
                              aria-label={`Приблизить к зоне ${t.zone + 1}`}
                              onClick={() => setLaneCloseUp({ playerId: t.playerId, zone: t.zone! })}
                            >
                              Крупно
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  });
                })}
              </div>
            )}

            <div className="cw-prompt-actions">
              {draft.mode === 'up_to_n' && removedTotal > 0 && (
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() => {
                    soundEngine.playButtonClick();
                    resetTokenRemovalDraft();
                  }}
                >
                  Сброс
                </button>
              )}
              {canFinish && (
                <button
                  type="button"
                  className="cw-btn-3d btn-green btn-sm"
                  onClick={() => {
                    soundEngine.playCardSelect();
                    confirmTokenRemovalDraft();
                  }}
                >
                  Завершить
                </button>
              )}
              {canZoomOut && (
                <button
                  type="button"
                  className="cw-btn-3d btn-paper btn-sm"
                  onClick={() => {
                    soundEngine.playButtonClick();
                    cancelLaneCloseUp();
                  }}
                >
                  Обзор стола
                </button>
              )}
              {canCancelActive && (
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() => {
                    soundEngine.playButtonClick();
                    cancelLaneCloseUp();
                  }}
                >
                  Отмена
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* Anchored 3D decision card positioned by SourceAnchorBridge */}
      {showAnchoredCard && (
        <div
          ref={setAnchorRef}
          className="cw-anchored-prompt cw-felt-box"
          role="region"
          aria-label="Текущий выбор"
        >
          {renderAnchoredHeader()}

          {isMyPending && view.pending?.kind === 'optional' ? (
            <div className="cw-prompt-body">
              {pendingSourceInfo?.text && (
                <p className="cw-prompt-desc">{pendingSourceInfo.text}</p>
              )}
              <p className="cw-prompt-instruction">Применить способность?</p>
              <div className="cw-prompt-actions">
                <button
                  type="button"
                  className="cw-btn-3d btn-green btn-sm"
                  onClick={() => {
                    soundEngine.playCardSelect();
                    sendCommand({
                      type: 'resolve_choice',
                      player: view.me,
                      answer: { proceed: true },
                    });
                  }}
                >
                  Применить
                </button>
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() =>
                    sendCommand({
                      type: 'resolve_choice',
                      player: view.me,
                      answer: { proceed: false },
                    })
                  }
                >
                  Пропустить
                </button>
              </div>
            </div>
          ) : isMyPending ? (
            <>
              {pendingSourceInfo?.text && (
                <p className="cw-prompt-desc">{pendingSourceInfo.text}</p>
              )}
              {renderAskControls()}
            </>
          ) : isMyActiveTargeting ? (
            <>
              {renderAskControls()}
              <div className="cw-prompt-actions">
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() => setUi({ targeting: null })}
                >
                  Отмена
                </button>
              </div>
            </>
          ) : unfreezeMode ? (
            <div className="cw-prompt-body">
              <p className="cw-prompt-instruction">
                {unfreezeMode.playInstanceId
                  ? view.simplifiedDiscard
                    ? 'Выберите карту из руки или своё существо/строение с другой зоны для сброса перед розыгрышем.'
                    : 'Выберите карту из руки для сброса перед розыгрышем.'
                  : view.simplifiedDiscard
                    ? 'Выберите карту из руки или своё существо/строение с другой зоны для снятия мороза.'
                    : 'Выберите карту из руки для снятия мороза.'}
              </p>
              <div className="cw-prompt-actions">
                <button
                  type="button"
                  className="cw-btn-3d btn-dark btn-sm"
                  onClick={() => setUi({ unfreezeMode: null })}
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
