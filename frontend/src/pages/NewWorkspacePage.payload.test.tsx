// @vitest-environment jsdom
// What a creation sends, whole: the body of POST /workspaces and the one of
// PATCH /me after it, per set of rights.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { create, goTo, pick } from '@/test/steps';
import { createApiMock } from '@/test/apiMock';
import { NewWorkspacePage } from './NewWorkspacePage';

const FPS = 'encoding.max_frame_rate';
const RAW = 'keyboard.raw_keyboard';
const ALL = [
  'resources',
  'schedule',
  'env',
  'metadata',
  'nodeSelector',
  'tolerations',
  'protocol',
  'protocolParams',
];
const param = (name: string) => ({
  name,
  protocols: ['vnc'],
  kind: 'int',
  tier: 'ui',
  category: 'display',
  live: false,
  description: '',
});
const setting = (name: string) => ({ name, kind: 'int', tier: 'ui', category: 'display' });
const template = (more: object) => ({
  name: 'xfce',
  displayName: 'XFCE Desktop',
  os: 'linux',
  schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'] },
  protocols: [
    { name: 'kasmvnc', port: 6901, default: true, resolvedUserParams: [FPS] },
    { name: 'vnc', port: 5901, resolvedUserParams: ['color-depth'] },
  ],
  ...more,
});
const quota = (more: object = {}) => ({
  policy: 'default',
  perWorkspace: { cpu: '2', memory: '4Gi' },
  defaults: { cpu: '1', memory: '2Gi' },
  ...more,
});

const apiMock = createApiMock({
  '/api/v1/catalog': [{ name: 'xfce-img', templates: ['xfce'] }],
  '/api/v1/meta/protocols': [
    { name: 'kasmvnc', params: [], settings: [setting(FPS), setting(RAW)] },
    { name: 'vnc', params: [param('color-depth'), param('cursor')] },
  ],
  '/api/v1/volumes': [],
  '/api/v1/workspaces': [],
});
const tableGet = apiMock.api.get.getMockImplementation()!;
apiMock.api.get.mockImplementation((path: string) =>
  path.startsWith('/api/v1/workspaces/namespace-preview')
    ? Promise.resolve({ data: { namespace: 'waas-marc' } })
    : tableGet(path),
);
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource

const open = async (tpl: object, q: object, user: object = {}) => {
  apiMock.route('/api/v1/workspace-templates', [template(tpl)]);
  apiMock.route('/api/v1/me/quota', quota(q));
  signIn({ username: 'marc', ...user });
  renderPage('/workspaces/new', <NewWorkspacePage />, '/workspaces/new');
  await pick(/XFCE Desktop/);
};
const panel = (id: string) =>
  within(document.querySelector<HTMLElement>(`[data-step="options"] [data-panel="${id}"]`)!);
const section = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const type = (field: HTMLElement, text: string) => userEvent.type(field, text);

const connection = async () => {
  await type(await screen.findByRole('spinbutton', { name: 'Max frames per second' }), '30');
  await userEvent.click(screen.getByRole('button', { name: /^VNC/ }));
  await type(await screen.findByRole('spinbutton', { name: /color-depth/i }), '16');
};
const chooseVnc = () =>
  userEvent.click(screen.getByRole('radio', { name: /Connect with this protocol/ }));
const env = async () => {
  await section('Environment');
  await userEvent.click(panel('env').getByRole('button', { name: /Add variable/ }));
  await type(panel('env').getByRole('textbox', { name: 'NAME' }), 'A');
  await type(panel('env').getByRole('textbox', { name: 'value' }), '1');
};
const placement = () => panel('placement');
const addSelector = async () => {
  await userEvent.click(placement().getByRole('button', { name: '+ Add selector' }));
  await type(placement().getByPlaceholderText('label'), 'zone');
  await type(placement().getAllByPlaceholderText('value')[0], 'a');
};
const addToleration = async () => {
  await userEvent.click(placement().getByRole('button', { name: '+ Add toleration' }));
  await type(placement().getByPlaceholderText('taint key'), 'gpu');
  await userEvent.selectOptions(placement().getByLabelText('Effect'), 'NoSchedule');
};
const everything = async () => {
  await type(screen.getByRole('textbox', { name: /Display name/ }), 'Box');
  await goTo('Size');
  await pick(/^Custom/);
  await goTo('Options');
  await connection();
  await chooseVnc();
  await section('Schedule');
  fireEvent.change(panel('schedule').getByPlaceholderText('0 20 * * *'), {
    target: { value: '0 20 * * *' },
  });
  await env();
  await section('Metadata');
  await userEvent.click(panel('metadata').getByRole('button', { name: '+ Add label' }));
  await type(panel('metadata').getByPlaceholderText('key'), 'team');
  await type(panel('metadata').getByPlaceholderText('value'), 'blue');
  await userEvent.click(panel('metadata').getByRole('button', { name: '+ Add annotation' }));
  await type(panel('metadata').getAllByPlaceholderText('key')[1], 'note');
  await type(panel('metadata').getAllByPlaceholderText('value')[1], 'x');
  await section('Node placement');
  await addSelector();
  await addToleration();
};

// As they go on the wire: what JSON leaves out is not sent.
const wire = (body: unknown) => JSON.parse(JSON.stringify(body)) as unknown;
const sent = async () => {
  await create();
  await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
  expect(apiMock.api.post).toHaveBeenCalledOnce();
  const [path, body] = apiMock.api.post.mock.calls[0];
  expect(path).toBe('/api/v1/workspaces');
  return wire(body);
};
const profile = async () => {
  await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalled());
  expect(apiMock.api.patch).toHaveBeenCalledOnce();
  const [path, body] = apiMock.api.patch.mock.calls[0];
  expect(path).toBe('/api/v1/me');
  return wire(body);
};

const FULL = {
  templateRef: 'xfce',
  displayName: 'Box',
  resources: { cpu: '1', memory: '2Gi' },
  overrides: {
    protocol: 'vnc',
    env: [{ name: 'A', value: '1' }],
    schedule: { timezone: 'Europe/Paris', uptime: ['0 8 * * 1-5'], downtime: ['0 20 * * *'] },
    labels: { team: 'blue' },
    annotations: { note: 'x' },
    protocolSettings: { [FPS]: '30' },
  },
};
const PLACEMENT = {
  nodeSelector: { zone: 'a' },
  tolerations: [{ key: 'gpu', operator: 'Equal', effect: 'NoSchedule' }],
};
const FULL_PROFILE = {
  preferences: {
    workspaceSettings: {
      w9: {
        protocol: 'vnc',
        params: { 'color-depth': '16' },
        paramsByProtocol: { vnc: { 'color-depth': '16' } },
      },
    },
  },
};

describe('what a creation sends', () => {
  beforeEach(() => {
    apiMock.api.post.mockReset();
    apiMock.api.post.mockResolvedValue({ data: { id: 'w9' } });
    apiMock.api.patch.mockReset();
    apiMock.api.patch.mockResolvedValue({ data: { id: 'u1', username: 'marc' } });
  });

  it.each([
    ['a user the template opens everything to', { allowedOverrides: ALL }, {}, {}],
    [
      'a user the template and the policy open everything to',
      { allowedOverrides: ALL },
      { allowedOverrides: ALL },
      {},
    ],
    [
      'an admin, whatever the template and the policy say',
      { allowedOverrides: [] },
      { allowedOverrides: [] },
      { role: 'admin' },
    ],
  ])('everything entered, for %s', async (_who, tpl, q, user) => {
    await open(tpl, q, user);
    await everything();
    expect(await sent()).toStrictEqual({
      ...FULL,
      overrides: { ...FULL.overrides, ...PLACEMENT },
    });
    expect(await profile()).toStrictEqual(FULL_PROFILE);
  });

  it.each([
    ['everything is open', { allowedOverrides: ALL }, {}, {}],
    ['nothing is open', { allowedOverrides: [] }, {}, {}],
    ['the policy closes everything', { allowedOverrides: ALL }, { allowedOverrides: [] }, {}],
    ['an admin creates', {}, {}, { role: 'admin' }],
  ])('nothing but the template when nothing is entered and %s', async (_what, tpl, q, user) => {
    // Its own limits: the template size is the one chosen until another is.
    await open({ ...tpl, limits: { cpu: '1', memory: '2Gi' } }, q, user);
    expect(await sent()).toStrictEqual({ templateRef: 'xfce' });
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('only the environment when the policy narrows the template down to it', async () => {
    await open({ allowedOverrides: ALL }, { allowedOverrides: ['env'] });
    await goTo('Options');
    expect(screen.queryByLabelText(/Max frames per second/)).toBeNull();
    await env();
    expect(await sent()).toStrictEqual({
      templateRef: 'xfce',
      overrides: { env: [{ name: 'A', value: '1' }] },
    });
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it.each([
    ['nodeSelector', addSelector, '+ Add toleration'],
    ['tolerations', addToleration, '+ Add selector'],
  ] as const)('only the half of the placement opened by %s', async (right, add, closed) => {
    await open({ allowedOverrides: [right] }, {});
    await goTo('Options');
    await section('Node placement');
    expect(placement().queryByRole('button', { name: closed })).toBeNull();
    await add();
    expect(await sent()).toStrictEqual({
      templateRef: 'xfce',
      overrides: { [right]: PLACEMENT[right] },
    });
  });

  it('the settings and the params of a user with the params right alone', async () => {
    await open({ allowedOverrides: ['protocolParams'] }, {});
    await goTo('Options');
    // The names the template delegates, no other.
    expect(screen.queryByLabelText(/Raw keyboard/)).toBeNull();
    await connection();
    expect(screen.queryByRole('spinbutton', { name: /cursor/i })).toBeNull();
    expect(await sent()).toStrictEqual({
      templateRef: 'xfce',
      overrides: { protocolSettings: { [FPS]: '30' } },
    });
    // The default protocol is kept: its name is not filed.
    expect(await profile()).toStrictEqual({
      preferences: {
        workspaceSettings: { w9: { paramsByProtocol: { vnc: { 'color-depth': '16' } } } },
      },
    });
  });

  it('every setting, and the delegated params, for the owner of the template', async () => {
    await open(
      { allowedOverrides: [], overridesOwner: 'marc' },
      { allowedOverrides: ['protocolParams'] },
    );
    await goTo('Options');
    await type(await screen.findByRole('spinbutton', { name: 'Raw keyboard' }), '1');
    await connection();
    expect(screen.queryByRole('spinbutton', { name: /cursor/i })).toBeNull();
    expect(await sent()).toStrictEqual({
      templateRef: 'xfce',
      overrides: { protocolSettings: { [RAW]: '1', [FPS]: '30' } },
    });
    expect(await profile()).toStrictEqual({
      preferences: {
        workspaceSettings: { w9: { paramsByProtocol: { vnc: { 'color-depth': '16' } } } },
      },
    });
  });

  it('nothing of the connection for an owner the policy closes the params to', async () => {
    await open({ allowedOverrides: [], overridesOwner: 'marc' }, { allowedOverrides: [] });
    await create();
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());
    expect(screen.queryByLabelText(/Max frames per second/)).toBeNull();
    expect(wire(apiMock.api.post.mock.calls[0][1])).toStrictEqual({ templateRef: 'xfce' });
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('every param for an admin, and the other workspaces of the profile kept', async () => {
    const kept = { protocol: 'vnc' };
    await open({}, {}, { role: 'admin', preferences: { workspaceSettings: { old: kept } } });
    await goTo('Options');
    await userEvent.click(screen.getByRole('button', { name: /^VNC/ }));
    await type(await screen.findByRole('spinbutton', { name: /cursor/i }), '2');
    await sent();
    expect(await profile()).toStrictEqual({
      preferences: {
        workspaceSettings: { old: kept, w9: { paramsByProtocol: { vnc: { cursor: '2' } } } },
      },
    });
  });
});
