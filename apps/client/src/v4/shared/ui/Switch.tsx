import * as RadixSwitch from '@radix-ui/react-switch';
import { cn } from './cn';

export interface SwitchProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function Switch({
  id,
  checked,
  onCheckedChange,
  disabled = false,
  ariaLabel,
  className,
}: SwitchProps) {
  return (
    <RadixSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-cw-border p-0.5',
        'bg-cw-surface-input transition-colors duration-150',
        'data-[state=checked]:bg-cw-primary data-[state=checked]:border-cw-primary',
        'disabled:opacity-45 disabled:cursor-not-allowed',
        className,
      )}
    >
      <RadixSwitch.Thumb
        className={cn(
          'block h-4 w-4 rounded-full bg-cw-text transition-transform duration-150',
          'translate-x-0 data-[state=checked]:translate-x-5',
        )}
      />
    </RadixSwitch.Root>
  );
}
