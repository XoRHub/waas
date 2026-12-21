/**
 * wwt's kasmvnc route for a session, with no leading slash (the form
 * KasmVNC's own `path` setting takes). Callers encode `sessionId` themselves.
 */
export const kasmvncPath = (sessionId: string) => `p/kasmvnc/${sessionId}`;
