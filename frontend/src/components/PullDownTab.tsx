import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { WarningList } from '@/components/WarningList';

// How long the panel stays down by itself when warnings arrive.
const PEEK_MS = 8_000;

// A press on the tab must not take the keyboard from the remote desktop.
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** The pull-down hanging from a desktop's top edge: the page's actions and
 *  the connect warnings. Hidden until its handle is hovered or pressed, or
 *  it holds the keyboard focus; new warnings bring it down for a moment. */
export function PullDownTab({
  actions,
  warnings,
  onDismiss,
}: {
  actions?: ReactNode;
  warnings: string[];
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const warned = warnings.length > 0;
  const [retracted, setRetracted] = useState<string[]>();
  const peek = warned && retracted !== warnings;
  // Touch has no hover: the handle pins the panel down, and lets it go.
  const [open, setOpen] = useState(false);
  const down = open || peek;
  useEffect(() => {
    const timer = setTimeout(() => setRetracted(warnings), PEEK_MS);
    return () => clearTimeout(timer);
  }, [warnings]);

  if (!actions && !warned) return null;
  return (
    // pointer-events-none on the wrapper: it covers the whole pane and would
    // swallow clicks meant for the remote desktop (e.g. the XFCE
    // Applications menu, top-left). Only the handle and the panel take
    // them. h-full bounds the panel to its pane; overflow-hidden keeps it,
    // retracted, out of the pane above in a split view (pb-4: room for the
    // shadow).
    <div className="group pointer-events-none absolute inset-x-0 top-0 z-20 flex h-full justify-center overflow-hidden pb-4">
      {/* Over the panel's top padding, so it can close it too. */}
      <button
        type="button"
        aria-label={t('connect.panelToggle')}
        aria-expanded={down}
        onMouseDown={keepFocus}
        onClick={() => {
          setOpen(!down);
          setRetracted(warnings);
        }}
        className="pointer-events-auto absolute top-0 z-10 flex h-2 w-40 justify-center rounded-b-md bg-white/20 pointer-coarse:h-5"
      >
        {warned && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />}
      </button>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- not an interaction: keeps focus where it is */}
      <div
        onMouseDown={keepFocus}
        className={`pointer-events-auto flex max-h-full w-max max-w-[90%] flex-col items-center gap-2 self-start rounded-b-lg bg-slate-900/90 px-4 py-2 text-sm text-white shadow-lg backdrop-blur transition-transform duration-200 group-focus-within:translate-y-0 group-hover:translate-y-0 pointer-coarse:pt-6 ${down ? 'translate-y-0' : '-translate-y-full'}`}
      >
        {/* Actions first: at the top edge, however long the list. */}
        {actions}
        {warned && (
          <div className="dark min-h-0 overflow-y-auto">
            <WarningList title={t('connect.warnings')} warnings={warnings} onClose={onDismiss} />
          </div>
        )}
      </div>
    </div>
  );
}
