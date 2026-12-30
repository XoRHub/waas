import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDialogStore } from '@/stores/dialogStore';
import { useErrorToastStore } from '@/stores/errorToastStore';

/** Shows the failure held by the error toast store until dismissed or
 * replaced by the next one. Mounted once, above every page. */
export function ErrorToast() {
  const { t } = useTranslation();
  const toast = useErrorToastStore((s) => s.toast);
  const dismiss = useErrorToastStore((s) => s.dismiss);
  const dialog = useDialogStore((s) => s.open.at(-1));
  if (!toast) return null;
  return createPortal(
    // Top right, below the page header: the bottom and the top centre of a
    // session belong to the idle warning and the connect warnings. Keyed so a
    // new failure is a new alert, announced again.
    <div
      key={toast.id}
      role="alert"
      className="fixed right-4 top-20 z-50 flex max-w-[calc(100vw-2rem)] items-start gap-3 rounded-md bg-danger px-4 py-3 text-sm text-surface shadow-lg sm:max-w-md"
    >
      <span className="min-w-0 break-words">{toast.message}</span>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('app.close')}
        className="-my-1 rounded px-1 text-lg leading-none hover:bg-surface/20"
      >
        ×
      </button>
    </div>,
    dialog ?? document.body,
  );
}
