import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { useLocation, useParams, useViewTransitionState } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  DesktopPane,
  type ConnectionState,
  type DesktopPaneHandle,
} from '@/components/DesktopPane';
import { TargetLogo } from '@/components/SessionCard';
import { SessionLoader, type SessionLoaderLook } from '@/components/SessionLoader';
import { SessionOverlay } from '@/components/SessionOverlay';
import { useRemoteWorkspaces, useWakeRemoteWorkspace } from '@/hooks/useApi';
import { useLatest } from '@/hooks/useLatest';
import { useToPortal } from '@/hooks/usePortalTabs';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { useWorkspaceBoot } from '@/hooks/useWorkspaceBoot';
import { targetFromRemote, type SessionTarget } from '@/lib/target';
import type { RemoteWorkspace, SessionCapabilities } from '@/types';

// After a Wake-on-LAN, how long to let a remote machine boot before the
// automatic connection retry.
const WOL_BOOT_WAIT_MS = 20_000;

// How long the small screen stays when a card opens into it: long enough to be
// seen, even if the desktop answers at once.
const HOLD_MS = 1250;

// Full-screen single-desktop view. The split view (/view) reuses the same
// DesktopPane with several workspaces side by side. kind="remote" drives
// a registered out-of-cluster machine through the same pane.
export function ConnectPage({ kind = 'workspace' }: { kind?: 'workspace' | 'remote' }) {
  const { id } = useParams<{ id: string }>();
  // Only on the way in from a card, which asks for a transition where the
  // browser and the user allow one.
  const [held, setHeld] = useState(useViewTransitionState(useLocation().pathname));
  useEffect(() => {
    const timer = setTimeout(() => setHeld(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!id) return null;
  if (kind === 'remote') {
    return <RemoteConnect id={id} held={held} />;
  }
  return <WorkspaceConnect id={id} held={held} />;
}

// Back to the portal, on the tab of what was opened: the opening morph,
// backwards.
function useBack(kind: SessionTarget['kind']) {
  const toPortal = useToPortal();
  return () => toPortal(kind === 'remote' ? 'remote' : undefined);
}

function OpenedLogo({ target }: { target: SessionTarget }) {
  return <TargetLogo target={target} protocol={useProtocolSwitch(target).active} />;
}
const lookOf = (target: SessionTarget): SessionLoaderLook => ({
  name: target.displayName,
  logo: <OpenedLogo target={target} />,
});

// RemoteConnect drives an external machine. If the machine does not
// answer and has a MAC address, it tries Wake-on-LAN once, waits for the
// machine to boot, then retries the connection. Any other failure (a
// session that ended, a dropped tunnel) must never power it back on.
function RemoteConnect({ id, held }: { id: string; held: boolean }) {
  const { t } = useTranslation();
  const back = useBack('remote');
  const remotes = useRemoteWorkspaces(true);
  const wake = useWakeRemoteWorkspace();
  const [attempt, setAttempt] = useState(0);
  const [waking, setWaking] = useState(false);
  const autoWokeRef = useRef(false);
  // The boot-wait timer must not survive the page: cleared on unmount so
  // a user navigating away mid-wake never gets the retry state flip.
  const wolTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(wolTimerRef.current), []);

  const remote = remotes.data?.data.find((r) => r.id === id);

  const onUpstreamUnreachable = useCallback(() => {
    // Auto Wake-on-LAN once, if the machine has a MAC.
    if (!remote?.macAddress || autoWokeRef.current) return;
    autoWokeRef.current = true;
    setWaking(true);
    wake.mutate(id, {
      onSettled: () => {
        wolTimerRef.current = window.setTimeout(() => {
          setWaking(false);
          setAttempt((a) => a + 1);
        }, WOL_BOOT_WAIT_MS);
      },
    });
  }, [remote, id, wake]);

  if (remotes.isPending) {
    return <BootScreen held={held} phase="busy" text={t('connect.connecting')} onBack={back} />;
  }
  if (!remote) {
    return <BootScreen phase="error" text={t('connect.notFound')} onBack={back} />;
  }
  const target = targetFromRemote(remote);
  if (waking) {
    return (
      <BootScreen
        {...lookOf(target)}
        held={held}
        phase="busy"
        text={t('remote.waking')}
        detail={t('remote.wakeWaitHint')}
        onBack={back}
      />
    );
  }
  return (
    <DesktopView
      key={`${id}/${attempt}`}
      target={target}
      remote={remote}
      held={held}
      onUpstreamUnreachable={onUpstreamUnreachable}
    />
  );
}

// WorkspaceConnect waits for the workspace to run, then connects the session.
function WorkspaceConnect({ id, held }: { id: string; held: boolean }) {
  const back = useBack('workspace');
  const boot = useWorkspaceBoot(id);
  if (boot.step) {
    return (
      <BootScreen
        {...(boot.target && lookOf(boot.target))}
        {...boot.step}
        held={held}
        onBack={back}
      />
    );
  }
  return <DesktopView key={id} target={boot.target} held={held} since={boot.startedAt} />;
}

// DesktopView is the actual desktop stream + its session menu.
function DesktopView({
  target,
  remote,
  held,
  since,
  onUpstreamUnreachable,
}: {
  target: SessionTarget;
  remote?: RemoteWorkspace;
  /** The small screen has not been seen for long enough. */
  held: boolean;
  /** When the page began to wait for this desktop. */
  since?: number;
  onUpstreamUnreachable?: () => void;
}) {
  const { t } = useTranslation();
  const back = useBack(target.kind);
  const pane = useRef<DesktopPaneHandle>(null);
  const [state, setState] = useState<ConnectionState>('connecting');
  const shown = state === 'connected' && !held;
  // What the live session allows, and its protocol (from /connect).
  const [session, setSession] = useState<{
    capabilities: SessionCapabilities;
    protocol: string;
  } | null>(null);
  // A later reconnection is a wait of its own.
  const [opening, setOpening] = useState(true);
  const onStateChange = useCallback((s: ConnectionState) => {
    setState(s);
    if (s !== 'connecting') setOpening(false);
  }, []);
  // Session sound and microphone asked for, in memory only.
  const audioWish = useState(false);
  const micWish = useState(false);
  // A session that ended unplanned never reopens the microphone by itself.
  // A planned reconnect goes straight to 'connecting': viewers do not report
  // their own teardown.
  const [micWanted, setMicWanted] = micWish;
  if (micWanted && (state === 'disconnected' || state === 'failed')) setMicWanted(false);
  const onCapabilities = useCallback(
    (capabilities: SessionCapabilities, protocol: string) => setSession({ capabilities, protocol }),
    [],
  );

  // Bubble an unreachable host up (drives the remote Wake-on-LAN retry).
  // Delivered once per cause, never stored: the parent's handler changes
  // identity on every render, and a remembered cause would fire again
  // under a session the user has since retried into.
  const unreachableRef = useLatest(onUpstreamUnreachable);
  const markUnreachable = useCallback(() => unreachableRef.current?.(), [unreachableRef]);

  const leave = () => {
    if (window.opener) {
      window.close();
    }
    back();
  };

  return (
    // The whole page goes back into the card once the desktop fills it; until
    // then the loader's small screen has the name.
    <div
      className={`relative h-screen overflow-hidden ${
        shown ? '[view-transition-name:workspace-open]' : ''
      }`}
    >
      <DesktopPane
        ref={pane}
        workspaceId={target.id}
        kind={target.kind}
        onStateChange={onStateChange}
        onUpstreamUnreachable={markUnreachable}
        onCapabilities={onCapabilities}
        sound={audioWish[0]}
        // Grabbing focus IS the feature: a remote desktop that does not
        // receive keystrokes on open is broken, not accessible.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        // Retry is a fresh /connect: new session and token (a KasmVNC iframe
        // cannot outlive its token's expiry on its own).
        loader={{
          ...lookOf(target),
          morph: true,
          held,
          since: opening ? since : undefined,
          onBack: back,
          action: { label: t('app.retry'), onClick: () => pane.current?.reconnect() },
        }}
      />
      {shown && (
        <SessionOverlay
          target={target}
          remote={remote}
          capabilities={session?.capabilities ?? null}
          protocol={session?.protocol}
          pane={pane}
          audioWish={audioWish}
          micWish={micWish}
          onLeave={leave}
        />
      )}
    </div>
  );
}

// The loader alone, before there is anything to connect to.
function BootScreen(props: ComponentProps<typeof SessionLoader>) {
  return (
    <div className="relative h-screen">
      <SessionLoader morph {...props} />
    </div>
  );
}
