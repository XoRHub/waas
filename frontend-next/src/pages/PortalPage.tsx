import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { ProductVersion } from '@/components/ProductVersion';
import { UserMenu } from '@/components/UserMenu';
import { ViewSwitch } from '@/components/ViewSwitch';
import { CreateWorkspaceDialog } from '@/dialogs/CreateWorkspaceDialog';
import { useQuota } from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { QuotaGauges } from '@/sections/QuotaGauges';
import { RemoteWorkspacesSection } from '@/sections/RemoteWorkspacesSection';
import { VolumesSection } from '@/sections/VolumesSection';
import { WorkspacesSection } from '@/sections/WorkspacesSection';
import type { RemoteWorkspace, RetainedVolume } from '@/types';

export function PortalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const quota = useQuota();
  useEvents(); // live card updates (SSE), polling as fallback
  const [creating, setCreating] = useState(false);
  // The retained volume the new workspace starts from.
  const [reusing, setReusing] = useState<RetainedVolume | null>(null);
  // Remote create/edit state lives here so the primary action button
  // stays in the same slot whatever the active tab.
  const [remoteEditing, setRemoteEditing] = useState<RemoteWorkspace | 'new' | null>(null);
  // Leaving a remote machine comes back to its card.
  const fromRemote = useLocation().state?.tab === 'remote';
  const [tab, setTab] = useState<'workspaces' | 'remote' | 'volumes'>(
    fromRemote ? 'remote' : 'workspaces',
  );

  // Remote Workspaces is policy-gated: the tab only exists when the
  // resolved policy (or the admin role) opts the user in. Coming back from
  // a machine shows it before the quota answers: the morph needs its card.
  const remoteEnabled =
    quota.data?.data.features?.remoteWorkspaces ?? (fromRemote && quota.isPending);
  const activeTab = tab === 'remote' && !remoteEnabled ? 'workspaces' : tab;

  const title = {
    workspaces: t('portal.title'),
    remote: t('remote.tab'),
    volumes: t('volumes.title'),
  }[activeTab];

  const tabButton = (id: typeof tab, label: string) => (
    <button
      type="button"
      aria-current={activeTab === id ? 'page' : undefined}
      onClick={() => setTab(id)}
      className={`focus-ring border-b-3 px-3 py-2.5 text-ink ${
        activeTab === id
          ? 'border-primary font-bold'
          : 'border-transparent hover:border-line-strong'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex-1">
      <header className="flex flex-wrap items-center justify-between gap-x-9 gap-y-4 border-b border-line bg-surface px-5 py-4 md:justify-start md:px-10">
        <div className="relative flex shrink-0">
          <button
            type="button"
            onClick={() => {
              setTab('workspaces');
              navigate('/');
            }}
            aria-label={t('portal.title')}
            className="focus-ring"
          >
            <BrandLogo className="h-8" />
          </button>
          <ProductVersion />
        </div>
        {/* Narrow screens: a line of its own, under the logo and the account. */}
        <nav className="order-last flex w-full flex-wrap md:order-none md:w-auto">
          {tabButton('workspaces', t('portal.tabWorkspaces'))}
          {remoteEnabled && tabButton('remote', t('remote.tab'))}
          {tabButton('volumes', t('volumes.tab'))}
        </nav>
        <div className="md:ml-auto">
          <UserMenu />
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-8 md:py-12">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <h1 className="w-full text-3xl font-bold text-ink md:w-auto md:text-4xl">{title}</h1>
          {/* Narrow screens: after the gauges. */}
          <div className="order-last flex flex-wrap gap-3 md:order-none">
            {activeTab !== 'volumes' && <ViewSwitch />}
            <button type="button" onClick={() => navigate('/view')} className="btn-outline py-2">
              {t('portal.splitView')}
            </button>
            {/* Single create action, same slot on every tab. */}
            <button
              type="button"
              onClick={() => (activeTab === 'remote' ? setRemoteEditing('new') : setCreating(true))}
              className="btn-outline py-2"
            >
              <span aria-hidden="true">+ </span>
              {activeTab === 'remote' ? t('remote.add') : t('portal.newWorkspace')}
            </button>
          </div>
          {activeTab !== 'remote' && <QuotaGauges />}
        </div>

        {activeTab === 'workspaces' && <WorkspacesSection onCreate={() => setCreating(true)} />}
        {activeTab === 'remote' && (
          <RemoteWorkspacesSection editing={remoteEditing} setEditing={setRemoteEditing} />
        )}
        {activeTab === 'volumes' && <VolumesSection onReuse={setReusing} />}
      </main>

      {(creating || reusing) && (
        <CreateWorkspaceDialog
          reuse={reusing ?? undefined}
          onClose={() => {
            setCreating(false);
            setReusing(null);
          }}
        />
      )}
    </div>
  );
}
