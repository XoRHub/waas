/** wwt's selkies route for a session, with no leading slash (as
 * kasmvncPath). Callers encode `sessionId` themselves. */
export const selkiesPath = (sessionId: string) => `p/selkies/${sessionId}`;
