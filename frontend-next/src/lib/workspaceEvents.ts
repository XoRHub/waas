import { effectivePhase } from '@/lib/lifecycle';
import type { Workspace, WorkspaceEvent } from '@/types';

// The operator writes the reason of a stuck container in the message itself.
const CONTAINER_FAILURE = /^container "[^"]*": (\w+)/;
const TEARDOWN_FAILURE = 'deletion is retried with backoff';

// What the operator writes when all is well: the phase says it already.
const ROUTINE =
  /^(workspace is (paused|in a scheduled downtime window) \(scaled to 0\).*|waiting for desktop to become ready)$/;

export const isRoutine = (message: string) => ROUTINE.test(message);

/** Workspace.message, unless it is still about the state being left: the
 * operator only writes one during a deletion when the deletion fails. */
export function currentMessage(workspace: Workspace) {
  const phase = effectivePhase(workspace);
  const leaving =
    phase === 'Pausing' ||
    phase === 'Resuming' ||
    (phase === 'Terminating' && !workspace.message?.includes(TEARDOWN_FAILURE));
  return leaving ? undefined : workspace.message;
}

/**
 * The reason code behind Workspace.message, which the API does not return: the
 * one the message names, else the one of the alert that says the same. Any
 * other alert may have another cause.
 */
export function messageReason(message: string | undefined, events: WorkspaceEvent[]) {
  if (!message) return undefined;
  if (message.includes(TEARDOWN_FAILURE)) return 'TeardownFailed';
  return (
    CONTAINER_FAILURE.exec(message)?.[1] ??
    events.find(
      (ev) => ev.objectKind === 'Workspace' && ev.type === 'Warning' && ev.message === message,
    )?.reason
  );
}

/** The raw events as plain text, for a support request. */
export function eventsAsText(workspace: Workspace, events: WorkspaceEvent[]): string {
  return [
    `Workspace: ${workspace.displayName || workspace.name} (${workspace.id})`,
    `Phase: ${workspace.phase}`,
    ...(workspace.message ? [`Message: ${workspace.message}`] : []),
    '',
    ...events.map((ev) =>
      [
        ev.count > 1 ? `${ev.firstSeen} to ${ev.lastSeen} (x${ev.count})` : ev.lastSeen,
        ev.type,
        ev.reason,
        `${ev.objectKind}/${ev.objectName}`,
        ev.message,
      ].join('  '),
    ),
  ].join('\n');
}
