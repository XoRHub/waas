import { useEffect, useLayoutEffect, useRef } from 'react';
import { NavLink, Outlet, ScrollRestoration, useLocation, type Location } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PortalHeader } from '@/components/PortalHeader';
import { useEvents } from '@/hooks/useEvents';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';
import { useSlide } from '@/hooks/useSlide';
import { keep, kept } from '@/lib/kept';

const SECTIONS = [
  ['/admin', 'admin.fleet'],
  ['/admin/templates', 'admin.templates'],
  ['/admin/images', 'admin.images'],
  ['/admin/policies', 'admin.policies'],
  ['/admin/users', 'admin.users'],
  ['/admin/audit', 'admin.audit'],
  ['/admin/appearance', 'admin.appearance'],
] as const;

// By address, not by history entry: whatever leads back to a list finds it
// where it was. A form still opens at its title (FormPanel).
const byPath = ({ pathname }: Location) => pathname;

/** The same on the way in from outside: ScrollRestoration only knows of the
 * moves made while it is there, and it must not be outside, where it would
 * send every navigation to the top. */
function useScrollOnEntry() {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const entry = useRef(pathname);
  useLayoutEffect(() => {
    const y = kept<number>(queryClient, `scroll ${entry.current}`);
    if (y) window.scrollTo(0, y);
  }, [queryClient]);
  useEffect(() => {
    const onScroll = () => {
      // Another address: the browser is already scrolling for the next page.
      if (window.location.pathname === pathname)
        keep(queryClient, `scroll ${pathname}`, window.scrollY);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [queryClient, pathname]);
}

export function AdminLayout() {
  const { t } = useTranslation();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled();
  const main = useSlide<HTMLElement>('/admin');
  useScrollOnEntry();
  useEvents(); // live fleet updates (SSE), polling as fallback

  return (
    <div className="flex flex-1 flex-col">
      <ScrollRestoration getKey={byPath} />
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
