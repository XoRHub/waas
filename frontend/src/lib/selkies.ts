const sessionIDPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const zonePattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function selkiesBootstrapURL(sessionID: string, streamingZone: string): URL | null {
  if (
    !sessionIDPattern.test(sessionID) ||
    !zonePattern.test(streamingZone) ||
    streamingZone.length > 190
  ) {
    return null;
  }
  return new URL(`https://${sessionID}.${streamingZone}/selkies/${sessionID}/bootstrap`);
}

const exitKey = (workspaceId: string) => `waas.selkies.exit.${workspaceId}`;
const exitMarkerMaxAgeMs = 15_000;

export function selkiesEndPath(workspaceId: string, sessionId: string): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/selkies/end`;
}

export function endSelkiesOnPageHide(workspaceId: string, sessionId: string): void {
  if (!sessionIDPattern.test(sessionId)) return;
  // Store only the time of this document's exit, not a session ID or grant.
  // A copied tab cannot end the former controller via the reload marker.
  try {
    window.sessionStorage.setItem(exitKey(workspaceId), String(Date.now()));
  } catch {
    // Cleanup can still be attempted when storage is disabled.
  }
  void fetch(selkiesEndPath(workspaceId, sessionId), {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    mode: 'same-origin',
  }).catch(() => undefined);
}

export function consumeSelkiesReloadMarker(workspaceId: string): boolean {
  try {
    const [nav] = window.performance.getEntriesByType(
      'navigation',
    ) as PerformanceNavigationTiming[];
    if (nav?.type !== 'reload') return false;
    const raw = window.sessionStorage.getItem(exitKey(workspaceId));
    if (raw === null) return false;
    window.sessionStorage.removeItem(exitKey(workspaceId));
    const age = Date.now() - Number(raw);
    return Number.isFinite(age) && age >= 0 && age < exitMarkerMaxAgeMs;
  } catch {
    return false;
  }
}
