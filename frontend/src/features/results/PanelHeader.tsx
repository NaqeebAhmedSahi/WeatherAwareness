import clsx from 'clsx';
import { BookOpen, CloudCog } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/Button';
import { BrandMark } from './BrandMark';

interface PanelHeaderProps {
  onOpenRules: () => void;
  onOpenWeather: () => void;
  summary?: string | null;
}

/**
 * Panel title row. On phones and tablets it is also the drag area of the bottom sheet
 * (`data-sheet-drag`), and `summary` (the trip on screen) replaces the tagline so the
 * minimised sheet still says what it holds.
 */
export function PanelHeader({ onOpenRules, onOpenWeather, summary }: PanelHeaderProps) {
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
      {/* Stacked, one per text line, so the title keeps its width in the 420 px panel and on
          phones (where the icons go, too). The negative margins keep the header height. */}
      <div className="-my-1 -ml-1 -mr-2.5 flex flex-none flex-col items-start">
        <HeaderAction icon={<BookOpen />} label="Risk rules" onClick={onOpenRules} />
        <HeaderAction icon={<CloudCog />} label="Weather source" onClick={onOpenWeather} />
      </div>
    </header>
  );
}

function HeaderAction({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="xs" onClick={onClick} aria-haspopup="dialog">
      <span aria-hidden className="max-sm:hidden [&>svg]:size-3.5">
        {icon}
      </span>
      {label}
    </Button>
  );
}
