import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from './cn';

export interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const PADDING_CLASSES: Record<NonNullable<PanelProps['padding']>, string> = {
  none: 'p-0',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-6',
};

/** Single-layer elevated surface container following DESIGN.md (zero nested card borders). */
export const Panel = forwardRef<HTMLDivElement, PanelProps>(function Panel(
  { elevated = false, padding = 'md', className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn(
        'rounded-xl border border-cw-border text-cw-text',
        elevated ? 'bg-cw-surface-elevated shadow-cw-panel' : 'bg-cw-surface-container shadow-cw-panel',
        PADDING_CLASSES[padding],
        className,
      )}
      {...props}
    />
  );
});
