import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useToastStore, type ToastTone } from '../../stores/toastStore';

const TONE_ICON: Record<ToastTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
};

const TONE_ACCENT: Record<ToastTone, string> = {
  info: 'border-cw-border-strong',
  success: 'border-cw-success/60',
  error: 'border-cw-danger/60',
};

const TONE_ICON_COLOR: Record<ToastTone, string> = {
  info: 'text-cw-focus',
  success: 'text-cw-success',
  error: 'text-cw-danger',
};

/** Top-right floating toast notifications that never shift page layout. */
export function ToastViewport() {
  const items = useToastStore((s) => s.items);
  const dismiss = useToastStore((s) => s.dismiss);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 top-4 z-[90] flex w-[min(90vw,340px)] flex-col gap-2"
    >
      <AnimatePresence initial={false}>
        {items.map((item) => {
          const Icon = TONE_ICON[item.tone];
          return (
            <motion.div
              key={item.id}
              role="status"
              initial={{ opacity: 0, x: 24, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.96 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-cw-surface-elevated/96 px-3.5 py-2.5 text-xs font-bold text-cw-text shadow-cw-panel backdrop-blur-xs ${TONE_ACCENT[item.tone]}`}
            >
              <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${TONE_ICON_COLOR[item.tone]}`} aria-hidden="true" />
              <span className="flex-1 min-w-0 leading-snug">{item.message}</span>
              <button
                type="button"
                aria-label="Скрыть уведомление"
                onClick={() => dismiss(item.id)}
                className="shrink-0 rounded p-0.5 text-cw-text-muted hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
