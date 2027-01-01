// @vitest-environment jsdom
// What a save of the settings sends, whole: the body of PATCH
// /workspaces/{id}/overrides and the one of PATCH /me, per set of rights.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, poll, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { Workspace } from '@/types';
import { WorkspaceSettingsPage } from './WorkspaceSettingsPage';

const OVERRIDES = '/api/v1/workspaces/w1/overrides';
const ME = '/api/v1/me';
const ALL = ['resources', 'schedule', 'env', 'metadata', 'nodeSelector', 'tolerations'];
const param = (name: string) => ({
  name,
  protocols: ['vnc'],
  kind: 'int',
  tier: 'ui',
  category: 'display',
  live: false,
  description: '',
});

const apiMock = createApiMock({
  '/api/v1/meta/protocols': [
    { name: 'vnc', params: [param('color-depth'), param('cursor')] },
    { name: 'ssh', params: [] },
  ],
  '/api/v1/catalog': [],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource

const stored = {
  env: [{ name: 'HTTP_PROXY', value: 'http://proxy:3128' }],
  nodeSelector: { zone: 'a' },
  tolerations: [{ key: 'gpu', operator: 'Exists', effect: 'NoSchedule' }],
  labels: { team: 'blue' },
  annotations: { note: 'x' },
  schedule: { timezone: 'Europe/Paris', uptime: ['0 9 * * *'] },
  resources: { cpu: '1', memory: '2Gi' },
};
const workspace = (runtime: object | undefined, more: object = {}) =>
  ({
    id: 'w1',
    name: 'marc',
    displayName: 'Marc box',
    templateRef: 'xfce',
    phase: 'Running',
    schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
    protocols: [
      { name: 'vnc', port: 5901, default: true, resolvedUserParams: ['color-depth'] },
      { name: 'ssh', port: 22, resolvedUserParams: [] },
    ],
    runtime,
    ...more,
  }) as unknown as Workspace;

const open = async (ws: Workspace, allowedOverrides: string[], q: object = {}, user = {}) => {
  apiMock.route('/api/v1/workspace-templates', [
    {
      name: 'xfce',
      displayName: 'XFCE',
      os: 'linux',
      allowedOverrides,
      limits: { cpu: '2', memory: '4Gi' },
    },
  ]);
  apiMock.route('/api/v1/me/quota', { policy: 'default', ...q });
  apiMock.route('/api/v1/workspaces', [ws]);
  signIn({ username: 'marc', ...user });
  renderPage('/workspaces/:id/settings', <WorkspaceSettingsPage />, [
    '/',
    '/workspaces/w1/settings',
  ]);
  await screen.findByRole('button', { name: 'Save' });
};
/** Opens a section, and gives what it holds. */
const section = async (id: string) => {
  await userEvent.click(document.querySelector<HTMLElement>(`[data-tab="${id}"]`)!);
  return within(document.querySelector<HTMLElement>(`[data-panel="${id}"]`)!);
};
const tabs = () => [...document.querySelectorAll('[data-tab]')].map((tab) => tab.textContent);
const type = (field: HTMLElement, text: string) => userEvent.type(field, text);
const click = (el: HTMLElement) => userEvent.click(el);

const editEnv = async () =>
  type((await section('env')).getByDisplayValue('http://proxy:3128'), '9');
const editConnection = async () => {
  await type(await screen.findByRole('spinbutton', { name: /color-depth/i }), '16');
  await click(screen.getByRole('button', { name: /^ssh/ }));
  await click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
};
const editEverything = async () => {
  await editConnection();
  await editEnv();
  const metadata = await section('metadata');
  await type(metadata.getByDisplayValue('blue'), 's');
  await type(metadata.getByDisplayValue('x'), 'y');
  const placement = await section('placement');
  await type(placement.getByDisplayValue('a'), 'b');
  await type(placement.getByDisplayValue('gpu'), 's');
  fireEvent.change((await section('schedule')).getByPlaceholderText('0 20 * * *'), {
    target: { value: '0 20 * * *' },
  });
  fireEvent.change((await section('resources')).getByRole('slider', { name: /Memory/ }), {
    target: { value: String(3 * 1024 ** 3) },
  });
};

// As they go on the wire: what JSON leaves out is not sent.
const wire = (body: unknown) => JSON.parse(JSON.stringify(body)) as unknown;
const saved = async () => {
  await click(screen.getByRole('button', { name: 'Save' }));
  await leftTo('/');
  return apiMock.api.patch.mock.calls.map(([path, body]) => [path, wire(body)]);
};

const EVERYTHING = {
  env: [{ name: 'HTTP_PROXY', value: 'http://proxy:31289' }],
  nodeSelector: { zone: 'ab' },
  tolerations: [{ key: 'gpus', operator: 'Exists', effect: 'NoSchedule' }],
  labels: { team: 'blues' },
  annotations: { note: 'xy' },
  schedule: { timezone: 'Europe/Paris', uptime: ['0 9 * * *'], downtime: ['0 20 * * *'] },
  resources: { cpu: '1', memory: '3Gi' },
};
const profile = (settings: object) => ({ preferences: { workspaceSettings: { w1: settings } } });
const PROFILE = profile({ protocol: 'ssh', paramsByProtocol: { vnc: { 'color-depth': '16' } } });

describe('what a save of the settings sends', () => {
  beforeEach(() => {
    apiMock.api.patch.mockReset();
    apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
  });

  it.each([
    ['a user the template opens everything to', ALL, {}, {}],
    ['a user the template and the policy open everything to', ALL, { allowedOverrides: ALL }, {}],
    [
      'an admin, whatever the template and the policy say',
      [],
      { allowedOverrides: [] },
      { role: 'admin' },
    ],
  ])('every group changed, for %s', async (_who, allowed, q, user) => {
    await open(workspace(stored), allowed, q, user);
    expect(tabs()).toEqual([
      'Connection',
      'Resources',
      'Schedule',
      'Environment',
      'Metadata',
      'Node placement',
    ]);
    await editEverything();
    expect(await saved()).toStrictEqual([
      [OVERRIDES, EVERYTHING],
      [ME, PROFILE],
    ]);
  });

  it('nothing when nothing changed, whatever is stored', async () => {
    await open(workspace(stored), ALL);
    expect(await saved()).toStrictEqual([]);
  });

  it('only the group changed, the others left out', async () => {
    await open(workspace(stored), ALL);
    await editEnv();
    expect(await saved()).toStrictEqual([[OVERRIDES, { env: EVERYTHING.env }]]);
  });

  it('only the environment when the policy narrows the template down to it', async () => {
    await open(workspace(stored), ALL, { allowedOverrides: ['env'] });
    // What is stored without the right stays shown, and is not sent.
    expect(tabs()).toEqual([
      'Connection',
      'Resources 🔒',
      'Schedule 🔒',
      'Environment',
      'Metadata 🔒',
      'Node placement 🔒',
    ]);
    expect((await section('metadata')).getByDisplayValue('blue')).toBeDisabled();
    expect((await section('placement')).getByDisplayValue('gpu')).toBeDisabled();
    await editEnv();
    expect(await saved()).toStrictEqual([[OVERRIDES, { env: EVERYTHING.env }]]);
  });

  const remove = async (id: string) =>
    click((await section(id)).getByRole('checkbox', { name: 'Remove them when I save' }));
  const CLEARED = {
    resources: { resources: {} },
    schedule: { schedule: {} },
    env: { env: [] },
    metadata: { labels: {}, annotations: {} },
    placement: { nodeSelector: {}, tolerations: [] },
  };

  it.each(Object.entries(CLEARED))(
    'the withdrawn %s emptied, alone, once asked to remove it',
    async (id, body) => {
      const fields = { metadata: ['metadata'], placement: ['nodeSelector', 'tolerations'] };
      const lost = fields[id as keyof typeof fields] ?? [id];
      await open(workspace(stored), ALL, {
        allowedOverrides: ALL.filter((field) => !lost.includes(field)),
      });
      expect((await section(id)).getByText(/you can remove them, not change them/)).toBeVisible();
      expect(screen.queryByText(/Other sections hold locked values/)).toBeNull();
      await remove(id);
      expect(await saved()).toStrictEqual([[OVERRIDES, body]]);
    },
  );

  it('every withdrawn group emptied in one save, whichever list withdrew it', async () => {
    await open(workspace(stored), ['env', 'schedule'], { allowedOverrides: ['resources'] });
    expect(
      (await section('env')).getByText(
        /too: Resources, Schedule, Metadata, and Node placement\. Remove them all/,
      ),
    ).toBeVisible();
    for (const id of Object.keys(CLEARED)) await remove(id);
    expect(await saved()).toStrictEqual([
      [OVERRIDES, Object.assign({}, ...Object.values(CLEARED))],
    ]);
  });

  it('a removal beside an edit, in one save', async () => {
    await open(workspace(stored), ['env', 'nodeSelector', 'metadata', 'schedule', 'resources']);
    // Half of the section is still open: only the other half goes.
    await type((await section('placement')).getByDisplayValue('a'), 'b');
    await remove('placement');
    await editEnv();
    expect(await saved()).toStrictEqual([
      [OVERRIDES, { env: EVERYTHING.env, nodeSelector: { zone: 'ab' }, tolerations: [] }],
    ]);
  });

  it('withdrawn protocol settings and a withdrawn group, in one save', async () => {
    await open(workspace({ ...stored, protocolSettings: { fps: '30' } }), [
      ...ALL.filter((field) => field !== 'env'),
    ]);
    await remove('connection');
    await remove('env');
    expect(await saved()).toStrictEqual([[OVERRIDES, { env: [], protocolSettings: {} }]]);
  });

  it('removed values not sent back by a retry, the right restored meanwhile', async () => {
    await open(workspace(stored), ['nodeSelector', 'env']);
    apiMock.api.patch.mockImplementation((path: string) =>
      path === ME ? Promise.reject(new Error('no')) : Promise.resolve({ data: {} }),
    );
    await editConnection();
    await remove('placement');
    await remove('resources');
    await click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledTimes(2));
    expect((await section('placement')).queryByDisplayValue('gpu')).toBeNull();
    apiMock.route('/api/v1/workspace-templates', [{ name: 'xfce', allowedOverrides: ALL }]);
    await poll();
    apiMock.api.patch.mockClear();
    apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
    expect(await saved()).toStrictEqual([[ME, PROFILE]]);
  });

  it('nothing for a removal unticked', async () => {
    await open(workspace(stored), []);
    await remove('env');
    await remove('env');
    expect(await saved()).toStrictEqual([]);
  });

  it('no removal offered to who keeps the right, nor while the rights are unknown', async () => {
    await open(workspace(stored), [], { allowedOverrides: [] }, { role: 'admin' });
    expect(screen.queryByRole('checkbox', { hidden: true })).toBeNull();
    cleanup();
    await open({ ...workspace(stored), templateRef: 'gone' }, ALL);
    expect(tabs()).toContain('Environment 🔒');
    expect(screen.queryByRole('checkbox', { hidden: true })).toBeNull();
  });

  it('no section, and nothing to send, without a right nor a stored value', async () => {
    await open(workspace(undefined), []);
    expect(tabs()).toEqual(['Connection']);
    expect(await saved()).toStrictEqual([]);
  });

  it('an emptied group as an empty value: back to the template', async () => {
    await open(workspace(stored), ALL);
    for (const id of ['env', 'metadata', 'placement']) {
      const group = await section(id);
      for (const remove of group.getAllByRole('button', { name: 'Delete' })) await click(remove);
    }
    const schedule = await section('schedule');
    await userEvent.clear(schedule.getByDisplayValue('0 9 * * *'));
    await userEvent.clear(schedule.getByDisplayValue('Europe/Paris'));
    await click((await section('resources')).getByRole('radio', { name: /^The template's/ }));
    expect(await saved()).toStrictEqual([
      [
        OVERRIDES,
        {
          env: [],
          nodeSelector: {},
          tolerations: [],
          labels: {},
          annotations: {},
          schedule: {},
          resources: {},
        },
      ],
    ]);
  });

  it('new values where nothing was stored', async () => {
    await open(workspace(undefined), ALL);
    const env = await section('env');
    await click(env.getByRole('button', { name: /Add variable/ }));
    await type(env.getByRole('textbox', { name: 'NAME' }), 'A');
    await type(env.getByRole('textbox', { name: 'value' }), '1');
    const metadata = await section('metadata');
    await click(metadata.getByRole('button', { name: '+ Add label' }));
    await type(metadata.getByPlaceholderText('key'), 'team');
    await type(metadata.getByPlaceholderText('value'), 'blue');
    const placement = await section('placement');
    await click(placement.getByRole('button', { name: '+ Add selector' }));
    await type(placement.getByPlaceholderText('label'), 'zone');
    await type(placement.getAllByPlaceholderText('value')[0], 'a');
    await click(placement.getByRole('button', { name: '+ Add toleration' }));
    await type(placement.getByPlaceholderText('taint key'), 'gpu');
    await userEvent.selectOptions(placement.getByLabelText('Effect'), 'NoSchedule');
    expect(await saved()).toStrictEqual([
      [
        OVERRIDES,
        {
          env: [{ name: 'A', value: '1' }],
          nodeSelector: { zone: 'a' },
          tolerations: [{ operator: 'Equal', key: 'gpu', effect: 'NoSchedule' }],
          labels: { team: 'blue' },
        },
      ],
    ]);
  });

  it.each([
    ['only the params still delegated', ['color-depth'], { 'color-depth': '16' }],
    ['no param when none is delegated', [], undefined],
    ['every param when the rights are unknown', undefined, { cursor: '1', 'color-depth': '16' }],
  ])('in the profile, %s', async (_what, resolvedUserParams, vnc) => {
    const kept = { protocol: 'vnc' };
    await open(
      workspace(undefined, {
        protocols: [
          { name: 'vnc', port: 5901, default: true, resolvedUserParams },
          { name: 'ssh', port: 22 },
        ],
      }),
      [],
      {},
      {
        preferences: {
          workspaceSettings: {
            old: kept,
            w1: { params: { cursor: '1', 'color-depth': '16' } },
          },
        },
      },
    );
    await click(screen.getByRole('button', { name: /^ssh/ }));
    await click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
    expect(await saved()).toStrictEqual([
      [
        ME,
        {
          preferences: {
            workspaceSettings: {
              old: kept,
              w1: { protocol: 'ssh', ...(vnc && { paramsByProtocol: { vnc } }) },
            },
          },
        },
      ],
    ]);
  });

  it('the entry of the workspace removed from the profile once back to the default', async () => {
    const kept = { protocol: 'vnc' };
    await open(
      workspace(undefined),
      [],
      {},
      {
        preferences: { workspaceSettings: { old: kept, w1: { protocol: 'ssh' } } },
      },
    );
    await click(screen.getByRole('button', { name: /^vnc/ }));
    await click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
    expect(await saved()).toStrictEqual([
      [ME, { preferences: { workspaceSettings: { old: kept } } }],
    ]);
  });
});
