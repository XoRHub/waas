import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/Avatar';
import { UPLOADED } from '@/components/BrandLogo';
import { AnnouncementBanner } from '@/components/PageFrame';
import { urlAccepted } from '@/lib/appearance';
import {
  brandingImage,
  brandingLogoHeight,
  brandingLogos,
  brandingVars,
  DEFAULT_BRANDING,
  footerLinks,
  linkHref,
  WALLPAPER,
  WALLPAPER_POSITION,
  WALLPAPER_SIZE,
} from '@/lib/branding';
import { LoginVisual } from '@/pages/LoginPage';
import { useAuthStore } from '@/stores/authStore';
import type { Branding } from '@/types';

// The size of the screen drawn, scaled down to the room there is.
const WIDTH = 960;
const HEIGHT = 600;

export type PreviewView = 'login' | 'portal';

/**
 * A drawing of the sign-in page or of the portal in an appearance that is
 * not saved yet, in the theme asked for whatever the page's. A drawing, not
 * the pages themselves: those follow the width of the window and the theme
 * of the document, which a picture of them cannot have. It is built on the
 * same variables and reads the appearance through the same functions, and
 * uses no `dark:` variant: .theme-scope gives it its theme.
 */
export function AppearancePreview({
  branding,
  view,
  dark,
}: {
  branding: Branding;
  view: PreviewView;
  dark: boolean;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.45);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    // At once, then on each change of the room: an observer only reports
    // with the next frame painted.
    if (element.clientWidth) setScale(element.clientWidth / WIDTH);
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const theme = dark ? 'dark' : 'light';
  const vars = brandingVars(branding, dark);
  const uploaded = brandingLogos(branding)[theme];
  const height = brandingLogoHeight(branding);
  const logo = (className: string) => (
    <img
      src={uploaded ?? `/logos/waas-${theme}.svg`}
      alt=""
      style={height ? { height } : undefined}
      className={`${className} ${uploaded ? UPLOADED : ''}`}
    />
  );
  const favicon = brandingImage(branding, 'favicon');
  const signedIn = view === 'portal';
  const { layout } = branding.login;

  return (
    <div
      role="img"
      aria-label={t('admin.appearancePage.previewLabel')}
      className="overflow-hidden rounded-card border border-line-strong"
    >
      {/* The browser's tab. */}
      <div className="bg-line px-2 pt-1.5">
        <span className="inline-flex max-w-56 min-w-28 items-center gap-2 rounded-t-control bg-surface px-2.5 py-1 text-[13px] text-ink">
          {favicon && <img src={favicon} alt="" className="size-4 object-contain" />}
          <span className="truncate">
            {branding.productName.trim() || DEFAULT_BRANDING.productName}
          </span>
        </span>
      </div>
      <div ref={frame} style={{ height: HEIGHT * scale }} className="overflow-hidden">
        <div
          inert
          className={`theme-scope flex origin-top-left flex-col bg-canvas text-ink ${
            dark ? 'dark' : ''
          }`}
          style={
            {
              ...vars,
              width: WIDTH,
              height: HEIGHT,
              transform: `scale(${scale})`,
              // As .app-background paints it, in the theme of the drawing.
              backgroundImage: vars[WALLPAPER] ?? `url("/images/wallpaper-${theme}.svg")`,
              backgroundSize: vars[WALLPAPER_SIZE] ?? 'cover',
              backgroundPosition: vars[WALLPAPER_POSITION] ?? 'center',
            } as CSSProperties
          }
        >
          <AnnouncementBanner announcement={branding.announcement} signedIn={signedIn} />
          {view === 'login' ? (
            <div
              className={`relative flex flex-1 items-center overflow-hidden px-14 ${
                layout === 'centered' ? 'justify-center' : layout === 'left' ? 'justify-end' : ''
              }`}
            >
              <LoginVisual login={branding.login} image={brandingImage(branding, 'login-visual')} />
              <div className="panel relative w-[430px] space-y-6 p-9">
                {logo('h-9')}
                <div className="space-y-2">
                  <p className="text-3xl font-bold break-words">
                    {branding.login.title.trim() || t('login.title')}
                  </p>
                  <p className="break-words text-muted">
                    {branding.login.subtitle.trim() || t('login.description')}
                  </p>
                </div>
                <span className="btn-primary block px-4 py-2.5 text-center text-base">
                  {t('login.submit')}
                </span>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-9 border-b border-line bg-surface px-10 py-4">
                {logo('h-8')}
                <div className="flex">
                  {[t('portal.tabWorkspaces'), t('remote.tab'), t('volumes.tab')].map((tab, i) => (
                    <span
                      key={tab}
                      className={`border-b-3 px-3 py-2.5 text-menu ${
                        i === 0 ? 'border-primary font-bold' : 'border-transparent'
                      }`}
                    >
                      {tab}
                    </span>
                  ))}
                </div>
                <span className="ml-auto">{user && <Avatar user={user} />}</span>
              </div>
              <div className="flex-1 overflow-hidden px-10 py-8">
                <div className="wallpaper-text mb-6 flex items-center justify-between gap-4">
                  <p className="text-3xl font-bold">{t('portal.title')}</p>
                  <span className="btn-outline py-2 text-action">+ {t('portal.newWorkspace')}</span>
                </div>
                {/* Cards without a workspace: their colors and corners only. */}
                <div className="grid grid-cols-3 gap-5">
                  {[0, 1, 2].map((card) => (
                    <div key={card} className="panel overflow-hidden">
                      <div className="h-28 bg-[var(--waas-stage-ok)]" />
                      <div className="space-y-3 p-4">
                        <div className="h-3 w-2/3 rounded-chip bg-line-strong" />
                        <div className="h-2.5 rounded-chip bg-line" />
                        <span className="chip bg-ok-bg text-state text-ok-fg">
                          {t('portal.phase.Running')}
                        </span>
                        <span className="btn-outline block py-2 text-center text-action">
                          {t('portal.open')}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-6 border-t border-line bg-surface px-6 py-2 text-sm text-muted">
            <div className="flex items-center gap-2">
              <img src={`/logos/xorhub-waas-${theme}.svg`} alt="" className="h-7" />
              {t('app.byXorhub')}
            </div>
            {(['center', 'right'] as const).map((position) => (
              <div
                key={position}
                className={`flex flex-wrap gap-x-5 ${position === 'right' ? 'justify-end' : ''}`}
              >
                {footerLinks(branding, signedIn, position).map((link, i) => (
                  <span
                    key={i}
                    // A link once saved: what the form refuses shows as its label.
                    className={
                      linkHref(link) && urlAccepted(link.url)
                        ? 'font-semibold text-ink underline underline-offset-4'
                        : ''
                    }
                  >
                    {link.label}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
