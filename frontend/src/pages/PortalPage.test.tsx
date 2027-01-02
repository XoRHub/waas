// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { servedProtocol } from '@/test/protocolMeta';
import { useAuthStore } from '@/stores/authStore';
import { PortalLayout } from './PortalLayout';
import { PortalPage } from './PortalPage';

const apiMock = createApiMock({
  '/api/v1/workspaces': [],
  '/api/v1/remote-workspaces': [],
  '/api/v1/volumes': [],
  '/api/v1/workspace-templates': [],
  '/api/v1/catalog': [],
  '/api/v1/meta/version': { version: '0.9.0' },
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} })); // jsdom has no EventSource
window.scrollTo = () => {}; // nor this

const inLayout = (page: ReactElement) => (
  <Routes>
    <Route element={<PortalLayout />}>
      <Route path="*" element={page} />
    </Route>
  </Routes>
);

const Path = () => {
  const { pathname, search } = useLocation();
  return <span data-testid="path">{pathname + search}</span>;
};
const open = (remoteWorkspaces: boolean) => {
  apiMock.route('/api/v1/me/quota', {
    policy: 'team',
    usedWorkspaces: 1,
    maxWorkspaces: 8,
    runningWorkspaces: 0,
    features: { remoteWorkspaces },
  });
  renderWithProviders(
    <>
      {inLayout(<PortalPage />)}
      <Path />
    </>,
  );
  return screen.findByRole('meter', { name: 'Workspaces' });
};
const tab = (name: string) => within(screen.getByRole('navigation')).getByRole('button', { name });
const title = () => screen.getByRole('heading', { level: 1 });
// The action next to Split view: the empty states have their own buttons.
const create = (name: string) =>
  within(screen.getByRole('button', { name: 'Split view' }).parentElement!).getByRole('button', {
    name,
  });

beforeEach(() => {
  apiMock.api.patch.mockReset();
  signIn({ username: 'alice' });
});

it('names the page after the tab, and keeps the actions on every tab', async () => {
  await open(true);
  expect(title()).toHaveTextContent('My workspaces');
  expect(tab('My workspaces')).toHaveAttribute('aria-current', 'page');

  await userEvent.click(tab('Remote machines'));
  expect(title()).toHaveTextContent('Remote machines');
  expect(tab('Remote machines')).toHaveAttribute('aria-current', 'page');
  expect(tab('My workspaces')).not.toHaveAttribute('aria-current');
  // The quota says nothing about machines outside the cluster.
  expect(screen.queryByRole('meter')).toBeNull();
  expect(create('Add a machine')).toBeInTheDocument();

  await userEvent.click(tab('Volumes'));
  expect(title()).toHaveTextContent('Retained volumes');
  expect(screen.getByRole('meter', { name: 'Workspaces' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'New workspace' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Split view' })).toBeInTheDocument();

  // The logo and the tab share the name: both must be there, the logo first.
  const home = within(screen.getByRole('banner')).getAllByRole('button', { name: 'My workspaces' });
  expect(home).toHaveLength(2);
  await userEvent.click(home[0]);
  expect(title()).toHaveTextContent('My workspaces');
});

it('creates what the tab shows', async () => {
  await open(true);
  await userEvent.click(create('New workspace'));
  expect(screen.getByTestId('path')).toHaveTextContent('/workspaces/new');

  await userEvent.click(tab('Remote machines'));
  await userEvent.click(create('Add a machine'));
  expect(screen.getByTestId('path')).toHaveTextContent('/remote/new');
});

it('does not offer a workspace being deleted as the main action', async () => {
  apiMock.route('/api/v1/workspaces', [
    { id: 'gone', name: 'gone', templateRef: 'xfce', phase: 'Terminating' },
  ]);
  try {
    await open(true);
    expect(await screen.findByRole('button', { name: 'Open desktop' })).toHaveClass('btn-outline');
  } finally {
    apiMock.route('/api/v1/workspaces', []);
  }
});

it('reuses a retained volume', async () => {
  apiMock.route('/api/v1/volumes', [
    { name: 'home-desk', namespace: 'waas-alice', size: '5Gi', ownerId: 'u1' },
  ]);
  try {
    await open(false);
    await userEvent.click(tab('Volumes'));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reuse home-desk (waas-alice)' }),
    );
    expect(screen.getByTestId('path')).toHaveTextContent(
      '/workspaces/new?volume=waas-alice%2Fhome-desk',
    );
  } finally {
    apiMock.route('/api/v1/volumes', []);
  }
});

it('opens the split view', async () => {
  await open(true);
  await userEvent.click(screen.getByRole('button', { name: 'Split view' }));
  expect(screen.getByTestId('path')).toHaveTextContent('/view');
});

describe('back from a remote machine', () => {
  const Leave = () => {
    const navigate = useNavigate();
    return useLocation().state ? (
      <PortalPage />
    ) : (
      <button onClick={() => navigate('/', { state: { tab: 'remote' } })}>Leave</button>
    );
  };
  // The morph needs the card at once: not after a quota long out of the cache.
  it.each([
    [true, 'Remote machines'],
    [false, 'My workspaces'],
  ])('shows its tab before the quota answers (policy: %s)', async (remoteWorkspaces, then) => {
    let answer = () => {};
    const routes = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/me/quota'
        ? new Promise((resolve) => {
            answer = () => resolve({ data: { features: { remoteWorkspaces } } });
          })
        : routes(path),
    );
    try {
      renderWithProviders(inLayout(<Leave />));
      await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
      expect(title()).toHaveTextContent('Remote machines');
      expect(tab('Remote machines')).toHaveAttribute('aria-current', 'page');

      await act(async () => answer());
      await waitFor(() => expect(title()).toHaveTextContent(then));
    } finally {
      apiMock.api.get.mockImplementation(routes);
    }
  });
});

it('hides the remote machines the policy does not open', async () => {
  await open(false);
  expect(tab('Volumes')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remote machines' })).toBeNull();
});

describe('cards or list', () => {
  const view = (name: string) =>
    within(screen.getByRole('group', { name: 'Display' })).getByRole('button', { name });

  it('remembers one choice for workspaces and remote machines, and keeps the other preferences', async () => {
    signIn({ username: 'alice', preferences: { theme: 'dark' } });
    apiMock.api.patch.mockImplementation(async (_path, input) => ({
      data: { ...useAuthStore.getState().user, ...(input as object) },
    }));
    await open(true);
    expect(view('Cards')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(view('Cards'));
    expect(apiMock.api.patch).not.toHaveBeenCalled();

    await userEvent.click(view('List'));
    expect(apiMock.api.patch).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/me',
      {
        preferences: { theme: 'dark', portalView: 'list' },
      },
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(view('List')).toHaveAttribute('aria-pressed', 'true'));
    expect(view('List')).toHaveFocus();

    await userEvent.click(tab('Remote machines'));
    expect(view('List')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(tab('Volumes'));
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
  });

  it('takes a click back while the first one is still being saved', async () => {
    const answers: (() => void)[] = [];
    apiMock.api.patch.mockImplementation(
      (_path, input) =>
        new Promise((resolve) =>
          answers.push(() =>
            resolve({ data: { id: 'u1', username: 'alice', role: 'user', ...(input as object) } }),
          ),
        ),
    );
    await open(true);
    await userEvent.click(view('List'));
    expect(view('List')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(view('Cards'));
    await act(async () => answers[0]());
    expect(view('Cards')).toHaveAttribute('aria-pressed', 'true');
    await act(async () => answers[1]());
    expect(view('Cards')).toHaveAttribute('aria-pressed', 'true');
    expect(apiMock.api.patch).toHaveBeenLastCalledWith(
      '/api/v1/me',
      {
        preferences: { portalView: 'cards' },
      },
      expect.any(AbortSignal),
    );
  });

  it('goes back to the saved view when the save fails', async () => {
    apiMock.api.patch.mockRejectedValue(new Error('nope'));
    await open(true);
    await userEvent.click(view('List'));
    expect(apiMock.api.patch).toHaveBeenCalledOnce();
    await waitFor(() => expect(view('Cards')).toHaveAttribute('aria-pressed', 'true'));
  });

  it.each([
    ['list', false],
    ['cards', true],
    ['a view of a later release', true],
  ])('loads in the layout of the preference: %s', async (portalView, cards) => {
    signIn({ username: 'alice', preferences: { portalView } });
    const routes = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/workspaces' ? new Promise(() => {}) : routes(path),
    );
    try {
      await open(true);
      const skeleton = document.querySelector('main .animate-pulse')!;
      expect(skeleton.classList.contains('card-grid')).toBe(cards);
      expect(view(cards ? 'Cards' : 'List')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      apiMock.api.get.mockImplementation(routes);
    }
  });

  // Every control (name, explanation, state), menu entry and text of a view.
  const inventory = async () => {
    const main = screen.getByRole('main');
    const controls = within(main)
      .getAllByRole('button')
      .filter((b) => !b.closest('[aria-label="Display"]'))
      .map((b) =>
        [
          b.getAttribute('aria-label') ?? b.textContent,
          document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent,
          b.getAttribute('aria-pressed'),
          (b as HTMLButtonElement).disabled,
        ].join(' / '),
      );
    const menus: string[] = [];
    for (const trigger of within(main).getAllByRole('button', { name: /^Actions for/ })) {
      await userEvent.click(trigger);
      for (const item of screen.getAllByRole('menuitem'))
        menus.push(
          `${trigger.getAttribute('aria-label')}: ${item.textContent} ${item.matches(':disabled')}`,
        );
      await userEvent.keyboard('{Escape}');
    }
    const texts: string[] = [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) texts.push(walker.currentNode.textContent!);
    return { controls: controls.sort(), menus, texts: texts.sort() };
  };

  it.each(['My workspaces', 'Remote machines'])(
    'offers the same actions and notices in both views: %s',
    async (name) => {
      const phases = [
        'Running',
        'Provisioning',
        'Pending',
        'Paused',
        'Stopped',
        'Failed',
        'Terminating',
      ];
      const protocols = [{ name: 'kasmvnc', default: true }, { name: 'vnc' }];
      const ws = { templateRef: 'xfce', protocols, message: 'a message' };
      apiMock.route('/api/v1/workspaces', [
        ...phases.map((phase) => ({
          ...ws,
          id: phase,
          name: phase,
          phase,
          paused: phase === 'Paused',
        })),
        { ...ws, id: 'drift', name: 'drift', phase: 'Running', templateDrifted: true },
        {
          ...ws,
          id: 'files',
          name: 'files',
          phase: 'Running',
          homeDeletionPending: true,
          protocolSettingsIgnored: true,
          nextTransition: { time: '2040-01-02T08:00:00Z', up: false },
        },
      ]);
      apiMock.route('/api/v1/workspace-templates', [
        {
          name: 'xfce',
          displayName: 'XFCE',
          description: 'A desktop.',
          limits: { cpu: '2', memory: '4Gi' },
        },
      ]);
      const machine = { hostname: 'nas.lan', port: 22, protocol: 'ssh' };
      apiMock.route('/api/v1/remote-workspaces', [
        { ...machine, id: 'r1', name: 'NAS' },
        {
          ...machine,
          id: 'r2',
          name: 'Build',
          macAddress: 'aa:bb:cc:dd:ee:ff',
          credentialKeys: ['password'],
          protocols,
        },
      ]);
      apiMock.route('/api/v1/meta/protocols', [
        { ...servedProtocol('kasmvnc'), experimental: true },
      ]);
      const preferences = { workspaceFolders: { files: 'API', r2: 'API' } };
      signIn({ username: 'alice', preferences });
      await open(true);
      await userEvent.click(tab(name));
      await screen.findAllByRole('button', { name: /^KasmVNC\s*Experimental$/ });
      if (name === 'My workspaces') await screen.findAllByText('A desktop.');

      const cards = await inventory();
      expect(cards.menus.length).toBeGreaterThan(5);
      const heading = screen.getByRole('heading', {
        name: name === 'My workspaces' ? 'files' : 'Build',
      });
      act(() => useAuthStore.getState().setPreferences({ ...preferences, portalView: 'list' }));
      expect(heading).not.toBeInTheDocument();
      expect(await inventory()).toEqual(cards);
    },
  );
});
