// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, browserBack, leftTo, poll, portalTab, renderPage, tabName } from '@/test/page';
import { signIn } from '@/test/render';
import en from '@/i18n/locales/en.json';
import { createApiMock } from '@/test/apiMock';
import { useToastStore } from '@/stores/toastStore';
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
  await screen.findByRole('button', { name: 'Save' });
};
const here = () => expect(address()).toMatch(/^\/workspaces\/w\d\/settings/);
const chooseProtocol = async (name: RegExp) => {
  await userEvent.click(screen.getByRole('button', { name }));
  await userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
};
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
const patched = () => apiMock.api.patch.mock.calls.map((call) => call[0]);
const form = () => screen.getByRole('button', { name: 'Save' }).closest('form')!;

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
    await chooseProtocol(/^ssh/);
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      { preferences: { workspaceSettings: Record<string, object> } },
    ];
    // Its params stay filed under it, never under another one.
    expect(body.preferences.workspaceSettings.w1).toEqual({
      protocol: 'ssh',
      paramsByProtocol: { rdp: params },
    });
  });

  it('keeps the saved protocol when the workspace lists none', async () => {
    apiMock.api.patch.mockClear();
    const params = { 'color-depth': '16' };
    signIn({
      username: 'marc',
      preferences: { workspaceSettings: { w1: { protocol: 'rdp', params } } },
    });
    await show({ ...workspace, protocols: undefined } as Workspace);
    await save();
    await leftTo('/');
    expect(apiMock.api.patch).not.toHaveBeenCalled();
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
      protocols: [
        { name: 'vnc', port: 5901, default: true, resolvedUserParams },
        { name: 'ssh', port: 22 },
      ],
    } as Workspace);
    await chooseProtocol(/^ssh/);
    await save();

    await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
    const [, body] = apiMock.api.patch.mock.calls[0] as unknown as [
      string,
      {
        preferences: {
          workspaceSettings: Record<string, { paramsByProtocol?: Record<string, object> }>;
        };
      },
    ];
    expect(body.preferences.workspaceSettings.w1.paramsByProtocol?.vnc).toEqual(want);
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
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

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
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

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

    expect(screen.getByRole('button', { name: 'Connection' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    const locked = screen.getByRole('button', { name: /^Metadata/ });
    expect(locked).toHaveAccessibleName('Metadata not allowed by this template or your policy');
    // Not the look every inactive tab has.
    expect(locked).toHaveClass('bg-soft');
    expect(screen.getByRole('button', { name: 'Environment' })).not.toHaveClass('bg-soft');
    await userEvent.click(locked);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByText(/not allowed by this template/)).toBeVisible();
    // Read-only content, as stored.
    expect(screen.getByDisplayValue('team')).toBeDisabled();
  });

  it('an out-of-range connection param never blocks Save from a runtime section', async () => {
    apiMock.api.patch.mockClear();
    // The Connection controls sit in the runtime <form>: a bounded
    // number field there must not veto the submit: the server judges.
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
      await save();
      await leftTo('/');
      expect(patched()).toEqual(['/api/v1/me']);
    } finally {
      apiMock.route('/api/v1/meta/protocols', [
        { name: 'vnc', params: [] },
        { name: 'ssh', params: [] },
      ]);
    }
  });

  it('a connection param typed then cleared again is no change', async () => {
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
      signIn({ username: 'marc', role: 'admin' });
      await show();
      const depth = await screen.findByRole('spinbutton');
      await userEvent.type(depth, '16');
      await userEvent.clear(depth);
      await save();
      await leftTo('/');
      expect(apiMock.api.patch).not.toHaveBeenCalled();
    } finally {
      apiMock.route('/api/v1/meta/protocols', [
        { name: 'vnc', params: [] },
        { name: 'ssh', params: [] },
      ]);
    }
  });

  it('falls back to Connection when the active section disappears', async () => {
    signIn({ username: 'marc' });
    const stored = {
      ...workspace,
      runtime: { labels: { team: 'blue' } },
    } as Workspace;
    await show(stored);
    await userEvent.click(await screen.findByRole('button', { name: /^Metadata/ }));

    // A refetch drops the stored override the entry only existed for.
    apiMock.route('/api/v1/workspaces', [{ ...stored, runtime: undefined }]);
    await poll();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Metadata/ })).toBeNull());
    expect(screen.getByRole('button', { name: 'Connection' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('Enter in a Connection control saves the profile once', async () => {
    apiMock.api.patch.mockClear();
    // A save that stays in flight: a second Enter must not send another.
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    signIn({ username: 'marc' });
    await show();
    await chooseProtocol(/^ssh/);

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

describe('WorkspaceSettingsPage — one Save for both parts', () => {
  const OVERRIDES = '/api/v1/workspaces/w1/overrides';
  const ME = '/api/v1/me';
  const open = async () => {
    signIn({ username: 'marc' });
    await show();
  };
  const section = async (name: string) =>
    userEvent.click(await screen.findByRole('button', { name: tabName(name) }));
  const editEnv = async (text = '9') => {
    await section('Environment');
    await userEvent.type(screen.getByDisplayValue(/^http:/), text);
  };
  const env = (value: string) => ({ env: [{ name: 'HTTP_PROXY', value }] });
  const connection = async () => {
    await section('Connection');
    await chooseProtocol(/^ssh/);
  };
  const refuse = (path: string) =>
    apiMock.api.patch.mockImplementation((called) =>
      called === path
        ? Promise.reject(new Error('denied by policy'))
        : Promise.resolve({ data: { id: 'u1', username: 'marc' } }),
    );
  const accept = () => refuse('');
  beforeEach(accept);

  // The word of the save says when it applies; nothing sent, nothing said.
  it.each([
    ['the connection', [connection], [ME], en.toast.settingsNextConnection],
    ['the workspace', [editEnv], [OVERRIDES], en.toast.settingsRestart],
    ['both, the workspace first', [connection, editEnv], [OVERRIDES, ME], en.toast.settingsRestart],
    ['both, from Connection', [editEnv, connection], [OVERRIDES, ME], en.toast.settingsRestart],
    ['nothing', [], [], undefined],
  ])('saves what changed, without asking: %s', async (_what, edits, paths, word) => {
    const confirm = vi.spyOn(window, 'confirm');
    confirm.mockClear();
    await open();
    for (const edit of edits) await edit();
    await save();
    await leftTo('/');
    expect(patched()).toEqual(paths);
    expect(confirm).not.toHaveBeenCalled();
    expect(useToastStore.getState().toast?.message).toBe(word);
  });

  it('says a workspace that is down takes the change at its next start', async () => {
    signIn({ username: 'marc' });
    await show({ ...workspace, phase: 'Paused', paused: true } as Workspace);
    await editEnv();
    await save();
    await leftTo('/');
    expect(useToastStore.getState().toast).toMatchObject({
      message: en.toast.settingsNextStart,
      tone: 'success',
    });
  });

  it('asks for no restart after a schedule change alone', async () => {
    signIn({ username: 'marc', role: 'admin' });
    await show();
    await section('Schedule');
    await userEvent.type(screen.getByPlaceholderText('Europe/Paris'), 'Europe/Paris');
    await save();
    await leftTo('/');
    expect(patched()).toEqual([OVERRIDES]);
    expect(useToastStore.getState().toast?.message).toBe(en.toast.saved);
  });

  it('suggests no restart that would erase a home pending deletion', async () => {
    signIn({ username: 'marc' });
    await show({ ...workspace, homeDeletionPending: true } as Workspace);
    await editEnv();
    await save();
    await leftTo('/');
    expect(useToastStore.getState().toast?.message).toBe(en.toast.saved);
  });

  it('marks the sections holding a change, and the footer, until it is undone', async () => {
    const tabOf = (name: string) => screen.getByRole('button', { name: tabName(name) });
    await open();
    await section('Environment');
    expect(screen.queryByText(en.app.unsaved)).toBeNull();
    await userEvent.type(screen.getByDisplayValue(/^http:/), '9');
    expect(tabOf('Environment')).toHaveAccessibleName('Environment changed');
    expect(tabOf('Connection')).toHaveAccessibleName('Connection');
    expect(screen.getByText(en.app.unsaved)).toBeInTheDocument();

    await userEvent.type(screen.getByDisplayValue(/^http:/), '{Backspace}');
    expect(tabOf('Environment')).toHaveAccessibleName('Environment');
    expect(screen.queryByText(en.app.unsaved)).toBeNull();

    await connection();
    expect(tabOf('Connection')).toHaveAccessibleName('Connection changed');
  });

  it('says nothing of a save the server refused', async () => {
    await open();
    await editEnv();
    refuse(OVERRIDES);
    await save();
    await screen.findByRole('alert');
    expect(useToastStore.getState().toast).toBeNull();
  });

  it('a refused workspace change leaves the profile unsaved and everything on screen', async () => {
    await open();
    await connection();
    await editEnv();
    refuse(OVERRIDES);
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^denied by policy$/);
    expect(patched()).toEqual([OVERRIDES]);
    here();
    expect(screen.getByDisplayValue('http://proxy:31289')).toBeInTheDocument();
    // Whatever the section: the button is the same.
    await section('Connection');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Connect with this protocol/ })).toBeChecked();

    accept();
    await save();
    await leftTo('/');
    expect(patched()).toEqual([OVERRIDES, OVERRIDES, ME]);
  });

  it('a refused profile alone says why, and is sent again', async () => {
    await open();
    await connection();
    refuse(ME);
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^denied by policy$/);
    accept();
    await save();
    await leftTo('/');
    expect(patched()).toEqual([ME, ME]);
  });

  it('a profile refused after the workspace was saved says so, and is retried alone', async () => {
    await open();
    await editEnv();
    await connection();
    refuse(ME);
    await save();
    const partial = /changes to the workspace are saved.*connection.*denied by policy/i;
    expect(await screen.findByRole('alert')).toHaveTextContent(partial);
    here();
    await save();
    await waitFor(() => expect(patched()).toEqual([OVERRIDES, ME, ME]));
    expect(await screen.findByRole('alert')).toHaveTextContent(partial);

    accept();
    await save();
    await leftTo('/');
    expect(patched()).toEqual([OVERRIDES, ME, ME, ME]);
    // The workspace was saved two tries ago: its restart is still due.
    expect(useToastStore.getState().toast?.message).toBe(en.toast.settingsRestart);
  });

  it('sends a workspace value put back after it was saved', async () => {
    await open();
    await editEnv();
    await connection();
    refuse(ME);
    await save();
    await screen.findByRole('alert');
    accept();
    await editEnv('{Backspace}');
    await save();
    await leftTo('/');
    expect(patched()).toEqual([OVERRIDES, ME, OVERRIDES, ME]);
    expect(apiMock.api.patch.mock.calls[2][1]).toEqual(env('http://proxy:3128'));
  });

  it('still saves the profile when the section changes meanwhile', async () => {
    await open();
    await connection();
    await editEnv();
    let release = () => {};
    apiMock.api.patch.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ data: {} }))),
    );
    await save();
    await section('Connection');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.submit(form());
    release();
    await leftTo('/');
    expect(patched()).toEqual([OVERRIDES, ME]);
  });

  it('takes no edit while a save is in flight, and takes them again on refusal', async () => {
    await open();
    await connection();
    await editEnv();
    let fail = () => {};
    apiMock.api.patch.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = () => reject(new Error('denied by policy')))),
    );
    const locked = async () => {
      await section('Environment');
      expect(screen.getByDisplayValue('http://proxy:31289')).toBeDisabled();
      await section('Connection');
      expect(screen.getByRole('radio', { name: /Connect with this protocol/ })).toBeDisabled();
    };
    await save();
    await locked();
    fail();
    await screen.findByRole('alert');
    expect(screen.getByRole('radio', { name: /Connect with this protocol/ })).toBeEnabled();

    // The second half of a save, the profile, locks them too.
    apiMock.api.patch.mockResolvedValueOnce({ data: {} });
    apiMock.api.patch.mockImplementationOnce(() => new Promise(() => {}));
    await save();
    await waitFor(() => expect(patched()).toEqual([OVERRIDES, OVERRIDES, ME]));
    await locked();
  });

  it('a saved protocol no longer offered is no change', async () => {
    signIn({ username: 'marc', preferences: { workspaceSettings: { w1: { protocol: 'rdp' } } } });
    await show();
    await save();
    await leftTo('/');
    expect(patched()).toEqual([]);
  });

  it('says when it applies wherever a workspace value can change', async () => {
    await open();
    await section('Environment');
    expect(screen.getByText(/apply at its next stop\/start/)).toBeVisible();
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
  const overridesPatch = (protocolSettings: Record<string, string>) => [
    '/api/v1/workspaces/w3/overrides',
    { protocolSettings },
  ];

  it('announces a stored value that is no longer settable and drops it on save', async () => {
    await open([FPS, WIDTH], { [RESIZE]: 'false' });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(screen.queryByText('Resize to the browser window')).toBeNull();
    expect(screen.getByText(/desktop\.allow_resize = false/)).toBeInTheDocument();
    await save();

    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
    expect(apiMock.api.patch.mock.calls[0]).toEqual(overridesPatch({ [FPS]: '30' }));
  });

  it('sends back what an admin set for an owner who is no longer one, unless told to remove it', async () => {
    await open([FPS], { [RESIZE]: 'false' }, [RESIZE]);
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    expect(
      screen.getByText(/Set by an administrator.*desktop\.allow_resize = false/),
    ).toBeInTheDocument();
    await save();
    await leftTo('/');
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

    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
    expect(apiMock.api.patch.mock.calls[0]).toEqual(
      overridesPatch({ [RESIZE]: 'false', [FPS]: '30' }),
    );
  });

  it('does not send saved settings again when only the profile is left to save', async () => {
    apiMock.api.patch.mockClear();
    await open([FPS], { [RESIZE]: 'false' });
    // A second protocol, to have something to save in the profile.
    cleanup();
    const both = kasm([FPS], { [RESIZE]: 'false' });
    await show({ ...both, protocols: [...both.protocols!, { name: 'ssh', port: 22 }] });
    await userEvent.type(await screen.findByLabelText(/Max frames per second/), '30');
    await chooseProtocol(/^ssh/);
    apiMock.api.patch.mockResolvedValueOnce({ data: {} });
    apiMock.api.patch.mockRejectedValueOnce(new Error('down'));
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(/are saved.*down/);
    await save();
    await leftTo('/');
    expect(patched()).toEqual(['/api/v1/workspaces/w3/overrides', '/api/v1/me', '/api/v1/me']);
  });

  it('clearing the last value sends an empty map', async () => {
    await open([FPS], { [FPS]: '30' });
    await userEvent.clear(await screen.findByLabelText(/Max frames per second/));
    await save();

    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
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

    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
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

    await leftTo('/');
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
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
      await leftTo('/');
      expect(apiMock.api.patch).not.toHaveBeenCalled();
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
    await userEvent.dblClick(screen.getByRole('button', { name: 'Save' }));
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
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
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

  it('opens on what the server holds, not on what was read before', async () => {
    const old = ['/', '/workspaces/w1/settings?section=env'];
    apiMock.route('/api/v1/workspaces', [workspace]);
    renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, [old[1], ...old]);
    await screen.findByDisplayValue('http://proxy:3128');
    await browserBack();
    await leftTo('/');
    apiMock.route('/api/v1/workspaces', [
      { ...workspace, runtime: { env: [{ name: 'HTTP_PROXY', value: 'http://new' }] } },
    ]);
    await browserBack();
    expect(await screen.findByDisplayValue('http://new')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('http://proxy:3128')).toBeNull();
  });

  it('offers to retry, not an old form, when it cannot be read again', async () => {
    const old = '/workspaces/w1/settings';
    apiMock.route('/api/v1/workspaces', [workspace]);
    renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, [old, '/', old]);
    await screen.findByRole('button', { name: 'Save' });
    await browserBack();
    await leftTo('/');
    const get = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/workspaces' ? Promise.reject(new Error('down')) : get(path),
    );
    try {
      await browserBack();
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    } finally {
      apiMock.api.get.mockImplementation(get);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('carries nothing over from one workspace to another', async () => {
    const other = { ...workspace, id: 'w2', displayName: 'Other box', runtime: { env: [] } };
    apiMock.route('/api/v1/workspaces', [workspace, other]);
    renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, [
      '/workspaces/w2/settings',
      '/workspaces/w1/settings',
    ]);
    await screen.findByRole('button', { name: 'Save' });
    await chooseProtocol(/^ssh/);
    await editEnv();
    await browserBack();
    await userEvent.click(
      within(await leaveDialog()).getByRole('button', { name: 'Leave the page' }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Settings of “Other box”' });
    expect(screen.getByRole('button', { name: /^vnc/ })).toHaveTextContent('●');
    await userEvent.click(screen.getByRole('button', { name: 'Environment' }));
    expect(screen.queryByDisplayValue(/http:/)).toBeNull();
    await save();
    await leftTo('/');
    expect(apiMock.api.patch).not.toHaveBeenCalled();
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
    await screen.findByRole('button', { name: 'Retry' });
    // A poll that fails again leaves the focus where it is. It fails late, for
    // the loading state to render.
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/workspaces'
        ? new Promise((_, reject) => setTimeout(reject, 20, new Error('down')))
        : get(path),
    );
    await poll();
    await screen.findByRole('status');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('button', { name: 'poll' })).toHaveFocus();
    apiMock.api.get.mockImplementation(get);
    await userEvent.click(retry);
    expect(await screen.findByText('This workspace no longer exists.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('lists what the user can change', async () => {
    await show();
    const rights = screen.getByRole('heading', {
      level: 2,
      name: 'What you can change',
    }).parentElement!;
    expect(
      within(rights)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Connection', 'Environment']);
  });
});
