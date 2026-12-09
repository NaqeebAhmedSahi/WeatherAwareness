import clsx from 'clsx';
import { CircleAlert } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { describedBy, errorId, hintId } from './fieldIds';

/** Props a control needs so its label, hint and error are announced together. */
export interface FieldControlProps {
  id: string;
  'aria-invalid': boolean | undefined;
  'aria-describedby': string | undefined;
}


interface FieldProps {
  id: string;
  label: ReactNode;
  /** Shown to the right of the label (e.g. a time-zone tag). */
  aside?: ReactNode;
  hint?: ReactNode;
  error?: string;
  className?: string;
  children: (control: FieldControlProps) => ReactNode;
}

export function Field({ id, label, aside, hint, error, className, children }: FieldProps) {
  return (
    <div className={className}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[12px] font-medium text-ink-muted">
          {label}
        </label>
        {aside}
      </div>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': describedBy(id, Boolean(hint), Boolean(error)),
      })}
      {error && <FieldError id={errorId(id)}>{error}</FieldError>}
      {hint && (
        <div id={hintId(id)} className="mt-1.5 text-[12px] leading-snug text-ink-faint">
          {hint}
        </div>
      )}
    </div>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-risk-severe">
      <CircleAlert aria-hidden className="mt-px size-3.5 flex-none" />
      <span>{children}</span>
    </p>
  );
}

/** Shared look for text-like inputs; invalid state comes from aria-invalid. */
const inputClass = clsx(
  'h-9 w-full rounded-lg border border-line bg-surface-950/70 px-3 text-[13px] text-ink',
  'placeholder:text-ink-faint transition-colors duration-150 hover:border-line-strong',
  'focus-visible:border-accent-500/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/25',
  'aria-[invalid=true]:border-risk-severe/70',
);

export function Input({ className, ...rest }: ComponentPropsWithRef<'input'>) {
  return <input className={clsx(inputClass, className)} {...rest} />;
}
