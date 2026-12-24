import type { DiscoveredImage } from '@/types';

/** One catalog entry as the picker shows it: its default version plus
 * every version row, in API order. */
export interface DiscoveredGroup {
  defaultRow: DiscoveredImage;
  rows: DiscoveredImage[];
}

/**
 * Groups discovered rows by their non-empty `defaultImage` (see
 * docs/image-catalog.md, "Image versions"). A row without one is its
 * own singleton group. Groups keep their order of first appearance;
 * the default row is the one whose image equals `defaultImage`, else
 * the group's first row (the manifest is untrusted).
 */
export function groupDiscovered(rows: DiscoveredImage[]): DiscoveredGroup[] {
  const groups: DiscoveredGroup[] = [];
  const byDefault = new Map<string, DiscoveredGroup>();
  for (const row of rows) {
    const key = row.defaultImage;
    const group = key ? byDefault.get(key) : undefined;
    if (!group) {
      const created = { defaultRow: row, rows: [row] };
      groups.push(created);
      if (key) byDefault.set(key, created);
      continue;
    }
    group.rows.push(row);
    if (row.image === key) group.defaultRow = row;
  }
  return groups;
}
