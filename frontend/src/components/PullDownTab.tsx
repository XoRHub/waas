import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { WarningList } from '@/components/WarningList';

// How long the panel stays down by itself when warnings arrive.
const PEEK_MS = 8_000;

/** The pull-down hanging from a desktop's top edge: the page's actions and
 *  the connect warnings. Hidden until its handle is hovered or it holds
 *  the keyboard focus; new warnings bring it down for a moment. */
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
  useEffect(() => {
    const timer = setTimeout(() => setRetracted(warnings), PEEK_MS);
    return () => clearTimeout(timer);
  }, [warnings]);

  if (!actions && !warned) return null;
  return (
    // pointer-events-none on the wrapper: it spans the full width and the
    // panel's translateY(-100%) does not shrink its hit-box, which would
    // swallow clicks meant for the remote desktop (e.g. the XFCE
    // Applications menu, top-left). Only the handle and the panel take
    // them. overflow-hidden keeps the retracted panel out of the pane
    // above in a split view (pb-4: room for the shadow).
    <div className="group pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center overflow-hidden pb-4">
      <div
        className={`pointer-events-auto absolute top-0 flex h-2 w-40 justify-center rounded-b-md bg-white/20 transition group-focus-within:opacity-0 group-hover:opacity-0 ${peek ? 'opacity-0' : ''}`}
      >
        {warned && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />}
      </div>
      <div
        className={`pointer-events-auto flex w-max max-w-[90%] flex-col items-center gap-2 self-start rounded-b-lg bg-slate-900/90 px-4 py-2 text-sm text-white shadow-lg backdrop-blur transition-transform duration-200 group-focus-within:translate-y-0 group-hover:translate-y-0 ${peek ? 'translate-y-0' : '-translate-y-full'}`}
      >
        {/* Actions first: at the top edge, however long the list. */}
        {actions}
        {warned && (
          <div className="dark max-h-[40vh] overflow-y-auto">
            <WarningList title={t('connect.warnings')} warnings={warnings} onClose={onDismiss} />
          </div>
        )}
      </div>
    </div>
  );
}
