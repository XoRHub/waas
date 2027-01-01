import {
  createContext,
  Fragment,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { useTitleMorph } from '@/hooks/useMorph';
import { useToPortal } from '@/hooks/usePortalTabs';
import { publishHeight } from '@/lib/publishHeight';

/** Where the focus was when a panel gave way to the next one: an element
 * outside it, or the one of the next panel to take it. */
type Held = 'back' | 'title' | HTMLElement;

const Lock = createContext<{ locked: boolean; held: RefObject<Held | undefined> } | null>(null);

/**
 * For a page whose form holds its own FormPanel: shows it at once on what was
 * read before, `locked` until that is read again. The form then starts over on
 * what the server holds, without moving the focus or the scroll.
 */
export function FormLock({
  locked,
  blank,
  children,
}: {
  locked: boolean;
  /** The form shows nothing of what is read: it does not start over. */
  blank?: boolean;
  children: ReactNode;
}) {
  const held = useRef<Held>(undefined);
  return (
    <Lock value={{ locked, held }}>
      <Fragment key={String(locked && !blank)}>{children}</Fragment>
    </Lock>
  );
}

const refuse = (event: SyntheticEvent) => {
  event.preventDefault();
  event.stopPropagation();
};

/** The panel of a page of settings: the way back, the title, the fields, and
 * the buttons, always in sight. It is one form, or holds its own when it has
 * no `onSubmit`. */
export function FormPanel({
  back,
  onBack,
  icon,
  morph,
  avatar,
  title,
  subtitle,
  beside,
  footer,
  locked,
  children,
  ...form
}: {
  /** The name of where the link above the title leads. */
  back: string;
  onBack: () => void;
  icon?: ReactNode;
  /** The name of the icon while a card turns into it (useTitleMorph). */
  morph?: string;
  /** In place of the icon, as it comes: it brings its own shape. */
  avatar?: ReactNode;
  title: string;
  /** Under the title. */
  subtitle?: string;
  /** After the title, on its line. */
  beside?: ReactNode;
  /** Buttons, and what they answered. */
  footer?: ReactNode;
  /** What it shows was read before the page opened: nothing of it can be used
   * nor sent, only left. FormLock says it for the panels under it. */
  locked?: boolean;
  children: ReactNode;
} & Pick<ComponentProps<'form'>, 'onSubmit' | 'onInvalidCapture' | 'noValidate'>) {
  const { t } = useTranslation();
  const lock = use(Lock);
  const inert = locked ?? lock?.locked ?? false;
  const held = lock?.held;
  const panel = useRef<HTMLFormElement>(null);
  const backLink = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // A new page starts at its title, whatever the scroll of the one before. Not
  // one that takes the place of another in a FormLock: the focus stays.
  useEffect(() => {
    const at = held?.current ?? 'title';
    if (!held?.current) document.documentElement.scrollTop = 0;
    const target = at === 'back' ? backLink.current : at === 'title' ? heading.current : at;
    target?.focus({ preventScroll: true });
  }, [held]);
  // A layout effect: its cleanup comes before the focused element is removed.
  useLayoutEffect(() => {
    const [root, link] = [panel.current, backLink.current];
    return () => {
      if (!held) return;
      const at = document.activeElement;
      const outside = at instanceof HTMLElement && at !== document.body && !root?.contains(at);
      held.current = at === link ? 'back' : outside ? at : 'title';
    };
  }, [held]);

  const region = { inert, className: inert ? 'form-locked contents' : 'contents' };

  // Typed as a form: without onSubmit, the other props of one are absent too.
  const Panel = (form.onSubmit ? 'form' : 'div') as 'form';

  return (
    <Panel {...form} ref={panel} onSubmitCapture={inert ? refuse : undefined} className="panel">
      <div className="px-4 pt-6 sm:px-9 sm:pt-9">
        <button
          ref={backLink}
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
              <span
                style={{ viewTransitionName: morph }}
                className="flex size-11 shrink-0 items-center justify-center rounded-card bg-tint text-on-tint"
              >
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
          <div {...region}>{beside}</div>
        </div>
        {inert && (
          <p role="status" className="sr-only">
            {t('app.loading')}
          </p>
        )}
        <div {...region}>{children}</div>
      </div>
      <div {...region}>{footer && <FormFooter>{footer}</FormFooter>}</div>
    </Panel>
  );
}

const formFooterHeight = publishHeight('--form-footer-height');

/** The buttons of a form and what they answered, in sight right above the
 * footer of the page. `className`: the margins that take it to the panel's edges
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
      ref={formFooterHeight}
      className={`form-page-footer sticky bottom-(--footer-height) z-10 rounded-b-card bg-surface px-4 sm:px-9 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line py-3 max-sm:[&>[role=alert]]:w-full">
        {children}
      </div>
    </div>
  );
}

/** A page of settings of the portal: the panel, whose way back is the page's
 * tab. */
export function FormPage({
  tab,
  ...panel
}: {
  /** Absent: a page of the account, under no tab. */
  tab?: 'workspaces' | 'remote';
} & Omit<ComponentProps<typeof FormPanel>, 'back' | 'onBack' | 'morph'>) {
  const { t } = useTranslation();
  const toPortal = useToPortal();
  const morph = useTitleMorph(useLocation().pathname);

  return (
    <div className="mx-auto max-w-[1120px] px-3 py-6 sm:px-5 md:py-9">
      <FormPanel
        {...panel}
        morph={morph}
        back={
          tab === 'workspaces'
            ? t('portal.tabWorkspaces')
            : tab === 'remote'
              ? t('remote.tab')
              : t('profile.backToPortal')
        }
        onBack={() => toPortal(tab)}
      />
    </div>
  );
}

/** Removed while it holds the focus, as by a poll, Retry leaves it to the title
 * of its panel. The cleanup of a ref comes before the element is removed. */
const focusTitleAfter = (button: HTMLButtonElement | null) => () => {
  if (button && button === document.activeElement)
    button.closest('.panel')?.querySelector('h1')?.focus({ preventScroll: true });
};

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
          <button
            ref={focusTitleAfter}
            type="button"
            onClick={onRetry}
            className="btn-outline px-4 py-2"
          >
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
