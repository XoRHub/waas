// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, browserBack, leftTo, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { protocolMeta } from '@/test/protocolMeta';
import { ImagePage } from './admin/ImagePage';
import { PolicyPage } from './admin/PolicyPage';
import { TemplatePage } from './admin/TemplatePage';
import { UserPage } from './admin/UserPage';
import { RemoteMachinePage } from './RemoteMachinePage';
import { WorkspaceSettingsPage } from './WorkspaceSettingsPage';

// A save sends back what the form holds: every page that edits a stored item
// shows the cached one at once, but lets nobody use it until it is read again.

const apiMock = createApiMock({
  '/api/v1/meta/protocols': protocolMeta,
  '/api/v1/meta/override-fields': [],
  '/api/v1/meta/placeholders': [],
  '/api/v1/admin/groups': [],
  '/api/v1/catalog': [],
  '/api/v1/me/quota': { features: { remoteWorkspaces: true } },
});
const { api } = apiMock;
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource

const serve = api.get.getMockImplementation()!;
const TEMPLATES = '/api/v1/workspace-templates';
const IMAGES = '/api/v1/admin/images';
const POLICIES = '/api/v1/admin/policies';

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation(serve);
  apiMock.route(TEMPLATES, [{ name: 'xfce', displayName: 'XFCE', allowedOverrides: ['env'] }]);
  apiMock.route(IMAGES, []);
  signIn({ username: 'admin', role: 'admin' });
});

const vnc = { name: 'vnc', port: 5901, default: true };
/** The page, its route and address, what it reads, and a value the item has
 * when `n` is 1, then 2. */
const pages = [
  {
    page: <WorkspaceSettingsPage />,
    route: '/workspaces/:id/settings',
    at: '/workspaces/w1/settings',
    read: '/api/v1/workspaces',
    item: (n: number) => [
      {
        id: 'w1',
        name: 'box',
        displayName: 'Box',
        templateRef: 'xfce',
        phase: 'Running',
        protocols: [vnc],
        runtime: { env: [{ name: 'A', value: `value ${n}` }] },
      },
    ],
    shown: (n: number) => `value ${n}`,
  },
  {
    page: <RemoteMachinePage />,
    route: '/remote/:id/edit',
    at: '/remote/r1/edit',
    read: '/api/v1/remote-workspaces',
    item: (n: number) => [
      { id: 'r1', name: 'nas', hostname: `10.0.0.${n}`, protocol: 'ssh', port: 22 },
    ],
    shown: (n: number) => `10.0.0.${n}`,
  },
  {
    page: <TemplatePage />,
    route: '/admin/templates/:name',
    at: '/admin/templates/t1',
    read: TEMPLATES,
    item: (n: number) => [
      {
        name: 't1',
        displayName: 'T1',
        description: `text ${n}`,
        os: 'linux',
        image: 'a:1',
        protocols: [vnc],
      },
    ],
    shown: (n: number) => `text ${n}`,
  },
  {
    page: <ImagePage />,
    route: '/admin/images/:name',
    at: '/admin/images/i1',
    read: IMAGES,
    item: (n: number) => [
      {
        name: 'i1',
        displayName: 'I1',
        description: `text ${n}`,
        image: 'a:1',
        protocols: ['vnc'],
        enabled: true,
      },
    ],
    shown: (n: number) => `text ${n}`,
  },
  {
    page: <PolicyPage />,
    route: '/admin/policies/:name',
    at: '/admin/policies/p1',
    read: POLICIES,
    item: (n: number) => [{ name: 'p1', priority: 770 + n, limits: {} }],
    shown: (n: number) => `${770 + n}`,
  },
  {
    page: <UserPage />,
    route: '/admin/users/:name/edit',
    at: '/admin/users/u9/edit',
    read: '/api/v1/users/u9',
    item: (n: number) => ({
      id: 'u9',
      username: 'alice',
      role: n === 1 ? 'user' : 'admin',
      active: true,
      groups: [],
    }),
    shown: (n: number) => (n === 1 ? 'User' : 'Administrator'),
  },
];

const saveButton = () => screen.getByRole('button', { name: 'Save' });

/** Opens the page, leaves it, then comes back to it while its item, changed
 * since, is being read. */
const comeBack = async (
  { page, route, at, read, item }: Omit<(typeof pages)[number], 'shown'>,
  button = 'Save',
) => {
  apiMock.route(read, item(1));
  renderPage(route, page, [at, '/', at]);
  await screen.findByRole('button', { name: button });
  await browserBack();
  await leftTo('/');
  let answer = () => {};
  let fail: (error?: Error) => void = () => {};
  const held = new Promise<void>((resolve, reject) => {
    answer = resolve;
    fail = (error = new Error('down')) => reject(error);
  });
  apiMock.route(read, item(2));
  api.get.mockImplementation((path) =>
    path === read ? held.then(() => serve(path)) : serve(path),
  );
  await browserBack();
  await leftTo(at);
  return { answer: () => act(answer), fail: (error?: Error) => act(() => fail(error)) };
};

it.each(pages)('$at is shown at once, and used once read again', async (opened) => {
  const { at, shown } = opened;
  const { answer } = await comeBack(opened);
  const old = screen.getByDisplayValue(shown(1));
  expect(old.closest('[inert]')).not.toBeNull();
  expect(saveButton().closest('[inert]')).not.toBeNull();
  expect(screen.getByText('Loading…')).toHaveRole('status');
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  fireEvent.submit(saveButton().closest('form')!);
  for (const send of [api.put, api.patch, api.post]) expect(send).not.toHaveBeenCalled();
  expect(address()).toBe(at);

  // The way back stays usable, and keeps the focus it was given.
  await userEvent.tab({ shift: true });
  const focused = document.activeElement!;
  expect(focused.tagName).toBe('BUTTON');
  expect(focused.closest('[inert]')).toBeNull();
  document.documentElement.scrollTop = 120;
  await answer();

  const fresh = await screen.findByDisplayValue(shown(2));
  expect(fresh.closest('[inert]')).toBeNull();
  expect(saveButton().closest('[inert]')).toBeNull();
  expect(screen.queryByDisplayValue(shown(1))).toBeNull();
  expect(screen.queryByText('Loading…')).toBeNull();
  expect(document.activeElement).toHaveTextContent(focused.textContent!);
  expect(document.documentElement.scrollTop).toBe(120);
});

it.each(pages)('$at offers to retry, not the old form, when it cannot be read', async (opened) => {
  const { fail } = await comeBack(opened);
  await fail();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(retry.closest('[inert]')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  api.get.mockImplementation(serve);
  await userEvent.click(retry);
  expect(await screen.findByDisplayValue(opened.shown(2))).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
});

it.each(pages)('$at gives the focus of Retry to the title when a poll reads it', async (opened) => {
  const { fail } = await comeBack(opened);
  await fail();
  (await screen.findByRole('button', { name: 'Retry' })).focus();
  api.get.mockImplementation(serve);
  fireEvent.click(screen.getByRole('button', { name: 'poll' })); // leaves the focus
  expect(await screen.findByDisplayValue(opened.shown(2))).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
});

it.each(pages)('$at says so when its item was deleted since', async (opened) => {
  const { answer, fail } = await comeBack(opened);
  if (Array.isArray(opened.item(2))) {
    apiMock.route(opened.read, []);
    await answer();
  } else await fail(Object.assign(new Error('gone'), { problem: { status: 404 } }));
  expect(await screen.findByText(/(no longer exists|does not exist)/)).toBeInTheDocument();
  for (const name of ['Save', 'Retry']) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
});

it.each(pages.filter(({ read }) => [TEMPLATES, IMAGES, POLICIES].includes(read)))(
  '$at keeps its YAML out of reach until read again',
  async (opened) => {
    const { answer } = await comeBack(opened);
    const yaml = () => screen.getByRole('button', { name: 'YAML' });
    expect(yaml().closest('[inert]')).not.toBeNull();
    await answer();
    await screen.findByDisplayValue(opened.shown(2));
    expect(yaml().closest('[inert]')).toBeNull();
  },
);

it('keeps the section of the address while the cached workspace lacks it', async () => {
  signIn({ username: 'marc' }); // an admin has every section
  apiMock.route(TEMPLATES, [{ name: 'xfce', displayName: 'XFCE' }]);
  const { route, page, read, item } = pages[0];
  const at = '/workspaces/w1/settings?section=env';
  const { answer } = await comeBack({
    page,
    route,
    at,
    read,
    item: (n) => (n === 1 ? [{ ...(item(1) as object[])[0], runtime: {} }] : item(n)),
  } as (typeof pages)[number]);
  expect(screen.queryByRole('button', { name: /^Environment/ })).toBeNull();
  expect(address()).toBe(at);
  await answer();
  expect(await screen.findByRole('button', { name: /^Environment/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  expect(address()).toBe(at);
});

it('leaves the focus where it was put outside the page', async () => {
  const { answer } = await comeBack(pages[3]);
  const outside = screen.getByRole('button', { name: 'poll' });
  outside.focus();
  await answer();
  await screen.findByDisplayValue(pages[3].shown(2));
  expect(outside).toHaveFocus();
});

// Saved, it would write over an item of the same name.
it.each([
  ['/admin/images/new', IMAGES, <ImagePage />],
  ['/admin/policies/new', POLICIES, <PolicyPage />],
])('%s is shown at once, and used once the names are read again', async (at, read, page) => {
  const { answer } = await comeBack({ page, route: at, at, read, item: () => [] }, 'Continue');
  const next = screen.getByRole('button', { name: 'Continue' });
  expect(next.closest('[inert]')).not.toBeNull();
  expect(screen.getByText('Loading…')).toHaveRole('status');
  await answer();
  await waitFor(() => expect(next.closest('[inert]')).toBeNull());
  expect(next).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
});
