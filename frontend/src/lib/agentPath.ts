/**
 * wwt's route to the waas-agent of a session's desktop (files, and the
 * audio of a kasmvnc session), with no leading slash (as kasmvncPath).
 * Apart from the desktop client's own route, with its own session
 * cookie. Callers encode `sessionId` themselves.
 */
export const agentPath = (sessionId: string) => `p/agent/${sessionId}`;
