import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { Icon } from '@/components/Icon';
import { StateChip } from '@/components/StatusBadge';
import type { useAdminDeleteWorkspace } from '@/hooks/useApi';
import { usePageLanguage } from '@/hooks/usePageLanguage';
import { actionLabel } from '@/lib/audit';
import { formatDate, formatDateTime } from '@/lib/datetime';
import { ownerFullLabel } from '@/lib/owner';
import { volumeLabel } from '@/lib/quantity';
import type { RemoteWorkspaceAdmin, Workspace } from '@/types';

// The pieces the redesigned admin pages have in common.

export function AdminPanel({
  title,
  intro,
  action,
  children,
}: {
  title: string;
  intro: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="panel px-4 py-6 sm:px-9 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-ink">{title}</h1>
          <p className="mt-2 max-w-2xl text-muted">{intro}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="search"
      className="field-sm max-w-95"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      // Inside a form, Enter would save it.
      onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
    />
  );
}

/** One line per object; the last column, unnamed on screen, holds the actions
 * (`actions={false}`: a table that has none). */
export function DenseTable({
  columns,
  actions = true,
  children,
}: {
  columns: string[];
  actions?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    // relative: the sr-only heading would otherwise stretch the page.
    <div className="relative mt-3 overflow-x-auto">
      <table className="w-full text-left text-sm text-ink [&_td]:py-2 [&_td]:pr-4 [&_th]:py-2 [&_th]:pr-4">
        <thead className="text-muted">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
            {actions && (
              <th scope="col">
                <span className="sr-only">{t('app.actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function DeleteButton({
  label,
  disabled,
  onClick,
  quiet,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  /** Red only once pointed at or focused. */
  quiet?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`btn px-2 hover:bg-error-bg ${
        quiet ? 'text-muted hover:text-danger focus-visible:text-danger' : 'text-danger'
      }`}
    >
      <Icon name="trash" />
    </button>
  );
}

/** The confirmation of a delete, saying what it takes with it. */
export function DeleteDialog({
  title,
  warning,
  pending,
  onClose,
  onDelete,
}: {
  title: string;
  warning: string;
  pending: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogActions
          onCancel={onClose}
          label={t('app.delete')}
          onAction={onDelete}
          disabled={pending}
          danger
        />
      }
    >
      <p className="text-sm break-words text-ink">{warning}</p>
    </Dialog>
  );
}

/** What an audit entry records: in words, then its code. */
export function ActionName({ code }: { code: string }) {
  const { t } = useTranslation();
  const label = actionLabel(t, code);
  return (
    <>
      <span className="font-bold">{label}</span>
      {label !== code && (
        <>
          {' '}
          <span className="font-mono text-xs text-muted">{code}</span>
        </>
      )}
    </>
  );
}

/** The day in the table, the full instant on hover. */
export function DateCell({ iso }: { iso: string }) {
  const language = usePageLanguage();
  return (
    <td className="whitespace-nowrap" title={formatDateTime(iso)}>
      {formatDate(iso, language)}
    </td>
  );
}

/** Whether a registered machine is being used, then when it last was. */
export function RemoteActivityCells({ remote }: { remote: RemoteWorkspaceAdmin }) {
  const { t } = useTranslation();
  return (
    <>
      <td>
        {remote.activeNow ? (
          <StateChip tone="ok">{t('admin.fleetPage.connected')}</StateChip>
        ) : (
          <StateChip tone="stop">{t('admin.fleetPage.idle')}</StateChip>
        )}
      </td>
      {remote.lastConnectedAt ? (
        <DateCell iso={remote.lastConnectedAt} />
      ) : (
        <td className="text-muted">{t('admin.fleetPage.never')}</td>
      )}
    </>
  );
}

/** What a workspace is called: the name its owner chose, else its own. */
export const workspaceName = (ws: Workspace) => ws.displayName || ws.name;

/**
 * The confirmation of an admin deleting someone's workspace. It always
 * RETAINS the user's volume: destroying user data is the delete of the
 * volume itself, audited.
 */
export function AdminDeleteWorkspaceDialog({
  workspace,
  remove,
  setDeleting,
}: {
  workspace: Workspace;
  remove: ReturnType<typeof useAdminDeleteWorkspace>;
  setDeleting: Dispatch<SetStateAction<Workspace | null>>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={t('volumes.deleteWorkspaceTitle', { name: workspaceName(workspace) })}
      onClose={() => setDeleting(null)}
      footer={
        <DialogActions
          onCancel={() => setDeleting(null)}
          label={t('volumes.deleteWorkspace')}
          onAction={() =>
            remove.mutate(
              {
                id: workspace.id,
                keepVolume: true,
                said: t(`toast.workspaceDeleted${workspace.homeVolume ? 'VolumeKept' : ''}`),
              },
              {
                // Another workspace's dialog may be open by then.
                onSuccess: () =>
                  setDeleting((shown) => (shown?.id === workspace.id ? null : shown)),
              },
            )
          }
          disabled={remove.isPending}
          danger
        />
      }
    >
      <div className="space-y-3 text-sm break-words text-ink">
        <p>{t('admin.fleetPage.deleteWarning', { owner: ownerFullLabel(workspace) })}</p>
        <p>
          {workspace.homeVolume
            ? t('admin.fleetPage.volumeKept', { volume: volumeLabel(workspace.homeVolume) })
            : t('portal.deleteConfirm')}
        </p>
      </div>
    </Dialog>
  );
}
