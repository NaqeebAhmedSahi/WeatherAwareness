import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import type { AnalyzeResponse } from '../../types/api';
import { ResultBanners } from './ResultBanners';

afterEach(cleanup);

const result = sample as unknown as AnalyzeResponse;

describe('ResultBanners storm notice', () => {
  it('describes a single storm', () => {
    render(<ResultBanners result={result} />);
    expect(screen.getByText('Simulated storm active')).toBeInTheDocument();
  });

  it('lists every storm with its route when there are several', () => {
    const s = result.scenario!;
    const storms = [
      { ...s, route_id: 'A' },
      { ...s, route_id: 'B', peak_time: new Date(Date.parse(s.peak_time) + 3_600_000).toISOString() },
      { ...s, route_id: 'C', peak_time: new Date(Date.parse(s.peak_time) + 7_200_000).toISOString() },
    ];
    render(<ResultBanners result={{ ...result, scenario: storms[0], storms }} />);
    expect(screen.getByText('3 simulated storms active')).toBeInTheDocument();
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.split(':')[0])).toEqual([
      'Storm 1 on Route A',
      'Storm 2 on Route B',
      'Storm 3 on Route C',
    ]);
  });

  it('says "every route crosses No Travel" once, not twice', () => {
    const warning = 'Every route crosses No Travel conditions. Consider delaying departure.';
    render(
      <ResultBanners
        result={{
          ...result,
          recommendation: { ...result.recommendation, all_routes_no_travel: true },
          warnings: [warning, 'Departure is more than 48 h away.'],
        }}
      />,
    );
    expect(screen.getAllByText(/Every route crosses No Travel/)).toHaveLength(1);
    expect(screen.getByText('Departure is more than 48 h away.')).toBeInTheDocument();
  });
});
