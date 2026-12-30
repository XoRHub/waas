import { useTranslation } from 'react-i18next';

export function CancelButton({
  onClick,
  label,
  outline,
}: {
  onClick: () => void;
  label?: string;
  /** For a button standing alone, which would otherwise read as plain text. */
  outline?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-4 py-2 ${outline ? 'btn-outline' : 'btn text-ink hover:bg-soft'}`}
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
  /** 'destroy': the action destroys data for good. */
  danger?: boolean | 'destroy';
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
        className={`px-4 py-2 ${
          danger === 'destroy' ? 'btn-destroy' : danger ? 'btn-danger' : 'btn-primary'
        }`}
      >
        {label}
      </button>
    </>
  );
}
