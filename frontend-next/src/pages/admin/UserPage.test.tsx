// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { address, leftTo, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
import type { User } from '@/types';
import { FROM_PAGE, UserPage, userEditPath, userPath } from './UserPage';

const up = en.admin.usersPage;
const LIST = '/admin/users';

const alice = {
  id: 'u-alice',
  username: 'alice',
  role: 'user',
  active: true,
  maxWorkspaces: 3,
  groups: ['devs', 'ops'],
} as User;
const boss = { ...alice, id: 'admin1', username: 'boss', role: 'admin', groups: [] } as User;

const apiMock = createApiMock({
  '/api/v1/admin/groups': ['devs', 'ops'],
  '/api/v1/users/u-alice': alice,
  '/api/v1/users/admin1': boss,
  '/api/v1/admin/users/admin1/effective-policy': { evaluated: [] },
  '/api/v1/admin/users/u-alice/effective-policy': {
    effective: { name: 'devs' },
    evaluated: [
      { name: 'devs', priority: 200, matched: true, selected: true, via: 'Group:devs' },
      { name: 'ext', priority: 100, matched: false, selected: false },
      { name: 'everyone', priority: 0, matched: true, selected: false, via: '*' },
    ],
    warnings: ['two policies share a priority'],
  },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  for (const method of [apiMock.api.patch, apiMock.api.post]) method.mockClear();
  useToastStore.getState().dismiss();
  signIn({ id: 'admin1', username: 'boss', role: 'admin' });
});

const edit = async (id = 'u-alice') => {
  renderPage(`${LIST}/:name/edit`, <UserPage />, [LIST, userEditPath(id)]);
  await screen.findByRole('button', { name: en.app.save });
};
const create = async () => {
  renderPage(`${LIST}/new`, <UserPage />, [LIST, userPath()]);
  await screen.findByRole('button', { name: en.app.create });
};
const save = () => userEvent.click(screen.getByRole('button', { name: en.app.save }));

describe('creating an account', () => {
  it('asks for the name and the password, and sends no group when none was picked', async () => {
    await create();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(up.new);
    expect(screen.getByLabelText(up.username)).toBeRequired();
    expect(screen.getByLabelText(up.password)).toBeRequired();
    expect(screen.getByLabelText(up.password)).toHaveAccessibleDescription(up.passwordHint);
    // Of a stored account only.
    expect(screen.queryByRole('switch')).toBeNull();

    await userEvent.type(screen.getByLabelText(up.username), 'carol');
    await userEvent.type(screen.getByLabelText(up.password), 's3cret-password');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));

    await leftTo(LIST);
    expect(apiMock.api.post.mock.calls).toEqual([
      [
        '/api/v1/users',
        { username: 'carol', email: '', password: 's3cret-password', role: 'user' },
      ],
    ]);
    expect(useToastStore.getState().toast?.message).toBe(en.toast.userCreated);
  });

  it('sends the role and the groups picked', async () => {
    await create();
    await userEvent.type(screen.getByLabelText(up.username), 'carol');
    await userEvent.type(screen.getByLabelText(up.email), 'carol@example.org');
    await userEvent.type(screen.getByLabelText(up.password), 's3cret-password');
    await userEvent.selectOptions(screen.getByLabelText(up.role), up.roleAdmin);
    await userEvent.click(await screen.findByRole('button', { name: '+ ops' }));
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));

    await leftTo(LIST);
    expect(apiMock.api.post.mock.calls[0][1]).toEqual({
      username: 'carol',
      email: 'carol@example.org',
      password: 's3cret-password',
      role: 'admin',
      groups: ['ops'],
    });
  });

  it('stays on the page with what the server refused', async () => {
    apiMock.api.post.mockRejectedValueOnce(new Error('username "carol" is already taken'));
    await create();
    await userEvent.type(screen.getByLabelText(up.username), 'carol');
    await userEvent.type(screen.getByLabelText(up.password), 's3cret-password');
    await userEvent.click(screen.getByRole('button', { name: en.app.create }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already taken');
    expect(address()).toBe(userPath());
  });

  it('asks before leaving what was typed', async () => {
    await create();
    await userEvent.type(screen.getByLabelText(up.username), 'carol');
    await userEvent.click(screen.getByRole('button', { name: en.app.cancel }));

    expect(within(screen.getByRole('dialog')).getByRole('heading')).toHaveTextContent(
      up.leaveTitle,
    );
    expect(address()).toBe(userPath());
  });
});

describe('editing an account', () => {
  it('saves the complete group list, and neither the role nor the activation left as they were', async () => {
    await edit();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('alice');
    expect(screen.queryByLabelText(up.password)).toBeNull();
    expect(screen.getByRole('button', { name: en.app.save })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: /ops ✕/ }));
    await save();

    await leftTo(LIST);
    expect(apiMock.api.patch.mock.calls).toEqual([['/api/v1/users/u-alice', { groups: ['devs'] }]]);
    expect(useToastStore.getState().toast?.message).toBe(en.toast.saved);
  });

  it('sends the role and the activation changed, not the groups left as they were', async () => {
    await edit();
    await userEvent.selectOptions(screen.getByLabelText(up.role), up.roleAdmin);
    await userEvent.click(screen.getByRole('switch', { name: up.active }));
    // Someone else's account: this session goes on.
    expect(screen.queryByText(up.signsOut)).toBeNull();
    await save();

    await waitFor(() =>
      expect(apiMock.api.patch.mock.calls).toEqual([
        ['/api/v1/users/u-alice', { role: 'admin', active: false }],
      ]),
    );
  });

  it('shows the policy the saved groups resolve to, as the server evaluates it', async () => {
    await edit();

    const panel = within(
      (await screen.findByRole('heading', { name: 'Policy applied: devs' })).closest('section')!,
    );
    expect(panel.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      ' devs, the one that applies · priority 200 · through Group:devs',
      ' ext, does not match · priority 100',
      ' everyone, matches too · priority 0 · meant for everyone',
    ]);
    expect(panel.getByText(up.policyNote)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('two policies share a priority');
  });

  it('says that no policy applies', async () => {
    await edit('admin1');

    const title = await screen.findByRole('heading', { name: up.noPolicyTitle });
    expect(within(title.closest('section')!).getByText(up.noPolicyNote)).toBeInTheDocument();
  });

  it('warns the admin who demotes their own account that it signs them out', async () => {
    await edit('admin1');
    expect(screen.queryByText(up.signsOut)).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText(up.role), up.roleUser);
    expect(screen.getByRole('status')).toHaveTextContent(up.signsOut);
  });

  it('stays on the page with what the server refused', async () => {
    const refusal = 'the platform must keep at least one active administrator';
    apiMock.api.patch.mockRejectedValueOnce(new Error(refusal));
    await edit('admin1');
    await userEvent.click(screen.getByRole('switch', { name: up.active }));
    await save();

    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(address()).toBe(userEditPath('admin1'));
  });

  it('goes back to the page of the account it was opened from', async () => {
    renderPage(`${LIST}/:name/edit`, <UserPage />, [
      LIST,
      { pathname: userEditPath('u-alice'), state: FROM_PAGE },
    ] as never);
    await screen.findByRole('button', { name: en.app.save });

    await userEvent.click(screen.getByRole('button', { name: up.account }));
    await leftTo(userPath('u-alice'));
  });

  it('says that an account deleted meanwhile is gone', async () => {
    apiMock.api.get.mockRejectedValueOnce(
      Object.assign(new Error('user not found'), { problem: { status: 404 } }),
    );
    renderPage(`${LIST}/:name/edit`, <UserPage />, userEditPath('u-alice'));

    expect(await screen.findByText(up.notFound)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.app.save })).toBeNull();
  });
});
