// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createApiMock } from '@/test/apiMock';
import { signIn } from '@/test/render';
import { applyTheme } from '@/lib/theme';
import { useAuthStore } from '@/stores/authStore';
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
  ['/admin/appearance', 'Appearance'],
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

it('looks as the product does when the appearance cannot be read', async () => {
  signIn({ username: 'alice' });
  open('/');
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding'));
  expect(document.title).toBe('WaaS');
  expect(document.documentElement.style.getPropertyValue('--waas-primary')).toBe('');
  expect(document.querySelector('header img')).toHaveAttribute('src', '/logos/waas-light.svg');
});

// One query client for the tab: what it read for an account leaves with it.
it('shows the next account nothing read for the previous one', async () => {
  const go = (path: string) =>
    act(() => {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  signIn({ username: 'alice' });
  open('/');
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();

  // The account is dropped, and another signs in: its version is not read yet.
  act(() => useAuthStore.getState().clearLocal('rejected'));
  await screen.findByLabelText('Username');
  const routed = apiMock.api.get.getMockImplementation()!;
  apiMock.api.get.mockImplementation((path) =>
    path === VERSION ? new Promise(() => {}) : routed(path),
  );
  act(() => signIn({ username: 'lea', id: 'u2' }));
  go('/');
  await screen.findByRole('button', { name: 'Volumes' });
  expect(screen.queryByText('v0.9.0')).toBeNull();

  // Another account in place of the one shown: the pages read again.
  apiMock.api.get.mockImplementation(routed);
  apiMock.api.get.mockClear();
  act(() => signIn({ username: 'marc', id: 'u3' }));
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith(VERSION));
  expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
});

// Last: the app's query client keeps this appearance for whatever follows.
it('wears the appearance the admin set, and the product\u2019s own again without it', async () => {
  const logo = '/api/v1/branding/images/logo-light?v=0a1b';
  apiMock.route('/api/v1/branding', {
    productName: 'Bureau ACME',
    logoHeight: 40,
    colors: { light: { primary: '#0a2a66' }, dark: { primary: '#ffd45c' } },
    cornerStyle: 'round',
    login: { layout: 'split', title: '', subtitle: '' },
    images: { 'logo-light': logo },
  });
  signIn({ username: 'alice' });
  open('/');

  // Under a logo that is not the product's, the version says whose it is.
  expect(await screen.findByText('WaaS v0.9.0')).toBeInTheDocument();
  const root = document.documentElement;
  expect(document.title).toBe('Bureau ACME');
  expect(root.style.getPropertyValue('--waas-primary')).toBe('#0a2a66');
  expect(root.style.getPropertyValue('--waas-on-primary')).toBe('#ffffff');
  expect(root.style.getPropertyValue('--waas-radius-card')).toBe('18px');
  const logos = [...document.querySelectorAll('header img')];
  expect(logos.map((img) => img.getAttribute('src'))).toEqual([logo, logo]);
  expect(logos[0]).toHaveStyle({ height: '40px' });
  expect(screen.getByRole('contentinfo')).toHaveTextContent('WaaS by XoRHub');
  expect(screen.getByRole('contentinfo').querySelector('img')).toHaveAttribute(
    'src',
    '/logos/xorhub-waas-light.svg',
  );

  // The other theme has its own colors.
  act(() => applyTheme('dark'));
  await waitFor(() => expect(root.style.getPropertyValue('--waas-primary')).toBe('#ffd45c'));
  act(() => applyTheme('light'));

  // Signed out: the public read fails here, the last appearance stays.
  act(() => useAuthStore.getState().clearLocal('no-session'));
  await screen.findByLabelText('Username');
  expect(document.title).toBe('Bureau ACME');

  localStorage.removeItem('waas-branding');
});
