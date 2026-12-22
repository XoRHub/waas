import type { TFunction } from 'i18next';
import type { PanelTab } from '@/components/TabbedPanels';

// Navigation group of each runtime (override) section: ONE mapping for
// the creation and the connection-settings dialogs, so the same section
// can never sit under two different headings.
const GROUP = {
  resources: 'compute',
  schedule: 'compute',
  env: 'containers',
  metadata: 'containers',
  placement: 'placement',
} as const;

export interface RuntimeSection extends Omit<PanelTab, 'group'> {
  id: keyof typeof GROUP;
}

/** Files each runtime section under its group and opens it on `hint`,
 *  the reminder stated once per section. */
export function runtimeSections(
  sections: RuntimeSection[],
  hint: string,
  t: TFunction,
): PanelTab[] {
  return sections.map((section) => ({
    ...section,
    group: t(`tabs.groups.${GROUP[section.id]}`),
    content: (
      <>
        <p className="text-xs text-slate-400 dark:text-slate-500">{hint}</p>
        {section.content}
      </>
    ),
  }));
}
