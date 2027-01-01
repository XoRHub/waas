import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExperimentalLegend, ProtocolBadges } from '@/components/ProtocolBadge';
import { SlideLink } from '@/components/SlideLink';
import {
  useAdminImages,
  useDeleteImage,
  useProtocolMeta,
  useSyncImage,
  useToggleImage,
} from '@/hooks/useApi';
import { useListSearch } from '@/hooks/useListSearch';
import { fold } from '@/lib/fuzzy';
import { protocolMetaOf } from '@/lib/viewers/registry';
import { toastSuccess } from '@/stores/toastStore';
import type { CatalogImage } from '@/types';
import { imagePath } from './ImagePage';
import { SyncStatus } from './images/SyncStatus';
import { AdminPanel, DeleteButton, DeleteDialog, DenseTable, SearchField } from './shared';

export function ImagesPage() {
  const { t } = useTranslation();
  const images = useAdminImages();
  const meta = useProtocolMeta().data?.data;
  const toggle = useToggleImage();
  const sync = useSyncImage();
  const remove = useDeleteImage();
  const [search, setSearch] = useListSearch('images');
  const [deleting, setDeleting] = useState<CatalogImage | null>(null);

  const items = images.data?.data;
  const q = fold(search.trim());
  const shown = (items ?? []).filter((img) =>
    [img.name, img.displayName, img.image ?? img.registry ?? ''].some((text) =>
      fold(text).includes(q),
    ),
  );
  const experimental = shown.some((img) =>
    img.protocols?.some((p) => protocolMetaOf(meta, p)?.experimental),
  );

  return (
    <AdminPanel
      title={t('admin.images')}
      intro={t('admin.imagesPage.intro')}
      action={
        <SlideLink to={imagePath()} className="btn-outline py-2 text-action">
          <span aria-hidden="true">+ </span>
          {t('governance.newImage')}
        </SlideLink>
      }
    >
      <div className="mt-6 space-y-3">
        {images.isPending && <p className="text-muted">{t('app.loading')}</p>}
        {images.isError && <p className="text-danger">{t('app.error')}</p>}
        {items?.length === 0 && <p className="text-muted">{t('governance.noImages')}</p>}

        {items && items.length > 0 && (
          <>
            <SearchField label={t('admin.imagesPage.search')} value={search} onChange={setSearch} />
            {experimental && <ExperimentalLegend />}
            {shown.length === 0 ? (
              <p role="status" className="text-muted">
                {t('admin.imagesPage.noMatch')}
              </p>
            ) : (
              <DenseTable
                columns={[
                  t('governance.image'),
                  t('governance.protocols'),
                  t('admin.imagesPage.access'),
                  t('admin.imagesPage.enabled'),
                  t('governance.sync'),
                ]}
              >
                {shown.map((img) => (
                  <tr key={img.name} className="border-t border-line">
                    <td>
                      <span className="block font-bold">{img.displayName}</span>
                      <span className="block max-w-xs font-mono text-xs break-all text-muted">
                        {img.image ?? img.registry}
                      </span>
                    </td>
                    <td>
                      <ProtocolBadges
                        protocols={(img.protocols ?? []).map((name) => ({ name }))}
                        meta={meta}
                      />
                    </td>
                    <td>{img.allowedGroups?.join(', ') || t('governance.everyone')}</td>
                    <td>
                      <input
                        type="checkbox"
                        role="switch"
                        className="switch block aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
                        aria-label={t('admin.imagesPage.enabledSwitch', { name: img.displayName })}
                        checked={img.enabled}
                        // Not `disabled`: that would drop the keyboard focus.
                        aria-disabled={toggle.isPending}
                        onChange={() => {
                          if (toggle.isPending) return;
                          toggle.mutate(
                            { name: img.name, enabled: !img.enabled },
                            {
                              onSuccess: () =>
                                toastSuccess(
                                  t(`toast.${img.enabled ? 'imageDisabled' : 'imageEnabled'}`, {
                                    name: img.displayName,
                                  }),
                                ),
                            },
                          );
                        }}
                      />
                    </td>
                    <td className="min-w-48 text-xs">
                      {img.catalog ? (
                        <SyncStatus image={img} sync={sync} />
                      ) : (
                        <span className="text-muted">
                          {img.image ? t('admin.imagesPage.singleImage') : '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1">
                        <SlideLink
                          to={imagePath(img.name)}
                          aria-label={t('admin.imagesPage.edit', { name: img.displayName })}
                          className="btn text-ink hover:bg-soft"
                        >
                          {t('app.edit')}
                        </SlideLink>
                        <DeleteButton
                          label={t('admin.imagesPage.delete', { name: img.displayName })}
                          disabled={remove.isPending}
                          onClick={() => setDeleting(img)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </DenseTable>
            )}
          </>
        )}
        <p className="pt-3 text-xs text-muted">{t('governance.gitopsNote')}</p>
      </div>

      {deleting && (
        <DeleteDialog
          title={t('admin.imagesPage.deleteTitle', { name: deleting.displayName })}
          warning={t('governance.deleteImageConfirm')}
          pending={remove.isPending}
          onClose={() => setDeleting(null)}
          onDelete={() =>
            remove.mutate(deleting.name, {
              // Another image's dialog may be open by then.
              onSuccess: () => setDeleting((open) => (open?.name === deleting.name ? null : open)),
            })
          }
        />
      )}
    </AdminPanel>
  );
}
