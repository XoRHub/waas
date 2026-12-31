// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { createApiMock } from '@/test/apiMock';
import { signIn } from '@/test/render';
import { App } from './App';

const VERSION = '/api/v1/meta/version';
const apiMock = createApiMock({
  '/api/v1/auth/providers': { local: true, oidc: { enabled: false } },
  [VERSION]: { version: '0.9.0' },
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));
// Each test seeds the session itself; jsdom has no EventSource.
vi.mock('@/hooks/useSessionBoot', () => ({ useSessionBoot: () => {} }));
vi.mock('@/hooks/useEvents', () => ({ useEvents: () => {} }));
vi.mock('@/pages/ConnectPage', () => ({ ConnectPage: () => 'session' }));
vi.mock('@/pages/SplitViewPage', () => ({ SplitViewPage: () => 'session' }));

function open(path: string) {
  render(<App />);
  act(() => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

it('shows the footer but never asks for the version on the login page', async () => {
  open('/login');
  await screen.findByLabelText('Username');
  expect(screen.getByRole('contentinfo')).toHaveTextContent('WaaS by XoRHub');
  expect(apiMock.api.get).not.toHaveBeenCalledWith(VERSION);
});

it.each(['/', '/admin'])('shows the version and the footer on %s', async (path) => {
  signIn({ username: 'root', role: 'admin' });
  open(path);
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});

it.each([
  ['admin', 1],
  ['user', 0],
] as const)('shows the Administration header tab to a %s: %i', async (role, count) => {
  signIn({ username: 'root', role });
  open('/');
  await screen.findByRole('button', { name: 'Volumes' });
  expect(screen.queryAllByRole('button', { name: 'Administration' })).toHaveLength(count);
});

it.each([
  ['/admin/templates', 'Templates'],
  ['/admin/templates/new', 'New template'],
  // A template's own page, titled by its name until it is read.
  ['/admin/templates/dev-tools', 'dev-tools'],
  ['/admin/images', 'Images'],
  ['/admin/policies', 'Policies'],
  ['/admin/users', 'Users'],
  ['/admin/audit', 'Audit trail'],
])('titles the admin page %s', async (path, name) => {
  signIn({ username: 'root', role: 'admin' });
  open(path);
  expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
});

it.each(['/admin/templates/new', '/admin/templates/dev-tools'])(
  'keeps %s from a user who is no admin',
  async (path) => {
    signIn({ username: 'alice' });
    open(path);
    await screen.findByRole('button', { name: 'Volumes' });
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByRole('heading', { name: 'New template' })).toBeNull();
  },
);

it('shows the footer on the profile page', async () => {
  signIn({ username: 'alice' });
  open('/profile');
  expect(await screen.findByRole('heading', { name: 'My profile' })).toBeInTheDocument();
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});

it.each([
  ['/workspaces/new', 'New workspace'],
  ['/workspaces/w1/settings', 'Settings'],
  ['/workspaces/w1/events', 'Events'],
  ['/remote/new', 'Add a machine'],
  ['/remote/r1/edit', 'Edit the machine'],
])('opens the page %s', async (path, name) => {
  signIn({ username: 'alice' });
  open(path);
  expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
  expect(screen.getByRole('contentinfo')).toBeInTheDocument();
});

it.each(['/workspaces/w1/connect', '/remote/r1/connect', '/view'])(
  'leaves the session page %s without a footer',
  async (path) => {
    signIn({ username: 'alice' });
    open(path);
    expect(await screen.findByText('session')).toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).toBeNull();
  },
);

it('sends the former Governance page to Images', async () => {
  signIn({ username: 'root', role: 'admin' });
  open('/admin/governance');
  expect(await screen.findByRole('heading', { level: 1, name: 'Images' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/admin/images');
});
