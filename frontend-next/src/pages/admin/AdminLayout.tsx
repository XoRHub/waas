import { NavLink, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PortalHeader } from '@/components/PortalHeader';
import { useEvents } from '@/hooks/useEvents';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';

const SECTIONS = [
  ['/admin', 'admin.fleet'],
  ['/admin/templates', 'admin.templates'],
  ['/admin/users', 'admin.users'],
  ['/admin/governance', 'admin.governance'],
  ['/admin/audit', 'admin.audit'],
] as const;

export function AdminLayout() {
  const { t } = useTranslation();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled();
  useEvents(); // live fleet updates (SSE), polling as fallback

  return (
    <div className="flex-1">
      <PortalHeader active="admin" remoteEnabled={remoteEnabled} onSelect={toPortal} />
      {/* Narrow screens: the sections wrap above the page. */}
      <div className="flex flex-col gap-4 px-3 py-6 sm:px-5 md:flex-row md:items-start md:gap-6 md:px-10 md:py-9">
        <nav
          aria-label={t('admin.title')}
          className="panel flex shrink-0 flex-wrap gap-1 p-2.5 md:w-52 md:flex-col"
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
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
