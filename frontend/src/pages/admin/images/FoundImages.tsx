import { memo, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { AppIcon, ProfileBadge } from '@/components/ImageOptionCard';
import { SlideLink } from '@/components/SlideLink';
import { useSyncImage } from '@/hooks/useApi';
import { useListSearch } from '@/hooks/useListSearch';
import { useSlideTo } from '@/hooks/useSlideTo';
import { discoveredTitle, groupDiscovered, orEntry, versionMarkers } from '@/lib/catalogVersions';
import { fold } from '@/lib/fuzzy';
import { keep, kept } from '@/lib/kept';
import { protocolLabel } from '@/lib/viewers/registry';
import type { CatalogImage } from '@/types';
import { DenseTable, SearchField } from '../shared';
import { templateFromImagePath } from '../TemplatePage';
import { SyncStatus } from './SyncStatus';

/** What the last sync of a catalog found, one line per entry. Read only:
 * none of it is saved with the image. Memoized: it can be long, and the
 * form around it renders on every keystroke. */
export const FoundImages = memo(function FoundImages({
  image,
  unsaved,
}: {
  image: CatalogImage;
  unsaved: boolean;
}) {
  const { t } = useTranslation();
  const sync = useSyncImage();
  const slideTo = useSlideTo();
  const [search, setSearch] = useListSearch(`images/${image.name}`);
  const queryClient = useQueryClient();
  const scrollName = `scroll images/${image.name}`;
  const table = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = table.current?.firstElementChild;
    if (box) box.scrollTop = kept<number>(queryClient, scrollName) ?? 0;
  }, [queryClient, scrollName]);
  const groups = groupDiscovered(image.discovered ?? []);
  const q = fold(search.trim());
  const shown = groups.filter(({ rows }) =>
    rows.some((d) =>
      [d.displayName, d.app, d.image, d.version, d.description].some((text) =>
        fold(text ?? '').includes(q),
      ),
    ),
  );

  return (
    <section aria-label={t('admin.imagesPage.found')} className="space-y-3">
      <div className="text-xs">
        <SyncStatus image={image} sync={sync} unsaved={unsaved} />
      </div>
      {groups.length === 0 ? (
        <p className="text-sm text-muted">
          {t(`admin.imagesPage.${image.catalog?.lastSyncTime ? 'foundEmpty' : 'foundNever'}`)}
        </p>
      ) : (
        <>
          {/* A disabled catalog offers nothing, as in the template editor. */}
          {image.enabled && <p className="text-xs text-muted">{t('admin.imagesPage.foundHint')}</p>}
          <SearchField label={t('admin.imagesPage.search')} value={search} onChange={setSearch} />
          <p role="status" className="text-xs text-muted">
            {shown.length === 0
              ? t('admin.imagesPage.noMatch')
              : t('admin.imagesPage.foundCount', { count: shown.length })}
          </p>
          {shown.length > 0 && (
            // Its own scroll, header pinned: a catalog can hold hundreds of rows.
            // In the height left in the window, or its basis when that is less.
            <div
              ref={table}
              onScrollCapture={(e) =>
                keep(queryClient, scrollName, (e.target as Element).scrollTop)
              }
              className="fill-page flex min-h-0 shrink-0 grow basis-80 flex-col sm:basis-48 [&>div]:mt-0 [&>div]:overflow-y-auto [&>div]:scroll-pt-10 [&_thead]:sticky [&_thead]:top-0 [&_thead]:bg-surface"
            >
              <DenseTable
                actions={false}
                columns={[
                  t('governance.image'),
                  t('admin.imagesPage.reference'),
                  t('admin.imagesPage.version'),
                  t('admin.imagesPage.architectures'),
                  t('governance.protocols'),
                ]}
              >
                {shown.map(({ defaultRow: d, rows }) => {
                  const architectures = orEntry(d.architectures, image.architectures);
                  const protocols = orEntry(d.protocols, image.protocols);
                  const version = d.version || '—';
                  const markers = versionMarkers(d, t);
                  const to = image.enabled ? templateFromImagePath(image.name, d.image) : undefined;
                  return (
                    <tr
                      key={d.image}
                      className={`border-t border-line align-top ${to ? 'cursor-pointer hover:bg-soft' : ''}`}
                      // The link is the keyboard's way; a text being selected is not a click.
                      onClick={(e) => {
                        // A modified click asks for something else than leaving this page.
                        if (!to || e.ctrlKey || e.metaKey || e.shiftKey) return;
                        if ((e.target as Element).closest('a')) return;
                        if (!window.getSelection()?.toString()) slideTo(to);
                      }}
                    >
                      <td className="min-w-48">
                        <div className="flex gap-2">
                          <AppIcon icon={d.icon} os={d.os} size={24} className="size-6" />
                          <div className="min-w-0">
                            {to ? (
                              <SlideLink
                                to={to}
                                aria-label={t('admin.imagesPage.createFrom', {
                                  name: discoveredTitle(d),
                                })}
                                className="focus-ring mr-1.5 font-bold hover:underline"
                              >
                                {discoveredTitle(d)}
                              </SlideLink>
                            ) : (
                              <span className="mr-1.5 font-bold">{discoveredTitle(d)}</span>
                            )}
                            <ProfileBadge profile={d.profile} />
                            {d.description && (
                              <span className="line-clamp-2 max-w-xs text-xs text-muted">
                                {d.description}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="block max-w-56 min-w-40 font-mono text-xs break-all text-muted">
                          {d.image}
                        </span>
                      </td>
                      <td>
                        {rows.length > 1
                          ? t('admin.imagesPage.versions', { version, count: rows.length - 1 })
                          : version}
                        {markers.length > 0 && (
                          <span className="block text-xs text-wait-fg">({markers.join(', ')})</span>
                        )}
                      </td>
                      <td>{architectures.join(', ') || '—'}</td>
                      <td>{protocols.map(protocolLabel).join(', ') || '—'}</td>
                    </tr>
                  );
                })}
              </DenseTable>
            </div>
          )}
        </>
      )}
    </section>
  );
});
