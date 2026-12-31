import i18n from '@/i18n';
import { parseYaml, type YamlIssue } from '@/components/YamlEditor';
import type { TemplateInput } from '@/hooks/useApi';
import { isMapping, prune, shapeIssues, type Keys } from '@/lib/yamlShape';
import { duplicateNames, readRows, type Workload } from './sidecars';
import { validateClaimSpec, validateWorkload } from './validate';

// The whole template as YAML is the payload the form saves, read back in
// the browser (see yamlShape). Outside homeVolume, the server drops a key it
// does not know without a word, down to where the Kubernetes passthroughs
// start.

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
    const issues = shapeIssues(value, TEMPLATE);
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
): { value?: TemplateInput; issues: YamlIssue[] } {
  const { value, issues } = parseYaml(text, validate);
  if (issues.length > 0) return { issues };
  return { value: prune(value, TEMPLATE) as TemplateInput, issues };
}
