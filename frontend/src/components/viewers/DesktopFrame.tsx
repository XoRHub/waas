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

/** What the wrapper page posts: the whole list, the rest is dropped. */
interface FrameMessage {
  waas?: 'ready' | 'failed' | 'active' | 'key' | 'client';
  key?: unknown;
  action?: unknown;
  value?: unknown;
}

export interface DesktopFrameHandle {
  /** Hands the keyboard to the desktop client, the first time it is asked
   *  only: the desktop can repeat the message a viewer asks on. */
  focusOnce: () => void;
  /** Text for the desktop clipboard (the client's manual exchange). */
  sendClipboard: (text: string) => void;
}

interface Props {
  /** The session's route (kasmvncPath, selkiesPath, through desktopRoute)
   *  and the client's own query; the route's session id already encoded. */
  path: string;
  query?: URLSearchParams;
  capabilities?: SessionCapabilities;
  /** Browser features the client needs besides the clipboard. */
  features?: (string | false | undefined)[];
  /** The client's page loaded (not: the desktop is connected). */
  onReady?: () => void;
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
 * wrapper. The desktop can forge every one of them, so each is taken as
 * a hint, and none carries more than a desktop may do to its own user:
 * open the menu, close a surface, pass for active (which holds off the
 * idle disconnect), end its own session, take the keyboard once.
 */
export const DesktopFrame = forwardRef<DesktopFrameHandle, Props>(function DesktopFrame(
  { path, query, capabilities: caps, features = [], ...callbacks },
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
    sendClipboard: (text) => post({ waas: 'clipboard', text }),
  }));

  useEffect(() => {
    let taken: TakenKeys = { menu: false, escape: false };
    const tellKeys = () => post({ waas: 'keys', ...taken });
    const unwatch = watchTakenKeys((now) => {
      taken = now;
      tellKeys();
    });
    // Anything not posted by THIS pane's wrapper is ignored: another
    // pane, a popup or a foreign origin must not drive this session.
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow || e.origin !== origin) return;
      const msg = (e.data ?? {}) as FrameMessage;
      if (msg.waas === 'ready' || msg.waas === 'failed') {
        answered.current = true;
        clearTimeout(silent.current);
      }
      if (msg.waas === 'ready') {
        tellKeys();
        latest.current.onReady?.();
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
    };
  }, [origin, latest, post]);

  return (
    // Never hidden: a client sizes the remote desktop from the pane's real
    // dimensions and focuses itself on connect, which fails on a
    // visibility:hidden document. The pane's status text covers it until
    // 'connected'.
    <iframe
      ref={frameRef}
      src={src}
      title={t('connect.desktopFrame', 'Remote desktop')}
      // What the policy grants, and no more: it bounds the client where
      // the wrapper is served from another origin (desktops.host).
      allow={[
        caps?.clipboardPaste && 'clipboard-read',
        caps?.clipboardCopy && 'clipboard-write',
        ...features,
      ]
        .filter(Boolean)
        .join('; ')}
      // On a hostname of its own the desktop's page may do there what a
      // page does, but not navigate the portal's tab away (no
      // allow-top-navigation): a look-alike of the portal in its place.
      // Not on the portal's origin, where a page can lift its own sandbox.
      sandbox={
        origin === window.location.origin
          ? undefined
          : 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals allow-pointer-lock'
      }
      className="absolute inset-0 h-full w-full border-0"
      onLoad={() => {
        if (answered.current) return;
        silent.current = setTimeout(() => latest.current.onFailed(), SILENT_PAGE_MS);
      }}
    />
  );
});
