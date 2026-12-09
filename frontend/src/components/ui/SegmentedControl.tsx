import clsx from 'clsx';
import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** Accessible name when `label` is terse (e.g. "25" → "25 miles"). */
  ariaLabel?: string;
}

interface SegmentedControlProps<T extends string | number> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

/**
 * Radio-group semantics (one tab stop, arrow keys move + select), styled as a segmented switch.
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  size = 'md',
  disabled = false,
  className,
  ...aria
}: SegmentedControlProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIdx = options.findIndex((o) => o.value === value);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-disabled={disabled || undefined}
      className={clsx('inline-flex rounded-lg border border-line bg-surface-950/70 p-0.5', className)}
      {...aria}
    >
      {options.map((option, i) => {
        const checked = option.value === value;
        return (
          <button
            key={String(option.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.ariaLabel}
            tabIndex={checked || (selectedIdx === -1 && i === 0) ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={clsx(
              'tabular flex-1 rounded-md font-medium transition-colors duration-150 disabled:cursor-not-allowed',
              size === 'sm' ? 'h-6 min-w-9 px-2 text-[12px]' : 'h-8 min-w-12 px-3 text-[13px]',
              checked
                ? 'bg-surface-600 text-ink shadow-[0_1px_0_0_rgb(255_255_255/0.06)_inset] light:bg-surface-900 light:shadow-[0_1px_2px_rgb(15_23_42/0.12)]'
                : 'text-ink-muted hover:text-ink',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
