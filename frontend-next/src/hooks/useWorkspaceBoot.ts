import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionLoader } from '@/components/SessionLoader';
import { useWorkspaceAction, useWorkspaces } from '@/hooks/useApi';
import { useWorkspaceTarget } from '@/hooks/useWorkspaceTarget';
import type { SessionTarget } from '@/lib/target';

// How long we wait for a woken workspace to become Running before giving
// up with a clear error (no infinite spinner).
const WAKE_TIMEOUT_MS = 180_000;

/** What the loader says while there is no desktop to connect to. */
export type BootStep = Pick<
  ComponentProps<typeof SessionLoader>,
  'phase' | 'text' | 'detail' | 'action' | 'since'
>;

/**
 * Wakes a stopped/paused workspace on open and says what to show until it
 * is Running: `step` is null from then on, the session can connect. A
 * workspace that goes down later is not woken again: the step asks.
 * Otherwise a forgotten tab would undo every idle suspension.
 */
export function useWorkspaceBoot(
  id: string,
):
  | { step: BootStep; target?: SessionTarget }
  | { step: null; target: SessionTarget; startedAt: number } {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const targetOf = useWorkspaceTarget();
  const resume = useWorkspaceAction({ inlineError: true });
  const wokeRef = useRef(false);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [timedOut, setTimedOut] = useState(false);

  const workspace = workspaces.data?.data.find((ws) => ws.id === id);
  const phase = workspace?.phase;
  const isRunning = phase === 'Running';
  const isDown = phase === 'Paused' || phase === 'Stopped';
  const isFailed = phase === 'Failed' || phase === 'Terminating';

  // Whether the page is bringing the workspace up: decided by the first
  // phase it sees (null until then), afterwards only by the Resume button.
  const [resuming, setResuming] = useState<boolean | null>(null);
  if (phase && resuming === null) setResuming(isDown);
  if (isRunning && resuming) setResuming(false);
  const suspended = isDown && resuming === false;
  // A refused resume (quota, policy) will not come true by waiting. Only
  // while this page is the one resuming: an old refusal says nothing of a
  // workspace that ran since and was suspended again.
  const refused = isDown && resuming === true && resume.isError;

  // Each wait has its own clock: the page may have been open for long, on a
  // desktop or on a suspended workspace.
  const waiting = !isRunning && !isFailed && !suspended && !refused;
  const [wasWaiting, setWasWaiting] = useState(waiting);
  if (waiting !== wasWaiting) {
    setWasWaiting(waiting);
    if (waiting) {
      // When the list said so; the Resume button may have set a later time.
      setStartedAt(Math.max(startedAt, workspaces.dataUpdatedAt));
      setTimedOut(false);
    }
  }

  // Resume a down workspace once per ask.
  useEffect(() => {
    if (resuming && isDown && !wokeRef.current && !resume.isPending) {
      wokeRef.current = true;
      resume.mutate({ id, action: 'resume' });
    }
  }, [resuming, isDown, id, resume]);

  // While waking/starting, poll the workspace fast and enforce the timeout.
  useEffect(() => {
    if (!waiting || timedOut) return;
    if (!workspace) return;
    const timer = setInterval(() => {
      if (Date.now() - startedAt > WAKE_TIMEOUT_MS) {
        setTimedOut(true);
      } else {
        // Not cancelling: several panes may be polling the same list, and
        // would keep cancelling each other's request.
        void workspaces.refetch({ cancelRefetch: false });
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [waiting, timedOut, workspace, workspaces, startedAt]);

  const retry = useCallback(() => {
    setTimedOut(false);
    setStartedAt(Date.now());
    wokeRef.current = false;
    void workspaces.refetch();
  }, [workspaces]);
  const resumeNow = useCallback(() => {
    setStartedAt(Date.now());
    wokeRef.current = false;
    // Clears a refused resume, whose error would otherwise stay on screen.
    resume.reset();
    setResuming(true);
  }, [resume]);

  // Loading the list, or the workspace vanished.
  if (workspaces.isPending) return { step: { phase: 'busy', text: t('connect.connecting') } };
  if (!workspace) return { step: { phase: 'error', text: t('connect.notFound') } };

  const target = targetOf(workspace);
  const name = target.displayName;
  if (isRunning) return { step: null, target, startedAt };

  let step: BootStep;
  if (refused) {
    step = {
      phase: 'error',
      text: t('connect.resumeRefused', { name }),
      detail: resume.error.message,
      action: { label: t('app.retry'), onClick: resumeNow },
    };
  } else if (timedOut) {
    step = {
      phase: 'error',
      text: t('connect.wakeTimeout', { name }),
      action: { label: t('app.retry'), onClick: retry },
    };
  } else if (isFailed) {
    step = { phase: 'error', text: workspace.message || t('connect.failed') };
  } else if (suspended) {
    step = {
      phase: 'off',
      text: t('connect.suspended', { name }),
      action: { label: t('portal.resume'), onClick: resumeNow },
    };
  } else {
    // Down (being woken) or starting.
    step = {
      phase: 'busy',
      text: isDown || resume.isPending ? t('connect.waking') : t('connect.starting'),
      detail: t('connect.wakeHint'),
      since: startedAt,
    };
  }
  return { step, target };
}
