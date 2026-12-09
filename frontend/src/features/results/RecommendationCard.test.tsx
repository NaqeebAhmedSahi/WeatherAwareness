import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import sample from '../../mocks/analyze.sample.json';
import type { AnalyzeResponse } from '../../types/api';
import { formatDuration } from '../../lib/format';
import { RecommendationCard } from './RecommendationCard';

afterEach(cleanup);

const result = sample as unknown as AnalyzeResponse;
const routeB = result.routes.find((r) => r.id === 'B')!;

describe('RecommendationCard', () => {
  it('shows the recommended route, headline and every reason', () => {
    render(<RecommendationCard recommendation={result.recommendation} route={routeB} routeCount={3} />);

    expect(screen.getByRole('heading', { name: /^Route B/ })).toHaveTextContent('I 70');
    expect(screen.getByText(result.recommendation.headline)).toBeInTheDocument();
    const reasons = within(screen.getByRole('list', { name: 'Why this route' })).getAllByRole('listitem');
    expect(reasons.map((li) => li.textContent)).toEqual(result.recommendation.reasons);
    expect(screen.getByText('Safest of 3 routes')).toBeInTheDocument();
  });

  it('shows key stats with units, including HOS rest', () => {
    const { container } = render(
      <RecommendationCard recommendation={result.recommendation} route={routeB} routeCount={3} />,
    );
    const stats = within(container.querySelector('dl')!);
    expect(stats.getByText(`${Math.round(routeB.distance_mi)} mi`)).toBeInTheDocument(); // distance
    expect(stats.getByText(formatDuration(routeB.drive_duration_min))).toBeInTheDocument(); // driving
    expect(stats.getByText(formatDuration(routeB.total_duration_min))).toBeInTheDocument(); // total
    const rest = routeB.total_duration_min - routeB.drive_duration_min;
    expect(rest).toBeGreaterThan(0); // the sample trip is long enough for an HOS break
    expect(stats.getByText(`incl. ${formatDuration(rest)} rest`)).toBeInTheDocument();
    expect(stats.getByText(routeB.risk_summary.average_risk.toFixed(2))).toBeInTheDocument(); // average risk
    expect(screen.getByRole('img', { name: /^Risk along Route B: \d/ })).toBeInTheDocument();
  });

  it('lists the five ranking criteria in order, No Travel first', () => {
    render(<RecommendationCard recommendation={result.recommendation} route={routeB} routeCount={3} />);
    const steps = screen.getByText('How we choose').closest('details')!.querySelectorAll('ol > li');
    expect(Array.from(steps).map((li) => li.querySelector('.text-ink')?.textContent)).toEqual([
      'Fewest No Travel miles',
      'Fewest Severe miles',
      'Fewest High miles',
      'Lowest average risk',
      'Shortest travel time',
    ]);
  });

  it('does not call an all-No-Travel pick "Recommended"', () => {
    render(
      <RecommendationCard
        recommendation={{ ...result.recommendation, all_routes_no_travel: true }}
        route={routeB}
        routeCount={3}
      />,
    );
    expect(screen.getByText('Least risky option')).toBeInTheDocument();
    expect(screen.queryByText('Recommended')).not.toBeInTheDocument();
  });
});
