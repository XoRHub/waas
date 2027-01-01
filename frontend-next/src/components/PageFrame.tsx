import type { ComponentProps, ReactNode } from 'react';
import { Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BrandLogo } from '@/components/BrandLogo';
import { PageBar } from '@/components/PageBar';
import { PortalHeader } from '@/components/PortalHeader';
import { ScrollMemory } from '@/components/ScrollMemory';
import { useBranding } from '@/hooks/useApi';
import { footerLinks, linkHref, visibleTo } from '@/lib/branding';
import { useAuthStore } from '@/stores/authStore';
import type { Branding, BrandingLink } from '@/types';

const useSignedIn = () => useAuthStore((s) => s.user !== null);

/** The admin's message as this visitor sees it: nothing without a text, or
 * when it is not for them. */
export function AnnouncementBanner({
  announcement,
  signedIn,
}: {
  announcement: Branding['announcement'];
  signedIn: boolean;
}) {
  if (!announcement?.text.trim() || !visibleTo(announcement.visibility, signedIn)) return null;
  return (
    <p
      className={`px-5 py-2 text-center text-[15px] font-semibold break-words ${
        announcement.level === 'warning' ? 'bg-wait-bg text-wait-fg' : 'bg-tint text-on-tint'
      }`}
    >
      {announcement.text}
    </p>
  );
}

/** The admin's message, above everything on the page. The live region is
 * there before the message: a screen reader only announces what comes into
 * one it already knows. Empty, it takes no room. */
function Announcement() {
  const announcement = useBranding().announcement;
  const signedIn = useSignedIn();
  return (
    <div role="status">
      <AnnouncementBanner announcement={announcement} signedIn={signedIn} />
    </div>
  );
}

/** The admin's links of one side; a link without an address is its label. */
function FooterLinks({ links, className }: { links: BrandingLink[]; className: string }) {
  const { t } = useTranslation();
  if (links.length === 0) return null;
  return (
    <div className={`flex flex-wrap justify-center gap-x-5 gap-y-1 ${className}`}>
      {links.map((link, i) => {
        const href = linkHref(link);
        return href ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-ring rounded-control font-semibold text-ink underline underline-offset-4"
          >
            {link.label} <span className="sr-only">{t('app.newTab')}</span>
          </a>
        ) : (
          <span key={i}>{link.label}</span>
        );
      })}
    </div>
  );
}

/** The XoRHub + WaaS mark, whatever the appearance an admin sets, then
 * their links: in the middle and on the right, under the mark on a phone. */
function Footer() {
  const { t } = useTranslation();
  const branding = useBranding();
  const signedIn = useSignedIn();
  return (
    <PageBar
      bar="footer"
      className="grid items-center justify-items-center gap-x-6 gap-y-1 border-t border-line px-6 py-2 text-sm text-muted sm:grid-cols-[1fr_auto_1fr] sm:justify-items-stretch"
    >
      <div className="flex items-center gap-2">
        <BrandLogo name="xorhub-waas" className="h-7" />
        {t('app.byXorhub')}
      </div>
      <FooterLinks links={footerLinks(branding, signedIn, 'center')} className="sm:col-start-2" />
      <FooterLinks
        links={footerLinks(branding, signedIn, 'right')}
        className="sm:col-start-3 sm:justify-end"
      />
    </PageBar>
  );
}

/** The wallpaper, the page (which grows with flex-1) and the footer after it. */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <div className="app-background flex min-h-screen flex-col">
      {children}
      <Footer />
    </div>
  );
}

/** Every page but the sessions. */
export function PageFrame() {
  return (
    <PageShell>
      <Announcement />
      <Outlet />
    </PageShell>
  );
}

/** What the layouts of the portal and of the administration put in it: the
 * header, then the page, found scrolled as it was left. */
export function HeaderFrame({
  children,
  ...header
}: { children: ReactNode } & ComponentProps<typeof PortalHeader>) {
  return (
    <div className="flex flex-1 flex-col">
      <ScrollMemory />
      <PortalHeader {...header} />
      {children}
    </div>
  );
}
