import { api, ApiError } from '@/lib/api';
import { agentPath } from '@/lib/agentPath';
import { routeURL } from '@/lib/desktopRoute';
import type { ConnectResult } from '@/types';

/**
 * Milliseconds before a connection token expires (its `exp` claim), 0 when
 * unreadable. The TTL is a server setting the portal never receives
 * otherwise; the token itself carries it.
 */
export function tokenTTL(token: string): number {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload)) as { exp?: number };
    return exp ? Math.max(0, exp * 1000 - Date.now()) : 0;
  } catch {
    return 0;
  }
}

// Floor on the cookie refresh cadence (half the token life otherwise): a
// token whose exp cannot be read must not become a tight loop on the
// api-server.
const REFRESH_MIN_MS = 30_000;

/**
 * Sets an annex session's cookie from a connection token: wwt answers
 * /waas/session with the session-scoped cookie and touches nothing else.
 * `path` is the session's route (kasmvncPath, selkiesPath; desktopRoute
 * where the desktops have a hostname of their own), its session id
 * already encoded. On that other hostname the cookie is a cross-origin
 * credential, which wwt lets the portal's origin alone set.
 */
export async function setAnnexCookie(path: string, token: string): Promise<void> {
  const url = routeURL(path);
  const r = await fetch(`${url}/waas/session?token=${encodeURIComponent(token)}`, {
    credentials: url.startsWith('/') ? 'same-origin' : 'include',
  });
  if (!r.ok) throw r.status;
}

/**
 * Re-sets an annex session's cookie from a fresh connection token: the
 * cookie IS the token, and a desktop outlives its TTL — without this the
 * client's requests and the Files routes start failing with 401 a
 * few minutes in. Each route of the session has its own cookie (wwt
 * scopes it to the route): `paths` names every one to re-set from that
 * one token, each attempted whatever the others answer. Returns the
 * minting's result: the new token and the capabilities it was signed with.
 */
export async function refreshAnnexCookie(
  paths: string | string[],
  workspaceId: string,
  sessionId: string,
): Promise<ConnectResult> {
  const { data } = await api.post<ConnectResult>(
    `/api/v1/workspaces/${workspaceId}/sessions/${sessionId}/token`,
  );
  const set = await Promise.allSettled(
    [paths].flat().map((p) => setAnnexCookie(p, data.connectionToken)),
  );
  const failed = set.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  return data;
}

/** refreshAnnexCookie for a session's waas-agent routes. */
export const refreshAgentCookie = (workspaceId: string, sessionId: string) =>
  refreshAnnexCookie(agentPath(encodeURIComponent(sessionId)), workspaceId, sessionId);

/**
 * Re-sets an annex session's cookies (refreshAnnexCookie's `paths`) at
 * half the token life for as long as the session is up, starting from
 * the token the session was opened with. A failed refresh is retried at
 * the next tick, unless the server says the session is over (404, 409):
 * its id is dead, and so is the loop. Returns the stop function (the
 * session ended).
 */
export function keepAnnexCookieFresh(
  paths: string | string[],
  workspaceId: string,
  sessionId: string,
  token: string,
): () => void {
  let stopped = false;
  let ttl = tokenTTL(token);
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(refresh, Math.max(ttl / 2, REFRESH_MIN_MS));
  };
  const refresh = async () => {
    if (stopped) return;
    try {
      ttl = tokenTTL((await refreshAnnexCookie(paths, workspaceId, sessionId)).connectionToken);
    } catch (e) {
      // The session ended or is gone: no later tick can revive its id.
      if (e instanceof ApiError && [404, 409].includes(e.problem.status)) return;
      // anything else is retried at the next tick
    }
    if (!stopped) schedule();
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
