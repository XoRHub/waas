import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQuota } from '@/hooks/useApi';
import { formatCpu, formatMemory, parseCpu, parseMemory, showQuantity } from '@/lib/quantity';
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

/** The capped amounts as they would be with `adds` (millicores or bytes) on top. */
export function QuotaWith({ adds }: { adds: Partial<Record<AmountKey, number>> }) {
  const { t } = useTranslation();
  const q = useQuota().data?.data;
  if (!q) return null;
  const gauges = (Object.keys(adds) as AmountKey[]).flatMap((key) => {
    const gauge = amountGauge(t, q, key);
    const [parse, format] = key === 'cpu' ? [parseCpu, formatCpu] : [parseMemory, formatMemory];
    const total = parse(gauge.used) + (adds[key] ?? NaN);
    return gauge.limit == null || Number.isNaN(total) ? [] : [{ ...gauge, used: format(total) }];
  });
  if (gauges.length === 0) return null;
  return (
    <div className="space-y-2 text-ink">
      <p className="text-sm font-semibold">{t('portal.create.quotaWith')}</p>
      <div className="flex flex-wrap gap-x-8 gap-y-3 *:w-40">
        {gauges.map((gauge) => (
          <Gauge key={gauge.label} {...gauge} />
        ))}
      </div>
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
