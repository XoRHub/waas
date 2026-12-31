import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExperimentalLegend, ProtocolBadges } from '@/components/ProtocolBadge';
import {
  useAdminImages,
  useDeleteImage,
  useProtocolMeta,
  useSyncImage,
  useToggleImage,
  useUpsertImage,
} from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';
import { protocolMetaOf } from '@/lib/viewers/registry';
import type { CatalogImage } from '@/types';
import { GovernanceEditor } from './GovernanceEditor';
import { AdminPanel, DeleteButton, DeleteDialog, DenseTable, SearchField, fold } from './shared';

export function ImagesPage() {
  const { t } = useTranslation();
  const images = useAdminImages();
  const meta = useProtocolMeta().data?.data;
  const toggle = useToggleImage();
  const upsert = useUpsertImage();
  const sync = useSyncImage();
  const remove = useDeleteImage();
  const [search, setSearch] = useState('');
  // null = closed; 'new' = create; a CatalogImage = edit.
  const [editing, setEditing] = useState<CatalogImage | 'new' | null>(null);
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
        <button type="button" onClick={() => setEditing('new')} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {t('governance.newImage')}
        </button>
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
                        <button
                          type="button"
                          onClick={() => setEditing(img)}
                          aria-label={t('admin.imagesPage.edit', { name: img.displayName })}
                          className="btn text-ink hover:bg-soft"
                        >
                          {t('app.edit')}
                        </button>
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
      {editing && (
        <GovernanceEditor
          kind="workspaceimage"
          title={t(editing === 'new' ? 'governance.newImage' : 'governance.editImage')}
          name={editing === 'new' ? '' : editing.name}
          isNew={editing === 'new'}
          body={editing === 'new' ? undefined : imageBody(editing)}
          onSave={(name, body) =>
            upsert.mutate({ name, body }, { onSuccess: () => setEditing(null) })
          }
          pending={upsert.isPending}
          error={upsert.error?.message}
          onClose={() => {
            upsert.reset();
            setEditing(null);
          }}
        />
      )}
    </AdminPanel>
  );
}

// imageBody strips read-only projection fields, leaving the PUT payload.
// `catalog` here is the read-only sync STATUS (stripped like the rest);
// the editable sync source is echoed as `catalogSource` and renamed back
// to the payload key `catalog`, so editing a catalog-synced entry
// round-trips its sync source instead of silently wiping it.
function imageBody(img: CatalogImage): Record<string, unknown> {
  const { name: _n, templates: _t, catalog: _c, discovered: _d, catalogSource, ...body } = img;
  void _n;
  void _t;
  void _c;
  void _d;
  return catalogSource ? { ...body, catalog: catalogSource } : body;
}
