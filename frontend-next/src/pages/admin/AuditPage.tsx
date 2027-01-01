import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { useAuditLogs, useUser, useUsers } from '@/hooks/useApi';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { AUDIT_GROUPS, actionLabel, detailName, resourceLabel, systemActor } from '@/lib/audit';
import { dayBound, formatDateTime, formatWhen } from '@/lib/datetime';
import type { AuditLog, User } from '@/types';
import { nameOf } from './UsersPage';
import { ActionName, AdminPanel, DenseTable } from './shared';

const PAGE_SIZE = 25;

/** A field bound to the address: while it has the focus it shows what was
 * typed, the address being written a render late. */
function useDraft(saved: string, save: (value: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? saved,
    onChange: (e: { target: { value: string } }) => {
      setDraft(e.target.value);
      save(e.target.value);
    },
    onBlur: () => setDraft(null),
  };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="max-w-60 flex-[1_1_9rem] text-sm font-bold text-ink">
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}

export function AuditPage() {
  const { t } = useTranslation();
  const language = usePageLanguage();
  const tp = (key: string, params?: Record<string, string | number>) =>
    t(`admin.auditPage.${key}`, params ?? {});
  const [params, setParams] = useSearchParams();
  const actor = params.get('actor') ?? '';
  const actorId = params.get('actorId') ?? undefined;
  const action = params.get('action') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);

  // Any filter change restarts from page 1.
  const write = (patch: Record<string, string>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('page');
        for (const [key, value] of Object.entries(patch)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  const actorField = useDraft(actor, (value) => write({ actor: value }));
  const fromField = useDraft(from, (value) => write({ from: value }));
  const toField = useDraft(to, (value) => write({ to: value }));

  const account = useUser(actorId).data?.data;
  // Best-effort, for names: an account that is not there keeps its sign-in one.
  const accounts = new Map(useUsers().data?.data.map((user) => [user.id, user]));
  const audit = useAuditLogs({
    page,
    pageSize: PAGE_SIZE,
    actor,
    actorId,
    action,
    // Instants: a plain date would be the server's day, not the admin's.
    from: dayBound(from),
    to: dayBound(to, true),
  });

  const entries = audit.data?.data;
  const total = audit.data?.meta?.total ?? entries?.length ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(actorId || actor || action || from || to);
  const badDate = [from, to].some((day) => day && !dayBound(day));
  const known = AUDIT_GROUPS.some((g) => action === `${g.group}.` || g.actions.includes(action));

  return (
    <AdminPanel title={t('admin.audit')} intro={tp('intro')}>
      <div className="mt-6 space-y-3">
        {actorId && (
          <button
            type="button"
            className="chip focus-ring bg-tint text-on-tint"
            onClick={() => write({ actorId: '' })}
          >
            {tp('account', { name: account ? nameOf(account) : actorId })}
            <Icon name="close" className="size-4" />
            <span className="sr-only">{tp('removeAccount')}</span>
          </button>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <Field label={tp('person')}>
            <input
              type="search"
              className="field-sm font-normal"
              placeholder={tp('personHint')}
              {...actorField}
            />
          </Field>
          <Field label={tp('type')}>
            <select
              className="field-sm font-normal"
              value={action}
              onChange={(e) => write({ action: e.target.value })}
            >
              <option value="">{tp('allTypes')}</option>
              {/* A prefix from the address that the list does not offer. */}
              {action && !known && <option value={action}>{action}</option>}
              {AUDIT_GROUPS.map(({ group, actions }) => (
                <optgroup key={group} label={t(`audit.group.${group}`)}>
                  <option value={`${group}.`}>
                    {tp('allOfGroup', { group: t(`audit.group.${group}`) })}
                  </option>
                  {actions.map((code) => (
                    <option key={code} value={code}>
                      {actionLabel(t, code)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label={tp('filterFrom')}>
            <input type="date" className="field-sm font-normal" {...fromField} />
          </Field>
          <Field label={tp('filterTo')}>
            <input type="date" className="field-sm font-normal" {...toField} />
          </Field>
          {hasFilters && (
            <button
              type="button"
              className="btn text-primary-ink hover:underline"
              onClick={() => setParams({}, { replace: true })}
            >
              {tp('clearFilters')}
            </button>
          )}
        </div>

        {badDate && (
          <p role="alert" className="text-danger">
            {tp('invalidDate')}
          </p>
        )}
        {audit.isPending && <p className="text-muted">{t('app.loading')}</p>}
        {audit.isError && (
          <p role="alert" className="text-danger">
            {t('app.error')}
          </p>
        )}
        {/* While the next answer is on its way, this is the previous one. */}
        <div
          className={`space-y-3 ${audit.isPlaceholderData ? 'opacity-50' : ''}`}
          aria-busy={audit.isPlaceholderData}
        >
          {entries && total === 0 && (
            <p role="status" className="py-4 text-muted">
              {tp(hasFilters ? 'noMatch' : 'empty')}
            </p>
          )}
          {!!entries?.length && (
            <DenseTable
              actions={false}
              columns={[tp('when'), tp('who'), tp('action'), tp('resource'), tp('ip')]}
            >
              {entries.map((entry) => (
                <tr key={entry.id} className="border-t border-line align-top">
                  <td className="whitespace-nowrap" title={formatDateTime(entry.occurredAt)}>
                    {formatWhen(entry.occurredAt, language)}
                  </td>
                  <Who entry={entry} accounts={accounts} />
                  <td className="min-w-44">
                    <ActionName code={entry.action} />
                  </td>
                  <OnWhat entry={entry} accounts={accounts} />
                  <td className="font-mono text-xs">{entry.clientIp || '—'}</td>
                </tr>
              ))}
            </DenseTable>
          )}

          {total > 0 && (
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 text-sm">
              <span className="mr-auto text-muted">
                {tp('pageOf', { count: total, page, pages })}
              </span>
              <button
                type="button"
                disabled={page <= 1}
                className="btn-outline"
                // Past the end (an old address), back to the last one.
                onClick={() => write({ page: String(Math.min(page - 1, pages)) })}
              >
                {tp('prev')}
              </button>
              <button
                type="button"
                disabled={page >= pages}
                className="btn-outline"
                onClick={() => write({ page: String(page + 1) })}
              >
                {tp('next')}
              </button>
            </div>
          )}
        </div>
      </div>
    </AdminPanel>
  );
}

interface EntryProps {
  entry: AuditLog;
  accounts: Map<string, User>;
}

function Who({ entry, accounts }: EntryProps) {
  const { t } = useTranslation();
  const system = systemActor(entry);
  const account = accounts.get(entry.actorId ?? '');
  const recorded = entry.actorUsername || account?.username || entry.actorId || '—';
  const name = system ? t(`admin.auditPage.${system}`) : account ? nameOf(account) : recorded;
  // Without an account, a name is only what someone typed to sign in.
  const unverified = !entry.actorId && entry.actorUsername;
  const note = unverified ? t('admin.auditPage.typedName') : name !== recorded && recorded;
  return (
    <td className="min-w-32 break-words" title={entry.actorId || entry.actorUsername}>
      {name}
      {!system && note && <span className="block text-xs text-muted">{note}</span>}
    </td>
  );
}

function OnWhat({ entry, accounts }: EntryProps) {
  const { t } = useTranslation();
  const account = entry.resourceType === 'user' ? accounts.get(entry.resourceId ?? '') : undefined;
  const type = resourceLabel(t, entry.resourceType);
  const name = account ? nameOf(account) : detailName(entry) || entry.resourceId;
  const username = account && account.username !== name && account.username;
  return (
    <td className="max-w-sm min-w-56 wrap-anywhere" title={entry.resourceId}>
      {name || type}
      {(name || entry.detail) && (
        <span className="block text-xs text-muted">
          {[name && type, username, entry.detail].filter(Boolean).join(' · ')}
        </span>
      )}
    </td>
  );
}
