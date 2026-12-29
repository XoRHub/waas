import { useTranslation } from 'react-i18next';

export function CancelButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
    >
      {label ?? t('app.cancel')}
    </button>
  );
}

/** The usual Dialog footer: failure message, Cancel, action. */
export function DialogActions({
  error,
  onCancel,
  label,
  onAction,
  form,
  disabled,
  danger,
}: {
  error?: string | null;
  onCancel: () => void;
  label: string;
  /** Absent: the button submits the dialog's form. */
  onAction?: () => void;
  /** Id of a form living outside the footer, for the button to submit. */
  form?: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <>
      {error && <p className="mr-auto text-sm text-red-600">{error}</p>}
      <CancelButton onClick={onCancel} />
      <button
        type={onAction ? 'button' : 'submit'}
        form={form}
        onClick={onAction}
        disabled={disabled}
        className={`rounded-md px-4 py-2 text-sm font-medium text-white ${
          danger
            ? 'bg-red-600 hover:bg-red-700 disabled:opacity-40'
            : 'bg-blue-600 hover:bg-blue-700 disabled:opacity-50'
        }`}
      >
        {label}
      </button>
    </>
  );
}
