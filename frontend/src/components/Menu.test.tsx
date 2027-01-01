// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Menu, MenuItem } from './Menu';

it('closes on Escape and on a click outside, not on a click inside', async () => {
  const onClose = vi.fn();
  const onPick = vi.fn();
  render(
    <Menu onClose={onClose} className="w-48">
      <MenuItem onClick={onPick}>Profile</MenuItem>
    </Menu>,
  );
  await userEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));
  expect(onPick).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();

  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('presentation'));
  expect(onClose).toHaveBeenCalledTimes(2);
});
