// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { UserMenu } from './UserMenu';

const apiMock = createApiMock({ '/api/v1/me/quota': { policy: '' } });
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

it('links to the documentation and the issues in a new tab, above Sign out', async () => {
  signIn({ username: 'alice' });
  renderWithProviders(<UserMenu />);
  await userEvent.click(screen.getByRole('button'));

  const docs = screen.getByRole('menuitem', { name: 'Documentation (opens in a new tab)' });
  const issues = screen.getByRole('menuitem', { name: 'Report an issue (opens in a new tab)' });
  const signOut = screen.getByRole('menuitem', { name: 'Sign out' });
  expect(screen.getAllByRole('menuitem').slice(-3)).toEqual([docs, issues, signOut]);
  expect(docs).toHaveAttribute('href', 'https://xorhub.github.io/website/');
  expect(issues).toHaveAttribute('href', 'https://github.com/XoRHub/waas/issues');
  for (const link of [docs, issues]) {
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  }

  docs.addEventListener('click', (event) => event.preventDefault()); // jsdom cannot navigate
  await userEvent.click(docs);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('leaves the administration to the tab of the header', async () => {
  signIn({ username: 'root', role: 'admin' });
  renderWithProviders(<UserMenu />);
  await userEvent.click(screen.getByRole('button'));
  expect(screen.queryByRole('menuitem', { name: 'Administration' })).toBeNull();
});

it('shows the policy with the user, not as an entry, and nothing without one', async () => {
  signIn({ username: 'alice' });
  renderWithProviders(<UserMenu />);
  await userEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('menu')).not.toHaveTextContent('Policy');
  cleanup();

  apiMock.route('/api/v1/me/quota', { policy: 'team' });
  signIn({ username: 'alice' });
  renderWithProviders(<UserMenu />);
  await userEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('team')).toBeInTheDocument();
  expect(screen.getByRole('menu')).toHaveTextContent('Policy: team');
  expect(screen.queryByRole('menuitem', { name: /team/ })).toBeNull();
});
