import { NavLink, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PortalHeader } from '@/components/PortalHeader';
import { ScrollMemory } from '@/components/ScrollMemory';
import { useEvents } from '@/hooks/useEvents';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';
import { useSlide } from '@/hooks/useSlide';

const SECTIONS = [
  ['/admin', 'admin.fleet'],
  ['/admin/templates', 'admin.templates'],
  ['/admin/images', 'admin.images'],
  ['/admin/policies', 'admin.policies'],
  ['/admin/users', 'admin.users'],
  ['/admin/audit', 'admin.audit'],
  ['/admin/appearance', 'admin.appearance'],
] as const;

const trailOf = (pathname: string) => {
  const [area, ...trail] = pathname.split('/').filter(Boolean);
  return area === 'admin' ? trail : undefined;
};

export function AdminLayout() {
  const { t } = useTranslation();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled();
  const main = useSlide<HTMLElement>(trailOf);
  useEvents(); // live fleet updates (SSE), polling as fallback

  return (
    <div className="flex flex-1 flex-col">
      <ScrollMemory />
      <PortalHeader active="admin" remoteEnabled={remoteEnabled} onSelect={toPortal} />
      {/* Narrow screens: the sections wrap above the page. */}
      <div className="flex flex-1 flex-col gap-4 px-3 py-6 sm:px-5 md:px-10 md:py-9 lg:flex-row lg:items-start lg:gap-6">
        <nav
          aria-label={t('admin.title')}
          className="panel flex shrink-0 flex-wrap gap-1 p-2.5 lg:sticky lg:top-6 lg:w-52 lg:flex-col"
        >
          {SECTIONS.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/admin'}
              className={({ isActive }) =>
                `focus-ring rounded-control px-3.5 py-2.5 ${
                  isActive ? 'bg-soft font-bold text-ink' : 'text-muted hover:bg-soft'
                }`
              }
            >
              {t(label)}
            </NavLink>
          ))}
        </nav>
        <main ref={main} className="min-w-0 flex-1 lg:self-stretch">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
