import clsx from 'clsx';
import type { ComponentPropsWithRef } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  // Amber is reserved for the one primary action on screen.
  primary:
    'bg-accent-500 font-semibold text-on-accent shadow-[0_1px_0_0_rgb(255_255_255/0.25)_inset] hover:bg-accent-hover active:bg-accent-600',
  secondary: 'border border-line-strong bg-surface-800 text-ink hover:bg-surface-700',
  ghost: 'text-ink-muted hover:bg-surface-800 hover:text-ink',
};

const SIZE: Record<ButtonSize, string> = {
  xs: 'h-6 gap-1 rounded-md px-2 text-[11.5px]',
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-[12px]',
  md: 'h-9 gap-2 rounded-lg px-3.5 text-[13px]',
  lg: 'h-11 gap-2 rounded-lg px-5 text-[14px]',
};

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({ variant = 'secondary', size = 'md', type = 'button', className, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={clsx(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-colors duration-150',
        'disabled:cursor-not-allowed disabled:opacity-55',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...rest}
    />
  );
}
