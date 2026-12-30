// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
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

const open = (remoteWorkspaces: boolean) => {
  apiMock.route('/api/v1/me/quota', {
    policy: 'team',
    usedWorkspaces: 1,
    maxWorkspaces: 8,
    runningWorkspaces: 0,
    features: { remoteWorkspaces },
  });
  renderWithProviders(<PortalPage />);
  return screen.findByRole('meter', { name: 'Workspaces' });
};
const tab = (name: string) => within(screen.getByRole('navigation')).getByRole('button', { name });
const title = () => screen.getByRole('heading', { level: 1 });

beforeEach(() => signIn({ username: 'alice' }));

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
  expect(screen.getAllByRole('button', { name: 'Add a machine' })[0]).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Split view' })).toBeInTheDocument();

  await userEvent.click(tab('Volumes'));
  expect(title()).toHaveTextContent('Retained volumes');
  expect(screen.getByRole('meter', { name: 'Workspaces' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'New workspace' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Split view' })).toBeInTheDocument();

  await userEvent.click(
    within(screen.getByRole('banner')).getAllByRole('button', { name: 'My workspaces' })[0],
  );
  expect(title()).toHaveTextContent('My workspaces');
});

it('hides the remote machines the policy does not open', async () => {
  await open(false);
  expect(tab('Volumes')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remote machines' })).toBeNull();
});
