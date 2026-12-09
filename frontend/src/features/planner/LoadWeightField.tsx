import clsx from 'clsx';
import { Check } from 'lucide-react';
import type { Ref } from 'react';
import { Field, Input } from '../../components/ui/Field';
import { RiskBadge } from '../../components/ui/RiskBadge';
import { LOAD_RULES, LOAD_RULE_MIN_LB, loadRuleApplies } from '../../lib/risk';
import type { LoadRule } from '../../types/api';
import { formatLoadInput, parseLoad } from './formModel';

const LOAD_PRESETS_LB = [20_000, 35_000, 45_000, 80_000] as const;

const WIND_BAND: Record<LoadRule, string> = {
  wind_55_plus_any_load: 'Wind ≥ 55 mph',
  wind_45_54_over_30k_no_travel: 'Wind 45–54 mph',
  wind_35_44_over_40k_severe: 'Wind 35–44 mph',
};

const scopeLabel = (rule: LoadRule) => {
  const min = LOAD_RULE_MIN_LB[rule];
  return min == null ? 'any load' : `over ${min.toLocaleString('en-US')} lb`;
};

interface LoadWeightFieldProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
  inputRef?: Ref<HTMLInputElement>;
}

export function LoadWeightField({ value, onChange, error, inputRef }: LoadWeightFieldProps) {
  const load = parseLoad(value);
  return (
    <Field
      id="trip-load"
      label="Load weight"
      error={error}
      hint={<LoadRulesHelper loadLb={load} />}
    >
      {(control) => (
        <div className="flex items-center gap-2">
          <div className="relative w-[132px] flex-none">
            <Input
              {...control}
              ref={inputRef}
              inputMode="numeric"
              autoComplete="off"
              placeholder="38,000"
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onBlur={() => onChange(formatLoadInput(value))}
              className="tabular pr-8 font-mono"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-ink-faint">
              lb
            </span>
          </div>
          <div role="group" aria-label="Common loads" className="flex min-w-0 flex-1 gap-1">
            {LOAD_PRESETS_LB.map((preset) => {
              const active = load === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  aria-label={`${preset.toLocaleString('en-US')} lb`}
                  onClick={() => onChange(preset.toLocaleString('en-US'))}
                  className={clsx(
                    'tabular h-9 min-w-0 flex-1 rounded-lg border font-mono text-[12px] transition-colors duration-150',
                    active
                      ? 'border-accent-500/50 bg-accent-500/10 text-accent-300'
                      : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
                  )}
                >
                  {preset / 1000}k
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Field>
  );
}

/** Which of the assignment's wind/load rules are in force for the entered weight. */
export function LoadRulesHelper({ loadLb }: { loadLb: number | null }) {
  return (
    <div className="rounded-lg border border-line bg-surface-850/60 px-2.5 py-2">
      <p className="mb-1.5 text-[11px] text-ink-faint">
        {loadLb != null && loadLb > 0
          ? `Wind rules at ${Math.round(loadLb).toLocaleString('en-US')} lb`
          : 'Wind rules depend on the load'}
      </p>
      <ul className="space-y-1">
        {LOAD_RULES.map((rule) => {
          // The ≥ 55 mph rule has no load threshold, so it is always in force.
          const active = LOAD_RULE_MIN_LB[rule.id] == null || (loadLb != null && loadLb > 0 && loadRuleApplies(rule.id, loadLb));
          return (
            <li
              key={rule.id}
              data-rule={rule.id}
              data-active={active}
              className={clsx(
                'flex items-center gap-2 text-[12px] transition-opacity duration-150',
                active ? 'text-ink' : 'text-ink-faint opacity-60',
              )}
            >
              <span aria-hidden className="grid size-3.5 flex-none place-items-center">
                {active ? <Check className="size-3.5 text-ink" /> : <span className="h-px w-2 bg-ink-faint" />}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {WIND_BAND[rule.id]} <span className="text-ink-faint">· {scopeLabel(rule.id)}</span>
              </span>
              <span className="sr-only">{active ? 'applies:' : 'does not apply:'}</span>
              <RiskBadge level={rule.result} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
