import { useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ExperimentalLegend, ProtocolBadges } from '@/components/ProtocolBadge';
import {
  useAdminImages,
  useDeleteImage,
  useProtocolMeta,
  useSyncImage,
  useToggleImage,
} from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';
import { protocolMetaOf } from '@/lib/viewers/registry';
import type { CatalogImage } from '@/types';
import { imagePath } from './ImagePage';
import { AdminPanel, DeleteButton, DeleteDialog, DenseTable, SearchField, fold } from './shared';

export function ImagesPage() {
  const { t } = useTranslation();
  const images = useAdminImages();
  const meta = useProtocolMeta().data?.data;
  const toggle = useToggleImage();
  const sync = useSyncImage();
  const remove = useDeleteImage();
  const [search, setSearch] = useState('');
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
        <Link to={imagePath()} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {t('governance.newImage')}
        </Link>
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
                          toggle.mutate({ name: img.name, enabled: !img.enabled });
                        }}
                      />
                    </td>
                    <td className="min-w-48 text-xs">
                      {img.catalog ? (
                        <>
                          <span className="mr-2 text-muted">
                            {img.catalog.lastSyncTime
                              ? `${formatDateTime(img.catalog.lastSyncTime)} · ${t('governance.syncEntries', { count: img.discovered?.length ?? 0 })}`
                              : t('governance.syncNever')}
                          </span>
                          <button
                            type="button"
                            onClick={() => sync.mutate(img.name)}
                            disabled={sync.isPending}
                            aria-label={t('admin.imagesPage.sync', { name: img.displayName })}
                            className="focus-ring rounded-control underline disabled:opacity-40"
                          >
                            {sync.isPending && sync.variables === img.name
                              ? t('governance.syncing')
                              : t('governance.syncNow')}
                          </button>
                          {img.catalog.lastSyncError && (
                            <p className="max-w-sm break-words text-danger">
                              {t('governance.syncFailed')}: {img.catalog.lastSyncError}
                            </p>
                          )}
                          {sync.isError && sync.variables === img.name && (
                            <p role="alert" className="max-w-sm break-words text-danger">
                              {sync.error.message}
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="text-muted">
                          {img.image ? t('admin.imagesPage.singleImage') : '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1">
                        <Link
                          to={imagePath(img.name)}
                          aria-label={t('admin.imagesPage.edit', { name: img.displayName })}
                          className="btn text-ink hover:bg-soft"
                        >
                          {t('app.edit')}
                        </Link>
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
