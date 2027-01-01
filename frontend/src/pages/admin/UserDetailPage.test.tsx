// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { formatDateTime } from '@/lib/datetime';
import { useToastStore } from '@/stores/toastStore';
import type { User, Workspace } from '@/types';
import { UserDetailPage } from './UserDetailPage';

const up = en.admin.usersPage;
const LIST = '/admin/users';
const auditOf = (id: string) => `/api/v1/audit-logs?page=1&page_size=5&actorId=${id}`;

const alice = {
  id: 'u-alice',
  username: 'alice',
  displayName: 'Alice Martin',
  email: 'alice@example.org',
  role: 'user',
  active: true,
  groups: ['devs'],
} as User;
const bob = { id: 'u-bob', username: 'bob', role: 'user', active: false } as User;
const boss = { id: 'admin1', username: 'boss', role: 'admin', active: true } as User;

const ws = (over: Partial<Workspace> & { id: string; name: string; ownerId: string }): Workspace =>
  ({
    templateRef: 'xfce',
    phase: 'Stopped',
    paused: false,
    createdAt: '2026-07-10T00:00:00Z',
    ownerUsername: 'alice',
    ...over,
  }) as Workspace;

const apiMock = createApiMock({
  '/api/v1/users/u-alice': alice,
  '/api/v1/users/u-bob': bob,
  '/api/v1/users/admin1': boss,
  '/api/v1/admin/usage': [
    {
      userId: 'u-alice',
      policy: 'devs',
      workspaces: 2,
      maxWorkspaces: 2,
      runningWorkspaces: 1,
      used: { cpu: '2', memory: '4Gi', storage: '20Gi' },
      limits: { storage: '50Gi' },
    },
    { userId: 'u-bob', workspaces: 0, runningWorkspaces: 0, used: { storage: '5Gi' } },
  ],
  '/api/v1/admin/users/u-alice/effective-policy': {
    effective: {
      name: 'devs',
      priority: 200,
      subjects: [{ kind: 'Group', name: 'devs' }],
      limits: { perWorkspace: { cpu: '4', memory: '8Gi' } },
      lifecycle: { idleSuspendAfter: '2h' },
      fileTransfer: { upload: true },
      overrides: { allowedFields: [] },
    },
    evaluated: [],
    warnings: ['two policies share a priority'],
    templates: ['gone-since', 'xfce'],
  },
  '/api/v1/admin/users/u-bob/effective-policy': { evaluated: [], templates: [] },
  '/api/v1/admin/users/admin1/effective-policy': { evaluated: [], templates: [] },
  '/api/v1/admin/workspaces': [
    ws({
      id: 'w-1',
      name: 'desk',
      displayName: 'Accounting',
      ownerId: 'u-alice',
      templateRef: 'kiosk',
    }),
    ws({
      id: 'w-2',
      name: 'lab',
      ownerId: 'u-alice',
      phase: 'Running',
      homeVolume: { name: 'home-lab', size: '20Gi' },
      runtime: { resources: { cpu: '2', memory: '4Gi' } },
    }),
    // Not provisioned yet: no volume, which says nothing about its files.
    ws({ id: 'w-4', name: 'new', ownerId: 'u-alice', phase: 'Pending' }),
    ws({ id: 'w-3', name: 'not-hers', ownerId: 'admin1', ownerUsername: 'boss' }),
  ],
  '/api/v1/admin/remote-workspaces': [
    {
      id: 'r1',
      ownerId: 'u-alice',
      name: 'tower',
      hostname: '10.0.0.5',
      port: 22,
      protocol: 'ssh',
    },
    {
      id: 'r2',
      ownerId: 'u-carol',
      name: 'not-hers-either',
      hostname: 'h',
      port: 1,
      protocol: 'rdp',
    },
  ],
  '/api/v1/admin/volumes': [
    {
      name: 'home-old',
      namespace: 'waas-alice',
      size: '10Gi',
      ownerId: 'u-alice',
      originWorkspace: 'old-desk',
    },
    { name: 'home-boss', namespace: 'waas-boss', size: '1Gi', ownerId: 'admin1' },
  ],
  [auditOf('u-alice')]: [
    {
      id: 'a1',
      occurredAt: '2026-07-10T08:00:00Z',
      action: 'workspace.created',
      resourceType: 'workspace',
      detail: 'lab',
    },
  ],
  [auditOf('u-bob')]: [],
  [auditOf('admin1')]: [],
  '/api/v1/workspace-templates': [
    { name: 'xfce', displayName: 'Ubuntu 24.04', os: 'linux', image: 'reg/xfce:1' },
    { name: 'kiosk', displayName: 'Kiosk', os: 'linux', homeVolume: { enabled: false } },
  ],
  '/api/v1/admin/images': [],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  apiMock.api.delete.mockClear();
  useToastStore.getState().dismiss();
  signIn({ id: 'admin1', username: 'boss', role: 'admin' });
});

const open = async (id = 'u-alice') => {
  renderPage(`${LIST}/:name`, <UserDetailPage />, [LIST, `${LIST}/${id}`]);
  await screen.findByRole('heading', { name: up.activity });
  await waitFor(() => expect(screen.queryByText(en.app.loading)).toBeNull());
};
const section = (title: string | RegExp) =>
  within(screen.getByRole('heading', { name: title }).closest('section')!);
const firstCells = (title: RegExp) =>
  section(title)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent);
const dialog = () => within(screen.getByRole('dialog'));

describe('the page of an account', () => {
  it('says who it is and what it uses', async () => {
    await open();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Alice Martin');
    expect(screen.getByText('alice · alice@example.org')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Workspaces' })).toHaveAttribute(
      'aria-valuetext',
      '2 / 2',
    );
    expect(screen.getByRole('meter', { name: 'Storage' })).toHaveAttribute(
      'aria-valuetext',
      '20 / 50 Gi',
    );
    const identity = section(up.identity);
    expect(identity.getByText(up.roleUser)).toBeInTheDocument();
    expect(identity.getByText('devs')).toBeInTheDocument();
    expect(identity.getByText(up.never)).toBeInTheDocument();
  });

  it('dates the last sign-in without the seconds, which the audit keeps', async () => {
    const at = new Date();
    at.setHours(9, 42, 7);
    apiMock.route('/api/v1/users/u-alice', { ...alice, lastLoginAt: at.toISOString() });
    try {
      await open();
      expect(section(up.identity).getByText(/^Today, 9:42\sAM$/)).toBeInTheDocument();
      expect(
        section(up.activity).getByText(formatDateTime('2026-07-10T08:00:00Z')),
      ).toHaveTextContent(/:00:00/);
    } finally {
      apiMock.route('/api/v1/users/u-alice', alice);
    }
  });

  it('lists what this account owns, and nothing of the others', async () => {
    await open();

    // The running one first; each with its template, its size and its files.
    expect(firstCells(/^Workspaces 3$/)).toEqual([
      'labUbuntu 24.04',
      'AccountingKiosk',
      'newUbuntu 24.04',
    ]);
    const files = (i: number) =>
      within(section(/^Workspaces/).getAllByRole('row')[i]).getAllByRole('cell')[3];
    expect(files(2)).toHaveTextContent(up.noHome);
    expect(files(3)).toHaveTextContent('—');
    const lab = section(/^Workspaces/).getAllByRole('row')[1];
    expect(within(lab).getByText('2 vCPU, 4 Gi')).toBeInTheDocument();
    expect(within(lab).getByText('20 Gi')).toBeInTheDocument();
    expect(firstCells(/^Remote machines 1$/)).toEqual(['tower']);
    // Machines are seen, never deleted from here.
    expect(section(/^Remote machines/).queryByRole('button')).toBeNull();
    expect(firstCells(/^Retained volumes 1$/)).toEqual(['old-deskhome-old']);
  });

  it('shows the policy that applies, its rights, its limits and the templates it opens', async () => {
    await open();

    expect(screen.getByRole('link', { name: 'devs' })).toHaveAttribute(
      'href',
      '/admin/policies/devs',
    );
    expect(screen.getByText('Group devs, priority 200')).toBeInTheDocument();
    const rights = section(up.rights);
    expect(rights.getByText(/Send files/).closest('li')).toHaveTextContent(en.app.granted);
    expect(rights.getByText(/Download/).closest('li')).toHaveTextContent(en.app.refused);
    expect(screen.getByText('4 vCPU, 8 Gi')).toBeInTheDocument();
    expect(screen.getByText('2 hours')).toBeInTheDocument();
    expect(screen.getByText(en.admin.policiesPage.nothing)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('two policies share a priority');
    // By their display name; one the list no longer holds, by its reference.
    expect(
      section(up.templates)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['gone-since', 'Ubuntu 24.04']);
  });

  it('shows the last actions of the account itself, and leads to the audit log', async () => {
    await open();

    expect(section(up.activity).getByRole('listitem')).toHaveTextContent(
      'Workspace created workspace.created Workspace · lab',
    );
    expect(screen.getByRole('link', { name: up.seeAudit })).toHaveAttribute(
      'href',
      '/admin/audit?actorId=u-alice',
    );
  });

  it('says what an account without a policy cannot do, and what it does not hold', async () => {
    await open('u-bob');

    expect(screen.getByText(up.inactive)).toBeInTheDocument();
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('5 Gi')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: up.noPolicyTitle })).toBeInTheDocument();
    expect(screen.getByText(up.noPolicyNote)).toBeInTheDocument();
    for (const empty of [
      up.noWorkspaces,
      up.remoteRefused,
      up.noVolumes,
      up.noActivity,
      up.noTemplates,
    ])
      expect(screen.getByText(empty)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: up.seeAudit })).toBeNull();
  });

  it('says that an unknown account is gone', async () => {
    apiMock.api.get.mockRejectedValueOnce(
      Object.assign(new Error('user not found'), { problem: { status: 404 } }),
    );
    renderPage(`${LIST}/:name`, <UserDetailPage />, `${LIST}/nobody`);

    expect(await screen.findByText(up.notFound)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.admin.users }));
    await leftTo(LIST);
  });

  it('grants an admin what the server does, whatever their policy says', async () => {
    apiMock.route('/api/v1/users/u-alice', { ...alice, role: 'admin' });
    await open();

    const remote = section(up.rights).getByText(en.admin.policiesPage.rights.remote);
    expect(remote.closest('li')).toHaveTextContent(en.app.granted);
    expect(screen.getByText(up.overridesAdmin)).toBeInTheDocument();
    expect(screen.queryByText(en.admin.policiesPage.nothing)).toBeNull();
    apiMock.route('/api/v1/users/u-alice', alice);
  });

  it('says that the usage is still being read', async () => {
    const read = apiMock.api.get.getMockImplementation()!;
    apiMock.api.get.mockImplementation((path) =>
      path === '/api/v1/admin/usage' ? new Promise(() => {}) : read(path),
    );
    renderPage(`${LIST}/:name`, <UserDetailPage />, `${LIST}/u-bob`);

    await screen.findByText(up.noVolumes);
    await screen.findByText(up.noPolicyNote);
    await screen.findByText(up.noActivity);
    await waitFor(() => expect(screen.getAllByText(en.app.loading)).toHaveLength(1));
    apiMock.api.get.mockImplementation(read);
  });

  it('leads to the form of the account, and back to the list', async () => {
    await open();

    expect(screen.getByRole('link', { name: en.app.edit })).toHaveAttribute(
      'href',
      '/admin/users/u-alice/edit',
    );
    await userEvent.click(screen.getByRole('button', { name: en.admin.users }));
    await leftTo(LIST);
  });
});

describe('deleting from the page of an account', () => {
  it('deletes a workspace, its volume kept', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Delete lab (alice)' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('home volume home-lab (20 Gi) is kept');
    await userEvent.click(dialog().getByRole('button', { name: en.volumes.deleteWorkspace }));

    await waitFor(() =>
      expect(apiMock.api.delete.mock.calls).toEqual([
        ['/api/v1/admin/workspaces/w-2?keepVolume=true'],
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useToastStore.getState().toast?.message).toBe(en.toast.workspaceDeletedVolumeKept);
  });

  it('deletes a retained volume only once its name is typed', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Delete home-old (waas-alice)' }));
    const confirm = dialog().getByRole('button', { name: en.volumes.deleteVolume });
    expect(confirm).toBeDisabled();
    await userEvent.type(dialog().getByRole('textbox'), 'home-old');
    await userEvent.click(confirm);

    await waitFor(() =>
      expect(apiMock.api.delete.mock.calls).toEqual([
        ['/api/v1/admin/volumes/waas-alice/home-old'],
      ]),
    );
    expect(useToastStore.getState().toast?.message).toBe(en.toast.volumeDeleted);
  });

  it('deletes the account, says what refuses it, and goes back to the list', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: up.deleteAccount }));
    expect(
      dialog().getByText(new RegExp(up.deleteOwns_other.replace('{{count}}', '2'))),
    ).toBeInTheDocument();
    await userEvent.click(dialog().getByRole('button', { name: en.app.delete }));

    await leftTo(LIST);
    expect(apiMock.api.delete.mock.calls).toEqual([['/api/v1/users/u-alice']]);
    expect(useToastStore.getState().toast?.message).toBe(en.toast.userDeleted);
  });

  it('stays on the page when the server refuses to delete the account', async () => {
    apiMock.api.delete.mockRejectedValueOnce(new Error('still owns a workspace'));
    await open();
    await userEvent.click(screen.getByRole('button', { name: up.deleteAccount }));
    await userEvent.click(dialog().getByRole('button', { name: en.app.delete }));

    await waitFor(() =>
      expect(useToastStore.getState().toast?.message).toBe('still owns a workspace'),
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Alice Martin');
  });

  it('does not offer to delete the signed-in account', async () => {
    await open('admin1');

    expect(screen.getByText(up.admin)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: up.deleteAccount })).toBeNull();
    // An admin registers machines whatever the policy.
    expect(
      section(up.noPolicyTitle).getByText(en.admin.policiesPage.rights.remote),
    ).toBeInTheDocument();
    expect(screen.getByText(en.admin.fleetPage.remoteEmpty)).toBeInTheDocument();
  });
});
