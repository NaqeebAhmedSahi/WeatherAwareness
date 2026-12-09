import clsx from 'clsx';
import { useId } from 'react';
import type { ReactNode } from 'react';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  id?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-label'?: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, disabled, ...aria }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-5 w-9 flex-none items-center rounded-full border transition-colors duration-150',
        'disabled:cursor-not-allowed disabled:opacity-55',
        checked ? 'border-accent-500 bg-accent-500' : 'border-line-strong bg-surface-700',
      )}
      {...aria}
    >
      <span
        aria-hidden
        className={clsx(
          'size-3.5 rounded-full shadow-sm transition-transform duration-150 ease-out',
          checked ? 'translate-x-[17px] bg-surface-950' : 'translate-x-[2px] bg-ink-muted',
        )}
      />
    </button>
  );
}

/** Label + helper text + switch, wired up with aria-labelledby / aria-describedby. */
export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  icon,
}: {
  label: ReactNode;
  description: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  icon?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      {icon && <span className="mt-0.5 flex-none text-ink-faint">{icon}</span>}
      <div className="min-w-0 flex-1">
        <p id={`${id}-label`} className="text-[13px] font-medium text-ink">
          {label}
        </p>
        <p id={`${id}-desc`} className="mt-0.5 text-[12px] leading-snug text-ink-faint">
          {description}
        </p>
      </div>
      <span className="mt-0.5">
        <Switch
          checked={checked}
          onChange={onChange}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-desc`}
        />
      </span>
    </div>
  );
}
