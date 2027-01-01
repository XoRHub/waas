import type { TFunction } from 'i18next';
import type { CatalogImage, DiscoveredImage } from '@/types';

export const discoveredTitle = (d: DiscoveredImage) => d.displayName || d.app || d.image;

/** The row's own architectures or protocols, else the catalog entry's. */
export const orEntry = (own: string[] | undefined, entry: string[] | undefined) =>
  own?.length ? own : (entry ?? []);

/** What a version is flagged with; unknown compatibility is not. */
export const versionMarkers = (d: DiscoveredImage, t: TFunction): string[] => [
  ...(d.channel === 'edge' ? [t('admin.templatesPage.versionEdge')] : []),
  ...(d.deprecated ? [t('admin.templatesPage.versionDeprecated')] : []),
  ...(d.compatible === false ? [t('admin.templatesPage.versionIncompatible')] : []),
];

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

/** An entry with the catalog that lists it. */
export interface CatalogEntry extends DiscoveredGroup {
  catalog: CatalogImage;
}

/**
 * The entries of several catalogs, grouped catalog by catalog: two that
 * list the same image keep an entry each. A single-image catalog is one
 * entry, its own image.
 */
export function catalogEntries(catalogs: CatalogImage[]): CatalogEntry[] {
  return catalogs.flatMap((catalog) => {
    const { image, displayName, description } = catalog;
    const own = image ? [{ image, displayName, description }] : [];
    const rows = catalog.discovered?.length ? catalog.discovered : own;
    return groupDiscovered(rows).map((group) => ({ ...group, catalog }));
  });
}
