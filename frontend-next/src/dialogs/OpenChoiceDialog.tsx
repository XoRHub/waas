import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';

// First-open dialog: where should workspaces open? Optionally persisted
// as a profile preference (editable later from the profile page).
export function OpenChoiceDialog({
  onChoice,
  onClose,
}: {
  onChoice: (newTab: boolean, remember: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [remember, setRemember] = useState(true);

  return (
    <Dialog
      title={t('portal.openWhere')}
      onClose={onClose}
      maxWidth="max-w-sm"
      footer={
        <button onClick={onClose} className="text-sm text-muted hover:underline">
          {t('app.cancel')}
        </button>
      }
    >
      <p className="text-sm text-muted">{t('portal.openWhereHint')}</p>
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => onChoice(false, remember)}
          className="rounded-md border border-line-strong px-3 py-2 text-sm text-ink hover:bg-soft"
        >
          {t('portal.openSameTab')}
        </button>
        <button
          onClick={() => onChoice(true, remember)}
          className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-on-primary hover:bg-primary/90"
        >
          {t('portal.openNewTab')}
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t('portal.rememberChoice')}
      </label>
    </Dialog>
  );
}
