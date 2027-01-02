import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/Avatar';
import { FormPanel } from '@/components/FormPage';
import { AppIcon } from '@/components/ImageOptionCard';
import { ReviewRows } from '@/components/ReviewList';
import { RightsPanel, panelHeading } from '@/components/RightsPanel';
import { SlideLink } from '@/components/SlideLink';
import { StatusBadge } from '@/components/StatusBadge';
import { Beside } from '@/components/StepPanels';
import { WarningList } from '@/components/WarningList';
import { DeleteVolumeDialog } from '@/dialogs/DeleteVolumeDialog';
import {
  useAdminDeleteVolume,
  useAdminDeleteWorkspace,
  useAdminImages,
  useAdminRemoteWorkspaces,
  useAdminUsage,
  useAdminVolumes,
  useAdminWorkspaces,
  useAuditLogs,
  useDeleteUser,
  useEffectivePolicy,
  useTemplates,
  useUser,
} from '@/hooks/useApi';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { useSlideTo } from '@/hooks/useSlideTo';
import { formatDateTime, formatWhen } from '@/lib/datetime';
import { resourceLabel } from '@/lib/audit';
import { effectivePhase } from '@/lib/lifecycle';
import { ownerFullLabel } from '@/lib/owner';
import { showSizing } from '@/lib/quantity';
import { workspaceSizing } from '@/lib/sizing';
import { templateIcon } from '@/lib/templates';
import { GaugeRow, amountGauge, usageGauges } from '@/sections/QuotaGauges';
import { useAuthStore } from '@/stores/authStore';
import { protocolLabel } from '@/lib/viewers/registry';
import type { RetainedVolume, User, Workspace } from '@/types';
import { ItemStatus, isGone } from './itemPage';
import { policyPath } from './PolicyPage';
import {
  durationRows,
  overridesRow,
  perWorkspaceRow,
  rightsOf,
  showStorage,
  whoLine,
} from './policies/summary';
import {
  ActionName,
  AdminDeleteWorkspaceDialog,
  DateCell,
  DeleteButton,
  DenseTable,
  RemoteActivityCells,
  workspaceName,
} from './shared';
import { FROM_PAGE, userEditPath } from './UserPage';
import { DeleteUserDialog, nameOf, subtitleOf } from './UsersPage';

const LIST = '/admin/users';
const ACTIVITY = 5;

/** The page of a stored account: who it is, what it holds and what it may do. */
export function UserDetailPage() {
  const id = useParams().name!;
  return <UserDetail key={id} id={id} />;
}

function UserDetail({ id }: { id: string }) {
  const { t } = useTranslation();
  const slideTo = useSlideTo();
  const user = useUser(id);
  const gone = isGone(user);
  const account = user.data?.data;
  const toList = () => slideTo(LIST);

  if (!account || gone)
    return (
      <ItemStatus
        back={t('admin.users')}
        onBack={toList}
        name={t('admin.usersPage.account')}
        list={user}
        fresh={gone}
        notFound={t('admin.usersPage.notFound')}
      />
    );
  return <Account user={account} onClose={toList} />;
}

/** One list of the page under its title, with what stands for it while it is
 * not read, could not be, or is empty. A failed refresh keeps its lines. */
function Listed<T>({
  title,
  uncounted,
  query,
  items,
  empty,
  children,
}: {
  title: string;
  /** The lines are a few of more: their number would say the wrong thing. */
  uncounted?: boolean;
  query: { isPending: boolean; isError: boolean };
  /** Absent: not read. */
  items?: T[];
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section className="text-sm">
      <h2 className="text-base font-bold text-ink">
        {title}{' '}
        {items && !uncounted && <span className="font-normal text-muted">{items.length}</span>}
      </h2>
      {query.isPending && <p className="mt-1 text-muted">{t('app.loading')}</p>}
      {query.isError && (
        <p role="alert" className="mt-1 text-danger">
          {t('app.error')}
        </p>
      )}
      {items && (items.length === 0 ? <p className="mt-1 text-muted">{empty}</p> : children(items))}
    </section>
  );
}

function Account({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useTranslation();
  const language = usePageLanguage();
  const tp = (key: string, params?: Record<string, string>) =>
    t(`admin.usersPage.${key}`, params ?? {});
  const tf = (key: string, params?: Record<string, string>) =>
    t(`admin.fleetPage.${key}`, params ?? {});
  const me = useAuthStore((s) => s.user);
  const name = nameOf(user);
  const mine = <T extends { ownerId: string }>(items?: T[]) =>
    items?.filter((item) => item.ownerId === user.id);

  // The admin lists are whole (no page): what this account owns is all there.
  const usage = useAdminUsage();
  const report = useEffectivePolicy(user.id);
  const workspaces = useAdminWorkspaces();
  const remotes = useAdminRemoteWorkspaces();
  const volumes = useAdminVolumes();
  // By the account, not its name: a username is part of another's.
  const audit = useAuditLogs({ page: 1, pageSize: ACTIVITY, actorId: user.id });
  // Best-effort, for names and icons: without them the references are shown.
  const templates = new Map(useTemplates().data?.data.map((tpl) => [tpl.name, tpl]));
  const images = useAdminImages().data?.data;

  const removeUser = useDeleteUser();
  const removeWorkspace = useAdminDeleteWorkspace();
  const removeVolume = useAdminDeleteVolume();
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [deletingWorkspace, setDeletingWorkspace] = useState<Workspace | null>(null);
  const [deletingVolume, setDeletingVolume] = useState<RetainedVolume | null>(null);

  const row = usage.data?.data.find((line) => line.userId === user.id);
  const policy = report.data?.data.effective;
  const running = (ws: Workspace) => Number(effectivePhase(ws) === 'Running');
  const owned = mine(workspaces.data?.data)?.sort(
    (a, b) => running(b) - running(a) || workspaceName(a).localeCompare(workspaceName(b)),
  );
  // Whatever their policy says, the server lets admins register machines and
  // override any field.
  const admin = user.role === 'admin';
  const mayRegister = admin || policy?.remoteWorkspaces === true;

  const aside = (
    <aside className="flex min-w-0 flex-col gap-6 text-sm">
      <section>
        <h2 className={panelHeading}>{tp('identity')}</h2>
        <ReviewRows
          rows={[
            [tp('role'), tp(user.role === 'admin' ? 'roleAdmin' : 'roleUser')],
            [tp('groups'), user.groups?.join(', ') || tp('noGroups')],
            [
              tp('lastLogin'),
              user.lastLoginAt ? formatWhen(user.lastLoginAt, language, 'short') : tp('never'),
            ],
          ]}
        />
      </section>

      {report.isPending && <p className="text-muted">{t('app.loading')}</p>}
      {report.isError && (
        <p role="alert" className="text-danger">
          {t('app.error')}
        </p>
      )}
      {report.data && (
        <>
          {policy ? (
            <>
              <section>
                <h2 className={panelHeading}>{tp('policy')}</h2>
                <SlideLink
                  to={policyPath(policy.name)}
                  className="focus-ring font-bold break-words underline"
                >
                  {policy.name}
                </SlideLink>
                <p className="break-words text-muted">
                  {t('admin.policiesPage.who', {
                    who: whoLine(t, policy),
                    priority: String(policy.priority),
                  })}
                </p>
              </section>
              <div>
                <RightsPanel
                  title={tp('rights')}
                  rights={rightsOf(t, { ...policy, remoteWorkspaces: mayRegister })}
                  note={tp('policyNote')}
                />
                <div className="mt-3">
                  <ReviewRows
                    rows={[
                      perWorkspaceRow(t, policy),
                      ...durationRows(t, policy),
                      admin
                        ? [t('admin.policiesPage.overrides'), tp('overridesAdmin')]
                        : overridesRow(t, policy),
                    ]}
                  />
                </div>
              </div>
            </>
          ) : (
            <RightsPanel
              title={tp('noPolicyTitle')}
              rights={admin ? [{ label: t('admin.policiesPage.rights.remote'), on: true }] : []}
              note={tp('noPolicyNote')}
            />
          )}
          {!!report.data.data.warnings?.length && (
            <WarningList
              title={t('admin.policiesPage.warn.title')}
              warnings={report.data.data.warnings}
            />
          )}
          <section>
            <h2 className={panelHeading}>{tp('templates')}</h2>
            {report.data.data.templates.length === 0 ? (
              <p className="text-muted">{tp('noTemplates')}</p>
            ) : (
              <ul className="space-y-1.5 text-ink">
                {report.data.data.templates.map((ref) => {
                  const tpl = templates.get(ref);
                  return (
                    <li key={ref} className="flex items-center gap-2">
                      <AppIcon icon={templateIcon(tpl, images)} os={tpl?.os} size={20} />
                      <span className="min-w-0 break-words">{tpl?.displayName || ref}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </aside>
  );

  return (
    <>
      <FormPanel
        back={t('admin.users')}
        onBack={onClose}
        avatar={<Avatar user={user} />}
        title={name}
        subtitle={subtitleOf(user)}
        beside={
          <>
            {user.role === 'admin' && (
              <span className="chip bg-tint text-on-tint">{tp('admin')}</span>
            )}
            {!user.active && <span className="chip bg-soft text-muted">{tp('inactive')}</span>}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <SlideLink to={userEditPath(user.id)} state={FROM_PAGE} className="btn-outline py-2">
                {t('app.edit')}
              </SlideLink>
              {/* The server refuses it: nobody deletes their own account. */}
              {user.id !== me?.id && (
                <button
                  type="button"
                  className="btn py-2 text-danger hover:bg-error-bg"
                  disabled={removeUser.isPending}
                  onClick={() => setDeletingUser(user)}
                >
                  {tp('deleteAccount')}
                </button>
              )}
            </div>
          </>
        }
      >
        <div className="pb-8">
          <Beside aside={aside}>
            <div className="flex flex-col gap-7">
              <div className="text-ink">
                {usage.isPending && <p className="text-sm text-muted">{t('app.loading')}</p>}
                {usage.isError && (
                  <p role="alert" className="text-sm text-danger">
                    {tp('usageError')}
                  </p>
                )}
                {row &&
                  (row.policy ? (
                    <GaugeRow
                      gauges={[
                        ...usageGauges(t, row),
                        amountGauge(t, row, 'cpu'),
                        amountGauge(t, row, 'memory'),
                      ]}
                    />
                  ) : (
                    // No policy: nothing is allowed, which no gauge says.
                    <div className="max-w-xs text-sm">
                      <ReviewRows
                        rows={[
                          [t('portal.quotaWorkspaces'), row.workspaces],
                          [t('portal.quotaRunning'), row.runningWorkspaces],
                          [t('portal.quotaStorage'), showStorage(row.used?.storage ?? '0')],
                        ]}
                      />
                    </div>
                  ))}
              </div>

              <Listed
                title={tp('workspaces')}
                query={workspaces}
                items={owned}
                empty={tp('noWorkspaces')}
              >
                {(items) => (
                  <DenseTable
                    columns={[
                      tf('workspace'),
                      tf('phase'),
                      t('volumes.size'),
                      tp('files'),
                      tf('created'),
                    ]}
                  >
                    {items.map((ws) => {
                      const tpl = templates.get(ws.templateRef);
                      return (
                        <tr key={ws.id} className="border-t border-line">
                          <td>
                            <span className="flex items-center gap-2.5">
                              <AppIcon
                                icon={templateIcon(tpl, images)}
                                os={tpl?.os ?? ws.os}
                                size={28}
                              />
                              <span className="min-w-0">
                                <span className="block font-bold break-words">
                                  {workspaceName(ws)}
                                </span>
                                <span className="text-muted">
                                  {tpl?.displayName || ws.templateRef}
                                </span>
                              </span>
                            </span>
                          </td>
                          <td>
                            <StatusBadge phase={effectivePhase(ws)} />
                          </td>
                          <td className="whitespace-nowrap">
                            {showSizing(workspaceSizing(ws, tpl)) || '—'}
                          </td>
                          <td className="whitespace-nowrap">
                            {ws.homeVolume?.size
                              ? showStorage(ws.homeVolume.size)
                              : // No volume yet is not none ever: only the template says that.
                                !ws.homeVolume && tpl?.homeVolume?.enabled === false
                                ? tp('noHome')
                                : '—'}
                          </td>
                          <DateCell iso={ws.createdAt} />
                          <td>
                            <DeleteButton
                              label={tf('deleteName', {
                                name: workspaceName(ws),
                                owner: ownerFullLabel(ws),
                              })}
                              disabled={
                                removeWorkspace.isPending || effectivePhase(ws) === 'Terminating'
                              }
                              onClick={() => setDeletingWorkspace(ws)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </DenseTable>
                )}
              </Listed>

              {/* Read-only: there is no admin route to delete a registered machine. */}
              <Listed
                title={t('remote.tab')}
                query={remotes}
                items={mine(remotes.data?.data)}
                empty={report.data && !mayRegister ? tp('remoteRefused') : tf('remoteEmpty')}
              >
                {(items) => (
                  <DenseTable
                    actions={false}
                    columns={[
                      tf('remoteName'),
                      tf('target'),
                      tf('remoteProtocol'),
                      tf('state'),
                      tf('lastConnection'),
                    ]}
                  >
                    {items.map((rw) => (
                      <tr key={rw.id} className="border-t border-line">
                        <td className="font-bold break-words">{rw.name}</td>
                        <td className="font-mono text-xs break-all">
                          {rw.hostname}:{rw.port}
                        </td>
                        <td>{protocolLabel(rw.protocol)}</td>
                        <RemoteActivityCells remote={rw} />
                      </tr>
                    ))}
                  </DenseTable>
                )}
              </Listed>

              <Listed
                title={t('volumes.title')}
                query={volumes}
                items={mine(volumes.data?.data)}
                empty={tp('noVolumes')}
              >
                {(items) => (
                  <DenseTable
                    columns={[
                      t('volumes.name'),
                      tf('namespace'),
                      t('volumes.size'),
                      t('volumes.retainedAt'),
                    ]}
                  >
                    {items.map((v) => (
                      <tr key={`${v.namespace}/${v.name}`} className="border-t border-line">
                        <td>
                          <span className="block font-bold break-words">
                            {v.originWorkspace || t('volumes.unknownOrigin')}
                          </span>
                          <span className="font-mono text-xs break-all text-muted">{v.name}</span>
                        </td>
                        <td className="font-mono text-xs break-all">{v.namespace}</td>
                        <td className="whitespace-nowrap">{showStorage(v.size)}</td>
                        {v.retainedAt ? <DateCell iso={v.retainedAt} /> : <td>—</td>}
                        <td>
                          <DeleteButton
                            label={t('volumes.deleteName', {
                              name: v.name,
                              namespace: v.namespace,
                            })}
                            disabled={removeVolume.isPending}
                            onClick={() => setDeletingVolume(v)}
                          />
                        </td>
                      </tr>
                    ))}
                  </DenseTable>
                )}
              </Listed>

              <Listed
                title={tp('activity')}
                uncounted
                query={audit}
                items={audit.data?.data}
                empty={tp('noActivity')}
              >
                {(items) => (
                  <>
                    <ul className="mt-2 divide-y divide-line border-y border-line text-ink">
                      {items.map((entry) => (
                        <li
                          key={entry.id}
                          className="grid gap-x-4 py-2 sm:grid-cols-[11rem_minmax(0,1fr)]"
                        >
                          <span className="text-muted">{formatDateTime(entry.occurredAt)}</span>
                          <span className="min-w-0 break-words">
                            <ActionName code={entry.action} />{' '}
                            {resourceLabel(t, entry.resourceType)}
                            {entry.detail ? ` · ${entry.detail}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <Link
                      to={`/admin/audit?actorId=${encodeURIComponent(user.id)}`}
                      className="focus-ring mt-2 inline-block underline underline-offset-4"
                    >
                      {tp('seeAudit')}
                    </Link>
                  </>
                )}
              </Listed>
            </div>
          </Beside>
        </div>
      </FormPanel>

      {deletingUser && (
        <DeleteUserDialog
          user={deletingUser}
          owned={row?.workspaces ?? 0}
          remove={removeUser}
          setDeleting={setDeletingUser}
          onDeleted={onClose}
        />
      )}
      {deletingWorkspace && (
        <AdminDeleteWorkspaceDialog
          workspace={deletingWorkspace}
          remove={removeWorkspace}
          setDeleting={setDeletingWorkspace}
        />
      )}
      {deletingVolume && (
        <DeleteVolumeDialog
          volume={deletingVolume}
          remove={removeVolume}
          setDeleting={setDeletingVolume}
        />
      )}
    </>
  );
}
