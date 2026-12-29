import i18n from '@/i18n';
import type { YamlIssue } from '@/components/YamlEditor';

// homeVolume.mountPath's CRD pattern, for the input's `pattern` attribute:
// implicitly anchored, and `/` escaped as the `v` flag requires in a class.
export const HOME_MOUNT_PATH_PATTERN = '/[^\\0]+[^\\/\\0]';

// Semantic validation of the workload YAML: must be a mapping, and kind
// (when present) must be one the CR accepts.
export function validateWorkload(value: unknown): YamlIssue[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ line: 0, message: i18n.t('admin.templatesPage.workloadMustBeMapping') }];
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind !== undefined && !['Deployment', 'StatefulSet', 'Pod'].includes(String(kind))) {
    return [
      {
        line: 0,
        message: i18n.t('admin.templatesPage.workloadKindInvalid', { kind: String(kind) }),
      },
    ];
  }
  return [];
}

// Shape-only check: a mapping (or empty).
const mappingOrEmpty =
  (messageKey: string, field?: string) =>
  (value: unknown): YamlIssue[] => {
    if (value === undefined || value === null) return [];
    if (typeof value !== 'object' || Array.isArray(value)) {
      return [{ line: 0, message: i18n.t(messageKey, { field }) }];
    }
    return [];
  };

// The clipboard-DLP key rejection of the kasmvnc entry's config stays
// webhook-only: its error message is already explicit.
export const validateKasmVNCConfig = mappingOrEmpty(
  'admin.templatesPage.kasmvncConfigMustBeMapping',
);

const claimSpecMapping = mappingOrEmpty('admin.templatesPage.homeClaimSpecMustBeMapping');

// The home PVC spec is passed through as is, its fields being the server's to
// judge, except the shape of those the General tab reads and the resource
// names, a free map where a typo would otherwise only surface on save.
export function validateClaimSpec(value: unknown): YamlIssue[] {
  const issues = claimSpecMapping(value);
  if (issues.length > 0 || !value) return issues;
  const spec = value as Record<string, unknown>;
  const mapping = (v: unknown, field: string) =>
    mappingOrEmpty('admin.templatesPage.homeClaimSpecFieldMustBeMapping', field)(v);
  const scalar = (v: unknown, field: string): YamlIssue[] =>
    typeof v === 'object' && v !== null
      ? [
          {
            line: 0,
            message: i18n.t('admin.templatesPage.homeClaimSpecFieldMustBeScalar', { field }),
          },
        ]
      : [];
  const resources = spec.resources as { requests?: unknown; limits?: unknown } | null | undefined;
  const onlyStorage = (v: unknown, field: string): YamlIssue[] =>
    Object.keys(typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {})
      .filter((key) => key !== 'storage')
      .map((key) => ({
        line: 0,
        message: i18n.t('admin.templatesPage.homeClaimSpecUnknownResource', { field, key }),
      }));
  const requests = resources?.requests as { storage?: unknown } | null | undefined;
  return [
    ...scalar(spec.storageClassName, 'storageClassName'),
    ...mapping(resources, 'resources'),
    ...mapping(requests, 'resources.requests'),
    ...scalar(requests?.storage, 'resources.requests.storage'),
    ...mapping(resources?.limits, 'resources.limits'),
    ...onlyStorage(requests, 'resources.requests'),
    ...onlyStorage(resources?.limits, 'resources.limits'),
  ];
}
