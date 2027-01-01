import { useState, type Dispatch, type SetStateAction } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { SlideLink } from '@/components/SlideLink';
import { useAdminUsage, useDeleteUser, useUsers } from '@/hooks/useApi';
import { useListSearch } from '@/hooks/useListSearch';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { formatWhen } from '@/lib/datetime';
import { fold } from '@/lib/fuzzy';
import { canMorph } from '@/lib/openWorkspace';
import { displayCpu, displayMemory, parseCpu, parseMemory, showQuantity } from '@/lib/quantity';
import { Gauge, amountGauge, usageGauges } from '@/sections/QuotaGauges';
import { useAuthStore } from '@/stores/authStore';
import type { User } from '@/types';
import { userEditPath, userPath } from './UserPage';
import { AdminPanel, DeleteButton, DeleteDialog, DenseTable, SearchField } from './shared';

/** What a person is called: the name they chose, else the one they sign in with. */
export const nameOf = (user: User) => user.displayName || user.username;

/** Under their name: the sign-in one when it is not the name shown, and the address. */
export const subtitleOf = (user: User) =>
  [user.displayName && user.username, user.email].filter(Boolean).join(' · ');

/** The confirmation of the delete of an account, saying what goes with it
 * and what refuses it. `owned`: the workspaces it holds, as far as known. */
export function DeleteUserDialog({
  user,
  owned,
  remove,
  setDeleting,
  onDeleted,
}: {
  user: User;
  owned: number;
  remove: ReturnType<typeof useDeleteUser>;
  setDeleting: Dispatch<SetStateAction<User | null>>;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.usersPage.${key}`, params ?? {});
  return (
    <DeleteDialog
      title={tp('deleteTitle', { name: nameOf(user) })}
      warning={[
        tp('deleteWarning'),
        owned > 0 ? tp('deleteOwns', { count: owned }) : tp('deleteKeeps'),
        user.sso && tp('deleteSso'),
      ]
        .filter(Boolean)
        .join(' ')}
      pending={remove.isPending}
      onClose={() => setDeleting(null)}
      onDelete={() =>
        remove.mutate(user.id, {
          onSuccess: onDeleted,
          // Refused or done, the answer is a toast: the dialog leaves it the screen.
          onSettled: () => setDeleting((open) => (open?.id === user.id ? null : open)),
        })
      }
    />
  );
}

export function UsersPage() {
  const { t } = useTranslation();
  const language = usePageLanguage();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.usersPage.${key}`, params ?? {});
  const users = useUsers();
  const usage = useAdminUsage();
  const remove = useDeleteUser();
  const me = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const [search, setSearch] = useListSearch('users');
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
        <SlideLink to={userPath()} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {tp('new')}
        </SlideLink>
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
                  'vCPU',
                  tp('memory'),
                  t('portal.quotaStorage'),
                  // On one line, whatever the width.
                  tp('lastLogin').replaceAll(' ', '\u00a0'),
                ]}
              >
                {shown.map((user) => {
                  const row = usageOf.get(user.id);
                  const name = nameOf(user);
                  // No policy: nothing is allowed, which no gauge says.
                  const gauges = row?.policy ? usageGauges(t, row) : undefined;
                  const plain = row && [
                    row.workspaces,
                    row.runningWorkspaces,
                    showQuantity(row.used?.storage ?? '0', parseMemory, displayMemory),
                  ];
                  const amount = (i: number) =>
                    gauges ? <Gauge {...gauges[i]} compact /> : (plain?.[i] ?? '—');
                  // One column per resource: capped, a gauge; else what runs now.
                  const compute = (key: 'cpu' | 'memory') => {
                    if (!row) return '—';
                    if (row.limits?.[key]) return <Gauge {...amountGauge(t, row, key)} compact />;
                    if (row.runningWorkspaces === 0) return tp('noCompute');
                    const used = row.used?.[key] ?? '0';
                    return key === 'cpu'
                      ? showQuantity(used, parseCpu, displayCpu)
                      : showQuantity(used, parseMemory, displayMemory);
                  };
                  return (
                    <tr
                      key={user.id}
                      className="cursor-pointer border-t border-line hover:bg-soft"
                      // The whole line opens the page; its link is the one the
                      // keyboard and screen readers reach.
                      onClick={(e) => {
                        // Selecting text, or asking the browser for something else.
                        const other = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;
                        if (other || window.getSelection()?.toString()) return;
                        if (!(e.target as Element).closest('a, button'))
                          void navigate(userPath(user.id), { viewTransition: canMorph() });
                      }}
                    >
                      <td>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <SlideLink
                            to={userPath(user.id)}
                            aria-label={tp('open', { name })}
                            className="focus-ring rounded-control font-bold break-words hover:underline"
                          >
                            {name}
                          </SlideLink>
                          {user.role === 'admin' && (
                            <span className="chip bg-tint text-on-tint">{tp('admin')}</span>
                          )}
                          {!user.active && (
                            <span className="chip bg-soft text-muted">{tp('inactive')}</span>
                          )}
                        </span>
                        <span className="block max-w-xs text-xs break-all text-muted">
                          {subtitleOf(user)}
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
                      <td className="min-w-20 whitespace-nowrap">{compute('cpu')}</td>
                      <td className="min-w-24 whitespace-nowrap">{compute('memory')}</td>
                      <td className="min-w-28">{amount(2)}</td>
                      <td className="whitespace-nowrap">
                        {user.lastLoginAt
                          ? formatWhen(user.lastLoginAt, language, 'short')
                          : tp('never')}
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <SlideLink
                            to={userEditPath(user.id)}
                            aria-label={tp('edit', { name })}
                            className="btn text-ink hover:bg-soft"
                          >
                            {t('app.edit')}
                          </SlideLink>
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
        <DeleteUserDialog user={deleting} owned={owned} remove={remove} setDeleting={setDeleting} />
      )}
    </AdminPanel>
  );
}
