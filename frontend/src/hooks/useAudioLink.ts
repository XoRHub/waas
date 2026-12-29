import { useEffect, useState } from 'react';
import { CaptureRefused, type AudioEnd, type AudioLink } from '@/lib/kasmAudio';

// The user asking for a link. Held above the session overlay (ConnectPage),
// so it outlives the links, which end with their session.
export type AudioWish = [wanted: boolean, setWanted: (v: boolean) => void];

// useAudioLink keeps one audio link (playback or microphone) open while it
// is wanted, the session offers it and its id is known, and reports why it
// ended on its own as an i18n key. A link does not survive a reconnect:
// the session overlay holding this hook is mounted only while connected.
// Asking again clears the last error; losing the grant drops the wish, so a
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
  [wanted, setWanted]: AudioWish,
) {
  const on = wanted && granted;
  const [error, setError] = useState<string | null>(null);
  // An effect: the wish is the parent's state, not settable during render.
  useEffect(() => {
    if (!granted) setWanted(false);
  }, [granted, setWanted]);
  useEffect(() => {
    if (!on || !sessionId) return;
    let link: AudioLink | undefined;
    let cancelled = false;
    const fail = (key: string) => {
      // A torn-down link says nothing of the wish, which outlives it.
      if (cancelled) return;
      setWanted(false);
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
  }, [on, sessionId, workspaceId, start, setWanted]);
  return {
    on,
    error,
    toggle: (v: boolean) => {
      setError(null);
      setWanted(v);
    },
  };
}
