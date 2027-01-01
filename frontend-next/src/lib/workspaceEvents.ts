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

export type Severity = 'warning' | 'success' | 'info';

// Kubernetes only tells alerts from the rest; these say that a step succeeded.
const SUCCESSES = new Set(['Ready', 'Pulled', 'SuccessfulAttachVolume']);

export function eventSeverity(event: WorkspaceEvent): Severity {
  if (event.type === 'Warning') return 'warning';
  return SUCCESSES.has(event.reason) ? 'success' : 'info';
}

// Warnings of the operator on the workspace that a start does not resolve.
const OUTLAST_A_START = new Set([
  'HomeVolumeDeleted',
  'HomeVolumeExpansionRefused',
  'NamespaceMetaRejected',
  'NamespacePodSecurityMismatch',
  'NamespaceQuotaBelowUsage',
]);

/**
 * Whether the desktop runs and became ready after an alert. Last occurrences
 * on both sides: an alert that came back since is not settled, and a desktop
 * that is ready again settles what came before. The same instant proves
 * nothing. Nor does a start settle a deletion of the home that still waits, a
 * refused change the workspace still reports, or the warnings above.
 */
export function isSettled(alert: WorkspaceEvent, workspace: Workspace, events: WorkspaceEvent[]) {
  if (effectivePhase(workspace) !== 'Running') return false;
  if (alert.reason === 'HomeVolumeDeletionPending' && workspace.homeDeletionPending) return false;
  if (alert.reason === 'WorkloadUpdateRejected' && currentMessage(workspace)) return false;
  if (alert.objectKind === 'Workspace' && OUTLAST_A_START.has(alert.reason)) return false;
  return events.some(
    (ev) =>
      ev.objectKind === 'Workspace' &&
      ev.reason === 'Ready' &&
      Date.parse(ev.lastSeen) > Date.parse(alert.lastSeen),
  );
}

/** Why a desktop that runs needs nothing from its user, undefined when that
 * cannot be said. */
export function nothingToDo(workspace: Workspace, events: WorkspaceEvent[]) {
  const message = currentMessage(workspace);
  if (
    effectivePhase(workspace) !== 'Running' ||
    (message && !isRoutine(message)) ||
    // Its event may be gone: Kubernetes forgets them.
    workspace.homeDeletionPending ||
    // The card shows it.
    workspace.protocolSettingsIgnored
  )
    return undefined;
  const alerts = events.filter((ev) => eventSeverity(ev) === 'warning');
  if (alerts.length === 0) return 'noAlert';
  return alerts.every((alert) => isSettled(alert, workspace, events)) ? 'settled' : undefined;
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
