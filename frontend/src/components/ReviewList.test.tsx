// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { ReviewList } from './ReviewList';

it('groups what is about to be created by step, each with the way back to it', async () => {
  const toDesktop = vi.fn();
  renderWithProviders(
    <ReviewList
      groups={[
        { title: 'Desktop', onEdit: toDesktop, rows: [['Name', 'box']] },
        // A step that is not offered: nothing to change there.
        { title: 'Size', rows: [['Size', '2 vCPU, 4 GB']] },
        // A step that says nothing is left out.
        { title: 'Options', onEdit: () => {}, rows: [] },
      ]}
    />,
  );
  expect(screen.getAllByRole('region').map((group) => group.getAttribute('aria-label'))).toEqual([
    'Desktop',
    'Size',
  ]);
  const desktop = within(screen.getByRole('region', { name: 'Desktop' }));
  expect(desktop.getByRole('heading', { level: 3, name: 'Desktop' })).toBeInTheDocument();
  expect(desktop.getByText('Name')).toBeInTheDocument();
  expect(desktop.getByText('box')).toBeInTheDocument();

  // Named after its step: several "Edit" on a page tell nothing apart.
  const edit = screen.getByRole('button', { name: 'Edit Desktop' });
  expect(edit).toHaveTextContent(/^Edit$/);
  // Inside a form, it must not submit it.
  expect(edit).toHaveAttribute('type', 'button');
  await userEvent.click(edit);
  expect(toDesktop).toHaveBeenCalledTimes(1);

  expect(within(screen.getByRole('region', { name: 'Size' })).queryByRole('button')).toBeNull();
});
