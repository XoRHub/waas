import { Outlet, useLocation, useNavigate } from 'react-router';
import { PortalHeader } from '@/components/PortalHeader';
import { ScrollMemory } from '@/components/ScrollMemory';
import { usePortalTab } from '@/hooks/usePortalTabs';
import { useSlide } from '@/hooks/useSlide';

// Neither the profile nor the sessions.
const PAGES = /^\/(workspaces|remote)\/(new|[^/]+\/(settings|events|edit))$/;
const trailOf = (pathname: string) =>
  pathname === '/' ? ['/'] : PAGES.test(pathname) ? ['/', pathname] : undefined;

/** The portal: its header, which stays still, and the page under it. */
export function PortalLayout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { tab, remoteEnabled } = usePortalTab();
  const main = useSlide<HTMLElement>(trailOf);

  return (
    <div className="flex flex-1 flex-col">
      <ScrollMemory />
      <PortalHeader
        active={tab}
        remoteEnabled={remoteEnabled}
        onSelect={(tab) => void navigate('/', { replace: pathname === '/', state: { tab } })}
      />
      <main ref={main} className="flex-1">
        <Outlet />
      </main>
    </div>
  );
}
