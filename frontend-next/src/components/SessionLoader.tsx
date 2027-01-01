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
  /** The small screen is the landing surface of the card screen's morph:
   *  one per page (see index.css, workspace-open). */
  morph?: boolean;
  /** Opened from its card: the text waits for the morph, and a desktop that is
   *  already there for the end of the hold. */
  held?: boolean;
  /** When the wait began, if earlier than this loader. */
  since?: number;
  onBack?: () => void;
  /** The way out of a stopped session. */
  action?: { label: string; onClick: () => void };
}

/**
 * The small framed screen a desktop comes out of. `busy`: a line runs
 * around it; `off` and `error`: the cause and what to do instead; `done`:
 * the desktop grows over it, the line and the name fade, and the announcement
 * stays. It fills its parent, which must be positioned.
 */
export function SessionLoader({
  phase,
  text,
  detail,
  name,
  logo,
  morph,
  held,
  since,
  onBack,
  action,
}: SessionLoaderLook & {
  phase: 'busy' | 'off' | 'error' | 'done';
  /** The step, or the cause. */
  text: string;
  detail?: string | null;
}) {
  const { t } = useTranslation();
  const busy = phase === 'busy';
  const done = phase === 'done';
  const fade = `transition-opacity duration-120 motion-reduce:transition-none ${done ? 'opacity-0' : ''}`;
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
    <div className={`app-background absolute inset-0 ${done ? '' : 'z-10'}`}>
      <div className="session-loader h-full overflow-y-auto bg-canvas/50 text-ink">
        <div
          // The page has the name once the desktop is there.
          className={`session-frame relative row-start-2 flex items-center justify-center rounded-card bg-surface text-ink ${
            morph && !done ? '[view-transition-name:workspace-open]' : ''
          }`}
        >
          <svg aria-hidden="true" className={`session-ring ${fade}`}>
            <rect className={phase === 'error' ? 'stroke-error' : 'stroke-ink/16'} />
            {(busy || done) && (
              <rect
                className={`session-line stroke-primary ${done ? '[animation-play-state:paused]' : ''}`}
                pathLength="100"
              />
            )}
          </svg>
          {phase === 'error' ? (
            <Icon name="alert" className="size-15 text-danger" />
          ) : (
            <div className={phase === 'off' ? 'opacity-50 grayscale' : ''}>
              {logo ?? <Icon name="screen" className="size-15" />}
            </div>
          )}
        </div>
        {/* pb-16: room for the split view's own Retry, over the pane. */}
        <div
          className={`row-start-3 flex flex-col items-center gap-0.5 px-4 pt-6 text-center ${
            busy || action ? 'pb-4' : 'pb-16'
          } ${held ? 'session-text' : ''}`}
        >
          {name && (
            <h1 aria-hidden={done} className={`max-w-full truncate text-xl font-bold ${fade}`}>
              {name}
            </h1>
          )}
          {/* Always mounted: a live region announces changes of its content. */}
          <div role="status" className={done ? 'sr-only' : 'max-w-md'}>
            <p>{text}</p>
            {!done && detail && <p className="mt-1 text-sm break-words">{detail}</p>}
            {busy && slow && <p className="mt-1 text-sm">{t('connect.slow')}</p>}
          </div>
          {busy && slow && <div className="mt-3">{buttons}</div>}
          {!busy && !done && (onBack || action) && (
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
