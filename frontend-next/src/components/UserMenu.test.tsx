// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { UserMenu } from './UserMenu';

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
