import { useTranslation } from 'react-i18next';
import type { TemplateInput } from '@/hooks/useApi';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import type { DeploymentRecommendation } from '@/types';
import { GroupsPicker } from '@/components/GroupsPicker';
import { CatalogImageField } from './CatalogImageField';
import { field } from './fields';
import { setHomeVolumeKey } from './homeVolume';

/**
 * Name + display name: the always-visible identity header ABOVE the
 * dialog's section tabs. Both are required — kept out of any tab so
 * native validation always reaches a visible control.
 */
export function IdentityHeader({
  input,
  isNew,
  onPatch,
}: {
  input: TemplateInput;
  isNew: boolean;
  onPatch: (patch: Partial<TemplateInput>) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {t('admin.templatesPage.name')}
        </span>
        <input
          className={field}
          value={input.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          disabled={!isNew}
          pattern={K8S_NAME_PATTERN}
          required
        />
      </label>
      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {t('admin.templatesPage.displayName')}
        </span>
        <input
          className={field}
          value={input.displayName}
          onChange={(e) => onPatch({ displayName: e.target.value })}
          required
        />
      </label>
    </div>
  );
}

/**
 * The General section of the template editor: the OS, the home volume
 * (size, storage class, mount path: three keys of the homeVolume block,
 * whose other keys an edit carries untouched), then the
 * catalog-assisted image field full-width — its picker and search list
 * don't fit a half column — and the free-text description.
 */
export function IdentityFields({
  input,
  onPatch,
  onProtocols,
  onApplyRecommendation,
  onArchitectures,
  onIdentity,
}: {
  input: TemplateInput;
  onPatch: (patch: Partial<TemplateInput>) => void;
  /** See CatalogImageField.onProtocols. */
  onProtocols?: (imageProtocols: string[]) => void;
  /** See CatalogImageField.onApplyRecommendation. */
  onApplyRecommendation?: (recommended: DeploymentRecommendation, imageProtocols: string[]) => void;
  /** See CatalogImageField.onArchitectures. */
  onArchitectures?: (architectures: string[]) => void;
  /** See CatalogImageField.onIdentity. */
  onIdentity?: (displayName: string, description: string) => void;
}) {
  const { t } = useTranslation();
  const claim = input.homeVolume?.volumeClaimTemplate?.spec;
  // An emptied input unsets its key: no "" reaches the API (an empty
  // storage class is not the cluster default on a PVC).
  const setHome = (path: string[], text: string) =>
    onPatch({ homeVolume: setHomeVolumeKey(input.homeVolume, path, text || undefined) });

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {t('admin.templatesPage.os')}
          </span>
          <select
            className={field}
            value={input.os}
            onChange={(e) => onPatch({ os: e.target.value })}
          >
            <option value="linux">Linux</option>
            <option value="windows">Windows</option>
          </select>
        </label>
      </div>

      <fieldset className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
          {t('admin.templatesPage.homeVolumeGroup')}
        </legend>
        <label className="block">
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {t('admin.templatesPage.homeSize')}
          </span>
          <input
            className={field}
            value={claim?.resources?.requests?.storage ?? ''}
            onChange={(e) =>
              setHome(
                ['volumeClaimTemplate', 'spec', 'resources', 'requests', 'storage'],
                e.target.value,
              )
            }
          />
        </label>
        <label className="block">
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {t('admin.templatesPage.storageClass')}
          </span>
          <input
            className={field}
            value={claim?.storageClassName ?? ''}
            onChange={(e) =>
              setHome(['volumeClaimTemplate', 'spec', 'storageClassName'], e.target.value)
            }
            placeholder={t('admin.templatesPage.storageClassDefault')}
          />
        </label>
        <label className="block">
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {t('admin.templatesPage.homeMountPath')}
          </span>
          <input
            className={`${field} font-mono`}
            value={input.homeVolume?.mountPath ?? ''}
            onChange={(e) => setHome(['mountPath'], e.target.value)}
            placeholder={
              input.protocols?.some((p) => p.name === 'kasmvnc')
                ? '/home/kasm-user'
                : '/home/waas_user'
            }
          />
          <span className="mt-0.5 block text-xs text-slate-400 dark:text-slate-500">
            {t('admin.templatesPage.homeMountPathHint')}
          </span>
        </label>
      </fieldset>

      <CatalogImageField
        image={input.image}
        onChange={(image) => onPatch({ image })}
        onProtocols={onProtocols}
        onApplyRecommendation={onApplyRecommendation}
        onArchitectures={onArchitectures}
        onIdentity={onIdentity}
      />

      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {t('admin.templatesPage.logo')}
        </span>
        <input
          className={field}
          value={input.logo ?? ''}
          onChange={(e) => onPatch({ logo: e.target.value })}
          placeholder={t('admin.templatesPage.logoHint')}
        />
      </label>

      <GroupsPicker
        value={input.allowedGroups ?? []}
        // Empty list = no restriction: leave the key off the payload.
        onChange={(groups) => onPatch({ allowedGroups: groups.length > 0 ? groups : undefined })}
        hint={t('admin.templatesPage.allowedGroupsHint')}
      />

      <label className="block">
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {t('admin.templatesPage.description')}
        </span>
        <textarea
          className={field}
          value={input.description}
          onChange={(e) => onPatch({ description: e.target.value })}
          rows={2}
        />
      </label>
    </>
  );
}
