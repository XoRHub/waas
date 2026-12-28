import { useEffect, useState } from 'react';
import { useLatest } from '@/hooks/useLatest';
import { agentPath } from '@/lib/agentPath';
import { keepAnnexCookieFresh, setAnnexCookie } from '@/lib/annexCookie';
import type { ConnectResult } from '@/types';

/**
 * The first step of a viewer whose client is a page of the desktop
 * (KasmVNC, Selkies): wwt gets the session cookie from the connection
 * token BEFORE anything is framed, so that no URL the desktop's page can
 * read (its own, its parent's) ever carries the token, and a refused
 * token fails here, at once. The cookie IS the token and the desktop
 * outlives its TTL: it is then re-set for as long as the viewer is
 * mounted, with the waas-agent's own (`agent`: files, audio) when the
 * session uses any of its routes; wwt answers 409 there for a desktop
 * without the agent. `path` is the session's route (desktopRoute), its
 * id already encoded; the agent's stays on the portal's hostname. Returns whether the client can be loaded.
 */
export function useAnnexCookie(
  path: string,
  result: ConnectResult,
  workspaceId: string,
  onFailed: () => void,
  { agent = false, enabled = true } = {},
): boolean {
  const [ready, setReady] = useState(false);
  const failed = useLatest(onFailed);
  const { sessionId, connectionToken } = result;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let stopRefresh = () => {};
    setAnnexCookie(path, connectionToken).then(
      () => {
        if (cancelled) return;
        setReady(true);
        stopRefresh = keepAnnexCookieFresh(
          agent ? [path, agentPath(encodeURIComponent(sessionId))] : path,
          workspaceId,
          sessionId,
          connectionToken,
        );
      },
      () => {
        if (!cancelled) failed.current();
      },
    );
    return () => {
      cancelled = true;
      stopRefresh();
    };
  }, [path, sessionId, connectionToken, workspaceId, agent, enabled, failed]);

  return ready;
}
