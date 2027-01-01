import type { TFunction } from 'i18next';

/**
 * canOverrideField mirrors the webhook's override gate for DISPLAY:
 * a field is overridable when the template allows it AND the policy
 * does not restrict it away (admins bypass both, like the webhook).
 * Shared by the creation dialog and the runtime settings tab so the
 * two surfaces can never grey out differently; enforcement stays
 * server-side (operator/pkg/policy.CheckOverrides).
 */
export function canOverrideField(
  field: string,
  opts: {
    isAdmin: boolean;
    /** Template-level allow-list (WorkspaceTemplate.allowedOverrides). */
    templateAllows?: string[];
    /** Policy-level allow-list (QuotaStatus.allowedOverrides); undefined
     *  = the policy does not restrict overrides. */
    policyAllows?: string[];
  },
): boolean {
  if (opts.isAdmin) return true;
  const policyOK = !opts.policyAllows || opts.policyAllows.includes(field);
  return (opts.templateAllows?.includes(field) ?? false) && policyOK;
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

/** What a user reads for the override fields that open it, in the order
 * shown. A label for display: what may be overridden stays the server's
 * registry. */
export const RIGHT_GROUPS: readonly (readonly [label: string, fields: readonly string[]])[] = [
  ['portal.runtime.resources', ['resources']],
  ['portal.runtime.schedule', ['schedule']],
  ['portal.settingsTabConnection', ['protocol', 'protocolParams']],
  ['portal.runtime.environment', ['env']],
  ['portal.runtime.metadata', ['metadata']],
  ['portal.runtime.placement', ['nodeSelector', 'tolerations']],
];

/** The override fields in words, each group once. */
export const rightLabels = (t: TFunction, allowed: readonly string[]): string[] => [
  ...RIGHT_GROUPS.flatMap(([label, fields]) =>
    fields.some((field) => allowed.includes(field)) ? [t(label)] : [],
  ),
  // A field the groups do not name yet keeps its own name.
  ...allowed.filter((field) => !RIGHT_GROUPS.some(([, fields]) => fields.includes(field))),
];
