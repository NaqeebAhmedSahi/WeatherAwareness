import { useMemo } from 'react';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { RouteCard } from './RouteCard';
import { fastestRouteId, rankedRoutes } from './routeModel';

/** All routes in safety order; selecting one drives the map and the checkpoint list. */
export function RouteList({ result }: { result: AnalyzeResponse }) {
  const selectedRouteId = useTripStore((s) => s.selectedRouteId);
  const hoveredRouteId = useTripStore((s) => s.hoveredRouteId);
  const selectRoute = useTripStore((s) => s.selectRoute);
  const hoverRoute = useTripStore((s) => s.hoverRoute);

  const routes = useMemo(() => rankedRoutes(result), [result]);
  const fastestId = useMemo(() => fastestRouteId(result.routes), [result]);
  const recommended = result.routes.find((r) => r.id === result.recommendation.route_id) ?? routes[0];

  return (
    <ol className="space-y-2">
      {routes.map((route, i) => (
        <li key={route.id}>
          <RouteCard
            route={route}
            position={i + 1}
            selected={route.id === selectedRouteId}
            hovered={route.id === hoveredRouteId}
            isFastest={route.id === fastestId}
            deltaVsRecommended={
              route.id === recommended.id ? null : route.total_duration_min - recommended.total_duration_min
            }
            recommendedName={recommended.name}
            onSelect={selectRoute}
            onHover={hoverRoute}
          />
        </li>
      ))}
    </ol>
  );
}
