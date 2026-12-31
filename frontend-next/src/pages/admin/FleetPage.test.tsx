// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { RemoteWorkspaceAdmin, RetainedVolume, Workspace } from '@/types';
import { ErrorToast } from '@/components/ErrorToast';
import { FleetPage } from './FleetPage';

const ws = (over: Partial<Workspace> & { id: string; name: string; ownerId: string }): Workspace =>
  ({
    templateRef: 'xfce',
    phase: 'Running',
    paused: false,
    createdAt: '2026-07-10T00:00:00Z',
    ...over,
  }) as Workspace;

const fleet = [
  ws({ id: 'w-mine', name: 'admin-desk', ownerId: 'admin1', ownerUsername: 'boss' }),
  ws({
    id: 'w-a1',
    name: 'alice-one',
    ownerId: 'u-alice',
    ownerUsername: 'alice',
    ownerDisplayName: 'Alice Martin',
    phase: 'Stopped',
  }),
  ws({
    id: 'w-a2',
    name: 'alice-two',
    ownerId: 'u-alice',
    ownerUsername: 'alice',
    ownerDisplayName: 'Alice Martin',
    phase: 'Provisioning',
    homeVolume: { name: 'home-two', size: '50Gi', templateSize: '10Gi' },
  }),
  // Owner deleted since: no ownerUsername — the owner column falls
  // back to the raw id.
  ws({ id: 'w-ghost', name: 'orphan', ownerId: 'ghost-uuid', phase: 'Paused', paused: true }),
];

const remotes: RemoteWorkspaceAdmin[] = [
  {
    id: 'r1',
    ownerId: 'u-alice',
    ownerUsername: 'alice',
    ownerDisplayName: 'Alice Martin',
    name: 'alice-lab',
    hostname: '10.0.0.5',
    port: 22,
    protocol: 'ssh',
    hasCredentials: false,
    activeNow: false,
    createdAt: '2026-07-10T00:00:00Z',
  },
  {
    id: 'r2',
    ownerId: 'ghost-uuid',
    name: 'orphan-remote',
    hostname: '10.0.0.6',
    port: 3389,
    protocol: 'rdp',
    hasCredentials: true,
    activeNow: false,
    createdAt: '2026-07-10T00:00:00Z',
  },
];

const volumes: RetainedVolume[] = [
  {
    name: 'home-alice',
    namespace: 'waas-alice',
    size: '10Gi',
    ownerId: 'u-alice',
    ownerUsername: 'alice',
    ownerDisplayName: 'Alice Martin',
  },
  { name: 'home-orphan', namespace: 'waas-ghost', size: '5Gi', ownerId: 'ghost-uuid' },
];

const apiMock = createApiMock({
  // The fleet reads the ADMIN route: /api/v1/workspaces only ever
  // returns the caller's own rows now, whatever the role.
  '/api/v1/admin/workspaces': fleet,
  '/api/v1/admin/remote-workspaces': remotes,
  '/api/v1/admin/volumes': volumes,
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const signInAdmin = () => signIn({ id: 'admin1', username: 'boss', role: 'admin' });
beforeEach(() => vi.clearAllMocks());

const rows = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent);

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const inDialog = () => within(screen.getByRole('dialog'));

const show = async () => {
  signInAdmin();
  renderWithProviders(
    <>
      <FleetPage />
      <ErrorToast />
    </>,
  );
  await screen.findByText('alice-two');
};

describe('admin fleet', () => {
  it('lists one line per workspace, sorted by owner then name, with tab counts', async () => {
    await show();
    // alice, boss, then the deleted owner under its raw id.
    expect(rows()).toEqual([
      'alice-onexfce',
      'alice-twoxfcevolume 50Gi > template 10Gi',
      'admin-deskxfce',
      'orphanxfce',
    ]);
    expect(screen.getByRole('cell', { name: 'ghost-uuid' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Workspaces 4' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Remote machines 2' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Retained volumes 2' })).toBeInTheDocument();
  });

  it('shows the display name, the username on hover', async () => {
    await show();

    expect(screen.getAllByRole('cell', { name: 'Alice Martin' })[0]).toHaveAttribute(
      'title',
      'alice',
    );
    expect(screen.getByRole('cell', { name: 'boss' })).not.toHaveAttribute('title');
  });

  it('keeps the rows of two namesakes apart, in owner order', async () => {
    const namesake = { ownerId: 'u-alice2', ownerUsername: 'alice2' };
    apiMock.route('/api/v1/admin/workspaces', [
      ...fleet,
      ws({ id: 'w-b1', name: 'alice-a', ownerDisplayName: 'Alice Martin', ...namesake }),
      ws({ id: 'w-b2', name: 'alice-z', ownerDisplayName: 'Alice Martin', ...namesake }),
    ]);
    await show();

    expect(rows().slice(0, 4)).toEqual([
      'alice-onexfce',
      'alice-twoxfcevolume 50Gi > template 10Gi',
      'alice-axfce',
      'alice-zxfce',
    ]);
    apiMock.route('/api/v1/admin/workspaces', fleet);
  });

  it('searches by name or person', async () => {
    await show();
    const search = screen.getByRole('searchbox');

    for (const person of ['martin', 'alice']) {
      await userEvent.clear(search);
      await userEvent.type(search, person);
      expect(rows()).toHaveLength(2);
    }
    await userEvent.clear(search);

    await userEvent.type(search, 'boss');
    expect(rows()).toEqual(['admin-deskxfce']);

    await userEvent.clear(search);
    await userEvent.type(search, 'orphan');
    expect(rows()).toEqual(['orphanxfce']);

    await userEvent.type(search, 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent('No match.');
  });

  it('filters by state, every phase staying under All', async () => {
    await show();

    await click('Ready');
    expect(rows()).toEqual(['admin-deskxfce']);
    await click('Paused or stopped');
    expect(rows()).toEqual(['alice-onexfce', 'orphanxfce']);
    await click('Unavailable');
    expect(screen.getByRole('status')).toHaveTextContent('No match.');
    await click('All');
    expect(rows()).toHaveLength(4);
  });

  it('confirms before deleting a workspace, and keeps its volume', async () => {
    await show();

    await click('Delete alice-two (alice (Alice Martin))');
    expect(screen.getByRole('dialog')).toHaveTextContent('belongs to alice (Alice Martin)');
    expect(screen.getByRole('dialog')).toHaveTextContent('home volume home-two (50 Gi) is kept');
    await userEvent.click(inDialog().getByRole('button', { name: 'Cancel' }));
    expect(apiMock.api.delete).not.toHaveBeenCalled();

    await click('Delete alice-two (alice (Alice Martin))');
    await userEvent.click(inDialog().getByRole('button', { name: 'Delete the workspace' }));
    expect(apiMock.api.delete).toHaveBeenCalledWith(
      '/api/v1/admin/workspaces/w-a2?keepVolume=true',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows why a delete failed, dialog still open', async () => {
    apiMock.api.delete.mockRejectedValueOnce(new Error('webhook says no'));
    await show();

    await click('Delete alice-two (alice (Alice Martin))');
    await userEvent.click(inDialog().getByRole('button', { name: 'Delete the workspace' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('webhook says no');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('promises a kept volume only to a workspace that has one', async () => {
    await show();
    await click('Delete alice-one (alice (Alice Martin))');
    expect(screen.getByRole('dialog')).toHaveTextContent('Delete this workspace?');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('is kept');
  });

  it('keeps a terminating workspace under All only, not deletable', async () => {
    apiMock.route('/api/v1/admin/workspaces', [
      ...fleet,
      ws({ id: 'w-end', name: 'zoé', ownerId: 'u-zoe', phase: 'Terminating' }),
    ]);
    await show();

    expect(screen.getByRole('button', { name: 'Delete zoé (u-zoe)' })).toBeDisabled();
    await userEvent.type(screen.getByRole('searchbox'), 'ZOE');
    expect(rows()).toEqual(['zoéxfce']);
    await userEvent.clear(screen.getByRole('searchbox'));
    await click('Paused or stopped');
    expect(rows()).toEqual(['alice-onexfce', 'orphanxfce']);
    apiMock.route('/api/v1/admin/workspaces', fleet);
  });

  it('says a refresh failed, rows still shown', async () => {
    await show();
    apiMock.api.get.mockRejectedValueOnce(new Error('down'));
    await click('Delete alice-two (alice (Alice Martin))');
    await userEvent.click(inDialog().getByRole('button', { name: 'Delete the workspace' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(rows()).toHaveLength(4);
  });

  it('lists remote machines, with no delete', async () => {
    await show();
    await click(/^Remote machines/);

    expect(rows()).toEqual(['alice-lab', 'orphan-remote']);
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it('deletes a volume only once its name is typed', async () => {
    await show();
    await click(/^Retained volumes/);

    expect(rows()).toEqual(['home-alice', 'home-orphan']);
    await click('Delete home-alice (waas-alice)');
    const confirm = inDialog().getByRole('button', { name: 'Delete the files' });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveTextContent('belongs to alice (Alice Martin)');
    await userEvent.type(inDialog().getByRole('textbox'), 'home-alice');
    await userEvent.click(confirm);

    expect(apiMock.api.delete).toHaveBeenCalledWith('/api/v1/admin/volumes/waas-alice/home-alice');
  });

  it('shows why a volume delete failed, dialog still open', async () => {
    apiMock.api.delete.mockRejectedValueOnce(new Error('volume in use'));
    await show();
    await click(/^Retained volumes/);
    await click('Delete home-alice (waas-alice)');
    await userEvent.type(inDialog().getByRole('textbox'), 'home-alice');
    await userEvent.click(inDialog().getByRole('button', { name: 'Delete the files' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('volume in use');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
