import { useCallback, useRef } from 'react';
import { useBeforeUnload, useBlocker } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/Dialog';
import { DialogActions } from '@/components/DialogActions';
import { useAuthStore } from '@/stores/authStore';

/**
 * Asks before a page with unsaved changes is left. `changed` guards the way to
 * another page, `lostOnReload` a reload or a closed tab: what the address holds
 * survives those.
 */
export function useLeaveGuard({
  changed,
  lostOnReload,
  title,
}: {
  changed: boolean;
  lostOnReload: boolean;
  title: string;
}) {
  const { t } = useTranslation();
  const saved = useRef(false);
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        changed &&
        !saved.current &&
        currentLocation.pathname !== nextLocation.pathname &&
        // Signed out: the page is going away anyway.
        useAuthStore.getState().user !== null,
      [changed],
    ),
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (lostOnReload) event.preventDefault();
      },
      [lostOnReload],
    ),
  );

  return {
    /** Everything is saved: the next navigation goes through. */
    release: () => {
      saved.current = true;
    },
    dialog: blocker.state === 'blocked' && (
      <Dialog
        title={title}
        onClose={() => blocker.reset()}
        footer={
          <DialogActions
            onCancel={() => blocker.reset()}
            label={t('app.leave')}
            onAction={() => blocker.proceed()}
            danger
          />
        }
      >
        <p className="text-sm text-ink">{t('app.leaveHint')}</p>
      </Dialog>
    ),
  };
}
