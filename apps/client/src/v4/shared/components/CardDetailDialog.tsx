import { catalog } from '@card-wars/content';
import { Heart, Shield, Star, Swords, Zap } from 'lucide-react';
import { CardImage } from '../media';
import { Button, Dialog } from '../ui';
import { useProfileStore } from '../../stores';

const LAND_NAMES_RU: Record<string, string> = {
  corn: 'Кукурузные поля',
  blue: 'Синие равнины',
  good: 'Добрые земли',
  ice: 'Ледяные земли',
  sand: 'Песчаные земли',
  swamp: 'Болотные земли',
  rainbow: 'Радужные земли',
  lava: 'Лавовые земли',
};

const TYPE_NAMES_RU: Record<string, string> = {
  creature: 'Существо',
  building: 'Строение',
  spell: 'Заклинание',
  companion: 'Парная',
};

export interface CardDetailTarget {
  cardId: string;
  isHero?: boolean;
  damage?: number;
  shield?: number;
  burnTokens?: number;
  effAttack?: number;
  effDefense?: number;
  muted?: boolean;
}

export interface CardDetailDialogProps {
  target: CardDetailTarget | null;
  onClose: () => void;
}

export function CardDetailDialog({ target, onClose }: CardDetailDialogProps) {
  const favorites = useProfileStore((s) => s.profile.favorites);
  const toggleFavorite = useProfileStore((s) => s.toggleFavorite);
  const stats = useProfileStore((s) => s.stats);

  if (!target) return null;

  const hero = target.isHero ? catalog.getHero(target.cardId) : undefined;
  const card = target.isHero ? undefined : catalog.getCard(target.cardId);
  const name = hero?.name ?? card?.name ?? target.cardId;
  const imageSrc = hero?.image ?? card?.image;
  const isFav = !target.isHero && Boolean(favorites[target.cardId]?.value);

  const playCount = target.isHero
    ? (stats.heroRanking.find((h) => h.heroId === target.cardId)?.played ?? 0)
    : (stats.cardRanking.find((c) => c.cardId === target.cardId)?.plays ?? 0);

  const heroAbilities = hero
    ? [hero.ability, ...(hero.abilities ?? [])].filter((a): a is NonNullable<typeof a> => Boolean(a))
    : [];

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={name}
      className={target.isHero ? 'w-[min(94vw,940px)]' : 'w-[min(94vw,880px)]'}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs font-bold text-cw-text-muted cw-tabular">
            {target.isHero ? `Матчей с героем: ${playCount}` : `Сыграно раз: ${playCount}`}
          </span>
          <div className="flex items-center gap-2">
            {!target.isHero && (
              <Button
                variant={isFav ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => toggleFavorite(target.cardId)}
              >
                <Star className={isFav ? 'h-4 w-4 fill-current' : 'h-4 w-4'} aria-hidden="true" />
                {isFav ? 'В избранном' : 'В избранное'}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={onClose}>
              Закрыть
            </Button>
          </div>
        </div>
      }
    >
      <div
        className={
          target.isHero
            ? 'grid grid-cols-1 sm:grid-cols-[minmax(140px,200px)_minmax(0,1fr)] lg:grid-cols-[380px_minmax(0,1fr)] gap-4 lg:gap-6 items-start'
            : 'grid grid-cols-1 sm:grid-cols-[minmax(140px,200px)_minmax(0,1fr)] lg:grid-cols-[340px_minmax(0,1fr)] gap-4 lg:gap-6 items-start'
        }
      >
        <div
          className={
            target.isHero
              ? 'mx-auto w-full max-w-[200px] lg:max-w-[380px] rounded-xl overflow-hidden border border-cw-border-strong shadow-cw-card bg-cw-surface-input'
              : 'mx-auto w-full max-w-[200px] lg:max-w-[340px] rounded-xl overflow-hidden border border-cw-border-strong shadow-cw-card bg-cw-surface-input'
          }
        >
          <CardImage
            src={imageSrc}
            alt={name}
            quality="full"
            priority
            className={
              target.isHero
                ? 'w-full aspect-[1019/1365] max-h-[58dvh] lg:max-h-none'
                : 'w-full aspect-[63/89] max-h-[58dvh] lg:max-h-none'
            }
            imgClassName="object-contain"
            fallback={
              <div className="p-4 text-center text-sm font-bold text-cw-text-muted">{name}</div>
            }
          />
        </div>

        <div className="flex flex-col gap-3 min-w-0">
          <div className="flex flex-wrap gap-2">
            <span className="rounded-sm border border-cw-border bg-cw-secondary px-2.5 py-1 text-xs font-bold text-cw-text">
              {hero ? 'Герой' : card?.type ? TYPE_NAMES_RU[card.type] ?? card.type : 'Карта'}
            </span>
            {card?.landType && (
              <span className="rounded-sm border border-cw-border bg-cw-surface-input px-2.5 py-1 text-xs font-bold text-cw-text-secondary">
                {LAND_NAMES_RU[card.landType] ?? card.landType}
              </span>
            )}
            {card && (
              <span className="inline-flex items-center gap-1 rounded-sm border border-cw-border bg-cw-surface-input px-2.5 py-1 text-xs font-bold text-cw-text cw-tabular">
                <Zap className="h-3.5 w-3.5 text-cw-warning" aria-hidden="true" />
                {card.cost} ОД
              </span>
            )}
          </div>

          {card?.type === 'creature' && (
            <div className="flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-sm bg-cw-surface-input px-3 py-1.5 text-sm font-bold text-cw-text cw-tabular">
                <Swords className="h-4 w-4 text-cw-primary" aria-hidden="true" />
                АТК {target.effAttack ?? card.attack ?? 0}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-sm bg-cw-surface-input px-3 py-1.5 text-sm font-bold text-cw-text cw-tabular">
                <Shield className="h-4 w-4 text-cw-success" aria-hidden="true" />
                ЗАЩ {target.effDefense ?? card.defense ?? 0}
              </span>
              {target.damage !== undefined && target.damage > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-sm bg-cw-surface-input px-3 py-1.5 text-sm font-bold text-cw-danger cw-tabular">
                  <Heart className="h-4 w-4" aria-hidden="true" />
                  Урон {target.damage}
                </span>
              )}
            </div>
          )}

          {heroAbilities.length > 0 && (
            <div className="flex flex-col gap-2">
              {heroAbilities.map((ab, idx) => (
                <div
                  key={idx}
                  className="rounded-md bg-cw-surface-input px-3 py-2.5 text-sm leading-relaxed text-cw-text-secondary"
                >
                  <div className="text-xs font-bold text-cw-text mb-1">
                    {ab.kind === 'active' ? 'Активная способность' : 'Способность'}
                    {ab.cost ? ` (${ab.cost} ОД)` : ''}
                  </div>
                  <p className="m-0">{ab.text}</p>
                </div>
              ))}
            </div>
          )}

          {card?.abilities && card.abilities.length > 0 ? (
            <div className="flex flex-col gap-2">
              {card.abilities.map((ab, idx) => (
                <div
                  key={idx}
                  className="rounded-md bg-cw-surface-input px-3 py-2.5 text-sm leading-relaxed text-cw-text-secondary"
                >
                  <div className="text-xs font-bold text-cw-text mb-1">
                    {ab.kind === 'active'
                      ? (ab.noFlip || ab.maxUsesPerTurn !== undefined ? 'Активная' : 'Флюп')
                      : ab.kind === 'passive'
                        ? 'Пассивная'
                        : 'Триггер'}
                  </div>
                  <p className="m-0">{ab.text}</p>
                </div>
              ))}
            </div>
          ) : card?.description ? (
            <p className="rounded-md bg-cw-surface-input px-3 py-2.5 text-sm leading-relaxed text-cw-text-secondary m-0">
              {card.description}
            </p>
          ) : null}

          {target.muted && (
            <p className="text-xs font-bold text-cw-warning m-0">
              Способности этой карты сейчас подавлены.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
