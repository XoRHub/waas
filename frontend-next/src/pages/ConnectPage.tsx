import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  DesktopPane,
  type ConnectionState,
  type DesktopPaneHandle,
} from '@/components/DesktopPane';
import { SessionOverlay } from '@/components/SessionOverlay';
import {
  useRemoteWorkspaces,
  useWakeRemoteWorkspace,
  useWorkspaceAction,
  useWorkspaces,
} from '@/hooks/useApi';
import { useLatest } from '@/hooks/useLatest';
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

// RemoteConnect drives an external machine. If the machine does not
// answer and has a MAC address, it tries Wake-on-LAN once, waits for the
// machine to boot, then retries the connection. Any other failure (a
// session that ended, a dropped tunnel) must never power it back on.
function RemoteConnect({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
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

  if (remotes.isPending) return <WaitScreen title={t('connect.connecting')} />;
  if (!remote) {
    return (
      <ErrorScreen
        message={t('connect.notFound')}
        actionLabel={t('connect.back')}
        onAction={() => navigate('/')}
      />
    );
  }
  if (waking) {
    return <WaitScreen title={t('remote.waking')} subtitle={t('remote.wakeWaitHint')} />;
  }
  return (
    <DesktopView
      key={`${id}/${attempt}`}
      id={id}
      kind="remote"
      workspace={undefined}
      remote={remote}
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
  const navigate = useNavigate();
  const workspaces = useWorkspaces();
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

  // Resume a down workspace once per ask.
  useEffect(() => {
    if (resuming && isDown && !wokeRef.current && !resume.isPending) {
      wokeRef.current = true;
      resume.mutate({ id, action: 'resume' });
    }
  }, [resuming, isDown, id, resume]);

  // While waking/starting, poll the workspace fast and enforce the timeout.
  useEffect(() => {
    if (isRunning || isFailed || timedOut || suspended || refused) return;
    if (!workspace) return;
    const timer = setInterval(() => {
      if (Date.now() - startedAt > WAKE_TIMEOUT_MS) {
        setTimedOut(true);
      } else {
        void workspaces.refetch();
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [isRunning, isFailed, timedOut, suspended, refused, workspace, workspaces, startedAt]);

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
    return <WaitScreen title={t('connect.connecting')} />;
  }
  if (!workspace) {
    return (
      <ErrorScreen
        message={t('connect.notFound')}
        actionLabel={t('connect.back')}
        onAction={() => navigate('/')}
      />
    );
  }

  if (isRunning) {
    return <DesktopView key={id} id={id} kind="workspace" workspace={workspace} />;
  }

  if (refused) {
    return (
      <ErrorScreen
        message={t('connect.resumeRefused', { name: workspace.displayName || workspace.name })}
        detail={resume.error.message}
        actionLabel={t('app.retry')}
        onAction={resumeNow}
        secondaryLabel={t('connect.back')}
        onSecondary={() => navigate('/')}
      />
    );
  }
  if (timedOut) {
    return (
      <ErrorScreen
        message={t('connect.wakeTimeout', { name: workspace.displayName || workspace.name })}
        actionLabel={t('app.retry')}
        onAction={retry}
        secondaryLabel={t('connect.back')}
        onSecondary={() => navigate('/')}
      />
    );
  }
  if (isFailed) {
    return (
      <ErrorScreen
        message={workspace.message || t('connect.failed')}
        actionLabel={t('connect.back')}
        onAction={() => navigate('/')}
      />
    );
  }

  if (suspended) {
    return (
      <ErrorScreen
        message={t('connect.suspended', { name: workspace.displayName || workspace.name })}
        actionLabel={t('portal.resume')}
        onAction={resumeNow}
        secondaryLabel={t('connect.back')}
        onSecondary={() => navigate('/')}
      />
    );
  }

  // Down (being woken) or starting: waiting screen.
  const title = isDown || resume.isPending ? t('connect.waking') : t('connect.starting');
  return <WaitScreen title={title} subtitle={t('connect.wakeHint')} />;
}

// DesktopView is the actual desktop stream + overlay + leave bar.
function DesktopView({
  id,
  kind,
  workspace,
  remote,
  onUpstreamUnreachable,
}: {
  id: string;
  kind: 'workspace' | 'remote';
  workspace: Workspace | undefined;
  remote?: RemoteWorkspace;
  onUpstreamUnreachable?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pane = useRef<DesktopPaneHandle>(null);
  const [state, setState] = useState<ConnectionState>('connecting');
  // What the live session allows, and its protocol (from /connect).
  const [session, setSession] = useState<{
    capabilities: SessionCapabilities;
    protocol: string;
  } | null>(null);
  const onStateChange = useCallback((s: ConnectionState) => setState(s), []);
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
    navigate('/');
  };

  return (
    // [view-transition-name:workspace-open] (also on WaitScreen and
    // ErrorScreen — exactly one of the three renders at a time): the
    // landing surface the tagged portal card morphs into.
    <div className="relative h-screen bg-black [view-transition-name:workspace-open]">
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
          <button onClick={leave} className="font-medium text-blue-400 hover:text-blue-300">
            {t('connect.leave')}
          </button>
        }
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
      {(state === 'disconnected' || state === 'failed') && (
        <div className="absolute inset-x-0 bottom-10 flex justify-center">
          {/* A fresh /connect: new session and token (a KasmVNC iframe
              cannot outlive its token's expiry on its own). */}
          <ScreenActions
            actionLabel={t('app.retry')}
            onAction={() => pane.current?.reconnect()}
            secondaryLabel={t('connect.back')}
            onSecondary={() => navigate('/')}
          />
        </div>
      )}
    </div>
  );
}

function WaitScreen({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 bg-black text-white [view-transition-name:workspace-open]">
      <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />
      <p className="text-sm">{title}</p>
      {subtitle && <p className="max-w-sm text-center text-xs text-white/50">{subtitle}</p>}
    </div>
  );
}

interface ScreenActionsProps {
  actionLabel: string;
  onAction: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

function ScreenActions({ actionLabel, onAction, secondaryLabel, onSecondary }: ScreenActionsProps) {
  return (
    <div className="flex gap-2">
      {secondaryLabel && onSecondary && (
        <button
          onClick={onSecondary}
          className="rounded-md border border-white/30 px-4 py-2 text-sm text-white/80 hover:bg-white/10"
        >
          {secondaryLabel}
        </button>
      )}
      <button
        onClick={onAction}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
      >
        {actionLabel}
      </button>
    </div>
  );
}

function ErrorScreen({
  message,
  detail,
  ...actions
}: ScreenActionsProps & { message: string; detail?: string }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 bg-black text-white [view-transition-name:workspace-open]">
      <p className="max-w-md text-center text-sm text-white/80">{message}</p>
      {detail && <p className="max-w-md break-words text-center text-xs text-white/50">{detail}</p>}
      <ScreenActions {...actions} />
    </div>
  );
}
