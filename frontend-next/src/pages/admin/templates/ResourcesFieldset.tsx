import { useTranslation } from 'react-i18next';
import type { TemplateInput } from '@/hooks/useApi';
import { fieldSm } from './fields';

/** CPU/memory requests and limits (quantity strings, CR passthrough). */
export function ResourcesFieldset({
  requests,
  limits,
  onPatch,
  compact = false,
  placeholders,
}: {
  requests: TemplateInput['requests'];
  limits: TemplateInput['limits'];
  onPatch: (patch: Partial<TemplateInput>) => void;
  /** One row of four inputs, without fieldset border and legend (the
   * caller labels it): limits first, the ones a policy may require. */
  compact?: boolean;
  /** What an empty input falls back on, shown as its placeholder. */
  placeholders?: Pick<TemplateInput, 'requests' | 'limits'>;
}) {
  const { t } = useTranslation();
  const values = { requests, limits };

  const input = (kind: 'requests' | 'limits', res: 'cpu' | 'memory') => (
    <input
      className={compact ? `${fieldSm} font-mono` : fieldSm}
      value={values[kind]?.[res] ?? ''}
      // Compact is for sidecars: 500m / 1Gi would read as suggested sizes.
      placeholder={
        placeholders?.[kind]?.[res] ?? (compact ? undefined : res === 'cpu' ? '500m' : '1Gi')
      }
      onChange={(e) => {
        const next = { ...values[kind] };
        if (e.target.value === '') delete next[res];
        else next[res] = e.target.value;
        onPatch({ [kind]: next } as Partial<TemplateInput>);
      }}
    />
  );

  if (compact) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(['limits', 'requests'] as const).flatMap((kind) =>
          (['cpu', 'memory'] as const).map((res) => (
            <label key={`${kind}-${res}`} className="block">
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {kind} {res}
              </span>
              {input(kind, res)}
            </label>
          )),
        )}
      </div>
    );
  }

  return (
    <fieldset className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
        {t('admin.templatesPage.resources')}
      </legend>
      <div className="grid grid-cols-2 gap-3">
        {(['requests', 'limits'] as const).map((kind) => (
          // A group per column: its name tells the two cpu / memory apart.
          <div key={kind} role="group" aria-label={kind} className="space-y-2">
            <p aria-hidden="true" className="text-xs uppercase text-slate-400">
              {kind}
            </p>
            {(['cpu', 'memory'] as const).map((res) => (
              <label key={res} className="block">
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{res}</span>
                {input(kind, res)}
              </label>
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
