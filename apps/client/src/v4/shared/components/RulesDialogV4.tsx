import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { soundEngine } from '../../../sound/SoundEngine';
import { Button, Dialog, cn } from '../ui';

export type RulesChapterId = 'basics' | 'turn' | 'combat' | 'sets' | 'gestures' | 'offline';

export interface RulesDialogV4Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: RulesChapterId;
  onStartTutorial?: () => void;
}

interface RulePage {
  chapter: RulesChapterId;
  chapterLabel: string;
  title: string;
  content: ReactNode;
}

const CHAPTER_BOOKMARKS: Array<{ id: RulesChapterId; label: string; firstPage: number }> = [
  { id: 'basics', label: 'Основы', firstPage: 0 },
  { id: 'turn', label: 'Ход', firstPage: 2 },
  { id: 'combat', label: 'Бой', firstPage: 4 },
  { id: 'sets', label: 'Наборы', firstPage: 5 },
  { id: 'gestures', label: 'Управление', firstPage: 6 },
  { id: 'offline', label: 'Офлайн', firstPage: 7 },
];

const RULE_PAGES: RulePage[] = [
  {
    chapter: 'basics',
    chapterLabel: 'Основы',
    title: 'Цель и подготовка',
    content: (
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
        <p className="m-0">
          У каждого игрока есть <strong className="text-cw-text">25 жизней</strong>,{' '}
          <strong className="text-cw-text">4 земли</strong> напротив земель соперника и колода минимум из 40 карт. Побеждает тот, кто первым опустит жизни остальных до нуля.
        </p>

        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-3 flex flex-col gap-1.5">
          <div className="text-xs font-bold text-cw-text">Перед первым ходом</div>
          <ol className="m-0 pl-5 flex flex-col gap-1 text-[13px]">
            <li>Берёте колоду (от 40 карт, не больше 3 копий одной карты) и 4 свои земли.</li>
            <li>Тянете 5 стартовых карт в руку.</li>
            <li>Если рука не нравится — можно один раз пересдать её кнопкой в боковой панели.</li>
          </ol>
        </div>

        <p className="m-0 text-xs text-cw-text-muted">
          Выбор на старте не перекрывает стол: стартовая рука сразу лежит внизу, а справа ждут кнопки «Начать битву» и «Пересдать руку».
        </p>
      </div>
    ),
  },
  {
    chapter: 'basics',
    chapterLabel: 'Основы',
    title: 'Земли и розыгрыш карт',
    content: (
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-3 flex flex-col gap-1.5">
          <div className="text-xs font-bold text-cw-text">Как понять, можно ли сыграть карту?</div>
          <p className="m-0 text-[13px]">
            Посмотри на <strong className="text-cw-text">цену карты</strong> (сколько действий она тратит) и её{' '}
            <strong className="text-cw-text">цвет земли</strong>. На твоей стороне должно лежать минимум столько же открытых земель такого же цвета, сколько стоит карта.
          </p>
          <p className="m-0 text-xs text-cw-text-muted">
            Пример: кукурузную карту за <strong className="text-cw-text">2</strong> можно сыграть, только если у тебя есть минимум{' '}
            <strong className="text-cw-text">2 открытые кукурузные земли</strong>. А за цену{' '}
            <strong className="text-cw-text">1</strong> хватит одной — и с одной кукурузной земли можно даже сыграть две разные карты по 1 в один ход!
          </p>
        </div>

        <p className="m-0 text-[13px]">
          <strong className="text-cw-text">Радужные карты</strong> (и все карты за <strong className="text-cw-text">0</strong>) работают с любыми землями — даже если все твои земли перевёрнуты рубашкой вверх.
        </p>
        <p className="m-0 text-xs text-cw-text-muted">
          На каждую землю ставится <strong className="text-cw-text">1 существо</strong> (у линии боя) и{' '}
          <strong className="text-cw-text">строения</strong> (позади него). Заклинания срабатывают сразу и уходят в сброс.
        </p>
      </div>
    ),
  },
  {
    chapter: 'turn',
    chapterLabel: 'Ход',
    title: 'Порядок хода',
    content: (
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-3 flex flex-col gap-1.5">
          <div className="text-xs font-bold text-cw-text">Каждый ваш ход</div>
          <ol className="m-0 pl-5 flex flex-col gap-1.5 text-[13px]">
            <li><strong className="text-cw-text">Всё просыпается:</strong> ваши повёрнутые карты снова становятся ровными и готовыми.</li>
            <li><strong className="text-cw-text">Добор:</strong> вы автоматически берёте 1 карту из колоды (даже в самый первый ход).</li>
            <li>
              <strong className="text-cw-text">Ваши 2 действия</strong> — в любом порядке:
              <ul className="m-0 pl-5 pt-1 flex flex-col gap-0.5 text-xs">
                <li>Разыграть существо, строение или заклинание с руки.</li>
                <li><strong className="text-cw-text">Флюпнуть</strong> карту (бесплатно по действиям, доступно сразу в ход выхода).</li>
                <li>Взять ещё 1 карту из колоды за 1 действие.</li>
              </ul>
            </li>
            <li><strong className="text-cw-text">Фаза боя:</strong> все не флюпнутые существа идут в атаку.</li>
            <li><strong className="text-cw-text">Конец хода:</strong> оставшиеся действия сгорают.</li>
          </ol>
        </div>
      </div>
    ),
  },
  {
    chapter: 'turn',
    chapterLabel: 'Ход',
    title: 'Особые правила хода',
    content: (
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-cw-text-secondary">
        <ul className="m-0 pl-5 flex flex-col gap-2.5 text-[13px]">
          <li>
            <strong className="text-cw-text">Первый ход игры:</strong> игрок, который ходит самым первым, в свой первый ход{' '}
            <strong className="text-cw-text">не флюпает и не нападает</strong>.
          </li>
          <li>
            <strong className="text-cw-text">Замена существа:</strong> можно сыграть новое существо поверх своего ровного существа (старое уходит в сброс, урон с него пропадает). Если существо уже флюпнуто — заменить его нельзя.
          </li>
          <li>
            <strong className="text-cw-text">Размер руки и колода:</strong> ограничений на размер руки нет, а пустая колода не ведёт к проигрышу — просто нельзя взять карту добора.
          </li>
        </ul>
      </div>
    ),
  },
  {
    chapter: 'combat',
    chapterLabel: 'Бой',
    title: 'Бой и значки',
    content: (
      <ul className="m-0 pl-5 flex flex-col gap-2.5 text-[13px] leading-relaxed text-cw-text-secondary">
        <li>
          <strong className="text-cw-text">Кто кого бьёт:</strong> существо всегда бьёт ровно напротив себя. Если там стоит враг — оба одновременно бьют друг друга. Если пусто — урон идёт прямо в жизни соперника.
        </li>
        <li>
          <strong className="text-cw-text">Флюп или удар:</strong> если существо флюпнуто в свой ход, оно не атакует, но при нападении на него всё равно отвечает ударом.
        </li>
        <li>
          <strong className="text-cw-text">Значок «&gt;&gt;&gt;»:</strong> всё до стрелки — цена (что нужно сделать или сбросить), всё после — награда (какой эффект сработает).
        </li>
        <li>
          <strong className="text-cw-text">«Соседнее»:</strong> это карты слева и справа <em>только на твоей стороне</em>. Существо и строение на одной земле соседними не считаются.
        </li>
        <li>
          <strong className="text-cw-text">Гибель карты:</strong> уничтоженное существо или строение всегда идёт в сброс своего настоящего владельца.
        </li>
      </ul>
    ),
  },
  {
    chapter: 'sets',
    chapterLabel: 'Наборы',
    title: 'Особенности наборов',
    content: (
      <div className="flex flex-col gap-2 text-xs leading-relaxed text-cw-text-secondary">
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-2.5">
          <div className="font-bold text-cw-text">Финн против Джейка (база)</div>
          <p className="m-0 mt-0.5">Основа игры: кукурузные поля и синие равнины, флюп vs атака, соседство и замена существ.</p>
        </div>
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-2.5">
          <div className="font-bold text-cw-text">Снежный король против Марселин</div>
          <p className="m-0 mt-0.5">
            <strong className="text-cw-text">Жетоны мороза:</strong> максимум 1 на земле. На замороженную землю нельзя играть/заменять существ; сброс 1 карты с руки снимает 1 жетон.
          </p>
        </div>
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-2.5">
          <div className="font-bold text-cw-text">Лимонохват против Гантера</div>
          <p className="m-0 mt-0.5">
            <strong className="text-cw-text">Перевёрнутые земли:</strong> не дают цвета для розыгрыша карт, но жетон мороза на них остаётся.
          </p>
        </div>
        <div className="rounded-lg border border-cw-border bg-cw-surface-input/80 p-2.5">
          <div className="font-bold text-cw-text">Бубыльгум против Пупырки</div>
          <p className="m-0 mt-0.5">
            Бонусы привязаны к значку типа на карте, а не к земле. Без земли цвет не считается для карт за 2, но их можно сбрасывать для эффектов.
          </p>
        </div>
      </div>
    ),
  },
  {
    chapter: 'gestures',
    chapterLabel: 'Управление',
    title: 'Управление на столе',
    content: (
      <ul className="m-0 pl-5 flex flex-col gap-2 text-[13px] leading-relaxed text-cw-text-secondary">
        <li>
          <strong className="text-cw-text">Рука в стиле UNO:</strong> тяните карту вверх, чтобы сыграть на линию; потянули вниз — она вернётся в руку.
        </li>
        <li>
          <strong className="text-cw-text">Порядок карт в руке:</strong> перетаскивайте карту влево или вправо прямо в руке, чтобы переставить её на нужное место.
        </li>
        <li>
          <strong className="text-cw-text">Крупный осмотр:</strong> короткий тап или ПКМ по любой карте (и герою в редакторе) открывает крупный скан.
        </li>
        <li>
          <strong className="text-cw-text">Флюп:</strong> горизонтальный смах по своей готовой карте на столе.
        </li>
        <li>
          <strong className="text-cw-text">Сброс и выборы:</strong> перетаскивайте карту к сбросу; цели, Да/Нет, Лечение/Урон и жетоны выбираются прямо в 3D-сцене.
        </li>
      </ul>
    ),
  },
  {
    chapter: 'offline',
    chapterLabel: 'Офлайн',
    title: 'Профиль, связь и офлайн',
    content: (
      <ul className="m-0 pl-5 flex flex-col gap-2.5 text-[13px] leading-relaxed text-cw-text-secondary">
        <li>
          Колоды, сундуки, избранные карты, ник и статистика хранятся локально в браузере (IndexedDB).
        </li>
        <li>
          Когда нет сети, кнопка «Создать битву (офлайн)» запускает локальное лобби с ботами прямо в Web Worker.
        </li>
        <li>
          В разделе «Профиль» можно связать ПК и телефон по QR-коду или 6-значному коду без регистрации — изменения и удаления колод синхронизируются в реальном времени между устройствами и вкладками.
        </li>
        <li>
          Оформление («Стили») сохраняется отдельно на каждом устройстве.
        </li>
      </ul>
    ),
  },
];

function useIsSpread(): boolean {
  const [isSpread, setIsSpread] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsSpread(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isSpread;
}

function BookPageSheet({
  page,
  pageNumber,
  side,
}: {
  page: RulePage | undefined;
  pageNumber: number;
  side: 'left' | 'right' | 'single';
}) {
  const gutterShadow =
    side === 'left'
      ? 'inset -18px 0 24px -20px rgba(0, 0, 0, 0.48)'
      : side === 'right'
        ? 'inset 18px 0 24px -20px rgba(0, 0, 0, 0.48)'
        : 'none';

  return (
    <article
      className={cn(
        'relative flex min-h-[210px] md:min-h-[230px] lg:min-h-[360px] flex-col justify-between bg-cw-surface-container px-3.5 py-3 lg:px-5 lg:py-4',
        side === 'left' && 'rounded-l-lg border-r border-cw-border/50',
        side === 'right' && 'rounded-r-lg',
        side === 'single' && 'rounded-lg',
      )}
      style={{ boxShadow: gutterShadow }}
    >
      {page ? (
        <>
          <div className="flex flex-col gap-3 min-h-0">
            <header className="flex items-center justify-between gap-2 border-b border-cw-border pb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cw-primary">
                {page.chapterLabel}
              </span>
              <span className="text-[11px] font-semibold text-cw-text-muted">Карточные Войны</span>
            </header>
            <h3 className="m-0 font-display text-lg font-bold leading-tight text-cw-text">
              {page.title}
            </h3>
            <div className="flex-1 min-h-0">{page.content}</div>
          </div>

          <footer className="pt-3 text-center text-[11px] font-bold text-cw-text-muted cw-tabular">
            — {pageNumber} —
          </footer>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center text-xs font-semibold text-cw-text-muted">
          Конец книги
        </div>
      )}
    </article>
  );
}

export function RulesDialogV4({
  open,
  onOpenChange,
  defaultTab = 'basics',
  onStartTutorial,
}: RulesDialogV4Props) {
  const isSpread = useIsSpread();
  const [pageIdx, setPageIdx] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const swipeStartX = useRef<number | null>(null);

  const step = isSpread ? 2 : 1;
  const clampIndex = useCallback(
    (raw: number) => {
      const maxStart = isSpread
        ? Math.max(0, RULE_PAGES.length - (RULE_PAGES.length % 2 === 0 ? 2 : 1))
        : RULE_PAGES.length - 1;
      const clamped = Math.max(0, Math.min(maxStart, raw));
      return isSpread ? clamped - (clamped % 2) : clamped;
    },
    [isSpread],
  );

  // Align to the requested chapter whenever the rulebook opens.
  useEffect(() => {
    if (!open) return;
    const chapter = CHAPTER_BOOKMARKS.find((c) => c.id === defaultTab) ?? CHAPTER_BOOKMARKS[0]!;
    setDirection(1);
    setPageIdx(clampIndex(chapter.firstPage));
  }, [open, defaultTab, clampIndex]);

  // Keep spread index even when resizing across desktop/mobile breakpoint.
  useEffect(() => {
    setPageIdx((prev) => clampIndex(prev));
  }, [clampIndex]);

  const canPrev = pageIdx > 0;
  const canNext = pageIdx + step < RULE_PAGES.length;

  const turnTo = useCallback(
    (target: number) => {
      const next = clampIndex(target);
      setPageIdx((prev) => {
        if (next === prev) return prev;
        setDirection(next > prev ? 1 : -1);
        soundEngine.playCardDraw();
        return next;
      });
    },
    [clampIndex],
  );

  // Keyboard arrow navigation while the book is open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        turnTo(pageIdx - step);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        turnTo(pageIdx + step);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pageIdx, step, turnTo]);

  const leftPage = RULE_PAGES[pageIdx];
  const rightPage = isSpread ? RULE_PAGES[pageIdx + 1] : undefined;
  const activeChapters = new Set<RulesChapterId>(
    [leftPage?.chapter, rightPage?.chapter].filter((c): c is RulesChapterId => Boolean(c)),
  );

  const pageLabel = isSpread
    ? `Стр. ${pageIdx + 1}–${Math.min(pageIdx + 2, RULE_PAGES.length)} из ${RULE_PAGES.length}`
    : `Стр. ${pageIdx + 1} из ${RULE_PAGES.length}`;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    swipeStartX.current = e.clientX;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (swipeStartX.current === null) return;
    const dx = e.clientX - swipeStartX.current;
    swipeStartX.current = null;
    if (Math.abs(dx) < 45) return;
    if (dx < 0 && canNext) turnTo(pageIdx + step);
    else if (dx > 0 && canPrev) turnTo(pageIdx - step);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        <span className="inline-flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-cw-primary" aria-hidden="true" />
          Книга правил
        </span>
      }
      className="w-[min(96vw,920px)]"
      bodyClassName="pr-0"
      footer={
        <div className="flex w-full items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!canPrev}
              onClick={() => turnTo(pageIdx - step)}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              Назад
            </Button>
            <span className="min-w-[108px] text-center text-xs font-bold text-cw-text-secondary cw-tabular">
              {pageLabel}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={!canNext}
              onClick={() => turnTo(pageIdx + step)}
            >
              Вперёд
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {onStartTutorial && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onStartTutorial();
                }}
              >
                Обучение (1 ход)
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Закрыть
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Chapter bookmark tabs */}
        <nav aria-label="Главы правил" className="flex flex-wrap items-center gap-1.5">
          {CHAPTER_BOOKMARKS.map((bm) => {
            const active = activeChapters.has(bm.id);
            return (
              <button
                key={bm.id}
                type="button"
                onClick={() => turnTo(bm.firstPage)}
                className={cn(
                  'rounded-t-md rounded-b-sm border px-2.5 py-1 text-xs font-bold cursor-pointer transition-colors',
                  active
                    ? 'border-cw-primary bg-cw-primary text-cw-on-primary'
                    : 'border-cw-border bg-cw-surface-input text-cw-text-secondary hover:bg-cw-secondary hover:text-cw-text',
                )}
              >
                {bm.label}
              </button>
            );
          })}
        </nav>

        {/* Book cover frame with layered page stack underneath */}
        <div
          className="relative rounded-xl border-2 border-cw-border-strong bg-cw-surface-input p-2 sm:p-2.5 shadow-cw-panel touch-pan-y"
          style={{ perspective: '1400px' }}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
        >
          {/* Decorative stacked page edges */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-4 -bottom-1.5 h-2 rounded-b-md border-x border-b border-cw-border bg-cw-surface-elevated/80"
          />

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={`${isSpread ? 'spread' : 'single'}-${pageIdx}`}
              initial={{ opacity: 0, x: direction * 22, rotateY: direction * 8 }}
              animate={{ opacity: 1, x: 0, rotateY: 0 }}
              exit={{ opacity: 0, x: direction * -22, rotateY: direction * -8 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
              className={cn(
                'relative overflow-hidden rounded-lg border border-cw-border',
                isSpread ? 'grid grid-cols-2' : 'block',
              )}
              style={{ transformStyle: 'preserve-3d' }}
            >
              {isSpread ? (
                <>
                  <BookPageSheet page={leftPage} pageNumber={pageIdx + 1} side="left" />
                  <BookPageSheet page={rightPage} pageNumber={pageIdx + 2} side="right" />
                  {/* Subtle center spine crease */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 bg-black/35"
                  />
                </>
              ) : (
                <BookPageSheet page={leftPage} pageNumber={pageIdx + 1} side="single" />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Dialog>
  );
}
