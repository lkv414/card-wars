import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  ariaLabel?: string;
  className?: string;
  bodyClassName?: string;
  footer?: ReactNode;
  hideClose?: boolean;
  children: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  ariaLabel,
  className,
  bodyClassName,
  footer,
  hideClose = false,
  children,
}: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay
          className="fixed inset-0 z-50 backdrop-blur-[3px]"
          style={{ backgroundColor: 'var(--cw-backdrop-scrim)' }}
        />
        <RadixDialog.Content
          aria-label={title ? undefined : ariaLabel}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
            'w-[min(94vw,640px)] max-h-[calc(100dvh-20px)]',
            'flex flex-col gap-3 sm:gap-4 rounded-xl border border-cw-border-strong bg-cw-surface-container p-3.5 sm:p-5 text-cw-text shadow-cw-panel',
            className,
          )}
        >
          {(title || !hideClose) && (
            <div className="flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                {title && (
                  <RadixDialog.Title className="font-display text-xl font-bold text-cw-text m-0">
                    {title}
                  </RadixDialog.Title>
                )}
                {description && (
                  <RadixDialog.Description className="text-sm text-cw-text-muted mt-1 m-0">
                    {description}
                  </RadixDialog.Description>
                )}
              </div>
              {!hideClose && (
                <RadixDialog.Close
                  aria-label="Закрыть"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-cw-border bg-cw-secondary text-cw-text-secondary hover:bg-cw-secondary-hover hover:text-cw-text cursor-pointer transition-colors duration-150"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </RadixDialog.Close>
              )}
            </div>
          )}

          <div className={cn('cw-scroll flex-1 min-h-0 pr-1', bodyClassName)}>{children}</div>

          {footer && <div className="flex items-center justify-end gap-2 shrink-0 flex-wrap">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
