import { NavLink, Outlet, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PortalHeader } from '@/components/PortalHeader';
import { useEvents } from '@/hooks/useEvents';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';

const SECTIONS = [
  ['/admin', 'admin.fleet'],
  ['/admin/templates', 'admin.templates'],
  ['/admin/images', 'admin.images'],
  ['/admin/policies', 'admin.policies'],
  ['/admin/users', 'admin.users'],
  ['/admin/audit', 'admin.audit'],
] as const;

export function AdminLayout() {
  const { t } = useTranslation();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled();
  useEvents(); // live fleet updates (SSE), polling as fallback
  const path = useLocation().pathname.replace(/\/$/, '');
  // Fleet, templates, images and policies title themselves, inside their panel.
  const title = SECTIONS.slice(4).find(([to]) => to === path)?.[1];

  return (
    <div className="flex-1">
      <PortalHeader active="admin" remoteEnabled={remoteEnabled} onSelect={toPortal} />
      {/* Narrow screens: the sections wrap above the page. */}
      <div className="flex flex-col gap-4 px-3 py-6 sm:px-5 md:px-10 md:py-9 lg:flex-row lg:items-start lg:gap-6">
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
        <main className="min-w-0 flex-1">
          {title && <h1 className="mb-4 text-3xl font-bold text-ink">{t(title)}</h1>}
          <Outlet />
        </main>
      </div>
    </div>
  );
}
