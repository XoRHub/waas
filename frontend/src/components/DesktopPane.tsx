import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionState, ViewerHandle } from '@/components/viewers/types';
import type { FilesTransport } from '@/lib/sessionFiles';
import { useClipboardBridge } from '@/hooks/useClipboardBridge';
import { api, ApiError } from '@/lib/api';
import { connectionKey } from '@/lib/connectionKey';
import { viewerComponentFor } from '@/components/viewers/viewerComponents';
import { watchActivity } from '@/components/viewers/activity';
import { SessionLoader, type SessionLoaderLook } from '@/components/SessionLoader';
import { WarningList } from '@/components/WarningList';
import { useAuthStore } from '@/stores/authStore';
import type { ConnectResult, SessionCapabilities, WorkspaceConnectionPrefs } from '@/types';

export type { ConnectionState };

// How long before the idle disconnect the pane warns.
const IDLE_WARNING_MS = 60_000;

const LOADER_PHASES = {
  connecting: 'busy',
  connected: 'done',
  disconnected: 'off',
  failed: 'error',
} as const;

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
  /** Calls `onChange` at each such text; returns the stop function. */
  watchRemoteClipboard: (onChange: () => void) => () => void;
  /** The live session id (null where the viewer has no portal-side
   *  route, or before it connected) — the overlay's Files section
   *  addresses the session's waas-agent with it. */
  readSessionId: () => string | null;
  /** The live viewer's own file transport (guacd's SFTP, which a remote
   *  endpoint may enable); null where the viewer has none. */
  readFiles: () => FilesTransport | null;
  /** Input outside the pane that belongs to its session (the session
   *  menu, an upload in progress): feeds the pane's idle timer. */
  markActive: () => void;
  /** Hands the keyboard to the desktop. */
  focusDesktop: () => void;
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
    /** The viewer's cause for a `failed`: the desktop host did not answer.
     *  Never raised for a failed /connect call, which does not dial it. */
    onUpstreamUnreachable?: () => void;
    /** Reports what the session token actually allows (overlay toggles)
     *  and the protocol /connect answered, which the session menu follows
     *  (the preference may name another). */
    onCapabilities?: (caps: SessionCapabilities, protocol: string) => void;
    autoFocus?: boolean;
    /** The session's sound is on (the session menu's switch). */
    sound?: boolean;
    /** The page keeps the loader up a little longer than the connection. */
    hold?: boolean;
    /** What the page adds to the loader, its buttons included. */
    loader?: SessionLoaderLook;
  }
>(function DesktopPane(
  {
    workspaceId,
    kind = 'workspace',
    connection,
    onStateChange,
    onUpstreamUnreachable,
    onCapabilities,
    autoFocus,
    sound,
    hold,
    loader,
  },
  ref,
) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ViewerHandle>(null);
  // Clipboard echo-guard state lives in the hook and survives reconnects;
  // the viewer binds it to its live client via attach().
  const clipboard = useClipboardBridge();
  const [state, setState] = useState<ConnectionState>('connecting');
  // RFC 7807 detail of a failed /connect call — the api-server explains
  // WHY (quota, policy, phase); swallowing it left users with a bare
  // "connection failed". Also a viewer's own reason for an ended session.
  const [failDetail, setFailDetail] = useState<string | null>(null);
  // The session ended for inactivity (the policy's bound, or the
  // client's own idle timeout).
  const [idle, setIdle] = useState(false);
  const lastActivity = useRef(0);
  const [idleWarning, setIdleWarning] = useState(false);
  // What /connect did not grant as asked (dropped parameters).
  const [warnings, setWarnings] = useState<string[]>([]);
  const markActive = useCallback(() => {
    lastActivity.current = Date.now();
    setIdleWarning(false);
  }, []);
  // Bumping the generation re-runs the connection effect: that IS the
  // reconnect (used by the overlay to apply reconnect-scoped params).
  const [generation, setGeneration] = useState(0);
  const prefs = useAuthStore((s) => s.user?.preferences?.workspaceSettings?.[workspaceId]);
  // The connection must not restart when unrelated preferences change.
  const effectiveJSON = connectionKey(prefs, kind, connection);
  // Identity of one connection attempt: it changes exactly when the
  // connection effect re-runs (it is one of its deps). The viewer is
  // rendered only for the attempt that mounted it, so it unmounts in the
  // very commit that re-runs the effect: its teardown (keys released,
  // tunnel or iframe closed) precedes the new /connect, and no report of
  // it can land after the new attempt's 'connecting'.
  const attempt = useMemo(
    () => [workspaceId, kind, effectiveJSON, onStateChange, onCapabilities, autoFocus, generation],
    [workspaceId, kind, effectiveJSON, onStateChange, onCapabilities, autoFocus, generation],
  );
  const [session, setSession] = useState<{
    attempt: unknown[];
    result: ConnectResult;
  } | null>(null);

  const setBoth = useCallback(
    (s: ConnectionState) => {
      setState(s);
      onStateChange?.(s);
    },
    [onStateChange],
  );

  // Unmounting the viewer is the session's disconnect. Reconnect =
  // generation bump, which also mints a fresh token past its expiry.
  const endSession = useCallback(
    (s: ConnectionState, endedIdle = false, detail?: string) => {
      setIdle(endedIdle);
      if (detail) setFailDetail(detail);
      setSession(null);
      setBoth(s);
    },
    [setBoth],
  );

  // A banner button or the session menu unmounts focused: hand the keyboard back to the desktop
  // (the viewer's iframe, whose page passes it on to what held it in the
  // client, else the pane guacd reads).
  const focusDesktop = () => {
    const container = containerRef.current;
    const desktop = container?.querySelector('iframe') ?? container;
    const from = document.activeElement;
    // Firefox drops the keys when the focus goes straight from an element of
    // this page to an iframe.
    if (from !== desktop && from instanceof HTMLElement) from.blur();
    desktop?.focus();
  };

  useImperativeHandle(ref, () => ({
    disconnect: () => viewerRef.current?.disconnect(),
    reconnect: () => setGeneration((g) => g + 1),
    setClipboard: (direction, enabled) => viewerRef.current?.setClipboard?.(direction, enabled),
    sendClipboard: (text) => viewerRef.current?.sendClipboard(text),
    // The bridge outlives the viewers: read it here.
    readRemoteClipboard: () => clipboard.readRemoteClipboard(),
    watchRemoteClipboard: clipboard.watchRemoteClipboard,
    readSessionId: () => viewerRef.current?.readSessionId?.() ?? null,
    readFiles: () => viewerRef.current?.files ?? null,
    markActive,
    focusDesktop,
  }));

  useEffect(() => {
    const container = containerRef.current;
    if (!workspaceId || !container) {
      return;
    }
    const conn = JSON.parse(effectiveJSON) as WorkspaceConnectionPrefs;
    let cancelled = false;
    // Each (re)connect attempt starts clean: a later guac-level failure
    // must not resurface a stale API detail, and a Retry from the
    // failed/closed screen must read as connecting (this runs after the
    // previous attempt's cleanup, so it also wins over the 'disconnected'
    // a guac client reports while being torn down).
    setFailDetail(null);
    setIdle(false);
    setWarnings([]);
    setBoth('connecting');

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
        const response = await api.post<ConnectResult>(
          connectPath,
          Object.keys(body).length > 0 ? body : undefined,
        );
        result = response.data;
        if (!cancelled) setWarnings(response.warnings ?? []);
      } catch (e) {
        if (!cancelled) {
          setFailDetail(e instanceof ApiError ? e.message : null);
          setBoth('failed');
        }
        return;
      }
      if (cancelled) return;
      if (result.capabilities) onCapabilities?.(result.capabilities, result.protocol);

      setSession({ attempt, result });
    };

    void connect();

    return () => {
      cancelled = true;
    };
  }, [
    attempt,
    workspaceId,
    kind,
    effectiveJSON,
    onStateChange,
    onCapabilities,
    autoFocus,
    generation,
    setBoth,
  ]);

  // The policy's bound on a session without input, whatever the
  // protocol. Absent, the pane never ends a session for inactivity.
  const idleAfterMs = (session?.result.capabilities?.idleDisconnectSeconds ?? 0) * 1000;
  useEffect(() => {
    const container = containerRef.current;
    if (!idleAfterMs || state !== 'connected' || !container) return;
    markActive();
    const unwatch = watchActivity(container, markActive);
    // Timestamps, not a countdown: a background tab throttles its timers.
    const tick = setInterval(() => {
      const left = lastActivity.current + idleAfterMs - Date.now();
      if (left <= 0) endSession('disconnected', true);
      else setIdleWarning(left <= IDLE_WARNING_MS);
    }, 1000);
    return () => {
      clearInterval(tick);
      unwatch();
      setIdleWarning(false);
    };
  }, [idleAfterMs, state, markActive, endSession]);

  const Viewer = session && viewerComponentFor(session.result.protocol);

  const shown = hold && state === 'connected' ? 'connecting' : state;
  const statusText =
    shown === 'connecting'
      ? t('connect.connecting')
      : shown === 'disconnected'
        ? t(idle ? 'connect.idleTimeout' : 'connect.disconnected')
        : shown === 'failed'
          ? t('connect.failed')
          : t('connect.connected');

  return (
    <>
      {/* Outside the pane, and before it: its buttons are not the desktop's,
          which captures Tab. */}
      <SessionLoader
        {...loader}
        phase={LOADER_PHASES[shown]}
        text={statusText}
        detail={failDetail}
        keepFocus={state === 'connected'}
      />
      <div
        ref={containerRef}
        // A remote-desktop surface: focusable on purpose (keyboard input
        // is forwarded to the desktop) — role application tells assistive
        // tech that keys are consumed here, not by the page. No Tab stop
        // under the loader: it captures Tab already. isolate: what a viewer
        // stacks stays inside the pane, under the page's own controls.
        role="application"
        tabIndex={state === 'connected' ? 0 : -1}
        className={`dark relative isolate h-full w-full overflow-hidden bg-black outline-none focus:ring-1 focus:ring-focus/60 ${
          shown === 'connected' ? 'session-desktop' : ''
        }`}
      >
        <div ref={displayRef} className={state === 'connected' ? 'h-full w-full' : 'hidden'} />
        {Viewer && session?.attempt === attempt && (
          <Viewer
            ref={viewerRef}
            result={session.result}
            workspaceId={workspaceId}
            kind={kind}
            containerRef={containerRef}
            displayRef={displayRef}
            clipboard={clipboard}
            onStateChange={setBoth}
            onUpstreamUnreachable={onUpstreamUnreachable}
            onEnd={endSession}
            onActivity={markActive}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the caller's opt-in, passed through
            autoFocus={autoFocus}
            sound={sound}
          />
        )}
      </div>
      {/* Outside the pane: its keys and pointer are not the desktop's (nor
          activity: a press that removed the warning would land its click on
          the desktop underneath). Above the connect warnings, and at the
          bottom so as not to cover them. */}
      {state === 'connected' && idleWarning && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- keeps focus where it is
        <div
          role="alert"
          onMouseDown={(e) => e.preventDefault()}
          className="dark absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-control bg-canvas/90 px-4 py-2 text-sm text-ink shadow"
        >
          <span>{t('connect.idleWarning')}</span>
          <button
            type="button"
            onClick={() => {
              focusDesktop();
              markActive();
            }}
            className="btn-primary px-2 py-1 text-xs"
          >
            {t('connect.idleStay')}
          </button>
        </div>
      )}
      {/* Below the top edge, where the session menu may have its handle. */}
      {state === 'connected' && warnings.length > 0 && (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- not an interaction: keeps focus where it is
        <div
          onMouseDown={(e) => e.preventDefault()}
          className="dark absolute top-8 left-1/2 z-20 max-h-1/2 w-max max-w-[min(28rem,90%)] -translate-x-1/2 overflow-y-auto rounded-control shadow-lg"
        >
          <WarningList
            title={t('connect.warnings')}
            warnings={warnings}
            onClose={() => {
              focusDesktop();
              setWarnings([]);
            }}
          />
        </div>
      )}
    </>
  );
});
