import type { TFunction } from 'i18next';
import type { User, WorkspaceTemplate } from '@/types';

/**
 * canOverrideField mirrors the webhook's override gate for DISPLAY:
 * a field is overridable when the template allows it AND the policy
 * does not restrict it away. An admin skips both lists, the template's
 * owner skips the template's only, like the webhook.
 * Shared by the creation dialog and the runtime settings tab so the
 * two surfaces can never grey out differently; enforcement stays
 * server-side (operator/pkg/policy.CheckOverrides).
 */
export function canOverrideField(
  field: string,
  opts: {
    isAdmin: boolean;
    /** The template names this user as the owner of its overrides. */
    ownsTemplate?: boolean;
    /** Template-level allow-list (WorkspaceTemplate.allowedOverrides). */
    templateAllows?: string[];
    /** Policy-level allow-list (QuotaStatus.allowedOverrides); undefined
     *  = the policy does not restrict overrides. */
    policyAllows?: string[];
  },
): boolean {
  if (opts.isAdmin) return true;
  const policyOK = !opts.policyAllows || opts.policyAllows.includes(field);
  return (opts.ownsTemplate || (opts.templateAllows?.includes(field) ?? false)) && policyOK;
}

/** What one user may override on workspaces of one template: the one
 * reading of the rights, for every section of every page. */
export function overrideRights(
  user: Pick<User, 'role' | 'username'> | null | undefined,
  template: Pick<WorkspaceTemplate, 'allowedOverrides' | 'overridesOwner'> | undefined,
  /** QuotaStatus.allowedOverrides. */
  policyAllows: string[] | undefined,
) {
  const isAdmin = user?.role === 'admin';
  const ownsTemplate = !!template?.overridesOwner && template.overridesOwner === user?.username;
  return {
    isAdmin,
    ownsTemplate,
    can: (field: string) =>
      canOverrideField(field, {
        isAdmin,
        ownsTemplate,
        templateAllows: template?.allowedOverrides,
        policyAllows,
      }),
  };
}

// Absent, null and empty collections are one value, and map keys have no
// order. For comparison only: what gets sent is never rewritten.
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.length > 0 ? value.map(canonical) : undefined;
  if (value === null || typeof value !== 'object') return value ?? undefined;
  const entries = Object.entries(value)
    .map(([key, v]) => [key, canonical(v)] as const)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

export const sameOverride = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The sections of a workspace: what a user reads for the override fields
 * that open each, in the order shown, and the id of its tab. A description
 * for display: what may be overridden stays the server's registry. */
export const RIGHT_GROUPS = [
  { id: 'resources', label: 'portal.runtime.resources', fields: ['resources'] },
  { id: 'schedule', label: 'portal.runtime.schedule', fields: ['schedule'] },
  {
    id: 'connection',
    label: 'portal.settingsTabConnection',
    fields: ['protocol', 'protocolParams'],
  },
  { id: 'env', label: 'portal.runtime.environment', fields: ['env'] },
  { id: 'metadata', label: 'portal.runtime.metadata', fields: ['metadata'] },
  { id: 'placement', label: 'portal.runtime.placement', fields: ['nodeSelector', 'tolerations'] },
] as const;

/** The override fields in words, each group once. */
export const rightLabels = (t: TFunction, allowed: readonly string[]): string[] => [
  ...RIGHT_GROUPS.flatMap(({ label, fields }) =>
    fields.some((field) => allowed.includes(field)) ? [t(label)] : [],
  ),
  // A field the groups do not name yet keeps its own name.
  ...allowed.filter(
    (field) => !RIGHT_GROUPS.some(({ fields }) => (fields as readonly string[]).includes(field)),
  ),
];
