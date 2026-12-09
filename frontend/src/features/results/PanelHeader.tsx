import clsx from 'clsx';
import { BookOpen } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { BrandMark } from './BrandMark';

/**
 * Panel title row. On phones and tablets it is also the drag area of the bottom sheet
 * (`data-sheet-drag`), and `summary` (the trip on screen) replaces the tagline so the
 * minimised sheet still says what it holds.
 */
export function PanelHeader({ onOpenRules, summary }: { onOpenRules: () => void; summary?: string | null }) {
  return (
    <header
      data-sheet-drag
      className="flex flex-none items-center gap-3 border-b border-line px-4 py-3 sm:px-5 max-lg:touch-none max-lg:select-none max-lg:pt-1"
    >
      <BrandMark className="size-8 flex-none" />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[14.5px] font-semibold leading-tight tracking-tight text-ink">
          Weather-Aware Truck Routing
        </h1>
        <p className={clsx('mt-0.5 truncate text-[12px] text-ink-faint', summary && 'max-lg:hidden')}>
          Weather risk at each checkpoint’s ETA
        </p>
        {summary && <p className="mt-0.5 truncate text-[12px] text-ink-muted lg:hidden">{summary}</p>}
      </div>
      <Button variant="ghost" size="sm" onClick={onOpenRules} aria-haspopup="dialog">
        <BookOpen aria-hidden className="size-3.5" />
        Risk rules
      </Button>
    </header>
  );
}
