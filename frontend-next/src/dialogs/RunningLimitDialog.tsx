import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import type { Workspace } from '@/types';

// RunningLimitDialog: the running-workspace quota is full but creating
// remains possible — paused (no slot needed) or after freeing a slot by
// pausing a sibling. Convenience only: the admission webhook stays the
// judge, a race with another tab surfaces as the usual server denial.
export function RunningLimitDialog({
  running,
  max,
  workspaces,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  running: number;
  max: number;
  /** The user's currently running workspaces (candidates to pause). */
  workspaces: Workspace[];
  /** The chosen sibling is pausing: the creation waits for its slot. */
  pending: boolean;
  error?: string;
  onConfirm: (choice: { paused: true } | { paused: false; pauseId: string }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'paused' | 'pauseFirst'>('paused');
  const [pauseId, setPauseId] = useState(workspaces[0]?.id ?? '');

  return (
    <Dialog
      title={t('portal.runningLimit.title')}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(mode === 'paused' ? { paused: true } : { paused: false, pauseId });
      }}
      footer={
        <DialogActions
          error={error}
          onCancel={onClose}
          label={t(pending ? 'portal.runningLimit.pausing' : 'portal.runningLimit.confirm')}
          disabled={pending || (mode === 'pauseFirst' && !pauseId)}
        />
      }
    >
      <div className="space-y-3 text-sm text-muted">
        <p>{t('portal.runningLimit.explain', { running, max })}</p>
        <label className="flex items-start gap-2 rounded-md border border-line p-3">
          <input
            type="radio"
            name="running-limit-choice"
            checked={mode === 'paused'}
            onChange={() => setMode('paused')}
            className="mt-0.5"
          />
          <span>
            <span className="font-medium text-ink">{t('portal.runningLimit.createPaused')}</span>
            <br />
            <span className="text-xs text-muted">{t('portal.runningLimit.createPausedHint')}</span>
          </span>
        </label>
        <label className="flex items-start gap-2 rounded-md border border-line p-3">
          <input
            type="radio"
            name="running-limit-choice"
            checked={mode === 'pauseFirst'}
            onChange={() => setMode('pauseFirst')}
            className="mt-0.5"
            disabled={workspaces.length === 0}
          />
          <span className="flex-1">
            <span className="font-medium text-ink">{t('portal.runningLimit.pauseFirst')}</span>
            <br />
            <span className="text-xs text-muted">{t('portal.runningLimit.pauseFirstHint')}</span>
            {mode === 'pauseFirst' && workspaces.length > 0 && (
              <select
                value={pauseId}
                onChange={(e) => setPauseId(e.target.value)}
                className="mt-2 block w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-sm text-ink"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.displayName || ws.name}
                  </option>
                ))}
              </select>
            )}
          </span>
        </label>
      </div>
    </Dialog>
  );
}
