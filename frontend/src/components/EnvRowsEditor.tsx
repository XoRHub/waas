import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { addButton, removeButton, rowInput } from '@/components/KeyValueEditor';
import type { EnvRow } from '@/lib/envRows';

/** Env override rows; the caller provides the spacing container. */
export function EnvRowsEditor({
  rows,
  onChange,
  disabled,
}: {
  rows: EnvRow[];
  onChange: Dispatch<SetStateAction<EnvRow[]>>;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const patch = (index: number, change: Partial<EnvRow>) =>
    onChange((prev) => prev.map((r, j) => (j === index ? { ...r, ...change } : r)));

  return (
    <>
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <input
            className={`w-2/5 ${rowInput}`}
            placeholder={t('portal.envName')}
            aria-label={t('portal.envName')}
            value={row.name}
            disabled={disabled}
            onChange={(e) => patch(i, { name: e.target.value })}
          />
          <input
            className={`flex-1 ${rowInput}`}
            placeholder={row.valueFrom ? t('portal.runtime.valueFromRef') : t('portal.envValue')}
            aria-label={t('portal.envValue')}
            value={row.valueFrom ? '' : row.value}
            disabled={disabled || Boolean(row.valueFrom)}
            onChange={(e) => patch(i, { value: e.target.value })}
          />
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange((prev) => prev.filter((_, j) => j !== i))}
              className={removeButton}
              aria-label={t('app.delete')}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {!disabled && (
        <button
          type="button"
          onClick={() => onChange((prev) => [...prev, { name: '', value: '' }])}
          className={addButton}
        >
          + {t('portal.addEnvVar')}
        </button>
      )}
    </>
  );
}
