import { useTranslation } from 'react-i18next';
import type { TemplateInput } from '@/hooks/useApi';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { HOME_MOUNT_PATH_PATTERN } from './validate';
import type { DeploymentRecommendation } from '@/types';
import { CatalogImageField, type PickedImage } from './CatalogImageField';
import { Field } from './fields';
import { setHomeVolumeKey } from './homeVolume';

/**
 * The General tab of the template editor: the catalog-assisted image
 * field, the OS, what names and describes the template, then the home
 * volume (size, storage class, mount path: three keys of the homeVolume
 * block, whose other keys an edit carries untouched).
 */
export function IdentityFields({
  input,
  isNew,
  part,
  defaultHome,
  confirmEphemeral,
  claimLocked,
  onPatch,
  onProtocols,
  onApplyRecommendation,
  onArchitectures,
  onIdentity,
  picked,
  onPicked,
}: {
  input: TemplateInput;
  /** The name of a stored template is fixed. */
  isNew: boolean;
  /** One half alone, where the creation asks for them in two steps: what
   *  names the template, or its home volume. Absent: both. */
  part?: 'identity' | 'home';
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
  /** See CatalogImageField.picked. */
  picked?: PickedImage;
  onPicked?: () => void;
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

  const identity = (
    <>
      <CatalogImageField
        image={input.image}
        onChange={(image) => onPatch({ image })}
        onProtocols={onProtocols}
        onApplyRecommendation={onApplyRecommendation}
        onArchitectures={onArchitectures}
        onIdentity={onIdentity}
        picked={picked}
        onPicked={onPicked}
      />

      <Field label={t('admin.templatesPage.os')}>
        <select
          className="field max-w-sm"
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
      </Field>
      <Field label={t('admin.templatesPage.displayName')}>
        <input
          className="field max-w-sm"
          value={input.displayName}
          onChange={(e) => onPatch({ displayName: e.target.value })}
          required
        />
      </Field>
      <Field
        label={t('admin.templatesPage.name')}
        hint={t(`admin.templatesPage.${isNew ? 'nameHintNew' : 'nameHint'}`)}
      >
        <input
          className="field max-w-sm font-mono"
          value={input.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          disabled={!isNew}
          pattern={K8S_NAME_PATTERN}
          required
        />
      </Field>
      <Field label={t('admin.templatesPage.description')}>
        <textarea
          className="field"
          value={input.description}
          onChange={(e) => onPatch({ description: e.target.value })}
          rows={2}
        />
      </Field>
      <Field label={t('admin.templatesPage.logo')}>
        <input
          className="field max-w-sm"
          value={input.logo ?? ''}
          onChange={(e) => onPatch({ logo: e.target.value })}
          placeholder={t('admin.templatesPage.logoHint')}
        />
      </Field>
    </>
  );
  const home = (
    <fieldset className="min-w-0 space-y-4 border-t border-line pt-5">
      <legend className="text-[17px] font-bold text-ink">
        {t('admin.templatesPage.homeVolumeGroup')}
      </legend>
      {!windows && (
        <label className="flex items-center gap-2 sm:ml-[12.5rem]">
          <input
            type="checkbox"
            checked={persistent}
            onChange={(e) => setPersistent(e.target.checked)}
          />
          <span className="text-sm text-ink">{t('admin.templatesPage.homePersistent')}</span>
        </label>
      )}
      {persistent ? (
        <>
          <Field label={t('admin.templatesPage.homeSize')}>
            <input
              className="field max-w-sm"
              value={claim?.resources?.requests?.storage ?? ''}
              disabled={claimLocked}
              onChange={(e) =>
                setHome(
                  ['volumeClaimTemplate', 'spec', 'resources', 'requests', 'storage'],
                  e.target.value,
                )
              }
            />
          </Field>
          <Field label={t('admin.templatesPage.storageClass')}>
            <input
              className="field max-w-sm"
              value={claim?.storageClassName ?? ''}
              disabled={claimLocked}
              onChange={(e) =>
                setHome(['volumeClaimTemplate', 'spec', 'storageClassName'], e.target.value)
              }
              placeholder={t('admin.templatesPage.storageClassDefault')}
            />
          </Field>
          {claimLocked && (
            <p className="text-xs text-wait-fg">{t('admin.templatesPage.homeClaimSpecLocked')}</p>
          )}
        </>
      ) : (
        <>
          <p role="alert" className="text-xs text-wait-fg">
            {t('admin.templatesPage.homeEphemeralWarning')}
          </p>
          <Field label={t('admin.templatesPage.homeSizeLimit')}>
            <input
              className="field max-w-sm"
              value={input.homeVolume?.emptyDir?.sizeLimit ?? ''}
              onChange={(e) => setHome(['emptyDir', 'sizeLimit'], e.target.value)}
            />
          </Field>
          <Field label={t('admin.templatesPage.homeMedium')}>
            <select
              className="field max-w-sm"
              value={input.homeVolume?.emptyDir?.medium ?? ''}
              onChange={(e) => setHome(['emptyDir', 'medium'], e.target.value)}
            >
              <option value="">{t('admin.templatesPage.homeMediumDisk')}</option>
              <option value="Memory">{t('admin.templatesPage.homeMediumMemory')}</option>
            </select>
          </Field>
        </>
      )}
      <Field
        label={t('admin.templatesPage.homeMountPath')}
        hint={t('admin.templatesPage.homeMountPathHint')}
      >
        <input
          className="field max-w-sm font-mono"
          value={input.homeVolume?.mountPath ?? ''}
          onChange={(e) => setHome(['mountPath'], e.target.value)}
          pattern={HOME_MOUNT_PATH_PATTERN}
          title={t('admin.templatesPage.homeMountPathInvalid')}
          placeholder={defaultHome}
        />
      </Field>
    </fieldset>
  );
  return (
    <>
      {part !== 'home' && identity}
      {part !== 'identity' && home}
    </>
  );
}
