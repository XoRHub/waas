import { useTranslation } from 'react-i18next';

/** Warnings under their title: the server's on a request that succeeded,
 * until dismissed (`onClose`), or the ones of what is about to be saved. */
export function WarningList({
  title,
  warnings,
  onClose,
}: {
  title: string;
  warnings: string[];
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="rounded-control border border-wait bg-wait-bg p-3 text-sm text-wait-fg"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium">{title}</p>
        {onClose && (
          <button type="button" onClick={onClose} className="focus-ring text-xs underline">
            {t('app.close')}
          </button>
        )}
      </div>
      <ul className="mt-1 list-disc pl-5">
        {warnings.map((warning, i) => (
          <li key={`${i}-${warning}`}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}
