import { useTranslation } from 'react-i18next';
import type { useSyncImage } from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';
import type { CatalogImage } from '@/types';

/** The last sync of a catalog, with what failed, and the way to run one. */
export function SyncStatus({
  image,
  sync,
}: {
  image: CatalogImage;
  sync: ReturnType<typeof useSyncImage>;
}) {
  const { t } = useTranslation();
  const { catalog } = image;
  if (!catalog) return null;
  return (
    <>
      <span className="mr-2 text-muted">
        {catalog.lastSyncTime
          ? `${formatDateTime(catalog.lastSyncTime)} · ${t('governance.syncEntries', { count: image.discovered?.length ?? 0 })}`
          : t('governance.syncNever')}
      </span>
      <button
        type="button"
        onClick={() => sync.mutate(image.name)}
        disabled={sync.isPending}
        aria-label={t('admin.imagesPage.sync', { name: image.displayName })}
        className="focus-ring rounded-control underline disabled:opacity-40"
      >
        {sync.isPending && sync.variables === image.name
          ? t('governance.syncing')
          : t('governance.syncNow')}
      </button>
      {catalog.lastSyncError && (
        <p className="max-w-sm break-words text-danger">
          {t('governance.syncFailed')}: {catalog.lastSyncError}
        </p>
      )}
      {sync.isError && sync.variables === image.name && (
        <p role="alert" className="max-w-sm break-words text-danger">
          {sync.error.message}
        </p>
      )}
    </>
  );
}
