import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import Guacamole from 'guacamole-common-js';
import { useLatest } from '@/hooks/useLatest';
import { useSessionResize } from '@/hooks/useSessionResize';
import { detectServerLayout, remapKeysym } from '@/lib/keyboard';
import { sftpFiles } from '@/lib/sftpFiles';
import { useAuthStore } from '@/stores/authStore';
import type { ViewerHandle, ViewerProps } from '@/components/viewers/types';

// Guacamole.Client state 5 = DISCONNECTED.
const STATE_DISCONNECTED = 5;
// Guacamole.Tunnel state 2 = CLOSED.
const TUNNEL_CLOSED = 2;
// Guacamole protocol status codes (Guacamole.Status.Code) under which guacd
// got no answer from the desktop host: UPSTREAM_TIMEOUT, UPSTREAM_NOT_FOUND.
// An allow-list: any other code, known or not, means the host answered or
// the session simply ended.
const UPSTREAM_UNREACHABLE_CODES = [0x0202, 0x0207];

/**
 * The guacd-rendered desktop (every guacd protocol): a WebSocket
 * tunnel to wwt, the Guacamole display scaled to fit the pane, mouse and
 * pane-scoped keyboard. Renders nothing itself: it fills DesktopPane's
 * display host and tears everything down on unmount.
 */
export const GuacViewer = forwardRef<ViewerHandle, ViewerProps>(function GuacViewer(
  {
    result,
    workspaceId,
    kind,
    containerRef,
    displayRef,
    clipboard,
    onStateChange,
    onUpstreamUnreachable,
    autoFocus,
  },
  ref,
) {
  const tunnelRef = useRef<InstanceType<typeof Guacamole.WebSocketTunnel> | null>(null);
  const clientRef = useRef<InstanceType<typeof Guacamole.Client> | null>(null);
  const sessionResize = useSessionResize();
  // Read through a ref: a new callback identity must not restart the live
  // session (the tunnel would reopen on the token it already spent).
  const unreachableRef = useLatest(onUpstreamUnreachable);
  // guacd's SFTP filesystem, announced once connected on a remote endpoint
  // that enabled it; never on any other session, where the transport's
  // requests just fail. One per mount, like the session.
  const files = useMemo(() => {
    let announce: (object: InstanceType<typeof Guacamole.Object>) => void = () => {};
    const transport = sftpFiles(new Promise((resolve) => (announce = resolve)));
    return { announce, transport };
  }, []);

  useImperativeHandle(ref, () => ({
    disconnect: () => clientRef.current?.disconnect(),
    setClipboard: (direction, enabled) => {
      tunnelRef.current?.sendMessage('', 'waas-clipboard', direction, enabled ? '1' : '0');
    },
    sendClipboard: (text) => clipboard.sendClipboard(text, true),
    readSessionId: () => result.sessionId,
    files: files.transport,
  }));

  useEffect(() => {
    const container = containerRef.current;
    const displayHost = displayRef.current;
    if (!container || !displayHost) return;

    const params = new URLSearchParams({
      token: result.connectionToken,
      width: String(container.clientWidth || window.innerWidth),
      height: String(container.clientHeight || window.innerHeight),
      dpi: '96',
      // Auto keyboard layout (client display characteristic): wwt uses
      // it as the RDP server-layout default unless the template/user
      // set one explicitly.
      layout: detectServerLayout(),
    });
    const tunnel = new Guacamole.WebSocketTunnel(`/ws?${params.toString()}`);
    const client = new Guacamole.Client(tunnel);
    tunnelRef.current = tunnel;
    clientRef.current = client;

    const rescale = () => {
      const display = client.getDisplay();
      const w = display.getWidth();
      const h = display.getHeight();
      if (w > 0 && h > 0) {
        display.scale(Math.min(container.clientWidth / w, container.clientHeight / h));
      }
    };

    // The remote size can change without a pane resize — guacd's first
    // `size` instruction (width/height are 0 until then,
    // see rescale() above) or a server-side RandR resize — so the
    // display's own resize hook must rescale too, not only the
    // ResizeObserver wired further down.
    client.getDisplay().onresize = rescale;

    // The library follows an error with disconnect(), whose DISCONNECTED
    // must not overwrite `failed` (the pane's retry and message hang on it).
    let failed = false;
    let over = false;
    const fail = () => {
      failed = true;
      over = true;
      onStateChange('failed');
    };

    // Connected is the first frame drawn, not the library's CONNECTED state:
    // that one comes before the frame's images are decoded.
    let shown = false;
    client.onsync = () => {
      if (shown) return;
      const display = client.getDisplay();
      display.flush(() => {
        // The size too waits for the images: read here, not before the flush.
        if (over || shown || display.getWidth() === 0) return;
        shown = true;
        onStateChange('connected');
        rescale();
        // Prime the desktop with the current local clipboard, so the
        // first in-session Ctrl+V pastes what the user last copied.
        clipboard.syncFromSystem();
        // Not before: while it connects, Tab must reach the loader's Back.
        if (autoFocus) container.focus();
      });
    };
    client.onstatechange = (clientState) => {
      if (clientState !== STATE_DISCONNECTED) return;
      over = true;
      if (!failed) onStateChange('disconnected');
    };
    // Only a guacd `error` instruction speaks for the desktop host.
    client.onerror = (status) => {
      if (UPSTREAM_UNREACHABLE_CODES.includes(status.code)) unreachableRef.current?.();
      fail();
    };
    // A refusal before the WebSocket upgrade (proxy 401/409/502) only
    // reaches the tunnel, then closes it. Its status is the library's
    // guess from the close code, never a cause.
    tunnel.onerror = fail;
    // Guacamole.Client never watches its tunnel: a socket that closes
    // without a guacd disconnect/error instruction would leave it
    // CONNECTED on a frozen display. A dropped socket (proxy gone, network
    // drop) errors first, so it already reads `failed` above; this is the
    // backstop for a close without any error. Disconnecting the client
    // reports DISCONNECTED (unless failed) and stops its keep-alive.
    tunnel.onstatechange = (tunnelState) => {
      if (tunnelState === TUNNEL_CLOSED) client.disconnect();
    };

    // Clipboard wiring (both directions + paste/focus listeners) lives
    // in the hook; the echo-guard state survives reconnects there.
    clipboard.attach(client, container);
    client.onfilesystem = files.announce;
    // The library drops the ack of a stream it has ended, which an SFTP
    // upload waits for. Handed over before the library handles it: the ack
    // that makes an upload end its stream is not the ack of that end.
    const handle = tunnel.oninstruction;
    tunnel.oninstruction = (opcode, args) => {
      if (opcode === 'ack') files.transport.ack(Number(args[0]), Number(args[2]));
      handle?.(opcode, args);
    };

    displayHost.appendChild(client.getDisplay().getElement());
    client.connect();

    const mouse = new Guacamole.Mouse(displayHost);
    // The display is scaled to fit the pane: pointer coordinates are in
    // scaled pixels and must be mapped back to desktop pixels.
    const sendMouse = (mouseState: InstanceType<typeof Guacamole.Mouse.State>) => {
      const scale = client.getDisplay().getScale() || 1;
      client.sendMouseState(
        new Guacamole.Mouse.State(
          mouseState.x / scale,
          mouseState.y / scale,
          mouseState.left,
          mouseState.middle,
          mouseState.right,
          mouseState.up,
          mouseState.down,
        ),
      );
    };
    mouse.onmousedown = (mouseState) => {
      container.focus();
      sendMouse(mouseState);
    };
    mouse.onmouseup = sendMouse;
    mouse.onmousemove = sendMouse;

    // Keyboard bound to the pane, not the document: only the focused
    // pane types into its desktop.
    const keyboard = new Guacamole.Keyboard(container);
    // The remap is read per keystroke (an edit applies on the next key,
    // no reconnect); a key is released as what it was pressed as, so a
    // table change mid-press cannot leave a key stuck on the desktop.
    const pressed = new Map<number, number>();
    keyboard.onkeydown = (keysym) => {
      const sent = remapKeysym(keysym, useAuthStore.getState().user?.preferences?.keyRemap);
      pressed.set(keysym, sent);
      client.sendKeyEvent(1, sent);
    };
    keyboard.onkeyup = (keysym) => {
      const sent =
        pressed.get(keysym) ??
        remapKeysym(keysym, useAuthStore.getState().user?.preferences?.keyRemap);
      pressed.delete(keysym);
      client.sendKeyEvent(0, sent);
    };

    // The key-ups go elsewhere once the pane loses the keyboard (Ctrl+Alt+M
    // moves it to the session menu): a held key would repeat on the desktop.
    const releaseKeys = () => keyboard.reset();
    container.addEventListener('blur', releaseKeys);

    // CSS rescale on every event; the SERVER-side resize (exec of
    // waas-resize in the pod) is debounced and self-gated to
    // in-cluster vnc — rdp/kasmvnc/remote never call the endpoint.
    sessionResize.attach(container, {
      workspaceId,
      kind,
      protocol: result.protocol,
      onResize: rescale,
    });

    return () => {
      over = true;
      sessionResize.detach();
      clipboard.detach();
      container.removeEventListener('blur', releaseKeys);
      // Release held keys on the desktop (and stop their auto-repeat) while the handlers are still bound.
      keyboard.reset();
      keyboard.onkeydown = null;
      keyboard.onkeyup = null;
      // The Mouse's DOM listeners stay on the long-lived display host:
      // unbind its handlers so a dead session's clicks go nowhere.
      mouse.onmousedown = null;
      mouse.onmouseup = null;
      mouse.onmousemove = null;
      // A teardown is not a session event: disconnect() reports
      // DISCONNECTED synchronously, which must not reach the pane (dev
      // StrictMode remounts the viewer, a reconnect re-runs the attempt).
      client.onstatechange = null;
      client.onsync = null;
      client.onerror = null;
      tunnel.onerror = null;
      client.disconnect();
      tunnelRef.current = null;
      clientRef.current = null;
      displayHost.replaceChildren();
    };
  }, [
    result,
    workspaceId,
    kind,
    containerRef,
    displayRef,
    clipboard,
    onStateChange,
    unreachableRef,
    autoFocus,
    sessionResize,
    files,
  ]);

  return null;
});
