import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  DesktopPane,
  type ConnectionState,
  type DesktopPaneHandle,
} from '@/components/DesktopPane';
import { TargetLogo } from '@/components/SessionCard';
import { SessionLoader, type SessionLoaderLook } from '@/components/SessionLoader';
import { SessionOverlay } from '@/components/SessionOverlay';
import {
  useCatalog,
  useRemoteWorkspaces,
  useTemplates,
  useWakeRemoteWorkspace,
  useWorkspaceAction,
  useWorkspaces,
} from '@/hooks/useApi';
import { useLatest } from '@/hooks/useLatest';
import { useProtocolSwitch } from '@/hooks/useProtocolSwitch';
import { canMorph } from '@/lib/openWorkspace';
import { targetFromRemote, targetFromWorkspace, type SessionTarget } from '@/lib/target';
import { templateIcon } from '@/lib/templates';
import type { RemoteWorkspace, SessionCapabilities, Workspace } from '@/types';

// How long we wait for a woken workspace to become Running before giving
// up with a clear error (no infinite spinner).
const WAKE_TIMEOUT_MS = 180_000;
// After a Wake-on-LAN, how long to let a remote machine boot before the
// automatic connection retry.
const WOL_BOOT_WAIT_MS = 20_000;

// Full-screen single-desktop view. The split view (/view) reuses the same
// DesktopPane with several workspaces side by side. kind="remote" drives
// a registered out-of-cluster machine through the same pane.
export function ConnectPage({ kind = 'workspace' }: { kind?: 'workspace' | 'remote' }) {
  const { id } = useParams<{ id: string }>();
  if (!id) return null;
  if (kind === 'remote') {
    return <RemoteConnect id={id} />;
  }
  return <WorkspaceConnect id={id} />;
}

// Back to the portal, on the tab of what was opened: the opening morph,
// backwards.
function useBack(kind: SessionTarget['kind']) {
  const navigate = useNavigate();
  return () =>
    void navigate('/', {
      viewTransition: canMorph(),
      state: kind === 'remote' ? { tab: 'remote' } : undefined,
    });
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
function RemoteConnect({ id }: { id: string }) {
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
    return <BootScreen phase="busy" text={t('connect.connecting')} onBack={back} />;
  }
  if (!remote) {
    return <BootScreen phase="error" text={t('connect.notFound')} onBack={back} />;
  }
  const look = lookOf(targetFromRemote(remote));
  if (waking) {
    return (
      <BootScreen
        {...look}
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
      id={id}
      kind="remote"
      workspace={undefined}
      remote={remote}
      look={look}
      onUpstreamUnreachable={onUpstreamUnreachable}
    />
  );
}

// WorkspaceConnect wakes a stopped/paused workspace on open, shows a
// waiting screen until it is Running, then connects the session. A
// workspace that goes down later is not woken again: the page asks.
// Otherwise a forgotten tab would undo every idle suspension.
function WorkspaceConnect({ id }: { id: string }) {
  const { t } = useTranslation();
  const back = useBack('workspace');
  const workspaces = useWorkspaces();
  const templates = useTemplates();
  const catalog = useCatalog();
  const resume = useWorkspaceAction();
  const wokeRef = useRef(false);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [timedOut, setTimedOut] = useState(false);

  const workspace = workspaces.data?.data.find((ws) => ws.id === id);
  const phase = workspace?.phase;
  const isRunning = phase === 'Running';
  const isDown = phase === 'Paused' || phase === 'Stopped';
  const isFailed = phase === 'Failed' || phase === 'Terminating';

  // Whether the page is bringing the workspace up: decided by the first
  // phase it sees (null until then), afterwards only by the Resume button.
  const [resuming, setResuming] = useState<boolean | null>(null);
  if (phase && resuming === null) setResuming(isDown);
  if (isRunning && resuming) setResuming(false);
  const suspended = isDown && resuming === false;
  // A refused resume (quota, policy) will not come true by waiting. Only
  // while this page is the one resuming: an old refusal says nothing of a
  // workspace that ran since and was suspended again.
  const refused = isDown && resuming === true && resume.isError;

  // Each wait has its own clock: the page may have been open for long, on a
  // desktop or on a suspended workspace.
  const waiting = !isRunning && !isFailed && !suspended && !refused;
  const [wasWaiting, setWasWaiting] = useState(waiting);
  if (waiting !== wasWaiting) {
    setWasWaiting(waiting);
    if (waiting) {
      // When the list said so; the Resume button may have set a later time.
      setStartedAt(Math.max(startedAt, workspaces.dataUpdatedAt));
      setTimedOut(false);
    }
  }

  // Resume a down workspace once per ask.
  useEffect(() => {
    if (resuming && isDown && !wokeRef.current && !resume.isPending) {
      wokeRef.current = true;
      resume.mutate({ id, action: 'resume' });
    }
  }, [resuming, isDown, id, resume]);

  // While waking/starting, poll the workspace fast and enforce the timeout.
  useEffect(() => {
    if (!waiting || timedOut) return;
    if (!workspace) return;
    const timer = setInterval(() => {
      if (Date.now() - startedAt > WAKE_TIMEOUT_MS) {
        setTimedOut(true);
      } else {
        void workspaces.refetch();
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [waiting, timedOut, workspace, workspaces, startedAt]);

  const retry = () => {
    setTimedOut(false);
    setStartedAt(Date.now());
    wokeRef.current = false;
    void workspaces.refetch();
  };
  const resumeNow = () => {
    setStartedAt(Date.now());
    wokeRef.current = false;
    // Clears a refused resume, whose error would otherwise stay on screen.
    resume.reset();
    setResuming(true);
  };

  // Loading the list, or the workspace vanished.
  if (workspaces.isPending) {
    return <BootScreen phase="busy" text={t('connect.connecting')} onBack={back} />;
  }
  if (!workspace) {
    return <BootScreen phase="error" text={t('connect.notFound')} onBack={back} />;
  }

  const template = templates.data?.data.find((tpl) => tpl.name === workspace.templateRef);
  const target = targetFromWorkspace(
    workspace,
    template,
    templateIcon(template, catalog.data?.data),
  );
  const look = { ...lookOf(target), onBack: back };
  const name = target.displayName;

  if (isRunning) {
    return (
      <DesktopView
        key={id}
        id={id}
        kind="workspace"
        workspace={workspace}
        look={look}
        since={startedAt}
      />
    );
  }

  if (refused) {
    return (
      <BootScreen
        {...look}
        phase="error"
        text={t('connect.resumeRefused', { name })}
        detail={resume.error.message}
        action={{ label: t('app.retry'), onClick: resumeNow }}
      />
    );
  }
  if (timedOut) {
    return (
      <BootScreen
        {...look}
        phase="error"
        text={t('connect.wakeTimeout', { name })}
        action={{ label: t('app.retry'), onClick: retry }}
      />
    );
  }
  if (isFailed) {
    return <BootScreen {...look} phase="error" text={workspace.message || t('connect.failed')} />;
  }

  if (suspended) {
    return (
      <BootScreen
        {...look}
        phase="off"
        text={t('connect.suspended', { name })}
        action={{ label: t('portal.resume'), onClick: resumeNow }}
      />
    );
  }

  // Down (being woken) or starting: waiting screen.
  const title = isDown || resume.isPending ? t('connect.waking') : t('connect.starting');
  return (
    <BootScreen
      {...look}
      phase="busy"
      text={title}
      detail={t('connect.wakeHint')}
      since={startedAt}
    />
  );
}

// DesktopView is the actual desktop stream + overlay + leave bar.
function DesktopView({
  id,
  kind,
  workspace,
  remote,
  look,
  since,
  onUpstreamUnreachable,
}: {
  id: string;
  kind: 'workspace' | 'remote';
  workspace: Workspace | undefined;
  remote?: RemoteWorkspace;
  /** The name and logo of the loader. */
  look: SessionLoaderLook;
  /** When the page began to wait for this desktop. */
  since?: number;
  onUpstreamUnreachable?: () => void;
}) {
  const { t } = useTranslation();
  const back = useBack(kind);
  const pane = useRef<DesktopPaneHandle>(null);
  const [state, setState] = useState<ConnectionState>('connecting');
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
        state === 'connected' ? '[view-transition-name:workspace-open]' : ''
      }`}
    >
      <DesktopPane
        ref={pane}
        workspaceId={id}
        kind={kind}
        onStateChange={onStateChange}
        onUpstreamUnreachable={markUnreachable}
        onCapabilities={onCapabilities}
        sound={audioWish[0]}
        // Grabbing focus IS the feature: a remote desktop that does not
        // receive keystrokes on open is broken, not accessible.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        tabActions={
          <button onClick={leave} className="font-medium text-ink hover:underline">
            {t('connect.leave')}
          </button>
        }
        // Retry is a fresh /connect: new session and token (a KasmVNC iframe
        // cannot outlive its token's expiry on its own).
        loader={{
          ...look,
          morph: true,
          since: opening ? since : undefined,
          onBack: back,
          action: { label: t('app.retry'), onClick: () => pane.current?.reconnect() },
        }}
      />
      {state === 'connected' && (
        <SessionOverlay
          workspace={workspace}
          remote={remote}
          capabilities={session?.capabilities ?? null}
          protocol={session?.protocol}
          pane={pane}
          audioWish={audioWish}
          micWish={micWish}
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
