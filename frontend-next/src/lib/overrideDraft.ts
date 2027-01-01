import { fromEnvRows, toEnvRows, type EnvRow } from '@/lib/envRows';
import { sameOverride } from '@/lib/overrides';
import type { EnvVar, Toleration, WorkspaceSchedule } from '@/types';

/** What the override sections of a workspace hold while they are edited,
 * the same at creation and in the settings. */
export interface OverrideDraft {
  envRows: EnvRow[];
  nodeSelector: Record<string, string>;
  tolerations: Toleration[];
  labels: Record<string, string>;
  annotations: Record<string, string>;
  schedule: WorkspaceSchedule | undefined;
}

/** The same, as the API takes and stores it. */
export interface OverrideValues {
  env?: EnvVar[];
  nodeSelector?: Record<string, string>;
  tolerations?: Toleration[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  schedule?: WorkspaceSchedule;
}

/** A change to a draft, or what makes it from the draft of the moment. */
export type OverrideChange = (
  change: Partial<OverrideDraft> | ((draft: OverrideDraft) => Partial<OverrideDraft>),
) => void;

/** The draft of what is stored: nothing, for a workspace to create. */
export const overrideDraft = (stored: OverrideValues = {}): OverrideDraft => ({
  envRows: toEnvRows(stored.env ?? []),
  nodeSelector: stored.nodeSelector ?? {},
  tolerations: stored.tolerations ?? [],
  labels: stored.labels ?? {},
  annotations: stored.annotations ?? {},
  schedule: stored.schedule,
});

/**
 * The values of a draft. A field `can` refuses is left out: what was
 * entered before a right was lost is not sent. A field it allows is always
 * there, empty when nothing is entered: what an update sends to clear it,
 * and what a creation leaves out (setOverrides).
 */
export function overrideValues(draft: OverrideDraft, can: (field: string) => boolean) {
  const values: OverrideValues = {};
  if (can('env')) values.env = fromEnvRows(draft.envRows);
  if (can('nodeSelector')) values.nodeSelector = draft.nodeSelector;
  if (can('tolerations')) {
    values.tolerations = draft.tolerations.filter((tol) =>
      Boolean(tol.key || tol.operator || tol.value || tol.effect),
    );
  }
  if (can('metadata')) {
    values.labels = draft.labels;
    values.annotations = draft.annotations;
  }
  if (can('schedule')) values.schedule = draft.schedule ?? {};
  return values;
}

const fields = (values: OverrideValues) =>
  Object.entries(values) as [keyof OverrideValues, never][];

/** The values that hold something: presence counts as an override, so a
 * creation sends no other. Never an empty schedule. */
export const setOverrides = (values: OverrideValues): OverrideValues =>
  Object.fromEntries(fields(values).filter(([, value]) => !sameOverride(value, undefined)));

// An absent operator means Equal.
const comparable = (field: keyof OverrideValues, value: OverrideValues[keyof OverrideValues]) =>
  field === 'tolerations'
    ? ((value ?? []) as Toleration[]).map((tol) => ({
        ...tol,
        operator: tol.operator === 'Equal' ? undefined : tol.operator,
      }))
    : value;

/** The values that differ from what is stored. A field sent replaces the
 * stored one wholesale: the others must stay out of an update. */
export const changedOverrides = (values: OverrideValues, stored: OverrideValues): OverrideValues =>
  Object.fromEntries(
    fields(values).filter(
      ([field, value]) => !sameOverride(comparable(field, value), comparable(field, stored[field])),
    ),
  );
