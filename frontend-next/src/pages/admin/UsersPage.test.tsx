// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useErrorToastStore } from '@/stores/errorToastStore';
import type { User } from '@/types';
import { UsersPage } from './UsersPage';

const account = (over: Partial<User> & { id: string; username: string }): User =>
  ({ role: 'user', maxWorkspaces: 3, ...over }) as User;

const apiMock = createApiMock({
  '/api/v1/users?page_size=200': [
    account({ id: 'admin1', username: 'boss', role: 'admin' }),
    account({ id: 'u-alice', username: 'alice', groups: ['devs', 'ops'] }),
  ],
  '/api/v1/admin/groups': ['devs', 'ops'],
  '/api/v1/admin/users/u-alice/effective-policy': { evaluated: [] },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  for (const method of [apiMock.api.delete, apiMock.api.patch, apiMock.api.post]) {
    method.mockClear();
  }
});

const renderAsAdmin = () => {
  signIn({ id: 'admin1', username: 'boss', role: 'admin' });
  renderWithProviders(<UsersPage />);
};
const rowOf = async (username: string) => (await screen.findByText(username)).closest('tr')!;

describe('admin users page', () => {
  it('offers no deletion of the signed-in account', async () => {
    renderAsAdmin();

    const own = await rowOf('boss');
    expect(within(own).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(own).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(
      within(await rowOf('alice')).getByRole('button', { name: 'Delete' }),
    ).toBeInTheDocument();
  });

  it('deletes nothing while the confirmation is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderAsAdmin();

    await userEvent.click(within(await rowOf('alice')).getByRole('button', { name: 'Delete' }));

    expect(window.confirm).toHaveBeenCalled();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });

  it('says how many accounts the capped list leaves out', async () => {
    const data = [account({ id: 'u-alice', username: 'alice' })];
    apiMock.api.get.mockResolvedValueOnce({ data, meta: { total: 250 } } as never);
    renderAsAdmin();

    expect(await screen.findByText('1 of 250 shown')).toBeInTheDocument();
  });

  it('deletes the confirmed account', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAsAdmin();

    await userEvent.click(within(await rowOf('alice')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(apiMock.api.delete.mock.calls).toEqual([['/api/v1/users/u-alice']]));
  });

  it('shows why the server refused a deletion', async () => {
    const refusal = 'this user still owns workspace "desk"';
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    apiMock.api.delete.mockRejectedValueOnce(new Error(refusal));
    renderAsAdmin();

    await userEvent.click(within(await rowOf('alice')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(useErrorToastStore.getState().toast?.message).toBe(refusal));
  });

  it('saves an edit with the complete group list, not a diff', async () => {
    renderAsAdmin();

    await userEvent.click(within(await rowOf('alice')).getByRole('button', { name: 'Edit' }));
    await userEvent.selectOptions(screen.getByLabelText(en.admin.usersPage.role), 'admin');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.api.patch.mock.calls).toEqual([
        ['/api/v1/users/u-alice', { role: 'admin', maxWorkspaces: 3, groups: ['devs', 'ops'] }],
      ]),
    );
  });

  it('creates an account without a group list when none was picked', async () => {
    renderAsAdmin();

    await userEvent.click(await screen.findByRole('button', { name: en.admin.usersPage.new }));
    await userEvent.type(screen.getByLabelText(en.admin.usersPage.username), 'carol');
    await userEvent.type(screen.getByLabelText(en.admin.usersPage.password), 's3cret-password');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(apiMock.api.post.mock.calls).toEqual([
        [
          '/api/v1/users',
          { username: 'carol', email: '', password: 's3cret-password', role: 'user' },
        ],
      ]),
    );
  });
});
