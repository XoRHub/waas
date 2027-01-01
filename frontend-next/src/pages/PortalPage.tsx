import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PortalHeader, type PortalTab } from '@/components/PortalHeader';
import { ViewSwitch } from '@/components/ViewSwitch';
import { useEvents } from '@/hooks/useEvents';
import { useRemoteEnabled } from '@/hooks/usePortalTabs';
import { openWorkspace } from '@/lib/openWorkspace';
import { QuotaGauges } from '@/sections/QuotaGauges';
import { RemoteWorkspacesSection } from '@/sections/RemoteWorkspacesSection';
import { VolumesSection } from '@/sections/VolumesSection';
import { WorkspacesSection } from '@/sections/WorkspacesSection';

export function PortalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  useEvents(); // live card updates (SSE), polling as fallback
  // In the history entry: coming back from another page finds its tab again.
  const tab: PortalTab = useLocation().state?.tab ?? 'workspaces';
  const selectTab = (id: PortalTab) => navigate('/', { replace: true, state: { tab: id } });
  const create = (search = '') => openWorkspace(`/workspaces/new${search}`, false, navigate);
  const addMachine = () => openWorkspace('/remote/new', false, navigate);

  // Coming back from a machine shows its tab before the quota answers: the
  // morph needs its card.
  const remoteEnabled = useRemoteEnabled(tab);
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
          <h1 className="wallpaper-text w-full text-3xl font-bold text-ink md:w-auto md:text-4xl">
            {title}
          </h1>
          {/* Narrow screens: after the gauges. */}
          <div className="order-last flex flex-wrap gap-3 md:order-none">
            {activeTab !== 'volumes' && <ViewSwitch />}
            <button type="button" onClick={() => navigate('/view')} className="btn-outline py-2">
              {t('portal.splitView')}
            </button>
            {/* Single create action, same slot on every tab. */}
            <button
              type="button"
              onClick={() => (activeTab === 'remote' ? addMachine() : create())}
              className="btn-outline py-2"
            >
              <span aria-hidden="true">+ </span>
              {activeTab === 'remote' ? t('remote.add') : t('portal.newWorkspace')}
            </button>
          </div>
          {activeTab !== 'remote' && <QuotaGauges />}
        </div>

        {activeTab === 'workspaces' && <WorkspacesSection onCreate={() => create()} />}
        {activeTab === 'remote' && <RemoteWorkspacesSection onCreate={addMachine} />}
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
