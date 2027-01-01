import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toggleFullscreen } from '@/lib/fullscreen';
import { useAnnexCookie } from '@/hooks/useAnnexCookie';
import { DESKTOP_GESTURE } from '@/lib/kasmAudio';
import { desktopRoute } from '@/lib/desktopRoute';
import { kasmvncPath } from '@/lib/kasmvncPath';
import { useAuthStore } from '@/stores/authStore';
import { DesktopFrame, type DesktopFrameHandle } from '@/components/viewers/DesktopFrame';
import type { ConnectionState, ViewerHandle, ViewerProps } from '@/components/viewers/types';

// One object for "no rule": a new one at each render would be sent again.
const NO_REMAP: Record<string, string> = {};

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
 * (assets + WebSocket) under /p/kasmvnc/{session}, embedded here through
 * the session's wrapper page (DesktopFrame), which relays the client's
 * messages. Unmounting the iframe closes its WebSocket (the client
 * disconnects cleanly on unload): that is the session's disconnect.
 */
export const KasmVNCViewer = forwardRef<ViewerHandle, ViewerProps>(function KasmVNCViewer(
  { result, workspaceId, clipboard, onStateChange, onEnd, onActivity, autoFocus, sound },
  ref,
) {
  const { t } = useTranslation();
  const frameRef = useRef<DesktopFrameHandle>(null);
  const caps = result.capabilities;
  const keyRemap = useAuthStore((s) => s.user?.preferences?.keyRemap) ?? NO_REMAP;

  const path = desktopRoute(kasmvncPath(encodeURIComponent(result.sessionId)), result.desktopsHost);
  // Files and sound ride the waas-agent's routes, which have a cookie of
  // their own.
  const ready = useAnnexCookie(path, result, workspaceId, () => onEnd('failed'), {
    agent: !!(caps?.fileUpload || caps?.fileDownload || caps?.audioPlayback || caps?.microphone),
  });

  // The client's settings, which the wrapper page hands on to it. The
  // client builds its WebSocket URL from the origin ROOT, so the proxied
  // path is one of them. No token: the session cookie is set first.
  const query = useMemo(() => {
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
      path: `${kasmvncPath(result.sessionId)}/websockify`,
      // Medium, always: the removed quality menu (or the native sidebar)
      // may have stored lossless in localStorage (10-17x the bandwidth).
      video_quality: '2',
    });
    // The stock embedded client hides its control bar when the
    // parameter is absent. Only the server-resolved template opt-in
    // makes the controls visible; DLP remains enforced server-side.
    if (result.capabilities?.extras?.showSidebar === 'true') q.set('show_control_bar', '1');
    // Seamless clipboard: the client reads the browser's clipboard at the
    // first click after each focus. Firefox asks the user to confirm every
    // such read (a "Paste" popup under the pointer). Without its control
    // bar the client turns the setting off there by itself, even asked
    // for; with the bar it obeys the URL, so it is left to its default
    // for the browser (off in Firefox and Safari).
    else q.set('clipboard_seamless', '1');
    return q;
  }, [result]);

  useImperativeHandle(ref, () => ({
    disconnect: () => onEnd('disconnected'),
    sendClipboard: (text) => {
      if (caps?.clipboardPaste) frameRef.current?.sendClipboard(text);
    },
    readSessionId: () => result.sessionId,
  }));

  // The client's own messages, as the wrapper page relays them.
  const onClientMessage = (action: string, value: unknown) => {
    const next =
      action === 'connection_state' &&
      typeof value === 'string' &&
      // Own keys only: the value is the desktop's ('constructor').
      Object.hasOwn(KASM_STATES, value) &&
      KASM_STATES[value];
    if (next === 'disconnected' || action === 'idle_session_timeout') {
      // The client then navigates itself away: the session is over.
      // 'disconnected' unmounts the iframe (a later idle_session_timeout
      // has nobody left to hear it): one that gets here is the client's
      // own idle timeout. Any other close may be another connection
      // taking the desktop, which the pane hints at.
      const idle = action === 'idle_session_timeout';
      onEnd('disconnected', idle, idle ? undefined : t('connect.openedElsewhere'));
    } else if (next === 'connected') {
      frameRef.current?.awaitFrame();
    } else if (next) {
      frameRef.current?.cancelFrameWait();
      onStateChange(next);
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
    } else if (action === 'enable_audio') {
      // Posted on every click in the desktop: the playback link's cue.
      window.dispatchEvent(new Event(DESKTOP_GESTURE));
    }
  };

  if (!ready) return null;
  return (
    <DesktopFrame
      ref={frameRef}
      path={path}
      query={query}
      capabilities={caps}
      keyRemap={keyRemap}
      // The desktop's bell is a sound of the session: off with it.
      bell={!!sound}
      // The client's extra displays: it asks where the screens are.
      features={['window-management']}
      // The client reports its own state (connection_state): a loaded
      // page is not yet a connection, nor a connection a picture.
      onDrawn={() => {
        onStateChange('connected');
        if (autoFocus) frameRef.current?.focusOnce();
      }}
      onFailed={() => onEnd('failed')}
      onActivity={onActivity}
      onClientMessage={onClientMessage}
    />
  );
});
