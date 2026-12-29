import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, GraduationCap, X } from 'lucide-react';
import type { PlayerView } from '@card-wars/protocol';
import { Button } from '../../shared/ui';
import { useConnectionStore } from '../../stores';

interface TutorialStepSpec {
  title: string;
  body: string;
  skipLabel?: string;
}

const STEPS: TutorialStepSpec[] = [
  {
    title: 'Шаг 1/4 · Бесплатная карта',
    body: 'Нажмите на подсвеченную колоду справа на столе (или кнопку «Добор (0 ОД)»), чтобы взять стартовую карту хода.',
  },
  {
    title: 'Шаг 2/4 · Сыграйте карту',
    body: 'Потяните карту из руки вверх и отпустите над подходящей землёй (заклинание — в центр стола).',
  },
  {
    title: 'Шаг 3/4 · Флюп существа',
    body: 'Зажмите существо со способностью «Флюп» и проведите влево или вправо, либо нажмите «Далее», чтобы перейти к бою.',
    skipLabel: 'Далее',
  },
  {
    title: 'Шаг 4/4 · В бой!',
    body: 'Нажмите «В бой» (или клавишу Space). Неперевёрнутые существа атакуют врага напротив или прямо героя соперника!',
  },
  {
    title: 'Обучение пройдено!',
    body: 'Вы освоили базовый ход Card Wars. Можно продолжать партию против бота-новичка или выйти в меню.',
  },
];

export interface TutorialCoachOverlayProps {
  view: PlayerView;
  onDismiss: () => void;
}

/**
 * Non-blocking 1-turn interactive coach overlay mounted in tutorial mode.
 * Advances automatically as real domain events arrive from the engine.
 */
export function TutorialCoachOverlay({ view, onDismiss }: TutorialCoachOverlayProps) {
  const eventsLog = useConnectionStore((s) => s.eventsLog);
  const lastEventsSeq = useConnectionStore((s) => s.lastEventsSeq);
  const seenSeqRef = useRef<number>(lastEventsSeq);
  const [step, setStep] = useState(0);

  const me = view.players[view.me];

  // Auto-advance from match state transitions (free draw claimed / combat started / round 2)
  useEffect(() => {
    if (step === 0 && me && (me.freeDrawsRemaining ?? 0) === 0) {
      setStep(1);
    } else if (step < 4 && (view.phase === 'combat' || view.round >= 2)) {
      setStep(4);
    }
  }, [me, step, view.phase, view.round]);

  // Auto-advance from live game events
  useEffect(() => {
    const delta = lastEventsSeq - seenSeqRef.current;
    if (delta <= 0) return;
    seenSeqRef.current = lastEventsSeq;

    const fresh = eventsLog.slice(Math.max(0, eventsLog.length - delta));
    for (const ev of fresh) {
      if (ev.type === 'card_drawn' && ev.player === view.me) {
        setStep((prev) => (prev === 0 ? 1 : prev));
      } else if (
        (ev.type === 'card_played' || ev.type === 'spell_cast' || ev.type === 'companion_played') &&
        ev.player === view.me
      ) {
        setStep((prev) => (prev <= 1 ? 2 : prev));
      } else if (ev.type === 'floop_used' && ev.player === view.me) {
        setStep((prev) => (prev <= 2 ? 3 : prev));
      } else if (ev.type === 'phase_changed' && ev.phase === 'combat') {
        setStep(4);
      }
    }
  }, [eventsLog, lastEventsSeq, view.me]);

  const current = STEPS[step] ?? STEPS[4]!;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto absolute left-3 bottom-[176px] sm:bottom-[184px] z-30 w-[min(320px,calc(100%-24px))] rounded-xl border border-cw-primary/60 bg-cw-surface-container/96 p-3 text-cw-text shadow-cw-panel backdrop-blur-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-cw-primary">
          {step === 4 ? (
            <Check className="h-4 w-4 text-cw-success" aria-hidden="true" />
          ) : (
            <GraduationCap className="h-4 w-4" aria-hidden="true" />
          )}
          {current.title}
        </div>
        <button
          type="button"
          aria-label="Закрыть обучение"
          onClick={onDismiss}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-cw-text-muted hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <p className="mt-1.5 mb-2.5 text-xs leading-relaxed text-cw-text-secondary">
        {current.body}
      </p>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1" aria-hidden="true">
          {[0, 1, 2, 3].map((dot) => (
            <span
              key={dot}
              className={`h-1.5 rounded-full transition-all ${
                dot < step
                  ? 'w-3 bg-cw-success'
                  : dot === step
                    ? 'w-5 bg-cw-primary'
                    : 'w-1.5 bg-cw-border-strong'
              }`}
            />
          ))}
        </div>

        {step === 4 ? (
          <Button variant="primary" size="sm" className="h-7 px-3 text-xs" onClick={onDismiss}>
            Понятно
          </Button>
        ) : current.skipLabel ? (
          <Button
            variant="secondary"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => setStep((s) => Math.min(4, s + 1))}
          >
            {current.skipLabel}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(4, s + 1))}
            className="text-[11px] font-bold text-cw-text-muted hover:text-cw-text cursor-pointer"
          >
            Пропустить шаг
          </button>
        )}
      </div>
    </div>
  );
}
