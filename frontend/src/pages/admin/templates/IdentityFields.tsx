import { useTranslation } from 'react-i18next';
import type { TemplateInput } from '@/hooks/useApi';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { HOME_MOUNT_PATH_PATTERN } from './validate';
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
  defaultHome,
  confirmEphemeral,
  claimLocked,
  onPatch,
  onProtocols,
  onApplyRecommendation,
  onArchitectures,
  onIdentity,
}: {
  input: TemplateInput;
  /** Where the home volume lands when the mount path is left empty. */
  defaultHome: string;
  /** The stored template keeps a persistent home: dropping it deletes
   *  data, so it asks first. */
  confirmEphemeral: boolean;
  /** The PVC spec YAML does not parse: size and class wait for it, an
   *  edit here would have to overwrite the admin's text. */
  claimLocked?: boolean;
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
  // A windows VM always boots with its volume (webhook-enforced).
  const windows = input.os === 'windows';
  const persistent = windows || input.homeVolume?.enabled !== false;
  const setPersistent = (on: boolean) => {
    if (!on && confirmEphemeral && !window.confirm(t('admin.templatesPage.homeDisableConfirm'))) {
      return;
    }
    // Unset means persistent: true is never written.
    onPatch({
      homeVolume: setHomeVolumeKey(input.homeVolume, ['enabled'], on ? undefined : false),
    });
  };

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
            onChange={(e) =>
              onPatch({
                os: e.target.value,
                ...(e.target.value === 'windows' && {
                  homeVolume: setHomeVolumeKey(input.homeVolume, ['enabled'], undefined),
                }),
              })
            }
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
        {!windows && (
          <label className="col-span-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={persistent}
              onChange={(e) => setPersistent(e.target.checked)}
            />
            <span className="text-sm text-slate-600 dark:text-slate-300">
              {t('admin.templatesPage.homePersistent')}
            </span>
          </label>
        )}
        {persistent ? (
          <>
            <label className="block">
              <span className="text-sm text-slate-600 dark:text-slate-300">
                {t('admin.templatesPage.homeSize')}
              </span>
              <input
                className={field}
                value={claim?.resources?.requests?.storage ?? ''}
                disabled={claimLocked}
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
                disabled={claimLocked}
                onChange={(e) =>
                  setHome(['volumeClaimTemplate', 'spec', 'storageClassName'], e.target.value)
                }
                placeholder={t('admin.templatesPage.storageClassDefault')}
              />
            </label>
            {claimLocked && (
              <p className="col-span-2 text-xs text-amber-700 dark:text-amber-300">
                {t('admin.templatesPage.homeClaimSpecLocked')}
              </p>
            )}
          </>
        ) : (
          <>
            <p role="alert" className="col-span-2 text-xs text-amber-700 dark:text-amber-300">
              {t('admin.templatesPage.homeEphemeralWarning')}
            </p>
            <label className="block">
              <span className="text-sm text-slate-600 dark:text-slate-300">
                {t('admin.templatesPage.homeSizeLimit')}
              </span>
              <input
                className={field}
                value={input.homeVolume?.emptyDir?.sizeLimit ?? ''}
                onChange={(e) => setHome(['emptyDir', 'sizeLimit'], e.target.value)}
              />
            </label>
            <label className="block">
              <span className="text-sm text-slate-600 dark:text-slate-300">
                {t('admin.templatesPage.homeMedium')}
              </span>
              <select
                className={field}
                value={input.homeVolume?.emptyDir?.medium ?? ''}
                onChange={(e) => setHome(['emptyDir', 'medium'], e.target.value)}
              >
                <option value="">{t('admin.templatesPage.homeMediumDisk')}</option>
                <option value="Memory">{t('admin.templatesPage.homeMediumMemory')}</option>
              </select>
            </label>
          </>
        )}
        <label className="block">
          <span className="text-sm text-slate-600 dark:text-slate-300">
            {t('admin.templatesPage.homeMountPath')}
          </span>
          <input
            className={`${field} font-mono`}
            value={input.homeVolume?.mountPath ?? ''}
            onChange={(e) => setHome(['mountPath'], e.target.value)}
            pattern={HOME_MOUNT_PATH_PATTERN}
            title={t('admin.templatesPage.homeMountPathInvalid')}
            placeholder={defaultHome}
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
