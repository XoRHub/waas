import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLatest } from '@/hooks/useLatest';
import { watchTakenKeys, type TakenKeys } from '@/hooks/useEscape';
import { routeURL } from '@/lib/desktopRoute';
import type { SessionCapabilities } from '@/types';

// How long after the iframe loaded the wrapper page may still say what it
// found. A page that says nothing is not the wrapper: an ingress 502/503,
// wwt refusing a session that ended since its cookie was set.
const SILENT_PAGE_MS = 3000;
// How long after the connection the first frame is waited for: an older
// wwt never tells it, and a browser draws nothing in a background tab.
const FIRST_FRAME_MS = 10_000;

/** What the wrapper page posts: the whole list, the rest is dropped. */
interface FrameMessage {
  waas?: 'ready' | 'frame' | 'failed' | 'active' | 'key' | 'client';
  key?: unknown;
  action?: unknown;
  value?: unknown;
}

export interface DesktopFrameHandle {
  /** Hands the keyboard to the desktop client, the first time it is asked
   *  only: the desktop can repeat the message a viewer asks on. */
  focusOnce: () => void;
  /** The client is connected: onDrawn follows, at the desktop's first frame
   *  or without it after a while. */
  awaitFrame: () => void;
  /** The connection is lost: nothing to wait for any more. */
  cancelFrameWait: () => void;
  /** Text for the desktop clipboard (the client's manual exchange). */
  sendClipboard: (text: string) => void;
}

interface Props {
  /** The session's route (kasmvncPath, selkiesPath, through desktopRoute)
   *  and the client's own query; the route's session id already encoded. */
  path: string;
  query?: URLSearchParams;
  capabilities?: SessionCapabilities;
  /** The user's key remap (hex keysym to hex keysym), for a KasmVNC
   *  client only: the wrapper page rewrites the keys that client sends. */
  keyRemap?: Record<string, string>;
  /** Whether the client's bell may ring (a KasmVNC client only): the page
   *  keeps it silent until told so. */
  bell?: boolean;
  /** Browser features the client needs besides the clipboard. */
  features?: (string | false | undefined)[];
  /** The client's page loaded (not: the desktop is connected). */
  onReady?: () => void;
  /** The desktop shows, as far as can be told (awaitFrame). */
  onDrawn: () => void;
  /** What loaded is not the client. */
  onFailed: () => void;
  onActivity: () => void;
  /** A message of the client's own protocol, relayed as is. */
  onClientMessage?: (action: string, value: unknown) => void;
}

/**
 * A desktop's own web client (KasmVNC, Selkies), embedded through the
 * wrapper page wwt serves for the session: the portal never reads the
 * client's document, it exchanges a closed list of messages with the
 * wrapper. Each is taken as a hint, never as a fact, and none carries
 * more than a desktop may do to its own user.
 */
export const DesktopFrame = forwardRef<DesktopFrameHandle, Props>(function DesktopFrame(
  { path, query, capabilities: caps, keyRemap, bell, features = [], ...callbacks },
  ref,
) {
  const { t } = useTranslation();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const latest = useLatest(callbacks);
  const src = `${routeURL(path)}/waas/frame${query ? `?${query.toString()}` : ''}`;
  // The wrapper's origin, wherever the route is served from: the only one
  // posted to and listened to, never '*'.
  const origin = new URL(src, window.location.href).origin;
  // Whether the page said what it found, and the wait for it to.
  const answered = useRef(false);
  const silent = useRef<ReturnType<typeof setTimeout>>(undefined);
  const focused = useRef(false);
  const drawn = useRef(false);
  const undrawn = useRef<ReturnType<typeof setTimeout>>(undefined);

  const post = useCallback(
    (msg: object) => frameRef.current?.contentWindow?.postMessage(msg, origin),
    [origin],
  );

  useImperativeHandle(ref, () => ({
    focusOnce: () => {
      if (focused.current) return;
      focused.current = true;
      frameRef.current?.focus();
    },
    awaitFrame: () => {
      clearTimeout(undrawn.current);
      if (drawn.current) latest.current.onDrawn();
      else undrawn.current = setTimeout(() => latest.current.onDrawn(), FIRST_FRAME_MS);
    },
    cancelFrameWait: () => clearTimeout(undrawn.current),
    sendClipboard: (text) => post({ waas: 'clipboard', text }),
  }));

  // At every change (an edit applies on the next key) and, below, at
  // every load of the client: its page starts without one.
  const remap = useLatest(keyRemap);
  const tellRemap = useCallback(
    (table = remap.current) => {
      if (table) post({ waas: 'remap', table });
    },
    [post, remap],
  );
  useEffect(() => tellRemap(keyRemap), [keyRemap, tellRemap]);
  // The bell, the same way.
  const bellOn = useLatest(bell);
  const tellBell = useCallback(
    (on = bellOn.current) => {
      if (on !== undefined) post({ waas: 'bell', on });
    },
    [post, bellOn],
  );
  useEffect(() => tellBell(bell), [bell, tellBell]);

  useEffect(() => {
    let taken: TakenKeys = { menu: false, escape: false };
    const tellKeys = () => post({ waas: 'keys', ...taken });
    const unwatch = watchTakenKeys((now) => {
      taken = now;
      tellKeys();
    });
    // Anything not posted by THIS pane's wrapper is ignored.
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow || e.origin !== origin) return;
      const msg = (e.data ?? {}) as FrameMessage;
      if (msg.waas === 'ready' || msg.waas === 'failed') {
        answered.current = true;
        clearTimeout(silent.current);
      }
      if (msg.waas === 'ready') {
        tellRemap();
        tellBell();
        tellKeys();
        latest.current.onReady?.();
      } else if (msg.waas === 'frame') {
        drawn.current = true;
        clearTimeout(undrawn.current);
        latest.current.onDrawn();
      } else if (msg.waas === 'failed') {
        latest.current.onFailed();
      } else if (msg.waas === 'active') {
        latest.current.onActivity();
      } else if (msg.waas === 'key') {
        // The portal's two shortcuts, replayed where its handlers listen;
        // the event is built here, nothing of the message goes in it.
        if (msg.key === 'menu') {
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, altKey: true }),
          );
        } else if (msg.key === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        }
      } else if (msg.waas === 'client' && typeof msg.action === 'string') {
        latest.current.onClientMessage?.(msg.action, msg.value);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      unwatch();
      clearTimeout(silent.current);
      clearTimeout(undrawn.current);
    };
  }, [origin, latest, post, tellRemap, tellBell]);

  return (
    // Never hidden: a client sizes the remote desktop from the pane's real
    // dimensions and focuses itself on connect, which fails on a
    // visibility:hidden document. The pane's status text covers it until
    // 'connected'.
    <iframe
      ref={frameRef}
      src={src}
      title={t('connect.desktopFrame', 'Remote desktop')}
      // No sandbox: it breaks printing and KasmVNC's second display
      // (docs/kasmvnc-internals.md, "Two hostnames").
      // What the policy grants, and no more: it bounds the client where
      // the wrapper is served from another origin (desktops.host).
      allow={[
        caps?.clipboardPaste && 'clipboard-read',
        caps?.clipboardCopy && 'clipboard-write',
        ...features,
        // AZERTY detection and the Ctrl remap; no sleep during a session.
        'keyboard-map',
        'screen-wake-lock',
      ]
        .filter(Boolean)
        .join('; ')}
      className="absolute inset-0 h-full w-full border-0"
      onLoad={() => {
        if (answered.current) return;
        silent.current = setTimeout(() => latest.current.onFailed(), SILENT_PAGE_MS);
      }}
    />
  );
});
