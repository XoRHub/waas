// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { PoliciesPage } from './PoliciesPage';

const POLICIES = '/api/v1/admin/policies';
const pp = en.admin.policiesPage;

// As the server lists them: by name, each key it leaves out absent.
const standard = {
  name: 'standard',
  priority: 0,
  limits: { maxWorkspaces: 2, maxRunningWorkspaces: 1, aggregate: { storage: '50Gi' } },
  fileTransfer: { upload: true, download: false },
  audio: { playback: true, microphone: false },
};
const devs = {
  name: 'devs',
  priority: 200,
  subjects: [
    { kind: 'Group', name: 'dev' },
    { kind: 'User', name: 'alice' },
  ],
  limits: { maxWorkspaces: 8 },
  clipboard: { copyFromWorkspace: true, pasteToWorkspace: true },
  fileTransfer: { upload: true, download: true },
  audio: { playback: true, microphone: true },
  remoteWorkspaces: true,
};
const contractors = {
  name: 'contractors',
  priority: 100,
  subjects: [{ kind: 'Group', name: 'ext' }],
  limits: { maxWorkspaces: 1 },
  lifecycle: { maxLifetime: '720h0m0s' },
  clipboard: { copyFromWorkspace: false },
};
// Nothing but whom it is for: every right as an absent key means it.
const bare = { name: 'bare', priority: 100, subjects: [{ kind: 'Group', name: 'x' }], limits: {} };

const apiMock = createApiMock({
  '/api/v1/admin/usage': [
    {
      userId: 'u1',
      username: 'alice',
      groups: ['dev'],
      policy: 'devs',
      workspaces: 2,
      used: { cpu: '2', memory: '4Gi', storage: '10Gi' },
    },
  ],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  apiMock.api.delete.mockClear();
  apiMock.route(POLICIES, [bare, contractors, devs, standard]);
  signIn({ username: 'root', role: 'admin' });
});

const rows = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const rightsOf = (name: string) =>
  within(screen.getByRole('list', { name: pp.rightsOf.replace('{{name}}', name) }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);
const granted = (...rights: (keyof typeof pp.rights)[]) =>
  (Object.keys(pp.rights) as (keyof typeof pp.rights)[]).map(
    (right) => `${rights.includes(right) ? en.app.granted : en.app.refused} ${pp.rights[right]}`,
  );

describe('the list of policies', () => {
  it('ranks them as the server resolves them: priority, then name', async () => {
    renderWithProviders(<PoliciesPage />);
    await screen.findByRole('heading', { level: 2, name: 'devs' });
    expect(rows().slice(0, 4)).toEqual(['devs', 'bare', 'contractors', 'standard']);
  });

  it('says whom each is for, its priority and its limits', async () => {
    renderWithProviders(<PoliciesPage />);
    expect(await screen.findByText('Group dev, alice, priority 200')).toBeInTheDocument();
    expect(screen.getByText('Everyone, priority 0')).toBeInTheDocument();
    expect(
      screen.getByText('2 workspaces per person, 1 running at once, 50 Gi of storage'),
    ).toBeInTheDocument();
    expect(screen.getByText('1 workspace per person, deleted after 30 days')).toBeInTheDocument();
    expect(screen.getByText(pp.workspacesUnlimited)).toBeInTheDocument();
  });

  it('shows each right as the server reads it, a key left out included', async () => {
    renderWithProviders(<PoliciesPage />);
    await screen.findByRole('heading', { level: 2, name: 'devs' });
    // Left out: the clipboard is granted, the rest refused.
    expect(rightsOf('bare')).toEqual(granted('copy', 'paste'));
    expect(rightsOf('contractors')).toEqual(granted('paste'));
    expect(rightsOf('standard')).toEqual(granted('copy', 'paste', 'upload', 'sound'));
    expect(rightsOf('devs')).toEqual(
      granted('copy', 'paste', 'upload', 'download', 'sound', 'microphone', 'remote'),
    );
  });

  it('names the policy that covers everyone when it comes last', async () => {
    renderWithProviders(<PoliciesPage />);
    expect(
      await screen.findByText(pp.fallback.replace('{{name}}', 'standard')),
    ).toBeInTheDocument();
  });

  it('ranks one for everyone by its name at equal priority', async () => {
    apiMock.route(POLICIES, [{ ...standard, priority: 100 }, devs, contractors, bare]);
    renderWithProviders(<PoliciesPage />);
    // Ranked devs, bare, contractors, standard: nothing after it.
    expect(
      await screen.findByText(pp.fallback.replace('{{name}}', 'standard')),
    ).toBeInTheDocument();
    expect(rows().slice(0, 4)).toEqual(['devs', 'bare', 'contractors', 'standard']);
  });

  it('says so when one for everyone hides others, and when there is none', async () => {
    apiMock.route(POLICIES, [bare, contractors, { ...standard, priority: 150 }]);
    const { unmount } = renderWithProviders(<PoliciesPage />);
    expect(
      await screen.findByText(
        pp.fallbackHides.replace('{{name}}', 'standard').replace('{{names}}', 'bare, contractors'),
      ),
    ).toBeInTheDocument();
    unmount();

    apiMock.route(POLICIES, [bare, contractors]);
    renderWithProviders(<PoliciesPage />);
    expect(await screen.findByText(pp.noFallback)).toBeInTheDocument();
  });

  it('links each policy to its page, and the button to a new one', async () => {
    renderWithProviders(<PoliciesPage />);
    expect(
      await screen.findByRole('link', { name: pp.edit.replace('{{name}}', 'devs') }),
    ).toHaveAttribute('href', '/admin/policies/devs');
    expect(screen.getByRole('link', { name: en.governance.newPolicy })).toHaveAttribute(
      'href',
      '/admin/policies/new',
    );
  });

  it('keeps the usage table and the GitOps note under the list', async () => {
    renderWithProviders(<PoliciesPage />);
    const usage = within(await screen.findByRole('table'));
    expect(await usage.findByText('alice')).toBeInTheDocument();
    expect(usage.getByText('4Gi')).toBeInTheDocument();
    expect(screen.getByText(en.governance.gitopsNote)).toBeInTheDocument();
  });
});

describe('deleting a policy', () => {
  const open = async () => {
    renderWithProviders(<PoliciesPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: pp.delete.replace('{{name}}', 'devs') }),
    );
    return within(await screen.findByRole('dialog'));
  };

  it('says what it does before deleting through the right endpoint', async () => {
    const dialog = await open();
    expect(dialog.getByText(pp.deleteWarning, { exact: false })).toBeInTheDocument();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: en.app.delete }));
    await waitFor(() => expect(apiMock.api.delete).toHaveBeenCalledWith(`${POLICIES}/devs`));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('names the later policies that have a lifetime', async () => {
    const dialog = await open();
    expect(
      dialog.getByText(pp.deleteExpiring.replace('{{names}}', 'contractors'), { exact: false }),
    ).toBeInTheDocument();
  });

  it('deletes nothing when cancelled', async () => {
    const dialog = await open();
    await userEvent.click(dialog.getByRole('button', { name: en.app.cancel }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });
});

describe('the words of the policies', () => {
  const keys = (value: object, at = ''): string[] =>
    Object.entries(value).flatMap(([key, v]) =>
      typeof v === 'object' ? keys(v as object, `${at}${key}.`) : [`${at}${key}`],
    );

  it('are the same keys in both languages', () => {
    expect(keys(fr.admin.policiesPage)).toEqual(keys(pp));
    expect(keys(fr.governance)).toEqual(keys(en.governance));
  });
});
