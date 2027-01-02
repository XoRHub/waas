import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDialogStore } from '@/stores/dialogStore';
import { useToastStore } from '@/stores/toastStore';

/** How long a success stays at least: the prototype's. */
export const SUCCESS_MS = 2600;
/** A longer message carries an instruction: time to read it. */
export const successMs = (message: string) => Math.max(SUCCESS_MS, message.length * 80);

// Top right, below the page header, which wraps on a phone: the bottom and the
// top centre of a session belong to the idle warning and the connect warnings.
const PLACE =
  'fixed right-4 top-[max(5rem,var(--header-height,0px)+0.5rem)] z-50 max-w-[calc(100vw-2rem)] sm:max-w-md';
// `toast`: above a page that slides (index.css).
const BOX = 'toast rounded-control px-4 py-3 text-sm shadow-lg';

/**
 * Shows the message held by the toast store. A failure stays until dismissed
 * or replaced by the next one; a success leaves on its own, is read out
 * politely, and takes neither the focus nor a click from what it covers (a
 * running desktop). Mounted once, above every page.
 */
export function Toast() {
  const { t } = useTranslation();
  const toast = useToastStore((s) => s.toast);
  const dismiss = useToastStore((s) => s.dismiss);
  const dialog = useDialogStore((s) => s.open.at(-1));

  useEffect(() => {
    if (toast?.tone !== 'success') return;
    const timer = setTimeout(dismiss, successMs(toast.message));
    return () => clearTimeout(timer);
  }, [toast, dismiss]);

  // A live region reads out what is put in it, not itself: each is there
  // before its text. The body's stays while a dialog opens and closes, so the
  // success that closes one is put in it afterwards, and read.
  const status = (here: boolean) => (
    <div role="status" className={`${PLACE} pointer-events-none`}>
      {here && toast?.tone === 'success' && (
        <p key={toast.id} className={`${BOX} bg-ink font-semibold break-words text-surface`}>
          {toast.message}
        </p>
      )}
    </div>
  );

  return (
    <>
      {createPortal(status(!dialog), document.body)}
      {dialog && createPortal(status(true), dialog)}
      {toast?.tone === 'error' &&
        createPortal(
          // Keyed so a new failure is a new alert, announced again.
          <div
            key={toast.id}
            role="alert"
            className={`${PLACE} ${BOX} flex items-start gap-3 bg-danger text-surface`}
          >
            <span className="min-w-0 break-words">{toast.message}</span>
            <button
              type="button"
              onClick={dismiss}
              aria-label={t('app.close')}
              className="focus-ring focus-visible:outline-current -my-1 rounded-chip px-1 text-lg leading-none hover:bg-surface/20"
            >
              ×
            </button>
          </div>,
          dialog ?? document.body,
        )}
    </>
  );
}
