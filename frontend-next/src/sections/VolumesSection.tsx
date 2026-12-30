import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { Icon } from '@/components/Icon';
import { SkeletonGrid } from '@/components/SkeletonGrid';
import { useDeleteVolume, useQuota, useVolumes } from '@/hooks/useApi';
import { useConfirmByName } from '@/hooks/useConfirmByName';
import { formatDateTime, formatDaysAgo } from '@/lib/datetime';
import { displayMemory, parseMemory, showQuantity, volumeLabel } from '@/lib/quantity';
import type { RetainedVolume } from '@/types';

// VolumesSection: the user's retained volumes — origin, size, date, reuse
// and deletion (server checks ownership, every deletion is audited).
export function VolumesSection({ onReuse }: { onReuse: (volume: RetainedVolume) => void }) {
  const { t, i18n } = useTranslation();
  const volumes = useVolumes();
  const removeVolume = useDeleteVolume();
  const [deleting, setDeleting] = useState<RetainedVolume | null>(null);
  const confirm = useConfirmByName(t('volumes.typeVolumeName'), deleting?.name ?? '');
  const blocked = removeVolume.isPending || !confirm.confirmed;

  if (volumes.isPending) return <SkeletonGrid count={3} />;
  if (volumes.isError) {
    return <p className="wallpaper-note text-sm text-danger">{t('portal.loadError')}</p>;
  }
  const items = volumes.data.data;
  if (items.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-line-strong bg-surface p-10 text-center">
        <p className="text-muted">{t('volumes.empty')}</p>
      </div>
    );
  }
  const originOf = (v: RetainedVolume) => v.originWorkspace || t('volumes.unknownOrigin');
  return (
    <div className="space-y-6">
      <p className="wallpaper-note max-w-3xl">{t('volumes.intro')}</p>
      <StorageUse />
      <div className="card-grid">
        {items.map((v) => (
          <div
            key={`${v.namespace}/${v.name}`}
            className="panel flex min-w-0 flex-col [--stage:var(--waas-stage-ok)]"
          >
            <div className="card-stage h-21 rounded-t-card" />
            <div className="card-body flex flex-1 flex-col rounded-b-card pt-3 pr-3.5 pb-3.5 pl-4.5 text-sm text-muted">
              <h2 title={originOf(v)} className="truncate text-[19px] font-bold text-ink">
                {originOf(v)}
              </h2>
              {v.retainedAt && (
                <p>
                  {t('volumes.retainedAgo', { ago: formatDaysAgo(v.retainedAt, i18n.language) })}
                </p>
              )}
              <p>
                {showQuantity(v.size, parseMemory, displayMemory)}
                {v.retainedAt && (
                  <>
                    {' · '}
                    <time dateTime={v.retainedAt}>{formatDateTime(v.retainedAt)}</time>
                  </>
                )}
              </p>
              <p className="mt-1.5 mb-4 font-mono text-[13px] break-all">
                <span className="block">{v.name}</span>
                <span className="block">{v.namespace}</span>
              </p>
              <div className="mt-auto flex gap-2">
                <button
                  type="button"
                  onClick={() => onReuse(v)}
                  aria-label={t('volumes.reuseName', { name: v.name, namespace: v.namespace })}
                  className="btn-outline flex-1 py-2"
                >
                  {t('volumes.reuse')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    confirm.reset();
                    setDeleting(v);
                  }}
                  aria-label={t('volumes.deleteName', { name: v.name, namespace: v.namespace })}
                  title={t('app.delete')}
                  className="btn-outline px-2.5 py-2 text-danger"
                >
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {deleting && (
        <Dialog
          title={t('volumes.deleteVolumeTitle', {
            name: deleting.originWorkspace || deleting.name,
          })}
          onClose={() => setDeleting(null)}
          onSubmit={(e) => {
            e.preventDefault();
            if (blocked) return;
            removeVolume.mutate(
              { namespace: deleting.namespace, name: deleting.name },
              {
                // Another volume's dialog may be open by then.
                onSuccess: () =>
                  setDeleting((shown) =>
                    shown?.namespace === deleting.namespace && shown.name === deleting.name
                      ? null
                      : shown,
                  ),
              },
            );
          }}
          danger
          footer={
            <DialogActions
              onCancel={() => setDeleting(null)}
              label={t('volumes.deleteVolume')}
              disabled={blocked}
              danger="destroy"
            />
          }
        >
          <div className="space-y-3 text-sm break-words text-ink">
            <p>
              {t('volumes.deleteVolumeWarning', {
                volume: volumeLabel(deleting),
                namespace: deleting.namespace,
              })}
            </p>
            {confirm.field}
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** What fills the storage quota: the live homes, and the volumes kept. */
function StorageUse() {
  const { t } = useTranslation();
  const q = useQuota().data?.data;
  if (!q?.used?.storage) return null;
  const used = parseMemory(q.used.storage);
  const kept = parseMemory(q.retainedStorage ?? '0');
  const limit = q.limits?.storage;
  const max = limit == null ? undefined : parseMemory(limit);
  const parts = [
    { key: 'storageWorkspaces', bytes: used - kept, color: 'bg-ok' },
    { key: 'storageRetained', bytes: kept, color: 'bg-pause' },
    ...(max === undefined
      ? []
      : [{ key: 'storageFree', bytes: Math.max(max - used, 0), color: 'bg-line' }]),
  ];
  const show = (quantity: string) => showQuantity(quantity, parseMemory, displayMemory);

  return (
    <div className="panel max-w-3xl px-4.5 py-4 text-sm text-ink">
      <p className="text-lg font-bold">
        {limit == null
          ? t('volumes.storageUsedUnlimited', { used: show(q.used.storage) })
          : t('volumes.storageUsed', { used: show(q.used.storage), limit: show(limit) })}
      </p>
      {/* A unit the parser does not know: the server's figures, no split. */}
      {parts.every((p) => !Number.isNaN(p.bytes)) && (
        <>
          {max !== undefined && (
            <div aria-hidden="true" className="mt-2 flex h-4.5 gap-0.5 overflow-hidden rounded-xs">
              {parts.map((p) => (
                <div key={p.key} className={p.color} style={{ flex: `${p.bytes} 0 0` }} />
              ))}
            </div>
          )}
          <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`size-3 rounded-xs border border-line-strong ${p.color}`}
                />
                {t(`volumes.${p.key}`, { size: displayMemory(p.bytes) })}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
