// @vitest-environment jsdom
import { createRef, useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { DesktopPane, type DesktopPaneHandle } from '@/components/DesktopPane';
import { targetFromRemote, targetFromWorkspace } from '@/lib/target';
import type {
  ParamMeta,
  RemoteWorkspace,
  SessionCapabilities,
  Workspace,
  WorkspaceConnectionPrefs,
} from '@/types';
import { watchTakenKeys } from '@/hooks/useEscape';
import { CaptureRefused } from '@/lib/kasmAudio';
import { protocolMeta, servedProtocol } from '@/test/protocolMeta';
import { Toast } from './Toast';
import { SessionOverlay } from './SessionOverlay';

const audioMock = {
  startPlayback: vi.fn(),
  startMicrophone: vi.fn(),
};
vi.mock('@/lib/kasmAudio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/kasmAudio')>()),
  get startPlayback() {
    return audioMock.startPlayback;
  },
  get startMicrophone() {
    return audioMock.startMicrophone;
  },
}));

const apiMock = createApiMock({
  '/api/v1/meta/protocols': protocolMeta,
  '/api/v1/workspaces/w1/protocols/kasmvnc/config': {
    config: 'desktop:\n  resolution:\n    width: 1280\n',
  },
});
vi.mock('@/lib/api', async (importOriginal) => ({
  // Keep the real exports (DesktopPane does `e instanceof ApiError`) and
  // only substitute the api client.
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

const workspace = (protocol: string): Workspace => ({
  id: 'w1',
  name: 'w1',
  templateRef: 'xfce',
  ownerId: 'u1',
  phase: 'Running',
  paused: false,
  createdAt: '2026-07-10T00:00:00Z',
  protocol,
  protocols: [{ name: protocol, default: true }],
});

const noGrants = {
  fileUpload: false,
  fileDownload: false,
  audioPlayback: false,
  microphone: false,
};

// The audio wishes live above the overlay (ConnectPage).
const onLeave = vi.fn();
function Overlay({
  workspace,
  remote,
  ...props
}: Pick<ComponentProps<typeof SessionOverlay>, 'capabilities' | 'protocol' | 'pane'> & {
  workspace?: Workspace;
  remote?: RemoteWorkspace;
}) {
  const audioWish = useState(false);
  const micWish = useState(false);
  return (
    <>
      <SessionOverlay
        {...props}
        target={remote ? targetFromRemote(remote) : targetFromWorkspace(workspace!)}
        remote={remote}
        audioWish={audioWish}
        micWish={micWish}
        onLeave={onLeave}
      />
      {/* App-wide: the failures that outlive the menu. */}
      <Toast />
    </>
  );
}

const renderOverlay = async (
  protocol: string,
  capabilities: SessionCapabilities = {
    clipboardCopy: true,
    clipboardPaste: true,
    ...noGrants,
  },
) => {
  signIn({ username: 'marc' });
  renderWithProviders(
    <Overlay
      workspace={workspace(protocol)}
      capabilities={capabilities}
      protocol={protocol}
      pane={createRef<DesktopPaneHandle>()}
    />,
  );
  await userEvent.click(screen.getByTitle(/session menu/i));
};

const audioList = () => screen.findByRole('combobox', { name: 'enable-audio' });
const chooseAudio = async (choice: string) => userEvent.selectOptions(await audioList(), choice);

describe('SessionOverlay clipboard section by protocol', () => {
  it.each(['vnc', 'rdp', 'ssh'])('renders the clipboard controls on %s', async (protocol) => {
    await renderOverlay(protocol);

    expect(screen.getByText('Copy from workspace')).toBeInTheDocument();
    expect(screen.getByText('Paste to workspace')).toBeInTheDocument();
    expect(screen.getByText('Received from workspace')).toBeInTheDocument();
  });

  it('shows the enforced clipboard state read-only on kasmvnc', async () => {
    // The kasm path bypasses the guac tunnel: the clipboard is enforced
    // in the container from the policy, so the overlay reflects that state
    // read-only (no live toggle), reading straight from capabilities. The
    // manual exchange works there too (through the client's messages),
    // gated by the same capabilities.
    await renderOverlay('kasmvnc', {
      clipboardCopy: true,
      clipboardPaste: false,
      ...noGrants,
    });

    // Labels shown, but as status — not interactive checkboxes.
    expect(screen.getByText('Copy from workspace')).toBeInTheDocument();
    expect(screen.getByText('Paste to workspace')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Received from workspace')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Text to send/)).toBeDisabled();

    // Truthful per-direction status from capabilities.
    expect(screen.getByText('Allowed')).toBeInTheDocument();
    expect(screen.getByText('Denied by your policy')).toBeInTheDocument();
    expect(screen.getByText('Copy only')).toBeInTheDocument();
    expect(screen.getByText(/Native KasmVNC clipboard/i)).toBeInTheDocument();
  });

  it('shows the enforced clipboard state on selkies, without a manual exchange', async () => {
    // Selkies syncs the clipboard itself, under the policy stamped on the
    // desktop; its client gives the portal no hook, so the manual box
    // would be a dead control.
    await renderOverlay('selkies', { clipboardCopy: true, clipboardPaste: false, ...noGrants });

    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Allowed')).toBeInTheDocument();
    expect(screen.getByText('Denied by your policy')).toBeInTheDocument();
    expect(screen.getByText(/Native Selkies clipboard/i)).toBeInTheDocument();
    expect(screen.queryByText('Received from workspace')).toBeNull();
  });

  it('names the denying gate per direction: own setting vs policy', async () => {
    // Copy is blocked by the user's own disable-copy connection setting
    // (lock=params, undoable), paste by the admin policy (lock=policy).
    // Labeling both "denied by your policy" was the bug: the user's own
    // setting must not read as an admin restriction.
    await renderOverlay('vnc', {
      clipboardCopy: false,
      clipboardPaste: false,
      clipboardCopyLock: 'params',
      clipboardPasteLock: 'policy',
      ...noGrants,
    });

    const denied = (name: RegExp) => screen.getByRole('checkbox', { name });
    expect(denied(/Copy from.*Disabled by your connection settings/)).toBeDisabled();
    expect(denied(/Paste to.*Denied by your policy/)).toBeDisabled();
  });
});

describe('SessionOverlay menu button', () => {
  it('is named and says whether the menu is open', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('vnc')}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
        pane={createRef<DesktopPaneHandle>()}
      />,
    );
    const menu = screen.getByRole('button', { name: 'Session menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('SessionOverlay activity', () => {
  it('counts input in the menu as activity of its pane', async () => {
    const markActive = vi.fn();
    const pane = {
      current: {
        markActive,
        readSessionId: () => null,
        readFiles: () => null,
        readRemoteClipboard: () => '',
        watchRemoteClipboard: () => () => undefined,
      },
    } as unknown as React.RefObject<DesktopPaneHandle>;
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('vnc')}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
        protocol="vnc"
        pane={pane}
      />,
    );

    fireEvent.keyDown(screen.getByTitle(/session menu/i));

    expect(markActive).toHaveBeenCalled();
  });
});

describe('SessionOverlay protocol quick switch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // mockReset restores the vi.fn defaults set in createApiMock.
    apiMock.api.post.mockReset();
    apiMock.api.patch.mockReset();
  });

  // Full chain behind the overlay's protocol buttons, with the REAL
  // DesktopPane: click VNC → window.confirm gate → the choice is PATCHed
  // to the profile (workspaceSettings[id].protocol) → setUser re-runs the
  // pane's connection effect → the reconnect POST carries the protocol
  // the user clicked. A field report claimed the button reconnected with
  // the OLD protocol; live reproduction showed the automation had
  // auto-dismissed the confirm dialog — this pins the real behavior.
  it('clicking VNC stores the preference and reconnects with protocol vnc', async () => {
    // Stop the pane at the connect POST (the assertion target) so the
    // test never reaches the Guacamole tunnel.
    apiMock.api.post.mockImplementation(() => Promise.reject(new Error('halt at connect')));
    // PATCH /me answers like the server: the updated user, preferences
    // included — what useUpdateProfile feeds back into the auth store.
    apiMock.api.patch.mockImplementation((_path, input) =>
      Promise.resolve({
        data: {
          id: 'u1',
          username: 'marc',
          role: 'user',
          preferences: (input as { preferences?: unknown }).preferences,
        },
      }),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    signIn({ username: 'marc' });
    const ws: Workspace = {
      ...workspace('ssh'),
      protocols: [{ name: 'ssh', default: true }, { name: 'vnc' }],
    };
    const pane = createRef<DesktopPaneHandle>();
    renderWithProviders(
      <>
        <DesktopPane ref={pane} workspaceId="w1" />
        <Overlay
          workspace={ws}
          capabilities={{
            clipboardCopy: true,
            clipboardPaste: true,
            ...noGrants,
          }}
          pane={pane}
        />
      </>,
    );

    // Initial connect: no stored preference — no body, server default.
    await waitFor(() =>
      expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/connect', undefined),
    );

    await userEvent.click(screen.getByTitle(/session menu/i));
    await userEvent.click(screen.getByRole('button', { name: /^vnc$/i }));

    // The switch is confirm-gated (an unhandled dialog in automation
    // cancels it — the false-alarm bug report).
    expect(window.confirm).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        {
          preferences: expect.objectContaining({
            workspaceSettings: { w1: expect.objectContaining({ protocol: 'vnc' }) },
          }),
        },
        expect.any(AbortSignal),
      ),
    );
    // The reconnect carries the protocol that was clicked.
    await waitFor(() =>
      expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/connect', {
        protocol: 'vnc',
      }),
    );
    // And the overlay now marks VNC active (bg-primary = selected).
    expect(screen.getByRole('button', { name: /^vnc$/i }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: /^vnc$/i })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a dismissed confirm switches nothing', async () => {
    apiMock.api.post.mockImplementation(() => Promise.reject(new Error('halt at connect')));
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    signIn({ username: 'marc' });
    const ws: Workspace = {
      ...workspace('ssh'),
      protocols: [{ name: 'ssh', default: true }, { name: 'vnc' }],
    };
    const pane = createRef<DesktopPaneHandle>();
    renderWithProviders(
      <>
        <DesktopPane ref={pane} workspaceId="w1" />
        <Overlay
          workspace={ws}
          capabilities={{
            clipboardCopy: true,
            clipboardPaste: true,
            ...noGrants,
          }}
          pane={pane}
        />
      </>,
    );
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledOnce());

    await userEvent.click(screen.getByTitle(/session menu/i));
    await userEvent.click(screen.getByRole('button', { name: /^vnc$/i }));

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(apiMock.api.patch).not.toHaveBeenCalled();
    // No preference change — the pane never reconnects.
    expect(apiMock.api.post).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: /^ssh$/i }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: /^ssh$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^vnc$/i })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('SessionOverlay reconnect params', () => {
  afterEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });

  // The overlay and the workspace settings page read the same profile
  // values, but the dialog also surfaces the template-locked value as the
  // "Default (X)" choice (ProtocolParamsForm placeholders). The overlay
  // used to render the raw registry default instead, so a template with
  // enable-audio=true read "Default (yes)" in the dialog and
  // "Default (no)" in the session menu — the same param, two stories.
  it('shows a template-locked value as the inherited default, like the dialog', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      {
        ...servedProtocol('vnc'),
        params: [
          {
            name: 'enable-audio',
            protocols: ['vnc'],
            kind: 'bool',
            default: 'false',
            tier: 'ui',
            category: 'audio',
            live: false,
            description: 'Stream audio from the workspace.',
          },
        ],
      },
    ]);
    signIn({ username: 'marc' });
    const ws: Workspace = {
      ...workspace('vnc'),
      protocols: [
        {
          name: 'vnc',
          default: true,
          params: { 'enable-audio': 'true' },
          resolvedUserParams: ['enable-audio'],
        },
      ],
    };
    renderWithProviders(
      <Overlay
        workspace={ws}
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
        }}
        pane={createRef<DesktopPaneHandle>()}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));

    // No profile override ("" = inherit): the selected choice must carry
    // the template's value, not the registry's.
    expect(await audioList()).toHaveDisplayValue('Default (yes)');
  });

  it('keeps the advanced params behind one link, and the menu open when Escape closes a bubble', async () => {
    const param = (name: string, tier: ParamMeta['tier']): ParamMeta => ({
      name,
      protocols: ['vnc'],
      kind: 'string',
      tier,
      category: 'display',
      live: false,
      description: `${name} hint`,
    });
    apiMock.route('/api/v1/meta/protocols', [
      {
        ...servedProtocol('vnc'),
        params: [param('cursor', 'ui'), param('encodings', 'advanced'), param('dest', 'advanced')],
      },
    ]);
    signIn({ username: 'marc' });
    const resolvedUserParams = ['cursor', 'encodings', 'dest'];
    renderWithProviders(
      <Overlay
        workspace={{
          ...workspace('vnc'),
          protocols: [{ name: 'vnc', default: true, resolvedUserParams }],
        }}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
        pane={createRef<DesktopPaneHandle>()}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));

    expect(await screen.findByRole('textbox', { name: 'cursor' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'encodings' })).toBeNull();
    await userEvent.click(screen.getByText('Show the 2 advanced settings'));
    expect(screen.getByRole('textbox', { name: 'encodings' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'dest' })).toBeInTheDocument();

    const tip = screen.getByText('cursor hint');
    await userEvent.hover(screen.getByLabelText('About cursor'));
    expect(tip).toHaveClass('block');
    await userEvent.keyboard('{Escape}');
    expect(tip).toHaveClass('hidden');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Hide advanced settings'));
    expect(screen.queryByRole('textbox', { name: 'encodings' })).toBeNull();

    // A hidden pending change is counted, a reset to empty included, and
    // the reopened menu shows it.
    await userEvent.click(screen.getByText('Show the 2 advanced settings'));
    const field = screen.getByRole('textbox', { name: 'encodings' });
    await userEvent.type(field, 'x');
    await userEvent.clear(field);
    await userEvent.click(screen.getByText('Hide advanced settings'));
    expect(screen.getByText('Show the 2 advanced settings (1 changed)')).toBeInTheDocument();
    await userEvent.click(screen.getByTitle(/session menu/i));
    await userEvent.click(screen.getByTitle(/session menu/i));
    expect(await screen.findByRole('textbox', { name: 'encodings' })).toBeInTheDocument();
  });
});

describe('SessionOverlay apply & reconnect', () => {
  afterEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
    apiMock.api.post.mockReset();
    apiMock.api.patch.mockReset();
    apiMock.api.put.mockReset();
  });

  const routeAudioParam = (live: string) =>
    apiMock.route('/api/v1/meta/protocols', [
      {
        ...servedProtocol(live),
        params: [
          {
            name: 'enable-audio',
            protocols: [live],
            kind: 'bool',
            default: 'false',
            tier: 'ui',
            category: 'audio',
            live: false,
            description: 'Stream audio from the workspace.',
          },
        ],
      },
    ]);
  const connects = () =>
    apiMock.api.post.mock.calls.filter(([path]) => path === '/api/v1/workspaces/w1/connect');

  // With the REAL DesktopPane: the saved params re-run its connection
  // effect on their own; the explicit reconnect on top minted a second
  // session for the same click.
  // `live` is the protocol the session runs; the workspace still
  // declares vnc as its default.
  const openWithAudioParam = async (saved?: WorkspaceConnectionPrefs, live = 'vnc') => {
    routeAudioParam(live);
    apiMock.api.post.mockImplementation(() => Promise.reject(new Error('halt at connect')));
    apiMock.api.patch.mockImplementation((_path, input) =>
      Promise.resolve({
        data: {
          id: 'u1',
          username: 'marc',
          role: 'user',
          preferences: (input as { preferences?: unknown }).preferences,
        },
      }),
    );
    signIn({
      username: 'marc',
      preferences: saved ? { workspaceSettings: { w1: saved } } : undefined,
    });
    const ws: Workspace = {
      ...workspace('vnc'),
      protocols: [
        { name: 'vnc', default: true, resolvedUserParams: ['enable-audio', 'color-depth'] },
        ...(live === 'vnc' ? [] : [{ name: live, resolvedUserParams: ['enable-audio'] }]),
      ],
    };
    const pane = createRef<DesktopPaneHandle>();
    renderWithProviders(
      <>
        <DesktopPane ref={pane} workspaceId="w1" />
        <Overlay
          workspace={ws}
          capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
          protocol={live}
          pane={pane}
        />
      </>,
    );
    await waitFor(() => expect(connects()).toHaveLength(1));
    await userEvent.click(screen.getByTitle(/session menu/i));
  };
  const apply = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Apply & reconnect' }));
    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledOnce());
    // Let every reconnect the click caused reach its POST.
    await act(async () => {});
  };

  // A remote's tweaks are saved with its whole endpoint list: the Files
  // opt-in and its SSH server go back as they were, or the save would turn
  // the files off and move the SSH port (which drops the stored login).
  it('keeps files and sftp of a remote endpoint', async () => {
    routeAudioParam('vnc');
    apiMock.api.put.mockResolvedValue({ data: {} });
    signIn({ username: 'marc' });
    const sftp = { port: 2222, hostKey: '203.0.113.10 ssh-ed25519 AAAA' };
    renderWithProviders(
      <Overlay
        remote={{
          id: 'r1',
          ownerId: 'u1',
          name: 'box',
          hostname: '203.0.113.10',
          port: 5900,
          protocol: 'vnc',
          protocols: [{ name: 'vnc', port: 5900, default: true, files: true, sftp }],
          createdAt: '',
          updatedAt: '',
        }}
        protocol="vnc"
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
        pane={createRef<DesktopPaneHandle>()}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));
    await chooseAudio('Yes');
    await userEvent.click(screen.getByRole('button', { name: 'Apply & reconnect' }));

    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalledOnce());
    expect(apiMock.api.put.mock.calls[0][1]).toMatchObject({
      hostname: '203.0.113.10',
      protocols: [
        {
          name: 'vnc',
          port: 5900,
          default: true,
          files: true,
          sftp,
          params: { 'enable-audio': 'true' },
        },
      ],
    });
  });

  it('reconnects exactly once when the saved params change', async () => {
    await openWithAudioParam();
    await chooseAudio('Yes');

    await apply();

    expect(connects()).toHaveLength(2);
    expect(connects()[1][1]).toEqual({ params: { 'enable-audio': 'true' } });
  });

  it('still reconnects once when applying leaves the saved params as they were', async () => {
    const params = { 'enable-audio': 'true' };
    await openWithAudioParam({ params, paramsByProtocol: { vnc: params } });
    // Away and back: a draft that equals what is saved.
    await chooseAudio('No');
    await chooseAudio('Yes');

    await apply();

    expect(connects()).toHaveLength(2);
  });

  it('reconnects once when applying only files the params under their protocol', async () => {
    // Same params, but the entry gains paramsByProtocol: the pane keys on
    // the whole entry, so this change is its reconnect.
    await openWithAudioParam({ params: { 'enable-audio': 'true' } });
    await chooseAudio('No');
    await chooseAudio('Yes');

    await apply();

    expect(connects()).toHaveLength(2);
  });

  it('keeps the params saved for a protocol the session does not run out of its own', async () => {
    // The preference names a protocol the server no longer offers: it
    // answered vnc, and rdp's params must not follow.
    await openWithAudioParam({ protocol: 'rdp', params: { 'color-depth': '8' } });
    await chooseAudio('Yes');

    await apply();

    expect(connects()[1][1]).toEqual({ protocol: 'vnc', params: { 'enable-audio': 'true' } });
  });

  it('pins the live protocol with its params when the preference resolves to another', async () => {
    // Stale default: nothing saved, the cached workspace says vnc, the
    // session runs rdp. Params tuned for rdp saved without a protocol
    // would read as vnc's — and travel with vnc on the next switch.
    await openWithAudioParam(undefined, 'rdp');
    await chooseAudio('Yes');

    await apply();

    expect(connects()).toHaveLength(2);
    expect(connects()[1][1]).toEqual({ protocol: 'rdp', params: { 'enable-audio': 'true' } });
  });
});

describe('SessionOverlay fullscreen', () => {
  it('toggles fullscreen on the whole page from the session menu', async () => {
    const restore = (target: object, key: string, value: unknown) => {
      const current = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true });
      return () =>
        current ? Object.defineProperty(target, key, current) : Reflect.deleteProperty(target, key);
    };
    const enter = vi.fn(async () => {});
    const clean = [
      restore(document, 'fullscreenEnabled', true),
      restore(document.documentElement, 'requestFullscreen', enter),
    ];
    try {
      await renderOverlay('vnc');
      await userEvent.click(screen.getByRole('button', { name: 'Full screen' }));
      expect(enter).toHaveBeenCalledOnce();
    } finally {
      clean.reverse().forEach((fn) => fn());
    }
  });
});

describe('SessionOverlay kasmvnc effective config', () => {
  it('shows the operator-materialized config read-only on kasmvnc', async () => {
    // The effective kasmvnc.yaml (template + policy layer) fetched from
    // the workspace's kasmvnc config endpoint — informational display,
    // nothing editable.
    await renderOverlay('kasmvnc');

    expect(
      screen.getByText('KasmVNC configuration (managed by the administrator)'),
    ).toBeInTheDocument();
    expect(await screen.findByText(/width: 1280/)).toBeInTheDocument();
    expect(screen.getByText(/actually applied to this workspace/)).toBeInTheDocument();
  });

  it('never fetches nor renders the config section on guacd protocols', async () => {
    // Call history accumulates across tests (module-scope mock): reset it
    // so the negative assertion only sees this render's requests.
    apiMock.api.get.mockClear();
    await renderOverlay('vnc');

    expect(screen.queryByText('KasmVNC configuration (managed by the administrator)')).toBeNull();
    expect(apiMock.api.get).not.toHaveBeenCalledWith(
      '/api/v1/workspaces/w1/protocols/kasmvnc/config',
    );
  });
});

describe('SessionOverlay keyboard remap', () => {
  it.each(['vnc', 'rdp', 'ssh', 'kasmvnc'])(
    'shows the key remap editor on %s',
    async (protocol) => {
      await renderOverlay(protocol);

      expect(screen.getByText('Keyboard remapping')).toBeInTheDocument();
      expect(screen.getByLabelText('Source key')).toBeInTheDocument();
    },
  );

  it('shows the server message when the PATCH is rejected', async () => {
    apiMock.api.patch.mockRejectedValue(new Error('at most 64 rules'));
    await renderOverlay('vnc');

    await userEvent.selectOptions(screen.getByLabelText('Source key'), '0xffeb');
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(await screen.findByText('at most 64 rules')).toBeInTheDocument();
  });

  it('shows it disabled on selkies with the server reason, never silently absent', async () => {
    await renderOverlay('selkies');

    expect(await screen.findByText(/the Selkies client has no remap hook/)).toBeInTheDocument();
    expect(screen.getByText('Keyboard remapping')).toBeInTheDocument();
    expect(screen.queryByLabelText('Source key')).toBeNull();
  });
});

describe('SessionOverlay kasmvnc files', () => {
  const kasmPane = {
    current: {
      readRemoteClipboard: () => '',
      watchRemoteClipboard: () => () => undefined,
      readSessionId: () => 's1',
      readFiles: () => null,
      markActive: () => undefined,
      focusDesktop: () => undefined,
    },
  } as unknown as React.RefObject<DesktopPaneHandle>;

  afterEach(() => vi.unstubAllGlobals());

  it('shows the Files section on kasmvnc when the policy grants a direction', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
    );
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('kasmvnc')}
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
          fileDownload: true,
        }}
        pane={kasmPane}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));

    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(await screen.findByText('Empty folder')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/p/agent/s1/waas/files?path=', expect.anything());
  });

  it('hides it entirely without any grant', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('kasmvnc')}
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
        }}
        pane={kasmPane}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));
    expect(screen.queryByText('Files')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hides Files and Audio while the kasmvnc session id is unknown, grants or not', async () => {
    const noSid = {
      current: { ...kasmPane.current, readSessionId: () => null },
    } as unknown as React.RefObject<DesktopPaneHandle>;
    vi.stubGlobal('fetch', vi.fn());
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('kasmvnc')}
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
          fileDownload: true,
          audioPlayback: true,
        }}
        pane={noSid}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));
    expect(screen.queryByText('Files')).toBeNull();
    expect(screen.queryByText('Audio')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  // The grants tell: the api-server only keeps them on a vnc desktop whose
  // template declares the waas-agent.
  it('shows it on a guacd session the agent serves, under /p/agent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('[]', { status: 200 }))),
    );
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={workspace('vnc')}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants, fileUpload: true }}
        pane={kasmPane}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));

    expect(await screen.findByText('Empty folder')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/p/agent/s1/waas/files?path=', expect.anything());
    // guacd carries the sound: no agent audio control.
    expect(screen.queryByText('Audio')).toBeNull();
  });

  it('never shows it on a guacd session without the grant', async () => {
    await renderOverlay('vnc');
    expect(screen.queryByText('Files')).toBeNull();
  });

  // A remote machine has no agent: its files come over the viewer's own
  // transport (guacd's SFTP), and uploads go to the folder shown.
  it('browses a remote machine over the viewer transport, never the agent routes', async () => {
    vi.stubGlobal('fetch', vi.fn());
    let downloaded = () => {};
    const transport = {
      sftp: true as const,
      list: vi.fn((dir: string) =>
        Promise.resolve(dir ? [{ name: 'notes.txt', dir: false }] : [{ name: 'srv', dir: true }]),
      ),
      download: vi.fn(() => new Promise<void>((resolve) => (downloaded = resolve))),
      upload: vi.fn((files: File[], dir: string) => Promise.resolve({ stored: files.length, dir })),
    };
    signIn({ username: 'marc' });
    const { container } = renderWithProviders(
      <Overlay
        remote={{
          id: 'r1',
          ownerId: 'u1',
          name: 'box',
          hostname: '203.0.113.10',
          port: 22,
          protocol: 'ssh',
          createdAt: '',
          updatedAt: '',
        }}
        protocol="ssh"
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
          fileUpload: true,
          fileDownload: true,
          fileUploadMaxBytes: 2048,
        }}
        pane={
          {
            current: { ...kasmPane.current, readFiles: () => transport },
          } as unknown as React.RefObject<DesktopPaneHandle>
        }
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));
    await userEvent.click(await screen.findByText(/srv/));
    await userEvent.click(await screen.findByText('notes.txt'));
    expect(transport.download).toHaveBeenCalledWith('srv/notes.txt', 'notes.txt');
    // The transfer runs through the session: it shows, and blocks another.
    expect(await screen.findByText('Downloading…')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeDisabled();
    downloaded();
    await waitFor(() => expect(screen.queryByText('Downloading…')).toBeNull());
    expect(screen.getByText(/Upload limit: 2 KiB per file/)).toBeInTheDocument();

    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    // Over the per-file cap: refused before any transfer.
    await userEvent.upload(input, new File([new Uint8Array(4096)], 'big.bin'));
    expect(await screen.findByText(/Too large/)).toBeInTheDocument();
    expect(transport.upload).not.toHaveBeenCalled();
    const small = new File(['hello'], 'a.txt');
    await userEvent.upload(input, small);
    expect(await screen.findByText('1 file uploaded')).toBeInTheDocument();
    expect(transport.upload).toHaveBeenCalledWith([small], 'srv');

    // SFTP empties a file of the same name: only once confirmed.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const same = new File(['new'], 'notes.txt');
    await userEvent.upload(input, same);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('notes.txt'));
    expect(transport.upload).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    await userEvent.upload(input, same);
    await waitFor(() => expect(transport.upload).toHaveBeenCalledTimes(2));
    confirm.mockRestore();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('SessionOverlay kasmvnc audio', () => {
  const kasmPane = {
    current: {
      readRemoteClipboard: () => '',
      watchRemoteClipboard: () => () => undefined,
      readSessionId: () => 's1',
      readFiles: () => null,
      markActive: () => undefined,
      focusDesktop: () => undefined,
    },
  } as unknown as React.RefObject<DesktopPaneHandle>;
  const overlay = (caps: Partial<SessionCapabilities>) => (
    <Overlay
      workspace={workspace('kasmvnc')}
      capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants, ...caps }}
      pane={kasmPane}
    />
  );
  const renderAudio = async (caps: Partial<SessionCapabilities>) => {
    signIn({ username: 'marc' });
    const { rerender } = renderWithProviders(overlay(caps));
    await userEvent.click(screen.getByTitle(/session menu/i));
    return (next: Partial<SessionCapabilities>) => rerender(overlay(next));
  };
  afterEach(() => {
    audioMock.startPlayback.mockReset();
    audioMock.startMicrophone.mockReset();
  });

  it('hides the section without any audio grant and shows only the granted toggles', async () => {
    await renderAudio({});
    expect(screen.queryByText('Audio')).toBeNull();
    cleanup();
    await renderAudio({ audioPlayback: true });
    expect(screen.getByText('Audio')).toBeInTheDocument();
    expect(screen.getByText('Workspace sound')).toBeInTheDocument();
    expect(screen.queryByText('Microphone')).toBeNull();
  });

  it('opens the playback link on toggle and stops it on toggle-off', async () => {
    const stop = vi.fn();
    audioMock.startPlayback.mockResolvedValue({ stop });
    await renderAudio({ audioPlayback: true });
    const toggle = screen.getByLabelText(/workspace sound/i);
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(audioMock.startPlayback).toHaveBeenCalledWith(
        'w1',
        's1',
        expect.any(Function),
        expect.any(AbortSignal),
      ),
    );
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(toggle).not.toBeChecked();
  });

  it('reports a stream that ended on its own and turns the toggle off', async () => {
    audioMock.startPlayback.mockImplementation(
      (_w: string, _s: string, onEnd: (reason: string) => void) => {
        onEnd('closed');
        return Promise.resolve({ stop: vi.fn() });
      },
    );
    await renderAudio({ audioPlayback: true });
    await userEvent.click(screen.getByLabelText(/workspace sound/i));
    // Playback waits out a short grace before giving up.
    expect(
      await screen.findByText(/audio stream stopped/i, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/workspace sound/i)).not.toBeChecked();
  });

  it('names a refused microphone capture', async () => {
    audioMock.startMicrophone.mockRejectedValue(
      new CaptureRefused(new DOMException('denied', 'NotAllowedError')),
    );
    await renderAudio({ microphone: true });
    await userEvent.click(screen.getByLabelText(/microphone/i));
    expect(await screen.findByText(/refused microphone access/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/microphone/i)).not.toBeChecked();
  });

  it('does not blame the browser for a microphone setup failure', async () => {
    audioMock.startMicrophone.mockRejectedValue(new DOMException('worklet', 'AbortError'));
    await renderAudio({ microphone: true });
    await userEvent.click(screen.getByLabelText(/microphone/i));
    expect(await screen.findByText(/audio is not available/i)).toBeInTheDocument();
    expect(screen.queryByText(/refused microphone access/i)).toBeNull();
  });

  it('closes the link and resets the toggle when the grant is gone after a reconnect', async () => {
    const stop = vi.fn();
    audioMock.startPlayback.mockResolvedValue({ stop });
    const withCaps = await renderAudio({ audioPlayback: true });
    await userEvent.click(screen.getByLabelText(/workspace sound/i));
    await waitFor(() => expect(audioMock.startPlayback).toHaveBeenCalledOnce());
    withCaps({});
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(screen.queryByText('Workspace sound')).toBeNull();
    withCaps({ audioPlayback: true });
    expect(screen.getByLabelText(/workspace sound/i)).not.toBeChecked();
    expect(audioMock.startPlayback).toHaveBeenCalledOnce();
  });

  it('forgets the wish on a protocol without audio', async () => {
    audioMock.startPlayback.mockResolvedValue({ stop: vi.fn() });
    signIn({ username: 'marc' });
    const on = (protocol: string) => (
      <Overlay
        workspace={workspace('kasmvnc')}
        capabilities={{
          clipboardCopy: true,
          clipboardPaste: true,
          ...noGrants,
          audioPlayback: true,
        }}
        protocol={protocol}
        pane={kasmPane}
      />
    );
    const { rerender } = renderWithProviders(on('kasmvnc'));
    await userEvent.click(screen.getByTitle(/session menu/i));
    await userEvent.click(screen.getByLabelText(/workspace sound/i));
    rerender(on('vnc'));
    rerender(on('kasmvnc'));

    expect(screen.getByLabelText(/workspace sound/i)).not.toBeChecked();
  });

  it('never shows audio on guacd protocols, grant or not', async () => {
    await renderOverlay('vnc', {
      clipboardCopy: true,
      clipboardPaste: true,
      ...noGrants,
      audioPlayback: true,
      microphone: true,
    });
    expect(screen.queryByText('Audio')).toBeNull();
  });

  it('warns that an unenforced denial is not enforced, with no sidecar toggle', async () => {
    // rdp plays sound through guacd whatever the policy (ADR 0005,
    // Unenforced decisions): the denial must read as unenforced, never
    // as protected nor hidden.
    await renderOverlay('rdp', {
      clipboardCopy: true,
      clipboardPaste: true,
      ...noGrants,
      unenforcedDenials: ['audio'],
    });

    expect(await screen.findByText(/RDP does not enforce this denial/)).toBeInTheDocument();
    expect(screen.getByText('Audio')).toBeInTheDocument();
    expect(screen.queryByText('Workspace sound')).toBeNull();
    expect(screen.queryByText('Microphone')).toBeNull();
  });
});

describe('SessionOverlay protocol of the live session', () => {
  // ADR 0005 (g): the menu follows the protocol /connect answered, not
  // the user's preference — they disagree when the server did not honor
  // the preference.
  it('renders the menu of the connected protocol over the preference', async () => {
    signIn({ username: 'marc' });
    const ws: Workspace = {
      ...workspace('vnc'),
      protocols: [{ name: 'vnc', default: true }, { name: 'kasmvnc' }],
    };
    renderWithProviders(
      <Overlay
        workspace={ws}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants }}
        protocol="kasmvnc"
        pane={createRef<DesktopPaneHandle>()}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));

    expect(
      screen.getByText('KasmVNC configuration (managed by the administrator)'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^kasmvnc$/i }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: /^vnc$/i }).className).not.toContain('bg-primary');
  });
});

// Sections unmount with the menu: what must outlive it is held above them.
describe('SessionOverlay state across closing the menu', () => {
  const pane = {
    current: {
      readRemoteClipboard: () => '',
      watchRemoteClipboard: () => () => undefined,
      readSessionId: () => 's1',
      readFiles: () => null,
      markActive: () => undefined,
      focusDesktop: () => undefined,
      setClipboard: () => undefined,
    },
  } as unknown as React.RefObject<DesktopPaneHandle>;
  const open = async (protocol: string, caps: Partial<SessionCapabilities> = {}) => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <Overlay
        workspace={{
          ...workspace(protocol),
          protocols: [{ name: protocol, default: true, resolvedUserParams: ['enable-audio'] }],
        }}
        capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants, ...caps }}
        protocol={protocol}
        pane={pane}
      />,
    );
    await userEvent.click(screen.getByTitle(/session menu/i));
  };
  const closeAndReopen = async () => {
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Session menu' })).toBeNull();
    await userEvent.click(screen.getByTitle(/session menu/i));
  };
  afterEach(() => {
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
    audioMock.startPlayback.mockReset();
  });

  it('keeps the clipboard toggle and both drafts', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      {
        ...servedProtocol('vnc'),
        params: [
          {
            name: 'enable-audio',
            protocols: ['vnc'],
            kind: 'bool',
            default: 'false',
            tier: 'ui',
            category: 'audio',
            live: false,
            description: 'Stream audio from the workspace.',
          },
        ],
      },
    ]);
    await open('vnc');
    await userEvent.click(screen.getByRole('checkbox', { name: /Copy from workspace/ }));
    await chooseAudio('Yes');
    await userEvent.type(screen.getByPlaceholderText(/Text to send/), 'draft');

    await closeAndReopen();

    expect(screen.getByRole('checkbox', { name: /Copy from workspace/ })).not.toBeChecked();
    expect(await audioList()).toHaveDisplayValue('Yes');
    expect(screen.getByPlaceholderText(/Text to send/)).toHaveValue('draft');
  });

  it('keeps the audio link open', async () => {
    const stop = vi.fn();
    audioMock.startPlayback.mockResolvedValue({ stop });
    await open('kasmvnc', { audioPlayback: true });
    await userEvent.click(screen.getByLabelText(/workspace sound/i));
    await waitFor(() => expect(audioMock.startPlayback).toHaveBeenCalledOnce());

    await closeAndReopen();

    expect(screen.getByLabelText(/workspace sound/i)).toBeChecked();
    expect(stop).not.toHaveBeenCalled();
    expect(audioMock.startPlayback).toHaveBeenCalledOnce();
  });

  it('keeps a half-built key remap rule', async () => {
    await open('vnc');
    await userEvent.selectOptions(screen.getByLabelText('Source key'), '0xffeb');
    await userEvent.selectOptions(screen.getByLabelText('Send instead'), '0xffe9');

    await closeAndReopen();

    expect(screen.getByLabelText('Source key')).toHaveValue('0xffeb');
    expect(screen.getByLabelText('Send instead')).toHaveValue('0xffe9');
  });

  describe('files', () => {
    const upload =
      vi.fn<(files: File[], dir: string) => Promise<{ stored: number; dir: string }>>();
    const list = vi.fn((dir: string) =>
      Promise.resolve(dir ? [{ name: 'notes.txt', dir: false }] : [{ name: 'srv', dir: true }]),
    );
    const transport = { sftp: true as const, list, upload };
    const openInFolder = async () => {
      signIn({ username: 'marc' });
      const { container } = renderWithProviders(
        <Overlay
          remote={{
            id: 'r1',
            ownerId: 'u1',
            name: 'box',
            hostname: '203.0.113.10',
            port: 22,
            protocol: 'ssh',
            createdAt: '',
            updatedAt: '',
          }}
          protocol="ssh"
          capabilities={{
            clipboardCopy: true,
            clipboardPaste: true,
            ...noGrants,
            fileUpload: true,
          }}
          pane={
            {
              current: { ...pane.current, readFiles: () => transport },
            } as unknown as React.RefObject<DesktopPaneHandle>
          }
        />,
      );
      await userEvent.click(screen.getByTitle(/session menu/i));
      await userEvent.click(await screen.findByText(/srv/));
      await screen.findByText(/notes.txt/);
      await userEvent.upload(
        container.querySelector('input[type=file]') as HTMLInputElement,
        new File(['hello'], 'a.txt'),
      );
    };
    afterEach(() => {
      upload.mockReset();
      list.mockClear();
    });

    it('keeps the folder, the running upload and its result', async () => {
      let stored: (done: { stored: number; dir: string }) => void = () => {};
      upload.mockReturnValue(new Promise((resolve) => (stored = resolve)));
      await openInFolder();

      await closeAndReopen();

      expect(await screen.findByText(/notes.txt/)).toBeInTheDocument();
      // Still running: no second one on top.
      expect(screen.getByLabelText('Uploading…')).toBeDisabled();
      const listed = list.mock.calls.length;
      stored({ stored: 1, dir: 'srv' });
      expect(await screen.findByText('1 file uploaded')).toBeInTheDocument();
      // The folder shown is read again, for the new file.
      await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(listed));

      await closeAndReopen();
      expect(screen.getByText('1 file uploaded')).toBeInTheDocument();
    });

    it('shows an upload that fails once the menu is closed', async () => {
      let fail: (status: number) => void = () => {};
      upload.mockReturnValue(new Promise((_, reject) => (fail = reject)));
      await openInFolder();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: 'Session menu' })).toBeNull();

      fail(413);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "File transfer failed: Too large for this workspace's upload limit",
      );
    });
  });
});

describe('SessionOverlay place and keyboard', () => {
  const focusDesktop = vi.fn();
  const pane = {
    current: {
      markActive: () => undefined,
      readSessionId: () => null,
      readFiles: () => null,
      readRemoteClipboard: () => '',
      watchRemoteClipboard: () => () => undefined,
      focusDesktop,
    },
  } as unknown as React.RefObject<DesktopPaneHandle>;
  const open = async (
    { protocol = 'vnc', extras }: { protocol?: string; extras?: Record<string, string> } = {},
    sessionMenuSide?: string,
    ws: Partial<Workspace> = {},
  ) => {
    signIn({ username: 'marc', preferences: { sessionMenuSide } });
    renderWithProviders(
      <>
        <div role="application">
          <button type="button">desktop</button>
        </div>
        <Overlay
          workspace={{ ...workspace(protocol), ...ws }}
          capabilities={{ clipboardCopy: true, clipboardPaste: true, ...noGrants, extras }}
          protocol={protocol}
          pane={pane}
        />
      </>,
    );
    await userEvent.keyboard('{Control>}{Alt>}m{/Alt}{/Control}');
    return screen.getByRole('dialog', { name: 'Session menu' });
  };
  const menu = () => screen.queryByRole('dialog', { name: 'Session menu' });
  afterEach(() => {
    vi.restoreAllMocks();
    focusDesktop.mockReset();
    onLeave.mockReset();
    delete (navigator as { clipboard?: unknown }).clipboard;
    apiMock.api.post.mockReset();
  });

  it('sits on the right by default, at the top when the profile says so', async () => {
    expect((await open()).className).toContain('inset-y-2.5');
    cleanup();
    expect((await open({}, 'top')).className).toContain('top-2.5');
  });

  // The native menus come out of the left edge.
  it.each(['right', 'top'])('leaves the left edge to a native menu (%s)', async (side) => {
    const free = side === 'top' ? 'md:left-[26rem]' : '100%-26.625rem';
    for (const session of [
      { protocol: 'selkies' },
      { protocol: 'kasmvnc', extras: { showSidebar: 'true' } },
    ]) {
      expect((await open(session, side)).className).toContain(free);
      expect(screen.getByText(/are in the (Selkies|KasmVNC) menu/)).toBeInTheDocument();
      cleanup();
    }
    expect((await open({ protocol: 'kasmvnc' }, side)).className).not.toContain(free);
    expect(screen.queryByText(/on the left edge/)).toBeNull();
  });

  it('takes the keyboard when it opens and gives it back on Escape', async () => {
    expect(await open()).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(menu()).toBeNull();
    expect(focusDesktop).toHaveBeenCalledOnce();
  });

  it('closes when the user goes back to the desktop, unless pinned', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the menu open' }));
    await userEvent.click(screen.getByText('desktop'));
    expect(menu()).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the menu open' }));
    await userEvent.click(screen.getByText('desktop'));
    expect(menu()).toBeNull();
    // It already went there.
    expect(focusDesktop).not.toHaveBeenCalled();
  });

  // A press in a client's iframe never reaches this page as a focusin: the
  // window loses the focus, then the document names the iframe.
  const pressInIframe = () => {
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(screen.getByText('desktop'));
    fireEvent.blur(window);
  };

  it("closes on a press in a client's iframe", async () => {
    await open();
    pressInIframe();
    await waitFor(() => expect(menu()).toBeNull());
  });

  it('stays open when the window alone loses the focus', async () => {
    await open();
    fireEvent.blur(window);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(menu()).toBeInTheDocument();
  });

  it('leaves Escape to the desktop while pinned, unless the focus is in the menu', async () => {
    let escape = false;
    const unwatch = watchTakenKeys((taken) => (escape = taken.escape));
    try {
      await open();
      await userEvent.click(screen.getByRole('button', { name: 'Keep the menu open' }));
      expect(escape).toBe(true);

      await userEvent.click(screen.getByText('desktop'));
      expect(escape).toBe(false);
      await userEvent.keyboard('{Escape}');
      expect(menu()).toBeInTheDocument();

      await userEvent.click(screen.getByRole('heading', { name: 'Clipboard' }));
      expect(escape).toBe(true);
      pressInIframe();
      await waitFor(() => expect(escape).toBe(false));
      vi.restoreAllMocks();

      // Closed from the desktop, then opened again: the menu has the focus.
      await userEvent.click(screen.getByText('desktop'));
      await userEvent.keyboard('{Control>}{Alt>}m{/Alt}{/Control}');
      expect(menu()).toBeNull();
      await userEvent.keyboard('{Control>}{Alt>}m{/Alt}{/Control}');
      expect(menu()).toHaveFocus();
      await userEvent.keyboard('{Escape}');
      expect(menu()).toBeNull();
    } finally {
      unwatch();
    }
  });

  it('follows what the desktop copies while the menu is open', async () => {
    let text = 'old';
    let copied = () => {};
    const live = pane.current as DesktopPaneHandle;
    vi.spyOn(live, 'readRemoteClipboard').mockImplementation(() => text);
    vi.spyOn(live, 'watchRemoteClipboard').mockImplementation((onChange) => {
      copied = onChange;
      return () => undefined;
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    text = 'new';
    act(() => copied());

    expect(screen.getByLabelText('Received from workspace')).toHaveValue('new');
    // "Copied" was said of the old text.
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenLastCalledWith('new');
  });

  it('leaves the session', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it('pauses the workspace, asking first when that deletes its home', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open({}, undefined, { homeDeletionPending: true });
    const pause = screen.getByRole('button', { name: 'Pause' });
    await userEvent.click(pause);
    expect(confirm).toHaveBeenCalledOnce();
    expect(apiMock.api.post).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    apiMock.api.post.mockRejectedValueOnce(new Error('refused by the webhook'));
    await userEvent.click(pause);
    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/pause');
    expect(await screen.findByRole('alert')).toHaveTextContent('refused by the webhook');
  });

  it('shows a refused pause once the menu is closed', async () => {
    let refuse: (e: Error) => void = () => {};
    apiMock.api.post.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await userEvent.keyboard('{Escape}');
    expect(menu()).toBeNull();

    refuse(new Error('refused by the webhook'));

    expect(await screen.findByRole('alert')).toHaveTextContent('refused by the webhook');
  });
});
