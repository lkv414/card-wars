import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from './cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  compact?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { compact = false, className, type = 'text', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        'w-full min-w-0 rounded-md border border-cw-border bg-cw-surface-input text-cw-text placeholder:text-cw-text-muted',
        'font-semibold transition-[border-color,background-color] duration-150',
        'hover:border-cw-border-strong focus:border-cw-focus',
        'disabled:opacity-45 disabled:cursor-not-allowed',
        compact ? 'h-9 px-3 text-sm' : 'h-11 px-3.5 text-base',
        className,
      )}
      {...props}
    />
  );
});
