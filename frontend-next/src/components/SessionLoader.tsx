import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';

// From when on a wait offers the way back.
const SLOW_MS = 10_000;

/** What a page adds to the loader of its desktop. */
export interface SessionLoaderLook {
  /** What is being opened: its name, its drawing on the small screen. */
  name?: string;
  logo?: ReactNode;
  /** The small screen is the landing surface of the portal card's morph:
   *  one per page (see useMorph). */
  morph?: string;
  /** When the wait began, if earlier than this loader. */
  since?: number;
  onBack?: () => void;
  /** The way out of a stopped session. */
  action?: { label: string; onClick: () => void };
}

/**
 * The small framed screen a desktop comes out of. `busy`: a line runs
 * around it; `off` and `error`: the cause and what to do instead; `done`:
 * the desktop fades in over it, grows, then covers it. It fills its parent,
 * which must be positioned.
 */
export function SessionLoader({
  phase,
  text,
  detail,
  name,
  logo,
  morph,
  since,
  onBack,
  action,
  keepFocus,
}: SessionLoaderLook & {
  phase: 'busy' | 'off' | 'error' | 'done';
  /** The step, or the cause. */
  text: string;
  detail?: string | null;
  /** The desktop behind is connected: a press must not take the keyboard from it. */
  keepFocus?: boolean;
}) {
  const { t } = useTranslation();
  const busy = phase === 'busy';
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const waited = since ? Date.now() - since : 0;
    const timer = setTimeout(() => setSlow(true), SLOW_MS - waited);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [busy, since]);
  // The desktop that held the keyboard is gone, or swallows Tab. Another pane
  // of the split view that holds it keeps it.
  const focusOnMount = useCallback((node: HTMLDivElement | null) => {
    const held = document.activeElement;
    const pane = node?.closest('.app-background')?.parentElement;
    if (!held || held === document.body || pane?.contains(held)) node?.focus();
  }, []);

  const buttons = (
    <>
      {onBack && (
        <button type="button" onClick={onBack} className="btn-outline px-4 py-2">
          {t('connect.back')}
        </button>
      )}
      {!busy && action && (
        <button type="button" onClick={action.onClick} className="btn-primary px-4 py-2">
          {action.label}
        </button>
      )}
    </>
  );

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- not an interaction: a connected desktop behind has the keyboard already
    <div
      onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
      className={`app-background absolute inset-0 ${phase === 'done' ? '' : 'z-10'}`}
    >
      <div className="session-loader h-full overflow-y-auto bg-canvas/50 text-ink">
        {/* Still there once done: the desktop fades in over it. */}
        <div
          aria-hidden={phase === 'done'}
          style={{ viewTransitionName: phase === 'done' ? undefined : morph }}
          className="session-frame relative row-start-2 flex items-center justify-center rounded-menu bg-glass text-frame shadow-card"
        >
          {phase !== 'done' && (
            <svg aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
              <rect
                className={`fill-none stroke-3 ${phase === 'error' ? 'stroke-error' : 'stroke-ink/15'}`}
                width="100%"
                height="100%"
                rx="12"
              />
              {busy && (
                <rect
                  className="session-line fill-none stroke-primary stroke-3"
                  width="100%"
                  height="100%"
                  rx="12"
                  pathLength="100"
                />
              )}
            </svg>
          )}
          {phase === 'error' ? (
            <Icon name="alert" className="size-12 text-alert" />
          ) : (
            <div className={phase === 'off' ? 'opacity-50 grayscale' : ''}>
              {logo ?? <Icon name="screen" className="size-12" />}
            </div>
          )}
        </div>
        {/* pb-16: room for the split view's own Retry, over the pane. */}
        <div
          className={`row-start-3 flex flex-col items-center gap-1 px-4 pt-5 text-center ${
            busy || action ? 'pb-4' : 'pb-16'
          }`}
        >
          {phase !== 'done' && name && (
            <h1 className="max-w-full truncate text-xl font-bold">{name}</h1>
          )}
          {/* Always mounted: a live region announces changes of its content. */}
          <div role="status" className={phase === 'done' ? 'sr-only' : 'max-w-md'}>
            <p>{text}</p>
            {phase !== 'done' && detail && <p className="mt-1 text-sm break-words">{detail}</p>}
            {busy && slow && <p className="mt-1 text-sm">{t('connect.slow')}</p>}
          </div>
          {busy && slow && <div className="mt-3">{buttons}</div>}
          {!busy && phase !== 'done' && (onBack || action) && (
            <div
              ref={focusOnMount}
              role="group"
              aria-label={text}
              tabIndex={-1}
              className="mt-3 flex flex-wrap justify-center gap-2 outline-none"
            >
              {buttons}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
