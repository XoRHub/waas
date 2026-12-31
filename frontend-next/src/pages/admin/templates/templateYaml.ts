import i18n from '@/i18n';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import type { TemplateInput } from '@/hooks/useApi';
import { duplicateNames, readRows, type Workload } from './sidecars';
import { validateClaimSpec, validateWorkload } from './validate';

// The whole template as YAML is the payload the form saves, read back in
// the browser. Outside homeVolume, the server drops a key it does not know
// without a word: the check below keeps a typo from being saved as
// "nothing", down to where the Kubernetes passthroughs start.

/** A scalar (`!`: must be there, a text not empty), anything, a list, or the
 * keys of a mapping (`$map`: what its other keys hold, none without it). */
type Shape =
  | 'string'
  | 'string!'
  | 'number'
  | 'number!'
  | 'boolean'
  | 'any'
  | readonly [Shape]
  | { readonly [key: string]: Shape };
type Keys = { readonly [key: string]: Shape };

const strings = { $map: 'string' } as const;
const sizing = { requests: strings, limits: strings } as const;
// What the form asks of a container; its other fields are the server's.
const containers = [{ $map: 'any', name: 'string!', image: 'string!' }] as const;

// Mirrors TemplateInput, down to the Kubernetes passthroughs (`any`: the
// blocks of the workload, env valueFrom, the claim spec). Inside those the
// server still drops an unknown key, but in the claim spec, where it refuses.
const TEMPLATE: Keys = {
  name: 'string!',
  displayName: 'string!',
  description: 'string',
  logo: 'string',
  allowedGroups: ['string'],
  os: 'string!',
  image: 'string!',
  ...sizing,
  env: [{ name: 'string!', value: 'string', valueFrom: 'any' }],
  // The keys of WorkspaceWorkload (operator/api/v1alpha2).
  workload: {
    kind: 'any',
    securityContext: 'any',
    podSecurityContext: 'any',
    volumes: 'any',
    volumeMounts: 'any',
    sidecars: containers,
    initContainers: containers,
    nodeSelector: 'any',
    tolerations: 'any',
    serviceAccountName: 'any',
    labels: 'any',
    annotations: 'any',
  },
  protocols: [
    {
      name: 'string!',
      port: 'number!',
      default: 'boolean',
      params: strings,
      userParams: ['string'],
      credentialsSecretRef: 'string',
      exposeAudioPort: 'boolean',
      config: 'string',
      options: strings,
      agent: { enabled: 'boolean', resources: sizing, files: { maxUploadSize: 'string' } },
    },
  ],
  overrides: { allowedFields: ['string'], owner: 'string' },
  schedule: { timezone: 'string', uptime: ['string'], downtime: ['string'] },
  placement: {
    namespace: 'string',
    namespaceLabels: strings,
    namespaceAnnotations: strings,
    cleanup: 'string',
    podSecurity: { enforce: 'string', warn: 'string', audit: 'string' },
  },
  homeVolume: {
    enabled: 'boolean',
    emptyDir: { medium: 'string', sizeLimit: 'string' },
    mountPath: 'string',
    volumeClaimTemplate: { metadata: { labels: strings, annotations: strings }, spec: 'any' },
  },
  imageProfile: { user: 'string', uid: 'number', gid: 'number' },
};

const say = (key: string, params: Record<string, string>): YamlIssue => ({
  line: 0,
  message: i18n.t(`admin.templatesPage.yaml.${key}`, params),
});
const wrong = (field: string, type: string) =>
  say('wrongType', { field, type: i18n.t(`admin.templatesPage.yaml.types.${type}`) });
const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const at = (field: string, key: string) => (field ? `${field}.${key}` : key);
/** What a key of a mapping holds: undefined for one it does not know. */
const shapeOf = (keys: Keys, key: string): Shape | undefined =>
  key !== '$map' && Object.hasOwn(keys, key) ? keys[key] : keys.$map;

// An empty value (`key:`) reads as the key left out; an empty list item has
// no such reading, it would be sent as null.
function check(value: unknown, shape: Shape, field: string): YamlIssue[] {
  if (value == null || shape === 'any') return [];
  if (typeof shape === 'string') {
    const type = shape.replace('!', '');
    if (typeof value !== type || (type === 'number' && !Number.isFinite(value))) {
      return [wrong(field, type)];
    }
    return shape === 'string!' && value === '' ? [say('required', { field })] : [];
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return [wrong(field, 'list')];
    return value.flatMap((item: unknown, i) =>
      item == null
        ? [say('emptyItem', { field: `${field}[${i}]` })]
        : check(item, (shape as readonly [Shape])[0], `${field}[${i}]`),
    );
  }
  if (!isMapping(value)) return [wrong(field, 'mapping')];
  const keys = shape as Keys;
  return [
    ...Object.entries(keys)
      .filter(([key, s]) => typeof s === 'string' && s.endsWith('!') && value[key] == null)
      .map(([key]) => say('required', { field: at(field, key) })),
    ...Object.entries(value).flatMap(([key, v]) => {
      const s = shapeOf(keys, key);
      return s ? check(v, s, at(field, key)) : [say('unknownKey', { field: at(field, key) })];
    }),
  ];
}

/** A checked value without its keys left empty, as far as the shape goes:
 * sent as null, they would say something else than the form shows. */
function prune(value: unknown, shape: Shape | undefined): unknown {
  if (shape === undefined || typeof shape === 'string') return value;
  if (Array.isArray(shape)) {
    return (value as unknown[]).map((item) => prune(item, (shape as readonly [Shape])[0]));
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v != null)
      .map(([key, v]) => [key, prune(v, shapeOf(shape as Keys, key))]),
  );
}

// `<<` merges nothing here: it would be saved as a key of that name.
const merges = (value: unknown, field: string): YamlIssue[] =>
  Array.isArray(value)
    ? value.flatMap((item, i) => merges(item, `${field}[${i}]`))
    : isMapping(value)
      ? Object.entries(value).flatMap(([key, v]) =>
          key === '<<' ? [say('mergeKey', { field: at(field, key) })] : merges(v, at(field, key)),
        )
      : [];

/**
 * The check of a whole template typed as YAML: no key the form would not
 * know, no value of another type, and what the form itself refuses: of the
 * workload, its containers and the claim spec, and what it does not offer
 * on windows. `fixedName`: a stored template keeps its name.
 */
export const templateValidator =
  (fixedName?: string) =>
  (value: unknown): YamlIssue[] => {
    if (!isMapping(value)) return [say('mustBeMapping', {})];
    const issues = [...merges(value, ''), ...check(value, TEMPLATE, '')];
    if (issues.length > 0) return issues;
    // Judged as it will be read: a key left empty is one left out.
    const template = prune(value, TEMPLATE) as TemplateInput;
    const workload = (template.workload ?? {}) as Workload;
    const windows = (field: string) => say('notOnWindows', { field });
    return [
      ...(fixedName !== undefined && template.name !== fixedName
        ? [say('nameFixed', { name: fixedName })]
        : []),
      ...validateWorkload(workload),
      ...[...duplicateNames(readRows(workload))].map((name) => ({
        line: 0,
        message: `${name}: ${i18n.t('admin.templatesPage.sidecarDuplicateName')}`,
      })),
      ...validateClaimSpec(template.homeVolume?.volumeClaimTemplate?.spec),
      ...(template.os === 'windows'
        ? [
            ...(template.protocols ?? []).flatMap((p, i) =>
              p.agent ? [windows(`protocols[${i}].agent`)] : [],
            ),
            ...(template.homeVolume?.enabled === false ? [windows('homeVolume.enabled')] : []),
          ]
        : []),
    ];
  };

/** The template a YAML text says, or why it says none. */
export function readTemplate(
  text: string,
  validate: (value: unknown) => YamlIssue[],
): { template?: TemplateInput; issues: YamlIssue[] } {
  const { value, issues } = parseYaml(text, validate);
  if (issues.length > 0) return { issues };
  return { template: prune(value, TEMPLATE) as TemplateInput, issues };
}
