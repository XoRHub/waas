import i18n from '@/i18n';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import { K8S_NAME_PATTERN } from '@/lib/k8sName';
import { isMapping, requiredIssue, shapeIssues, type Keys } from '@/lib/yamlShape';
import type { CatalogImage } from '@/types';

/**
 * What the form of a catalog image holds: the PUT payload, and the name the
 * address of the PUT takes. The read-only projections of the listing
 * (templates, discovered, the sync status) are not part of it.
 */
export type ImageInput = Omit<
  CatalogImage,
  'templates' | 'discovered' | 'catalog' | 'catalogSource'
> & { catalog?: CatalogImage['catalogSource'] };

/**
 * The form of a listed image. `catalog` there is the read-only sync STATUS;
 * the editable sync source is echoed as `catalogSource`, and goes back under
 * the payload key `catalog`: a save keeps the source instead of wiping it.
 */
export function toInput(image: CatalogImage): ImageInput {
  const { templates: _t, discovered: _d, catalog: _c, catalogSource, ...input } = image;
  void _t;
  void _d;
  void _c;
  return catalogSource ? { ...input, catalog: catalogSource } : input;
}

/**
 * An image without what says nothing: here an empty text, list or mapping
 * is the key left out, for the server too. The fields of the form and the
 * keys of the scaffold are left empty that way.
 */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clean) as T;
  if (!isMapping(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, v]) => [key, clean(v)] as const)
      .filter(
        ([, v]) =>
          v != null &&
          v !== '' &&
          !(Array.isArray(v) && v.length === 0) &&
          !(isMapping(v) && Object.keys(v).length === 0),
      ),
  ) as T;
}

const size = { cpu: 'string', memory: 'string' } as const;
const ref = { name: 'string', key: 'string' } as const;

// Mirrors UpsertImageInput (api-server), whose decoder drops a key it does
// not know. Nothing below the top is required here: the scaffold the text
// starts from leaves those keys empty.
const IMAGE: Keys = {
  name: 'string!',
  displayName: 'string!',
  description: 'string',
  image: 'string',
  registry: 'string',
  tagPolicy: 'string',
  imagePullSecretRef: 'string',
  protocols: ['string!'],
  architectures: ['string!'],
  enabled: 'boolean',
  allowedGroups: ['string!'],
  defaults: size,
  min: size,
  max: size,
  catalog: {
    from: {
      url: 'string',
      configMapKeyRef: ref,
      secretKeyRef: ref,
      registryAPI: { type: 'string', url: 'string', channel: 'string' },
    },
    auth: { bearerToken: { secretRef: 'string' } },
  },
};

const say = (key: string, params: Record<string, string> = {}): YamlIssue => ({
  line: 0,
  message: i18n.t(`admin.imagesPage.yaml.${key}`, params),
});

const NAME = new RegExp(`^${K8S_NAME_PATTERN}$`);

/**
 * The check of a whole image typed as YAML: no key the form would not know,
 * no value of another type, and what the form itself cannot say: two
 * sources at once, or none. The rest is the server's to refuse, in its own
 * words. `fixedName`: a stored image keeps its name.
 */
export const imageValidator =
  (fixedName?: string) =>
  (value: unknown): YamlIssue[] => {
    if (!isMapping(value)) return [say('mustBeMapping')];
    const issues = shapeIssues(value, IMAGE);
    if (issues.length > 0) return issues;
    // Judged as it will be sent.
    const image = clean(value) as ImageInput;
    const from = image.catalog?.from ?? {};
    return [
      ...(fixedName !== undefined && image.name !== fixedName
        ? [say('nameFixed', { name: fixedName })]
        : []),
      // It ends up in the address of the save.
      ...(fixedName === undefined && !NAME.test(image.name) ? [say('nameInvalid')] : []),
      ...((image.image === undefined) === (image.registry === undefined)
        ? [say('oneOf', { fields: 'image, registry' })]
        : []),
      // Left out, the server would enable a stored image that was disabled.
      ...(fixedName !== undefined && image.enabled === undefined ? [requiredIssue('enabled')] : []),
      ...(image.catalog && Object.keys(from).length !== 1
        ? [
            say('oneOf', {
              fields: 'catalog.from: url, configMapKeyRef, secretKeyRef, registryAPI',
            }),
          ]
        : []),
      ...(
        [
          ['url', from.url !== undefined && !from.url.trim()],
          ['configMapKeyRef.name', from.configMapKeyRef && !from.configMapKeyRef.name],
          ['secretKeyRef.name', from.secretKeyRef && !from.secretKeyRef.name],
          ['secretKeyRef.key', from.secretKeyRef && !from.secretKeyRef.key],
          ['registryAPI.type', from.registryAPI && !from.registryAPI.type],
        ] as const
      ).flatMap(([field, missing]) => (missing ? [requiredIssue(`catalog.from.${field}`)] : [])),
      ...(image.catalog?.auth && from.url === undefined ? [say('authNeedsUrl')] : []),
    ];
  };

/** The image a YAML text says, or why it says none. */
export function readImage(
  text: string,
  validate: (value: unknown) => YamlIssue[],
): { value?: ImageInput; issues: YamlIssue[] } {
  const { value, issues } = parseYaml(text, validate);
  if (issues.length > 0) return { issues };
  const image = clean(value as Partial<ImageInput>);
  // Left out, a new image is enabled (a stored one is refused above).
  return { value: { ...image, enabled: image.enabled ?? true } as ImageInput, issues };
}
