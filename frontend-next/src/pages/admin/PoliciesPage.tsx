import { useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { Right } from '@/components/RightsPanel';
import { useAdminPolicies, useAdminUsage, useDeletePolicy } from '@/hooks/useApi';
import type { PolicyModel } from '@/types';
import { policyPath } from './PolicyPage';
import {
  byResolution,
  expires,
  forEveryone,
  limitsLine,
  rightsOf,
  whoLine,
} from './policies/summary';
import { AdminPanel, DeleteButton, DeleteDialog } from './shared';

export function PoliciesPage() {
  const { t } = useTranslation();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.policiesPage.${key}`, params ?? {});
  const policies = useAdminPolicies();
  const remove = useDeletePolicy();
  const [deleting, setDeleting] = useState<PolicyModel | null>(null);

  // As the server resolves them: the first that matches someone applies.
  const items = policies.data?.data.slice().sort(byResolution);
  // It matches everyone: none after it is ever reached.
  const fallback = items?.findIndex(forEveryone) ?? -1;
  const unreached = items?.slice(fallback + 1).map((policy) => policy.name) ?? [];

  // Where the people of the one being deleted may land, and lose workspaces.
  const expiring = deleting
    ? (items ?? [])
        .filter((other) => byResolution(deleting, other) < 0 && expires(other))
        .map((other) => other.name)
    : [];

  return (
    <AdminPanel
      title={t('admin.policies')}
      intro={tp('intro')}
      action={
        <Link to={policyPath()} className="btn-outline py-2">
          <span aria-hidden="true">+ </span>
          {t('governance.newPolicy')}
        </Link>
      }
    >
      <div className="mt-6">
        {policies.isPending && <p className="text-muted">{t('app.loading')}</p>}
        {policies.isError && <p className="text-danger">{t('app.error')}</p>}
        {items && (
          <>
            <ol className="border-b border-line">
              {items.map((policy) => (
                <li
                  key={policy.name}
                  className="grid gap-x-6 gap-y-2 border-t border-line py-3 md:grid-cols-[13rem_minmax(0,1fr)_auto] md:items-center"
                >
                  <div className="min-w-0">
                    <h2 className="font-bold break-words text-ink">{policy.name}</h2>
                    <p className="text-sm break-words text-muted">
                      {tp('who', { who: whoLine(t, policy), priority: String(policy.priority) })}
                    </p>
                  </div>
                  <div className="min-w-0 text-sm">
                    <p className="text-ink">{limitsLine(t, policy)}</p>
                    <ul
                      aria-label={tp('rightsOf', { name: policy.name })}
                      className="mt-1 flex flex-wrap gap-x-4 gap-y-1"
                    >
                      {rightsOf(t, policy).map((right) => (
                        <li key={right.label}>
                          <Right {...right} />
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="flex items-center gap-1 md:justify-end">
                    <Link
                      to={policyPath(policy.name)}
                      aria-label={tp('edit', { name: policy.name })}
                      className="btn text-ink hover:bg-soft"
                    >
                      {t('app.edit')}
                    </Link>
                    <DeleteButton
                      label={tp('delete', { name: policy.name })}
                      disabled={remove.isPending}
                      onClick={() => setDeleting(policy)}
                    />
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-3 flex items-start gap-2.5 rounded-control bg-soft px-3 py-2 text-sm text-ink">
              <Icon name="info" className="mt-px size-5 text-muted" />
              <span>
                {fallback < 0
                  ? tp('noFallback')
                  : unreached.length > 0
                    ? tp('fallbackHides', {
                        name: items[fallback].name,
                        names: unreached.join(', '),
                      })
                    : tp('fallback', { name: items[fallback].name })}
              </span>
            </p>
          </>
        )}
      </div>

      {deleting && (
        <DeleteDialog
          title={tp('deleteTitle', { name: deleting.name })}
          warning={[
            tp('deleteWarning'),
            expiring.length > 0 && tp('deleteExpiring', { names: expiring.join(', ') }),
          ]
            .filter(Boolean)
            .join(' ')}
          pending={remove.isPending}
          onClose={() => setDeleting(null)}
          onDelete={() =>
            remove.mutate(deleting.name, {
              // Another policy's dialog may be open by then.
              onSuccess: () => setDeleting((open) => (open?.name === deleting.name ? null : open)),
            })
          }
        />
      )}
      <UsageSection />
      <p className="mt-6 text-xs text-muted">{t('governance.gitopsNote')}</p>
    </AdminPanel>
  );
}

function UsageSection() {
  const { t } = useTranslation();
  const usage = useAdminUsage();

  return (
    <section className="mt-10">
      <h2 className="mb-3 text-lg font-semibold text-ink">{t('governance.usage')}</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line text-muted">
            <tr>
              <th className="px-4 py-3">{t('governance.user')}</th>
              <th className="px-4 py-3">{t('governance.groups')}</th>
              <th className="px-4 py-3">{t('governance.policy')}</th>
              <th className="px-4 py-3">{t('governance.workspaces')}</th>
              <th className="px-4 py-3">CPU</th>
              <th className="px-4 py-3">RAM</th>
              <th className="px-4 py-3">{t('governance.storage')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {usage.isSuccess &&
              usage.data.data.map((row) => (
                <tr key={row.userId} className="text-ink">
                  <td className="px-4 py-3">{row.username || row.userId}</td>
                  <td className="px-4 py-3 text-xs">{row.groups?.join(', ') || '—'}</td>
                  <td className="px-4 py-3">{row.policy || '—'}</td>
                  <td className="px-4 py-3">{row.workspaces}</td>
                  <td className="px-4 py-3">{row.used?.cpu ?? '—'}</td>
                  <td className="px-4 py-3">{row.used?.memory ?? '—'}</td>
                  <td className="px-4 py-3">{row.used?.storage ?? '—'}</td>
                </tr>
              ))}
          </tbody>
        </table>
        {usage.isSuccess && usage.data.data.length === 0 && (
          <p className="p-4 text-sm text-muted">{t('governance.noUsage')}</p>
        )}
      </div>
    </section>
  );
}
