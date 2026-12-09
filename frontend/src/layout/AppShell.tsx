import type { ReactNode } from 'react';
import { TripSheet } from './TripSheet';

/**
 * Two-region layout: the planner/results panel and the map stage.
 * Desktop (≥ lg): panel docked left (420px), map fills the rest.
 * Phones and tablets: the map fills the screen and the panel is a draggable bottom sheet over
 * it (see TripSheet). The sheet sets `--wx-sheet-cover` here so map overlays stay above it.
 */
export function AppShell({ panel, stage }: { panel: ReactNode; stage: ReactNode }) {
  return (
    <div className="flex h-full overflow-hidden max-lg:relative max-lg:block max-lg:h-dvh lg:flex-row">
      <TripSheet>{panel}</TripSheet>
      {/* z-0 on phones: map overlays stack among themselves, always under the sheet. */}
      <main aria-label="Route map" className="relative flex-none max-lg:absolute max-lg:inset-0 max-lg:z-0 lg:flex-1">
        {stage}
      </main>
    </div>
  );
}
