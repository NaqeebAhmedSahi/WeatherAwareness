import { useEffect, useRef, useState } from 'react';
import { shortPlaceLabel } from '../../lib/format';
import { useSheetStore } from '../../store/useSheetStore';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeRequest, SampleInterval } from '../../types/api';
import { TripForm } from '../planner/TripForm';
import { WeatherSourceDialog } from '../weather/WeatherSourceDialog';
import { defaultFormValues, formValuesFromRequest } from '../planner/formModel';
import { PanelHeader } from './PanelHeader';
import { PlanningState } from './PlanningState';
import { ResultsView } from './ResultsView';
import { RulesDialog } from './RulesDialog';

/** What the in-flight (or last) analyze call was for — decides how loading/errors are shown. */
type RunKind = 'trip' | 'interval' | 'weather';

const RERUN_ERROR_TITLE: Record<Exclude<RunKind, 'trip'>, string> = {
  interval: 'Couldn’t update the checkpoints',
  weather: 'Couldn’t switch the weather source',
};

const moveSheet = (snap: 'half' | 'full') => useSheetStore.getState().setSnap(snap);

/**
 * Left panel container: switches between the trip form, the planning state and the results,
 * and wires them to the trip store. Presentational pieces live in their own files.
 * On phones it also moves the bottom sheet: half while a trip is planned and when its results
 * arrive (so the routes show on the map), full for editing.
 */
export function SidePanel() {
  const result = useTripStore((s) => s.result);
  const status = useTripStore((s) => s.analyzeStatus);
  const error = useTripStore((s) => s.analyzeError);
  const lastRequest = useTripStore((s) => s.lastRequest);
  const analyze = useTripStore((s) => s.analyze);
  const reanalyze = useTripStore((s) => s.reanalyze);
  const refreshWeather = useTripStore((s) => s.refreshWeather);
  const clearResult = useTripStore((s) => s.clearResult);

  const [editing, setEditing] = useState(false);
  const [runKind, setRunKindState] = useState<RunKind>('trip');
  const [formKey, setFormKey] = useState(0);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const runKindRef = useRef<RunKind>('trip');
  const setRunKind = (kind: RunKind) => {
    runKindRef.current = kind;
    setRunKindState(kind);
  };

  // New trip results: the sheet goes to half height. Subscribed (not an effect) so the snap is
  // set before the map frames the routes around it. A new sample interval keeps the sheet put.
  useEffect(
    () =>
      useTripStore.subscribe((s, prev) => {
        if (s.result && s.result !== prev.result && runKindRef.current === 'trip') moveSheet('half');
      }),
    [],
  );

  const submitTrip = async (request: AnalyzeRequest) => {
    setRunKind('trip');
    moveSheet('half');
    await analyze(request);
    if (useTripStore.getState().analyzeStatus === 'success') setEditing(false);
  };

  const changeInterval = (mi: SampleInterval) => {
    setRunKind('interval');
    void reanalyze({ sample_interval_mi: mi });
  };

  const retry = () => {
    if (!lastRequest) return;
    if (runKind === 'trip') void submitTrip(lastRequest);
    else void analyze(lastRequest);
  };

  const editTrip = () => {
    setEditing(true);
    setFormKey((k) => k + 1);
    moveSheet('full');
  };

  const newTrip = () => {
    clearResult();
    setEditing(false);
    setRunKind('trip');
    setFormKey((k) => k + 1);
  };

  const loading = status === 'loading';
  const tripLoading = loading && (runKind === 'trip' || !result);
  const showResults = result != null && !editing && !tripLoading;
  const tripError = status === 'error' && runKind === 'trip' ? error : null;

  // A new weather source applies at once: the trip on screen (or being planned) runs again with
  // it. While a trip is edited, the next submit picks it up.
  const weatherSourceSaved = () => {
    if (tripLoading && lastRequest) void submitTrip(lastRequest);
    else if (showResults) {
      setRunKind('weather');
      void refreshWeather();
    }
  };

  let body;
  if (tripLoading) {
    body = <PlanningState request={lastRequest} />;
  } else if (showResults) {
    body = (
      <ResultsView
        result={result}
        interval={loading && lastRequest ? lastRequest.sample_interval_mi : result.trip.sample_interval_mi}
        busy={loading}
        rerunError={status === 'error' && runKind !== 'trip' ? error : null}
        rerunErrorTitle={RERUN_ERROR_TITLE[runKind === 'weather' ? 'weather' : 'interval']}
        onRetry={retry}
        onOpenWeather={() => setWeatherOpen(true)}
        onIntervalChange={changeInterval}
        onEdit={editTrip}
        onNewTrip={newTrip}
      />
    );
  } else {
    // After a failed submit (or for "Edit trip") the form comes back pre-filled.
    const prefill = lastRequest && (editing || tripError);
    body = (
      <TripForm
        key={formKey}
        initialValues={prefill ? formValuesFromRequest(lastRequest) : defaultFormValues()}
        onSubmit={(request) => void submitTrip(request)}
        error={tripError}
        onRetry={retry}
        onCancel={editing && result ? () => setEditing(false) : undefined}
        submitting={loading}
        onOpenWeather={() => setWeatherOpen(true)}
      />
    );
  }

  // One line for the header of the minimised sheet (city names only, it is narrow).
  const city = (label: string) => shortPlaceLabel(label).split(',')[0];
  const route = (r: { origin: { label: string }; destination: { label: string } }) =>
    `${city(r.origin.label)} → ${city(r.destination.label)}`;
  let summary: string | null = null;
  if (tripLoading && lastRequest) summary = `Planning ${route(lastRequest)}…`;
  else if (showResults) {
    const recommended = result.routes.find((r) => r.id === result.recommendation.route_id);
    summary = [route(result.trip), recommended && `${recommended.name} recommended`].filter(Boolean).join(' · ');
  }

  return (
    <div className="flex h-full min-h-0 flex-col max-lg:flex-1">
      <PanelHeader onOpenRules={() => setRulesOpen(true)} onOpenWeather={() => setWeatherOpen(true)} summary={summary} />
      {body}
      <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />
      <WeatherSourceDialog
        open={weatherOpen}
        onClose={() => setWeatherOpen(false)}
        onSaved={weatherSourceSaved}
        updatesTrip={showResults || tripLoading}
      />
    </div>
  );
}
