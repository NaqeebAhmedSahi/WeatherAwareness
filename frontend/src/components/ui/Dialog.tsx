import clsx from 'clsx';
import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Pinned under the scrolling body, e.g. Cancel and Save buttons. */
  footer?: ReactNode;
  size?: 'md' | 'lg';
  className?: string;
}

const WIDTH = { md: 'w-[min(540px,calc(100vw-24px))]', lg: 'w-[min(680px,calc(100vw-24px))]' };

/**
 * Modal built on the native <dialog>: the browser provides the focus trap, Esc to close,
 * inert background and top-layer stacking. Clicking the backdrop also closes it.
 */
export function Dialog({ open, onClose, title, description, children, footer, size = 'lg', className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', ''); // jsdom
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={clsx(
        'm-auto max-h-[min(88vh,760px)] overflow-hidden rounded-[14px] border border-line-strong',
        WIDTH[size],
        'bg-surface-850 p-0 text-ink shadow-[0_24px_64px_-16px_rgb(0_0_0/0.8)] backdrop:bg-surface-950/75 light:shadow-[0_24px_64px_-16px_rgb(15_23_42/0.3)] light:backdrop:bg-slate-900/35',
        className,
      )}
    >
      <div className="flex max-h-[inherit] flex-col">
        <header className="flex flex-none items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 id={titleId} className="text-[16px] font-semibold tracking-tight">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-1 text-[13px] text-ink-muted">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1.5 grid size-8 flex-none place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface-700 hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex-none border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </dialog>
  );
}
