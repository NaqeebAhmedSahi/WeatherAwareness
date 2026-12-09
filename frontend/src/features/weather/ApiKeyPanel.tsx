import { CircleCheck, ExternalLink, Eye, EyeOff, PlugZap, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Button } from '../../components/ui/Button';
import { Field, FieldError, Input } from '../../components/ui/Field';
import { Spinner } from '../../components/ui/Spinner';
import { testWeatherKey } from '../../lib/api';
import { formatDayTime, formatMph, formatTempF, localZoneAbbr } from '../../lib/format';
import type { WeatherProvider, WeatherTestResponse } from '../../types/api';
import { keyProblem, keyRequired, keyTestError } from './weatherSourceModel';

type TestState =
  | { status: 'idle' }
  | { status: 'testing'; key: string }
  | { status: 'ok'; key: string; result: WeatherTestResponse }
  | { status: 'error'; key: string; message: string };

interface ApiKeyPanelProps {
  provider: WeatherProvider;
  value: string;
  onChange: (value: string) => void;
  /** This browser already holds a key for the provider (offer to remove it). */
  hasSavedKey: boolean;
  /** Show the validation message (after a blocked Save). */
  showError: boolean;
  onEnter: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

/**
 * Key entry for the selected provider: masked field with a show/hide toggle, sign-up link, a
 * live test against the server, and removal of a saved key. The key is never logged, and a
 * test result is only shown while the field still holds the key that was tested.
 */
export function ApiKeyPanel({ provider, value, onChange, hasSavedKey, showError, onEnter, inputRef }: ApiKeyPanelProps) {
  const [reveal, setReveal] = useState(false);
  const [testAttempted, setTestAttempted] = useState(false);
  const [test, setTest] = useState<TestState>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const id = `weather-key-${provider.id}`;
  const key = value.trim();
  const problem = keyProblem(provider, value);
  const required = keyRequired(provider);
  const current = test.status !== 'idle' && test.key === key ? test : null;
  const finished = current?.status === 'ok' || current?.status === 'error';

  // On a phone the list scrolls: bring the key field, then the test result, into view.
  // (Block bodies: browsers may return a promise from scrollIntoView, and React would take it
  // for a cleanup function.)
  useEffect(() => {
    panelRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  useEffect(() => {
    if (finished) resultRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [finished, test]);

  const runTest = async () => {
    if (problem) {
      setTestAttempted(true);
      inputRef.current?.focus();
      return;
    }
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setTest({ status: 'testing', key });
    try {
      const result = await testWeatherKey(provider.id, key || null, c.signal);
      if (!c.signal.aborted) setTest({ status: 'ok', key, result });
    } catch (err) {
      if (!c.signal.aborted) setTest({ status: 'error', key, message: keyTestError(err) });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    onEnter();
  };

  return (
    <div ref={panelRef} className="space-y-3 border-t border-line px-3.5 pb-3.5 pt-3">
      {provider.server_key && (
        <p className="text-[12px] leading-snug text-ink-muted">
          This server already has a {provider.label} key. Add yours only to use your own quota.
        </p>
      )}
      <Field
        id={id}
        label={required ? `${provider.label} API key` : `${provider.label} API key (optional)`}
        aside={
          provider.key_url ? (
            <a
              href={provider.key_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-400 underline-offset-2 hover:underline"
            >
              Get a free key
              <ExternalLink aria-hidden className="size-3" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : undefined
        }
        error={showError || testAttempted ? (problem ?? undefined) : undefined}
        hint="Stored only in this browser. Sent only to this app's server."
      >
        {(control) => (
          <div className="relative">
            <Input
              {...control}
              ref={inputRef}
              type={reveal ? 'text' : 'password'}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={onKeyDown}
              aria-required={required || undefined}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={`Paste your ${provider.label} key`}
              // Ask password managers to leave this field alone.
              data-1p-ignore=""
              data-lpignore="true"
              data-form-type="other"
              className="pr-10 font-mono text-[12.5px] placeholder:font-sans"
            />
            <button
              type="button"
              onClick={() => setReveal((r) => !r)}
              aria-label={reveal ? 'Hide key' : 'Show key'}
              aria-controls={id}
              aria-pressed={reveal}
              className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-lg text-ink-faint transition-colors hover:text-ink"
            >
              {reveal ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
            </button>
          </div>
        )}
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void runTest()} disabled={current?.status === 'testing'}>
          {current?.status === 'testing' ? <Spinner className="size-3.5" /> : <PlugZap aria-hidden className="size-3.5" />}
          {current?.status === 'testing' ? 'Testing…' : 'Test key'}
        </Button>
        {hasSavedKey && key && (
          <Button size="sm" variant="ghost" onClick={() => onChange('')}>
            <Trash2 aria-hidden className="size-3.5" />
            Remove key
          </Button>
        )}
        {hasSavedKey && !key && (
          <span className="text-[12px] text-ink-faint">The saved key is deleted when you save.</span>
        )}
      </div>

      {/* Always in the DOM so screen readers announce the result. Empty, it takes no room. */}
      <div ref={resultRef} role="status" aria-live="polite" className="empty:-mt-3">
        {current?.status === 'ok' && <TestSuccess result={current.result} />}
        {current?.status === 'error' && <FieldError>{current.message}</FieldError>}
      </div>
    </div>
  );
}

function TestSuccess({ result }: { result: WeatherTestResponse }) {
  const { sample } = result;
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-risk-low/30 bg-risk-low/[0.07] px-2.5 py-2 text-[12px] leading-snug text-ink-muted">
      <CircleCheck aria-hidden className="mt-px size-3.5 flex-none text-risk-low" />
      <span>
        <span className="font-medium text-ink">Key works.</span> {result.provider} forecast for{' '}
        <span className="tabular">
          {formatDayTime(sample.time)} {localZoneAbbr(sample.time)}
        </span>
        : {sample.summary}, {formatTempF(sample.temperature_f)}, wind {formatMph(sample.wind_mph)}.
      </span>
    </p>
  );
}
