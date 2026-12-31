import { useTranslation } from 'react-i18next';
import { YamlEditor } from '@/components/YamlEditor';
import { validateWorkload } from './validate';

/**
 * Advanced workload editor. Edited as YAML text; TemplateEditor owns
 * the text state and converts it back to the structured value at
 * submit time. A section of the Advanced tab.
 */
export function WorkloadSection({
  text,
  onChange,
  error,
}: {
  text: string;
  onChange: (text: string) => void;
  error: string;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-1 flex-col gap-2">
      <h2 className="text-[17px] font-bold text-ink">{t('admin.templatesPage.workload')}</h2>
      <p className="text-xs text-muted">{t('admin.templatesPage.workloadHint')}</p>
      <YamlEditor value={text} onChange={onChange} rows={14} fill validate={validateWorkload} />
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
