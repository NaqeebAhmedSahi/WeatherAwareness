import { lazy, Suspense } from 'react';
import { AppShell } from './layout/AppShell';
import { SidePanel } from './features/results/SidePanel';

// MapLibre is most of the bundle: load it in parallel so the trip form is interactive at once.
const MapStage = lazy(() => import('./features/map/MapStage').then((m) => ({ default: m.MapStage })));

export default function App() {
  return (
    <AppShell
      panel={<SidePanel />}
      stage={
        <Suspense fallback={<div className="h-full w-full bg-surface-950" aria-hidden="true" />}>
          <MapStage />
        </Suspense>
      }
    />
  );
}
