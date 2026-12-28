import { motion } from 'motion/react';
import { CardImage } from '../../shared/media';
import { Button } from '../../shared/ui';
import type { CardDetailTarget } from '../../shared/components';
import type { MenuSnakeSelection } from './snakeSelector';

interface SnakeSlotStyle {
  left: string;
  top: string;
  rotate: number;
  zIndex: number;
}

const DESKTOP_SNAKE_SLOTS: SnakeSlotStyle[] = [
  { left: '4%', top: '34%', rotate: -10, zIndex: 2 },
  { left: '16%', top: '18%', rotate: -3, zIndex: 3 },
  { left: '29%', top: '26%', rotate: 6, zIndex: 4 },
  { left: '42%', top: '44%', rotate: -4, zIndex: 5 },
  { left: '55%', top: '54%', rotate: 5, zIndex: 4 },
  { left: '68%', top: '38%', rotate: -6, zIndex: 3 },
  { left: '79%', top: '20%', rotate: 8, zIndex: 2 },
];

export interface CardSnakeShowcaseProps {
  selection: MenuSnakeSelection;
  activeDeckName: string;
  activeDeckCount: number;
  onChangeDeck: () => void;
  onInspect: (target: CardDetailTarget) => void;
}

/**
 * Open, unboxed tabletop card snake showcasing the player's most-used hero and cards
 * (falling back cleanly to the active deck until games are recorded).
 */
export function CardSnakeShowcase({
  selection,
  activeDeckName,
  activeDeckCount,
  onChangeDeck,
  onInspect,
}: CardSnakeShowcaseProps) {
  const { hero, heroPlays, cards, isFromStats } = selection;

  return (
    <section
      aria-label="Любимые карты и активная колода"
      className="relative flex min-w-0 flex-col justify-between gap-2 h-full min-h-0 overflow-hidden"
    >
      {/* Hero anchor bar cleanly sitting directly on the open tabletop */}
      <div className="flex items-center gap-2.5 sm:gap-3 lg:gap-4 shrink-0 z-10 min-w-0">
        <button
          type="button"
          onClick={() => onInspect({ cardId: hero.id, isHero: true })}
          className="group shrink-0 rounded-xl overflow-hidden border border-cw-border-strong bg-cw-surface-container shadow-cw-card cursor-pointer transition-transform duration-150 hover:-translate-y-0.5 active:translate-y-px"
          title={`Осмотреть героя ${hero.name}`}
        >
          <CardImage
            src={hero.image}
            alt={hero.name}
            quality="thumb"
            priority
            className="w-12 sm:w-14 lg:w-20 aspect-[1019/1365]"
          />
        </button>

        <div className="flex flex-col gap-0.5 lg:gap-1 min-w-0">
          <span className="font-display text-base sm:text-lg lg:text-2xl font-bold text-cw-text truncate">
            {hero.name}
          </span>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] sm:text-xs lg:text-sm font-semibold text-cw-text-secondary cw-tabular min-w-0">
            <span className="truncate max-w-[160px] sm:max-w-[220px]">{activeDeckName}</span>
            <span className="text-cw-text-muted shrink-0">{activeDeckCount} карт</span>
            {isFromStats && heroPlays > 0 && (
              <span className="cw-short-hide text-cw-text-muted shrink-0">Игр героем: {heroPlays}</span>
            )}
          </div>
          <div className="mt-0.5 lg:mt-1">
            <Button variant="secondary" size="sm" onClick={onChangeDeck}>
              Сменить колоду
            </Button>
          </div>
        </div>
      </div>

      {/* Desktop winding S-curve card snake directly on open tabletop */}
      <div className="cw-snake-desktop relative flex-1 min-h-0 w-full mt-2">
        {cards.slice(0, DESKTOP_SNAKE_SLOTS.length).map((item, idx) => {
          const slot = DESKTOP_SNAKE_SLOTS[idx]!;
          return (
            <motion.button
              key={item.card.id}
              type="button"
              initial={{ opacity: 0, y: 18, rotate: slot.rotate }}
              animate={{ opacity: 1, y: 0, rotate: slot.rotate }}
              whileHover={{ y: -12, scale: 1.07, rotate: 0, zIndex: 20 }}
              transition={{ duration: 0.22, ease: 'easeOut', delay: idx * 0.03 }}
              onClick={() => onInspect({ cardId: item.card.id })}
              aria-label={
                item.plays > 0
                  ? `${item.card.name} (сыграно: ${item.plays})`
                  : item.card.name
              }
              title={
                item.plays > 0
                  ? `${item.card.name} (сыграно: ${item.plays})`
                  : item.card.name
              }
              style={{
                left: slot.left,
                top: slot.top,
                zIndex: slot.zIndex,
              }}
              className="absolute w-[clamp(112px,11.5vw,156px)] aspect-[63/89] rounded-xl overflow-hidden border border-cw-card-rim/35 bg-cw-surface-input shadow-cw-card cursor-pointer focus-visible:z-30"
            >
              <CardImage
                src={item.card.image}
                alt={item.card.name}
                quality="thumb"
                priority={idx < 3}
                className="h-full w-full"
              />
              {item.plays > 0 && (
                <span className="absolute bottom-1.5 right-1.5 rounded-sm bg-cw-surface/90 px-1.5 py-0.5 text-[11px] font-bold text-cw-text cw-tabular">
                  {item.plays}
                </span>
              )}
            </motion.button>
          );
        })}
      </div>

      {/* Mobile & compact landscape horizontal ribbon of 5 cards */}
      <div className="cw-snake-ribbon items-center justify-center overflow-hidden py-2 min-h-0 flex-1">
        {cards.slice(0, 5).map((item, idx) => {
          const offset = idx - 2;
          const tilt = offset * 4;
          const drop = Math.abs(offset) * 4;
          return (
            <button
              key={item.card.id}
              type="button"
              onClick={() => onInspect({ cardId: item.card.id })}
              aria-label={item.card.name}
              style={{
                transform: `translateY(${drop}px) rotate(${tilt}deg)`,
                zIndex: 10 - Math.abs(offset),
              }}
              className="cw-snake-card relative shrink-0 aspect-[63/89] rounded-lg overflow-hidden border border-cw-card-rim/35 bg-cw-surface-input shadow-cw-card cursor-pointer transition-transform duration-150 active:-translate-y-2"
            >
              <CardImage
                src={item.card.image}
                alt={item.card.name}
                quality="thumb"
                priority={idx < 3}
                className="h-full w-full"
              />
            </button>
          );
        })}
      </div>
    </section>
  );
}
