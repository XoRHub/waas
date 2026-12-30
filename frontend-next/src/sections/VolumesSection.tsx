import { useTranslation } from 'react-i18next';
import { SkeletonGrid } from '@/components/SkeletonGrid';
import { useDeleteVolume, useVolumes } from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';

// VolumesSection: the user's retained volumes — origin, size, date, and
// deletion (server checks ownership, every deletion is audited).
export function VolumesSection() {
  const { t } = useTranslation();
  const volumes = useVolumes();
  const removeVolume = useDeleteVolume();

  if (volumes.isPending) return <SkeletonGrid count={3} />;
  if (volumes.isError) {
    return <p className="wallpaper-note text-sm text-danger">{t('portal.loadError')}</p>;
  }
  const items = volumes.data.data;
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong bg-surface p-10 text-center">
        <p className="text-muted">{t('volumes.empty')}</p>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl bg-surface shadow-sm">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-line text-xs uppercase text-muted">
          <tr>
            <th className="px-4 py-3">{t('volumes.name')}</th>
            <th className="px-4 py-3">{t('volumes.size')}</th>
            <th className="px-4 py-3">{t('volumes.origin')}</th>
            <th className="px-4 py-3">{t('volumes.retainedAt')}</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody>
          {items.map((v) => (
            <tr key={`${v.namespace}/${v.name}`} className="border-b border-line last:border-0">
              <td className="px-4 py-3 font-medium text-ink">
                {v.name}
                <span className="ml-2 text-xs font-normal text-muted">{v.namespace}</span>
              </td>
              <td className="px-4 py-3 text-muted">{v.size}</td>
              <td className="px-4 py-3 text-muted">{v.originWorkspace || '—'}</td>
              <td className="px-4 py-3 text-muted">{formatDateTime(v.retainedAt)}</td>
              <td className="px-4 py-3 text-right">
                <button
                  onClick={() => {
                    if (window.confirm(t('volumes.deleteVolumeConfirm', { name: v.name }))) {
                      removeVolume.mutate({ namespace: v.namespace, name: v.name });
                    }
                  }}
                  disabled={removeVolume.isPending}
                  className="rounded-md border border-line-strong px-3 py-1 text-sm text-danger hover:bg-error-bg disabled:opacity-40"
                >
                  {t('app.delete')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 py-3 text-xs text-muted">{t('volumes.quotaNote')}</p>
    </div>
  );
}
