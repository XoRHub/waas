import { useTranslation } from 'react-i18next';
import { ButtonSwitch } from '@/components/ButtonSwitch';
import { GroupsPicker, toggleGroup } from '@/components/GroupsPicker';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { protocolLabel } from '@/lib/viewers/registry';
import type { ProtocolMeta } from '@/types';
import { FIELD_HINT, FIELD_LABEL, FIELD_ROW, Field, FieldGroup } from '../templates/fields';
import type { ImageInput } from './imageYaml';

// The blocks of the image form: its steps and its tabs lay the same ones
// out. None keeps state: each shows facets of `input` and reports edits
// through `onPatch`. A field emptied keeps its key, empty: what is sent
// leaves those out (clean).

type Catalog = NonNullable<ImageInput['catalog']>;
type Props = { input: ImageInput; onPatch: (patch: Partial<ImageInput>) => void };

// CatalogRegistryAPITypes (operator/api): no route serves them.
const REGISTRY_TYPES: Record<string, string> = { kasm: 'Kasm', linuxserver: 'LinuxServer' };
const TAG_POLICIES = ['digest', 'tag', 'any'];
const ARCHITECTURES = ['amd64', 'arm64'];

/** Known choices, then the ones a stored image holds beyond them: shown,
 * so that they can be seen and dropped. */
const withStored = (known: string[], stored: string[]) => [...new Set([...known, ...stored])];

/** Where the list of a catalog is read from, as one choice. */
const sourceOf = (catalog?: Catalog) => {
  const from = catalog?.from;
  if (!from) return 'none';
  if (from.registryAPI) return `registry:${from.registryAPI.type}`;
  if (from.configMapKeyRef) return 'configMap';
  return from.secretKeyRef ? 'secret' : 'url';
};

function Checks({
  options,
  value,
  onChange,
  label = (option) => option,
}: {
  options: string[];
  value: string[];
  onChange: (value: string[]) => void;
  label?: (option: string) => string;
}) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {options.map((option) => (
        <label key={option} className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={value.includes(option)}
            onChange={() => onChange(toggleGroup(value, option))}
          />
          {label(option)}
        </label>
      ))}
    </div>
  );
}

/** One image or a catalog, its reference, the list of a catalog and the
 * secret of the registry. */
export function SourceFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.imagesPage.${key}`, params ?? {});
  const catalogKind = input.registry !== undefined;
  const { catalog } = input;
  const source = sourceOf(catalog);
  const registryAPI = catalog?.from.registryAPI;
  const sourceLabel = (kind: string) =>
    kind.startsWith('registry:')
      ? tp('source.registry', { type: REGISTRY_TYPES[kind.slice(9)] ?? kind.slice(9) })
      : tp(`source.${kind}`);

  // One source at a time: what the other kinds held goes with them.
  const setSource = (kind: string) =>
    onPatch({
      catalog:
        kind === 'none'
          ? undefined
          : {
              from: kind.startsWith('registry:')
                ? { registryAPI: { type: kind.slice(9) } }
                : kind === 'configMap'
                  ? { configMapKeyRef: { name: '' } }
                  : kind === 'secret'
                    ? { secretKeyRef: { name: '', key: '' } }
                    : { url: '' },
            },
    });
  const setFrom = (from: Catalog['from']) => onPatch({ catalog: { ...catalog, from } });
  const text = (
    label: string,
    value: string | undefined,
    onChange: (value: string) => void,
    props: { required?: boolean; hint?: string; placeholder?: string } = {},
  ) => (
    <Field label={label} hint={props.hint}>
      <input
        className="field font-mono"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        required={props.required}
        placeholder={props.placeholder}
      />
    </Field>
  );

  return (
    <>
      <div className={FIELD_ROW}>
        {/* The switch is the group of that name. */}
        <span aria-hidden="true" className={FIELD_LABEL}>
          {tp('kind')}
        </span>
        <ButtonSwitch
          label={tp('kind')}
          options={[
            { value: 'image', label: tp('kindImage') },
            { value: 'catalog', label: tp('kindCatalog') },
          ]}
          value={catalogKind ? 'catalog' : 'image'}
          // What was typed follows: one of the two, never both.
          onChange={(kind) =>
            onPatch(
              kind === 'catalog'
                ? { registry: input.image ?? '', image: undefined }
                : { image: input.registry ?? '', registry: undefined },
            )
          }
        />
        <p className={FIELD_HINT}>{tp(catalogKind ? 'kindCatalogHint' : 'kindImageHint')}</p>
      </div>
      {catalogKind
        ? text(tp('registry'), input.registry, (registry) => onPatch({ registry }), {
            required: true,
            hint: tp('registryHint'),
            placeholder: 'registry.example.com/desktops',
          })
        : text(tp('reference'), input.image, (image) => onPatch({ image }), {
            required: true,
            placeholder: 'registry.example.com/desktops/ubuntu:24.04',
          })}
      {/* The server ignores the list of a single image: one stored there
          still shows, to be seen and dropped. */}
      {(catalogKind || catalog) && (
        <>
          <Field label={tp('listSource')} hint={tp('listSourceHint')}>
            <select
              className="field max-w-sm"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              {withStored(
                ['none', 'url', 'configMap', 'secret', 'registry:kasm', 'registry:linuxserver'],
                [source],
              ).map((kind) => (
                <option key={kind} value={kind}>
                  {sourceLabel(kind)}
                </option>
              ))}
            </select>
          </Field>
          {catalog && source === 'url' && (
            <>
              {text(tp('listUrl'), catalog.from.url, (url) => setFrom({ url: url.trim() }), {
                required: true,
                placeholder: 'https://example.com/catalog.yaml',
              })}
              {text(
                tp('bearerSecret'),
                catalog.auth?.bearerToken?.secretRef,
                (secretRef) =>
                  onPatch({ catalog: { ...catalog, auth: { bearerToken: { secretRef } } } }),
                { hint: tp('bearerSecretHint') },
              )}
            </>
          )}
          {catalog && source === 'configMap' && (
            <>
              {text(
                tp('listName'),
                catalog.from.configMapKeyRef?.name,
                (name) => setFrom({ configMapKeyRef: { ...catalog.from.configMapKeyRef, name } }),
                { required: true },
              )}
              {text(
                tp('listKey'),
                catalog.from.configMapKeyRef?.key,
                (key) =>
                  setFrom({
                    configMapKeyRef: { name: catalog.from.configMapKeyRef?.name ?? '', key },
                  }),
                { hint: tp('listKeyDefault') },
              )}
            </>
          )}
          {catalog && source === 'secret' && (
            <>
              {text(
                tp('listName'),
                catalog.from.secretKeyRef?.name,
                (name) =>
                  setFrom({ secretKeyRef: { key: catalog.from.secretKeyRef?.key ?? '', name } }),
                { required: true },
              )}
              {text(
                tp('listKey'),
                catalog.from.secretKeyRef?.key,
                (key) =>
                  setFrom({ secretKeyRef: { name: catalog.from.secretKeyRef?.name ?? '', key } }),
                { required: true },
              )}
            </>
          )}
          {registryAPI && (
            <>
              {text(
                tp('listUrl'),
                registryAPI.url,
                (url) => setFrom({ registryAPI: { ...registryAPI, url } }),
                { hint: tp('listUrlDefault') },
              )}
              {text(
                tp('channel'),
                registryAPI.channel,
                (channel) => setFrom({ registryAPI: { ...registryAPI, channel } }),
                { hint: tp('channelHint') },
              )}
            </>
          )}
        </>
      )}
      {text(
        tp('pullSecret'),
        input.imagePullSecretRef,
        (imagePullSecretRef) => onPatch({ imagePullSecretRef }),
        { hint: tp('pullSecretHint') },
      )}
    </>
  );
}

/** What names the image, and what it can serve. */
export function DescriptionFields({
  input,
  onPatch,
  isNew,
  meta,
  protocolMissing,
}: Props & {
  /** The name of a stored image is fixed. */
  isNew: boolean;
  meta: ProtocolMeta[] | undefined;
  /** A save was held back for want of a protocol. */
  protocolMissing: boolean;
}) {
  const { t } = useTranslation();
  const protocols = input.protocols ?? [];
  return (
    <>
      <Field label={t('admin.imagesPage.displayName')}>
        <input
          className="field max-w-sm"
          value={input.displayName}
          onChange={(e) => onPatch({ displayName: e.target.value })}
          required
        />
      </Field>
      <Field
        label={t('admin.imagesPage.name')}
        hint={t(`admin.imagesPage.${isNew ? 'nameHintNew' : 'nameHint'}`)}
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
      <Field label={t('admin.imagesPage.description')}>
        <textarea
          className="field"
          value={input.description ?? ''}
          onChange={(e) => onPatch({ description: e.target.value })}
          rows={2}
        />
      </Field>
      <FieldGroup label={t('governance.protocols')} hint={t('admin.imagesPage.protocolsHint')}>
        <Checks
          // The ones a desktop of the cluster can serve.
          options={withStored(
            (meta ?? []).filter((m) => m.inClusterOs?.length).map((m) => m.name),
            protocols,
          )}
          value={protocols}
          onChange={(next) => onPatch({ protocols: next })}
          label={protocolLabel}
        />
        {protocolMissing && protocols.length === 0 && (
          <p role="alert" className="mt-1 text-sm text-danger">
            {t('admin.imagesPage.protocolRequired')}
          </p>
        )}
      </FieldGroup>
      <Field label={t('admin.imagesPage.tagPolicy')}>
        <select
          className="field max-w-sm"
          value={input.tagPolicy ?? ''}
          onChange={(e) => onPatch({ tagPolicy: e.target.value })}
        >
          <option value="">
            {t(
              `admin.imagesPage.tag.${input.registry !== undefined ? 'defaultCatalog' : 'defaultImage'}`,
            )}
          </option>
          {withStored(TAG_POLICIES, input.tagPolicy ? [input.tagPolicy] : []).map((policy) => (
            <option key={policy} value={policy}>
              {TAG_POLICIES.includes(policy) ? t(`admin.imagesPage.tag.${policy}`) : policy}
            </option>
          ))}
        </select>
      </Field>
      <FieldGroup
        label={t('admin.imagesPage.architectures')}
        hint={t('admin.imagesPage.architecturesHint')}
      >
        <Checks
          options={withStored(ARCHITECTURES, input.architectures ?? [])}
          value={input.architectures ?? []}
          onChange={(architectures) => onPatch({ architectures })}
        />
      </FieldGroup>
    </>
  );
}

/** Whether it can be used, and by whom. */
export function AccessFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('admin.imagesPage.enabled')} hint={t('admin.imagesPage.enabledHint')}>
        <input
          type="checkbox"
          role="switch"
          className="switch justify-self-start"
          checked={input.enabled}
          onChange={(e) => onPatch({ enabled: e.target.checked })}
        />
      </Field>
      <GroupsPicker
        value={input.allowedGroups ?? []}
        onChange={(allowedGroups) => onPatch({ allowedGroups })}
        hint={t('admin.imagesPage.groupsHint')}
      />
    </>
  );
}

const SIZES = [
  ['defaults', 'sizeDefault'],
  ['min', 'sizeMin'],
  ['max', 'sizeMax'],
] as const;

/** The size its workspaces start with, and the bounds they keep. */
export function SizeFields({ input, onPatch }: Props) {
  const { t } = useTranslation();
  return (
    <>
      {SIZES.map(([key, label]) => (
        <FieldGroup
          key={key}
          label={t(`admin.imagesPage.${label}`)}
          hint={key === 'defaults' ? t('admin.imagesPage.sizeDefaultHint') : undefined}
        >
          <div className="grid max-w-sm grid-cols-2 gap-3">
            {(['cpu', 'memory'] as const).map((resource) => (
              <label key={resource} className="block">
                <span className="text-xs text-muted">{t(`portal.${resource}`)}</span>
                <input
                  className="field-sm mt-0.5 font-mono"
                  value={input[key]?.[resource] ?? ''}
                  placeholder={resource === 'cpu' ? '2' : '4Gi'}
                  onChange={(e) =>
                    onPatch({ [key]: { ...input[key], [resource]: e.target.value } })
                  }
                />
              </label>
            ))}
          </div>
        </FieldGroup>
      ))}
      <p className="text-xs text-muted">{t('admin.imagesPage.sizeHint')}</p>
    </>
  );
}
