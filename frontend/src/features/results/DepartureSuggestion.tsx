import { Clock, Undo2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Notice } from '../../components/ui/Notice';
import { formatDuration } from '../../lib/format';
import { useTripStore } from '../../store/useTripStore';
import type { AnalyzeResponse } from '../../types/api';
import { stormsOf } from '../forecast/stormEncounter';
import { clockLabel, departureSuggestionCopy } from './departureSuggestion';

function switchedNote(result: AnalyzeResponse, from: string): string {
  const wait = (Date.parse(result.trip.departure_time) - Date.parse(from)) / 60000;
  const shift = `${formatDuration(Math.abs(wait))} ${wait >= 0 ? 'after' : 'before'} the one you picked`;
  const storms = stormsOf(result).length > 0 ? ' The simulated storms stay where they were.' : '';
  return `The suggested departure, ${shift}. Same routes, re-checked for the new times.${storms}`;
}

/**
 * When every route crosses Severe or No Travel weather: when to leave instead, with a button that
 * re-plans the trip at that time. After switching, a note with the way back to the old departure.
 */
export function DepartureSuggestion({ result, busy }: { result: AnalyzeResponse; busy: boolean }) {
  const suggestedFrom = useTripStore((s) => s.suggestedFrom);
  const leaveAt = useTripStore((s) => s.leaveAt);
  const back = useTripStore((s) => s.backToOriginalDeparture);
  const copy = departureSuggestionCopy(result);
  const leaving = result.trip.departure_time;

  return (
    <>
      {copy && (
        <Notice
          role="status"
          tone={copy.departure ? 'warning' : 'danger'}
          icon={<Clock />}
          title={copy.title}
          action={
            copy.departure && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void leaveAt(copy.departure!)}>
                <Clock aria-hidden className="size-3.5" />
                {copy.action}
              </Button>
            )
          }
        >
          {copy.body}
        </Notice>
      )}
      {suggestedFrom && (
        <Notice
          role="status"
          icon={<Clock />}
          title={`Showing the trip leaving at ${clockLabel(leaving, suggestedFrom)}`}
          action={
            <Button size="sm" disabled={busy} onClick={() => void back()}>
              <Undo2 aria-hidden className="size-3.5" />
              Back to {clockLabel(suggestedFrom, leaving)}
            </Button>
          }
        >
          {switchedNote(result, suggestedFrom)}
        </Notice>
      )}
    </>
  );
}
