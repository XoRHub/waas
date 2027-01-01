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
  /** null = emptied by the user: not to be filled again with the
   * template's, which applies all the same. */
  schedule: WorkspaceSchedule | null | undefined;
}

/** The same, as the API takes and stores it. */
export interface OverrideValues {
  env?: EnvVar[];
  nodeSelector?: Record<string, string>;
  tolerations?: Toleration[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  schedule?: WorkspaceSchedule;
  /** Not in the draft: the size has a state of its own. */
  resources?: Record<string, string>;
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
    // A row without a key is not a toleration yet, unless it tolerates
    // every taint: Kubernetes refuses it, and the desktop with it.
    // It refuses a value beside Exists just the same.
    values.tolerations = draft.tolerations
      .filter((tol) => tol.key || tol.operator === 'Exists')
      .map((tol) => (tol.operator === 'Exists' ? { ...tol, value: undefined } : tol));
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

/** What removes the stored values of the fields `removed` names: each one
 * empty, and only those that hold something. */
export const clearedOverrides = (
  stored: OverrideValues,
  removed: (field: string) => boolean,
): OverrideValues =>
  changedOverrides(
    { ...overrideValues(overrideDraft(), removed), ...(removed('resources') && { resources: {} }) },
    stored,
  );
