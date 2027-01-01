import type { MouseEvent } from 'react';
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

/** For a submit button: the second click of a double one submits nothing. */
export const ignoreDoubleClick = (event: MouseEvent) => {
  if (event.detail > 1) event.preventDefault();
};

/** The usual footer of a Dialog or a FormPage: failure message, Cancel, action. */
export function DialogActions({
  error,
  onCancel,
  label,
  onAction,
  disabled,
  danger,
  changed,
}: {
  error?: string | null;
  /** Of a form: it holds changes not saved yet. Said where no error is. */
  changed?: boolean;
  onCancel: () => void;
  label: string;
  /** Absent: the button submits the dialog's form. */
  onAction?: () => void;
  disabled?: boolean;
  /** 'destroy': the action destroys data for good. */
  danger?: boolean | 'destroy';
}) {
  const { t } = useTranslation();
  return (
    <>
      {error ? (
        <p role="alert" className="mr-auto text-sm text-danger">
          {error}
        </p>
      ) : (
        changed && <p className="mr-auto text-sm text-muted">{t('app.unsaved')}</p>
      )}
      <CancelButton onClick={onCancel} />
      <button
        type={onAction ? 'button' : 'submit'}
        onClick={onAction ?? ignoreDoubleClick}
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
