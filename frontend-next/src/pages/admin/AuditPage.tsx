import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuditLogs } from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';

const PAGE_SIZE = 25;

interface Filters {
  actor: string;
  action: string;
  from: string;
  to: string;
}

const emptyFilters: Filters = { actor: '', action: '', from: '', to: '' };

export function AuditPage() {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  // The page of an account leads here with its name as the actor.
  const [asked] = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => ({
    ...emptyFilters,
    actor: asked.get('actor') ?? '',
  }));
  const audit = useAuditLogs({ page, pageSize: PAGE_SIZE, ...filters });

  // Any filter change restarts from page 1; the filters themselves are
  // kept across page moves (they live in the same query).
  const setFilter = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  if (audit.isPending) {
    return <p className="wallpaper-note">{t('app.loading')}</p>;
  }
  if (audit.isError) {
    return <p className="wallpaper-note text-danger">{t('app.error')}</p>;
  }

  const entries = audit.data.data;
  const total = audit.data.meta?.total ?? entries.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(filters.actor || filters.action || filters.from || filters.to);

  return (
    <div className="space-y-3">
      <div className="panel flex flex-wrap items-center gap-2 p-3">
        <input
          className="field-sm w-auto"
          placeholder={t('admin.auditPage.filterActor')}
          value={filters.actor}
          onChange={(e) => setFilter({ actor: e.target.value })}
        />
        <input
          className="field-sm w-auto"
          placeholder={t('admin.auditPage.filterAction')}
          value={filters.action}
          onChange={(e) => setFilter({ action: e.target.value })}
        />
        <label className="flex items-center gap-1 text-sm text-muted">
          {t('admin.auditPage.filterFrom')}
          <input
            type="date"
            className="field-sm w-auto"
            value={filters.from}
            onChange={(e) => setFilter({ from: e.target.value })}
          />
        </label>
        <label className="flex items-center gap-1 text-sm text-muted">
          {t('admin.auditPage.filterTo')}
          <input
            type="date"
            className="field-sm w-auto"
            value={filters.to}
            onChange={(e) => setFilter({ to: e.target.value })}
          />
        </label>
        {hasFilters && (
          <button
            type="button"
            className="text-sm text-primary hover:underline"
            onClick={() => setFilter(emptyFilters)}
          >
            {t('admin.auditPage.clearFilters')}
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <p className="wallpaper-note">
          {hasFilters ? t('admin.auditPage.noMatch') : t('admin.auditPage.empty')}
        </p>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-muted">
              <tr>
                <th className="px-4 py-3">{t('admin.auditPage.when')}</th>
                <th className="px-4 py-3">{t('admin.auditPage.actor')}</th>
                <th className="px-4 py-3">{t('admin.auditPage.action')}</th>
                <th className="px-4 py-3">{t('admin.auditPage.resource')}</th>
                <th className="px-4 py-3">{t('admin.auditPage.ip')}</th>
              </tr>
            </thead>
            <tbody className="text-ink">
              {entries.map((entry) => (
                <tr key={entry.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 whitespace-nowrap">
                    {formatDateTime(entry.occurredAt)}
                  </td>
                  <td className="px-4 py-3">{entry.actorUsername || entry.actorId || '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs">{entry.action}</td>
                  <td className="px-4 py-3">
                    {entry.resourceType}
                    {entry.detail ? ` · ${entry.detail}` : ''}
                  </td>
                  <td className="px-4 py-3">{entry.clientIp || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="panel flex items-center justify-between p-3 text-sm text-muted">
        <span>{t('admin.auditPage.pageOf', { page, pages, total })}</span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            className="btn-outline"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            {t('admin.auditPage.prev')}
          </button>
          <button
            type="button"
            disabled={page >= pages}
            className="btn-outline"
            onClick={() => setPage((p) => Math.min(pages, p + 1))}
          >
            {t('admin.auditPage.next')}
          </button>
        </div>
      </div>
    </div>
  );
}
