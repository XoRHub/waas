import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { EnvRowsEditor } from '@/components/EnvRowsEditor';
import { MetadataEditor } from '@/components/MetadataEditor';
import { ScheduleEditor } from '@/components/ScheduleEditor';
import type { PanelTab } from '@/components/TabbedPanels';
import type { OverrideChange, OverrideDraft } from '@/lib/overrideDraft';
import { RIGHT_GROUPS } from '@/lib/overrides';
import { PlacementSection } from '@/sections/PlacementSection';
import type { WorkspaceSchedule } from '@/types';

export type SectionId = (typeof RIGHT_GROUPS)[number]['id'];

/**
 * The override sections of a workspace as tabs, the same at creation and in
 * the settings: one per group of rights (RIGHT_GROUPS), in its order. A
 * section is there when one of its rights is held, or when it holds a
 * stored value: then read-only, since hiding it would leave the value
 * applying with no trace. The connection is not one of them: it has its
 * own rules.
 */
export function overrideTabs({
  t,
  draft,
  onChange,
  can,
  stored = {},
  changed = {},
  notices = {},
  hint,
  resources,
  templateSchedule,
}: {
  t: TFunction;
  draft: OverrideDraft;
  onChange: OverrideChange;
  can: (field: string) => boolean;
  /** The sections that hold a stored value. */
  stored?: Partial<Record<SectionId, boolean>>;
  /** The sections that hold a change not saved yet. */
  changed?: Partial<Record<SectionId, boolean>>;
  /** Said above what a section holds. */
  notices?: Partial<Record<SectionId, ReactNode>>;
  /** The reminder each section opens on. */
  hint: string;
  /** The size, where it is a section and not a step of its own. */
  resources?: ReactNode;
  /** Shown while the draft has no schedule of its own. */
  templateSchedule?: WorkspaceSchedule;
}): PanelTab[] {
  const content: Partial<Record<SectionId, (editable: boolean) => ReactNode>> = {
    resources: resources ? () => resources : undefined,
    schedule: (editable) => (
      <>
        <ScheduleEditor
          value={draft.schedule === null ? undefined : (draft.schedule ?? templateSchedule)}
          onChange={(schedule) => onChange({ schedule: schedule ?? null })}
          disabled={!editable}
        />
        {draft.schedule === null && templateSchedule && (
          <p className="text-hint text-muted">{t('schedule.templateApplies')}</p>
        )}
      </>
    ),
    env: (editable) => (
      <div className="space-y-2">
        <EnvRowsEditor
          rows={draft.envRows}
          onChange={(next) =>
            onChange((d) => ({ envRows: typeof next === 'function' ? next(d.envRows) : next }))
          }
          disabled={!editable}
        />
      </div>
    ),
    metadata: (editable) => (
      <MetadataEditor
        labels={draft.labels}
        onLabelsChange={(labels) => onChange({ labels })}
        annotations={draft.annotations}
        onAnnotationsChange={(annotations) => onChange({ annotations })}
        disabled={!editable}
      />
    ),
    placement: () => (
      <PlacementSection
        draft={draft}
        onChange={onChange}
        canSelector={can('nodeSelector')}
        canTolerations={can('tolerations')}
      />
    ),
  };
  return RIGHT_GROUPS.flatMap(({ id, label, fields }) => {
    const render = content[id];
    const editable = fields.some(can);
    if (!render || !(editable || stored[id])) return [];
    return [
      {
        id,
        label: t(label),
        locked: !editable,
        changed: changed[id],
        content: (
          <>
            <p className="text-hint text-muted">{hint}</p>
            {notices[id]}
            {render(editable)}
          </>
        ),
      },
    ];
  });
}
