// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
import type { User, UserUsage } from '@/types';
import { UsersPage } from './UsersPage';

const up = en.admin.usersPage;
const USERS = '/api/v1/users?page_size=200';
const USAGE = '/api/v1/admin/usage';

const account = (over: Partial<User> & { id: string; username: string }): User =>
  ({ role: 'user', active: true, maxWorkspaces: 3, ...over }) as User;
const usage = (over: Partial<UserUsage> & { userId: string }): UserUsage => ({
  username: over.userId,
  workspaces: 0,
  runningWorkspaces: 0,
  used: { cpu: '0', memory: '0', storage: '0' },
  ...over,
});

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  apiMock.route(USERS, [
    account({ id: 'admin1', username: 'boss', role: 'admin', email: 'boss@example.org' }),
    account({ id: 'u-alice', username: 'alice', displayName: 'Alice Martin', groups: ['devs'] }),
    account({ id: 'u-bob', username: 'bob', groups: ['ops'], active: false, sso: true }),
  ]);
  apiMock.route(USAGE, [
    usage({ userId: 'admin1', policy: 'everyone' }),
    usage({
      userId: 'u-alice',
      policy: 'devs',
      workspaces: 2,
      maxWorkspaces: 2,
      runningWorkspaces: 1,
      maxRunningWorkspaces: 5,
      used: { cpu: '2', memory: '4Gi', storage: '20Gi' },
      limits: { cpu: '2', storage: '50Gi' },
    }),
    // No policy matches bob; and an owner whose account is gone.
    usage({ userId: 'u-bob', workspaces: 1, used: { cpu: '0', memory: '0', storage: '5Gi' } }),
    usage({ userId: 'gone', username: undefined, workspaces: 1 }),
  ]);
});

afterEach(() => {
  apiMock.api.delete.mockClear();
});

const renderAsAdmin = () => {
  signIn({ id: 'admin1', username: 'boss', role: 'admin' });
  renderWithProviders(<UsersPage />);
};
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
const dialog = () => within(screen.getByRole('dialog'));

describe('admin users list', () => {
  it('shows each account with its policy and what it uses', async () => {
    renderAsAdmin();

    const alice = await rowOf('Alice Martin');
    await within(alice).findAllByRole('meter');
    expect(cells(alice).slice(0, 8)).toEqual([
      'Alice Martinalice',
      'devs',
      'devs',
      '2 / 2',
      '1 / 5',
      '2 / 2',
      '4 Gi',
      '20 / 50 Gi',
    ]);
    // Full: said by the colour too.
    expect(within(alice).getAllByText('2 / 2')[0].parentElement).toHaveClass('text-danger');
    expect(within(alice).getByRole('meter', { name: 'Running' })).toBeInTheDocument();
    expect(within(alice).getByRole('meter', { name: /cpu/i })).toBeInTheDocument();

    const boss = await rowOf('boss');
    expect(within(boss).getByText(up.admin)).toBeInTheDocument();
    expect(cells(boss).slice(0, 8)).toEqual([
      `boss${up.admin}boss@example.org`,
      up.noGroups,
      'everyone',
      '0 / ∞0 / unlimited',
      '0 / ∞0 / unlimited',
      up.noCompute,
      up.noCompute,
      '0 Gi / ∞0 Gi / unlimited',
    ]);
  });

  it('says when each signed in last, without the seconds', async () => {
    const at = new Date();
    at.setHours(9, 42, 7);
    apiMock.route(USERS, [
      account({ id: 'u-alice', username: 'alice', lastLoginAt: at.toISOString() }),
      account({ id: 'u-bob', username: 'bob' }),
    ]);
    renderAsAdmin();
    expect(cells(await rowOf('alice'))[8]).toMatch(/^Today, 9:42\sAM$/);
    expect(cells(await rowOf('bob'))[8]).toBe(up.never);
    expect(screen.getByText(up.lastLogin).textContent).not.toContain(' ');
  });

  it('says that no policy applies, without a limit that would not hold', async () => {
    renderAsAdmin();

    const bob = await rowOf('bob');
    expect(await within(bob).findByText(up.noPolicy)).toHaveClass('text-danger');
    expect(within(bob).getByText(up.inactive)).toBeInTheDocument();
    expect(cells(bob).slice(3, 8)).toEqual(['1', '0', up.noCompute, up.noCompute, '5 Gi']);
    // An owner without an account is no line of this list, but is said.
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(
      screen.getByRole('link', { name: '1 owner without an account still holds workspaces' }),
    ).toHaveAttribute('href', '/admin');
  });

  it('keeps the accounts when their usage cannot be read', async () => {
    const read = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === USAGE ? Promise.reject(new Error('down')) : read(path),
    );
    renderAsAdmin();

    expect(await screen.findByRole('alert')).toHaveTextContent(up.usageError);
    expect(cells(await rowOf('bob')).slice(2, 8)).toEqual(['—', '—', '—', '—', '—', '—']);
    apiMock.api.get.mockImplementation(read);
  });

  it('searches the names, the addresses and the groups, whatever the accents', async () => {
    renderAsAdmin();
    await rowOf('boss');
    const search = screen.getByRole('searchbox', { name: up.search });
    const names = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent);

    await userEvent.type(search, 'OPS');
    expect(names()).toEqual([`bob${up.inactive}`]);
    await userEvent.clear(search);
    await userEvent.type(search, 'mártin');
    expect(names()).toEqual(['Alice Martinalice']);
    await userEvent.clear(search);
    await userEvent.type(search, 'example.org');
    expect(names()).toHaveLength(1);
    await userEvent.clear(search);
    await userEvent.type(search, 'nobody');
    expect(screen.getByRole('status')).toHaveTextContent(up.noMatch);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('leads to the page of an account, and to the one of a new account', async () => {
    renderAsAdmin();

    const alice = within(await rowOf('Alice Martin'));
    expect(alice.getByRole('link', { name: 'Open the page of Alice Martin' })).toHaveAttribute(
      'href',
      '/admin/users/u-alice',
    );
    expect(alice.getByRole('link', { name: 'Edit Alice Martin' })).toHaveAttribute(
      'href',
      '/admin/users/u-alice/edit',
    );
    expect(screen.getByRole('link', { name: up.new })).toHaveAttribute('href', '/admin/users/new');
  });

  it('opens the page of an account from anywhere on its line, but its buttons', async () => {
    signIn({ id: 'admin1', username: 'boss', role: 'admin' });
    renderPage('/admin/users', <UsersPage />, '/admin/users');
    const alice = await rowOf('Alice Martin');

    await userEvent.click(within(alice).getByRole('button', { name: 'Delete Alice Martin' }));
    await userEvent.click(dialog().getByRole('button', { name: en.app.cancel }));
    expect(screen.getByTestId('path')).toHaveTextContent(/^\/admin\/users$/);
    await userEvent.click(within(alice).getAllByRole('cell')[1]);
    await leftTo('/admin/users/u-alice');
  });

  it('stays put while text is selected or a modifier key is held', async () => {
    signIn({ id: 'admin1', username: 'boss', role: 'admin' });
    renderPage('/admin/users', <UsersPage />, '/admin/users');
    const cell = within(await rowOf('Alice Martin')).getAllByRole('cell')[1];

    for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'])
      fireEvent.click(cell, { [key]: true });
    window.getSelection()!.selectAllChildren(cell);
    fireEvent.click(cell);
    expect(screen.getByTestId('path')).toHaveTextContent(/^\/admin\/users$/);
    window.getSelection()!.removeAllRanges();
  });

  it('says how many accounts the capped list leaves out', async () => {
    const data = [account({ id: 'u-alice', username: 'alice' })];
    apiMock.api.get.mockResolvedValueOnce({ data, meta: { total: 250 } } as never);
    renderAsAdmin();

    expect(await screen.findByText('1 of 250 shown')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: up.search }), 'nobody');
    expect(screen.getByRole('status')).toHaveTextContent(up.noMatchShown);
  });
});

describe('deleting an account', () => {
  const open = async (name: string) => {
    renderAsAdmin();
    const row = await rowOf(name);
    await within(row).findAllByRole('meter');
    await userEvent.click(within(row).getByRole('button', { name: `Delete ${name}` }));
  };

  it('is not offered for the signed-in account', async () => {
    renderAsAdmin();

    const own = await rowOf('boss');
    expect(within(own).getByRole('link', { name: 'Edit boss' })).toBeInTheDocument();
    expect(within(own).queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('says what goes with it, and that owned workspaces refuse it', async () => {
    await open('Alice Martin');

    expect(dialog().getByRole('heading')).toHaveTextContent('Delete “Alice Martin”?');
    expect(
      dialog().getByText(`${up.deleteWarning} ${up.deleteOwns_other.replace('{{count}}', '2')}`),
    ).toBeInTheDocument();
  });

  it('says that an identity provider brings the person back', async () => {
    renderAsAdmin();
    await userEvent.click(within(await rowOf('bob')).getByRole('button', { name: 'Delete bob' }));

    expect(dialog().getByText(new RegExp(up.deleteSso))).toBeInTheDocument();
  });

  it('deletes nothing when cancelled', async () => {
    await open('Alice Martin');
    await userEvent.click(dialog().getByRole('button', { name: en.app.cancel }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });

  it('deletes the confirmed account and says so', async () => {
    await open('Alice Martin');
    await userEvent.click(dialog().getByRole('button', { name: en.app.delete }));

    await waitFor(() => expect(apiMock.api.delete.mock.calls).toEqual([['/api/v1/users/u-alice']]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useToastStore.getState().toast).toMatchObject({
      message: en.toast.userDeleted,
      tone: 'success',
    });
  });

  it('shows why the server refused, the dialog out of its way', async () => {
    const refusal = 'this user still owns workspace "desk"';
    apiMock.api.delete.mockRejectedValueOnce(new Error(refusal));
    await open('Alice Martin');
    await userEvent.click(dialog().getByRole('button', { name: en.app.delete }));

    await waitFor(() => expect(useToastStore.getState().toast?.message).toBe(refusal));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
