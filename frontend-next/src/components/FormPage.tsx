import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { PortalHeader, type PortalTab } from '@/components/PortalHeader';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';

/** A page of settings: the portal header, the way back to its tab, the title,
 * the fields, and the buttons, always in sight. It is one form, or holds its
 * own when it has no `onSubmit`. */
export function FormPage({
  tab,
  icon,
  title,
  beside,
  footer,
  children,
  ...form
}: {
  /** Absent: a page of the account, under no tab. */
  tab?: 'workspaces' | 'remote';
  icon?: ReactNode;
  title: string;
  /** After the title, on its line. */
  beside?: ReactNode;
  /** Buttons, and what they answered. */
  footer?: ReactNode;
  children: ReactNode;
} & Pick<ComponentProps<'form'>, 'onSubmit' | 'onInvalidCapture' | 'noValidate'>) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled(tab);
  // A new page starts at its title, whatever the scroll of the one before.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, []);

  // Typed as a form: without onSubmit, the other props of one are absent too.
  const Panel = (form.onSubmit ? 'form' : 'div') as 'form';

  return (
    <div className="flex-1">
      <PortalHeader
        active={tab}
        remoteEnabled={remoteEnabled}
        onSelect={(tab: PortalTab) => navigate('/', { state: { tab } })}
      />
      <main className="mx-auto max-w-[1120px] px-3 py-6 sm:px-5 md:py-9">
        <Panel {...form} className="panel">
          <div className="px-4 pt-6 sm:px-9 sm:pt-9">
            <button
              type="button"
              onClick={() => toPortal(tab)}
              className="focus-ring flex items-center gap-1.5 rounded-control text-sm text-ink underline underline-offset-4"
            >
              <Icon name="chevron" className="size-5 rotate-90" />
              {!tab && t('profile.backToPortal')}
              {tab === 'workspaces' && t('portal.tabWorkspaces')}
              {tab === 'remote' && t('remote.tab')}
            </button>
            <div className="mt-2 mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
              <div className="flex max-w-full items-center gap-4">
                {icon && (
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-control bg-tint">
                    {icon}
                  </span>
                )}
                <h1
                  ref={heading}
                  tabIndex={-1}
                  className="min-w-0 text-[26px] leading-tight font-bold break-words text-ink outline-none"
                >
                  {title}
                </h1>
              </div>
              {beside}
            </div>
            {children}
          </div>
          {footer && (
            <div className="form-page-footer sticky bottom-0 z-10 rounded-b-card bg-surface px-4 sm:px-9">
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line py-3 max-sm:[&>[role=alert]]:w-full">
                {footer}
              </div>
            </div>
          )}
        </Panel>
      </main>
    </div>
  );
}

/** The page of an item while it is not there: loading, not loaded, or gone. */
export function FormPageStatus({
  pending,
  error,
  notFound,
  onRetry,
  ...page
}: {
  tab: 'workspaces' | 'remote';
  title: string;
  pending: boolean;
  /** Why the item could not be loaded. */
  error?: string | false;
  notFound: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <FormPage {...page}>
      <div className="space-y-3 pb-9 text-sm">
        {error ? (
          <>
            <p role="alert" className="text-danger">
              {error}
            </p>
            <button type="button" onClick={onRetry} className="btn-outline px-4 py-2">
              {t('app.retry')}
            </button>
          </>
        ) : (
          <p role="status" className="text-muted">
            {pending ? t('app.loading') : notFound}
          </p>
        )}
      </div>
    </FormPage>
  );
}
