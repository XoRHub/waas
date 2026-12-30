import { useTranslation } from 'react-i18next';

export function CancelButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-line-strong px-4 py-2 text-sm text-ink"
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
      {error && <p className="mr-auto text-sm text-danger">{error}</p>}
      <CancelButton onClick={onCancel} />
      <button
        type={onAction ? 'button' : 'submit'}
        form={form}
        onClick={onAction}
        disabled={disabled}
        className={`rounded-md px-4 py-2 text-sm font-medium ${
          danger
            ? 'bg-danger text-surface hover:bg-danger/90 disabled:opacity-40'
            : 'bg-primary text-on-primary hover:bg-primary/90 disabled:opacity-50'
        }`}
      >
        {label}
      </button>
    </>
  );
}
