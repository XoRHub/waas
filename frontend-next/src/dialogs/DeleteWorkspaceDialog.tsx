import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { volumeLabel } from '@/lib/quantity';
import type { Workspace } from '@/types';

// DeleteWorkspaceDialog: deletion always asks what happens to the home
// volume. Keeping it is the default; deletion is the explicit opt-in the
// server requires (no volume is ever deleted silently), confirmed by typing
// the workspace name.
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
  const [typed, setTyped] = useState('');
  const vol = workspace.homeVolume;
  const name = workspace.displayName?.trim() || workspace.name;
  const destroys = !!vol && !keepVolume;
  const blocked = pending || (destroys && typed.trim() !== name);

  const choice = (keep: boolean, title: string, hint: string) => {
    const checked = keepVolume === keep;
    const border = !checked
      ? 'border-line-strong'
      : keep
        ? 'border-ink'
        : 'border-danger bg-error-bg';
    return (
      <label className={`flex items-start gap-3 rounded-control border p-3 ${border}`}>
        <input
          type="radio"
          name="volume-choice"
          checked={checked}
          onChange={() => {
            setKeepVolume(keep);
            setTyped('');
          }}
          className={`focus-ring mt-0.5 size-4.5 shrink-0 ${keep ? '' : 'accent-danger'}`}
        />
        <span className="min-w-0 break-words">
          <span className="block font-bold text-ink">{title}</span>
          <span className={checked && !keep ? 'text-error-fg' : 'text-muted'}>{hint}</span>
        </span>
      </label>
    );
  };

  return (
    <Dialog
      title={t('volumes.deleteWorkspaceTitle', { name })}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) onConfirm(!destroys);
      }}
      danger={destroys}
      maxWidth="max-w-lg"
      footer={
        <DialogActions
          onCancel={onClose}
          label={t(destroys ? 'volumes.deleteWorkspaceAndFiles' : 'volumes.deleteWorkspace')}
          disabled={blocked}
          danger={destroys ? 'destroy' : true}
        />
      }
    >
      {vol ? (
        <div className="space-y-3 text-sm">
          {choice(
            true,
            t('volumes.keepChoice'),
            t('volumes.keepChoiceHint', { volume: volumeLabel(vol) }),
          )}
          {choice(
            false,
            t('volumes.deleteChoice'),
            t('volumes.deleteChoiceHint', { volume: volumeLabel(vol) }),
          )}
          {destroys && (
            <label className="block text-ink">
              {t('volumes.typeName')}{' '}
              <strong className="break-words whitespace-pre-wrap">{name}</strong>
              <input
                className="field mt-1.5"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">{t('portal.deleteConfirm')}</p>
      )}
    </Dialog>
  );
}
