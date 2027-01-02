// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { RemoteWorkspacesSection } from './RemoteWorkspacesSection';

const machine = { id: 'r1', name: 'NAS', hostname: 'nas.example.lan', port: 22, protocol: 'ssh' };
const apiMock = createApiMock({ '/api/v1/meta/protocols': [] });
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

const show = async (over: object = {}) => {
  apiMock.route('/api/v1/remote-workspaces', [{ ...machine, ...over }]);
  signIn({ username: 'marc' });
  renderPage('/', <RemoteWorkspacesSection onCreate={() => {}} />, '/');
  await screen.findByRole('heading', { name: 'NAS' });
};

it('shows the host, the stored credentials and the address it wakes', async () => {
  await show({ macAddress: 'aa:bb:cc:dd:ee:ff', credentialKeys: ['username', 'password'] });
  expect(screen.getByText('nas.example.lan')).toBeInTheDocument();
  expect(screen.getByText('Credentials stored: username, password')).toBeInTheDocument();
  expect(screen.getByText('WoL aa:bb:cc:dd:ee:ff')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Wake' }));
  expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/remote-workspaces/r1/wake');
});

it('offers no wake without an address, and edits from the menu', async () => {
  await show();
  expect(screen.queryByRole('button', { name: 'Wake' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Actions for NAS' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  await leftTo('/remote/r1/edit');
});
