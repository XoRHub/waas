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
    signal?: AbortSignal,
  ) => Promise<AudioLink>,
  granted: boolean,
  [wanted, setWanted]: AudioWish,
  // How long a closed stream waits for the session to report its own end,
  // which unmounts this hook and so keeps the wish.
  closeGraceMs = 0,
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
    let grace: number | undefined;
    const abort = new AbortController();
    let cancelled = false;
    const fail = (key: string) => {
      // A torn-down link says nothing of the wish, which outlives it.
      if (cancelled) return;
      setWanted(false);
      setError(key);
    };
    const onEnd = (reason: AudioEnd) => {
      if (reason !== 'closed') fail('overlay.audioUnavailable');
      else if (!closeGraceMs) fail('overlay.audioClosed');
      else if (!cancelled)
        grace = window.setTimeout(() => fail('overlay.audioClosed'), closeGraceMs);
    };
    start(workspaceId, sessionId, onEnd, abort.signal).then(
      (l) => {
        if (cancelled) l.stop();
        else link = l;
      },
      (e: unknown) =>
        fail(e instanceof CaptureRefused ? 'overlay.micDenied' : 'overlay.audioUnavailable'),
    );
    return () => {
      cancelled = true;
      window.clearTimeout(grace);
      abort.abort();
      link?.stop();
    };
  }, [on, sessionId, workspaceId, start, setWanted, closeGraceMs]);
  return {
    on,
    error,
    toggle: (v: boolean) => {
      setError(null);
      setWanted(v);
    },
  };
}
