// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { Workspace } from '@/types';
import { ConnectionSettingsDialog } from './ConnectionSettingsDialog';

const apiMock = createApiMock({
  '/api/v1/meta/protocols': [
    { name: 'vnc', params: [] },
    { name: 'ssh', params: [] },
  ],
  // The runtime sections resolve the template (rights + sizing) exactly
  // like the creation dialog: template ∩ policy, webhook-mirrored.
  '/api/v1/workspace-templates': [
    { name: 'xfce', displayName: 'XFCE', os: 'linux', allowedOverrides: ['env'] },
  ],
  '/api/v1/catalog': [],
  '/api/v1/me/quota': {},
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const workspace = {
  id: 'w1',
  name: 'marc',
  displayName: 'Marc box',
  templateRef: 'xfce',
  phase: 'Running',
  protocols: [
    { name: 'vnc', port: 5901, default: true },
    { name: 'ssh', port: 22 },
  ],
  runtime: { env: [{ name: 'HTTP_PROXY', value: 'http://proxy:3128' }] },
} as Workspace;

describe('ConnectionSettingsDialog', () => {
  it('choosing a non-default protocol saves it under the workspace id in the profile', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);

    // Switch to the ssh tab and mark it as the connection choice.
    await userEvent.click(screen.getByRole('button', { name: /ssh/i }));
    await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [path, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, { protocol?: string }> } },
    ];
    expect(path).toBe('/api/v1/me');
    expect(body.preferences.workspaceSettings.w1.protocol).toBe('ssh');
  });

  it('keeping the default protocol with no params removes the per-workspace entry', async () => {
    signIn({
      username: 'marc',
      preferences: { workspaceSettings: { w1: { protocol: 'ssh' } } },
    });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);

    // Back to the default protocol: the stored override must be dropped,
    // not overwritten with a no-op entry.
    await userEvent.click(screen.getByRole('button', { name: /vnc/i }));
    await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const lastCall = apiMock.api.patch.mock.calls.at(-1) as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, unknown> } },
    ];
    const body = lastCall[1];
    expect(body.preferences.workspaceSettings).not.toHaveProperty('w1');
  });

  it('does not save back a protocol the workspace no longer offers', async () => {
    apiMock.api.patch.mockClear();
    const params = { 'color-depth': '16' };
    signIn({
      username: 'marc',
      preferences: { workspaceSettings: { w1: { protocol: 'rdp', params } } },
    });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, object> } },
    ];
    // Its params stay filed under it, never under the default.
    expect(body.preferences.workspaceSettings.w1).toEqual({ paramsByProtocol: { rdp: params } });
  });

  it('keeps the saved protocol when the workspace lists none', async () => {
    apiMock.api.patch.mockClear();
    const params = { 'color-depth': '16' };
    signIn({
      username: 'marc',
      preferences: { workspaceSettings: { w1: { protocol: 'rdp', params } } },
    });
    renderWithProviders(
      <ConnectionSettingsDialog
        workspace={{ ...workspace, protocols: undefined } as Workspace}
        onClose={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, object> } },
    ];
    expect(body.preferences.workspaceSettings.w1).toEqual({
      protocol: 'rdp',
      params,
      paramsByProtocol: { rdp: params },
    });
  });

  it.each([
    ['only the params the user may still override', ['color-depth'], { 'color-depth': '16' }],
    ['no param when none may be overridden', [], undefined],
    [
      'every param when the rights are unknown',
      undefined,
      { 'enable-audio': 'true', 'color-depth': '16' },
    ],
  ])('saves %s', async (_, resolvedUserParams, want) => {
    apiMock.api.patch.mockClear();
    signIn({
      username: 'marc',
      preferences: {
        workspaceSettings: { w1: { params: { 'enable-audio': 'true', 'color-depth': '16' } } },
      },
    });
    renderWithProviders(
      <ConnectionSettingsDialog
        workspace={
          {
            ...workspace,
            protocols: [{ name: 'vnc', port: 5901, default: true, resolvedUserParams }],
          } as Workspace
        }
        onClose={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, { params?: object }> } },
    ];
    expect(body.preferences.workspaceSettings.w1?.params).toEqual(want);
  });

  it('shows the effective config read-only on the kasmvnc tab only', async () => {
    // kasmvnc+vnc never coexist on a real template (exclusive): this pair
    // only contrasts the native-config viewer with a guacd one.
    apiMock.route('/api/v1/workspaces/w2/protocols/kasmvnc/config', { config: 'x: 1\n' });
    signIn({ username: 'marc' });
    renderWithProviders(
      <ConnectionSettingsDialog
        workspace={
          {
            ...workspace,
            id: 'w2',
            protocols: [
              { name: 'kasmvnc', port: 6901, default: true },
              { name: 'vnc', port: 5901 },
            ],
          } as Workspace
        }
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText(/x: 1/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^vnc/ }));
    expect(screen.queryByText(/KasmVNC configuration/)).toBeNull();
  });
});

describe('ConnectionSettingsDialog — runtime sections', () => {
  it('gates each group on the template ∩ policy rights and PATCHes only the changed fields', async () => {
    apiMock.api.patch.mockClear();
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);

    // env is allowed by the template: its entry exists and is editable,
    // seeded with the current override. The right-less groups with
    // nothing stored get NO entry at all.
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    const addVar = await screen.findByRole('button', { name: /Add variable/ });
    expect(screen.getByDisplayValue('HTTP_PROXY')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Node placement' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Metadata' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Schedule' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resources' })).toBeNull();

    await userEvent.click(addVar);
    const names = screen.getAllByPlaceholderText('NAME');
    await userEvent.type(names[names.length - 1], 'FOO');
    const values = screen.getAllByPlaceholderText('value');
    await userEvent.type(values[values.length - 1], 'bar');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [path, body] = apiMock.api.patch.mock.calls.at(-1) as unknown as [
      string,
      { env?: { name: string; value: string }[]; nodeSelector?: unknown; resources?: unknown },
    ];
    expect(path).toBe('/api/v1/workspaces/w1/overrides');
    // The PROVIDED field replaces the override wholesale (current rows +
    // the new one); untouched groups must stay absent from the payload.
    expect(body.env).toEqual([
      { name: 'HTTP_PROXY', value: 'http://proxy:3128' },
      { name: 'FOO', value: 'bar' },
    ]);
    expect(body).not.toHaveProperty('nodeSelector');
    expect(body).not.toHaveProperty('tolerations');
    expect(body).not.toHaveProperty('resources');
  });

  it('closes without a request when nothing changed', async () => {
    apiMock.api.patch.mockClear();
    signIn({ username: 'marc' });
    const onClose = vi.fn();
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={onClose} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await screen.findByRole('button', { name: /Add variable/ });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onClose).toHaveBeenCalled();
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('one navigation: Connection, the allowed section, a stored-but-forbidden one greyed, the rest absent', async () => {
    apiMock.api.patch.mockClear();
    signIn({ username: 'marc' });
    renderWithProviders(
      <ConnectionSettingsDialog
        // labels are stored but the template only delegates env.
        workspace={
          { ...workspace, runtime: { ...workspace.runtime, labels: { team: 'blue' } } } as Workspace
        }
        onClose={() => {}}
      />,
    );

    const nav = screen.getByRole('navigation', { name: 'Sections' });
    await within(nav).findByRole('button', { name: 'Environment' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Connection', 'Environment', 'Metadata 🔒']);
    // No Compute/Placement entry survives the rights: no such heading.
    expect(within(nav).queryByText('Compute')).toBeNull();
    expect(within(nav).queryByText('Placement')).toBeNull();

    // The footer follows the single active section.
    expect(screen.getByRole('button', { name: 'Connection' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    const locked = screen.getByRole('button', { name: /^Metadata/ });
    expect(locked).toHaveAccessibleName('Metadata not allowed by this template or your policy');
    expect(locked.className).toContain('text-muted');
    await userEvent.click(locked);
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Read-only content, as stored.
    expect(screen.getByDisplayValue('team')).toBeDisabled();
  });

  it('an out-of-range connection param never blocks Apply from a runtime section', async () => {
    apiMock.api.patch.mockClear();
    // The Connection controls sit in the runtime <form>: a bounded
    // number field there must not veto the overrides submit.
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'vnc',
        params: [
          {
            name: 'color-depth',
            protocols: ['vnc'],
            kind: 'int',
            min: 8,
            max: 32,
            tier: 'ui',
            category: 'display',
            live: false,
            description: '',
          },
        ],
      },
      { name: 'ssh', params: [] },
    ]);
    try {
      // The typed param is unsaved: accept losing it.
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      signIn({ username: 'marc' });
      const onClose = vi.fn();
      renderWithProviders(
        <ConnectionSettingsDialog
          workspace={
            {
              ...workspace,
              protocols: [
                { name: 'vnc', port: 5901, default: true, resolvedUserParams: ['color-depth'] },
              ],
            } as Workspace
          }
          onClose={onClose}
        />,
      );
      const depth = await screen.findByRole('spinbutton');
      await userEvent.type(depth, '99');
      expect(depth).toBeInvalid();

      await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      // Submitted (nothing to apply: plain close), still on Environment.
      expect(onClose).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Environment' })).toHaveAttribute(
        'aria-current',
        'true',
      );
      expect(apiMock.api.patch).not.toHaveBeenCalled();
    } finally {
      apiMock.route('/api/v1/meta/protocols', [
        { name: 'vnc', params: [] },
        { name: 'ssh', params: [] },
      ]);
    }
  });

  it('Apply asks for an edited connection param, not for one cleared again', async () => {
    apiMock.api.patch.mockClear();
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'vnc',
        params: [
          {
            name: 'color-depth',
            protocols: ['vnc'],
            kind: 'int',
            tier: 'ui',
            category: 'display',
            live: false,
            description: '',
          },
        ],
      },
    ]);
    try {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      signIn({ username: 'marc', role: 'admin' });
      const onClose = vi.fn();
      renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={onClose} />);
      const depth = await screen.findByRole('spinbutton');
      await userEvent.type(depth, '16');
      await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      expect(confirm).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole('button', { name: 'Connection' }));
      await userEvent.clear(depth);
      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      expect(confirm).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalled();
    } finally {
      apiMock.route('/api/v1/meta/protocols', [
        { name: 'vnc', params: [] },
        { name: 'ssh', params: [] },
      ]);
    }
  });

  it('the footer follows the section really shown when the active one disappears', async () => {
    signIn({ username: 'marc' });
    const stored = {
      ...workspace,
      runtime: { labels: { team: 'blue' } },
    } as Workspace;
    const { rerender } = renderWithProviders(
      <ConnectionSettingsDialog workspace={stored} onClose={() => {}} />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Metadata/ }));
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();

    // A refetch drops the stored override the entry only existed for:
    // Connection is shown again, so Save — never Apply — is offered.
    rerender(
      <ConnectionSettingsDialog workspace={{ ...stored, runtime: undefined }} onClose={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /^Metadata/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Connection' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('Enter in a Connection control saves the profile once, never the overrides', async () => {
    apiMock.api.patch.mockClear();
    // A save that stays in flight: a second Enter must not send another.
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Environment' });

    // What Enter does in a field of the hosting form (implicit submit).
    const form = document.getElementById('workspace-runtime-form') as HTMLFormElement;
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    fireEvent.submit(form);

    expect(apiMock.api.patch).toHaveBeenCalledTimes(1);
    expect(apiMock.api.patch.mock.calls[0][0]).toBe('/api/v1/me');
  });

  it('the section <select> (narrow screens) switches the panel and the footer', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Environment' });

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Section' }), 'env');
    expect(screen.getByDisplayValue('HTTP_PROXY')).toBeVisible();
    expect(
      screen.getByRole('radio', { name: /Connect with this protocol/, hidden: true }),
    ).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
  });

  it('says so in the Connection section when the workspace has no runtime section', async () => {
    signIn({ username: 'marc' });
    renderWithProviders(
      <ConnectionSettingsDialog
        // Nothing stored and a template the mock does not serve: no
        // right at all, hence no runtime section.
        workspace={{ ...workspace, templateRef: 'locked', runtime: undefined } as Workspace}
        onClose={() => {}}
      />,
    );
    const note = await screen.findByText(/delegates no runtime setting/);
    expect(note.closest('[data-panel]')).toHaveAttribute('data-panel', 'connection');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

describe('ConnectionSettingsDialog — edits on the other side', () => {
  const open = (accept: boolean) => {
    apiMock.api.patch.mockClear();
    apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(accept);
    const onClose = vi.fn();
    signIn({ username: 'marc' });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={onClose} />);
    return { confirm, onClose };
  };
  const section = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name }));
  const editEnv = async () => {
    await section('Environment');
    await userEvent.type(screen.getByDisplayValue('http://proxy:3128'), '9');
  };
  const chooseProtocol = async (name: RegExp) => {
    await userEvent.click(screen.getByRole('button', { name }));
    await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
  };
  const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
  const patched = () => apiMock.api.patch.mock.calls.map((call) => call[0]);

  it.each([true, false])('Save with unapplied runtime changes asks first (%s)', async (accept) => {
    const { confirm, onClose } = open(accept);
    await editEnv();
    await section('Connection');
    await chooseProtocol(/^ssh/);
    await click('Save');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Save anyway/));
    if (accept) await waitFor(() => expect(onClose).toHaveBeenCalled());
    else expect(onClose).not.toHaveBeenCalled();
    expect(patched()).toEqual(accept ? ['/api/v1/me'] : []);
  });

  it.each([true, false])(
    'Apply with unsaved connection changes asks first (%s)',
    async (accept) => {
      const { confirm, onClose } = open(accept);
      await chooseProtocol(/^ssh/);
      await editEnv();
      await click('Apply');

      expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Apply anyway/));
      if (accept) await waitFor(() => expect(onClose).toHaveBeenCalled());
      else expect(onClose).not.toHaveBeenCalled();
      expect(patched()).toEqual(accept ? ['/api/v1/workspaces/w1/overrides'] : []);
    },
  );

  it.each([true, false])(
    'Apply with nothing to apply still asks before closing (%s)',
    async (accept) => {
      const { confirm, onClose } = open(accept);
      await chooseProtocol(/^ssh/);
      await section('Environment');
      await click('Apply');

      expect(confirm).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledTimes(accept ? 1 : 0);
      expect(patched()).toEqual([]);
    },
  );

  it('reverted edits on the other side do not prompt', async () => {
    const { confirm, onClose } = open(false);
    await chooseProtocol(/^ssh/);
    await chooseProtocol(/^vnc/);
    await editEnv();
    await userEvent.type(screen.getByDisplayValue('http://proxy:31289'), '{Backspace}');
    await click('Apply');
    expect(onClose).toHaveBeenCalled();

    await section('Connection');
    await click('Save');
    await waitFor(() => expect(patched()).toEqual(['/api/v1/me']));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('no prompt for a saved protocol the workspace no longer offers', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onClose = vi.fn();
    signIn({ username: 'marc', preferences: { workspaceSettings: { w1: { protocol: 'rdp' } } } });
    renderWithProviders(<ConnectionSettingsDialog workspace={workspace} onClose={onClose} />);
    await section('Environment');
    await click('Apply');

    expect(onClose).toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a profile save in flight disables Apply too, without prompting', async () => {
    const { confirm } = open(false);
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    await chooseProtocol(/^ssh/);
    await click('Save');
    await section('Environment');

    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.submit(document.getElementById('workspace-runtime-form') as HTMLFormElement);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Enter in a Connection section asks once and saves once', async () => {
    const { confirm } = open(true);
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    await editEnv();
    await section('Connection');
    // What Enter does (implicit submit); the second one finds the save in flight.
    const form = document.getElementById('workspace-runtime-form') as HTMLFormElement;
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    fireEvent.submit(form);

    expect(patched()).toEqual(['/api/v1/me']);
    expect(confirm).toHaveBeenCalledOnce();
  });
});

describe('ConnectionSettingsDialog — delegated KasmVNC settings', () => {
  const FPS = 'encoding.max_frame_rate';
  const WIDTH = 'desktop.resolution.width';
  const RESIZE = 'desktop.allow_resize';
  // What is settable is the server's judgment, carried by the workspace.
  const kasm = (settable: string[], stored: Record<string, string>, kept?: string[]) =>
    ({
      ...workspace,
      id: 'w3',
      protocols: [{ name: 'kasmvnc', port: 6901, default: true }],
      settableProtocolSettings: settable,
      keptProtocolSettings: kept,
      runtime: { protocolSettings: stored },
    }) as unknown as Workspace;
  const setting = (name: string, kind: string) => ({
    name,
    kind,
    tier: 'ui',
    category: 'display',
    description: '',
  });
  const open = (settable: string[], stored: Record<string, string>, kept?: string[]) => {
    apiMock.api.patch.mockClear();
    apiMock.route('/api/v1/meta/protocols', [
      {
        name: 'kasmvnc',
        params: [],
        settings: [setting(FPS, 'int'), setting(WIDTH, 'int'), setting(RESIZE, 'bool')],
      },
    ]);
    apiMock.route('/api/v1/workspaces/w3/protocols/kasmvnc/config', { config: '' });
    signIn({ username: 'marc' });
    return renderWithProviders(
      <ConnectionSettingsDialog workspace={kasm(settable, stored, kept)} onClose={() => {}} />,
    );
  };
  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
  const overridesPatch = (protocolSettings: Record<string, string>) => [
    '/api/v1/workspaces/w3/overrides',
    { protocolSettings },
  ];

  it.each([
    ['an edited setting', async () => userEvent.type(screen.getByLabelText(/Max frames/), '0')],
    [
      'removing stale settings',
      async () =>
        userEvent.click(screen.getByRole('checkbox', { name: 'Remove them when I save' })),
    ],
  ])('Apply asks before losing %s', async (_, edit) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open([FPS], { [FPS]: '30', [RESIZE]: 'false' });
    await screen.findByLabelText(/Max frames/);
    await edit();
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('switching section while the settings are saving still saves the profile', async () => {
    open([FPS], {});
    let release = () => {};
    apiMock.api.patch.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ data: {} } as never))),
    );
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    release();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[1][0]).toBe('/api/v1/me');
  });

  it('announces a stored value that is no longer settable and drops it on save', async () => {
    open([FPS, WIDTH], { [RESIZE]: 'false' });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(screen.queryByText('Resize to the browser window')).toBeNull();
    expect(screen.getByText(/desktop\.allow_resize = false/)).toBeInTheDocument();
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({ [FPS]: '30' }));
  });

  it('sends back what an admin set for an owner who is no longer one, unless told to remove it', async () => {
    open([FPS], { [RESIZE]: 'false' }, [RESIZE]);
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(
      screen.getByText(/Set by an administrator.*desktop\.allow_resize = false/),
    ).toBeInTheDocument();
    await save();
    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [RESIZE]: 'false', [FPS]: '30' }),
    );

    apiMock.api.patch.mockClear();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove them when I save' }));
    await save();
    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({ [FPS]: '30' }));
  });

  it('keeps the values of a workspace an admin created, whoever edits it', async () => {
    // The signed-in user is no admin: the server's list decides.
    open([FPS, WIDTH, RESIZE], { [RESIZE]: 'false' });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(screen.queryByText(/No longer open to you/)).toBeNull();
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [RESIZE]: 'false', [FPS]: '30' }),
    );
  });

  it('clearing the last value sends an empty map', async () => {
    open([FPS], { [FPS]: '30' });
    await userEvent.clear(await screen.findByLabelText(/Max frames per second/));
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({}));
  });

  it('a refused PATCH keeps the profile unsaved', async () => {
    open([FPS], {});
    apiMock.api.patch.mockRejectedValueOnce(new Error('denied by policy'));
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    await save();

    expect(await screen.findByText('denied by policy')).toBeInTheDocument();
    expect(apiMock.api.patch).toHaveBeenCalledTimes(1);
  });

  it('a value polled while open is not overwritten by the draft', async () => {
    const { rerender } = open([FPS, WIDTH], { [FPS]: '30' });
    await userEvent.type(await screen.findByLabelText(/Desktop width/), '1280');
    rerender(
      <ConnectionSettingsDialog
        workspace={kasm([FPS, WIDTH], { [FPS]: '60' })}
        onClose={() => {}}
      />,
    );
    expect(screen.getByLabelText(/Max frames per second/)).toHaveValue(60);
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [FPS]: '60', [WIDTH]: '1280' }),
    );
  });

  it('lets the user clear stored values when no name is settable any more', async () => {
    open([], { [FPS]: '30' });
    expect(await screen.findByText(/encoding\.max_frame_rate = 30/)).toBeInTheDocument();
    expect(screen.queryByText(/delegates no runtime setting/)).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove them when I save' }));
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({}));
  });

  it('offers nothing when nothing is settable', async () => {
    const templates = await apiMock.api.get('/api/v1/workspace-templates');
    apiMock.route('/api/v1/workspace-templates', [{ name: 'xfce' }]);
    try {
      open([], {});
      await screen.findByText(/delegates no runtime setting/);
      expect(screen.queryByText('Max frames per second')).toBeNull();
      await save();

      await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(1));
      expect(apiMock.api.patch.mock.calls[0]).toEqual([
        '/api/v1/me',
        expect.anything(),
        expect.any(AbortSignal),
      ]);
    } finally {
      apiMock.route('/api/v1/workspace-templates', templates.data);
    }
  });
});
