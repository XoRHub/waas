import { useTranslation } from 'react-i18next';
import { KeyValueEditor } from '@/components/KeyValueEditor';
import type { TemplateInput } from '@/hooks/useApi';
import { YamlEditor } from '@/components/YamlEditor';
import { setHomeVolumeKey } from './homeVolume';
import { validateClaimSpec } from './validate';

/**
 * The home PVC's claim template: its metadata (labels/annotations,
 * typically Longhorn recurring-job enrollment) and its whole spec as
 * YAML. Size and storage class are also edited in IdentityFields;
 * TemplateDialog owns the spec text and keeps both sides in step (see
 * setHomeVolumeKey for what an edit keeps and drops).
 */
export function HomeVolumeFieldset({
  homeVolume,
  onChange,
  specText,
  onSpecText,
  specError,
}: {
  homeVolume: TemplateInput['homeVolume'];
  onChange: (homeVolume: TemplateInput['homeVolume']) => void;
  specText: string;
  onSpecText: (text: string) => void;
  specError: string;
}) {
  const { t } = useTranslation();

  const metadata = homeVolume?.volumeClaimTemplate?.metadata;
  const patch = (side: 'labels' | 'annotations', m: Record<string, string>) =>
    onChange(
      setHomeVolumeKey(
        homeVolume,
        ['volumeClaimTemplate', 'metadata', side],
        Object.keys(m).length > 0 ? m : undefined,
      ),
    );

  return (
    <>
      <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
          {t('admin.templatesPage.homeVolume')}
        </legend>
        <div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {t('admin.templatesPage.homeVolumeLabels')}
          </span>
          <div className="mt-1">
            <KeyValueEditor
              value={metadata?.labels ?? {}}
              onChange={(m) => patch('labels', m)}
              keyPlaceholder={t('admin.templatesPage.placementMetaKey')}
              valuePlaceholder={t('admin.templatesPage.placementMetaValue')}
              addLabel={t('admin.templatesPage.placementAddLabel')}
            />
          </div>
        </div>
        <div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {t('admin.templatesPage.homeVolumeAnnotations')}
          </span>
          <div className="mt-1">
            <KeyValueEditor
              value={metadata?.annotations ?? {}}
              onChange={(m) => patch('annotations', m)}
              keyPlaceholder={t('admin.templatesPage.placementMetaKey')}
              valuePlaceholder={t('admin.templatesPage.placementMetaValue')}
              addLabel={t('admin.templatesPage.placementAddAnnotation')}
            />
          </div>
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500">
          {t('admin.templatesPage.homeVolumeHint')}
        </p>
      </fieldset>
      <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
          {t('admin.templatesPage.homeClaimSpec')}
        </legend>
        <p className="text-xs text-slate-400 dark:text-slate-500">
          {t('admin.templatesPage.homeClaimSpecHint')}
        </p>
        <YamlEditor value={specText} onChange={onSpecText} rows={10} validate={validateClaimSpec} />
        {specError && <p className="text-sm text-red-600">{specError}</p>}
      </fieldset>
    </>
  );
}
