import { NavLink, Outlet, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { ProductVersion } from '@/components/ProductVersion';
import { useAuthStore } from '@/stores/authStore';
import { useEvents } from '@/hooks/useEvents';

const NAV_CLASS = ({ isActive }: { isActive: boolean }) =>
  `block rounded-md px-3 py-2 text-sm ${
    isActive ? 'bg-primary text-on-primary' : 'text-ink hover:bg-soft'
  }`;

export function AdminLayout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const logout = useAuthStore((s) => s.logout);
  useEvents(); // live fleet updates (SSE), polling as fallback

  return (
    <div className="flex flex-1 bg-canvas">
      <aside className="flex w-56 flex-col gap-1 border-r border-line bg-surface p-4">
        {/* Logo centered above the title: the w-56 sidebar is too
            narrow for logo + title on one row without cropping. */}
        <div className="relative mb-4 flex self-center">
          <button type="button" onClick={() => navigate('/')} aria-label={t('admin.backToPortal')}>
            <BrandLogo className="h-8" />
          </button>
          <ProductVersion />
        </div>
        <h1 className="mb-4 px-3 text-center text-lg font-semibold text-ink">{t('admin.title')}</h1>
        <NavLink to="/admin" end className={NAV_CLASS}>
          {t('admin.fleet')}
        </NavLink>
        <NavLink to="/admin/templates" className={NAV_CLASS}>
          {t('admin.templates')}
        </NavLink>
        <NavLink to="/admin/users" className={NAV_CLASS}>
          {t('admin.users')}
        </NavLink>
        <NavLink to="/admin/governance" className={NAV_CLASS}>
          {t('admin.governance')}
        </NavLink>
        <NavLink to="/admin/audit" className={NAV_CLASS}>
          {t('admin.audit')}
        </NavLink>
        <div className="mt-auto space-y-1">
          <button
            onClick={() => navigate('/')}
            className="block w-full rounded-md px-3 py-2 text-left text-sm text-ink hover:bg-soft"
          >
            {t('admin.backToPortal')}
          </button>
          <button
            onClick={() => {
              logout();
              navigate('/login');
            }}
            className="block w-full rounded-md px-3 py-2 text-left text-sm text-muted hover:bg-soft"
          >
            {t('app.logout')}
          </button>
        </div>
      </aside>
      {/* Only the content area carries the brand background — the
          sidebar keeps its own opaque surface above it. */}
      <main className="app-background flex-1 p-6">
        <Outlet />
      </main>
    </div>
  );
}
