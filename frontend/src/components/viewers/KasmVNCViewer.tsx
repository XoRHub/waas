import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toggleFullscreen } from '@/lib/fullscreen';
import { agentPath } from '@/lib/agentPath';
import { keepAnnexCookieFresh } from '@/lib/annexCookie';
import { kasmvncPath } from '@/lib/kasmvncPath';
import { forwardKey } from '@/components/viewers/forwardKey';
import { watchActivity } from '@/components/viewers/activity';
import type { ConnectionState, ViewerHandle, ViewerProps } from '@/components/viewers/types';

// KasmVNC client connection_state → pane state. 'disconnected' is final:
// its auto-reconnect ('reconnecting') is turned off in the URL below.
const KASM_STATES: Record<string, ConnectionState> = {
  connecting: 'connecting',
  reconnecting: 'connecting',
  connected: 'connected',
  disconnected: 'disconnected',
};

/**
 * KasmVNC ships its own web client: wwt reverse-proxies the whole app
 * (assets + WebSocket) under /p/kasmvnc/{session}, embedded here as an
 * iframe. Unmounting the iframe closes its WebSocket (the client
 * disconnects cleanly on unload): that is the session's disconnect.
 */
export const KasmVNCViewer = forwardRef<ViewerHandle, ViewerProps>(function KasmVNCViewer(
  { result, workspaceId, clipboard, onStateChange, onEnd, onActivity, autoFocus },
  ref,
) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const caps = result.capabilities;

  // The client builds its WebSocket URL from the origin ROOT, so the
  // proxied path is handed over as a query setting. The token
  // authenticates the first request; wwt answers with a session-scoped
  // cookie that covers the page's asset and WebSocket requests.
  const src = useMemo(() => {
    const q = new URLSearchParams({
      autoconnect: '1',
      // The last connection wins on the desktop: a client that reconnects
      // by itself takes it back, and two tabs evict each other forever.
      reconnect: '0',
      // The client cuts a session after 20 minutes without input by
      // itself, and has no "never": 0 or a non-number falls back to
      // those 20 minutes. A year, in minutes, leaves idleness to the
      // pane's timer, which follows the policy.
      idle_disconnect: '525600',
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
      // Medium, always: the removed quality menu (or the native sidebar)
      // may have stored lossless in localStorage (10-17x the bandwidth).
      video_quality: '2',
      token: result.connectionToken,
    });
    // The stock embedded client hides its control bar when the
    // parameter is absent. Only the server-resolved template opt-in
    // makes the controls visible; DLP remains enforced server-side.
    if (result.capabilities?.extras?.showSidebar === 'true') q.set('show_control_bar', '1');
    return `/${kasmvncPath(result.sessionId)}/vnc.html?${q.toString()}`;
  }, [result]);

  // The client only trusts messages from its parent window; same origin
  // either way (wwt serves it under /p/kasmvnc/), so never post to '*'.
  const postToKasm = (action: string, value: unknown) =>
    iframeRef.current?.contentWindow?.postMessage({ action, value }, window.location.origin);

  useImperativeHandle(ref, () => ({
    disconnect: () => onEnd('disconnected'),
    sendClipboard: (text) => {
      if (caps?.clipboardPaste) postToKasm('clipboardsnd', text);
    },
    readSessionId: () => result.sessionId,
  }));

  useEffect(() => {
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
        // 'disconnected' unmounts the iframe (a later idle_session_timeout
        // is dropped above): one that gets here is the client's own idle
        // timeout. Any other close may be another connection taking the
        // desktop, which the pane hints at.
        const idle = action === 'idle_session_timeout';
        onEnd('disconnected', idle, idle ? undefined : t('connect.openedElsewhere'));
      } else if (next) {
        onStateChange(next);
        if (next === 'connected' && autoFocus) iframeRef.current?.focus();
      } else if (action === 'fullscreen' && value === 'Fullscreen clicked') {
        // Embedded KasmVNC asks its parent to perform fullscreen instead
        // of invoking requestFullscreen itself. Toggle the whole page like
        // the session menu does, so the menu stays reachable; require the
        // template opt-in and a live user gesture.
        if (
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
    // it for as long as the session is up, so the client's requests keep
    // authenticating. The waas-agent's routes (files, audio) have their
    // own cookie, kept alongside when the session has any of them: wwt
    // answers 409 there for a desktop without the agent.
    const sid = encodeURIComponent(result.sessionId);
    const usesAgent =
      caps?.fileUpload || caps?.fileDownload || caps?.audioPlayback || caps?.microphone;
    const stopRefresh = keepAnnexCookieFresh(
      usesAgent ? [kasmvncPath(sid), agentPath(sid)] : kasmvncPath(sid),
      workspaceId,
      result.sessionId,
      result.connectionToken,
    );

    return () => {
      stopRefresh();
      window.removeEventListener('message', onMessage);
    };
  }, [result, caps, workspaceId, clipboard, onStateChange, onEnd, autoFocus, t]);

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
          onEnd('failed');
          return;
        }
        // Bound to this document's window: it dies with it, and the
        // next load (reload, disconnected.html) binds the new one.
        frame.contentWindow?.addEventListener('keydown', forwardKey, true);
        if (frame.contentWindow) watchActivity(frame.contentWindow, onActivity);
      }}
    />
  );
});
