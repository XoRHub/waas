// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { RemoteWorkspacesSection } from './RemoteWorkspacesSection';

const machine = { id: 'r1', name: 'NAS', hostname: 'nas.example.lan', port: 22, protocol: 'ssh' };
const apiMock = createApiMock({ '/api/v1/meta/protocols': [] });
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const show = async (over: object = {}) => {
  apiMock.route('/api/v1/remote-workspaces', [{ ...machine, ...over }]);
  signIn({ username: 'marc' });
  const setEditing = vi.fn();
  renderWithProviders(<RemoteWorkspacesSection editing={null} setEditing={setEditing} />);
  await screen.findByRole('heading', { name: 'NAS' });
  return setEditing;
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
  const setEditing = await show();
  expect(screen.queryByRole('button', { name: 'Wake' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Actions for NAS' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  expect(setEditing).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
});
