// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { DEFAULT_BRANDING, storeBranding } from '@/lib/branding';
import { useAuthStore } from '@/stores/authStore';
import type { Branding } from '@/types';
import { FormFooter } from './FormPage';
import { PageFrame } from './PageFrame';
import { PortalHeader } from './PortalHeader';

const apiMock = createApiMock();
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

const link = (label: string, visibility: string, position = 'center', url = '') => ({
  label,
  url,
  visibility,
  position,
});
// More than the server sends a visitor: the page filters as well.
const BRANDING: Branding = {
  ...DEFAULT_BRANDING,
  announcement: { text: 'Maintenance on Friday', level: 'warning', visibility: 'everywhere' },
  footerLinks: [
    link('Legal notice', 'everywhere', 'center', 'https://example.lan/legal'),
    link('Support: 555 0100', 'everywhere', 'right'),
    link('Request access', 'before-sign-in', 'right', 'https://example.lan/access'),
    link('Wiki', 'after-sign-in', 'right', 'https://wiki.example.lan'),
    link('Trap', 'everywhere', 'right', 'javascript:alert(1)'),
  ],
};

function serve(branding: Branding) {
  apiMock.route('/api/v1/branding/public', branding);
  apiMock.route('/api/v1/branding', branding);
}
const footer = () => within(screen.getByRole('contentinfo'));

beforeEach(() => {
  localStorage.clear();
  serve(DEFAULT_BRANDING);
});

it('shows the mark alone and no announcement without an appearance', async () => {
  renderWithProviders(<PageFrame />);
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding/public'));
  expect(screen.getByRole('contentinfo')).toHaveTextContent(/^WaaS by XoRHub$/);
  // The live region is there, empty, for a later announcement to be read out.
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(screen.queryByRole('link')).toBeNull();
});

it('shows a visitor the announcement and their links, next to the mark', async () => {
  serve(BRANDING);
  renderWithProviders(<PageFrame />);

  const legal = await footer().findByRole('link', { name: 'Legal notice (opens in a new tab)' });
  expect(legal).toHaveAttribute('href', 'https://example.lan/legal');
  expect(legal).toHaveAttribute('target', '_blank');
  expect(legal).toHaveAttribute('rel', 'noopener noreferrer');
  expect(footer().getByRole('link', { name: /Request access/ })).toBeInTheDocument();
  expect(footer().queryByText(/Wiki/)).toBeNull();
  // Without an address, or with one that is not http(s): the label alone.
  expect(footer().getByText('Support: 555 0100')).toBeInTheDocument();
  expect(footer().getByText('Trap')).toBeInTheDocument();
  expect(footer().getAllByRole('link')).toHaveLength(2);
  expect(screen.getByRole('contentinfo')).toHaveTextContent(/^WaaS by XoRHub/);

  expect(screen.getByRole('status')).toHaveTextContent('Maintenance on Friday');
  expect(screen.getByText('Maintenance on Friday')).toHaveClass('bg-wait-bg');
  // The centre links come before those of the right.
  expect(legal.parentElement).toHaveClass('sm:col-start-2');
  expect(footer().getByText('Trap').parentElement).toHaveClass('sm:col-start-3');
});

it('shows a signed-in user their links, not those of the sign-in page', async () => {
  serve({
    ...BRANDING,
    announcement: { text: 'Welcome back', level: 'info', visibility: 'after-sign-in' },
  });
  signIn({ username: 'alice' });
  renderWithProviders(<PageFrame />);

  expect(await footer().findByRole('link', { name: /Wiki/ })).toBeInTheDocument();
  expect(footer().queryByText(/Request access/)).toBeNull();
  expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding');
  expect(screen.getByText('Welcome back')).toHaveClass('bg-tint', 'text-on-tint');
});

it('hides an announcement that is for the other side of the sign-in', async () => {
  serve({
    ...BRANDING,
    announcement: { text: 'Sign in with your badge', level: 'info', visibility: 'before-sign-in' },
  });
  signIn({ username: 'alice' });
  renderWithProviders(<PageFrame />);
  await footer().findByRole('link', { name: /Wiki/ });
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('keeps the page and the mark when the appearance cannot be read', async () => {
  storeBranding({ ...BRANDING, productName: 'Bureau ACME' });
  apiMock.api.get.mockRejectedValueOnce(new Error('down'));
  renderWithProviders(<PageFrame />);
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding/public'));
  expect(screen.getByRole('contentinfo')).toHaveTextContent(/^WaaS by XoRHub$/);
  // The local copy never holds the announcement or the links.
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('never shows again what a session read before the appearance changed', async () => {
  const wiki = link('Wiki', 'after-sign-in', 'right', 'https://wiki.example.lan');
  serve({ ...DEFAULT_BRANDING, footerLinks: [wiki] });
  signIn({ username: 'alice' });
  renderWithProviders(<PageFrame />);
  await footer().findByRole('link', { name: /Wiki/ });

  // The admin replaces the link while this tab is open, then the user
  // signs out and in again.
  serve({ ...DEFAULT_BRANDING, footerLinks: [{ ...wiki, label: 'Handbook' }] });
  act(() => useAuthStore.getState().clearLocal('no-session'));
  await waitFor(() => expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding/public'));
  await waitFor(() => expect(footer().queryByText(/Wiki/)).toBeNull());

  apiMock.api.get.mockClear();
  act(() => signIn({ username: 'alice' }));
  expect(footer().queryByText(/Wiki/)).toBeNull();
  expect(await footer().findByRole('link', { name: /Handbook/ })).toBeInTheDocument();
  expect(footer().queryByText(/Wiki/)).toBeNull();
  expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/branding');
});

it('makes room for the header, the footer and the buttons of a form, at the height they have', () => {
  const observed = new Map<Element, () => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private resized: () => void) {}
      observe = (element: Element) => observed.set(element, this.resized);
      disconnect() {}
    },
  );
  let height = 45;
  const rect = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(() => ({ height }) as DOMRect);
  const { unmount } = renderWithProviders(
    <>
      <PortalHeader remoteEnabled onSelect={() => {}} />
      <FormFooter>Save</FormFooter>
      <PageFrame />
    </>,
  );
  const room = () =>
    ['--header-height', '--footer-height', '--form-footer-height'].map((name) =>
      document.documentElement.style.getPropertyValue(name),
    );
  expect(room()).toEqual(['45px', '45px', '45px']);

  // Its links wrap on a second line.
  height = 72.5;
  observed.get(screen.getByRole('contentinfo'))!();
  expect(room()).toEqual(['45px', '72.5px', '45px']);

  // A session has none of them.
  unmount();
  expect(room()).toEqual(['', '', '']);
  rect.mockRestore();
  vi.unstubAllGlobals();
});
