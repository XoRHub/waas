import {
  lazy,
  Suspense,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  consumeSelkiesReloadMarker,
  endSelkiesOnPageHide,
  selkiesBootstrapURL,
  selkiesEndPath,
} from '@/lib/selkies';
import { useTranslation } from 'react-i18next';
import Guacamole from 'guacamole-common-js';
import { useClipboardBridge } from '@/hooks/useClipboardBridge';
import { useSessionResize } from '@/hooks/useSessionResize';
import { api, ApiError } from '@/lib/api';
import { refreshKasmCookie, tokenTTL } from '@/lib/kasmCookie';
import { detectServerLayout } from '@/lib/keyboard';
import { useAuthStore } from '@/stores/authStore';
import type { ConnectResult, SessionCapabilities, WorkspaceConnectionPrefs } from '@/types';

const SelkiesViewer = lazy(() => import('./SelkiesViewer'));

export type ConnectionState = 'connecting' | 'connected' | 'viewer' | 'disconnected' | 'failed';

// Guacamole.Client state 3 = CONNECTED, 5 = DISCONNECTED.
const STATE_CONNECTED = 3;
const STATE_DISCONNECTED = 5;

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

export interface DesktopPaneHandle {
  disconnect: () => void;
  /** Tear down and re-open the session (applies reconnect-scoped params). */
  reconnect: () => void;
  /** Live clipboard toggle, enforced by wwt (clamped to the policy grant). */
  setClipboard: (direction: 'copy' | 'paste', enabled: boolean) => void;
  /** Push text to the desktop clipboard (overlay manual fallback). */
  sendClipboard: (text: string) => void;
  /** Last text the desktop clipboard sent us (overlay manual fallback). */
  readRemoteClipboard: () => string;
  /** KasmVNC only: video quality preset (the client's video_quality). */
  setQuality: (level: number) => void;
  readQuality: () => number;
  /** KasmVNC only: the live session id (null off the kasm path) — the
   *  overlay's Files section addresses /kasm/{id}/waas/… with it. */
  readSessionId: () => string | null;
}

/**
 * One embedded remote desktop. Keyboard input is scoped to the pane (the
 * container grabs focus on click), so several panes can coexist in a split
 * view without fighting over keystrokes. The desktop image is scaled to
 * fit the pane and re-scaled when the pane is resized or the remote
 * desktop size changes.
 */
export const DesktopPane = forwardRef<
  DesktopPaneHandle,
  {
    workspaceId: string;
    /** 'remote' targets a registered out-of-cluster machine. */
    kind?: 'workspace' | 'remote';
    /** Saved protocol/params override; defaults to the profile preference. */
    connection?: WorkspaceConnectionPrefs;
    onStateChange?: (state: ConnectionState) => void;
    /** Reports what the session token actually allows (overlay toggles). */
    onCapabilities?: (caps: SessionCapabilities) => void;
    autoFocus?: boolean;
    hasVNC?: boolean;
  }
>(function DesktopPane(
  { workspaceId, kind = 'workspace', connection, onStateChange, onCapabilities, autoFocus, hasVNC },
  ref,
) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<HTMLDivElement>(null);
  const tunnelRef = useRef<InstanceType<typeof Guacamole.WebSocketTunnel> | null>(null);
  const clientRef = useRef<InstanceType<typeof Guacamole.Client> | null>(null);
  // Clipboard echo-guard state lives in the hook and survives reconnects;
  // the effect binds it to the live client via attach().
  const clipboard = useClipboardBridge();
  const sessionResize = useSessionResize();
  const [state, setState] = useState<ConnectionState>('connecting');
  // RFC 7807 detail of a failed /connect call — the api-server explains
  // WHY (quota, policy, phase); swallowing it left users with a bare
  // "connection failed".
  const [failDetail, setFailDetail] = useState<string | null>(null);
  const [canUseVNC, setCanUseVNC] = useState(false);
  // kasm: the session ended on the client's own idle timeout.
  const [idle, setIdle] = useState(false);
  // kasmvnc sessions embed KasmVNC's own web client instead of the guac
  // canvas: wwt reverse-proxies the whole app under /kasm/{session}.
  const [selkies, setSelkies] = useState<{
    id: string;
    zone: string;
    grant: string;
    clipboard: { copy: boolean; paste: boolean };
    display: { autoResize: boolean; multiScreen: boolean };
  } | null>(null);
  const selkiesSession = useRef<string | null>(null);
  const endSelkies = useCallback(
    async (id: string) => {
      await api.post<void>(selkiesEndPath(workspaceId, id));
    },
    [workspaceId],
  );
  const [kasmUrl, setKasmUrl] = useState<string | null>(null);
  const kasmActiveRef = useRef(false);
  const kasmSessionRef = useRef<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const kasmCapsRef = useRef<SessionCapabilities | undefined>(undefined);
  // The client's own default preset (medium); handed over on every
  // (re)connect so a reconnect keeps the user's choice.
  const kasmQualityRef = useRef(2);
  // Bumping the generation re-runs the connection effect: that IS the
  // reconnect (used by the overlay to apply reconnect-scoped params).
  const [generation, setGeneration] = useState(0);
  const [fallbackWorkspace, setFallbackWorkspace] = useState<string | null>(null);
  const prefs = useAuthStore((s) => s.user?.preferences?.workspaceSettings?.[workspaceId]);
  // The protocol CHOICE is a preference for both kinds (that's what the
  // quick-switch writes). Params only travel for in-cluster workspaces —
  // remote params live server-side on the chosen endpoint.
  const effective =
    connection ??
    (kind === 'workspace' ? prefs : prefs?.protocol ? { protocol: prefs.protocol } : undefined);
  // The connection must not restart when unrelated preferences change.
  const fallbackVNC = fallbackWorkspace === workspaceId;
  const effectiveJSON = JSON.stringify(fallbackVNC ? { protocol: 'vnc' } : (effective ?? {}));
  const useVNC = () => setFallbackWorkspace(workspaceId);

  const setBoth = useCallback(
    (s: ConnectionState) => {
      setState(s);
      onStateChange?.(s);
    },
    [onStateChange],
  );

  // Unmounting the iframe closes its WebSocket (the client disconnects
  // cleanly on unload): that is the kasm session's disconnect. Reconnect
  // = generation bump, which also mints a fresh token past its expiry.
  const endKasm = useCallback(
    (s: ConnectionState) => {
      kasmActiveRef.current = false;
      kasmSessionRef.current = null;
      setKasmUrl(null);
      setBoth(s);
    },
    [setBoth],
  );

  // The client only trusts messages from its parent window; same origin
  // either way (wwt serves it under /kasm/), so never post to '*'.
  const postToKasm = (action: string, value: unknown) =>
    iframeRef.current?.contentWindow?.postMessage({ action, value }, window.location.origin);

  useImperativeHandle(ref, () => ({
    disconnect: () => {
      if (selkiesSession.current) {
        const id = selkiesSession.current;
        selkiesSession.current = null;
        setSelkies(null);
        void endSelkies(id).catch(() => undefined);
        setBoth('disconnected');
        return;
      }
      if (kasmActiveRef.current) {
        endKasm('disconnected');
        return;
      }
      clientRef.current?.disconnect();
    },
    reconnect: () => {
      if (selkiesSession.current) void reconnectSelkies();
      else setGeneration((g) => g + 1);
    },
    setClipboard: (direction, enabled) => {
      tunnelRef.current?.sendMessage('', 'waas-clipboard', direction, enabled ? '1' : '0');
    },
    sendClipboard: (text) => {
      if (!kasmActiveRef.current) {
        clipboard.sendClipboard(text, true);
      } else if (kasmCapsRef.current?.clipboardPaste) {
        postToKasm('clipboardsnd', text);
      }
    },
    readRemoteClipboard: () => clipboard.readRemoteClipboard(),
    setQuality: (level) => {
      kasmQualityRef.current = level;
      postToKasm('setvideoquality', level);
    },
    readQuality: () => kasmQualityRef.current,
    readSessionId: () => kasmSessionRef.current,
  }));

  const reconnectSelkies = async () => {
    const id = selkiesSession.current;
    if (id) {
      try {
        await endSelkies(id);
      } catch {
        setBoth('failed');
        return;
      }
      if (selkiesSession.current !== id) return;
      selkiesSession.current = null;
      setSelkies(null);
    }
    setGeneration((g) => g + 1);
  };

  useEffect(() => {
    const container = containerRef.current;
    const displayHost = displayRef.current;
    if (!workspaceId || !container || !displayHost) {
      return;
    }
    const conn = JSON.parse(effectiveJSON) as WorkspaceConnectionPrefs;
    let client: InstanceType<typeof Guacamole.Client> | null = null;
    let keyboard: InstanceType<typeof Guacamole.Keyboard> | null = null;
    let kasmRefresh: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let viewerSession: string | null = null;
    setCanUseVNC(hasVNC === true && kind === 'workspace' && conn.protocol === 'selkies');
    // Each (re)connect attempt starts clean: a later guac-level failure
    // must not resurface a stale API detail, and a Retry from the
    // failed/closed screen must read as connecting (this runs after the
    // previous attempt's cleanup, so it also wins over the 'disconnected'
    // a guac client reports while being torn down).
    setFailDetail(null);
    setIdle(false);
    setBoth('connecting');

    // Messages from the KasmVNC client (same-origin iframe). Anything not
    // posted by THIS pane's iframe document is ignored: another pane, a
    // popup or a foreign origin must not drive this session.
    const onKasmMessage = (e: MessageEvent) => {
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
        setIdle(action === 'idle_session_timeout');
        endKasm('disconnected');
      } else if (next) {
        setBoth(next);
        if (next === 'connected' && autoFocus) iframeRef.current?.focus();
      } else if (
        action === 'clipboardrx' &&
        typeof value === 'string' &&
        kasmCapsRef.current?.clipboardCopy
      ) {
        clipboard.receive(value);
      }
    };

    const rescale = () => {
      if (!client) return;
      const display = client.getDisplay();
      const w = display.getWidth();
      const h = display.getHeight();
      if (w > 0 && h > 0) {
        display.scale(Math.min(container.clientWidth / w, container.clientHeight / h));
      }
    };

    const onPageHide = (event: PageTransitionEvent) => {
      // A hard reload can skip React cleanup. End only the viewer actually
      // issued to this pane; a frozen BFCache page retains its normal state.
      if (
        !event.persisted &&
        !cancelled &&
        viewerSession &&
        selkiesSession.current === viewerSession
      ) {
        endSelkiesOnPageHide(workspaceId, viewerSession);
      }
    };
    if (kind === 'workspace') window.addEventListener('pagehide', onPageHide);

    const connect = async () => {
      let result: ConnectResult;
      try {
        const body: Record<string, unknown> = {};
        if (conn.protocol) body.protocol = conn.protocol;
        if (conn.params && Object.keys(conn.params).length > 0) body.params = conn.params;
        const connectPath =
          kind === 'remote'
            ? `/api/v1/remote-workspaces/${workspaceId}/connect`
            : `/api/v1/workspaces/${workspaceId}/connect`;
        const recover =
          kind === 'workspace' &&
          (!conn.protocol || conn.protocol === 'selkies') &&
          consumeSelkiesReloadMarker(workspaceId);
        const start = () =>
          api.post<ConnectResult>(connectPath, Object.keys(body).length > 0 ? body : undefined);
        // Only wait briefly for this tab's pagehide request to finish.
        // Neither retries nor the marker can revoke another viewer's grant.
        const pauses = [200, 400, 800, 1200, 1500];
        let index = 0;
        for (;;) {
          try {
            result = (await start()).data;
            break;
          } catch (error) {
            if (
              !recover ||
              !(error instanceof ApiError) ||
              error.problem.status !== 409 ||
              !error.message.startsWith('Selkies') ||
              index >= pauses.length ||
              cancelled
            )
              throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, pauses[index++]));
            if (cancelled) return;
          }
        }
      } catch (e) {
        if (!cancelled) {
          const detail = e instanceof ApiError ? e.message : null;
          if (hasVNC === true && kind === 'workspace' && detail?.startsWith('Selkies'))
            setCanUseVNC(true);
          setFailDetail(detail);
          setBoth('failed');
        }
        return;
      }
      if (result.protocol === 'selkies') {
        if (!cancelled) setCanUseVNC(result.selkies?.vncFallback === true);
        viewerSession = result.sessionId;
        if (cancelled) {
          void endSelkies(result.sessionId).catch(() => undefined);
          return;
        }
        try {
          // A separately configured, same-origin trust anchor: do not
          // send the bootstrap grant to a URL chosen by the response.
          const settings = await fetch('/waas-viewer-zone', {
            credentials: 'same-origin',
            cache: 'no-store',
          });
          const zone = settings.ok ? await settings.text() : '';
          if (
            !result.selkies ||
            selkiesBootstrapURL(result.sessionId, zone)?.href !== result.selkies.bootstrapUrl ||
            !/^[A-Za-z0-9_-]{43}$/.test(result.selkies.grant) ||
            location.protocol !== 'https:' ||
            location.hostname === zone ||
            location.hostname.endsWith('.' + zone)
          )
            throw new Error('Untrusted viewer origin');
          if (cancelled) return;
          if (result.capabilities) onCapabilities?.(result.capabilities);
          selkiesSession.current = result.sessionId;
          setSelkies({
            id: result.sessionId,
            zone,
            grant: result.selkies.grant,
            clipboard: {
              copy: result.capabilities?.clipboardCopy === true,
              paste: result.capabilities?.clipboardPaste === true,
            },
            display: {
              autoResize: result.capabilities?.selkiesAutoResize === true,
              multiScreen: result.capabilities?.selkiesMultiScreen === true,
            },
          });
          setBoth('viewer');
          // The embedded client renders its own stream lifecycle. At
          // this point only the portal launch has been authorized.
        } catch {
          void endSelkies(result.sessionId).catch(() => undefined);
          if (!cancelled) setBoth('failed');
        }
        return;
      }
      if (cancelled) return;
      if (result.capabilities) onCapabilities?.(result.capabilities);

      if (result.protocol === 'kasmvnc') {
        // KasmVNC ships its own web client; wwt reverse-proxies the app
        // (assets + WebSocket) under /kasm/{session}. The client builds
        // its WebSocket URL from the origin ROOT, so the proxied path is
        // handed over as a query setting. The token authenticates the
        // first request; wwt answers with a session-scoped cookie that
        // covers the page's asset and WebSocket requests.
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
          path: `kasm/${result.sessionId}/websockify`,
          video_quality: String(kasmQualityRef.current),
          token: result.connectionToken,
        });
        kasmCapsRef.current = result.capabilities;
        window.addEventListener('message', onKasmMessage);
        kasmActiveRef.current = true;
        kasmSessionRef.current = result.sessionId;
        setKasmUrl(`/kasm/${result.sessionId}/vnc.html?${q.toString()}`);

        // That cookie IS the token, and the desktop outlives its TTL:
        // re-set it at half-life for as long as the session is up, so
        // the client's own auto-reconnect and the Files routes keep
        // authenticating. A failed refresh is retried at the next tick;
        // a session that ended underneath (endKasm) stops the loop.
        let ttl = tokenTTL(result.connectionToken);
        const refreshCookie = async () => {
          if (cancelled || !kasmActiveRef.current) return;
          try {
            ttl = await refreshKasmCookie(workspaceId, result.sessionId);
          } catch {
            // retried at the next tick
          }
          if (!cancelled && kasmActiveRef.current) {
            kasmRefresh = setTimeout(refreshCookie, Math.max(ttl / 2, KASM_REFRESH_MIN_MS));
          }
        };
        kasmRefresh = setTimeout(refreshCookie, Math.max(ttl / 2, KASM_REFRESH_MIN_MS));
        return;
      }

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
      client = new Guacamole.Client(tunnel);
      tunnelRef.current = tunnel;
      clientRef.current = client;

      // The remote size can change without a pane resize — guacd's first
      // `size` instruction (width/height are still 0 at STATE_CONNECTED,
      // see rescale() above) or a server-side RandR resize — so the
      // display's own resize hook must rescale too, not only the
      // ResizeObserver wired further down.
      client.getDisplay().onresize = rescale;

      client.onstatechange = (clientState) => {
        if (clientState === STATE_CONNECTED) {
          setBoth('connected');
          rescale();
          // Prime the desktop with the current local clipboard, so the
          // first in-session Ctrl+V pastes what the user last copied.
          clipboard.syncFromSystem();
        }
        if (clientState === STATE_DISCONNECTED) {
          setBoth('disconnected');
        }
      };
      client.onerror = () => setBoth('failed');

      // Clipboard wiring (both directions + paste/focus listeners) lives
      // in the hook; the echo-guard state survives reconnects there.
      clipboard.attach(client, container);

      displayHost.appendChild(client.getDisplay().getElement());
      client.connect();

      const mouse = new Guacamole.Mouse(displayHost);
      // The display is scaled to fit the pane: pointer coordinates are in
      // scaled pixels and must be mapped back to desktop pixels.
      const sendMouse = (mouseState: InstanceType<typeof Guacamole.Mouse.State>) => {
        if (!client) return;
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
      keyboard = new Guacamole.Keyboard(container);
      keyboard.onkeydown = (keysym) => client?.sendKeyEvent(1, keysym);
      keyboard.onkeyup = (keysym) => client?.sendKeyEvent(0, keysym);

      // CSS rescale on every event; the SERVER-side resize (exec of
      // waas-resize in the pod) is debounced and self-gated to
      // in-cluster vnc/rdp — kasmvnc/remote never call the endpoint.
      sessionResize.attach(container, {
        workspaceId,
        kind,
        protocol: result.protocol,
        onResize: rescale,
      });
      if (autoFocus) container.focus();
    };

    void connect();

    return () => {
      cancelled = true;
      clearTimeout(kasmRefresh);
      if (viewerSession) {
        if (selkiesSession.current === viewerSession) selkiesSession.current = null;
        setSelkies(null);
        void endSelkies(viewerSession).catch(() => undefined);
      }
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('message', onKasmMessage);
      sessionResize.detach();
      clipboard.detach();
      if (keyboard) {
        keyboard.onkeydown = null;
        keyboard.onkeyup = null;
      }
      client?.disconnect();
      tunnelRef.current = null;
      clientRef.current = null;
      // Unmounting the iframe closes the KasmVNC WebSocket: that is the
      // kasm session's disconnect.
      kasmActiveRef.current = false;
      kasmSessionRef.current = null;
      setKasmUrl(null);
      displayHost.replaceChildren();
    };
  }, [
    workspaceId,
    kind,
    effectiveJSON,
    onStateChange,
    onCapabilities,
    autoFocus,
    generation,
    setBoth,
    endKasm,
    endSelkies,
    clipboard,
    sessionResize,
    hasVNC,
  ]);

  return (
    <div
      ref={containerRef}
      // A remote-desktop surface: focusable on purpose (keyboard input
      // is forwarded to the desktop) — role application tells assistive
      // tech that keys are consumed here, not by the page. isolate: the
      // status overlay's z-index stays inside the pane, under the page's
      // own controls (Retry).
      role="application"
      tabIndex={0}
      className="relative isolate h-full w-full overflow-hidden bg-black outline-none focus:ring-1 focus:ring-blue-500/60"
    >
      <div ref={displayRef} className={state === 'connected' ? 'h-full w-full' : 'hidden'} />
      {selkies && (
        <div className="absolute inset-0">
          <Suspense
            fallback={<p role="status">{t('connect.selkiesOpening', 'Opening Selkies…')}</p>}
          >
            <SelkiesViewer
              key={selkies.id}
              sessionID={selkies.id}
              streamingZone={selkies.zone}
              bootstrapGrant={selkies.grant}
              clipboard={selkies.clipboard}
              display={selkies.display}
              onReconnect={() => void reconnectSelkies()}
              onUseVNC={canUseVNC ? useVNC : undefined}
              labels={{
                viewer: t('connect.selkiesViewer', 'Selkies desktop'),
                opening: t('connect.selkiesOpening', 'Opening Selkies…'),
                failed: t('connect.selkiesFailed', 'Selkies viewer unavailable'),
                reconnect: t('connect.selkiesReconnect', 'Reconnect'),
                useVNC: t('connect.selkiesVncFallback', 'Use VNC'),
                settings: t('connect.selkiesSettings', 'Settings'),
                viewport: t('connect.selkiesViewport', 'Viewport size'),
                autoResize: t(
                  'connect.selkiesAutoResize',
                  'The remote desktop can resize automatically.',
                ),
                fixedResolution: t('connect.selkiesFixedResolution', 'Remote resolution is fixed.'),
                secondDisplay: t(
                  'connect.selkiesSecondDisplay',
                  'Use the Selkies display menu to open a second monitor.',
                ),
                fit: t('connect.selkiesFit', 'Fit to window'),
                nativeSize: t('connect.selkiesNativeSize', '1920 × 1080 viewport'),
                fullscreen: t('connect.selkiesEnterFullscreen', 'Enter fullscreen'),
                leaveFullscreen: t('connect.selkiesExitFullscreen', 'Exit fullscreen'),
                fullscreenFailed: t(
                  'connect.selkiesFullscreenFailed',
                  'Fullscreen is unavailable.',
                ),
                clipboardCopy: t('overlay.clipboardCopy'),
                clipboardPaste: t('overlay.clipboardPaste'),
                allowed: t('overlay.clipboardAllowed'),
                blocked: t('connect.selkiesClipboardBlocked', 'Blocked'),
                clipboardPolicy: t(
                  'overlay.clipboardSelkies',
                  'Use the viewer’s Clipboard panel for the directions this workspace allows.',
                ),
              }}
            />
          </Suspense>
        </div>
      )}
      {kasmUrl && (
        // Never hidden: the client sizes the remote desktop (resize=remote)
        // from the pane's real dimensions and focuses itself on connect,
        // which fails on a visibility:hidden document. The status text
        // below covers it until 'connected'.
        <iframe
          ref={iframeRef}
          src={kasmUrl}
          title={t('connect.desktopFrame', 'Remote desktop')}
          className="absolute inset-0 h-full w-full border-0"
          onLoad={(e) => {
            const frame = e.currentTarget;
            // The client reports its own state (connection_state). A page
            // without the client's container is an error page instead:
            // wwt refusing the request (expired token, ended session) or
            // an ingress 502/503.
            if (!frame.contentDocument?.getElementById('noVNC_container')) {
              endKasm('failed');
              return;
            }
            // Bound to this document's window: it dies with it, and the
            // next load (reload, disconnected.html) binds the new one.
            frame.contentWindow?.addEventListener('keydown', forwardKey, true);
          }}
        />
      )}
      {!selkies && state !== 'connected' && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black text-sm text-white">
          <p>
            {state === 'connecting' && t('connect.connecting')}
            {state === 'disconnected' && t(idle ? 'connect.idleTimeout' : 'connect.disconnected')}
            {state === 'failed' && t('connect.failed')}
          </p>
          {state === 'failed' && canUseVNC && (
            <button type="button" onClick={useVNC}>
              {t('connect.selkiesVncFallback', 'Use VNC')}
            </button>
          )}
          {state === 'failed' && failDetail && (
            <p className="max-w-md px-4 text-center text-xs text-slate-400">{failDetail}</p>
          )}
        </div>
      )}
    </div>
  );
});
