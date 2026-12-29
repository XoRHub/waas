import { useEffect, useState } from 'react';
import { CaptureRefused, type AudioEnd, type AudioLink } from '@/lib/kasmAudio';

// useAudioLink keeps one audio link (playback or microphone) open while
// its toggle is on, the policy grants it and a session id is known, and
// reports why it ended on its own as an i18n key. A link does not survive
// a reconnect: the session overlay holding this hook is mounted only while
// connected, so the link stops and the toggle comes back off. Turning the
// toggle on clears the last error; losing the grant turns it off, so a
// later grant does not silently reopen the link.
export function useAudioLink(
  workspaceId: string,
  sessionId: string | null,
  start: (
    workspaceId: string,
    sessionId: string,
    onEnd: (reason: AudioEnd) => void,
  ) => Promise<AudioLink>,
  granted: boolean,
) {
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Adjusted during render, not in an effect: the link's effect below
  // never runs with on && !granted.
  if (on && !granted) setOn(false);
  useEffect(() => {
    if (!on || !sessionId) return;
    let link: AudioLink | undefined;
    let cancelled = false;
    const fail = (key: string) => {
      setOn(false);
      setError(key);
    };
    start(workspaceId, sessionId, (reason) =>
      fail(reason === 'closed' ? 'overlay.audioClosed' : 'overlay.audioUnavailable'),
    ).then(
      (l) => {
        if (cancelled) l.stop();
        else link = l;
      },
      (e: unknown) =>
        fail(e instanceof CaptureRefused ? 'overlay.micDenied' : 'overlay.audioUnavailable'),
    );
    return () => {
      cancelled = true;
      link?.stop();
    };
  }, [on, sessionId, workspaceId, start]);
  return {
    on,
    error,
    toggle: (v: boolean) => {
      setError(null);
      setOn(v);
    },
  };
}
