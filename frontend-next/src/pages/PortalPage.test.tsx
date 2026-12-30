// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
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

const Path = () => <span data-testid="path">{useLocation().pathname}</span>;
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
      <PortalPage />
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
  const dialog = screen.getByRole('dialog', { name: 'New workspace' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  await userEvent.click(tab('Remote machines'));
  await userEvent.click(create('Add a machine'));
  expect(screen.getByRole('dialog', { name: 'Add a machine' })).toBeInTheDocument();
});

it('opens the split view', async () => {
  await open(true);
  await userEvent.click(screen.getByRole('button', { name: 'Split view' }));
  expect(screen.getByTestId('path')).toHaveTextContent('/view');
});

it('hides the remote machines the policy does not open', async () => {
  await open(false);
  expect(tab('Volumes')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remote machines' })).toBeNull();
});
