// @vitest-environment jsdom
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { ConnectionState } from '@/components/DesktopPane';
import { PullDownTab } from '@/components/PullDownTab';
import { SessionLoader, type SessionLoaderLook } from '@/components/SessionLoader';
import type { RemoteWorkspace, SessionCapabilities, Workspace } from '@/types';
import en from '@/i18n/locales/en.json';
import { ConnectPage } from './ConnectPage';
import type { AudioEnd } from '@/lib/kasmAudio';

const workspace: Workspace = {
  id: 'w1',
  name: 'w1',
  templateRef: 'xfce',
  ownerId: 'u1',
  phase: 'Running',
  paused: false,
  createdAt: '2026-07-10T00:00:00Z',
  protocol: 'vnc',
  protocols: [{ name: 'vnc', default: true }],
};

const apiMock = createApiMock({
  '/api/v1/workspaces': [workspace],
  '/api/v1/meta/protocols': [],
});
const audioMock = vi.hoisted(() => ({ startPlayback: vi.fn(), startMicrophone: vi.fn() }));
vi.mock('@/lib/kasmAudio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/kasmAudio')>()),
  ...audioMock,
}));

vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const route = vi.hoisted(() => ({ id: 'w1' }));

// The page reads :id from the route; everything else from react-router
// (the router, useNavigate) stays real.
vi.mock('react-router', async (importOriginal) => {
  const mod = await importOriginal<typeof import('react-router')>();
  return { ...mod, useParams: () => ({ id: route.id }) };
});

// Stub the Guacamole canvas: report `pane.initial` (connected by default,
// so the leave bar renders); reconnect() reads as connecting, like the
// real pane.
const pane = vi.hoisted(() => ({
  initial: 'connected' as 'connected' | 'failed',
  // The viewer also reported the cause: the desktop host never answered.
  unreachable: false,
  reconnect: vi.fn(),
  // The protocol /connect answers, independent of the preference.
  protocol: 'vnc',
  audio: false,
  // Drives the pane's state from a test, as the real pane would.
  emit: (() => undefined) as (s: ConnectionState) => void,
}));
vi.mock('@/components/DesktopPane', () => ({
  DesktopPane: ({
    onStateChange: report,
    onCapabilities,
    onUpstreamUnreachable,
    ref,
    tabActions,
    loader,
  }: {
    tabActions?: ReactNode;
    loader: SessionLoaderLook;
    onStateChange: (s: ConnectionState) => void;
    onUpstreamUnreachable?: () => void;
    onCapabilities: (caps: SessionCapabilities, protocol: string) => void;
    ref: Ref<unknown>;
  }) => {
    const [state, setState] = useState<ConnectionState>('connecting');
    const onStateChange = useCallback(
      (s: ConnectionState) => {
        setState(s);
        report(s);
      },
      [report],
    );
    useEffect(() => {
      onCapabilities(
        {
          clipboardCopy: true,
          clipboardPaste: true,
          fileUpload: false,
          fileDownload: false,
          audioPlayback: pane.audio,
          microphone: pane.audio,
        },
        pane.protocol,
      );
      pane.emit = onStateChange;
      if (pane.unreachable) onUpstreamUnreachable?.();
      onStateChange(pane.initial);
    }, [onStateChange, onCapabilities, onUpstreamUnreachable]);
    useImperativeHandle(ref, () => ({
      reconnect: () => {
        pane.reconnect();
        onStateChange('connecting');
      },
      // The overlay reads the session id on every (re)connect.
      readSessionId: () => (pane.audio ? 's1' : null),
      readFiles: () => null,
      // Read when the menu opens.
      readRemoteClipboard: () => '',
      // Fed by input in the session menu.
      markActive: () => undefined,
      focusDesktop: () => undefined,
    }));
    return (
      <>
        <SessionLoader
          {...loader}
          phase={state === 'connected' ? 'done' : state === 'connecting' ? 'busy' : 'error'}
          text={state}
        />
        <div data-testid="desktop-pane" />
        {pane.initial === 'connected' && (
          <PullDownTab actions={tabActions} warnings={[]} onDismiss={() => undefined} />
        )}
      </>
    );
  },
}));

describe('leave bar hit-box', () => {
  // Regression guard: the full-width wrapper used to default to
  // pointer-events auto and swallowed every click on the top band of the
  // remote desktop (e.g. the XFCE Applications menu, top-left), because
  // the label's translateY(-100%) hides it visually without shrinking
  // the wrapper's hit-test box. Clicks must pass through everywhere
  // except the pull-tab and the leave label itself.
  it('lets clicks through the wrapper, keeps the tab and button interactive', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    const button = await screen.findByRole('button', { name: 'Leave session' });

    const label = button.parentElement!;
    const wrapper = label.parentElement!;
    const pullTab = wrapper.firstElementChild!;

    expect(wrapper.className).toContain('pointer-events-none');
    expect(wrapper.className).toContain('inset-x-0');
    expect(pullTab.className).toContain('pointer-events-auto');
    expect(label.className).toContain('pointer-events-auto');
  });
});

describe('closed/failed session', () => {
  it('Retry reconnects and hides the buttons while connecting', async () => {
    pane.initial = 'failed';
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(pane.reconnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to my workspaces' })).toBeNull();
    pane.initial = 'connected';
  });

  it.each([
    ['workspace', undefined],
    ['remote', { tab: 'remote' }],
  ] as const)('Back returns to the card of a %s', async (kind, state) => {
    apiMock.route('/api/v1/remote-workspaces', [
      { id: 'w1', name: 'pc', hostname: 'pc.lan', port: 22, protocol: 'ssh' },
    ]);
    pane.initial = 'failed';
    signIn({ username: 'marc' });
    let location: ReturnType<typeof useLocation>;
    const Spy = () => {
      location = useLocation();
      return null;
    };
    renderWithProviders(
      <>
        <ConnectPage kind={kind} />
        <Spy />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Back to my workspaces' }));
    await waitFor(() => expect(location.key).not.toBe('default'));
    expect(location!.pathname).toBe('/');
    expect(location!.state ?? undefined).toEqual(state);
    pane.initial = 'connected';
  });
});

describe('down workspace', () => {
  const resumePath = '/api/v1/workspaces/w1/resume';
  const paused = { ...workspace, phase: 'Paused', paused: true };
  afterEach(() => {
    apiMock.route('/api/v1/workspaces', [workspace]);
    apiMock.api.post.mockClear();
  });

  it('resumes a workspace that is down when the page opens', async () => {
    apiMock.route('/api/v1/workspaces', [paused]);
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    expect(await screen.findByText('Waking your workspace…')).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledWith(resumePath);
  });

  // A refusal (running quota, policy) will not come true by waiting: the
  // page says it at once instead of waking for minutes, then timing out.
  it('shows why a resume was refused, and resumes again on Retry', async () => {
    apiMock.route('/api/v1/workspaces', [paused]);
    apiMock.api.post.mockRejectedValueOnce(new Error('running workspace limit reached (2/2)'));
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);

    // What happened, then the server's reason.
    expect(await screen.findByText('“w1” could not be resumed.')).toBeInTheDocument();
    expect(screen.getByText('running workspace limit reached (2/2)')).toBeInTheDocument();
    expect(screen.queryByText('Waking your workspace…')).toBeNull();
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Waking your workspace…')).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledTimes(2);
  });

  // The refusal is about that one resume: a workspace that ran since
  // (resumed from the portal) and is suspended again was not refused.
  it('forgets a refused resume once the workspace has run', async () => {
    apiMock.route('/api/v1/workspaces', [paused]);
    apiMock.api.post.mockRejectedValueOnce(new Error('running workspace limit reached (2/2)'));
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);
    expect(await screen.findByText('running workspace limit reached (2/2)')).toBeInTheDocument();

    apiMock.route('/api/v1/workspaces', [workspace]);
    fireEvent(window, new Event('visibilitychange'));
    await screen.findByTestId('desktop-pane');

    apiMock.route('/api/v1/workspaces', [paused]);
    fireEvent(window, new Event('visibilitychange'));
    expect(await screen.findByText('“w1” has been suspended.')).toBeInTheDocument();
    expect(screen.queryByText('running workspace limit reached (2/2)')).toBeNull();
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
  });

  // An idle disconnect lets the sweeper pause the workspace: the tab left
  // open on it must not wake it again by itself.
  it('asks before resuming a workspace suspended under the open page', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);
    await screen.findByTestId('desktop-pane');

    apiMock.route('/api/v1/workspaces', [paused]);
    fireEvent(window, new Event('visibilitychange'));

    expect(await screen.findByText('“w1” has been suspended.')).toBeInTheDocument();
    expect(screen.queryByTestId('desktop-pane')).toBeNull();
    expect(apiMock.api.post).not.toHaveBeenCalledWith(resumePath);

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    expect(await screen.findByText('Waking your workspace…')).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledWith(resumePath);
  });
});

// A page left open for long: the next wait is not as old as the page.
describe('workspace starting again under the open page', () => {
  afterEach(() => {
    vi.useRealTimers();
    apiMock.route('/api/v1/workspaces', [workspace]);
  });
  const become = (phase: string) => {
    apiMock.route('/api/v1/workspaces', [{ ...workspace, phase }]);
    fireEvent(window, new Event('visibilitychange'));
  };

  it.each(['Running', 'Paused'])('waits anew after a long time %s', async (before) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage />);
    await screen.findByTestId('desktop-pane');
    if (before === 'Paused') {
      become('Paused');
      await screen.findByText('“w1” has been suspended.');
    }

    vi.setSystemTime(Date.now() + 600_000);
    become('Provisioning');
    expect(await screen.findByText(en.connect.starting)).toBeInTheDocument();
    // Past the first poll, which enforces the timeout.
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    expect(screen.getByText(en.connect.starting)).toBeInTheDocument();
    expect(screen.queryByText(en.connect.slow)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.getByText(en.connect.slow)).toBeInTheDocument();
  });
});

describe('failed workspace', () => {
  it('says why, with the message the workspace carries', async () => {
    const message =
      'Deployment.apps "w1" is invalid: spec.template.spec.containers[0].resources.requests: ' +
      'Invalid value: "8Gi": must be less than or equal to memory limit of 4Gi';
    apiMock.route('/api/v1/workspaces', [{ ...workspace, phase: 'Failed', message }]);
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<ConnectPage />);

      expect(await screen.findByText(message)).toBeVisible();
      expect(screen.queryByTestId('desktop-pane')).toBeNull();
    } finally {
      apiMock.route('/api/v1/workspaces', [workspace]);
    }
  });
});

describe('remote Wake-on-LAN', () => {
  const wakePath = '/api/v1/remote-workspaces/w1/wake';
  const remotesPath = '/api/v1/remote-workspaces';
  const route = (macAddress?: string) => {
    const remote: RemoteWorkspace = {
      id: 'w1',
      ownerId: 'u1',
      name: 'pc',
      hostname: 'pc.example.com',
      port: 3389,
      protocol: 'rdp',
      macAddress,
      createdAt: '2026-07-10T00:00:00Z',
      updatedAt: '2026-07-10T00:00:00Z',
    };
    apiMock.route(remotesPath, [remote]);
  };
  const open = (unreachable: boolean, macAddress?: string) => {
    route(macAddress);
    pane.initial = 'failed';
    pane.unreachable = unreachable;
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectPage kind="remote" />);
  };
  afterEach(() => {
    pane.initial = 'connected';
    pane.unreachable = false;
    apiMock.api.post.mockClear();
  });

  it('wakes a machine whose upstream is unreachable, then waits for it to boot', async () => {
    open(true, '00:11:22:33:44:55');

    expect(await screen.findByText(/Wake-on-LAN packet/)).toBeInTheDocument();
    expect(apiMock.api.post).toHaveBeenCalledWith(wakePath);
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
  });

  // The cause is an event, not a state: a MAC added later (another tab,
  // picked up by a refetch) must not wake the machine under a session the
  // user has since retried into.
  it('does not wake on a MAC address that arrives after the cause', async () => {
    open(true);
    await screen.findByRole('button', { name: 'Retry' });
    const livePane = screen.getByTestId('desktop-pane');
    const remotesFetches = () =>
      apiMock.api.get.mock.calls.filter(([path]) => path === remotesPath).length;
    const before = remotesFetches();

    route('00:11:22:33:44:55');
    // TanStack Query refetches on focus, like its 30 s interval would.
    fireEvent(window, new Event('visibilitychange'));
    await waitFor(() => expect(remotesFetches()).toBeGreaterThan(before));
    await act(async () => {});

    expect(apiMock.api.post).not.toHaveBeenCalledWith(wakePath);
    expect(screen.queryByText(/Wake-on-LAN packet/)).toBeNull();
    expect(screen.getByTestId('desktop-pane')).toBe(livePane);
  });

  // A session that ended (logoff, shutdown, idle timeout) or a dropped
  // tunnel must never power the machine back on.
  it('does not wake a machine on a failure that is not an unreachable upstream', async () => {
    open(false, '00:11:22:33:44:55');

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(apiMock.api.post).not.toHaveBeenCalledWith(wakePath);
  });

  it('does not wake a machine without a MAC address', async () => {
    open(true);

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(apiMock.api.post).not.toHaveBeenCalledWith(wakePath);
  });
});

describe('session menu protocol', () => {
  // ADR 0005 (g): the menu follows the protocol the pane connected with,
  // not the preference (here none: the template default, vnc).
  it('renders the menu of the protocol /connect answered', async () => {
    apiMock.route('/api/v1/workspaces', [
      { ...workspace, protocols: [{ name: 'vnc', default: true }, { name: 'kasmvnc' }] },
    ]);
    pane.protocol = 'kasmvnc';
    try {
      signIn({ username: 'marc' });
      renderWithProviders(<ConnectPage />);

      await userEvent.click(await screen.findByTitle(/session menu/i));

      expect(
        screen.getByText('KasmVNC configuration (managed by the administrator)'),
      ).toBeInTheDocument();
    } finally {
      pane.protocol = 'vnc';
      apiMock.route('/api/v1/workspaces', [workspace]);
    }
  });
});

describe('session audio across reconnects', () => {
  const stopSound = vi.fn();
  const stopMic = vi.fn();
  const sound = () => screen.getByLabelText(/workspace sound/i);
  const mic = () => screen.getByLabelText(/microphone/i);
  const openMenu = () => userEvent.click(screen.getByTitle(/session menu/i));
  const emit = (...states: ConnectionState[]) =>
    act(async () => {
      for (const s of states) pane.emit(s);
    });

  const open = async () => {
    pane.audio = true;
    pane.protocol = 'kasmvnc';
    audioMock.startPlayback.mockResolvedValue({ stop: stopSound });
    audioMock.startMicrophone.mockResolvedValue({ stop: stopMic });
    signIn({ username: 'marc' });
    const view = renderWithProviders(<ConnectPage />);
    await screen.findByTitle(/session menu/i);
    await openMenu();
    return view;
  };
  const turnBothOn = async () => {
    await userEvent.click(sound());
    await userEvent.click(mic());
  };
  afterEach(() => {
    pane.audio = false;
    pane.protocol = 'vnc';
    route.id = 'w1';
    vi.clearAllMocks();
    apiMock.route('/api/v1/workspaces', [workspace]);
  });

  // "Apply and reconnect" and a protocol switch go straight to 'connecting':
  // viewers do not report their own teardown.
  it('restarts both links after a planned reconnect', async () => {
    await open();
    await turnBothOn();

    await emit('connecting');
    expect(stopSound).toHaveBeenCalledOnce();
    expect(stopMic).toHaveBeenCalledOnce();
    await emit('connected');
    await openMenu();

    expect(sound()).toBeChecked();
    expect(mic()).toBeChecked();
    expect(audioMock.startPlayback).toHaveBeenCalledTimes(2);
    expect(audioMock.startMicrophone).toHaveBeenCalledTimes(2);
  });

  it.each(['disconnected', 'failed'] as const)(
    'keeps the sound but not the microphone after a session %s',
    async (end) => {
      await open();
      await turnBothOn();

      await emit(end);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await emit('connected');
      await openMenu();

      expect(sound()).toBeChecked();
      expect(mic()).not.toBeChecked();
      expect(audioMock.startPlayback).toHaveBeenCalledTimes(2);
      expect(audioMock.startMicrophone).toHaveBeenCalledOnce();
    },
  );

  // A server cut closes the audio socket before the viewer's report arrives.
  it('keeps the sound when its socket closes just before the session disconnects', async () => {
    await open();
    await userEvent.click(sound());
    const onEnd = audioMock.startPlayback.mock.calls[0][2] as (reason: AudioEnd) => void;

    await act(async () => onEnd('closed'));
    await emit('disconnected');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await emit('connected');
    await openMenu();

    expect(sound()).toBeChecked();
    expect(audioMock.startPlayback).toHaveBeenCalledTimes(2);
  });

  it('ignores a link that fails after its session was torn down', async () => {
    await open();
    let refuse: (e: Error) => void = () => undefined;
    audioMock.startPlayback.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await userEvent.click(sound());

    await emit('connecting');
    await act(async () => refuse(new Error('late')));
    await emit('connected');
    await openMenu();

    expect(sound()).toBeChecked();
  });

  it('never carries the wishes to another workspace', async () => {
    apiMock.route('/api/v1/workspaces', [workspace, { ...workspace, id: 'w2', name: 'w2' }]);
    const view = await open();
    await turnBothOn();

    route.id = 'w2';
    view.rerender(<ConnectPage />);
    await openMenu();

    expect(sound()).not.toBeChecked();
    expect(mic()).not.toBeChecked();
    expect(audioMock.startPlayback).toHaveBeenCalledOnce();
    expect(audioMock.startMicrophone).toHaveBeenCalledOnce();
  });
});
