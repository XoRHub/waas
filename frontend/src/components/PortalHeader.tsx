import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { PageBar } from '@/components/PageBar';
import { ProductVersion } from '@/components/ProductVersion';
import { UserMenu } from '@/components/UserMenu';
import { useBranding } from '@/hooks/useApi';
import { brandingLogos } from '@/lib/branding';
import { useAuthStore } from '@/stores/authStore';

export type PortalTab = 'workspaces' | 'remote' | 'volumes';

/** The header of every page: logo, tabs, account. */
export function PortalHeader({
  active,
  remoteEnabled,
  onSelect,
}: {
  /** Absent: on none of them. */
  active?: PortalTab | 'admin';
  remoteEnabled: boolean;
  onSelect: (tab: PortalTab) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const uploadedLogo = brandingLogos(useBranding()).dark !== undefined;
  const tabButton = (
    id: PortalTab | 'admin',
    label: string,
    onClick = () => onSelect(id as PortalTab),
  ) => (
    <button
      type="button"
      aria-current={active === id ? 'page' : undefined}
      onClick={onClick}
      className={`focus-ring border-b-3 px-3 py-2.5 text-menu text-ink ${
        active === id ? 'border-primary font-bold' : 'border-transparent hover:border-line-strong'
      }`}
    >
      {label}
    </button>
  );

  return (
    <PageBar
      bar="header"
      className="flex flex-wrap items-center justify-between gap-x-9 gap-y-4 border-b border-line px-5 py-4 md:px-10 lg:justify-start"
    >
      <div
        className={`relative flex shrink-0 flex-col ${uploadedLogo ? 'items-center' : 'items-start'}`}
      >
        <button
          type="button"
          onClick={() => onSelect('workspaces')}
          aria-label={t('portal.title')}
          className="focus-ring"
        >
          <BrandLogo className="h-8" />
        </button>
        <ProductVersion named={uploadedLogo} />
      </div>
      {/* Below lg the admin's four tabs do not fit: a line of their own, under the logo
          and the account. */}
      <nav className="order-last flex w-full flex-wrap lg:order-none lg:w-auto">
        {tabButton('workspaces', t('portal.tabWorkspaces'))}
        {remoteEnabled && tabButton('remote', t('remote.tab'))}
        {tabButton('volumes', t('volumes.tab'))}
        {isAdmin && tabButton('admin', t('admin.title'), () => void navigate('/admin'))}
      </nav>
      <div className="lg:ml-auto">
        <UserMenu />
      </div>
    </PageBar>
  );
}
