import type { PanelTab } from '@/components/TabbedPanels';

/** Opens each runtime section on `hint`, the reminder stated once per
 *  section. */
export function runtimeSections(sections: PanelTab[], hint: string): PanelTab[] {
  return sections.map((section) => ({
    ...section,
    content: (
      <>
        <p className="text-xs text-muted">{hint}</p>
        {section.content}
      </>
    ),
  }));
}
