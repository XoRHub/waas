import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ViewSwitch } from '@/components/ViewSwitch';
import { useEvents } from '@/hooks/useEvents';
import { usePortalTab } from '@/hooks/usePortalTabs';
import { openWorkspace } from '@/lib/openWorkspace';
import { QuotaGauges } from '@/sections/QuotaGauges';
import { RemoteWorkspacesSection } from '@/sections/RemoteWorkspacesSection';
import { VolumesSection } from '@/sections/VolumesSection';
import { WorkspacesSection } from '@/sections/WorkspacesSection';

export function PortalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  useEvents(); // live card updates (SSE), polling as fallback
  const { tab = 'workspaces' } = usePortalTab();
  const create = (search = '') => openWorkspace(`/workspaces/new${search}`, false, navigate);
  const addMachine = () => openWorkspace('/remote/new', false, navigate);

  const title = {
    workspaces: t('portal.title'),
    remote: t('remote.tab'),
    volumes: t('volumes.title'),
  }[tab];

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:py-12">
      <div className="wallpaper-text mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="w-full text-3xl font-bold text-ink md:w-auto md:text-4xl">{title}</h1>
        {/* Narrow screens: after the gauges. */}
        <div className="order-last flex flex-wrap gap-3 md:order-none">
          {tab !== 'volumes' && <ViewSwitch />}
          <button type="button" onClick={() => navigate('/view')} className="btn-outline py-2">
            {t('portal.splitView')}
          </button>
          {/* Single create action, same slot on every tab. */}
          <button
            type="button"
            onClick={() => (tab === 'remote' ? addMachine() : create())}
            className="btn-outline py-2 text-action"
          >
            <span aria-hidden="true">+ </span>
            {tab === 'remote' ? t('remote.add') : t('portal.newWorkspace')}
          </button>
        </div>
        {tab !== 'remote' && <QuotaGauges />}
      </div>

      {tab === 'workspaces' && <WorkspacesSection onCreate={() => create()} />}
      {tab === 'remote' && <RemoteWorkspacesSection onCreate={addMachine} />}
      {tab === 'volumes' && (
        <VolumesSection
          onReuse={(v) => create(`?${new URLSearchParams({ volume: `${v.namespace}/${v.name}` })}`)}
        />
      )}
    </div>
  );
}
