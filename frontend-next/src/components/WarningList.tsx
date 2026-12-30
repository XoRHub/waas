import { useTranslation } from 'react-i18next';

/** The server's warnings on a request that succeeded, until dismissed. */
export function WarningList({
  title,
  warnings,
  onClose,
}: {
  title: string;
  warnings: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium">{title}</p>
        <button type="button" onClick={onClose} className="text-xs underline">
          {t('app.close')}
        </button>
      </div>
      <ul className="mt-1 list-disc pl-5">
        {warnings.map((warning, i) => (
          <li key={`${i}-${warning}`}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}
