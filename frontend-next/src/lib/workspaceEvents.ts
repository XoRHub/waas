import type { Workspace, WorkspaceEvent } from '@/types';

// The operator writes the reason of a stuck container in the message itself.
const CONTAINER_FAILURE = /^container "[^"]*": (\w+)/;

/**
 * The reason code behind Workspace.message, which the API does not return: the
 * one the message names, else the one of the alert that says the same. Any
 * other alert may have another cause.
 */
export function messageReason(message: string | undefined, events: WorkspaceEvent[]) {
  if (!message) return undefined;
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
