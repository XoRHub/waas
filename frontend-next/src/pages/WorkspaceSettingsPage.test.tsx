// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, browserBack, leftTo, poll, portalTab, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { Workspace } from '@/types';
import { WorkspaceSettingsPage } from './WorkspaceSettingsPage';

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

vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource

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

const show = async (ws: Workspace = workspace, search = '') => {
  apiMock.route('/api/v1/workspaces', [ws]);
  renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, [
    '/',
    `/workspaces/${ws.id}/settings${search}`,
  ]);
  await screen.findByRole('button', { name: /^(Save|Apply)$/ });
};
const here = () => expect(address()).toMatch(/^\/workspaces\/w\d\/settings/);
const form = () => screen.getByRole('button', { name: /^(Save|Apply)$/ }).closest('form')!;

beforeEach(() => {
  apiMock.api.patch.mockReset();
  apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
});

describe('WorkspaceSettingsPage', () => {
  it('choosing a non-default protocol saves it under the workspace id in the profile', async () => {
    signIn({ username: 'marc' });
    await show();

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
    await show();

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
    await show();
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
    await show({ ...workspace, protocols: undefined } as Workspace);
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
    await show({
      ...workspace,
      protocols: [{ name: 'vnc', port: 5901, default: true, resolvedUserParams }],
    } as Workspace);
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
    await show({
      ...workspace,
      id: 'w2',
      protocols: [
        { name: 'kasmvnc', port: 6901, default: true },
        { name: 'vnc', port: 5901 },
      ],
    } as Workspace);

    expect(await screen.findByText(/x: 1/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^vnc/ }));
    expect(screen.queryByText(/KasmVNC configuration/)).toBeNull();
  });
});

describe('WorkspaceSettingsPage — runtime sections', () => {
  it('gates each group on the template ∩ policy rights and PATCHes only the changed fields', async () => {
    apiMock.api.patch.mockClear();
    signIn({ username: 'marc' });
    await show();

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
    await show();

    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await screen.findByRole('button', { name: /Add variable/ });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await leftTo('/');
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('one navigation: Connection, the allowed section, a stored-but-forbidden one greyed, the rest absent', async () => {
    apiMock.api.patch.mockClear();
    signIn({ username: 'marc' });
    await show({
      ...workspace,
      runtime: { ...workspace.runtime, labels: { team: 'blue' } },
    } as Workspace);

    await screen.findByRole('button', { name: 'Environment' });
    expect([...document.querySelectorAll('[data-tab]')].map((tab) => tab.textContent)).toEqual([
      'Connection',
      'Environment',
      'Metadata 🔒',
    ]);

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
    expect(screen.getByText(/not allowed by this template/)).toBeVisible();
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
      await show({
        ...workspace,
        protocols: [
          { name: 'vnc', port: 5901, default: true, resolvedUserParams: ['color-depth'] },
        ],
      } as Workspace);
      const depth = await screen.findByRole('spinbutton');
      await userEvent.type(depth, '99');
      expect(depth).toBeInvalid();

      await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      // Submitted: with nothing to apply, the page is left.
      await leftTo('/');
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
      await show();
      const depth = await screen.findByRole('spinbutton');
      await userEvent.type(depth, '16');
      await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      expect(confirm).toHaveBeenCalledOnce();
      here();

      await userEvent.click(screen.getByRole('button', { name: 'Connection' }));
      await userEvent.clear(depth);
      await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
      await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
      expect(confirm).toHaveBeenCalledOnce();
      await leftTo('/');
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
    await show(stored);
    await userEvent.click(await screen.findByRole('button', { name: /^Metadata/ }));
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();

    // A refetch drops the stored override the entry only existed for:
    // Connection is shown again, so Save — never Apply — is offered.
    apiMock.route('/api/v1/workspaces', [{ ...stored, runtime: undefined }]);
    await poll();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Metadata/ })).toBeNull());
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
    await show();
    await screen.findByRole('button', { name: 'Environment' });

    // What Enter does in a field of the hosting form (implicit submit).
    fireEvent.submit(form());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    fireEvent.submit(form());

    expect(apiMock.api.patch).toHaveBeenCalledTimes(1);
    expect(apiMock.api.patch.mock.calls[0][0]).toBe('/api/v1/me');
  });

  it('says so in the Connection section when the workspace has no runtime section', async () => {
    signIn({ username: 'marc' });
    await show({ ...workspace, templateRef: 'locked', runtime: undefined } as Workspace);
    const note = await screen.findByText(/delegates no runtime setting/);
    expect(note.closest('[data-panel]')).toHaveAttribute('data-panel', 'connection');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

describe('WorkspaceSettingsPage — edits on the other side', () => {
  const open = async (accept: boolean) => {
    apiMock.api.patch.mockClear();
    apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(accept);
    signIn({ username: 'marc' });
    await show();
    return { confirm };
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
    const { confirm } = await open(accept);
    await editEnv();
    await section('Connection');
    await chooseProtocol(/^ssh/);
    await click('Save');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Save anyway/));
    if (accept) await leftTo('/');
    else here();
    expect(patched()).toEqual(accept ? ['/api/v1/me'] : []);
  });

  it.each([true, false])(
    'Apply with unsaved connection changes asks first (%s)',
    async (accept) => {
      const { confirm } = await open(accept);
      await chooseProtocol(/^ssh/);
      await editEnv();
      await click('Apply');

      expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Apply anyway/));
      if (accept) await leftTo('/');
      else here();
      expect(patched()).toEqual(accept ? ['/api/v1/workspaces/w1/overrides'] : []);
    },
  );

  it.each([true, false])(
    'Apply with nothing to apply still asks before closing (%s)',
    async (accept) => {
      const { confirm } = await open(accept);
      await chooseProtocol(/^ssh/);
      await section('Environment');
      await click('Apply');

      expect(confirm).toHaveBeenCalledOnce();
      if (accept) await leftTo('/');
      else here();
      expect(patched()).toEqual([]);
    },
  );

  it('reverted edits on the other side do not prompt', async () => {
    const { confirm } = await open(false);
    await chooseProtocol(/^ssh/);
    await chooseProtocol(/^vnc/);
    await editEnv();
    await userEvent.type(screen.getByDisplayValue('http://proxy:31289'), '{Backspace}');
    await section('Connection');
    await click('Save');
    await leftTo('/');
    expect(patched()).toEqual(['/api/v1/me']);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('no prompt for a saved protocol the workspace no longer offers', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signIn({ username: 'marc', preferences: { workspaceSettings: { w1: { protocol: 'rdp' } } } });
    await show();
    await section('Environment');
    await click('Apply');

    await leftTo('/');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a profile save in flight disables Apply too, without prompting', async () => {
    const { confirm } = await open(false);
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    await chooseProtocol(/^ssh/);
    await click('Save');
    await section('Environment');

    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.submit(form());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Enter in a Connection section asks once and saves once', async () => {
    const { confirm } = await open(true);
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    await editEnv();
    await section('Connection');
    // What Enter does (implicit submit); the second one finds the save in flight.
    fireEvent.submit(form());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    fireEvent.submit(form());

    expect(patched()).toEqual(['/api/v1/me']);
    expect(confirm).toHaveBeenCalledOnce();
  });
});

describe('WorkspaceSettingsPage — delegated KasmVNC settings', () => {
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
  const open = async (settable: string[], stored: Record<string, string>, kept?: string[]) => {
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
    await show(kasm(settable, stored, kept));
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
    await open([FPS], { [FPS]: '30', [RESIZE]: 'false' });
    await screen.findByLabelText(/Max frames/);
    await edit();
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('switching section while the settings are saving still saves the profile', async () => {
    await open([FPS], {});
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
    await open([FPS, WIDTH], { [RESIZE]: 'false' });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(screen.queryByText('Resize to the browser window')).toBeNull();
    expect(screen.getByText(/desktop\.allow_resize = false/)).toBeInTheDocument();
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({ [FPS]: '30' }));
  });

  it('sends back what an admin set for an owner who is no longer one, unless told to remove it', async () => {
    await open([FPS], { [RESIZE]: 'false' }, [RESIZE]);
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(
      screen.getByText(/Set by an administrator.*desktop\.allow_resize = false/),
    ).toBeInTheDocument();
    await save();
    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [RESIZE]: 'false', [FPS]: '30' }),
    );

    cleanup();
    await open([FPS], { [FPS]: '30', [RESIZE]: 'false' }, [RESIZE]);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Remove them when I save' }));
    await save();
    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({ [FPS]: '30' }));
  });

  it('keeps the values of a workspace an admin created, whoever edits it', async () => {
    // The signed-in user is no admin: the server's list decides.
    await open([FPS, WIDTH, RESIZE], { [RESIZE]: 'false' });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(screen.queryByText(/No longer open to you/)).toBeNull();
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [RESIZE]: 'false', [FPS]: '30' }),
    );
  });

  it('clearing the last value sends an empty map', async () => {
    await open([FPS], { [FPS]: '30' });
    await userEvent.clear(await screen.findByLabelText(/Max frames per second/));
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({}));
  });

  it('a refused PATCH keeps the profile unsaved', async () => {
    await open([FPS], {});
    apiMock.api.patch.mockRejectedValueOnce(new Error('denied by policy'));
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    await save();

    expect(await screen.findByText('denied by policy')).toBeInTheDocument();
    expect(apiMock.api.patch).toHaveBeenCalledTimes(1);
  });

  it('a value polled while open is not overwritten by the draft', async () => {
    await open([FPS, WIDTH], { [FPS]: '30' });
    await userEvent.type(await screen.findByLabelText(/Desktop width/), '1280');
    apiMock.route('/api/v1/workspaces', [kasm([FPS, WIDTH], { [FPS]: '60' })]);
    await poll();
    await waitFor(() => expect(screen.getByLabelText(/Max frames per second/)).toHaveValue(60));
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [FPS]: '60', [WIDTH]: '1280' }),
    );
  });

  it('lets the user clear stored values when no name is settable any more', async () => {
    await open([], { [FPS]: '30' });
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
      await open([], {});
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

describe('WorkspaceSettingsPage — as a page', () => {
  beforeEach(() => signIn({ username: 'marc' }));
  const leaveDialog = () => screen.findByRole('dialog', { name: /Leave without saving/ });
  const editEnv = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await userEvent.type(screen.getByDisplayValue('http://proxy:3128'), '9');
  };

  it('is named after the workspace, and starts at its title', async () => {
    await show();
    const title = screen.getByRole('heading', { level: 1, name: 'Settings of “Marc box”' });
    expect(title).toHaveFocus();
  });

  it('opens the section of the address, once the rights are known', async () => {
    await show(workspace, '?section=env');
    expect(screen.getByRole('button', { name: 'Environment' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(address()).toBe('/workspaces/w1/settings?section=env');
  });

  it('opens on Connection for a section the user may not see', async () => {
    await show(workspace, '?section=placement');
    await waitFor(() => expect(address()).toBe('/workspaces/w1/settings?section=connection'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('goes back to the portal in one step, whatever the sections visited', async () => {
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Environment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Connection' }));
    await browserBack();
    await leftTo('/');
  });

  it('leaves at once while nothing changed, to the workspaces', async () => {
    await show();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await leftTo('/');
    expect(portalTab()).toBe('workspaces');
  });

  it.each([
    ['a runtime change', editEnv],
    [
      'a connection change',
      async () => {
        await userEvent.click(screen.getByRole('button', { name: /^ssh/ }));
        await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
      },
    ],
  ])('asks before %s is lost', async (_what, edit) => {
    await show();
    await edit();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await browserBack();
    await userEvent.click(within(await leaveDialog()).getByRole('button', { name: 'Cancel' }));
    here();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(
      within(await leaveDialog()).getByRole('button', { name: 'Leave the page' }),
    );
    await leftTo('/');
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('saves once on a double click, and does not come back once saved', async () => {
    await show();
    await editEnv();
    await userEvent.dblClick(screen.getByRole('button', { name: 'Apply' }));
    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
    await browserBack();
    expect(address()).toBe('/');
  });

  it('saves once while Enter is held, and again after a refusal', async () => {
    await show();
    await editEnv();
    apiMock.api.patch.mockRejectedValueOnce(new Error('denied by policy'));
    fireEvent.submit(form());
    fireEvent.submit(form());
    await screen.findByRole('alert');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
    fireEvent.submit(form());
    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledTimes(2);
  });

  it('stays, with the reason, when the server refuses', async () => {
    await show();
    await editEnv();
    apiMock.api.patch.mockRejectedValueOnce(new Error('denied by policy'));
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('denied by policy');
    here();
    await browserBack();
    expect(await leaveDialog()).toBeInTheDocument();
  });

  it('keeps what was entered when the rights are read again', async () => {
    const get = apiMock.api.get.getMockImplementation()!;
    // Failed without data: the next read is a first load again.
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/catalog' ? Promise.reject(new Error('down')) : get(path),
    );
    try {
      await show();
      await editEnv();
      apiMock.api.get.mockImplementation((path) =>
        path === '/api/v1/catalog' ? new Promise(() => {}) : get(path),
      );
      await poll();
      expect(screen.getByDisplayValue('http://proxy:31289')).toBeInTheDocument();
    } finally {
      apiMock.api.get.mockImplementation(get);
    }
  });

  it('says so when the workspace is gone or could not be loaded', async () => {
    const at = ['/', '/workspaces/w9/settings'];
    apiMock.route('/api/v1/workspaces', [workspace]);
    renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, at);
    expect(await screen.findByText('This workspace no longer exists.')).toBeInTheDocument();
    cleanup();

    const get = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/workspaces' ? Promise.reject(new Error('down')) : get(path),
    );
    renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, at);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    apiMock.api.get.mockImplementation(get);
    await userEvent.click(retry);
    expect(await screen.findByText('This workspace no longer exists.')).toBeInTheDocument();
  });

  it('lists what the user can change', async () => {
    await show();
    const rights = screen.getByRole('heading', { name: 'What you can change' }).parentElement!;
    expect(
      within(rights)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Connection', 'Environment']);
  });
});
