import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyValueEditor, addButton, removeButton, rowInput } from '@/components/KeyValueEditor';
import { ResourceSlider } from '@/components/ResourceSlider';
import { ScheduleEditor } from '@/components/ScheduleEditor';
import { TabbedPanels, type PanelTab } from '@/components/TabbedPanels';
import { runtimeSections } from '@/dialogs/runtimeSections';
import { useCatalog, useQuota, useTemplates, type UpdateOverridesInput } from '@/hooks/useApi';
import { canOverrideField, sameOverride } from '@/lib/overrides';
import {
  displayCpu,
  displayMemory,
  formatCpu,
  formatMemory,
  parseCpu,
  parseMemory,
} from '@/lib/quantity';
import {
  CPU_FLOOR,
  CPU_STEP,
  MEM_FLOOR,
  MEM_STEP,
  clampRange,
  type SliderBounds,
} from '@/lib/sizing';
import { useAuthStore } from '@/stores/authStore';
import type { EnvVar, Toleration, Workspace, WorkspaceSchedule } from '@/types';

const TOLERATION_OPERATORS = ['Equal', 'Exists'];
const TOLERATION_EFFECTS = ['', 'NoSchedule', 'PreferNoSchedule', 'NoExecute'];

interface EnvRow {
  name: string;
  value: string;
  /** Reference entries (secret/configmap) round-trip untouched: the
   *  editor never sees, edits or drops the referenced value. */
  valueFrom?: EnvVar['valueFrom'];
}

const toEnvRows = (env: EnvVar[]): EnvRow[] =>
  env.map((e) => ({ name: e.name, value: e.value ?? '', valueFrom: e.valueFrom }));

const fromEnvRows = (rows: EnvRow[]): EnvVar[] =>
  rows
    .filter((r) => r.name.trim() !== '')
    .map((r) =>
      r.valueFrom
        ? { name: r.name.trim(), valueFrom: r.valueFrom }
        : { name: r.name.trim(), value: r.value },
    );

// An absent operator means Equal.
const defaultedOperators = (tolerations: Toleration[]) =>
  tolerations.map((tol) => ({
    ...tol,
    operator: tol.operator === 'Equal' ? undefined : tol.operator,
  }));

// An edit never resizes what the user did not touch: the stored value stays
// on the slider even outside today's bounds (the server enforces the caps).
const keepStored = (
  bounds: SliderBounds,
  stored: string | undefined,
  parse: (q: string) => number,
): SliderBounds => {
  const value = stored ? parse(stored) : NaN;
  return Number.isNaN(value)
    ? bounds
    : { min: Math.min(bounds.min, value), max: Math.max(bounds.max, value), initial: value };
};

/**
 * The runtime sections of the connection-settings dialog: runtime
 * reconfiguration of an INSTANTIATED workspace — env, node placement
 * (nodeSelector + tolerations) and sizing. Each group is editable only
 * when the template ∩ policy rights allow it (admins bypass), exactly
 * like the creation dialog; the webhook stays the enforcement point.
 * Submitting sends ONLY the changed fields (a provided field replaces
 * the stored override wholesale); the change reaches the desktop at the
 * next stop/start boundary — or immediately via the drift badge reload.
 */
export function WorkspaceRuntimeForm({
  workspace,
  formId,
  onApply,
  leadingTabs = [],
  active,
  onSelect,
  hostHasSettings,
}: {
  workspace: Workspace;
  /** The dialog footer's Apply button targets this form id. */
  formId: string;
  /** Called on submit with the changed fields, or null when nothing
   *  editable changed (the caller just closes). */
  onApply: (input: UpdateOverridesInput | null) => void;
  /** Sections of the hosting dialog (Connection), listed before the
   *  runtime ones in the SAME navigation: one level for the whole
   *  dialog. Their controls sit inside this form — the host decides
   *  what a submit means while one of them is active. */
  leadingTabs?: PanelTab[];
  /** Controlled navigation, passed through to TabbedPanels. */
  active?: string;
  onSelect?: (id: string) => void;
  /** The host's sections edit overrides of their own. */
  hostHasSettings?: boolean;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const templates = useTemplates();
  const catalog = useCatalog();
  const quota = useQuota();

  const template = templates.data?.data.find((tpl) => tpl.name === workspace.templateRef);
  const image = catalog.data?.data.find((img) => img.templates?.includes(workspace.templateRef));
  const q = quota.data?.data;
  const isAdmin = user?.role === 'admin';
  const canOverride = (field: string) =>
    canOverrideField(field, {
      isAdmin,
      templateAllows: template?.allowedOverrides,
      policyAllows: q?.allowedOverrides,
    });

  // The workspace prop is polled: the fields are seeded from, and compared
  // with, what was stored when the form opened.
  const [opened] = useState(() => ({
    runtime: workspace.runtime,
    schedule: workspace.runtime?.schedule ?? workspace.schedule,
  }));
  const runtime = opened.runtime;
  const [envRows, setEnvRows] = useState<EnvRow[]>(() => toEnvRows(runtime?.env ?? []));
  const [nodeSel, setNodeSel] = useState<Record<string, string>>(() => runtime?.nodeSelector ?? {});
  const [tolRows, setTolRows] = useState<Toleration[]>(() => runtime?.tolerations ?? []);
  const [labels, setLabels] = useState<Record<string, string>>(() => runtime?.labels ?? {});
  const [annotations, setAnnotations] = useState<Record<string, string>>(
    () => runtime?.annotations ?? {},
  );
  // Displayed schedule: the stored override, else the EFFECTIVE schedule
  // the model already resolved (workspace.schedule = override ?? template)
  // — synchronous, unlike the templates query.
  const [schedule, setSchedule] = useState<WorkspaceSchedule | undefined>(opened.schedule);
  const hadResources = Boolean(runtime?.resources);
  const [customSizing, setCustomSizing] = useState(hadResources);
  const [cpu, setCpu] = useState<number | null>(null);
  const [memory, setMemory] = useState<number | null>(null);

  // Same bounds as creation, with two differences: the INITIAL value is
  // the workspace's current sizing, and the remaining aggregate gets the
  // current sizing back (the quota's `used` already counts this
  // workspace — without the correction the slider could not even keep
  // the current value). The webhook re-checks the real limits anyway.
  const currentCpu = workspace.runtime?.resources?.cpu ?? template?.requests?.cpu;
  const currentMem = workspace.runtime?.resources?.memory ?? template?.requests?.memory;
  const remaining = (kind: 'cpu' | 'memory', parse: (s: string) => number, current?: string) => {
    const limit = q?.limits?.[kind];
    if (!limit) return undefined;
    return parse(limit) - parse(q?.used?.[kind] ?? '0') + (current ? parse(current) : 0);
  };
  const cpuBounds = keepStored(
    clampRange(
      {
        min: image?.min?.cpu ? parseCpu(image.min.cpu) : undefined,
        maxes: [
          image?.max?.cpu ? parseCpu(image.max.cpu) : undefined,
          q?.perWorkspace?.cpu ? parseCpu(q.perWorkspace.cpu) : undefined,
          remaining('cpu', parseCpu, currentCpu),
        ],
        defaults: [
          currentCpu ? parseCpu(currentCpu) : undefined,
          image?.defaults?.cpu ? parseCpu(image.defaults.cpu) : undefined,
          q?.defaults?.cpu ? parseCpu(q.defaults.cpu) : undefined,
        ],
      },
      CPU_FLOOR,
    ),
    workspace.runtime?.resources?.cpu,
    parseCpu,
  );
  const memBounds = keepStored(
    clampRange(
      {
        min: image?.min?.memory ? parseMemory(image.min.memory) : undefined,
        maxes: [
          image?.max?.memory ? parseMemory(image.max.memory) : undefined,
          q?.perWorkspace?.memory ? parseMemory(q.perWorkspace.memory) : undefined,
          remaining('memory', parseMemory, currentMem),
        ],
        defaults: [
          currentMem ? parseMemory(currentMem) : undefined,
          image?.defaults?.memory ? parseMemory(image.defaults.memory) : undefined,
          q?.defaults?.memory ? parseMemory(q.defaults.memory) : undefined,
        ],
      },
      MEM_FLOOR,
    ),
    workspace.runtime?.resources?.memory,
    parseMemory,
  );
  const cpuValue = cpu ?? cpuBounds.initial;
  const memValue = memory ?? memBounds.initial;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // Only CHANGED fields travel: a provided field replaces the stored
    // override wholesale, so an untouched group must stay absent.
    const input: UpdateOverridesInput = {};
    if (canOverride('env')) {
      const env = fromEnvRows(envRows);
      if (!sameOverride(env, fromEnvRows(toEnvRows(runtime?.env ?? [])))) {
        input.env = env;
      }
    }
    if (canOverride('nodeSelector')) {
      if (!sameOverride(nodeSel, runtime?.nodeSelector)) {
        input.nodeSelector = nodeSel;
      }
    }
    if (canOverride('tolerations')) {
      const tols = tolRows.filter((tol) =>
        Boolean(tol.key || tol.operator || tol.value || tol.effect),
      );
      if (!sameOverride(defaultedOperators(tols), defaultedOperators(runtime?.tolerations ?? []))) {
        input.tolerations = tols;
      }
    }
    if (canOverride('metadata')) {
      if (!sameOverride(labels, runtime?.labels)) {
        input.labels = labels;
      }
      if (!sameOverride(annotations, runtime?.annotations)) {
        input.annotations = annotations;
      }
    }
    if (canOverride('schedule')) {
      // Compared against the DISPLAYED initial: untouched sends nothing;
      // edited sends the full schedule; cleared sends {} — back to the
      // template's schedule (presence = override).
      if (!sameOverride(schedule, opened.schedule)) {
        input.schedule = schedule ?? {};
      }
    }
    if (canOverride('resources')) {
      if (customSizing) {
        // Untouched stored sizing is not resent; newly enabled sizing sends what is shown.
        const moved = !hadResources || cpu !== null || memory !== null;
        const res = { cpu: formatCpu(cpuValue), memory: formatMemory(memValue) };
        if (moved && !sameOverride(res, runtime?.resources)) {
          input.resources = res;
        }
      } else if (hadResources) {
        // Presence = override: the empty map reverts to template sizing.
        input.resources = {};
      }
    }
    onApply(Object.keys(input).length > 0 ? input : null);
  };

  const locked = (
    <span className="text-xs text-slate-400 dark:text-slate-500">
      🔒 {t('portal.runtime.locked')}
    </span>
  );
  const rowSelect =
    'rounded-md border border-slate-300 px-1 py-1.5 text-xs disabled:opacity-50 dark:border-slate-600 dark:bg-slate-700 dark:text-white';

  const envEditable = canOverride('env');
  const selEditable = canOverride('nodeSelector');
  const tolEditable = canOverride('tolerations');
  const resEditable = canOverride('resources');
  const metaEditable = canOverride('metadata');
  const schedEditable = canOverride('schedule');
  const placementEditable = selEditable || tolEditable;

  // One tab per group. A group gets its tab when the right is delegated
  // OR a value is already stored — a stored override with the right
  // revoked shows read-only (🔒): hiding it would keep it silently
  // applying with no UI trace. No right and nothing stored = no tab.
  // Which tabs exist follows the live workspace.
  const live = workspace.runtime;
  const stored = {
    env: (live?.env?.length ?? 0) > 0,
    placement:
      Object.keys(live?.nodeSelector ?? {}).length > 0 || (live?.tolerations?.length ?? 0) > 0,
    metadata:
      Object.keys(live?.labels ?? {}).length > 0 || Object.keys(live?.annotations ?? {}).length > 0,
    schedule: Boolean(live?.schedule),
    resources: Boolean(live?.resources),
  };

  const envContent = (
    <>
      {envRows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <input
            className={`w-2/5 ${rowInput}`}
            placeholder={t('portal.envName')}
            aria-label={t('portal.envName')}
            value={row.name}
            disabled={!envEditable}
            onChange={(e) =>
              setEnvRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)),
              )
            }
          />
          <input
            className={`flex-1 ${rowInput}`}
            placeholder={row.valueFrom ? t('portal.runtime.valueFromRef') : t('portal.envValue')}
            aria-label={t('portal.envValue')}
            value={row.valueFrom ? '' : row.value}
            disabled={!envEditable || Boolean(row.valueFrom)}
            onChange={(e) =>
              setEnvRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)),
              )
            }
          />
          {envEditable && (
            <button
              type="button"
              onClick={() => setEnvRows((rows) => rows.filter((_, j) => j !== i))}
              className={removeButton}
              aria-label={t('app.delete')}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {envEditable && (
        <button
          type="button"
          onClick={() => setEnvRows((rows) => [...rows, { name: '', value: '' }])}
          className={addButton}
        >
          + {t('portal.addEnvVar')}
        </button>
      )}
    </>
  );

  const placementContent = (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {t('portal.runtime.nodeSelector')}
        </span>
        {!selEditable && placementEditable && locked}
      </div>
      <KeyValueEditor
        value={nodeSel}
        onChange={setNodeSel}
        disabled={!selEditable}
        keyPlaceholder={t('portal.runtime.selectorKey')}
        valuePlaceholder={t('portal.runtime.selectorValue')}
        addLabel={t('portal.runtime.addSelector')}
      />

      <div className="flex items-center gap-2 pt-1">
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {t('portal.runtime.tolerations')}
        </span>
        {!tolEditable && placementEditable && locked}
      </div>
      {tolRows.map((tol, i) => (
        <div key={i} className="flex gap-1">
          <input
            className={`w-1/4 ${rowInput}`}
            placeholder={t('portal.runtime.tolKey')}
            value={tol.key ?? ''}
            disabled={!tolEditable}
            onChange={(e) =>
              setTolRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, key: e.target.value || undefined } : r)),
              )
            }
          />
          <select
            className={rowSelect}
            aria-label={t('portal.runtime.tolOperator')}
            value={tol.operator ?? 'Equal'}
            disabled={!tolEditable}
            onChange={(e) =>
              setTolRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, operator: e.target.value } : r)),
              )
            }
          >
            {TOLERATION_OPERATORS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
          <input
            className={`w-1/5 ${rowInput}`}
            placeholder={t('portal.runtime.tolValue')}
            value={tol.value ?? ''}
            disabled={!tolEditable || tol.operator === 'Exists'}
            onChange={(e) =>
              setTolRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, value: e.target.value || undefined } : r)),
              )
            }
          />
          <select
            className={rowSelect}
            aria-label={t('portal.runtime.tolEffect')}
            value={tol.effect ?? ''}
            disabled={!tolEditable}
            onChange={(e) =>
              setTolRows((rows) =>
                rows.map((r, j) => (j === i ? { ...r, effect: e.target.value || undefined } : r)),
              )
            }
          >
            {TOLERATION_EFFECTS.map((effect) => (
              <option key={effect} value={effect}>
                {effect === '' ? t('portal.runtime.tolAnyEffect') : effect}
              </option>
            ))}
          </select>
          {tolEditable && (
            <button
              type="button"
              onClick={() => setTolRows((rows) => rows.filter((_, j) => j !== i))}
              className={removeButton}
              aria-label={t('app.delete')}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {tolEditable && (
        <button
          type="button"
          onClick={() => setTolRows((rows) => [...rows, { operator: 'Equal' }])}
          className={addButton}
        >
          + {t('portal.runtime.addToleration')}
        </button>
      )}
    </div>
  );

  const metadataContent = (
    <div className="space-y-2">
      <span className="text-xs text-slate-500 dark:text-slate-400">
        {t('portal.runtime.labels')}
      </span>
      <KeyValueEditor
        value={labels}
        onChange={setLabels}
        disabled={!metaEditable}
        keyPlaceholder={t('portal.runtime.metaKey')}
        valuePlaceholder={t('portal.runtime.metaValue')}
        addLabel={t('portal.runtime.addLabel')}
      />
      <span className="block pt-1 text-xs text-slate-500 dark:text-slate-400">
        {t('portal.runtime.annotations')}
      </span>
      <KeyValueEditor
        value={annotations}
        onChange={setAnnotations}
        disabled={!metaEditable}
        keyPlaceholder={t('portal.runtime.metaKey')}
        valuePlaceholder={t('portal.runtime.metaValue')}
        addLabel={t('portal.runtime.addAnnotation')}
      />
      <p className="text-xs text-slate-400 dark:text-slate-500">
        {t('portal.runtime.metadataHint')}
      </p>
    </div>
  );

  const resourcesContent = (
    <div className="space-y-3">
      {resEditable ? (
        <>
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={customSizing}
              onChange={(e) => setCustomSizing(e.target.checked)}
            />
            {t('portal.runtime.customSizing')}
          </label>
          {customSizing ? (
            <>
              <ResourceSlider
                label={t('portal.cpu')}
                value={cpuValue}
                bounds={cpuBounds}
                step={CPU_STEP}
                display={(v) => `${displayCpu(v)} vCPU`}
                onChange={setCpu}
              />
              <ResourceSlider
                label={t('portal.memory')}
                value={memValue}
                bounds={memBounds}
                step={MEM_STEP}
                display={displayMemory}
                onChange={setMemory}
              />
            </>
          ) : (
            <p className="text-xs text-slate-400 dark:text-slate-500">
              {t('portal.runtime.templateSizing')}
            </p>
          )}
        </>
      ) : (
        // Same story as portal.fixedSizing at creation: display only,
        // never a payload — presence would count as an override.
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {t('portal.fixedSizing', {
            cpu: displayCpu(cpuBounds.initial),
            memory: displayMemory(memBounds.initial),
          })}
        </p>
      )}
    </div>
  );

  // The reminder is stated once per runtime section (they share the
  // navigation with the host's own sections, which it does not concern).
  const tabs = runtimeSections(
    [
      ...(resEditable || stored.resources
        ? [
            {
              id: 'resources' as const,
              label: t('portal.runtime.resources'),
              locked: !resEditable,
              content: resourcesContent,
            },
          ]
        : []),
      ...(schedEditable || stored.schedule
        ? [
            {
              id: 'schedule' as const,
              label: t('portal.runtime.schedule'),
              locked: !schedEditable,
              content: (
                <ScheduleEditor value={schedule} onChange={setSchedule} disabled={!schedEditable} />
              ),
            },
          ]
        : []),
      ...(envEditable || stored.env
        ? [
            {
              id: 'env' as const,
              label: t('portal.runtime.environment'),
              locked: !envEditable,
              content: envContent,
            },
          ]
        : []),
      ...(metaEditable || stored.metadata
        ? [
            {
              id: 'metadata' as const,
              label: t('portal.runtime.metadata'),
              locked: !metaEditable,
              content: metadataContent,
            },
          ]
        : []),
      ...(placementEditable || stored.placement
        ? [
            {
              id: 'placement' as const,
              label: t('portal.runtime.placement'),
              locked: !placementEditable,
              content: placementContent,
            },
          ]
        : []),
    ],
    t('portal.runtime.hint'),
    t,
  );
  // No runtime section at all: say so in the host's sections rather
  // than leave the user wondering where the settings went. Not while the
  // rights are still loading (they would flash the note).
  const nothingEditable = tabs.length === 0 && templates.isSuccess && !hostHasSettings;
  const allTabs = [
    ...(nothingEditable
      ? leadingTabs.map((tab) => ({
          ...tab,
          content: (
            <>
              {tab.content}
              <p className="text-xs text-slate-400 dark:text-slate-500">
                {t('portal.runtime.nothingEditable')}
              </p>
            </>
          ),
        }))
      : leadingTabs),
    ...tabs,
  ];

  return (
    // flex: inside the tall dialog the navigation fills the height left
    // (same floor as the navigation itself, below which the dialog scrolls).
    // noValidate: the host's controls (Connection) share this form only
    // for the footer's `form=` target and its Save path never validated
    // them; no runtime control relies on native validation.
    <form id={formId} onSubmit={onSubmit} noValidate className="flex min-h-64 flex-1 flex-col">
      <TabbedPanels tabs={allTabs} active={active} onSelect={onSelect} />
    </form>
  );
}
