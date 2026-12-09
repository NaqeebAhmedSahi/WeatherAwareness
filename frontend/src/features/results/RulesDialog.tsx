import { Dialog } from '../../components/ui/Dialog';
import { RiskBadge, RiskSwatch } from '../../components/ui/RiskBadge';
import { riskText } from '../../components/ui/riskStyle';
import { LOAD_RULES, RANKING_CRITERIA, RISK_LABEL, RISK_LEVELS, RISK_THRESHOLDS } from '../../lib/risk';

/** Reference sheet: thresholds, load rules and the recommendation order — all from lib/risk. */
export function RulesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Risk rules"
      description="Each checkpoint takes the worst of its wind, rain and snow levels, using the forecast for the hour the truck gets there."
    >
      <div className="space-y-6">
        <section aria-labelledby="rules-thresholds">
          <h3 id="rules-thresholds" className="text-[12px] font-medium text-ink-muted">
            Thresholds
          </h3>
          {/* Narrow screens: levels as rows so nothing scrolls sideways. */}
          <div className="mt-2 overflow-x-auto rounded-lg border border-line sm:hidden">
            <table className="tabular w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="bg-surface-800">
                  <th scope="col" className="px-2 py-2 font-medium text-ink-muted">
                    Level
                  </th>
                  {RISK_THRESHOLDS.map((row) => (
                    <th key={row.condition} scope="col" className="px-2 py-2 font-medium text-ink">
                      {row.condition} <span className="block font-normal text-ink-faint">{row.unit}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RISK_LEVELS.map((level) => (
                  <tr key={level} className="border-t border-line">
                    <th scope="row" className="px-2 py-2">
                      <RiskBadge level={level} />
                    </th>
                    {RISK_THRESHOLDS.map((row) => (
                      <td key={row.condition} className="whitespace-nowrap px-2 py-2 font-mono text-[10.5px] text-ink-muted">
                        {row.bands[level]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 hidden overflow-x-auto rounded-lg border border-line sm:block">
            <table className="tabular w-full min-w-[520px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="bg-surface-800">
                  <th scope="col" className="px-3 py-2 font-medium text-ink-muted">
                    Condition
                  </th>
                  {RISK_LEVELS.map((level) => (
                    <th
                      key={level}
                      scope="col"
                      className="whitespace-nowrap px-3 py-2 font-medium"
                      style={{ color: riskText(level) }}
                    >
                      <span className="flex items-center gap-1.5">
                        <RiskSwatch level={level} />
                        {RISK_LABEL[level]}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RISK_THRESHOLDS.map((row) => (
                  <tr key={row.condition} className="border-t border-line">
                    <th scope="row" className="whitespace-nowrap px-3 py-2 font-medium text-ink">
                      {row.condition} <span className="font-normal text-ink-faint">{row.unit}</span>
                    </th>
                    {RISK_LEVELS.map((level) => (
                      <td key={level} className="whitespace-nowrap px-3 py-2 font-mono text-[11.5px] text-ink-muted">
                        {row.bands[level]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11.5px] text-ink-faint">
            Lower bounds are inclusive. Wind is sustained speed; rain and snow are hourly rates.
          </p>
        </section>

        <section aria-labelledby="rules-load">
          <h3 id="rules-load" className="text-[12px] font-medium text-ink-muted">
            Load rules <span className="font-normal text-ink-faint">— raise the wind level only</span>
          </h3>
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
            {LOAD_RULES.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px] text-ink">
                {rule.text}
                <RiskBadge level={rule.result} />
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="rules-order">
          <h3 id="rules-order" className="text-[12px] font-medium text-ink-muted">
            How the recommended route is chosen
          </h3>
          <ol className="mt-2 space-y-2">
            {RANKING_CRITERIA.map((c, i) => (
              <li key={c.id} className="flex gap-2.5 text-[12.5px] leading-snug">
                <span className="tabular grid size-5 flex-none place-items-center rounded-md bg-surface-700 font-mono text-[11px] text-ink-muted">
                  {i + 1}
                </span>
                <span>
                  <span className="text-ink">{c.label}</span>
                  <span className="block text-[12px] text-ink-faint">{c.detail}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-3 rounded-lg border border-line bg-surface-800 px-3 py-2 text-[12px] leading-relaxed text-ink-muted">
            No Travel miles are compared first: the brief ranks by Severe miles, and No Travel is strictly worse
            than Severe. Remaining ties go to the routing provider’s order (A, then B, then C).
          </p>
        </section>
      </div>
    </Dialog>
  );
}
