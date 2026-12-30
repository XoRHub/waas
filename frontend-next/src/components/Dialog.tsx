import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { useEscape } from '@/hooks/useEscape';
import { useDialogStore } from '@/stores/dialogStore';

/**
 * Modal shell shared by every dialog: Escape closes it (global behavior),
 * the body scrolls on overflow while the title and the footer (cancel/
 * save buttons) stay pinned — action buttons can never be pushed out of
 * view by a long form.
 */
export function Dialog({
  title,
  onClose,
  onSubmit,
  footer,
  children,
  maxWidth = 'max-w-md',
  tall,
  danger,
}: {
  title: ReactNode;
  onClose: () => void;
  /** When set, the dialog is a <form> and the footer's submit button works. */
  onSubmit?: (event: FormEvent) => void;
  footer: ReactNode;
  children: ReactNode;
  maxWidth?: string;
  /** Fixed height, for sectioned dialogs (TabbedPanels sidebar): the
   *  frame no longer jumps between sections and the navigation bleeds
   *  to the edges, down to the footer (anything else keeps a bottom
   *  padding off the footer border). */
  tall?: boolean;
  /** Red: the action destroys data for good. */
  danger?: boolean;
}) {
  useEscape(true, onClose);
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    useDialogStore.setState((s) => ({ open: [...s.open, dialog] }));
    return () => {
      // Before React removes the node, so the focus goes back to the opener.
      dialog.close();
      useDialogStore.setState((s) => ({ open: s.open.filter((d) => d !== dialog) }));
    };
  }, []);

  const frameClass = `panel flex max-h-[90vh] ${tall ? 'h-[80vh] ' : ''}w-full ${maxWidth} flex-col ${
    danger ? 'ring-3 ring-danger' : ''
  }`;
  const body = (
    <>
      <h2
        id={titleId}
        className={`px-6 pb-2 pt-6 text-lg font-semibold ${danger ? 'text-danger' : 'text-ink'}`}
      >
        {danger && <Icon name="alert" className="mr-2 inline size-6 align-text-bottom" />}
        {title}
      </h2>
      <div
        className={
          tall
            ? 'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-3 [&_[data-sidenav]]:-mx-6 [&_[data-sidenav]]:-mb-3'
            : 'min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-3'
        }
      >
        {children}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-4">
        {footer}
      </div>
    </>
  );

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape belongs to the useEscape stack: the native request is refused,
      // and a browser that closes anyway is followed, not contradicted.
      onCancel={(e) => e.preventDefault()}
      onClose={(e) => {
        if (e.target === e.currentTarget && !e.currentTarget.open) onClose();
      }}
      className="fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center bg-black/40 p-4 text-inherit backdrop:bg-transparent"
    >
      {onSubmit ? (
        <form onSubmit={onSubmit} className={frameClass}>
          {body}
        </form>
      ) : (
        <div className={frameClass}>{body}</div>
      )}
    </dialog>
  );
}
