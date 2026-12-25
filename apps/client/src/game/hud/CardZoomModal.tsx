import { useEffect, useState } from 'react';
import { catalog, type CardData } from '@card-wars/content';
import type { AbsorbedCardView, CardView, PlayerView, ZoneView } from '@card-wars/protocol';
import { setUi, useGame } from '../../store';
import { HAND_EFFECT_PALETTE, resolveHandCardVisual } from '../handEffects';
import { CwDialog } from '../../components/CwDialog';
import {
  IconBolt,
  IconHeart,
  IconRefresh,
  IconSearch,
  IconShield,
  IconSparkles,
  IconSword,
  IconTarget,
} from '../../components/Icons';

const LAND_NAMES: Record<string, string> = {
  corn: 'Кукурузные поля',
  blue: 'Синие равнины',
  good: 'Добрые земли',
  ice: 'Ледяные земли',
  sand: 'Песчаные земли',
  swamp: 'Болотные земли',
  rainbow: 'Радужные земли',
  lava: 'Лавовые земли',
};

const TYPE_NAMES: Record<string, string> = {
  creature: 'Существо',
  building: 'Строение',
  spell: 'Заклинание',
  companion: 'Парная',
};

export function zoneBuildingsOf(zone: ZoneView): CardView[] {
  if (zone.buildings && zone.buildings.length > 0) return zone.buildings;
  return zone.building ? [zone.building] : [];
}

export function findBoardContext(
  view: PlayerView | null,
  instanceId: string | undefined,
): { card: CardView; zone?: ZoneView } | null {
  if (!view || !instanceId) return null;
  for (const pid of view.order) {
    const p = view.players[pid];
    if (!p) continue;
    for (const z of p.zones) {
      if (z.creature?.instanceId === instanceId) return { card: z.creature, zone: z };
      const b = zoneBuildingsOf(z).find((x) => x.instanceId === instanceId);
      if (b) return { card: b, zone: z };
    }
    if (p.companion?.instanceId === instanceId) return { card: p.companion };
  }
  return null;
}

export function buildZoomedBoardCard(c: CardView) {
  return {
    cardId: c.cardId,
    instanceId: c.instanceId,
    damage: c.damage,
    shield: c.shield,
    bonusAttack: c.bonusAttack,
    bonusDefense: c.bonusDefense,
    effAttack: c.effAttack,
    effDefense: c.effDefense,
    burnTokens: c.burnTokens,
    flipped: c.flipped,
    absorbed: c.absorbed,
    muted: c.muted,
  };
}

export function computeZoomStats(
  baseAtk: number,
  baseDef: number,
  liveCard: Pick<CardView, 'effAttack' | 'effDefense' | 'bonusAttack' | 'bonusDefense'> | undefined,
  zoomed: { effAttack?: number; effDefense?: number; bonusAttack?: number; bonusDefense?: number },
): { effAtk: number; effDef: number; bonusAtk: number; bonusDef: number } {
  const effAtk =
    liveCard?.effAttack ?? zoomed.effAttack ?? (baseAtk + (liveCard?.bonusAttack ?? zoomed.bonusAttack ?? 0));
  const effDef =
    liveCard?.effDefense ?? zoomed.effDefense ?? (baseDef + (liveCard?.bonusDefense ?? zoomed.bonusDefense ?? 0));
  return {
    effAtk,
    effDef,
    bonusAtk: effAtk - baseAtk,
    bonusDef: effDef - baseDef,
  };
}

export function CardZoomModal() {
  const zoomed = useGame((s) => s.ui.zoomedCard);
  const view = useGame((s) => s.view);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [zoomed?.cardId]);

  if (!zoomed) return null;

  const boardCtx = zoomed.isHero ? null : findBoardContext(view, zoomed.instanceId);
  const liveCard = boardCtx?.card;
  const buildingsInZone = boardCtx?.zone ? zoneBuildingsOf(boardCtx.zone) : [];

  const hero = zoomed.isHero ? catalog.getHero(zoomed.cardId) : undefined;
  const card: CardData | undefined = hero ? undefined : catalog.getCard(zoomed.cardId);
  const handEntry =
    zoomed.instanceId && !zoomed.isHero
      ? view?.myHand.find((c) => c.instanceId === zoomed.instanceId)
      : undefined;
  const handVisual = handEntry ? resolveHandCardVisual(handEntry, card?.cost) : null;
  const cardName = hero?.name ?? card?.name ?? zoomed.cardId;
  const landType = card?.landType ?? 'rainbow';
  const landLabel = hero
    ? 'Герой'
    : card?.landType
      ? LAND_NAMES[card.landType] ?? card.landType
      : 'Нейтральная';
  const typeLabel = hero ? 'Герой' : card?.type ? TYPE_NAMES[card.type] ?? card.type : 'Карта';
  const damage = liveCard?.damage ?? zoomed.damage ?? 0;
  const shield = liveCard?.shield ?? zoomed.shield ?? 0;
  const burnTokens = liveCard?.burnTokens ?? zoomed.burnTokens ?? 0;
  const flipped = liveCard?.flipped ?? zoomed.flipped;
  const isMuted = liveCard?.muted ?? zoomed.muted ?? false;
  const absorbed: AbsorbedCardView[] = liveCard?.absorbed ?? zoomed.absorbed ?? [];
  const hasDamage = damage > 0;
  const hasShield = shield > 0;
  const hasBurn = burnTokens > 0;
  const baseAtk = card?.attack ?? 0;
  const baseDef = card?.defense ?? 0;
  const { effAtk, effDef, bonusAtk, bonusDef } = computeZoomStats(baseAtk, baseDef, liveCard, zoomed);
  const currentHp =
    card?.type === 'creature' && card.defense !== undefined
      ? Math.max(0, effDef - damage)
      : null;
  const imageSrc = hero?.image ?? card?.image;

  const inspectBoardCard = (c: CardView) => {
    setUi({ zoomedCard: buildZoomedBoardCard(c) });
  };

  const heroAbilities = hero
    ? [hero.ability, ...(hero.abilities ?? [])].filter((a): a is NonNullable<typeof a> => Boolean(a))
    : [];
  const normText = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim();
  const abilitiesCombined = card?.abilities?.map((a) => normText(a.text)).filter(Boolean).join(' ') ?? '';
  const showFallbackDescription =
    Boolean(card) &&
    (!card?.abilities?.length ||
      (Boolean(card?.description) && normText(card.description) !== abilitiesCombined));

  const handleClose = () => {
    setUi({ zoomedCard: null });
  };

  return (
    <CwDialog
      open={Boolean(zoomed)}
      onClose={handleClose}
      className="cw-dialog--card-zoom cw-felt-box"
      titleId="card-zoom-title"
      title={
        <span className="card-zoom-title-row">
          <IconSearch size={18} />
          <span>{cardName}</span>
        </span>
      }
    >

      <div className="card-zoom-layout">
        <div className="card-zoom-art-wrap">
          {imageSrc && !imgError ? (
            <img
              src={imageSrc}
              alt={cardName}
              className="card-zoom-art"
              onError={() => setImgError(true)}
            />
          ) : (
            <div className={`card-zoom-fallback land-${landType}`}>
              {!hero && <div className="fallback-cost"><IconBolt size={14} /> {card?.cost ?? 0}</div>}
              <div className="fallback-name">{cardName}</div>
              <div className="fallback-type">{typeLabel}</div>
            </div>
          )}
        </div>

        <div className="card-zoom-info">
          <div className="card-zoom-tags">
            <span className={`card-zoom-tag land-${landType}`}>{landLabel}</span>
            {!hero && <span className="card-zoom-tag type-tag">{typeLabel}</span>}
            {isMuted && <span className="card-zoom-tag is-muted-tag">Текст отключён</span>}
            {!hero && (
              handVisual &&
              handVisual.baseCost !== undefined &&
              handVisual.effectiveCost !== undefined &&
              handVisual.effectiveCost !== handVisual.baseCost ? (
                <span
                  className={`card-zoom-tag cost-tag cost-modified is-${handVisual.costBadgeKind ?? 'discount'}`}
                  title="Актуальная стоимость в руке"
                >
                  <IconBolt size={13} />{' '}
                  <del className="cost-base">{handVisual.baseCost}</del>{' '}
                  <span>{handVisual.effectiveCost}</span>
                </span>
              ) : (
                <span className="card-zoom-tag cost-tag"><IconBolt size={13} /> {card?.cost ?? 0}</span>
              )
            )}
          </div>

          {handVisual && (handVisual.reasons.length > 0 || (card?.rumble && handVisual.rumbleMinCost === null)) && (
            <div className="card-zoom-hand-effects">
              <div className="section-label">Эффекты в руке:</div>
              {handVisual.reasons.map((r, idx) => (
                <div key={idx} className={`card-zoom-hand-effect is-${r.kind}`}>
                  <span className="hand-effect-pill">{HAND_EFFECT_PALETTE[r.kind].title}</span>
                  <span className="hand-effect-text">{r.label}</span>
                </div>
              ))}
              {card?.rumble && !handVisual.reasons.some((r) => r.kind === 'rumble') && (
                <div className="card-zoom-hand-effect is-muted">
                  <span className="hand-effect-pill">Грохот</span>
                  <span className="hand-effect-text">
                    При замене своего готового существа стоимость снижается на его цену.
                  </span>
                </div>
              )}
            </div>
          )}

          {card?.type === 'creature' && (
            <div className="card-zoom-stats">
              <div className="card-zoom-stat-pill stat-atk" title="Атака">
                <span className="stat-icon"><IconSword size={14} /></span>
                <span className="stat-val">{effAtk}</span>
                {bonusAtk !== 0 && (
                  <span className="stat-dmg">({bonusAtk > 0 ? `+${bonusAtk}` : bonusAtk})</span>
                )}
                <span className="stat-lbl">АТК</span>
              </div>
              <div className="card-zoom-stat-pill stat-def" title="Защита">
                <span className="stat-icon"><IconShield size={14} /></span>
                <span className="stat-val">{effDef}</span>
                {bonusDef !== 0 && (
                  <span className="stat-dmg">({bonusDef > 0 ? `+${bonusDef}` : bonusDef})</span>
                )}
                <span className="stat-lbl">ЗАЩ</span>
              </div>
              {currentHp !== null && hasDamage && (
                <div className="card-zoom-stat-pill stat-hp" title="Текущее здоровье">
                  <span className="stat-icon"><IconHeart size={14} /></span>
                  <span className="stat-val">{currentHp}</span>
                  <span className="stat-dmg">(-{damage})</span>
                </div>
              )}
              {hasShield && (
                <div className="card-zoom-stat-pill stat-shield" title="Щит">
                  <span className="stat-icon"><IconSparkles size={14} /></span>
                  <span className="stat-val">+{shield}</span>
                  <span className="stat-lbl">Щит</span>
                </div>
              )}
              {hasBurn && (
                <div className="card-zoom-stat-pill stat-hp" title="Жетоны огня">
                  <span className="stat-val">🔥 {burnTokens}</span>
                  <span className="stat-lbl">Огонь</span>
                </div>
              )}
            </div>
          )}

          {heroAbilities.length > 0 && (
            <div className="card-zoom-abilities">
              <div className="section-label">Способности героя:</div>
              {heroAbilities.map((ab, idx) => (
                <div key={idx} className={`card-zoom-ability ${ab.kind}`}>
                  <span className="ability-badge">
                    {ab.kind === 'active' ? (
                      <><IconBolt size={13} /> Актив{ab.cost ? ` (${ab.cost} д.)` : ''}</>
                    ) : ab.kind === 'passive' ? (
                      <><IconSparkles size={13} /> Пассив</>
                    ) : (
                      <><IconTarget size={13} /> Триггер</>
                    )}
                  </span>
                  <span className="ability-desc">{ab.text || ''}</span>
                </div>
              ))}
            </div>
          )}

          {flipped !== undefined && (
            <div className="card-zoom-status">
              <span className="status-label">На поле:</span>
              <span className={`status-pill ${flipped ? 'is-flooped' : 'is-ready'}`}>
                {flipped ? <><IconRefresh size={13} /> Флюпнуто</> : <><IconBolt size={13} /> Готово к бою</>}
              </span>
            </div>
          )}

          {absorbed.length > 0 && (
            <div className="card-zoom-absorbed" role="region" aria-label="Поглощённые существа">
              <div className="section-label">Поглощено ({absorbed.length}):</div>
              <div className="card-zoom-stack-list">
                {absorbed.map((abs) => {
                  const absMeta = catalog.getCard(abs.cardId);
                  const absName = absMeta?.name ?? abs.cardId;
                  return (
                    <button
                      key={abs.instanceId}
                      type="button"
                      className="card-zoom-stack-item"
                      onClick={() =>
                        setUi({
                          zoomedCard: {
                            cardId: abs.cardId,
                            instanceId: abs.instanceId,
                            muted: true,
                          },
                        })
                      }
                      title={`Осмотреть поглощённое существо «${absName}»`}
                    >
                      {absMeta?.image && (
                        <img
                          src={absMeta.image}
                          alt=""
                          className="card-zoom-stack-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                      )}
                      <span className="card-zoom-stack-meta">
                        <span className="card-zoom-stack-name">{absName}</span>
                        <span className="card-zoom-stack-sub">
                          {absMeta?.attack ?? 0}/{absMeta?.defense ?? 0} · текст неактивен
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {buildingsInZone.length > 1 && (
            <div className="card-zoom-buildings-stack" role="region" aria-label="Строения в зоне">
              <div className="section-label">Строения в зоне ({buildingsInZone.length}):</div>
              <div className="card-zoom-stack-list">
                {buildingsInZone.map((b) => {
                  const bMeta = catalog.getCard(b.cardId);
                  const bName = bMeta?.name ?? b.cardId;
                  const isCurrent = b.instanceId === zoomed.instanceId;
                  return (
                    <button
                      key={b.instanceId}
                      type="button"
                      className={`card-zoom-stack-item ${isCurrent ? 'is-current' : ''}`}
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => inspectBoardCard(b)}
                      title={`Осмотреть строение «${bName}»`}
                    >
                      {bMeta?.image && (
                        <img
                          src={bMeta.image}
                          alt=""
                          className="card-zoom-stack-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                      )}
                      <span className="card-zoom-stack-meta">
                        <span className="card-zoom-stack-name">{bName}</span>
                        <span className="card-zoom-stack-sub">
                          {b.flipped ? 'Флюпнуто' : 'Готово'}
                          {isCurrent ? ' · текущее' : ''}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {card?.abilities && card.abilities.length > 0 && (
            <div className="card-zoom-abilities">
              <div className="section-label">Способности:</div>
              {card.abilities.map((ab, idx) => (
                <div key={idx} className={`card-zoom-ability ${ab.kind}`}>
                  <span className="ability-badge">
                    {ab.kind === 'active' ? (
                      <><IconBolt size={13} /> Флюп</>
                    ) : ab.kind === 'passive' ? (
                      <><IconSparkles size={13} /> Пассив</>
                    ) : (
                      <><IconTarget size={13} /> Триггер</>
                    )}
                  </span>
                  <span className="ability-desc">{ab.text || ''}</span>
                </div>
              ))}
            </div>
          )}

          {showFallbackDescription && (
            <div className="card-zoom-flavor cw-paper-box">
              <p className="flavor-text">{card?.description || 'Нет описания'}</p>
            </div>
          )}
        </div>
      </div>
    </CwDialog>
  );
}
