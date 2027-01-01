import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { PortalHeader, type PortalTab } from '@/components/PortalHeader';
import { useRemoteEnabled, useToPortal } from '@/hooks/usePortalTabs';

/** The panel of a page of settings: the way back, the title, the fields, and
 * the buttons, always in sight. It is one form, or holds its own when it has
 * no `onSubmit`. */
export function FormPanel({
  back,
  onBack,
  icon,
  avatar,
  title,
  subtitle,
  beside,
  footer,
  children,
  ...form
}: {
  /** The name of where the link above the title leads. */
  back: string;
  onBack: () => void;
  icon?: ReactNode;
  /** In place of the icon, as it comes: it brings its own shape. */
  avatar?: ReactNode;
  title: string;
  /** Under the title. */
  subtitle?: string;
  /** After the title, on its line. */
  beside?: ReactNode;
  /** Buttons, and what they answered. */
  footer?: ReactNode;
  children: ReactNode;
} & Pick<ComponentProps<'form'>, 'onSubmit' | 'onInvalidCapture' | 'noValidate'>) {
  // A new page starts at its title, whatever the scroll of the one before.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, []);

  // Typed as a form: without onSubmit, the other props of one are absent too.
  const Panel = (form.onSubmit ? 'form' : 'div') as 'form';

  return (
    <Panel {...form} className="panel">
      <div className="px-4 pt-6 sm:px-9 sm:pt-9">
        <button
          type="button"
          onClick={onBack}
          className="focus-ring flex items-center gap-1.5 self-start rounded-control text-sm text-ink underline underline-offset-4"
        >
          <Icon name="chevron" className="size-5 rotate-90" />
          {back}
        </button>
        <div className="mt-2 mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex max-w-full items-center gap-4">
            {icon && (
              <span className="flex size-11 shrink-0 items-center justify-center rounded-control bg-tint">
                {icon}
              </span>
            )}
            {avatar}
            <div className="min-w-0">
              <h1
                ref={heading}
                tabIndex={-1}
                className="text-[26px] leading-tight font-bold break-words text-ink outline-none"
              >
                {title}
              </h1>
              {subtitle && <p className="text-sm break-all text-muted">{subtitle}</p>}
            </div>
          </div>
          {beside}
        </div>
        {children}
      </div>
      {footer && <FormFooter>{footer}</FormFooter>}
    </Panel>
  );
}

/** The buttons of a form and what they answered, in sight at the bottom of
 * the window. `className`: the margins that take it to the panel's edges
 * where it stands inside the panel's padding. */
export function FormFooter({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`form-page-footer sticky bottom-0 z-10 rounded-b-card bg-surface px-4 sm:px-9 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line py-3 max-sm:[&>[role=alert]]:w-full">
        {children}
      </div>
    </div>
  );
}

/** A page of settings of the portal: its header, then the panel, whose way
 * back is the page's tab. */
export function FormPage({
  tab,
  ...panel
}: {
  /** Absent: a page of the account, under no tab. */
  tab?: 'workspaces' | 'remote';
} & Omit<ComponentProps<typeof FormPanel>, 'back' | 'onBack'>) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toPortal = useToPortal();
  const remoteEnabled = useRemoteEnabled(tab);

  return (
    <div className="flex-1">
      <PortalHeader
        active={tab}
        remoteEnabled={remoteEnabled}
        onSelect={(tab: PortalTab) => navigate('/', { state: { tab } })}
      />
      <main className="mx-auto max-w-[1120px] px-3 py-6 sm:px-5 md:py-9">
        <FormPanel
          {...panel}
          back={
            tab === 'workspaces'
              ? t('portal.tabWorkspaces')
              : tab === 'remote'
                ? t('remote.tab')
                : t('profile.backToPortal')
          }
          onBack={() => toPortal(tab)}
        />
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
  return (
    <FormPage {...page}>
      <FormStatus pending={pending} error={error} notFound={notFound} onRetry={onRetry} />
    </FormPage>
  );
}

/** What stands in for the fields of an item that is not there. */
export function FormStatus({
  pending,
  error,
  notFound,
  onRetry,
}: {
  pending: boolean;
  error?: string | false;
  notFound: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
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
  );
}
