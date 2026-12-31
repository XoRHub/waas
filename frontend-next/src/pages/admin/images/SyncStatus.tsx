import { useTranslation } from 'react-i18next';
import type { useSyncImage } from '@/hooks/useApi';
import { groupDiscovered } from '@/lib/catalogVersions';
import { formatDateTime } from '@/lib/datetime';
import type { CatalogImage } from '@/types';

/** The last sync of a catalog, with what failed, and the way to run one. */
export function SyncStatus({
  image,
  sync,
  unsaved,
}: {
  image: CatalogImage;
  sync: ReturnType<typeof useSyncImage>;
  /** The source on screen is not the stored one the sync would read. */
  unsaved?: boolean;
}) {
  const { t } = useTranslation();
  const { catalog } = image;
  if (!catalog) return null;
  // Its message carries the stored error: one of the two is shown.
  const failed = sync.isError && sync.variables === image.name;
  return (
    <>
      <span className="mr-2 text-muted">
        {catalog.lastSyncTime
          ? `${formatDateTime(catalog.lastSyncTime)} · ${t('governance.syncEntries', { count: groupDiscovered(image.discovered ?? []).length })}`
          : t('governance.syncNever')}
      </span>
      <button
        type="button"
        onClick={() => sync.mutate(image.name)}
        disabled={sync.isPending || unsaved}
        aria-label={t('admin.imagesPage.sync', { name: image.displayName })}
        className="focus-ring rounded-control underline disabled:opacity-40"
      >
        {sync.isPending && sync.variables === image.name
          ? t('governance.syncing')
          : t('governance.syncNow')}
      </button>
      {unsaved && <p className="text-muted">{t('admin.imagesPage.syncUnsaved')}</p>}
      {catalog.lastSyncError && !failed && (
        <p className="max-w-sm break-words text-danger">
          {t('governance.syncFailed')}: {catalog.lastSyncError}
        </p>
      )}
      {failed && (
        <p role="alert" className="max-w-sm break-words text-danger">
          {sync.error.message}
        </p>
      )}
    </>
  );
}
