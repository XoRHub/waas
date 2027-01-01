// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { formatDateTime } from '@/lib/datetime';
import { displayMemory, parseMemory, showQuantity } from '@/lib/quantity';
import { useToastStore } from '@/stores/toastStore';
import type { RetainedVolume } from '@/types';
import { VolumesSection } from './VolumesSection';

const volumes: RetainedVolume[] = [
  {
    name: 'home-desk',
    namespace: 'waas-alice',
    size: '10Gi',
    ownerId: 'u1',
    originWorkspace: 'desk',
    retainedAt: new Date(Date.now() - 23.5 * 86_400_000).toISOString(),
  },
  { name: 'home-old', namespace: 'waas-alice', size: '5Gi', ownerId: 'u1' },
];

const quota = {
  policy: 'team',
  used: { storage: '52Gi' },
  retainedStorage: '15Gi',
  limits: { storage: '100Gi' },
};
const apiMock = createApiMock({ '/api/v1/volumes': volumes, '/api/v1/me/quota': quota });
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

afterEach(() => {
  apiMock.api.delete.mockReset();
  apiMock.api.delete.mockResolvedValue({ data: {} });
  apiMock.route('/api/v1/volumes', volumes);
  apiMock.route('/api/v1/me/quota', quota);
});

const onReuse = vi.fn();
const open = () => {
  signIn({ username: 'alice' });
  renderWithProviders(<VolumesSection onReuse={onReuse} />);
};
const cardOf = async (name: string) => within((await screen.findByText(name)).closest('.panel')!);
const askDelete = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `Delete ${name} (waas-alice)` }));
  return within(screen.getByRole('dialog'));
};

describe('retained volumes section', () => {
  it('shows each volume with its origin, size, date and place', async () => {
    open();

    const desk = await cardOf('home-desk');
    expect(desk.getByRole('heading', { name: 'desk' })).toBeInTheDocument();
    expect(desk.getByText(/10 Gi/)).toHaveTextContent(formatDateTime(volumes[0].retainedAt));
    expect(desk.getByText('Retained 23 days ago')).toBeInTheDocument();
    expect(desk.getByText('waas-alice')).toBeInTheDocument();
    // Neither origin nor date recorded.
    const old = await cardOf('home-old');
    expect(old.getByRole('heading', { name: 'Unknown origin' })).toBeInTheDocument();
    expect(old.queryByText(/^Retained/)).not.toBeInTheDocument();
  });

  it('hands the volume to reuse to the page', async () => {
    open();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reuse home-desk (waas-alice)' }),
    );
    expect(onReuse).toHaveBeenCalledExactlyOnceWith(volumes[0]);
  });

  it('deletes nothing while the confirmation is declined', async () => {
    open();

    const dialog = await askDelete('home-desk');
    // The question names the volume about to go.
    expect(dialog.getByText(/home-desk \(10 Gi\) in waas-alice is erased/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });

  it('deletes the confirmed volume, and that one only', async () => {
    open();

    const dialog = await askDelete('home-old');
    await userEvent.type(dialog.getByRole('textbox'), 'home-old');
    await userEvent.click(dialog.getByRole('button', { name: 'Delete the files' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiMock.api.delete.mock.calls).toEqual([['/api/v1/volumes/waas-alice/home-old']]);
    // What it gives back, as the card showed its size.
    expect(useToastStore.getState().toast).toMatchObject({
      message: en.toast.volumeFreed.replace(
        '{{size}}',
        showQuantity('5Gi', parseMemory, displayMemory),
      ),
      tone: 'success',
    });
  });

  it('asks for the exact name, again for each volume', async () => {
    open();

    let dialog = await askDelete('home-old');
    const confirmButton = () => dialog.getByRole('button', { name: 'Delete the files' });
    expect(confirmButton()).toBeDisabled();
    await userEvent.type(dialog.getByRole('textbox'), 'home-ol{Enter}');
    expect(confirmButton()).toBeDisabled();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    await userEvent.type(dialog.getByRole('textbox'), 'd');
    expect(confirmButton()).toBeEnabled();

    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    dialog = await askDelete('home-desk');
    expect(dialog.getByRole('textbox')).toHaveValue('');
    expect(confirmButton()).toBeDisabled();
  });

  it('tells same-named volumes apart by their namespace', async () => {
    apiMock.route('/api/v1/volumes', [volumes[0], { ...volumes[0], namespace: 'waas-team' }]);
    open();

    expect(
      await screen.findByRole('button', { name: 'Reuse home-desk (waas-team)' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete home-desk (waas-team)' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('in waas-team is erased');
  });

  it('leaves the next dialog open when an earlier deletion ends', async () => {
    let finish = () => {};
    apiMock.api.delete.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({ data: {} }))),
    );
    open();

    const first = await askDelete('home-old');
    await userEvent.type(first.getByRole('textbox'), 'home-old');
    await userEvent.click(first.getByRole('button', { name: 'Delete the files' }));
    await userEvent.click(first.getByRole('button', { name: 'Cancel' }));
    const next = await askDelete('home-desk');
    await userEvent.type(next.getByRole('textbox'), 'home-desk');
    finish();

    await waitFor(() =>
      expect(next.getByRole('button', { name: 'Delete the files' })).toBeEnabled(),
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('home-desk');
  });

  it('stays open when the deletion fails', async () => {
    apiMock.api.delete.mockRejectedValue(new Error('volume is in use'));
    open();

    const dialog = await askDelete('home-old');
    await userEvent.type(dialog.getByRole('textbox'), 'home-old');
    await userEvent.click(dialog.getByRole('button', { name: 'Delete the files' }));
    await waitFor(() => expect(useToastStore.getState().toast?.message).toBe('volume is in use'));
    expect(dialog.getByRole('button', { name: 'Delete the files' })).toBeEnabled();
  });

  it.each([
    [
      'a limit',
      quota,
      ['52 Gi used of 100 Gi', 'Your workspaces: 37 Gi', 'Retained volumes: 15 Gi', 'Free: 48 Gi'],
    ],
    [
      'a limit already passed',
      { ...quota, limits: { storage: '40Gi' } },
      ['52 Gi used of 40 Gi', 'Free: 0 Gi'],
    ],
    [
      'no limit',
      { ...quota, limits: undefined },
      ['52 Gi used, no limit', 'Your workspaces: 37 Gi'],
    ],
    ['a unit it cannot split', { ...quota, used: { storage: '52Ei' } }, ['52Ei used of 100 Gi']],
  ])('says what fills the storage: %s', async (_case, data, texts) => {
    apiMock.route('/api/v1/me/quota', data);
    open();
    for (const text of texts) expect(await screen.findByText(text)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('NaN');
  });

  it('shows no storage figures without a policy', async () => {
    apiMock.route('/api/v1/me/quota', { policy: '' });
    open();
    await cardOf('home-desk');
    expect(screen.queryByText(/used/)).not.toBeInTheDocument();
  });

  it('says so when there is no volume', async () => {
    apiMock.route('/api/v1/volumes', []);
    open();

    expect(await screen.findByText(en.volumes.empty)).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
