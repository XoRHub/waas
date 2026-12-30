import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PortalHeader, type PortalTab } from '@/components/PortalHeader';
import { ViewSwitch } from '@/components/ViewSwitch';
import { useQuota } from '@/hooks/useApi';
import { useEvents } from '@/hooks/useEvents';
import { canMorph } from '@/lib/openWorkspace';
import { QuotaGauges } from '@/sections/QuotaGauges';
import { RemoteWorkspacesSection } from '@/sections/RemoteWorkspacesSection';
import { VolumesSection } from '@/sections/VolumesSection';
import { WorkspacesSection } from '@/sections/WorkspacesSection';
import type { RemoteWorkspace } from '@/types';

export function PortalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const quota = useQuota();
  useEvents(); // live card updates (SSE), polling as fallback
  // Remote create/edit state lives here so the primary action button
  // stays in the same slot whatever the active tab.
  const [remoteEditing, setRemoteEditing] = useState<RemoteWorkspace | 'new' | null>(null);
  // In the history entry: coming back from another page finds its tab again.
  const tab: PortalTab = useLocation().state?.tab ?? 'workspaces';
  const selectTab = (id: PortalTab) => navigate('/', { replace: true, state: { tab: id } });
  const create = (search = '') =>
    navigate(`/workspaces/new${search}`, { viewTransition: canMorph() });

  // Remote Workspaces is policy-gated: the tab only exists when the
  // resolved policy (or the admin role) opts the user in. Coming back from
  // a machine shows it before the quota answers: the morph needs its card.
  const remoteEnabled =
    quota.data?.data.features?.remoteWorkspaces ?? (tab === 'remote' && quota.isPending);
  const activeTab = tab === 'remote' && !remoteEnabled ? 'workspaces' : tab;

  const title = {
    workspaces: t('portal.title'),
    remote: t('remote.tab'),
    volumes: t('volumes.title'),
  }[activeTab];

  return (
    <div className="flex-1">
      <PortalHeader active={activeTab} remoteEnabled={remoteEnabled} onSelect={selectTab} />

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
              onClick={() => (activeTab === 'remote' ? setRemoteEditing('new') : create())}
              className="btn-outline py-2"
            >
              <span aria-hidden="true">+ </span>
              {activeTab === 'remote' ? t('remote.add') : t('portal.newWorkspace')}
            </button>
          </div>
          {activeTab !== 'remote' && <QuotaGauges />}
        </div>

        {activeTab === 'workspaces' && <WorkspacesSection onCreate={() => create()} />}
        {activeTab === 'remote' && (
          <RemoteWorkspacesSection editing={remoteEditing} setEditing={setRemoteEditing} />
        )}
        {activeTab === 'volumes' && (
          <VolumesSection
            onReuse={(v) =>
              create(`?${new URLSearchParams({ volume: `${v.namespace}/${v.name}` })}`)
            }
          />
        )}
      </main>
    </div>
  );
}
