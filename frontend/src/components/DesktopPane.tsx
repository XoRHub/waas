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
import { GuacViewer } from '@/components/viewers/GuacViewer';
import { KasmVNCViewer } from '@/components/viewers/KasmVNCViewer';
import type { ConnectionState, ViewerHandle } from '@/components/viewers/types';
import { useClipboardBridge } from '@/hooks/useClipboardBridge';
import { api, ApiError } from '@/lib/api';
import { viewerFor } from '@/lib/viewers/registry';
import { useAuthStore } from '@/stores/authStore';
import type { ConnectResult, SessionCapabilities, WorkspaceConnectionPrefs } from '@/types';

export type { ConnectionState };

// The component of each viewer kind (4c-3 moves it into the registry).
const VIEWERS = { guacamole: GuacViewer, kasmvnc: KasmVNCViewer };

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
   *  overlay's Files section addresses /p/kasmvnc/{id}/waas/… with it. */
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
    /** Reports what the session token actually allows (overlay toggles)
     *  and the protocol /connect answered, which the session menu follows
     *  (the preference may name another). */
    onCapabilities?: (caps: SessionCapabilities, protocol: string) => void;
    autoFocus?: boolean;
  }
>(function DesktopPane(
  { workspaceId, kind = 'workspace', connection, onStateChange, onCapabilities, autoFocus },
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
  // "connection failed".
  const [failDetail, setFailDetail] = useState<string | null>(null);
  // The session ended on the client's own idle timeout.
  const [idle, setIdle] = useState(false);
  // The native quality preset (kasm's own default, medium); handed over on
  // every (re)connect so a reconnect keeps the user's choice.
  const qualityRef = useRef(2);
  // Bumping the generation re-runs the connection effect: that IS the
  // reconnect (used by the overlay to apply reconnect-scoped params).
  const [generation, setGeneration] = useState(0);
  const prefs = useAuthStore((s) => s.user?.preferences?.workspaceSettings?.[workspaceId]);
  // The protocol CHOICE is a preference for both kinds (that's what the
  // quick-switch writes). Params only travel for in-cluster workspaces —
  // remote params live server-side on the chosen endpoint.
  const effective =
    connection ??
    (kind === 'workspace' ? prefs : prefs?.protocol ? { protocol: prefs.protocol } : undefined);
  // The connection must not restart when unrelated preferences change.
  const effectiveJSON = JSON.stringify(effective ?? {});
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
    quality: number;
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
    (s: ConnectionState, endedIdle = false) => {
      setIdle(endedIdle);
      setSession(null);
      setBoth(s);
    },
    [setBoth],
  );

  useImperativeHandle(ref, () => ({
    disconnect: () => viewerRef.current?.disconnect(),
    reconnect: () => setGeneration((g) => g + 1),
    setClipboard: (direction, enabled) => viewerRef.current?.setClipboard?.(direction, enabled),
    sendClipboard: (text) => viewerRef.current?.sendClipboard(text),
    // The bridge outlives the viewers: read it here.
    readRemoteClipboard: () => clipboard.readRemoteClipboard(),
    setQuality: (level) => {
      qualityRef.current = level;
      viewerRef.current?.setQuality?.(level);
    },
    readQuality: () => qualityRef.current,
    readSessionId: () => viewerRef.current?.readSessionId?.() ?? null,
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
      } catch (e) {
        if (!cancelled) {
          setFailDetail(e instanceof ApiError ? e.message : null);
          setBoth('failed');
        }
        return;
      }
      if (cancelled) return;
      if (result.capabilities) onCapabilities?.(result.capabilities, result.protocol);

      setSession({ attempt, result, quality: qualityRef.current });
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

  const Viewer = session && VIEWERS[viewerFor(session.result.protocol).kind];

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
      {Viewer && session?.attempt === attempt && (
        <Viewer
          ref={viewerRef}
          result={session.result}
          workspaceId={workspaceId}
          kind={kind}
          containerRef={containerRef}
          displayRef={displayRef}
          clipboard={clipboard}
          quality={session.quality}
          onStateChange={setBoth}
          onEnd={endSession}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the caller's opt-in, passed through
          autoFocus={autoFocus}
        />
      )}
      {state !== 'connected' && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black text-sm text-white">
          <p>
            {state === 'connecting' && t('connect.connecting')}
            {state === 'disconnected' && t(idle ? 'connect.idleTimeout' : 'connect.disconnected')}
            {state === 'failed' && t('connect.failed')}
          </p>
          {state === 'failed' && failDetail && (
            <p className="max-w-md px-4 text-center text-xs text-slate-400">{failDetail}</p>
          )}
        </div>
      )}
    </div>
  );
});
