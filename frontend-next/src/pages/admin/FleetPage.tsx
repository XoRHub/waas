import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { Icon } from '@/components/Icon';
import { StateChip, StatusBadge, phaseTone, type Tone } from '@/components/StatusBadge';
import { DeleteVolumeDialog } from '@/dialogs/DeleteVolumeDialog';
import {
  useAdminDeleteVolume,
  useAdminDeleteWorkspace,
  useAdminRemoteWorkspaces,
  useAdminVolumes,
  useAdminWorkspaces,
} from '@/hooks/useApi';
import { AMBER_PILL_CLASS } from '@/lib/badges';
import { formatDate, formatDateTime } from '@/lib/datetime';
import { effectivePhase } from '@/lib/lifecycle';
import { ownerFullLabel, ownerLabel } from '@/lib/owner';
import { displayMemory, parseMemory, showQuantity, volumeLabel } from '@/lib/quantity';
import type { RetainedVolume, Workspace } from '@/types';

type Tab = 'workspaces' | 'remote' | 'volumes';

// Filters are the portal's state colors; waiting phases only show under "All".
const FILTERS: { id: string; tones?: Tone[] }[] = [
  { id: 'filterAll' },
  { id: 'filterReady', tones: ['ok'] },
  { id: 'filterDown', tones: ['pause', 'stop'] },
  { id: 'filterFailed', tones: ['error'] },
];

export function FleetPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('workspaces');
  const workspaces = useAdminWorkspaces();
  const remotes = useAdminRemoteWorkspaces();
  const volumes = useAdminVolumes();

  const tabButton = (id: Tab, label: string, count?: number) => (
    <button
      type="button"
      aria-current={tab === id ? 'true' : undefined}
      onClick={() => setTab(id)}
      className={`focus-ring -mb-px border-b-3 px-3 py-2 text-sm font-bold ${
        tab === id ? 'border-primary text-ink' : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {label} {count !== undefined && <span className="ml-1 font-normal">{count}</span>}
    </button>
  );

  return (
    <div className="panel px-4 py-6 sm:px-9 sm:py-8">
      <h1 className="text-3xl font-bold text-ink">{t('admin.fleet')}</h1>
      <p className="mt-2 max-w-2xl text-muted">{t('admin.fleetPage.intro')}</p>
      <div className="mt-6 mb-3 flex flex-wrap gap-x-1 border-b border-line">
        {tabButton('workspaces', t('admin.fleetPage.tabWorkspaces'), workspaces.data?.data.length)}
        {tabButton('remote', t('remote.tab'), remotes.data?.data.length)}
        {tabButton('volumes', t('volumes.title'), volumes.data?.data.length)}
      </div>
      {tab === 'workspaces' && <WorkspacesFleet query={workspaces} />}
      {tab === 'remote' && <RemoteFleet query={remotes} />}
      {tab === 'volumes' && <VolumesFleet query={volumes} />}
    </div>
  );
}

/** Case and accents aside: "Zoé" is found by "zoe". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The day in the table, the full instant on hover. */
function DateCell({ iso }: { iso: string }) {
  const { i18n } = useTranslation();
  return (
    <td className="whitespace-nowrap" title={formatDateTime(iso)}>
      {formatDate(iso, i18n.language)}
    </td>
  );
}

/** The username on hover: two people can share a display name. */
function OwnerCell({ item }: { item: Parameters<typeof ownerLabel>[0] }) {
  return (
    <td title={item.ownerDisplayName ? item.ownerUsername : undefined}>
      <span className="block max-w-48 truncate">{ownerLabel(item)}</span>
    </td>
  );
}

// FleetList is the one dense list of every tab: search by name or person,
// one line per object, sorted by owner then name.
function FleetList<T extends Parameters<typeof ownerLabel>[0]>({
  query,
  empty,
  nameOf,
  keep,
  filters,
  columns,
  row,
}: {
  query: { data?: { data: T[] }; isPending: boolean; isError: boolean };
  empty: string;
  nameOf: (item: T) => string;
  /** The status filter, and its buttons. */
  keep?: (item: T) => boolean;
  filters?: ReactNode;
  columns: string[];
  row: (item: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');

  if (query.isPending) return <p className="text-muted">{t('app.loading')}</p>;
  // A failed refresh keeps the rows already there.
  if (!query.data) return <p className="text-danger">{t('app.error')}</p>;
  const items = query.data.data;
  if (items.length === 0) return <p className="text-muted">{empty}</p>;

  const q = fold(search.trim());
  const shown = items
    .filter(
      (item) =>
        (keep?.(item) ?? true) &&
        [nameOf(item), ownerLabel(item), item.ownerUsername ?? ''].some((text) =>
          fold(text).includes(q),
        ),
    )
    // The id keeps each of two namesakes' rows together.
    .sort(
      (a, b) =>
        ownerLabel(a).localeCompare(ownerLabel(b)) ||
        a.ownerId.localeCompare(b.ownerId) ||
        nameOf(a).localeCompare(nameOf(b)),
    );

  return (
    <>
      {query.isError && (
        <p role="alert" className="mb-3 text-danger">
          {t('app.error')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className="field-sm max-w-95"
          aria-label={t('admin.fleetPage.search')}
          placeholder={t('admin.fleetPage.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {filters}
      </div>
      {shown.length === 0 ? (
        <p role="status" className="mt-4 text-muted">
          {t('admin.fleetPage.noMatch')}
        </p>
      ) : (
        <div className="relative mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm text-ink [&_td]:py-2 [&_td]:pr-4 [&_th]:py-2 [&_th]:pr-4">
            <thead className="text-muted">
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
                {/* The delete buttons. */}
                <th scope="col">
                  <span className="sr-only">{t('app.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>{shown.map((item) => row(item))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

function DeleteButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="btn px-2 text-danger hover:bg-error-bg"
    >
      <Icon name="trash" />
    </button>
  );
}

// WorkspacesFleet reads the ADMIN route: /api/v1/workspaces is now
// strictly the caller's own rows, whatever the role — only
// /api/v1/admin/workspaces carries the whole fleet (with ownerUsername).
function WorkspacesFleet({ query }: { query: ReturnType<typeof useAdminWorkspaces> }) {
  const { t } = useTranslation();
  const remove = useAdminDeleteWorkspace();
  const [filter, setFilter] = useState(FILTERS[0]);
  const [deleting, setDeleting] = useState<Workspace | null>(null);
  const nameOf = (ws: Workspace) => ws.displayName || ws.name;

  return (
    <>
      <FleetList
        query={query}
        empty={t('admin.fleetPage.empty')}
        nameOf={nameOf}
        keep={(ws) => {
          if (!filter.tones) return true;
          const phase = effectivePhase(ws);
          // Toned as stopped, but on its way out: only under "All".
          return phase !== 'Terminating' && filter.tones.includes(phaseTone(phase));
        }}
        filters={
          <div role="group" aria-label={t('admin.fleetPage.phase')} className="flex flex-wrap">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={f === filter}
                onClick={() => setFilter(f)}
                className={`btn text-ink hover:bg-soft ${f === filter ? 'bg-soft font-bold' : ''}`}
              >
                {t(`admin.fleetPage.${f.id}`)}
              </button>
            ))}
          </div>
        }
        columns={[
          t('admin.fleetPage.workspace'),
          t('admin.fleetPage.owner'),
          t('admin.fleetPage.namespace'),
          t('admin.fleetPage.phase'),
          t('admin.fleetPage.created'),
        ]}
        row={(ws) => (
          <tr key={ws.id} className="border-t border-line">
            <td>
              <span className="block font-bold">{nameOf(ws)}</span>
              <span className="text-muted">{ws.templateRef}</span>
              {ws.homeVolume?.templateSize && (
                <span className={`ml-2 ${AMBER_PILL_CLASS}`}>
                  {t('admin.fleetPage.oversizedVolume', {
                    size: ws.homeVolume.size,
                    templateSize: ws.homeVolume.templateSize,
                  })}
                </span>
              )}
            </td>
            <OwnerCell item={ws} />
            {/* Resolved (frozen) workload namespace; empty = platform ns (legacy). */}
            <td className="font-mono text-xs">{ws.namespace || '—'}</td>
            <td>
              <StatusBadge phase={effectivePhase(ws)} />
            </td>
            <DateCell iso={ws.createdAt} />
            <td>
              <DeleteButton
                label={t('admin.fleetPage.deleteName', {
                  name: nameOf(ws),
                  owner: ownerFullLabel(ws),
                })}
                disabled={remove.isPending || effectivePhase(ws) === 'Terminating'}
                onClick={() => setDeleting(ws)}
              />
            </td>
          </tr>
        )}
      />
      {deleting && (
        <Dialog
          title={t('volumes.deleteWorkspaceTitle', { name: nameOf(deleting) })}
          onClose={() => setDeleting(null)}
          footer={
            <DialogActions
              onCancel={() => setDeleting(null)}
              label={t('volumes.deleteWorkspace')}
              // Admin fleet delete always RETAINS the user's volume:
              // destroying user data needs the volumes tab (audited).
              onAction={() =>
                remove.mutate(
                  { id: deleting.id, keepVolume: true },
                  {
                    // Another workspace's dialog may be open by then.
                    onSuccess: () =>
                      setDeleting((shown) => (shown?.id === deleting.id ? null : shown)),
                  },
                )
              }
              disabled={remove.isPending}
              danger
            />
          }
        >
          <div className="space-y-3 text-sm break-words text-ink">
            <p>{t('admin.fleetPage.deleteWarning', { owner: ownerFullLabel(deleting) })}</p>
            <p>
              {deleting.homeVolume
                ? t('admin.fleetPage.volumeKept', { volume: volumeLabel(deleting.homeVolume) })
                : t('portal.deleteConfirm')}
            </p>
          </div>
        </Dialog>
      )}
    </>
  );
}

// Read-only: there is no admin route to delete a registered machine.
function RemoteFleet({ query }: { query: ReturnType<typeof useAdminRemoteWorkspaces> }) {
  const { t } = useTranslation();
  return (
    <FleetList
      query={query}
      empty={t('admin.fleetPage.remoteEmpty')}
      nameOf={(rw) => rw.name}
      columns={[
        t('admin.fleetPage.remoteName'),
        t('admin.fleetPage.owner'),
        t('admin.fleetPage.target'),
        t('admin.fleetPage.remoteProtocol'),
        t('admin.fleetPage.wol'),
        t('admin.fleetPage.state'),
        t('admin.fleetPage.lastConnection'),
      ]}
      row={(rw) => (
        <tr key={rw.id} className="border-t border-line">
          <td className="font-bold">{rw.name}</td>
          <OwnerCell item={rw} />
          <td className="font-mono text-xs">
            {rw.hostname}:{rw.port}
          </td>
          <td className="uppercase">{rw.protocol}</td>
          <td className="font-mono text-xs">
            {rw.macAddress || <span className="text-muted">—</span>}
          </td>
          <td>
            {rw.activeNow ? (
              <StateChip tone="ok">{t('admin.fleetPage.connected')}</StateChip>
            ) : (
              <StateChip tone="stop">{t('admin.fleetPage.idle')}</StateChip>
            )}
          </td>
          {rw.lastConnectedAt ? (
            <DateCell iso={rw.lastConnectedAt} />
          ) : (
            <td className="text-muted">{t('admin.fleetPage.never')}</td>
          )}
          <td />
        </tr>
      )}
    />
  );
}

// VolumesFleet: every user's retained volumes; deletion from here is a
// destructive admin action and lands in the audit trail (via=admin).
function VolumesFleet({ query }: { query: ReturnType<typeof useAdminVolumes> }) {
  const { t } = useTranslation();
  const remove = useAdminDeleteVolume();
  const [deleting, setDeleting] = useState<RetainedVolume | null>(null);

  return (
    <>
      <FleetList
        query={query}
        empty={t('volumes.empty')}
        nameOf={(v) => v.name}
        columns={[
          t('volumes.name'),
          t('admin.fleetPage.owner'),
          t('admin.fleetPage.namespace'),
          t('volumes.size'),
          t('volumes.origin'),
          t('volumes.retainedAt'),
        ]}
        row={(v) => (
          <tr key={`${v.namespace}/${v.name}`} className="border-t border-line">
            <td className="font-bold">{v.name}</td>
            <OwnerCell item={v} />
            <td className="font-mono text-xs">{v.namespace}</td>
            <td>{showQuantity(v.size, parseMemory, displayMemory)}</td>
            <td>{v.originWorkspace || '—'}</td>
            {v.retainedAt ? <DateCell iso={v.retainedAt} /> : <td>—</td>}
            <td>
              <DeleteButton
                label={t('volumes.deleteName', { name: v.name, namespace: v.namespace })}
                disabled={remove.isPending}
                onClick={() => setDeleting(v)}
              />
            </td>
          </tr>
        )}
      />
      {deleting && (
        <DeleteVolumeDialog volume={deleting} remove={remove} setDeleting={setDeleting} />
      )}
    </>
  );
}
