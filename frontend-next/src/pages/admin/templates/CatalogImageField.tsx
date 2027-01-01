import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePicker } from '@/components/ImagePicker';
import { ImageOptionCard } from '@/components/ImageOptionCard';
import { useEscape } from '@/hooks/useEscape';
import { useAdminImages } from '@/hooks/useApi';
import {
  catalogEntries,
  discoveredTitle,
  orEntry,
  versionMarkers,
  type CatalogEntry,
} from '@/lib/catalogVersions';
import { fuzzyFilter } from '@/lib/fuzzy';
import type { DeploymentRecommendation, DiscoveredImage } from '@/types';

/** Picker id of "all the catalogs". Cannot collide with a catalog name
 * (K8s names never start with an underscore). */
const ALL = '__all__';

/** An image chosen outside the field, by its catalog and reference. */
export interface PickedImage {
  catalog: string;
  image: string;
}

/** Everything a discovered entry can be searched by, in one string. Its name
 * first: an earlier hit ranks higher, and the length of a registry must not. */
function searchText(d: DiscoveredImage): string {
  return [d.displayName, d.app, d.version, d.image].filter(Boolean).join(' ');
}

/**
 * Catalog-assisted image field of the admin template form. The
 * template's `image` stays a free string end to end: the picker above
 * the field is an input helper, and the image input itself doubles as
 * the search box — whatever is typed both IS the value and
 * fuzzy-filters the entries of every catalog in a combobox dropdown (one
 * field, not a search box plus a result field). Choosing a catalog
 * limits the search to it; a single-image catalog fills the field right
 * on selection. Typing or pasting a raw reference always works, listed
 * or not.
 *
 * Which catalog is being browsed, and which one the image was picked
 * from, are purely local UI state (never part of TemplateInput). Only
 * enabled catalogs are offered — a disabled one is not a valid
 * suggestion source, and the field stays free-form for anything else.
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
  /** Fired on explicit picker selections (a discovered card, a version,
   * or a single-image catalog) with the image's supported protocols — the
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
  /** Fired on explicit picker selections (a discovered card, a version,
   * or a single-image catalog) with the architectures the pick is published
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
  // The catalog the image was picked from: another may list the same
  // reference with other protocols. '' = typed.
  const [origin, setOrigin] = useState('');
  const [open, setOpen] = useState(false);
  // A catalog just chosen is shown whole, until something is typed.
  const [browsing, setBrowsing] = useState(false);
  // The suggestion the arrow keys are on; -1 = none, Enter closes the list.
  const [active, setActive] = useState(-1);
  const group = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pressing = useRef(false);
  const warningId = useId();
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;

  const catalogs = (images.data?.data ?? []).filter((c) => c.enabled);
  // The catalog of a picked image takes over the one chosen in the menu,
  // until something is typed.
  const selected = catalogs.find((c) => c.name === (origin || catalogName));
  const entries = catalogEntries(catalogs);
  const searched = selected ? entries.filter((e) => e.catalog === selected) : entries;
  // A failed load counts nothing, and says nothing of a pick: it waits for data.
  const read = images.data !== undefined;

  const shown = open && searched.length > 0;
  const show = () => {
    setOpen(true);
    setActive(-1);
  };
  useEscape(shown, () => setOpen(false));
  // A press closes on its click, not on the blur that comes before it: the
  // list closing moves the form up, and the button pressed would miss its click.
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!group.current?.contains(e.target as Node)) setOpen(false);
    };
    const press = (e: MouseEvent) => {
      pressing.current = e.type === 'mousedown';
    };
    document.addEventListener('click', outside, true);
    document.addEventListener('mousedown', press, true);
    document.addEventListener('mouseup', press, true);
    return () => {
      pressing.current = false;
      document.removeEventListener('click', outside, true);
      document.removeEventListener('mousedown', press, true);
      document.removeEventListener('mouseup', press, true);
    };
  }, [open]);

  const allCatalogs = t('admin.templatesPage.imageCatalogAll', {
    count: read ? entries.length : undefined,
  });
  const options = [
    { id: ALL, icon: null, title: allCatalogs },
    ...catalogs.map((c) => ({
      id: c.name,
      icon: c.discovered?.[0]?.icon,
      os: c.discovered?.[0]?.os,
      title: c.displayName,
      subtitle: c.discovered?.length
        ? t('admin.templatesPage.imageCatalogCount', {
            count: entries.filter((e) => e.catalog === c).length,
          })
        : c.image,
    })),
  ];

  // The entry backing the CURRENT image value, if any — the
  // apply-recommendation action reads from it, not from the last click,
  // so it stays correct if the admin types over the field afterward.
  // A typed reference several catalogs list is the chosen catalog's, else nobody's.
  const listing = entries.filter((e) => e.rows.some((r) => r.image === image));
  const current =
    listing.find((e) => e.catalog.name === origin) ??
    listing.find((e) => e.catalog === selected) ??
    (listing.every((e) => e.catalog === listing[0].catalog) ? listing[0] : undefined);
  const currentRow = current?.rows.find((r) => r.image === image);
  // Else the field value is the query, unless it is a reference the catalogs
  // list: a choice made, not a search. An empty query lists everything
  // (fuzzyFilter passes it through untouched). Matching runs over every
  // version, so a non-default version still surfaces its entry's card; the
  // Set keeps the best-ranked hit per entry.
  const query = browsing || listing.length > 0 ? '' : image;
  const rows = searched.flatMap((entry) => entry.rows.map((row) => ({ row, entry })));
  const results = [
    ...new Set(fuzzyFilter(rows, query, ({ row }) => searchText(row)).map(({ entry }) => entry)),
  ];
  // Shown even for a single-version entry (no select): only versioned rows carry these fields.
  const warning = [
    currentRow?.deprecated && t('admin.templatesPage.versionDeprecatedWarning'),
    currentRow?.compatible === false &&
      t('admin.templatesPage.versionIncompatibleWarning', { range: currentRow.waas }),
  ]
    .filter(Boolean)
    .join(' ');

  const protocolsOf = (d: DiscoveredImage, { catalog }: CatalogEntry) =>
    orEntry(d.protocols, catalog.protocols);

  /** What picking an image writes. */
  const write = (d: DiscoveredImage, entry: CatalogEntry) => {
    onChange(d.image);
    onProtocols?.(protocolsOf(d, entry));
    onArchitectures?.(orEntry(d.architectures, entry.catalog.architectures));
  };
  const writeEntry = (d: DiscoveredImage, entry: CatalogEntry) => {
    write(d, entry);
    // A single-image catalog has no discovered metadata.
    if (entry.catalog.discovered?.length) onIdentity?.(d.displayName ?? '', d.description ?? '');
  };
  const pick = (entry: CatalogEntry) => {
    setOrigin(entry.catalog.name);
    // The version already in the field is kept.
    writeEntry(entry.rows.find((r) => r.image === image) ?? entry.defaultRow, entry);
    setOpen(false);
  };

  const selectCatalog = (id: string) => {
    setCatalogName(id === ALL ? '' : id);
    setOrigin('');
    setBrowsing(true);
    const own = entries.filter((e) => e.catalog.name === id);
    // Single-image mode: there is exactly one image to offer, no
    // suggestions to browse — fill the field right away.
    if (own.length === 1 && !own[0].catalog.discovered?.length) pick(own[0]);
    // Else drop the suggestions open: browsable before anything is typed.
    else {
      show();
      input.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') setOpen(false);
    else if (e.key === 'Enter' && shown) {
      // Never submits a search: the next Enter does, the list closed.
      e.preventDefault();
      if (results[active]) pick(results[active]);
      else setOpen(false);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown) {
        show();
        return;
      }
      if (results.length === 0) return;
      const last = results.length - 1;
      const next =
        e.key === 'ArrowDown' ? (active < last ? active + 1 : 0) : active > 0 ? active - 1 : last;
      setActive(next);
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
    }
  };

  // Kept past onPicked, for the notice; it arrives late (the registry is read first).
  const [asked, setAsked] = useState(picked);
  if (picked && picked !== asked) setAsked(picked);
  const lookUp = (choice?: PickedImage) => {
    const entry = entries.find(
      (e) => e.catalog.name === choice?.catalog && e.rows.some((r) => r.image === choice.image),
    );
    const row = entry?.rows.find((r) => r.image === choice?.image);
    return entry && row ? { entry, row } : undefined;
  };
  const found = read ? lookUp(picked) : undefined;
  // Adjusted while rendering: the catalog is browsed, as after a click.
  const from = found?.entry.catalog.name;
  if (from && !image && origin !== from) setOrigin(from);
  useEffect(() => {
    if (!picked || !read) return;
    // Never over what was typed while the catalogs were read.
    if (found && !image) writeEntry(found.row, found.entry);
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

  // The catalog first when a reference, maybe a digest, would push it out of sight.
  const subtitle = ({ defaultRow: d, rows, catalog }: CatalogEntry) =>
    (rows.length > 1
      ? [t('admin.templatesPage.imageVersions', { count: rows.length }), catalog.displayName]
      : d.version
        ? [d.version, catalog.displayName]
        : [catalog.displayName, d.image]
    ).join(', ');

  return (
    <div className="space-y-2">
      <div>
        <span className="text-sm text-muted">{t('admin.templatesPage.imageCatalog')}</span>
        <div className="mt-1">
          <ImagePicker
            label={t('admin.templatesPage.imageCatalog')}
            placeholder={allCatalogs}
            value={selected?.name ?? ALL}
            onChange={selectCatalog}
            options={options}
          />
        </div>
      </div>

      {/* No backdrop here, unlike ImagePicker: a backdrop would eat
          the first click on anything else (the catalog picker sits
          right above). Combobox semantics instead: the focus stays in the
          input, the arrow keys move through the suggestions, and Tab goes
          on to the next field, not through hundreds of them. */}
      <div
        ref={group}
        onBlur={(e) => {
          // Another window taking the focus leaves it on the element here.
          const left = document.activeElement !== e.target;
          if (left && !pressing.current && !e.currentTarget.contains(e.relatedTarget))
            setOpen(false);
        }}
      >
        {/* Not a single <label>: the apply-recommendation button must
            sit beside the field without becoming part of the input's
            accessible name (a control nested inside a <label> gets
            folded into the label text otherwise). aria-label on the
            input replaces the implicit label association. */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-muted">{t('admin.templatesPage.image')}</span>
          {currentRow?.recommended && onApplyRecommendation && (
            <button
              type="button"
              onClick={() =>
                onApplyRecommendation(currentRow.recommended!, protocolsOf(currentRow, current!))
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
          ref={input}
          role="combobox"
          aria-label={t('admin.templatesPage.image')}
          aria-autocomplete="list"
          aria-expanded={shown && results.length > 0}
          aria-controls={listId}
          aria-activedescendant={shown && results[active] ? optionId(active) : undefined}
          autoComplete="off"
          className="field mt-1"
          value={image}
          onChange={(e) => {
            setOrigin('');
            setBrowsing(false);
            onChange(e.target.value);
            show();
          }}
          onFocus={show}
          // Still focused after a pick, which closed the list.
          onClick={() => !open && show()}
          onKeyDown={onKeyDown}
          placeholder={searched.length > 0 ? t('admin.templatesPage.imageSearch') : undefined}
          required
        />
        {shown && results.length > 0 && (
          /* In-flow like ImagePicker's listbox: dialog bodies are
             overflow-y-auto scrollers and would clip an absolute
             popover — expanding in place pushes the form down. */
          <div
            role="listbox"
            id={listId}
            tabIndex={-1}
            aria-label={t('admin.templatesPage.image')}
            // Rows out of sight are not laid out: there can be hundreds.
            className="menu mt-1 max-h-60 overflow-y-auto *:[contain-intrinsic-size:auto_3rem] *:[content-visibility:auto]"
            // The focus stays in the input.
            onMouseDown={(e) => e.preventDefault()}
          >
            {results.map((entry, i) => (
              <ImageOptionCard
                key={`${entry.catalog.name} ${entry.defaultRow.image}`}
                id={optionId(i)}
                active={i === active}
                icon={entry.defaultRow.icon}
                os={entry.defaultRow.os}
                title={discoveredTitle(entry.defaultRow)}
                subtitle={subtitle(entry)}
                description={entry.defaultRow.description}
                profile={entry.defaultRow.profile}
                selected={entry === current}
                onSelect={() => pick(entry)}
              />
            ))}
          </div>
        )}
        {/* Always there: a status is read out when its text changes. */}
        <p
          role="status"
          className={
            shown && results.length === 0 ? 'menu mt-1 px-2.5 py-2.5 text-sm text-muted' : 'sr-only'
          }
        >
          {shown &&
            (results.length > 0
              ? t('admin.templatesPage.imageCatalogCount', { count: results.length })
              : t('admin.templatesPage.imageSearchEmpty'))}
        </p>
        {current && current.rows.length > 1 && (
          <select
            aria-label={t('admin.templatesPage.imageVersion')}
            aria-describedby={warning ? warningId : undefined}
            className="field mt-1"
            value={image}
            onChange={(e) => {
              setOrigin(current.catalog.name);
              // No onIdentity: every version inherits the entry's identity.
              write(
                current.rows.find((r) => r.image === e.target.value)!,
                current,
              );
            }}
          >
            {current.rows.map((r) => (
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
