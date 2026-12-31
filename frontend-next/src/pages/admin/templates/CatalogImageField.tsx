import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePicker } from '@/components/ImagePicker';
import { ImageOptionCard } from '@/components/ImageOptionCard';
import { useEscape } from '@/hooks/useEscape';
import { useAdminImages } from '@/hooks/useApi';
import { discoveredTitle, groupDiscovered, orEntry, versionMarkers } from '@/lib/catalogVersions';
import { fuzzyFilter } from '@/lib/fuzzy';
import type { CatalogImage, DeploymentRecommendation, DiscoveredImage } from '@/types';

/** Sentinel picker id for "no catalog — free input": resets the local
 * selection without touching the image value. Cannot collide with a
 * catalog name (K8s names never start with an underscore). */
const NONE = '__none__';

/** An image chosen outside the field, by its catalog and reference. */
export interface PickedImage {
  catalog: string;
  image: string;
}

/** Everything a discovered entry can be searched by, in one string. */
function searchText(d: DiscoveredImage): string {
  return [d.image, d.displayName, d.app, d.version].filter(Boolean).join(' ');
}

/**
 * Catalog-assisted image field of the admin template form. The
 * template's `image` stays a free string end to end: the picker above
 * the field is an input helper, and the image input itself doubles as
 * the search box — with a registry-mode catalog selected, whatever is
 * typed both IS the value and fuzzy-filters the catalog's discovered
 * entries in a combobox dropdown (one field, not a search box plus a
 * result field). A single-image catalog fills the field right on
 * selection. Typing or pasting a raw reference always works,
 * catalog or not.
 *
 * Which catalog is being browsed is purely local UI state (never part
 * of TemplateInput). Only enabled catalogs are offered — a disabled
 * one is not a valid suggestion source, and the field stays free-form
 * for anything else.
 */
export function CatalogImageField({
  image,
  onChange,
  onProtocols,
  onApplyRecommendation,
  onArchitectures,
  onIdentity,
  picked,
  onPicked,
}: {
  image: string;
  onChange: (image: string) => void;
  /** Fired on explicit picker selections (a discovered card, or a
   * single-image catalog) with the image's supported protocols — the
   * per-image list the server derived from the env-hint tags when it
   * found any, else the entry-level list as fallback (all a
   * single-image catalog has); [] = unknown. The fallback is what carries kasmvnc: it is never
   * derived from hints (exception by nature), so a kasmvnc image
   * derives empty and reaches the form through its catalog's [kasmvnc]
   * spec.protocols. The editor fills a new template that has no protocol
   * yet from it, recommendation or not. Never fired on free typing. */
  onProtocols?: (imageProtocols: string[]) => void;
  /** Explicit "apply the catalog's recommendation" action — never
   * triggered by onSelect/onChange, only by the button rendered when
   * the currently selected discovered image carries one. Passes the
   * same protocols as onProtocols alongside, so the recommendation is
   * applied protocol-aware. */
  onApplyRecommendation?: (recommended: DeploymentRecommendation, imageProtocols: string[]) => void;
  /** Fired on explicit picker selections (a discovered card, or a
   * single-image catalog) with the architectures the pick is published
   * for — the per-image list when the manifest carries one, else the
   * entry-level one; [] = unknown. Never fired on free typing: a pasted
   * reference has no arch info to offer. */
  onArchitectures?: (architectures: string[]) => void;
  /** Fired when a discovered card is picked, with the entry's
   * displayName/description ('' when the manifest omits them) — the
   * editor's non-destructive identity prefill. Never fired on free
   * typing or on a single-image catalog: neither carries discovered
   * metadata. */
  onIdentity?: (displayName: string, description: string) => void;
  /** Picked once the catalogs are read, as a click on its card, then
   * reported through onPicked. Only what an enabled catalog lists is taken,
   * and only into an empty field. */
  picked?: PickedImage;
  onPicked?: () => void;
}) {
  const { t } = useTranslation();
  const images = useAdminImages();
  const [catalogName, setCatalogName] = useState('');
  const [open, setOpen] = useState(false);
  const warningId = useId();
  useEscape(open, () => setOpen(false));

  const catalogs: CatalogImage[] = (images.data?.data ?? []).filter((c) => c.enabled);
  const selected = catalogs.find((c) => c.name === catalogName);
  const discovered = selected?.discovered ?? [];

  const options = [
    { id: NONE, title: t('admin.templatesPage.imageCatalogNone') },
    ...catalogs.map((c) => ({
      id: c.name,
      icon: c.discovered?.[0]?.icon,
      os: c.discovered?.[0]?.os,
      title: c.displayName,
      subtitle: c.discovered?.length
        ? t('admin.templatesPage.imageCatalogCount', {
            count: groupDiscovered(c.discovered).length,
          })
        : c.image,
    })),
  ];

  const selectCatalog = (id: string) => {
    if (id === NONE) {
      setCatalogName('');
      setOpen(false);
      return;
    }
    setCatalogName(id);
    const catalog = catalogs.find((c) => c.name === id);
    if (catalog?.image && !catalog.discovered?.length) {
      // Single-image mode: there is exactly one image to offer, no
      // suggestions to browse — fill the field right away.
      onChange(catalog.image);
      onProtocols?.(catalog.protocols ?? []);
      onArchitectures?.(catalog.architectures ?? []);
      setOpen(false);
      return;
    }
    // Registry mode: drop the suggestions open so the catalog is
    // browsable before anything is typed.
    setOpen(true);
  };

  // One card per catalog entry: versions of an entry share a group.
  const groups = groupDiscovered(discovered);
  const groupOf = new Map(groups.flatMap((g) => g.rows.map((r) => [r.image, g] as const)));

  // The field value is the query: an empty field lists the whole
  // catalog (fuzzyFilter passes it through untouched). Matching runs
  // over every version, so a non-default version still surfaces its
  // entry's card; the Set keeps the best-ranked hit per group.
  const results = [
    ...new Set(fuzzyFilter(discovered, image, searchText).map((d) => groupOf.get(d.image)!)),
  ];

  // The discovered entry backing the CURRENT image value, if any — the
  // apply-recommendation action reads from it, not from the last click,
  // so it stays correct if the admin types over the field afterward.
  const selectedDiscovered = discovered.find((d) => d.image === image);
  const selectedGroup = groupOf.get(image);
  // Shown even for a single-version entry (no select): only versioned rows carry these fields.
  const warning = [
    selectedDiscovered?.deprecated && t('admin.templatesPage.versionDeprecatedWarning'),
    selectedDiscovered?.compatible === false &&
      t('admin.templatesPage.versionIncompatibleWarning', { range: selectedDiscovered.waas }),
  ]
    .filter(Boolean)
    .join(' ');

  const archsOf = (d: DiscoveredImage, catalog = selected) =>
    orEntry(d.architectures, catalog?.architectures);

  const protocolsOf = (d: DiscoveredImage, catalog = selected) =>
    orEntry(d.protocols, catalog?.protocols);

  /** What picking a card writes. */
  const fill = (d: DiscoveredImage, catalog = selected) => {
    onChange(d.image);
    onProtocols?.(protocolsOf(d, catalog));
    onArchitectures?.(archsOf(d, catalog));
    onIdentity?.(d.displayName ?? '', d.description ?? '');
  };

  // Kept past onPicked, for the notice; it arrives late (the registry is read first).
  const [asked, setAsked] = useState(picked);
  if (picked && picked !== asked) setAsked(picked);
  // A failed load says nothing of the pick: it waits for data.
  const read = images.data !== undefined;
  const lookUp = (choice?: PickedImage) => {
    const catalog = catalogs.find((c) => c.name === choice?.catalog);
    const row = catalog?.discovered?.find((d) => d.image === choice?.image);
    return catalog && row ? { catalog, row } : undefined;
  };
  const found = read ? lookUp(picked) : undefined;
  // Adjusted while rendering: the catalog is browsed, as after a click.
  if (found && !image && catalogName !== found.catalog.name) setCatalogName(found.catalog.name);
  useEffect(() => {
    if (!picked || !read) return;
    // Never over what was typed while the catalogs were read.
    if (found && !image) fill(found.row, found.catalog);
    onPicked?.();
  });

  const versionLabel = (d: DiscoveredImage) => {
    const markers = [
      ...(d.image === d.defaultImage ? [t('admin.templatesPage.versionDefault')] : []),
      ...versionMarkers(d, t),
    ];
    const name = d.version || d.image;
    return markers.length ? `${name} (${markers.join(', ')})` : name;
  };

  return (
    <div className="space-y-2">
      <div>
        <span className="text-sm text-muted">{t('admin.templatesPage.imageCatalog')}</span>
        <div className="mt-1">
          <ImagePicker
            label={t('admin.templatesPage.imageCatalog')}
            placeholder={t('admin.templatesPage.imageCatalogNone')}
            value={catalogName}
            onChange={selectCatalog}
            options={options}
          />
        </div>
      </div>

      {/* No backdrop here, unlike ImagePicker: a backdrop would eat
          the first click on anything else (the catalog picker sits
          right above). Combobox semantics instead — the suggestions
          close when focus leaves the input+list group, on Escape
          (useEscape), or on selection. The option rows are <button>s,
          so clicking one keeps focus inside the group. */}
      <div
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}
      >
        {/* Not a single <label>: the apply-recommendation button must
            sit beside the field without becoming part of the input's
            accessible name (a control nested inside a <label> gets
            folded into the label text otherwise). aria-label on the
            input replaces the implicit label association. */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-muted">{t('admin.templatesPage.image')}</span>
          {selectedDiscovered?.recommended && onApplyRecommendation && (
            <button
              type="button"
              onClick={() =>
                onApplyRecommendation(
                  selectedDiscovered.recommended!,
                  protocolsOf(selectedDiscovered),
                )
              }
              title={t('admin.templatesPage.applyRecommendationHint')}
              className="btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs"
            >
              <span aria-hidden="true">✨</span>
              {t('admin.templatesPage.applyRecommendation')}
            </button>
          )}
        </div>
        <input
          aria-label={t('admin.templatesPage.image')}
          className="field mt-1"
          value={image}
          onChange={(e) => {
            onChange(e.target.value);
            if (discovered.length > 0) setOpen(true);
          }}
          onFocus={() => {
            if (discovered.length > 0) setOpen(true);
          }}
          placeholder={discovered.length > 0 ? t('admin.templatesPage.imageSearch') : undefined}
          required
        />
        {open && discovered.length > 0 && (
          /* In-flow like ImagePicker's listbox: dialog bodies are
             overflow-y-auto scrollers and would clip an absolute
             popover — expanding in place pushes the form down. */
          <div
            role="listbox"
            aria-label={t('admin.templatesPage.image')}
            className="menu mt-1 max-h-60 overflow-y-auto"
          >
            {results.map(({ defaultRow: d, rows }) => (
              <ImageOptionCard
                key={d.image}
                icon={d.icon}
                os={d.os}
                title={discoveredTitle(d)}
                subtitle={d.version || d.image}
                description={d.description}
                profile={d.profile}
                selected={rows.some((r) => r.image === image)}
                onSelect={() => {
                  fill(d);
                  setOpen(false);
                }}
              />
            ))}
            {results.length === 0 && (
              <p className="px-2.5 py-1.5 text-sm text-muted">
                {t('admin.templatesPage.imageSearchEmpty')}
              </p>
            )}
          </div>
        )}
        {selectedGroup && selectedGroup.rows.length > 1 && (
          <select
            aria-label={t('admin.templatesPage.imageVersion')}
            aria-describedby={warning ? warningId : undefined}
            className="field mt-1"
            value={image}
            onChange={(e) => {
              const row = selectedGroup.rows.find((r) => r.image === e.target.value)!;
              onChange(row.image);
              // No onIdentity: every version inherits the entry's identity.
              onArchitectures?.(archsOf(row));
            }}
          >
            {selectedGroup.rows.map((r) => (
              <option key={r.image} value={r.image}>
                {versionLabel(r)}
              </option>
            ))}
          </select>
        )}
        {read && asked && !image && !lookUp(asked) && (
          <p role="alert" className="mt-1 text-xs text-wait-fg">
            {t('admin.templatesPage.imagePickMissing')}
          </p>
        )}
        {warning && (
          <p id={warningId} className="mt-1 text-xs text-wait-fg">
            {warning}
          </p>
        )}
        <p className="mt-1 text-xs text-muted">{t('admin.templatesPage.imageFreeHint')}</p>
      </div>
    </div>
  );
}
