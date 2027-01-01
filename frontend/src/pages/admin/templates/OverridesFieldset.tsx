import { useTranslation } from 'react-i18next';
import type { OverrideFieldMeta, TemplateInput } from '@/hooks/useApi';
import { Field } from './fields';

/**
 * User-override delegation: which fields workspace owners may override,
 * plus the optional owner expression. The checkbox list comes from the
 * server registry (single source shared with the policy editor and the
 * enforcement) — no local copy of the field list.
 */
export function OverridesFieldset({
  overrides,
  fields,
  onChange,
}: {
  overrides: TemplateInput['overrides'];
  fields: OverrideFieldMeta[];
  onChange: (overrides: TemplateInput['overrides']) => void;
}) {
  const { t } = useTranslation();

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-[17px] font-bold text-ink">
        {t('admin.templatesPage.overrides')}
      </legend>
      <p className="mb-2 text-xs text-muted">{t('admin.templatesPage.overridesHint')}</p>
      <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
        {fields.map(({ name: f, description }) => (
          <label
            key={f}
            title={description}
            className="flex items-center gap-1.5 text-sm text-muted"
          >
            <input
              type="checkbox"
              checked={overrides?.allowedFields?.includes(f) ?? false}
              onChange={(e) => {
                const next = new Set(overrides?.allowedFields ?? []);
                if (e.target.checked) next.add(f);
                else next.delete(f);
                onChange({ ...overrides, allowedFields: [...next] });
              }}
            />
            <span className="font-mono text-xs">{f}</span>
          </label>
        ))}
      </div>
      <div className="mt-4">
        <Field label={t('admin.templatesPage.overridesOwner')}>
          <input
            className="field max-w-sm"
            value={overrides?.owner ?? ''}
            onChange={(e) => onChange({ ...overrides, owner: e.target.value })}
          />
        </Field>
      </div>
    </fieldset>
  );
}
