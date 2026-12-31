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
  '/api/v1/audit-logs?page=1&page_size=25&actorId=u-alice': entry('user.login'),
  '/api/v1/audit-logs?page=1&page_size=25': entry('user.created'),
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
