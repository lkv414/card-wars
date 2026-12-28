import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-cw-primary text-cw-on-primary border border-transparent hover:bg-cw-primary-hover shadow-[0_8px_20px_rgba(8,7,6,0.34)]',
  secondary:
    'bg-cw-secondary text-cw-on-secondary border border-cw-border hover:bg-cw-secondary-hover hover:border-cw-border-strong',
  ghost:
    'bg-transparent text-cw-text-secondary border border-transparent hover:bg-cw-secondary/70 hover:text-cw-text',
  danger:
    'bg-cw-danger text-cw-on-primary border border-transparent hover:brightness-110 shadow-[0_6px_16px_rgba(8,7,6,0.32)]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-9 px-3 py-1.5 text-sm rounded-sm gap-1.5',
  md: 'min-h-11 px-4 py-2 text-sm rounded-md gap-2',
  lg: 'min-h-12 px-6 py-3 text-base rounded-md gap-2 font-display',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', fullWidth = false, className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center justify-center font-bold whitespace-nowrap select-none cursor-pointer',
        'transition-[transform,background-color,border-color,color,opacity] duration-150 ease-out',
        'active:translate-y-px',
        'disabled:opacity-45 disabled:cursor-not-allowed disabled:active:translate-y-0 disabled:pointer-events-none',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        fullWidth && 'w-full',
        className,
      )}
      {...props}
    />
  );
});
