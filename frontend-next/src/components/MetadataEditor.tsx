import { useTranslation } from 'react-i18next';
import { KeyValueEditor } from '@/components/KeyValueEditor';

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
    <div className="space-y-2">
      <span className="text-xs text-slate-500 dark:text-slate-400">
        {t('portal.runtime.labels')}
      </span>
      <KeyValueEditor
        value={labels}
        onChange={onLabelsChange}
        disabled={disabled}
        keyPlaceholder={t('portal.runtime.metaKey')}
        valuePlaceholder={t('portal.runtime.metaValue')}
        addLabel={t('portal.runtime.addLabel')}
      />
      <span className="block pt-1 text-xs text-slate-500 dark:text-slate-400">
        {t('portal.runtime.annotations')}
      </span>
      <KeyValueEditor
        value={annotations}
        onChange={onAnnotationsChange}
        disabled={disabled}
        keyPlaceholder={t('portal.runtime.metaKey')}
        valuePlaceholder={t('portal.runtime.metaValue')}
        addLabel={t('portal.runtime.addAnnotation')}
      />
      <p className="text-xs text-slate-400 dark:text-slate-500">
        {t('portal.runtime.metadataHint')}
      </p>
    </div>
  );
}
