import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Checkpoint, RiskLevel } from '../../types/api';
import { RiskRibbon } from './RiskRibbon';

afterEach(cleanup);

const cp = (index: number, start: number, end: number, level: RiskLevel): Checkpoint =>
  ({ index, mile: start, segment_start_mi: start, segment_end_mi: end, risk: { level } }) as Checkpoint;

const CHECKPOINTS = [
  cp(0, 0, 25, 'low'),
  cp(1, 25, 50, 'moderate'),
  cp(2, 50, 75, 'no_travel'),
  cp(3, 75, 125, 'no_travel'),
  cp(4, 125, 200, 'low'),
];

describe('RiskRibbon', () => {
  it('renders one proportional segment per same-risk run', () => {
    render(<RiskRibbon checkpoints={CHECKPOINTS} distanceMi={200} label="Risk along Route A" />);
    const ribbon = screen.getByRole('img', { name: 'Risk along Route A' });
    const segments = Array.from(ribbon.children) as HTMLElement[];

    expect(segments.map((s) => s.dataset.level)).toEqual(['low', 'moderate', 'no_travel', 'low']);
    expect(segments.map((s) => s.dataset.pct)).toEqual(['12.50', '12.50', '37.50', '37.50']);
    // Flex-grow carries the miles so 1 px gaps never distort proportions.
    expect(segments.map((s) => parseFloat(s.style.flexGrow))).toEqual([25, 25, 75, 75]);
  });

  it('marks No Travel with a hatch so it does not rely on colour alone', () => {
    render(<RiskRibbon checkpoints={CHECKPOINTS} distanceMi={200} label="ribbon" />);
    const noTravel = screen.getByRole('img', { name: 'ribbon' }).querySelector<HTMLElement>('[data-level="no_travel"]')!;
    expect(noTravel.style.backgroundImage).toContain('repeating-linear-gradient');
    expect(noTravel).toHaveAttribute('title', 'Mile 50–125 · No Travel');
  });

  it('shows the mile axis and rest stops on the large variant', () => {
    render(
      <RiskRibbon
        size="lg"
        checkpoints={CHECKPOINTS}
        distanceMi={200}
        label="ribbon"
        restStops={[{ kind: 'break_30m', mile: 150, lat: 0, lng: 0, start_time: '', end_time: '' }]}
      />,
    );
    expect(screen.getByText('0 mi')).toBeInTheDocument();
    expect(screen.getByText('200 mi')).toBeInTheDocument();
    expect(screen.getByText('30-min break at mile 150')).toBeInTheDocument();
  });
});
