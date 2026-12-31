import { useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAdminUsage, useDeleteUser, useUsers } from '@/hooks/useApi';
import { formatDateTime } from '@/lib/datetime';
import { fold } from '@/lib/fuzzy';
import { displayMemory, parseMemory, showQuantity, showSizing } from '@/lib/quantity';
import { Gauge, amountGauge, countGauge } from '@/sections/QuotaGauges';
import { useAuthStore } from '@/stores/authStore';
import type { User } from '@/types';
import { userPath } from './UserPage';
import { AdminPanel, DeleteButton, DeleteDialog, DenseTable, SearchField } from './shared';

/** What a person is called: the name they chose, else the one they sign in with. */
const nameOf = (user: User) => user.displayName || user.username;

export function UsersPage() {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.usersPage.${key}`, params ?? {});
  const users = useUsers();
  const usage = useAdminUsage();
  const remove = useDeleteUser();
  const me = useAuthStore((s) => s.user);
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<User | null>(null);

  const items = users.data?.data;
  // The list is one page (useUsers): say so when the server holds more.
  const total = users.data?.meta?.total ?? 0;
  // The policy and what is used come from another read, a row per account.
  const usageOf = new Map(usage.data?.data.map((row) => [row.userId, row]));
  const q = fold(search.trim());
  const shown = (items ?? []).filter((user) =>
    [user.username, user.displayName ?? '', user.email ?? '', ...(user.groups ?? [])].some((text) =>
      fold(text).includes(q),
    ),
  );
  // A deleted account keeps a usage row, without a name.
  const orphans = usage.data?.data.filter((row) => !row.username).length ?? 0;
  const owned = deleting ? (usageOf.get(deleting.id)?.workspaces ?? 0) : 0;

  return (
    <AdminPanel
      title={t('admin.users')}
      intro={tp('intro')}
      action={
        <Link to={userPath()} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {tp('new')}
        </Link>
      }
    >
      <div className="mt-6 space-y-3">
        {users.isPending && <p className="text-muted">{t('app.loading')}</p>}
        {users.isError && <p className="text-danger">{t('app.error')}</p>}
        {usage.isError && (
          <p role="alert" className="text-sm text-danger">
            {tp('usageError')}
          </p>
        )}

        {items && (
          <>
            <SearchField label={tp('search')} value={search} onChange={setSearch} />
            {total > items.length && (
              <p className="text-sm text-muted">
                {tp('shownOfTotal', { shown: items.length, total })}
              </p>
            )}
            {shown.length === 0 ? (
              <p role="status" className="text-muted">
                {tp(total > items.length ? 'noMatchShown' : 'noMatch')}
              </p>
            ) : (
              <DenseTable
                columns={[
                  tp('person'),
                  tp('groups'),
                  tp('policy'),
                  t('portal.quotaWorkspaces'),
                  t('portal.quotaRunning'),
                  tp('compute'),
                  t('portal.quotaStorage'),
                  tp('lastLogin'),
                ]}
              >
                {shown.map((user) => {
                  const row = usageOf.get(user.id);
                  const name = nameOf(user);
                  // No policy: nothing is allowed, which no gauge says.
                  const gauges = row?.policy
                    ? [
                        countGauge(t('portal.quotaWorkspaces'), row.workspaces, row.maxWorkspaces),
                        countGauge(
                          t('portal.quotaRunning'),
                          row.runningWorkspaces,
                          row.maxRunningWorkspaces,
                        ),
                        amountGauge(t, row, 'storage'),
                      ]
                    : undefined;
                  const plain = row && [
                    row.workspaces,
                    row.runningWorkspaces,
                    showQuantity(row.used?.storage ?? '0', parseMemory, displayMemory),
                  ];
                  const amount = (i: number) =>
                    gauges ? <Gauge {...gauges[i]} compact /> : (plain?.[i] ?? '—');
                  const compute = () => {
                    if (!row) return '—';
                    const running = row.runningWorkspaces > 0;
                    if (!row.limits?.cpu && !row.limits?.memory)
                      return running ? showSizing(row.used ?? {}) : tp('noCompute');
                    return (['cpu', 'memory'] as const).map((key) => {
                      if (!row.limits?.[key])
                        return <div key={key}>{showSizing({ [key]: row.used?.[key] })}</div>;
                      const gauge = amountGauge(t, row, key);
                      // No heading tells cores apart: they carry their unit.
                      return (
                        <Gauge
                          key={key}
                          {...gauge}
                          unit={key === 'cpu' ? ' vCPU' : gauge.unit}
                          compact
                        />
                      );
                    });
                  };
                  return (
                    <tr key={user.id} className="border-t border-line">
                      <td>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-bold break-words">{name}</span>
                          {user.role === 'admin' && (
                            <span className="chip bg-tint text-on-tint">{tp('admin')}</span>
                          )}
                          {!user.active && (
                            <span className="chip bg-soft text-muted">{tp('inactive')}</span>
                          )}
                        </span>
                        <span className="block max-w-xs text-xs break-all text-muted">
                          {[user.displayName && user.username, user.email]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </td>
                      <td className="max-w-48 break-words">
                        {user.groups?.join(', ') || tp('noGroups')}
                      </td>
                      <td className="break-words">
                        {!row ? (
                          '—'
                        ) : row.policy ? (
                          row.policy
                        ) : (
                          <span className="text-danger">{tp('noPolicy')}</span>
                        )}
                      </td>
                      <td className="min-w-24">{amount(0)}</td>
                      <td className="min-w-24">{amount(1)}</td>
                      <td className="min-w-28 whitespace-nowrap">{compute()}</td>
                      <td className="min-w-28">{amount(2)}</td>
                      <td className="whitespace-nowrap">
                        {formatDateTime(user.lastLoginAt, { fallback: tp('never') })}
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            to={userPath(user.id)}
                            aria-label={tp('edit', { name })}
                            className="btn text-ink hover:bg-soft"
                          >
                            {t('app.edit')}
                          </Link>
                          {/* The server refuses it: nobody deletes their own account. */}
                          {user.id !== me?.id && (
                            <DeleteButton
                              label={tp('delete', { name })}
                              disabled={remove.isPending}
                              onClick={() => setDeleting(user)}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </DenseTable>
            )}
            {orphans > 0 && (
              <p className="text-sm text-muted">
                <Link to="/admin" className="underline">
                  {tp('orphans', { count: orphans })}
                </Link>
              </p>
            )}
          </>
        )}
      </div>

      {deleting && (
        <DeleteDialog
          title={tp('deleteTitle', { name: nameOf(deleting) })}
          warning={[
            tp('deleteWarning'),
            owned > 0 ? tp('deleteOwns', { count: owned }) : tp('deleteKeeps'),
            deleting.sso && tp('deleteSso'),
          ]
            .filter(Boolean)
            .join(' ')}
          pending={remove.isPending}
          onClose={() => setDeleting(null)}
          onDelete={() =>
            remove.mutate(deleting.id, {
              // Refused or done, the answer is a toast: the dialog leaves it the screen.
              onSettled: () => setDeleting((open) => (open?.id === deleting.id ? null : open)),
            })
          }
        />
      )}
    </AdminPanel>
  );
}
