import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** Stored values the user may no longer set: why, and the choice to remove
 * them with the next save. */
export function RemoveStored({
  children,
  checked,
  onChange,
}: {
  children: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1 text-hint text-wait-fg">
      {children}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {t('portal.staleSettingsRemove')}
      </label>
    </div>
  );
}
