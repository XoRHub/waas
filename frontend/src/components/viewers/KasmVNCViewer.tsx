import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toggleFullscreen } from '@/lib/fullscreen';
import { refreshKasmCookie, tokenTTL } from '@/lib/kasmCookie';
import { kasmvncPath } from '@/lib/kasmvncPath';
import type { ConnectionState, ViewerHandle, ViewerProps } from '@/components/viewers/types';

// Floor on the kasm cookie refresh cadence (half the token life
// otherwise): a token whose exp cannot be read must not become a tight
// loop on the api-server.
const KASM_REFRESH_MIN_MS = 30_000;

// KasmVNC client connection_state → pane state. 'disconnected' is final:
// embedded, the client auto-reconnects on its own ('reconnecting'), clean
// close or not, and only reports 'disconnected' once retries are
// exhausted, on a graceful server notice, or when reconnect is inhibited.
const KASM_STATES: Record<string, ConnectionState> = {
  connecting: 'connecting',
  reconnecting: 'connecting',
  connected: 'connected',
  disconnected: 'disconnected',
};

// Keystrokes inside the KasmVNC iframe never reach the portal window:
// replay each one there so the portal's shortcuts (Ctrl+Alt+M, Escape)
// keep working, and keep from the desktop the ones the portal consumed.
function forwardKey(e: KeyboardEvent) {
  if (!window.dispatchEvent(new KeyboardEvent(e.type, e))) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/**
 * KasmVNC ships its own web client: wwt reverse-proxies the whole app
 * (assets + WebSocket) under /p/kasmvnc/{session}, embedded here as an
 * iframe. Unmounting the iframe closes its WebSocket (the client
 * disconnects cleanly on unload): that is the session's disconnect.
 */
export const KasmVNCViewer = forwardRef<ViewerHandle, ViewerProps>(function KasmVNCViewer(
  { result, workspaceId, clipboard, quality, onStateChange, onEnd, autoFocus },
  ref,
) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // Live from mount until the session ends (or the viewer unmounts).
  const liveRef = useRef(false);
  const caps = result.capabilities;

  // The client builds its WebSocket URL from the origin ROOT, so the
  // proxied path is handed over as a query setting. The token
  // authenticates the first request; wwt answers with a session-scoped
  // cookie that covers the page's asset and WebSocket requests.
  const src = useMemo(() => {
    const q = new URLSearchParams({
      autoconnect: '1',
      resize: 'remote',
      // Embedded (iframe) KasmVNC defaults clipboard_up/down/seamless
      // to OFF when show_control_bar is absent, killing copy-paste in
      // both directions. Enable them client-side; the kasmvnc.yaml DLP
      // keys stamped from WorkspacePolicy remain the enforcement that
      // actually blocks a denied direction in the container.
      clipboard_up: '1',
      clipboard_down: '1',
      clipboard_seamless: '1',
      path: `${kasmvncPath(result.sessionId)}/websockify`,
      video_quality: String(quality),
      token: result.connectionToken,
    });
    // The stock embedded client hides its control bar when the
    // parameter is absent. Only the server-resolved template opt-in
    // makes the controls visible; DLP remains enforced server-side.
    if (result.capabilities?.extras?.showSidebar === 'true') q.set('show_control_bar', '1');
    return `/${kasmvncPath(result.sessionId)}/vnc.html?${q.toString()}`;
  }, [result, quality]);

  const end = (s: 'disconnected' | 'failed', idle?: boolean) => {
    liveRef.current = false;
    onEnd(s, idle);
  };

  // The client only trusts messages from its parent window; same origin
  // either way (wwt serves it under /p/kasmvnc/), so never post to '*'.
  const postToKasm = (action: string, value: unknown) =>
    iframeRef.current?.contentWindow?.postMessage({ action, value }, window.location.origin);

  useImperativeHandle(ref, () => ({
    disconnect: () => end('disconnected'),
    sendClipboard: (text) => {
      if (caps?.clipboardPaste) postToKasm('clipboardsnd', text);
    },
    setQuality: (level) => postToKasm('setvideoquality', level),
    readSessionId: () => result.sessionId,
  }));

  useEffect(() => {
    liveRef.current = true;
    let cancelled = false;
    let refresh: ReturnType<typeof setTimeout> | undefined;

    // Messages from the KasmVNC client (same-origin iframe). Anything not
    // posted by THIS pane's iframe document is ignored: another pane, a
    // popup or a foreign origin must not drive this session.
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow || e.origin !== window.location.origin) {
        return;
      }
      const { action, value } = (e.data ?? {}) as { action?: string; value?: unknown };
      const next = action === 'connection_state' && typeof value === 'string' && KASM_STATES[value];
      if (next === 'disconnected' || action === 'idle_session_timeout') {
        // The client then navigates itself away: the session is over.
        // Retries exhausted send 'disconnected' first, which unmounts the
        // iframe (its later idle_session_timeout is dropped above): one
        // that gets here is the real 20-min idle timeout.
        liveRef.current = false;
        onEnd('disconnected', action === 'idle_session_timeout');
      } else if (next) {
        onStateChange(next);
        if (next === 'connected' && autoFocus) iframeRef.current?.focus();
      } else if (action === 'fullscreen' && value === 'Fullscreen clicked') {
        // Embedded KasmVNC asks its parent to perform fullscreen instead
        // of invoking requestFullscreen itself. Toggle the whole page like
        // the session menu does, so the menu stays reachable; require the
        // template opt-in and a live user gesture.
        if (
          !liveRef.current ||
          caps?.extras?.showSidebar !== 'true' ||
          !navigator.userActivation?.isActive ||
          !document.fullscreenEnabled
        )
          return;
        void toggleFullscreen();
      } else if (action === 'clipboardrx' && typeof value === 'string' && caps?.clipboardCopy) {
        clipboard.receive(value);
      }
    };
    window.addEventListener('message', onMessage);

    // That cookie IS the token, and the desktop outlives its TTL: re-set
    // it at half-life for as long as the session is up, so the client's
    // own auto-reconnect and the Files routes keep authenticating. A
    // failed refresh is retried at the next tick; a session that ended
    // underneath stops the loop.
    let ttl = tokenTTL(result.connectionToken);
    const refreshCookie = async () => {
      if (cancelled || !liveRef.current) return;
      try {
        ttl = await refreshKasmCookie(workspaceId, result.sessionId);
      } catch {
        // retried at the next tick
      }
      if (!cancelled && liveRef.current) {
        refresh = setTimeout(refreshCookie, Math.max(ttl / 2, KASM_REFRESH_MIN_MS));
      }
    };
    refresh = setTimeout(refreshCookie, Math.max(ttl / 2, KASM_REFRESH_MIN_MS));

    return () => {
      cancelled = true;
      liveRef.current = false;
      clearTimeout(refresh);
      window.removeEventListener('message', onMessage);
    };
  }, [result, caps, workspaceId, clipboard, onStateChange, onEnd, autoFocus]);

  return (
    // Never hidden: the client sizes the remote desktop (resize=remote)
    // from the pane's real dimensions and focuses itself on connect,
    // which fails on a visibility:hidden document. The pane's status
    // text covers it until 'connected'.
    <iframe
      ref={iframeRef}
      src={src}
      title={t('connect.desktopFrame', 'Remote desktop')}
      className="absolute inset-0 h-full w-full border-0"
      onLoad={(e) => {
        const frame = e.currentTarget;
        // The client reports its own state (connection_state). A page
        // without the client's container is an error page instead: wwt
        // refusing the request (expired token, ended session) or an
        // ingress 502/503.
        if (!frame.contentDocument?.getElementById('noVNC_container')) {
          end('failed');
          return;
        }
        // Bound to this document's window: it dies with it, and the
        // next load (reload, disconnected.html) binds the new one.
        frame.contentWindow?.addEventListener('keydown', forwardKey, true);
      }}
    />
  );
});
