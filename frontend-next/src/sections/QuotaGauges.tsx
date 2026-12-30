import { useTranslation } from 'react-i18next';
import { useQuota } from '@/hooks/useApi';
import { parseCpu, parseMemory } from '@/lib/quantity';

const inCores = (q: string) => parseCpu(q) / 1000;
const inGi = (q: string) => parseMemory(q) / parseMemory('1Gi');

interface GaugeProps {
  label: string;
  used: string;
  /** Absent = unlimited. */
  limit?: string;
  parse: (q: string) => number;
  unit?: string;
}

const isFull = ({ used, limit, parse }: GaugeProps) => limit != null && parse(used) >= parse(limit);

const fillColor = (ratio: number) => {
  if (ratio >= 1) return 'bg-quota-4';
  if (ratio >= 0.85) return 'bg-quota-3';
  if (ratio >= 0.6) return 'bg-quota-2';
  return 'bg-quota-1';
};

function Gauge({ label, used, limit, parse, unit = '' }: GaugeProps) {
  const { t } = useTranslation();
  const max = limit == null ? NaN : parse(limit);
  const show = (q: string, suffix: string) => {
    const n = parse(q);
    // A quantity this parser does not know is shown as the server wrote it.
    return Number.isNaN(n) ? q : `${Math.round(n * 100) / 100}${suffix}`;
  };
  // The limit carries the unit for both, when it has one.
  const value = `${show(used, Number.isNaN(max) ? unit : '')} / ${
    limit == null ? t('portal.quotaUnlimited') : show(limit, unit)
  }`;
  const text = (
    <div className="flex flex-col text-sm sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-2">
      <span>{label}</span>
      <span className="font-semibold">{value}</span>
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
              className={`h-full ${fillColor(ratio)}`}
              style={{ width: `${Math.min(Math.max(ratio * segments - i, 0), 1) * 100}%` }}
            />
          </div>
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

  const count = (label: string, used: number, limit?: number): GaugeProps => ({
    label,
    used: String(used),
    limit: limit?.toString(),
    parse: Number,
  });
  const amount = (label: string, key: string, parse: GaugeProps['parse'], unit?: string) => ({
    label,
    used: q.used?.[key] ?? '0',
    limit: q.limits?.[key],
    parse,
    unit,
  });
  const workspaces = count(t('portal.quotaWorkspaces'), q.usedWorkspaces, q.maxWorkspaces);
  const running = count(t('portal.quotaRunning'), q.runningWorkspaces, q.maxRunningWorkspaces);
  // The server's number (same computation as the admission enforcement),
  // retained volumes included.
  const storage = amount(t('portal.quotaStorage'), 'storage', inGi, ' Gi');
  const memory = amount(t('portal.memory'), 'memory', inGi, ' Gi');
  const cpu = amount(t('portal.cpu'), 'cpu', inCores);

  return (
    <div className="w-full space-y-3 text-ink">
      <div className="grid grid-cols-3 gap-x-3.5 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-8 sm:*:w-40">
        {[workspaces, running, storage, memory, cpu].map((gauge) => (
          <Gauge key={gauge.label} {...gauge} />
        ))}
      </div>
      <p className="text-sm">
        {t('portal.quotaPolicy')} <span className="font-semibold">{q.policy}</span>
        {(q.retainedVolumes ?? 0) > 0 && (
          <>
            {' · '}
            {t('portal.quotaStorageRetained', {
              size: q.retainedStorage,
              count: q.retainedVolumes,
            })}
          </>
        )}
      </p>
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
