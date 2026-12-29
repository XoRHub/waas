// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta, servedProtocol } from '@/test/protocolMeta';
import type { RemoteWorkspace, RemoteWorkspaceInput } from '@/types';
import { RemoteWorkspaceDialog } from './RemoteWorkspaceDialog';

const apiMock = createApiMock({ '/api/v1/meta/protocols': protocolMeta });
const table = apiMock.api.get.getMockImplementation()!;
const serveMeta = (meta: () => Promise<{ data: unknown }>) =>
  apiMock.api.get.mockImplementation((path: string) =>
    path === '/api/v1/meta/protocols' ? meta() : table(path),
  );
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

describe('RemoteWorkspaceDialog', () => {
  beforeEach(() => {
    // The module-level mock survives across tests; drop recorded calls
    // (implementations stay).
    vi.clearAllMocks();
    apiMock.api.get.mockImplementation(table);
    apiMock.route('/api/v1/meta/protocols', protocolMeta);
  });

  const lab = {
    id: 'r1',
    name: 'lab',
    hostname: '10.0.0.5',
    protocol: 'ssh',
    port: 22,
    protocols: [{ name: 'ssh', port: 22, default: true }],
  } as RemoteWorkspace;
  const openAdder = async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Add a protocol/ }));
  };

  it('offers only the protocols the registry allows on a remote machine', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      servedProtocol('vnc'),
      { ...servedProtocol('rdp'), remoteAllowed: false },
      servedProtocol('ssh'),
      servedProtocol('kasmvnc'),
    ]);
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={lab} onClose={() => {}} />);
    await openAdder();
    expect(screen.getByRole('button', { name: 'vnc' })).toBeInTheDocument();
    for (const p of ['rdp', 'kasmvnc']) {
      expect(screen.queryByRole('button', { name: p })).toBeNull();
    }
  });

  it('seeds an added protocol with its served remote port', async () => {
    apiMock.route('/api/v1/meta/protocols', [
      { ...servedProtocol('vnc'), remoteDefaultPort: 5999 },
      servedProtocol('ssh'),
    ]);
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={lab} onClose={() => {}} />);
    await openAdder();
    await userEvent.click(screen.getByRole('button', { name: 'vnc' }));
    expect(screen.getByRole('spinbutton', { name: /port/i })).toHaveValue(5999);
  });

  it('fills the seeded port once the registry arrives', async () => {
    let arrive: (v: { data: unknown }) => void = () => {};
    serveMeta(() => new Promise((resolve) => (arrive = resolve)));
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={null} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: /ssh/i })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: /port/i })).toHaveValue(null);
    arrive({ data: protocolMeta });
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: /port/i })).toHaveValue(22));
  });

  it.each([
    ['failed', () => Promise.reject(new Error('down'))],
    [
      'pre-upgrade cached',
      () =>
        Promise.resolve({
          data: protocolMeta.map(({ name, class: cls, params, capabilities }) => ({
            name,
            class: cls,
            params,
            capabilities,
          })),
        }),
    ],
  ])('keeps an existing machine editable with a %s registry', async (_, meta) => {
    serveMeta(meta);
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={lab} onClose={() => {}} />);
    expect(screen.getByRole('spinbutton', { name: /port/i })).toHaveValue(22);
    // Nothing to add without the remoteAllowed flags.
    await expect(
      screen.findByRole('button', { name: /Add a protocol/ }, { timeout: 250 }),
    ).rejects.toThrow();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
  });

  it('registers a machine: ssh:22 default protocol, empty credentials omitted', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={null} onClose={() => {}} />);

    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'lab box');
    await userEvent.type(screen.getByRole('textbox', { name: 'Host or IP' }), '10.0.0.5');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const [path, input] = apiMock.api.post.mock.calls[0] as unknown as [
      string,
      RemoteWorkspaceInput,
    ];
    expect(path).toBe('/api/v1/remote-workspaces');
    expect(input.name).toBe('lab box');
    expect(input.hostname).toBe('10.0.0.5');
    expect(input.protocols).toEqual([{ name: 'ssh', port: 22, default: true, params: undefined }]);
    // Write-only credentials: nothing typed = nothing sent (server keeps
    // or stays without credentials — never an empty overwrite).
    expect(input.credentials).toBeUndefined();
    expect(input.macAddress).toBeUndefined();
  });

  // Files (SFTP) is the endpoint's opt-in, offered where the registry
  // says so, and it says that an unset host key leaves the server unverified.
  it('enables Files (SFTP) on an ssh endpoint and keeps it across an edit', async () => {
    signIn({ username: 'marc' });
    const { unmount } = renderWithProviders(
      <RemoteWorkspaceDialog remote={lab} onClose={() => {}} />,
    );
    const files = await screen.findByRole('checkbox', { name: 'Files (SFTP)' });
    expect(files).not.toBeChecked();
    expect(screen.queryByText(/identity is not verified/)).toBeNull();
    await userEvent.click(files);
    expect(screen.getByText(/identity is not verified/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [, input] = apiMock.api.put.mock.calls[0] as unknown as [string, RemoteWorkspaceInput];
    expect(input.protocols).toEqual([
      { name: 'ssh', port: 22, default: true, params: undefined, files: true },
    ]);
    unmount();

    renderWithProviders(
      <RemoteWorkspaceDialog
        remote={{
          ...lab,
          protocols: [
            { name: 'ssh', port: 22, default: true, files: true, params: { 'host-key': 'AAAA' } },
            { name: 'rdp', port: 3389 },
          ],
        }}
        onClose={() => {}}
      />,
    );
    expect(await screen.findByRole('checkbox', { name: 'Files (SFTP)' })).toBeChecked();
    expect(screen.queryByText(/identity is not verified/)).toBeNull();
    // rdp has no SFTP: no box.
    await userEvent.click(screen.getByRole('button', { name: 'rdp' }));
    expect(screen.queryByRole('checkbox', { name: 'Files (SFTP)' })).toBeNull();
  });

  // vnc's files go over SSH with a login of their own: the form asks for
  // it once Files is on, warns while none is set, and sends it apart from
  // the screen's credentials.
  it('asks a vnc endpoint with Files for its own SSH login', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <RemoteWorkspaceDialog
        remote={{ ...lab, protocol: 'vnc', port: 5900, protocols: [{ name: 'vnc', port: 5900 }] }}
        onClose={() => {}}
      />,
    );
    const files = await screen.findByRole('checkbox', { name: 'Files (SFTP)' });
    expect(screen.queryByLabelText('SFTP username')).toBeNull();
    await userEvent.click(files);
    expect(screen.getByText(/SSH server's identity is not verified/)).toBeInTheDocument();
    expect(screen.getByText(/Files stay off until/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('SSH port'), '2222');
    expect(screen.getByLabelText(/SSH host key/)).toHaveAttribute(
      'placeholder',
      '203.0.113.10 ssh-ed25519 AAAA…',
    );
    await userEvent.type(screen.getByLabelText(/SSH host key/), 'AAAA');
    await userEvent.type(screen.getByLabelText('SFTP username'), 'ops');
    await userEvent.type(screen.getByLabelText('SFTP password'), 'pw');
    expect(screen.queryByText(/Files stay off until/)).toBeNull();
    expect(screen.queryByText(/SSH server's identity is not verified/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [, input] = apiMock.api.put.mock.calls[0] as unknown as [string, RemoteWorkspaceInput];
    expect(input.protocols).toEqual([
      {
        name: 'vnc',
        port: 5900,
        default: undefined,
        params: undefined,
        files: true,
        sftp: { port: 2222, hostKey: 'AAAA' },
      },
    ]);
    // A password without a key replaces a stored key: guacd would use the key.
    expect(input.credentials).toEqual({
      sftpUsername: 'ops',
      sftpPassword: 'pw',
      sftpPrivateKey: '',
      sftpPassphrase: '',
    });
  });

  // A stored SSH login belongs to one server, and one typed into a
  // fieldset that is gone is not sent.
  it('warns that a moved machine loses its SSH login and sends none once Files is off', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <RemoteWorkspaceDialog
        remote={{
          ...lab,
          protocol: 'vnc',
          port: 5900,
          protocols: [{ name: 'vnc', port: 5900, files: true }],
          credentialKeys: ['sftp-password', 'sftp-username'],
        }}
        onClose={() => {}}
      />,
    );
    await screen.findByRole('checkbox', { name: 'Files (SFTP)' });
    expect(screen.queryByText(/stored SSH login is deleted/)).toBeNull();
    expect(screen.queryByText(/Files stay off until/)).toBeNull();
    await userEvent.type(screen.getByLabelText('SSH port'), '2222');
    expect(screen.getByText(/stored SSH login is deleted/)).toBeInTheDocument();
    expect(screen.getByText(/Files stay off until/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('SFTP password'), 'pw');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Files (SFTP)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [, input] = apiMock.api.put.mock.calls[0] as unknown as [string, RemoteWorkspaceInput];
    expect(input.credentials).toBeUndefined();
  });

  it('asks for the stored password again only when the host really changed', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <RemoteWorkspaceDialog
        remote={{ ...lab, hostname: 'lab.example', credentialKeys: ['password'] }}
        onClose={() => {}}
      />,
    );
    const host = screen.getByRole('textbox', { name: 'Host or IP' });
    await userEvent.clear(host);
    await userEvent.type(host, ' LAB.example ');
    expect(screen.queryByText(/Type them again/)).toBeNull();
    await userEvent.type(host, '2');
    expect(screen.getByText(/Type them again/)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('placeholder', '');
  });

  it('adding a protocol seeds its well-known port and editing goes through PUT', async () => {
    signIn({ username: 'marc' });
    const remote = {
      id: 'r1',
      name: 'lab',
      hostname: '10.0.0.5',
      protocol: 'ssh',
      port: 22,
      protocols: [{ name: 'ssh', port: 22, default: true }],
    } as RemoteWorkspace;
    renderWithProviders(<RemoteWorkspaceDialog remote={remote} onClose={() => {}} />);

    // The adder proposes the unused protocols; picking vnc must
    // seed 5900, not 0.
    // The adder lists the registry's remote protocols: it waits for them.
    await userEvent.click(await screen.findByRole('button', { name: /Add a protocol/ }));
    await userEvent.click(screen.getByRole('button', { name: /vnc/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [path, input] = apiMock.api.put.mock.calls[0] as unknown as [
      string,
      RemoteWorkspaceInput,
    ];
    expect(path).toBe('/api/v1/remote-workspaces/r1');
    expect(input.protocols).toContainEqual({ name: 'vnc', port: 5900, default: false });
    // ssh keeps the default flag: adding never steals it.
    expect(input.protocols?.find((p) => p.name === 'ssh')?.default).toBe(true);
  });

  it('promotes the first survivor when the default protocol is removed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    signIn({ username: 'marc' });
    const remote = {
      ...lab,
      protocols: [
        { name: 'ssh', port: 22, default: true },
        { name: 'vnc', port: 5900 },
        { name: 'rdp', port: 3389 },
      ],
    };
    renderWithProviders(<RemoteWorkspaceDialog remote={remote} onClose={() => {}} />);
    await userEvent.click(screen.getByTitle(/Remove SSH/i));
    expect(screen.getByRole('spinbutton', { name: /port/i })).toHaveValue(5900);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.put).toHaveBeenCalled());
    const [, input] = apiMock.api.put.mock.calls[0] as unknown as [string, RemoteWorkspaceInput];
    expect(input.protocols?.map((p) => [p.name, !!p.default])).toEqual([
      ['vnc', true],
      ['rdp', false],
    ]);
    confirm.mockRestore();
  });

  it('keeps the last endpoint unremovable (a machine without any is unreachable)', () => {
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={null} onClose={() => {}} />);

    // Unlike the template editor (where the list may be emptied while
    // editing, the save being held), a remote machine needs at least
    // one endpoint: the ✕ of the only tab stays disabled.
    const remove = screen.getByTitle('The last protocol cannot be removed');
    expect(remove).toBeDisabled();
  });

  it('typed credentials are sent, blank ones filtered (edit = keep stored)', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<RemoteWorkspaceDialog remote={null} onClose={() => {}} />);

    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'lab');
    await userEvent.type(screen.getByRole('textbox', { name: 'Host or IP' }), 'h');
    await userEvent.type(screen.getByRole('textbox', { name: 'Username' }), 'root');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    const input = (apiMock.api.post.mock.calls[0] as unknown as [string, RemoteWorkspaceInput])[1];
    expect(input.credentials).toEqual({ username: 'root' });
  });
});
