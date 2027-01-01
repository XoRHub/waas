import { useTranslation } from 'react-i18next';
import { KeyValueEditor } from '@/components/KeyValueEditor';
import type { NamespacePlaceholder, TemplateInput } from '@/hooks/useApi';
import { Field, FieldGroup } from './fields';

/** Workload placement: namespace pattern, namespace metadata + cleanup
 * policy. */
export function PlacementFieldset({
  placement,
  placeholders,
  onChange,
}: {
  placement: TemplateInput['placement'];
  placeholders: NamespacePlaceholder[];
  onChange: (placement: TemplateInput['placement']) => void;
}) {
  const { t } = useTranslation();

  return (
    <fieldset className="space-y-4 min-w-0">
      <legend className="mb-2 text-[17px] font-bold text-ink">
        {t('admin.templatesPage.placement')}
      </legend>
      <Field
        label={t('admin.templatesPage.placementPattern')}
        hint={t('admin.templatesPage.placementHint')}
      >
        <input
          className="field-sm max-w-sm font-mono"
          placeholder="waas-{user}"
          value={placement?.namespace ?? ''}
          onChange={(e) => onChange({ ...placement, namespace: e.target.value || undefined })}
        />
      </Field>
      {/* Contextual help straight from the naming engine (GET
            /meta/placeholders) — never a hand-maintained copy. */}
      {placeholders.length > 0 && (
        <div className="rounded-control bg-soft p-2 text-xs text-muted">
          <p className="mb-1 font-medium">{t('admin.templatesPage.placeholdersTitle')}</p>
          <ul className="space-y-0.5">
            {placeholders.map((ph) => (
              <li key={ph.token}>
                <span className="font-mono text-ink">{ph.token}</span> — {ph.description}{' '}
                <span className="text-muted">({ph.source})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FieldGroup label={t('admin.templatesPage.placementLabels')}>
        <KeyValueEditor
          value={placement?.namespaceLabels ?? {}}
          onChange={(m) =>
            // An emptied map leaves the CR entirely (never a persisted
            // {}), like the pattern's `|| undefined` above.
            onChange({
              ...placement,
              namespaceLabels: Object.keys(m).length > 0 ? m : undefined,
            })
          }
          keyPlaceholder={t('admin.templatesPage.placementMetaKey')}
          valuePlaceholder={t('admin.templatesPage.placementMetaValue')}
          addLabel={t('admin.templatesPage.placementAddLabel')}
        />
      </FieldGroup>
      <FieldGroup
        label={t('admin.templatesPage.placementAnnotations')}
        hint={t('admin.templatesPage.placementMetaHint')}
      >
        <KeyValueEditor
          value={placement?.namespaceAnnotations ?? {}}
          onChange={(m) =>
            onChange({
              ...placement,
              namespaceAnnotations: Object.keys(m).length > 0 ? m : undefined,
            })
          }
          keyPlaceholder={t('admin.templatesPage.placementMetaKey')}
          valuePlaceholder={t('admin.templatesPage.placementMetaValue')}
          addLabel={t('admin.templatesPage.placementAddAnnotation')}
        />
      </FieldGroup>
      <Field label={t('admin.templatesPage.placementCleanup')}>
        <select
          className="field-sm max-w-sm"
          value={placement?.cleanup ?? ''}
          onChange={(e) => onChange({ ...placement, cleanup: e.target.value || undefined })}
        >
          <option value="">Retain ({t('portal.protocolDefault')})</option>
          <option value="Retain">Retain</option>
          <option value="DeleteWhenEmpty">DeleteWhenEmpty</option>
        </select>
      </Field>
    </fieldset>
  );
}
