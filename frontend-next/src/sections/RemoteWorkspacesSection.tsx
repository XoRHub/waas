import { useRef } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { FolderedGrid, SessionCard } from '@/components/SessionCard';
import { SkeletonGrid } from '@/components/SkeletonGrid';
import { RemoteWorkspaceDialog } from '@/dialogs/RemoteWorkspaceDialog';
import {
  useDeleteRemoteWorkspace,
  useRemoteWorkspaces,
  useWakeRemoteWorkspace,
} from '@/hooks/useApi';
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

  if (remotes.isPending) return <SkeletonGrid count={3} />;
  if (remotes.isError) {
    return (
      <div className="rounded-xl border border-error bg-error-bg p-6 text-center">
        <p className="text-sm text-error-fg">{t('remote.loadError')}</p>
        <button
          onClick={() => void remotes.refetch()}
          className="mt-3 rounded-md border border-error px-4 py-1.5 text-sm text-error-fg hover:bg-surface"
        >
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
        <div className="rounded-xl border border-dashed border-line-strong bg-surface p-10 text-center">
          <p className="mb-4 text-muted">{t('remote.empty')}</p>
          <button
            onClick={() => setEditing('new')}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-on-primary hover:bg-primary/90"
          >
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
      footerNote={
        <p className="text-xs text-muted">
          {remote.credentialKeys?.length
            ? t('remote.credentialsStored', { keys: remote.credentialKeys.join(', ') })
            : t('remote.noCredentials')}
          {remote.macAddress && <span className="ml-2 font-mono">· WoL {remote.macAddress}</span>}
        </p>
      }
      menuItems={[{ label: t('app.edit'), onClick: onEdit }]}
      buttons={
        <>
          <button
            onClick={connect}
            className="flex-1 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-on-primary hover:bg-primary/90"
          >
            {t('remote.connect')}
          </button>
          {target.capabilities.wake && (
            <button
              onClick={() => wake.mutate(remote.id)}
              disabled={wake.isPending}
              title={t('remote.wakeHint')}
              className="rounded-md border border-line-strong px-3 py-1.5 text-sm text-ink hover:bg-soft disabled:opacity-40"
            >
              {t('remote.wake')}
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
