import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import type { Workspace } from '@/types';

// DeleteWorkspaceDialog: deletion always asks what happens to the home
// volume. Keeping it is the default; deletion is the explicit opt-in the
// server requires (no volume is ever deleted silently).
export function DeleteWorkspaceDialog({
  workspace,
  pending,
  onConfirm,
  onClose,
}: {
  workspace: Workspace;
  pending: boolean;
  onConfirm: (keepVolume: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [keepVolume, setKeepVolume] = useState(true);
  const vol = workspace.homeVolume;

  return (
    <Dialog
      title={t('volumes.deleteWorkspaceTitle', {
        name: workspace.displayName || workspace.name,
      })}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(keepVolume);
      }}
      footer={
        <DialogActions onCancel={onClose} label={t('app.delete')} disabled={pending} danger />
      }
    >
      {vol ? (
        <div className="space-y-3 text-sm text-muted">
          <p>
            ⚠{' '}
            {t('volumes.deleteWarning', {
              volume: vol.name,
              size: vol.size ? ` (${vol.size})` : '',
            })}
          </p>
          <label className="flex items-start gap-2 rounded-md border border-line p-3">
            <input
              type="radio"
              name="volume-choice"
              checked={keepVolume}
              onChange={() => setKeepVolume(true)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium text-ink">{t('volumes.keepChoice')}</span>
              <br />
              <span className="text-xs text-muted">{t('volumes.keepChoiceHint')}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 rounded-md border border-line p-3">
            <input
              type="radio"
              name="volume-choice"
              checked={!keepVolume}
              onChange={() => setKeepVolume(false)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium text-danger">{t('volumes.deleteChoice')}</span>
              <br />
              <span className="text-xs text-muted">{t('volumes.deleteChoiceHint')}</span>
            </span>
          </label>
        </div>
      ) : (
        <p className="text-sm text-muted">{t('portal.deleteConfirm')}</p>
      )}
    </Dialog>
  );
}
