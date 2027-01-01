import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ResourceSlider } from '@/components/ResourceSlider';
import { displayCpu, displayMemory, showSizing } from '@/lib/quantity';
import {
  CPU_STEP,
  MEM_STEP,
  parseSizing,
  withSidecars,
  type QuotaShare,
  type Sizes,
  type SliderBounds,
  type templateSizeIssue,
} from '@/lib/sizing';
import { FieldGroup } from '@/pages/admin/templates/fields';
import { QuotaShares } from '@/sections/QuotaGauges';
import type { CatalogImage, QuotaStatus } from '@/types';

const KINDS = [
  { kind: 'cpu', step: CPU_STEP, display: (n: number) => `${displayCpu(n)} vCPU` },
  { kind: 'memory', step: MEM_STEP, display: displayMemory },
] as const;

/** The size of a workspace and what it leaves of the quota: the same at
 * creation and in the settings. */
export function SizeSection({
  fixed,
  custom,
  onCustom,
  templateSize,
  templateIssue,
  size,
  bounds,
  onSize,
  image,
  quota,
  shares,
  sidecars,
  stopped,
}: {
  /** In place of the choice, without the right to make it. */
  fixed?: string;
  custom: boolean;
  onCustom: (custom: boolean) => void;
  templateSize: { cpu?: string; memory?: string };
  /** Why it cannot be chosen. */
  templateIssue?: ReturnType<typeof templateSizeIssue>;
  /** The size in force: the sliders' own when custom. */
  size: Sizes;
  bounds: Record<keyof Sizes, SliderBounds>;
  onSize: (change: Partial<Sizes>) => void;
  image?: CatalogImage;
  quota?: QuotaStatus;
  shares: Partial<Record<keyof Sizes, QuotaShare>>;
  sidecars: Sizes;
  /** It does not count in the quota yet. */
  stopped?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const name = useId();
  const counted = withSidecars(size, sidecars);
  const limits = [image?.max, quota?.perWorkspace].map((max) => parseSizing(max ?? {}));
  const caps = KINDS.flatMap(({ kind, display }) => {
    const known = limits.map((limit) => limit[kind]).filter((n) => !Number.isNaN(n));
    return known.length > 0 ? [display(Math.min(...known))] : [];
  });
  const choice = (value: boolean, label: string, hint: string, disabled = false) => (
    <label className={`flex items-start gap-2 text-sm ${disabled ? 'text-muted' : 'text-ink'}`}>
      <input
        type="radio"
        name={name}
        className="focus-ring mt-0.5 size-4 shrink-0"
        checked={custom === value}
        disabled={disabled}
        onChange={() => onCustom(value)}
      />
      <span>
        {label}
        {hint && <span className="block text-muted">{hint}</span>}
      </span>
    </label>
  );
  return (
    <div className="space-y-5">
      <FieldGroup label={t('portal.size.label')}>
        {fixed ? (
          <p className="text-sm text-muted">{fixed}</p>
        ) : (
          <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {choice(
              false,
              t('portal.size.template'),
              templateIssue ? t(`portal.size.${templateIssue}`) : showSizing(templateSize),
              !!templateIssue,
            )}
            {choice(true, t('portal.size.custom'), t('portal.size.customHint'))}
          </div>
        )}
      </FieldGroup>
      {!fixed &&
        custom &&
        KINDS.map(({ kind, step, display }) => (
          <ResourceSlider
            key={kind}
            label={t(`portal.${kind}`)}
            value={size[kind]}
            bounds={bounds[kind]}
            step={step}
            display={display}
            onChange={(value) => onSize({ [kind]: value })}
          />
        ))}
      {caps.length > 0 && (
        <p className="text-sm text-muted">
          {t('portal.size.cap', { size: new Intl.ListFormat(i18n.language).format(caps) })}
        </p>
      )}
      <QuotaShares
        rows={KINDS.flatMap(({ kind, display }) => {
          const share = shares[kind];
          return share
            ? [{ ...share, label: t(`portal.${kind}`), own: counted[kind], display }]
            : [];
        })}
        hint={
          <>
            <p>
              {t('portal.size.hint')}
              {stopped && ` ${t('portal.size.stopped')}`}
            </p>
            {/* They are in the bars and in the server's verdict, not in the sliders. */}
            {(sidecars.cpu > 0 || sidecars.memory > 0) && (
              <p>
                {t('portal.size.sidecars', {
                  size: KINDS.map(({ kind, display }) => display(sidecars[kind])).join(', '),
                })}
              </p>
            )}
          </>
        }
      />
    </div>
  );
}
