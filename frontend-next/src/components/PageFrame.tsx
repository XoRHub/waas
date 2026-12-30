import { Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';

export function Footer() {
  const { t } = useTranslation();
  return (
    <footer className="flex items-center justify-center gap-2 border-t border-line bg-surface px-6 py-2 text-sm text-muted sm:justify-start">
      <BrandLogo name="xorhub-waas" className="h-7" />
      {t('app.byXorhub')}
    </footer>
  );
}

/** Every page but the sessions: the wallpaper, the page (which grows with
 * flex-1) and the footer after it, at the bottom of the screen at least. */
export function PageFrame() {
  return (
    <div className="app-background flex min-h-screen flex-col">
      <Outlet />
      <Footer />
    </div>
  );
}
