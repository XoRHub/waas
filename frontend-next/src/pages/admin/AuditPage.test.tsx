// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { leftTo, renderPage } from '@/test/page';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { AuditPage } from './AuditPage';

const entry = (action: string) => [
  { id: action, occurredAt: '2026-07-10T08:00:00Z', action, resourceType: 'user' },
];
const apiMock = createApiMock({
  '/api/v1/users?page_size=200': [{ id: 'u-bob', username: 'bob', displayName: 'Bob Martin' }],
  '/api/v1/audit-logs?page=1&page_size=25&action=workspace.': [
    {
      id: '1',
      occurredAt: '2026-07-10T08:00:00Z',
      actorId: 'u-bob',
      action: 'workspace.paused',
      resourceType: 'workspace',
      resourceId: 'uid-1',
      detail: 'name=dev-1',
      clientIp: '10.0.0.1',
    },
  ],
  '/api/v1/audit-logs?page=1&page_size=25&actorId=u-alice': entry('user.login'),
  '/api/v1/audit-logs?page=1&page_size=25': entry('user.created'),
  '/api/v1/audit-logs?page=1&page_size=25&action=user.': [
    {
      id: '2',
      occurredAt: '2026-07-10T08:00:00Z',
      actorUsername: 'idle-sweeper',
      action: 'user.login_failed',
      resourceType: 'user',
      resourceId: 'u-bob',
      clientIp: '10.0.0.1',
    },
  ],
  '/api/v1/users/u-alice': { id: 'u-alice', username: 'alice' },
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

it.each([en.admin.auditPage.removeAccount, en.admin.auditPage.clearFilters])(
  'opens on the account the address names, until removed: %s',
  async (label) => {
    renderPage('/admin/audit', <AuditPage />, '/admin/audit?actorId=u-alice');

    expect(await screen.findByText('user.login')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Account: alice/ })).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: new RegExp(label.replace(/[()]/g, '\\$&')) }),
    );

    expect(await screen.findByText('user.created')).toBeInTheDocument();
    await leftTo('/admin/audit');
    expect(screen.queryByRole('button', { name: /Account:/ })).toBeNull();
  },
);

it('names who and on what, keeping the raw ids, and filters from the address', async () => {
  renderPage('/admin/audit', <AuditPage />, '/admin/audit?action=workspace.');

  expect(await screen.findByText('Workspace paused', { selector: 'span' })).toBeInTheDocument();
  expect(await screen.findByRole('cell', { name: /Bob Martin/ })).toHaveAttribute('title', 'u-bob');
  // The server sends no sign-in name with an authenticated action.
  expect(screen.getByRole('cell', { name: /^Bob Martin ?bob$/ })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: /^dev-1/ })).toHaveAttribute('title', 'uid-1');
  expect(screen.getByRole('combobox')).toHaveValue('workspace.');
  expect(screen.getByText('1 action, page 1 of 1')).toBeInTheDocument();
});

it('marks a typed name as unverified, and shows the username of an account', async () => {
  renderPage('/admin/audit', <AuditPage />, '/admin/audit?action=user.');

  expect(
    await screen.findByRole('cell', {
      name: new RegExp(`^idle-sweeper ?${en.admin.auditPage.typedName}$`),
    }),
  ).toBeInTheDocument();
  expect(await screen.findByRole('cell', { name: /^Bob Martin.*· bob/ })).toBeInTheDocument();
});

it('reports a date of the address that it cannot apply', async () => {
  renderPage('/admin/audit', <AuditPage />, '/admin/audit?from=2026-02-30');

  expect(await screen.findByRole('alert')).toHaveTextContent(en.admin.auditPage.invalidDate);
});

// Last: it replaces the answers of the mock.
it('is not empty past the last page, and marks the previous answer as such', async () => {
  const get = apiMock.api.get.getMockImplementation()!;
  apiMock.api.get.mockImplementation((path) => {
    if (path.includes('page=9')) return Promise.resolve({ data: [], meta: { total: 30 } });
    if (path.includes('action=branding.')) return new Promise(() => {});
    return get(path);
  });
  renderPage('/admin/audit', <AuditPage />, '/admin/audit?page=9');

  const count = await screen.findByText('30 actions, page 9 of 2');
  expect(screen.queryByText(en.admin.auditPage.empty)).toBeNull();
  const results = count.closest('[aria-busy]')!;
  expect(results).toHaveAttribute('aria-busy', 'false');

  await userEvent.selectOptions(screen.getByRole('combobox'), 'branding.');
  expect(results).toHaveAttribute('aria-busy', 'true');
});
