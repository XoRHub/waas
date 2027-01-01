import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RemoveStored } from '@/components/RemoveStored';
import type { PanelTab } from '@/components/TabbedPanels';
import { useCatalog, useQuota, useTemplates, type UpdateOverridesInput } from '@/hooks/useApi';
import { holdsCompute } from '@/lib/lifecycle';
import {
  changedOverrides,
  clearedOverrides,
  overrideDraft,
  overrideValues,
  type OverrideChange,
} from '@/lib/overrideDraft';
import { overrideRights, RIGHT_GROUPS, sameOverride } from '@/lib/overrides';
import {
  displayCpu,
  displayMemory,
  formatCpu,
  formatMemory,
  parseCpu,
  parseMemory,
} from '@/lib/quantity';
import {
  computeQuota,
  keepStored,
  parseSizing,
  sidecarSizes,
  sizingBounds,
  templateSizeIssue,
  templateSizing,
  withSidecars,
  workspaceSizing,
} from '@/lib/sizing';
import { overrideTabs, type SectionId } from '@/sections/overrideTabs';
import { SizeSection } from '@/sections/SizeSection';
import { useAuthStore } from '@/stores/authStore';
import type { Workspace } from '@/types';

/**
 * Runtime reconfiguration of an INSTANTIATED workspace: env, node placement
 * (nodeSelector + tolerations), metadata, schedule and sizing. Each group is
 * editable only when the template ∩ policy rights allow it (lib/overrides),
 * exactly like at creation; the webhook stays the enforcement point.
 * The change reaches the desktop at the next stop/start boundary — or
 * immediately via the drift badge reload.
 */
export function useRuntimeSettings(workspace: Workspace): {
  /** One section per group the user may see, for TabbedPanels. */
  tabs: PanelTab[];
  /** ONLY the changed fields (a provided field replaces the stored override
   * wholesale); null when nothing editable changed. */
  input: UpdateOverridesInput | null;
  /** `sent` is stored now: it no longer counts as a change. */
  markSaved: (sent: UpdateOverridesInput) => void;
} {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const templates = useTemplates();
  const catalog = useCatalog();
  const quota = useQuota();

  const template = templates.data?.data.find((tpl) => tpl.name === workspace.templateRef);
  const image = catalog.data?.data.find((img) => img.templates?.includes(workspace.templateRef));
  const q = quota.data?.data;
  const { can: canOverride } = overrideRights(user, template, q?.allowedOverrides);

  // The workspace prop is polled: the fields are seeded from, and compared
  // with, what was stored when the page opened, or saved from it since.
  const [opened, setOpened] = useState(() => ({
    runtime: workspace.runtime,
    schedule: workspace.runtime?.schedule ?? workspace.schedule,
  }));
  const runtime = opened.runtime;
  // Displayed schedule: the stored override, else the EFFECTIVE schedule
  // the model already resolved (workspace.schedule = override ?? template)
  // — synchronous, unlike the templates query.
  const openedValues = { ...runtime, schedule: opened.schedule };
  const [draft, setDraft] = useState(() => overrideDraft(openedValues));
  const patch: OverrideChange = (change) =>
    setDraft((prev) => ({ ...prev, ...(typeof change === 'function' ? change(prev) : change) }));
  // Saved as an empty map: back to the template sizing.
  const hadResources = Object.keys(runtime?.resources ?? {}).length > 0;
  const [customSizing, setCustomSizing] = useState(hadResources);
  const [cpu, setCpu] = useState<number | null>(null);
  const [memory, setMemory] = useState<number | null>(null);

  // Same bounds as creation, with two differences: the INITIAL value is
  // the workspace's current sizing, and what the quota's `used` already
  // counts of this workspace (nothing when it is paused) is given back:
  // without it the slider could not even keep the current value. The
  // webhook re-checks the real limits anyway.
  const current = workspaceSizing(workspace, template);
  // An amount the sizing leaves out is counted at the image default.
  const currentSize = parseSizing({ ...image?.defaults, ...current });
  const templateSize = { ...image?.defaults, ...templateSizing(template) };
  const sidecars = sidecarSizes(template);
  const holds = holdsCompute(workspace);
  const { shares, left } = computeQuota(
    q,
    sidecars,
    holds ? withSidecars(currentSize, sidecars) : undefined,
  );
  const sized = sizingBounds({
    image,
    quota: q,
    current,
    // Last resort for an amount the workspace's own sizing leaves out.
    requests: templateSizing(template),
    left,
  });
  const cpuBounds = keepStored(sized.cpu, workspace.runtime?.resources?.cpu, parseCpu);
  const memBounds = keepStored(sized.memory, workspace.runtime?.resources?.memory, parseMemory);
  const cpuValue = cpu ?? cpuBounds.initial;
  const memValue = memory ?? memBounds.initial;

  // Stored under a right withdrawn since: the webhook then refuses every
  // later change and the resume, until all such values are gone.
  const [removed, setRemoved] = useState<SectionId[]>([]);
  const clearing = (ids: readonly SectionId[]) =>
    clearedOverrides(
      runtime ?? {},
      // Without its template nothing says the right is gone.
      (field) =>
        !!template &&
        !canOverride(field) &&
        RIGHT_GROUPS.some(
          ({ id, fields }) => ids.includes(id) && (fields as readonly string[]).includes(field),
        ),
    );
  const withdrawn = RIGHT_GROUPS.filter(({ id }) => Object.keys(clearing([id])).length > 0);

  // Only CHANGED fields travel: a provided field replaces the stored
  // override wholesale, so an untouched group must stay absent. The
  // schedule is compared against the DISPLAYED initial: cleared, it is
  // sent empty — back to the template's schedule (presence = override).
  const changes = () => {
    const input: UpdateOverridesInput = changedOverrides(
      overrideValues(draft, canOverride),
      // The stored tolerations as they are: a row the draft leaves out,
      // not one Kubernetes takes, is a row to remove.
      {
        ...overrideValues(overrideDraft(openedValues), () => true),
        tolerations: runtime?.tolerations,
      },
    );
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
    Object.assign(input, clearing(removed));
    return Object.keys(input).length > 0 ? input : null;
  };

  const input = changes();
  /** Whether one of these fields holds a change: the dot of its tab. */
  const touched = (...fields: (keyof UpdateOverridesInput)[]) =>
    fields.some((field) => input?.[field] !== undefined);

  const resEditable = canOverride('resources');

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

  const resourcesContent = (
    <SizeSection
      // Same story as portal.fixedSizing at creation: display only,
      // never a payload — presence would count as an override.
      fixed={
        resEditable
          ? undefined
          : t(hadResources ? 'portal.fixedSizingSaved' : 'portal.fixedSizing', {
              cpu: displayCpu(cpuBounds.initial),
              memory: displayMemory(memBounds.initial),
            })
      }
      custom={customSizing}
      onCustom={setCustomSizing}
      templateSize={templateSize}
      templateIssue={template && templateSizeIssue(image, template.limits)}
      size={
        !resEditable
          ? currentSize
          : customSizing
            ? { cpu: cpuValue, memory: memValue }
            : parseSizing(templateSize)
      }
      bounds={{ cpu: cpuBounds, memory: memBounds }}
      onSize={(change) => {
        if (change.cpu !== undefined) setCpu(change.cpu);
        if (change.memory !== undefined) setMemory(change.memory);
      }}
      image={image}
      quota={q}
      shares={shares}
      sidecars={sidecars}
      stopped={!holds}
    />
  );

  // The reminder is stated once per runtime section (they share the
  // navigation with the Connection section, which it does not concern).
  const tabs = overrideTabs({
    t,
    draft,
    onChange: patch,
    can: canOverride,
    stored,
    changed: {
      resources: touched('resources'),
      schedule: touched('schedule'),
      env: touched('env'),
      metadata: touched('labels', 'annotations'),
      placement: touched('nodeSelector', 'tolerations'),
    },
    notices: Object.fromEntries(
      withdrawn.map(({ id }) => {
        const others = withdrawn.filter((group) => group.id !== id).map(({ label }) => t(label));
        return [
          id,
          <RemoveStored
            checked={removed.includes(id)}
            onChange={(on) =>
              setRemoved((prev) => (on ? [...prev, id] : prev.filter((other) => other !== id)))
            }
          >
            <p>{t('portal.runtime.withdrawn')}</p>
            {others.length > 0 && (
              <p>
                {t('portal.runtime.withdrawnOthers', {
                  list: new Intl.ListFormat(i18n.language).format(others),
                })}
              </p>
            )}
          </RemoveStored>,
        ];
      }),
    ),
    hint: t('portal.runtime.hint'),
    resources: resourcesContent,
    templateSchedule: template?.schedule,
  });
  const markSaved = (sent: UpdateOverridesInput) => {
    // The removed values leave the draft too: a retry of the page, the right
    // back meanwhile, would send them again.
    const blank = overrideDraft();
    for (const field of Object.keys(clearing(removed))) {
      if (field === 'resources') {
        setCustomSizing(false);
        setCpu(null);
        setMemory(null);
      } else {
        const key = field === 'env' ? 'envRows' : (field as keyof typeof blank);
        patch({ [key]: blank[key] });
      }
    }
    setOpened((prev) => ({
      runtime: { ...prev.runtime, ...sent },
      schedule: sent.schedule ?? prev.schedule,
    }));
  };
  return { tabs, input, markSaved };
}
