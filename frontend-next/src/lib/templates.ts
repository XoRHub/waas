import type { CatalogImage, WorkspaceTemplate } from '@/types';

/**
 * The templates the caller can create a workspace from: the ones an
 * image of their catalog approves.
 *
 * The API already scopes the template list to the caller, but that list
 * is wider than "creatable": it keeps the templates the caller's
 * existing workspaces reference after a policy change (so their cards
 * still resolve), and an admin gets every template. The admission
 * webhook stays the real gate.
 *
 * `catalog` undefined (still loading or failed) degrades to "everything
 * creatable" — the server re-validates at creation anyway.
 */
export function creatableTemplates(
  templates: WorkspaceTemplate[],
  catalog: CatalogImage[] | undefined,
): WorkspaceTemplate[] {
  if (!catalog) return templates;
  return templates.filter((tpl) => catalog.some((img) => img.templates?.includes(tpl.name)));
}

/**
 * The discovered catalog entry whose exact reference is `image`,
 * searched across the WHOLE catalog, not just the CatalogImage listing
 * a template: a template is attributed to the single-image entry
 * approving it, while the sync data (icon, KasmVNC defaults…) lives on
 * the registry-mode entry's discovered list — scoping the lookup to the
 * approving entry is how catalog-based templates rendered the OS
 * fallback.
 */
export function findDiscovered(catalog: CatalogImage[] | undefined, image: string) {
  return catalog?.flatMap((img) => img.discovered ?? []).find((d) => d.image === image);
}

/**
 * Icon reference of a template: its explicit spec.logo, else the
 * catalog-sync icon of the discovered entry matching the template's
 * image (findDiscovered). Both absent (or the template gone) =
 * undefined, and the caller's AppIcon falls back to the OS icon. Shared
 * by the create picker and the workspace cards so both resolve the same
 * logo.
 */
export function templateIcon(
  tpl: Pick<WorkspaceTemplate, 'logo' | 'image'> | undefined,
  catalog: CatalogImage[] | undefined,
): string | undefined {
  if (!tpl) return undefined;
  return tpl.logo || findDiscovered(catalog, tpl.image)?.icon || undefined;
}
