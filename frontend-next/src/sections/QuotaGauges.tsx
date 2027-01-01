import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQuota } from '@/hooks/useApi';
import { parseCpu, parseMemory, showQuantity } from '@/lib/quantity';
import type { QuotaShare } from '@/lib/sizing';
import { FieldGroup } from '@/pages/admin/templates/fields';
import type { QuotaStatus, UserUsage } from '@/types';

const inCores = (q: string) => parseCpu(q) / 1000;
const inGi = (q: string) => parseMemory(q) / parseMemory('1Gi');

interface GaugeProps {
  label: string;
  used: string;
  /** Absent = unlimited. */
  limit?: string;
  parse: (q: string) => number;
  unit?: string;
  /** In a table cell, under the heading that names it: the amount, then the
   * bar, and no label in sight. */
  compact?: boolean;
}

const isFull = ({ used, limit, parse }: GaugeProps) => limit != null && parse(used) >= parse(limit);

const fillColor = (ratio: number) => {
  if (ratio >= 1) return 'bg-quota-4';
  if (ratio >= 0.85) return 'bg-quota-3';
  if (ratio >= 0.6) return 'bg-quota-2';
  return 'bg-quota-1';
};

export function Gauge(props: GaugeProps) {
  const { label, used, limit, parse, unit = '', compact } = props;
  const { t } = useTranslation();
  const max = limit == null ? NaN : parse(limit);
  const show = (q: string, suffix: string) =>
    showQuantity(q, parse, (n) => `${Math.round(n * 100) / 100}${suffix}`);
  // The limit carries the unit for both, when it has one.
  const value = `${show(used, Number.isNaN(max) ? unit : '')} / ${
    limit == null ? '∞' : show(limit, unit)
  }`;
  const text = (
    <div
      className={
        compact
          ? `text-sm whitespace-nowrap ${isFull(props) ? 'text-danger' : ''}`
          : 'flex flex-col text-sm sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-2'
      }
    >
      {!compact && <span>{label}</span>}
      {limit == null ? (
        // The sign is for the eyes; screen readers get the word.
        <span className="font-semibold">
          <span aria-hidden="true">{value}</span>
          <span className="sr-only">{value.replace('∞', t('portal.quotaUnlimited'))}</span>
        </span>
      ) : (
        <span className="font-semibold">{value}</span>
      )}
    </div>
  );

  // A limit of 0 leaves no room: full, not a division by zero.
  const ratio = max > 0 ? Math.min(parse(used) / max, 1) : max === 0 ? 1 : NaN;
  if (Number.isNaN(ratio)) return text;

  const segments = Number.isInteger(max) && max > 0 && max <= 12 ? max : 1;
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={value}
    >
      {text}
      <div className="mt-1 flex gap-0.5">
        {Array.from({ length: segments }, (_, i) => (
          <div key={i} className="h-2 flex-1 overflow-hidden rounded-xs bg-line-strong/40">
            <div
              className={`h-full transition-[width,background-color] duration-300 motion-reduce:transition-none ${fillColor(ratio)}`}
              style={{ width: `${Math.min(Math.max(ratio * segments - i, 0), 1) * 100}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

const AMOUNTS = {
  storage: { label: 'portal.quotaStorage', parse: inGi, unit: ' Gi' },
  memory: { label: 'portal.memory', parse: inGi, unit: ' Gi' },
  cpu: { label: 'portal.cpu', parse: inCores, unit: undefined },
};
type AmountKey = keyof typeof AMOUNTS;

/** A number of things against the most allowed (absent: unlimited). */
export const countGauge = (label: string, used: number, limit?: number): GaugeProps => ({
  label,
  used: String(used),
  limit: limit?.toString(),
  parse: Number,
});

/** An amount used against its cap, as the quota or a usage row says them. */
export const amountGauge = (
  t: TFunction,
  q: Pick<QuotaStatus, 'used' | 'limits'>,
  key: AmountKey,
): GaugeProps => ({
  ...AMOUNTS[key],
  label: t(AMOUNTS[key].label),
  used: q.used?.[key] ?? '0',
  limit: q.limits?.[key],
});

/** How many workspaces, how many running, how much storage: an account as
 * the admin usage counts it. */
export const usageGauges = (t: TFunction, row: UserUsage): GaugeProps[] => [
  countGauge(t('portal.quotaWorkspaces'), row.workspaces, row.maxWorkspaces),
  countGauge(t('portal.quotaRunning'), row.runningWorkspaces, row.maxRunningWorkspaces),
  amountGauge(t, row, 'storage'),
];

/** Gauges side by side, three to a line when narrow. */
export function GaugeRow({ gauges }: { gauges: GaugeProps[] }) {
  return (
    <div className="grid grid-cols-3 gap-x-3.5 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-8 sm:*:w-40">
      {gauges.map((gauge) => (
        <Gauge key={gauge.label} {...gauge} />
      ))}
    </div>
  );
}

export interface QuotaShareRow extends QuotaShare {
  label: string;
  /** What this workspace adds. */
  own: number;
  /** With its unit, after a space. */
  display: (n: number) => string;
}

/** "Your quota" as one workspace leaves it: its part beside the others'. */
export function QuotaShares({ rows, hint }: { rows: QuotaShareRow[]; hint: ReactNode }) {
  const { t } = useTranslation();
  // An amount nothing declares is left to the server.
  const known = rows.filter((row) => !Number.isNaN(row.limit + row.others + row.own));
  if (known.length === 0) return null;
  return (
    <FieldGroup label={t('portal.size.quota')}>
      <div
        aria-live="polite"
        className="grid max-w-120 grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-x-6.5 gap-y-3 text-sm text-ink"
      >
        {known.map((row) => (
          <ShareBar key={row.label} {...row} />
        ))}
      </div>
      <div className="mt-1.5 max-w-xl space-y-1 text-sm text-muted">{hint}</div>
    </FieldGroup>
  );
}

function ShareBar({ label, limit, others, own, display }: QuotaShareRow) {
  const { t } = useTranslation();
  const total = others + own;
  const over = total - limit;
  const span = Math.max(limit, total) || 1;
  const width = (n: number) => `${(n / span) * 100}%`;
  const max = display(limit);
  const unit = max.slice(max.indexOf(' '));
  // Full still fits: red is for what does not.
  const color =
    over > 0
      ? 'bg-[repeating-linear-gradient(45deg,var(--waas-quota-full)_0_5px,color-mix(in_srgb,var(--waas-quota-full)_55%,var(--waas-surface))_5px_9px)]'
      : fillColor(Math.min(total / span, 0.99));
  const segment = 'h-full transition-[width] duration-200 motion-reduce:transition-none';
  return (
    <div>
      <div className="flex justify-between gap-x-2">
        <span>{label}</span>
        {/* The limit carries the unit for both, when it is the same. */}
        <span className="font-semibold">{`${display(total).replace(unit, '')} / ${max}`}</span>
      </div>
      <div
        aria-hidden="true"
        className="relative mt-1 mb-0.5 flex h-2.5 overflow-hidden rounded-xs bg-line dark:bg-line-strong/40"
      >
        <div className={`${segment} bg-quota-others`} style={{ width: width(others) }} />
        <div
          className={`${segment} ${color} ${others > 0 ? 'border-l-2 border-surface' : ''}`}
          style={{ width: width(own) }}
        />
        <div className="absolute inset-y-0 -ml-px w-0.5 bg-ink" style={{ left: width(limit) }} />
      </div>
      <p className={over > 0 ? 'font-semibold text-danger' : 'text-muted'}>
        {t(`portal.size.${over > 0 ? 'over' : over === 0 ? 'none' : 'left'}`, {
          value: display(Math.abs(over)),
        })}
      </p>
    </div>
  );
}

export function QuotaGauges() {
  const { t } = useTranslation();
  const q = useQuota().data?.data;
  if (!q) return null;
  if (!q.policy) return <Notice>{t('portal.quotaNoPolicy')}</Notice>;

  const workspaces = countGauge(t('portal.quotaWorkspaces'), q.usedWorkspaces, q.maxWorkspaces);
  const running = countGauge(t('portal.quotaRunning'), q.runningWorkspaces, q.maxRunningWorkspaces);
  // The server's number (same computation as the admission enforcement),
  // retained volumes included.
  const storage = amountGauge(t, q, 'storage');
  const memory = amountGauge(t, q, 'memory');
  const cpu = amountGauge(t, q, 'cpu');

  return (
    <div className="w-full space-y-3 text-ink">
      <GaugeRow gauges={[workspaces, running, storage, memory, cpu]} />
      {isFull(workspaces) && <Notice>{t('portal.quotaFullWorkspaces')}</Notice>}
      {[running, memory, cpu].some(isFull) && <Notice>{t('portal.quotaFullRunning')}</Notice>}
      {isFull(storage) && <Notice>{t('portal.quotaFullStorage')}</Notice>}
    </div>
  );
}

function Notice({ children }: { children: string }) {
  return (
    <p role="status" className="w-fit rounded-control bg-wait-bg px-3 py-2 text-sm text-wait-fg">
      {children}
    </p>
  );
}
