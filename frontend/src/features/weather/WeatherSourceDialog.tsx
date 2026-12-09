import clsx from 'clsx';
import { CircleAlert, CircleCheck, KeyRound, RotateCw } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Notice } from '../../components/ui/Notice';
import { Skeleton } from '../../components/ui/Spinner';
import { useWeatherSourceStore } from '../../store/useWeatherSourceStore';
import type { WeatherProvider } from '../../types/api';
import { ApiKeyPanel } from './ApiKeyPanel';
import { useWeatherProviders } from './useWeatherProviders';
import { KEY_STATUS_LABEL, keyProblem, keyStatus } from './weatherSourceModel';
import type { KeyStatus } from './weatherSourceModel';

interface WeatherSourceDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called after a save that changes what requests send (another provider or key). */
  onSaved: () => void;
  /** A trip is on screen, so saving re-plans it. */
  updatesTrip?: boolean;
}

/**
 * Settings for where forecasts come from. Choices and typed keys are drafts until Save, and a
 * draft key is kept per provider, so switching back and forth loses nothing.
 */
export function WeatherSourceDialog({ open, onClose, onSaved, updatesTrip = false }: WeatherSourceDialogProps) {
  const savedProvider = useWeatherSourceStore((s) => s.provider);
  const savedKeys = useWeatherSourceStore((s) => s.keys);
  const save = useWeatherSourceStore((s) => s.save);
  const { catalog, error, retry } = useWeatherProviders(open);

  const [shownOpen, setShownOpen] = useState(open);
  const [choice, setChoice] = useState(savedProvider);
  const [drafts, setDrafts] = useState(savedKeys);
  const [attempted, setAttempted] = useState(false);
  // Every opening starts from what is saved.
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      setChoice(savedProvider);
      setDrafts(savedKeys);
      setAttempted(false);
    }
  }

  const keyInputRef = useRef<HTMLInputElement>(null);
  const name = useId();
  const providers = catalog?.providers ?? [];
  // A saved id the server no longer offers falls back to its default.
  const selected =
    providers.find((p) => p.id === choice) ?? providers.find((p) => p.id === catalog?.default) ?? providers[0];

  const choose = (id: string) => {
    setChoice(id);
    setAttempted(false);
  };

  const submit = () => {
    if (!selected) return;
    if (selected.needs_key && keyProblem(selected, drafts[selected.id] ?? '')) {
      setAttempted(true);
      keyInputRef.current?.focus();
      return;
    }
    const changed = save(selected.id, drafts);
    onClose();
    if (changed) onSaved();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title="Weather source"
      description="Where checkpoint forecasts and the heatmap come from."
      footer={
        <div className="flex items-center gap-3">
          {updatesTrip && (
            <p className="mr-auto hidden text-[12px] text-ink-faint sm:block">Saving updates the trip on screen.</p>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submit} disabled={!selected}>
              Save
            </Button>
          </div>
        </div>
      }
    >
      {/* Mounted only while open, so a revealed key or an old test result never outlives it. */}
      {!open ? null : !catalog && error ? (
        <Notice
          role="alert"
          tone="danger"
          icon={<CircleAlert />}
          title="Couldn’t load the weather sources"
          action={
            <Button size="sm" onClick={retry}>
              <RotateCw aria-hidden className="size-3.5" />
              Retry
            </Button>
          }
        >
          {error}
        </Notice>
      ) : !catalog ? (
        <div role="status" aria-label="Loading weather sources" className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[62px] rounded-xl" />
          ))}
        </div>
      ) : (
        <fieldset>
          <legend className="sr-only">Weather source</legend>
          <ul className="space-y-2">
            {providers.map((p) => {
              const isSelected = p.id === selected?.id;
              return (
                <li
                  key={p.id}
                  className={clsx(
                    'rounded-xl border transition-colors duration-150',
                    isSelected ? 'border-accent-500/55 bg-accent-500/[0.06]' : 'border-line hover:border-line-strong',
                  )}
                >
                  <ProviderOption
                    provider={p}
                    name={name}
                    checked={isSelected}
                    status={keyStatus(p, Boolean(savedKeys[p.id]))}
                    onSelect={() => choose(p.id)}
                  />
                  {isSelected && p.needs_key && (
                    <ApiKeyPanel
                      provider={p}
                      value={drafts[p.id] ?? ''}
                      onChange={(value) => setDrafts((d) => ({ ...d, [p.id]: value }))}
                      hasSavedKey={Boolean(savedKeys[p.id])}
                      showError={attempted}
                      onEnter={submit}
                      inputRef={keyInputRef}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
    </Dialog>
  );
}

const STATUS_TONE: Record<KeyStatus, 'neutral' | 'accent' | 'outline'> = {
  'none-needed': 'neutral',
  server: 'neutral',
  saved: 'neutral',
  needed: 'accent',
};

function ProviderOption({
  provider,
  name,
  checked,
  status,
  onSelect,
}: {
  provider: WeatherProvider;
  name: string;
  checked: boolean;
  status: KeyStatus;
  onSelect: () => void;
}) {
  const id = `${name}-${provider.id}`;
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl px-3.5 py-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent-400">
      <input
        type="radio"
        name={name}
        value={provider.id}
        checked={checked}
        onChange={onSelect}
        aria-labelledby={`${id}-label ${id}-status`}
        aria-describedby={`${id}-note`}
        className="sr-only"
      />
      <span
        aria-hidden
        className={clsx(
          'mt-px grid size-4 flex-none place-items-center rounded-full border transition-colors duration-150',
          checked ? 'border-accent-500 bg-accent-500' : 'border-line-strong bg-surface-950/60',
        )}
      >
        <span className={clsx('size-1.5 rounded-full bg-on-accent transition-transform', checked ? 'scale-100' : 'scale-0')} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span id={`${id}-label`} className="text-[13px] font-medium leading-tight text-ink">
            {provider.label}
          </span>
          <span id={`${id}-status`}>
            <Badge
              tone={STATUS_TONE[status]}
              icon={
                status === 'saved' ? (
                  <CircleCheck aria-hidden className="size-3 text-risk-low" />
                ) : status === 'needed' ? (
                  <KeyRound aria-hidden className="size-3" />
                ) : undefined
              }
            >
              {KEY_STATUS_LABEL[status]}
            </Badge>
          </span>
        </span>
        <span id={`${id}-note`} className="mt-1 block text-[12px] leading-snug text-ink-faint">
          {provider.note}
        </span>
      </span>
    </label>
  );
}
