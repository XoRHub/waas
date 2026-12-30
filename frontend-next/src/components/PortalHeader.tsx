import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { ProductVersion } from '@/components/ProductVersion';
import { UserMenu } from '@/components/UserMenu';

export type PortalTab = 'workspaces' | 'remote' | 'volumes';

/** The header of the user pages: logo, tabs, account. */
export function PortalHeader({
  active,
  remoteEnabled,
  onSelect,
}: {
  /** Absent: on none of them. */
  active?: PortalTab;
  remoteEnabled: boolean;
  onSelect: (tab: PortalTab) => void;
}) {
  const { t } = useTranslation();
  const tabButton = (id: PortalTab, label: string) => (
    <button
      type="button"
      aria-current={active === id ? 'page' : undefined}
      onClick={() => onSelect(id)}
      className={`focus-ring border-b-3 px-3 py-2.5 text-ink ${
        active === id ? 'border-primary font-bold' : 'border-transparent hover:border-line-strong'
      }`}
    >
      {label}
    </button>
  );

  return (
    <header className="flex flex-wrap items-center justify-between gap-x-9 gap-y-4 border-b border-line bg-surface px-5 py-4 md:justify-start md:px-10">
      <div className="relative flex shrink-0">
        <button
          type="button"
          onClick={() => onSelect('workspaces')}
          aria-label={t('portal.title')}
          className="focus-ring"
        >
          <BrandLogo className="h-8" />
        </button>
        <ProductVersion />
      </div>
      {/* Narrow screens: a line of its own, under the logo and the account. */}
      <nav className="order-last flex w-full flex-wrap md:order-none md:w-auto">
        {tabButton('workspaces', t('portal.tabWorkspaces'))}
        {remoteEnabled && tabButton('remote', t('remote.tab'))}
        {tabButton('volumes', t('volumes.tab'))}
      </nav>
      <div className="md:ml-auto">
        <UserMenu />
      </div>
    </header>
  );
}
