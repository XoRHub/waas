import type { WorkspaceConnectionPrefs } from '@/types';

/**
 * What one DesktopPane connection is keyed on, as JSON: the pane
 * reconnects exactly when this changes, and whoever saves a preference
 * compares it to know whether that save already was the reconnect.
 *
 * The protocol CHOICE is a preference for both kinds (that's what the
 * quick-switch writes). Params only travel for in-cluster workspaces —
 * remote params live server-side on the chosen endpoint. An explicit
 * `connection` stands in for the preference altogether.
 */
export function connectionKey(
  prefs: WorkspaceConnectionPrefs | undefined,
  kind: 'workspace' | 'remote',
  connection?: WorkspaceConnectionPrefs,
): string {
  const effective =
    connection ??
    (kind === 'workspace' ? prefs : prefs?.protocol ? { protocol: prefs.protocol } : undefined);
  return JSON.stringify(effective ?? {});
}
