import { useTranslation } from 'react-i18next';
import { CancelButton, ignoreDoubleClick } from '@/components/DialogActions';
import type { Steps } from '@/hooks/useSteps';

/** The footer of a stepped form: where one stands, Cancel, Back, and the
 * button that submits the step. */
export function StepActions<Id extends string>({
  nav,
  error,
  onCancel,
  disabled,
}: {
  nav: Steps<Id>;
  /** Of the creation: said on the last step. */
  error?: string | null;
  onCancel: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p className="mr-auto text-sm text-muted max-sm:sr-only">
        {t('portal.create.progress', { step: nav.position + 1, total: nav.offered.length })}
      </p>
      {nav.last && error && (
        <p role="alert" className="order-first w-full text-sm text-danger">
          {error}
        </p>
      )}
      <CancelButton onClick={onCancel} />
      {nav.position > 0 && (
        <button
          type="button"
          onClick={() => nav.open(nav.offered[nav.position - 1])}
          className="btn-outline px-4 py-2"
        >
          {t('portal.create.back')}
        </button>
      )}
      <button
        type="submit"
        disabled={nav.locked || disabled}
        // The last label takes the place of Continue: a double click must not reach it.
        onClick={ignoreDoubleClick}
        className="btn-primary px-4 py-2"
      >
        {t(nav.last ? 'app.create' : 'portal.create.continue')}
      </button>
    </>
  );
}
