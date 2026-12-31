// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { AuditPage } from './AuditPage';

const apiMock = createApiMock({
  '/api/v1/audit-logs?page=1&page_size=25&actor=alice': [
    { id: 'a1', occurredAt: '2026-07-10T08:00:00Z', action: 'user.login', resourceType: 'user' },
  ],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

it('opens on the actor the address names, as the page of an account asks', async () => {
  renderWithProviders(<AuditPage />, '/admin/audit?actor=alice');

  expect(await screen.findByText('user.login')).toBeInTheDocument();
  expect(screen.getByPlaceholderText(en.admin.auditPage.filterActor)).toHaveValue('alice');
});
