import { useTranslation } from 'react-i18next';
import { KeyValueEditor } from '@/components/KeyValueEditor';
import { FieldGroup } from '@/pages/admin/templates/fields';

/** Labels and annotations overrides. The row editors hold drafts: key this
 *  component to re-seed them. */
export function MetadataEditor({
  labels,
  onLabelsChange,
  annotations,
  onAnnotationsChange,
  disabled,
}: {
  labels: Record<string, string>;
  onLabelsChange: (labels: Record<string, string>) => void;
  annotations: Record<string, string>;
  onAnnotationsChange: (annotations: Record<string, string>) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <FieldGroup label={t('portal.runtime.labels')}>
        <KeyValueEditor
          value={labels}
          onChange={onLabelsChange}
          disabled={disabled}
          keyPlaceholder={t('portal.runtime.metaKey')}
          valuePlaceholder={t('portal.runtime.metaValue')}
          addLabel={t('portal.runtime.addLabel')}
        />
      </FieldGroup>
      <FieldGroup label={t('portal.runtime.annotations')}>
        <KeyValueEditor
          value={annotations}
          onChange={onAnnotationsChange}
          disabled={disabled}
          keyPlaceholder={t('portal.runtime.metaKey')}
          valuePlaceholder={t('portal.runtime.metaValue')}
          addLabel={t('portal.runtime.addAnnotation')}
        />
      </FieldGroup>
      <p className="text-hint text-muted">{t('portal.runtime.metadataHint')}</p>
    </div>
  );
}
