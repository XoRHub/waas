// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import type { RetainedVolume } from '@/types';
import { VolumesSection } from './VolumesSection';

const volumes: RetainedVolume[] = [
  {
    name: 'home-desk',
    namespace: 'waas-alice',
    size: '10Gi',
    ownerId: 'u1',
    originWorkspace: 'desk',
  },
  { name: 'home-old', namespace: 'waas-alice', size: '5Gi', ownerId: 'u1' },
];

const apiMock = createApiMock({ '/api/v1/volumes': volumes });
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  apiMock.api.delete.mockClear();
  apiMock.route('/api/v1/volumes', volumes);
});

const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;

describe('retained volumes section', () => {
  it('lists each volume with its size and the workspace it came from', async () => {
    signIn({ username: 'alice' });
    renderWithProviders(<VolumesSection />);

    const desk = await rowOf('home-desk');
    expect(within(desk).getByText('10Gi')).toBeInTheDocument();
    expect(within(desk).getByText('desk')).toBeInTheDocument();
    // No origin recorded: a dash, not an empty cell.
    expect(within(await rowOf('home-old')).getAllByRole('cell')[2]).toHaveTextContent('—');
  });

  it('deletes nothing while the confirmation is declined', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signIn({ username: 'alice' });
    renderWithProviders(<VolumesSection />);

    await userEvent.click(within(await rowOf('home-desk')).getByRole('button', { name: 'Delete' }));

    // The question names the volume about to go.
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('home-desk'));
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });

  it('deletes the confirmed volume, and that one only', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    signIn({ username: 'alice' });
    renderWithProviders(<VolumesSection />);

    await userEvent.click(within(await rowOf('home-old')).getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(apiMock.api.delete.mock.calls).toEqual([['/api/v1/volumes/waas-alice/home-old']]),
    );
  });

  it('says so when there is no volume', async () => {
    apiMock.route('/api/v1/volumes', []);
    signIn({ username: 'alice' });
    renderWithProviders(<VolumesSection />);

    expect(await screen.findByText(en.volumes.empty)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
