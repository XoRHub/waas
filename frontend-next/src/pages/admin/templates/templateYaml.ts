import i18n from '@/i18n';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import type { TemplateInput } from '@/hooks/useApi';
import { validateClaimSpec, validateWorkload } from './validate';

// The whole template as YAML is the payload the form saves, read back in
// the browser. The server drops a key it does not know without a word: the
// check below is what keeps a typo from being saved as "nothing".

/** A scalar (`!`: must be there), anything, a list, a free map, or the
 * keys of a mapping. */
type Shape =
  | 'string'
  | 'string!'
  | 'number'
  | 'number!'
  | 'boolean'
  | 'any'
  | readonly [Shape]
  | { readonly $map: Shape }
  | { readonly [key: string]: Shape };

const strings = { $map: 'string' } as const;
const sizing = { requests: strings, limits: strings } as const;

// Mirrors TemplateInput, down to where the Kubernetes passthroughs start
// (workload, env valueFrom, the claim spec): those are judged as the form
// judges them, then by the server.
const TEMPLATE: Shape = {
  name: 'string!',
  displayName: 'string!',
  description: 'string',
  logo: 'string',
  allowedGroups: ['string'],
  os: 'string!',
  image: 'string!',
  ...sizing,
  env: [{ name: 'string!', value: 'string', valueFrom: 'any' }],
  workload: 'any',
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

// An empty value (`key:`) reads as the key left out.
function check(value: unknown, shape: Shape, field: string): YamlIssue[] {
  if (value == null || shape === 'any') return [];
  if (typeof shape === 'string') {
    const type = shape.replace('!', '');
    return typeof value === type ? [] : [wrong(field, type)];
  }
  if (Array.isArray(shape)) {
    return Array.isArray(value)
      ? value.flatMap((item, i) => check(item, (shape as readonly [Shape])[0], `${field}[${i}]`))
      : [wrong(field, 'list')];
  }
  if (!isMapping(value)) return [wrong(field, 'mapping')];
  const at = (key: string) => (field ? `${field}.${key}` : key);
  if ('$map' in shape) {
    return Object.entries(value).flatMap(([key, v]) => check(v, shape.$map as Shape, at(key)));
  }
  const keys = shape as { readonly [key: string]: Shape };
  return [
    ...Object.entries(keys)
      .filter(([key, s]) => typeof s === 'string' && s.endsWith('!') && value[key] == null)
      .map(([key]) => say('required', { field: at(key) })),
    ...Object.entries(value).flatMap(([key, v]) =>
      key in keys ? check(v, keys[key], at(key)) : [say('unknownKey', { field: at(key) })],
    ),
  ];
}

/**
 * The check of a whole template typed as YAML: no key the form would not
 * know, no value of another type, and what the form itself refuses of the
 * workload and the claim spec. `fixedName`: a stored template keeps its name.
 */
export const templateValidator =
  (fixedName?: string) =>
  (value: unknown): YamlIssue[] => {
    if (!isMapping(value)) return [say('mustBeMapping', {})];
    const issues = check(value, TEMPLATE, '');
    if (issues.length > 0) return issues;
    const template = value as unknown as TemplateInput;
    return [
      ...(fixedName !== undefined && template.name !== fixedName
        ? [say('nameFixed', { name: fixedName })]
        : []),
      ...(template.workload == null ? [] : validateWorkload(template.workload)),
      ...validateClaimSpec(template.homeVolume?.volumeClaimTemplate?.spec),
    ];
  };

/** The template a YAML text says, or why it says none. */
export function readTemplate(
  text: string,
  validate: (value: unknown) => YamlIssue[],
): { template?: TemplateInput; issues: YamlIssue[] } {
  const { value, issues } = parseYaml(text, validate);
  if (issues.length > 0) return { issues };
  // The form reads a key left empty as one left out.
  const set = Object.entries(value as Record<string, unknown>).filter(([, v]) => v != null);
  return { template: Object.fromEntries(set) as unknown as TemplateInput, issues };
}
