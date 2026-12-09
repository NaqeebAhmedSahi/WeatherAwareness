import clsx from 'clsx';

/** "I 80 · US 40" → small road-sign style pills. Renders nothing for an empty `via`. */
export function ViaRefs({ via, className }: { via: string; className?: string }) {
  const refs = via
    .split('·')
    .map((s) => s.trim())
    .filter(Boolean);
  if (refs.length === 0) return null;
  return (
    <span className={clsx('inline-flex min-w-0 items-center gap-1', className)}>
      <span className="sr-only">via </span>
      {refs.map((ref) => (
        <span
          key={ref}
          className="whitespace-nowrap rounded-[4px] border border-line-strong px-1 py-px font-mono text-[10.5px] font-medium leading-none text-ink-muted"
        >
          {ref}
        </span>
      ))}
    </span>
  );
}
