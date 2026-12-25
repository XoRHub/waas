import i18n from '@/i18n';
import type { YamlIssue } from '@/components/YamlEditor';

// Semantic validation of the workload YAML: must be a mapping, and kind
// (when present) must be one the CR accepts.
export function validateWorkload(value: unknown): YamlIssue[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ line: 0, message: 'workload must be a YAML mapping' }];
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind !== undefined && !['Deployment', 'StatefulSet', 'Pod'].includes(String(kind))) {
    return [
      { line: 0, message: `kind: must be Deployment, StatefulSet or Pod (got "${String(kind)}")` },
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
// judge, except the shape of those the General tab reads.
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
  const resources = spec.resources as { requests?: unknown } | null | undefined;
  const requests = resources?.requests as { storage?: unknown } | null | undefined;
  return [
    ...scalar(spec.storageClassName, 'storageClassName'),
    ...mapping(resources, 'resources'),
    ...mapping(requests, 'resources.requests'),
    ...scalar(requests?.storage, 'resources.requests.storage'),
  ];
}
