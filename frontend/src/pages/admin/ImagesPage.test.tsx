// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import en from '@/i18n/locales/en.json';
import { useToastStore } from '@/stores/toastStore';
import { ImagesPage } from './ImagesPage';

const apiMock = createApiMock({
  '/api/v1/admin/images': [
    {
      name: 'ubuntu',
      displayName: 'Ubuntu Desktop',
      image: 'registry.example/ubuntu:24.04',
      protocols: ['vnc', 'rdp'],
      allowedGroups: ['devs'],
      enabled: true,
    },
    {
      name: 'windows',
      displayName: 'Windows 11',
      image: 'registry.example/win:11',
      protocols: ['rdp'],
      enabled: false,
    },
    {
      name: 'xorhub-registry',
      displayName: 'XorHub images',
      registry: 'ghcr.io/xorhub/waas-workspace-images',
      protocols: ['kasmvnc'],
      enabled: true,
      catalog: { source: 'Fetched', lastSyncTime: '2026-07-01T10:00:00Z' },
      catalogSource: { from: { url: 'https://example.com/catalog.yaml' } },
      discovered: [{ image: 'ghcr.io/xorhub/waas-workspace-images/firefox:1@sha256:def' }],
    },
    {
      name: 'broken-registry',
      displayName: 'Broken registry',
      registry: 'docker.io/broken',
      protocols: ['vnc'],
      enabled: true,
      catalog: { lastSyncError: 'fetching catalog: HTTP 500' },
    },
  ],
  '/api/v1/meta/protocols': [{ name: 'kasmvnc', experimental: true }],
});
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

beforeEach(() => {
  apiMock.api.post.mockClear();
  apiMock.api.put.mockClear();
  apiMock.api.delete.mockClear();
});
afterEach(() => useToastStore.getState().dismiss());

const renderPage = () => {
  signIn({ username: 'root', role: 'admin' });
  renderWithProviders(<ImagesPage />);
};

const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;
const label = (text: string, name: string) => text.replace('{{name}}', name);

describe('images list', () => {
  it('shows reference, protocols, access, the flask legend and the GitOps note', async () => {
    renderPage();
    const ubuntu = await rowOf('Ubuntu Desktop');
    expect(ubuntu).toHaveTextContent('registry.example/ubuntu:24.04');
    expect(ubuntu).toHaveTextContent('devs');
    expect(ubuntu).toHaveTextContent(en.admin.imagesPage.singleImage);
    expect(await rowOf('Windows 11')).toHaveTextContent(en.governance.everyone);
    expect(await rowOf('XorHub images')).toHaveTextContent('ghcr.io/xorhub/waas-workspace-images');
    expect(await screen.findByText(en.admin.templatesPage.experimentalLegend)).toBeInTheDocument();
    expect(screen.getByText(en.governance.gitopsNote)).toBeInTheDocument();
  });

  it('searches by name or reference', async () => {
    renderPage();
    await rowOf('Ubuntu Desktop');
    const search = screen.getByRole('searchbox', { name: en.admin.imagesPage.search });
    await userEvent.type(search, 'win:11');
    expect(screen.getByText('Windows 11')).toBeInTheDocument();
    expect(screen.queryByText('Ubuntu Desktop')).not.toBeInTheDocument();
    await userEvent.type(search, 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent(en.admin.imagesPage.noMatch);
  });
});

describe('enable switch', () => {
  const switchOf = (name: string) =>
    screen.findByRole('switch', { name: label(en.admin.imagesPage.enabledSwitch, name) });

  it.each([
    ['Ubuntu Desktop', true, '/api/v1/admin/images/ubuntu/disable'],
    ['Windows 11', false, '/api/v1/admin/images/windows/enable'],
  ])('reflects the server state of %s and flips it', async (name, on, path) => {
    renderPage();
    const toggle = await switchOf(name);
    expect((toggle as HTMLInputElement).checked).toBe(on);
    await userEvent.click(toggle);
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledWith(path));
    // Said once the server did it, by the name the admin reads.
    await waitFor(() =>
      expect(useToastStore.getState().toast).toMatchObject({
        message: `${name} is ${on ? 'disabled' : 'enabled'}`,
        tone: 'success',
      }),
    );
  });

  it('is inert but keeps focus while pending, and a failure is shown', async () => {
    let fail!: (e: Error) => void;
    apiMock.api.post.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    renderPage();
    const toggle = await switchOf('Ubuntu Desktop');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle).toHaveFocus();
    await userEvent.click(toggle);
    expect(apiMock.api.post).toHaveBeenCalledTimes(1);
    expect(toggle).toBeChecked();
    fail(new Error('forbidden'));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'false'));
    expect(toggle).toBeChecked();
    expect(useToastStore.getState().toast?.message).toBe('forbidden');
  });

  it('stays pending until the list is refetched', async () => {
    renderPage();
    const toggle = await switchOf('Ubuntu Desktop');
    let refetched!: (v: { data: unknown[] }) => void;
    apiMock.api.get.mockImplementationOnce(() => new Promise((resolve) => (refetched = resolve)));
    await userEvent.click(toggle);
    await waitFor(() => expect(refetched).toBeDefined());
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    refetched({
      data: [{ name: 'ubuntu', displayName: 'Ubuntu Desktop', image: 'x', enabled: false }],
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'false'));
    expect(toggle).not.toBeChecked();
  });
});

describe('catalog sync', () => {
  const syncName = (name: string) => label(en.admin.imagesPage.sync, name);

  it('offers Sync only on catalog-backed images, and calls the endpoint', async () => {
    renderPage();
    const plain = await rowOf('Ubuntu Desktop');
    expect(
      within(plain).queryByRole('button', { name: syncName('Ubuntu Desktop') }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: syncName('XorHub images') }));
    await waitFor(() =>
      expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/admin/images/xorhub-registry/sync'),
    );
  });

  it('shows the last sync time, entry count and sync error', async () => {
    renderPage();
    const synced = await rowOf('XorHub images');
    // formatDateTime uses toLocaleString: assert via the same helper.
    expect(synced).toHaveTextContent(new Date('2026-07-01T10:00:00Z').toLocaleString());
    expect(synced).toHaveTextContent('1 entry');
    const broken = await rowOf('Broken registry');
    expect(broken).toHaveTextContent(en.governance.syncNever);
    expect(within(broken).getByText(/fetching catalog: HTTP 500/)).toBeInTheDocument();
  });

  it('shows why a forced sync failed', async () => {
    apiMock.api.post.mockRejectedValueOnce(new Error('catalog sync failed: no route to host'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: syncName('XorHub images') }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no route to host');
  });
});

describe('the way to the editor', () => {
  it('links to the page of a new image, and to the one of each image', async () => {
    renderPage();
    expect(
      await screen.findByRole('link', { name: label(en.admin.imagesPage.edit, 'XorHub images') }),
    ).toHaveAttribute('href', '/admin/images/xorhub-registry');
    expect(screen.getByRole('link', { name: en.governance.newImage })).toHaveAttribute(
      'href',
      '/admin/images/new',
    );
  });
});

describe('catalog delete', () => {
  const openDelete = async () => {
    renderPage();
    await userEvent.click(
      await screen.findByRole('button', {
        name: label(en.admin.imagesPage.delete, 'Ubuntu Desktop'),
      }),
    );
    return screen.getByRole('dialog');
  };

  it('says what goes with it, then deletes through the right endpoint', async () => {
    const dialog = await openDelete();
    expect(dialog).toHaveTextContent(en.governance.deleteImageConfirm);
    expect(apiMock.api.delete).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: en.app.delete }));
    await waitFor(() =>
      expect(apiMock.api.delete).toHaveBeenCalledWith('/api/v1/admin/images/ubuntu'),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the dialog open and shows the error when the delete fails', async () => {
    apiMock.api.delete.mockRejectedValueOnce(new Error('forbidden'));
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole('button', { name: en.app.delete }));
    await waitFor(() => expect(useToastStore.getState().toast?.message).toBe('forbidden'));
    expect(dialog).toBeInTheDocument();
  });

  it('does nothing when cancelled', async () => {
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole('button', { name: en.app.cancel }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.api.delete).not.toHaveBeenCalled();
  });
});
