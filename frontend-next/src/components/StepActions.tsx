import { useTranslation } from 'react-i18next';
import { CancelButton, ignoreDoubleClick } from '@/components/DialogActions';

/** The footer of a stepped form: where one stands, Cancel, Back, and the
 * button that submits the step. */
export function StepActions({
  position,
  total,
  error,
  onCancel,
  onBack,
  label,
  disabled,
}: {
  /** Of the current step, from 0. */
  position: number;
  total: number;
  error?: string | null;
  onCancel: () => void;
  /** Absent on the first step. */
  onBack?: () => void;
  /** Of the submit button: the last step names what it creates. */
  label: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p className="mr-auto text-sm text-muted max-sm:sr-only">
        {t('portal.create.progress', { step: position + 1, total })}
      </p>
      {error && (
        <p role="alert" className="order-first w-full text-sm text-danger">
          {error}
        </p>
      )}
      <CancelButton onClick={onCancel} />
      {onBack && (
        <button type="button" onClick={onBack} className="btn-outline px-4 py-2">
          {t('portal.create.back')}
        </button>
      )}
      <button
        type="submit"
        disabled={disabled}
        // The last label takes the place of Continue: a double click must not reach it.
        onClick={ignoreDoubleClick}
        className="btn-primary px-4 py-2"
      >
        {label}
      </button>
    </>
  );
}
