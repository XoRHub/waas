import { useRef } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { FolderedGrid, SessionCard } from '@/components/SessionCard';
import { SkeletonGrid } from '@/components/SkeletonGrid';
import { RemoteWorkspaceDialog } from '@/dialogs/RemoteWorkspaceDialog';
import {
  useDeleteRemoteWorkspace,
  useRemoteWorkspaces,
  useWakeRemoteWorkspace,
} from '@/hooks/useApi';
import { useListView } from '@/hooks/useListView';
import { openWorkspace } from '@/lib/openWorkspace';
import { targetFromRemote } from '@/lib/target';
import { useAuthStore } from '@/stores/authStore';
import type { RemoteWorkspace } from '@/types';

// RemoteWorkspacesSection: machines OUTSIDE the cluster reachable through
// guacd. A separate entity with its own lifecycle — nothing here
// provisions or deletes cluster resources.
export function RemoteWorkspacesSection({
  editing,
  setEditing,
}: {
  editing: RemoteWorkspace | 'new' | null;
  setEditing: (v: RemoteWorkspace | 'new' | null) => void;
}) {
  const { t } = useTranslation();
  const remotes = useRemoteWorkspaces(true);
  const list = useListView();

  if (remotes.isPending) return <SkeletonGrid count={3} list={list} />;
  if (remotes.isError) {
    return (
      <div className="rounded-card border border-error bg-error-bg p-6 text-center">
        <p className="text-sm text-error-fg">{t('remote.loadError')}</p>
        <button onClick={() => void remotes.refetch()} className="btn-danger mt-3 px-4">
          {t('app.retry')}
        </button>
      </div>
    );
  }

  const items = remotes.data.data;

  return (
    <div className="space-y-4">
      <p className="wallpaper-note text-sm">{t('remote.hint')}</p>
      {items.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong bg-surface p-10 text-center">
          <p className="mb-4 text-muted">{t('remote.empty')}</p>
          <button onClick={() => setEditing('new')} className="btn-primary px-4 py-2">
            {t('remote.add')}
          </button>
        </div>
      ) : (
        <FolderedGrid
          items={items}
          renderCard={(rw) => <RemoteCard key={rw.id} remote={rw} onEdit={() => setEditing(rw)} />}
        />
      )}
      {editing && (
        <RemoteWorkspaceDialog
          remote={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

// RemoteCard: the remote wrapper around the shared SessionCard — it only
// contributes what is specific to registered machines (connect, WoL,
// endpoint/credentials editing). Chips, folders, menu and delete come
// from the shared card.
function RemoteCard({ remote, onEdit }: { remote: RemoteWorkspace; onEdit: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const remove = useDeleteRemoteWorkspace();
  const wake = useWakeRemoteWorkspace();
  const user = useAuthStore((s) => s.user);

  const target = targetFromRemote(remote);

  const cardRef = useRef<HTMLDivElement>(null);
  // Same card→connect morph as WorkspaceCard: tag only the clicked
  // card right before a same-tab navigation (see WorkspacesSection).
  const connect = () => {
    const newTab = user?.preferences?.openWorkspaceInNewTab ?? false;
    if (!newTab) cardRef.current?.style.setProperty('view-transition-name', 'workspace-open');
    openWorkspace(target.connectUrl, newTab, navigate);
  };

  return (
    <SessionCard
      ref={cardRef}
      target={target}
      specs={remote.macAddress && `WoL ${remote.macAddress}`}
      details={
        <p className="flex gap-2">
          <Icon name="key" className="mt-0.5 size-4" />
          <span className="min-w-0 break-words">
            {remote.credentialKeys?.length
              ? t('remote.credentialsStored', { keys: remote.credentialKeys.join(', ') })
              : t('remote.noCredentials')}
          </span>
        </p>
      }
      menuItems={[{ label: t('app.edit'), onClick: onEdit }]}
      buttons={
        <>
          <button type="button" onClick={connect} className="btn-primary flex-1 py-2">
            {t('remote.connect')}
          </button>
          {target.capabilities.wake && (
            <button
              type="button"
              onClick={() => wake.mutate(remote.id)}
              disabled={wake.isPending}
              aria-label={t('remote.wake')}
              title={t('remote.wakeHint')}
              className="btn-outline px-2.5 py-2"
            >
              <Icon name="power" />
            </button>
          )}
        </>
      }
      onDelete={() => remove.mutate(remote.id)}
      deletePending={remove.isPending}
      deleteConfirm={t('remote.deleteConfirm')}
    />
  );
}
