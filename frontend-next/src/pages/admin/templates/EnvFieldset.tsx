import { useTranslation } from 'react-i18next';
import type { TemplateEnvVar } from '@/types';
import { fieldSm } from './fields';

/** Env vars of the template (literal or Secret-backed, CR passthrough). */
export function EnvFieldset({
  env,
  onChange,
  suggestions,
  onAdopt,
  valuePlaceholders,
  bare = false,
}: {
  env: TemplateEnvVar[] | undefined;
  onChange: (env: TemplateEnvVar[]) => void;
  /** Catalog-recommended vars without a default: rendered greyed and
   * inert (never part of the template) until adopted with a click. */
  suggestions?: { name: string; description?: string }[];
  onAdopt?: (name: string) => void;
  /** Per-name placeholder for the value input (hint descriptions). */
  valuePlaceholders?: Record<string, string>;
  /** No border, small label, no hint (the caller's own): for a block nested in another bordered one. */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const vars = env ?? [];

  return (
    // min-w-0 overrides the fieldset default min-inline-size:
    // min-content — the nowrap (truncate) suggestion text would
    // otherwise widen the whole fieldset to the untruncated line and
    // push the dialog into horizontal scroll.
    <fieldset className={`min-w-0 space-y-2 ${bare ? '' : 'rounded-lg border border-line p-3'}`}>
      <legend
        className={bare ? 'text-xs font-medium text-muted' : 'px-1 text-sm font-medium text-ink'}
      >
        {t('admin.templatesPage.env')}
      </legend>
      {!bare && <p className="text-xs text-muted">{t('admin.templatesPage.envHint')}</p>}
      {vars.map((v, i) => (
        <EnvRow
          key={i}
          env={v}
          valuePlaceholder={valuePlaceholders?.[v.name]}
          onChange={(next) => onChange(vars.map((e, j) => (j === i ? next : e)))}
          onRemove={() => onChange(vars.filter((_, j) => j !== i))}
        />
      ))}
      {(suggestions ?? []).map((s) => (
        <button
          key={s.name}
          type="button"
          onClick={() => onAdopt?.(s.name)}
          title={
            s.description
              ? `${s.description}\n\n${t('admin.templatesPage.envSuggestionTooltip')}`
              : t('admin.templatesPage.envSuggestionTooltip')
          }
          className="flex w-full flex-col gap-0.5 rounded-md border border-dashed border-line-strong px-2 py-1.5 text-left opacity-50 transition-opacity hover:opacity-100"
        >
          <span className="flex w-full items-center gap-2">
            <span className="min-w-0 truncate font-mono text-xs text-ink">{s.name}</span>
            <span className="ml-auto shrink-0 text-xs font-medium text-primary">
              + {t('admin.templatesPage.envSuggestionAdopt')}
            </span>
          </span>
          {s.description && (
            <span className="block w-full truncate text-xs text-muted">{s.description}</span>
          )}
        </button>
      ))}
      {(suggestions?.length ?? 0) > 0 && (
        <p className="text-xs text-muted">{t('admin.templatesPage.envSuggestionHint')}</p>
      )}
      <button
        type="button"
        onClick={() => onChange([...vars, { name: '', value: '' }])}
        className="text-sm text-primary hover:underline"
      >
        + {t('admin.templatesPage.addEnv')}
      </button>
    </fieldset>
  );
}

// One env row: literal value or Secret reference — matching corev1.EnvVar,
// so what the form writes is exactly what the CR stores.
function EnvRow({
  env,
  valuePlaceholder,
  onChange,
  onRemove,
}: {
  env: TemplateEnvVar;
  valuePlaceholder?: string;
  onChange: (env: TemplateEnvVar) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const fromSecret = !!env.valueFrom?.secretKeyRef;

  return (
    <div className="flex items-end gap-2">
      <label className="block flex-1">
        <span className="text-xs text-muted">name</span>
        <input
          className={fieldSm}
          value={env.name}
          onChange={(e) => onChange({ ...env, name: e.target.value })}
          required
        />
      </label>
      <label className="flex items-center gap-1 pb-2 text-xs text-muted">
        <input
          type="checkbox"
          checked={fromSecret}
          onChange={(e) =>
            onChange(
              e.target.checked
                ? { name: env.name, valueFrom: { secretKeyRef: { name: '', key: '' } } }
                : { name: env.name, value: '' },
            )
          }
        />
        {t('admin.templatesPage.fromSecret')}
      </label>
      {fromSecret ? (
        <>
          <label className="block flex-1">
            <span className="text-xs text-muted">secret</span>
            <input
              className={fieldSm}
              value={env.valueFrom?.secretKeyRef?.name ?? ''}
              onChange={(e) =>
                onChange({
                  ...env,
                  valueFrom: {
                    secretKeyRef: {
                      name: e.target.value,
                      key: env.valueFrom?.secretKeyRef?.key ?? '',
                    },
                  },
                })
              }
              required
            />
          </label>
          <label className="block flex-1">
            <span className="text-xs text-muted">key</span>
            <input
              className={fieldSm}
              value={env.valueFrom?.secretKeyRef?.key ?? ''}
              onChange={(e) =>
                onChange({
                  ...env,
                  valueFrom: {
                    secretKeyRef: {
                      name: env.valueFrom?.secretKeyRef?.name ?? '',
                      key: e.target.value,
                    },
                  },
                })
              }
              required
            />
          </label>
        </>
      ) : (
        <label className="block flex-1">
          <span className="text-xs text-muted">value</span>
          <input
            className={fieldSm}
            value={env.value ?? ''}
            placeholder={valuePlaceholder}
            onChange={(e) => onChange({ ...env, value: e.target.value })}
          />
        </label>
      )}
      <button type="button" onClick={onRemove} className="pb-2 text-sm text-danger hover:underline">
        ✕
      </button>
    </div>
  );
}
