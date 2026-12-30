import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TemplateInput } from '@/hooks/useApi';
import type { ProtocolMeta } from '@/types';
import { fieldSm } from './fields';

type ImageProfile = NonNullable<TemplateInput['imageProfile']>;

// The CR bounds of a profile uid/gid (operator/pkg/protocolrules).
const MAX_ID = 2147483647;

/**
 * The template's imageProfile: what its image expects where the
 * protocol drivers assume their default image. An empty field is unset;
 * an entirely empty block leaves the CR (undefined, never a persisted
 * {}). The server stays the gate (same rules as the admission webhook);
 * the native constraints only catch typos before the round trip.
 * What the inputs offer follows the served facts of the template's
 * protocols (defaultUser, readsProfileIdentity), the ones the webhook
 * gates the block on; a cached body without them offers the bare field.
 */
export function ImageProfileFieldset({
  imageProfile,
  protocols = [],
  onChange,
}: {
  imageProfile: TemplateInput['imageProfile'];
  /** The template's declared protocols, as /meta/protocols serves them. */
  protocols?: ProtocolMeta[];
  onChange: (imageProfile: TemplateInput['imageProfile']) => void;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const idHintId = useId();
  const defaultsId = useId();
  const withDefaultUser = protocols.filter((p) => p.defaultUser);
  // Any reader is enough (the webhook's rule). A stored value stays
  // reachable without one: the server refuses it, so it must be clearable.
  const showIds =
    protocols.some((p) => p.readsProfileIdentity) ||
    imageProfile?.uid !== undefined ||
    imageProfile?.gid !== undefined;

  const patch = (p: Partial<ImageProfile>) => {
    const next: ImageProfile = { ...imageProfile, ...p };
    for (const key of Object.keys(next) as (keyof ImageProfile)[]) {
      if (next[key] === undefined) delete next[key];
    }
    onChange(Object.keys(next).length > 0 ? next : undefined);
  };
  const idInput = (key: 'uid' | 'gid', label: string) => (
    <label className="block">
      <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <input
        type="number"
        className={`${fieldSm} font-mono`}
        aria-describedby={idHintId}
        min={1}
        max={MAX_ID}
        step={1}
        placeholder="1000"
        value={imageProfile?.[key] ?? ''}
        onChange={(e) =>
          patch({ [key]: e.target.value === '' ? undefined : Number(e.target.value) })
        }
      />
    </label>
  );

  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
        {t('admin.templatesPage.imageProfile')}
      </legend>
      <div className="grid grid-cols-3 gap-3">
        <label className="block">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {t('admin.templatesPage.imageProfileUser')}
          </span>
          <input
            className={`${fieldSm} font-mono`}
            pattern="[^\s:]{1,64}"
            maxLength={64}
            aria-describedby={withDefaultUser.length > 1 ? `${hintId} ${defaultsId}` : hintId}
            placeholder={withDefaultUser.length === 1 ? withDefaultUser[0].defaultUser : undefined}
            value={imageProfile?.user ?? ''}
            onChange={(e) => patch({ user: e.target.value || undefined })}
          />
        </label>
        {showIds && idInput('uid', t('admin.templatesPage.imageProfileUid'))}
        {showIds && idInput('gid', t('admin.templatesPage.imageProfileGid'))}
      </div>
      <p id={hintId} className="text-xs text-slate-400 dark:text-slate-500">
        {t('admin.templatesPage.imageProfileHint')}
      </p>
      {withDefaultUser.length > 1 && (
        <p id={defaultsId} className="text-xs text-slate-400 dark:text-slate-500">
          {t('admin.templatesPage.imageProfileDefaultUsers', {
            list: withDefaultUser
              .map((p) =>
                t('admin.templatesPage.imageProfileDefaultUserEntry', {
                  protocol: p.name,
                  user: p.defaultUser,
                }),
              )
              .join('; '),
          })}
        </p>
      )}
      {showIds && (
        <p id={idHintId} className="text-xs text-slate-400 dark:text-slate-500">
          {t('admin.templatesPage.imageProfileIdHint')}
        </p>
      )}
    </fieldset>
  );
}
