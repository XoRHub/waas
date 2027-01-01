// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import type { AuthProviders } from '@/types';
import { useAuthStore } from '@/stores/authStore';
import { LoginPage } from './LoginPage';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));
const router = vi.hoisted(() => ({ navigate: vi.fn(), state: null as unknown }));
vi.mock('react-router', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-router')>();
  return {
    ...original,
    useNavigate: () => router.navigate,
    useLocation: () => ({ ...original.useLocation(), state: router.state }),
  };
});

const SSO = 'Sign in with Authentik';
const USE_LOCAL = 'Use a username and password';
const BACK = 'Back to signing in with Authentik';
const NO_SSO = { enabled: false };

function open(overrides: Partial<AuthProviders> = {}) {
  apiMock.route('/api/v1/auth/providers', {
    local: true,
    oidc: { enabled: true, name: 'Authentik', startUrl: '/api/v1/auth/oidc/start' },
    ...overrides,
  });
  renderWithProviders(<LoginPage />);
  return userEvent.setup();
}

afterEach(() => {
  router.state = null;
  router.navigate.mockClear();
  apiMock.api.post.mockReset();
  useAuthStore.setState({ signedOutReason: null });
});

describe('LoginPage appearance', () => {
  const BRANDING = '/api/v1/branding/public';
  const login = { layout: 'split', title: '', subtitle: '' };
  afterEach(() => apiMock.route(BRANDING, { login }));

  it('keeps its own texts and layout without one', async () => {
    apiMock.route(BRANDING, { login });
    open();
    const title = await screen.findByRole('heading', { name: 'Welcome to your new desktop' });
    expect(title.closest('.panel')?.parentElement).toHaveClass('lg:justify-start');
  });

  it('shows the texts and the layout the admin set', async () => {
    apiMock.route(BRANDING, {
      login: { layout: 'centered', title: 'ACME desktops', subtitle: 'Staff only.' },
    });
    open();
    const title = await screen.findByRole('heading', { name: 'ACME desktops' });
    expect(screen.getByText('Staff only.')).toBeInTheDocument();
    expect(title.closest('.panel')?.parentElement).not.toHaveClass('lg:justify-start');
  });

  const page = async () =>
    (await screen.findByRole('heading', { level: 1 })).closest('.panel')!.parentElement!;
  const DESKTOP = 'img[src="/images/desktop.svg"]';

  it('puts the panel on the right for a picture on the left', async () => {
    apiMock.route(BRANDING, { login: { ...login, layout: 'left' } });
    open();
    const shown = await page();
    await waitFor(() => expect(shown).toHaveClass('lg:justify-end'));
    // The drawn desktop, on wide screens, runs off the other edge.
    expect(shown.querySelector(DESKTOP)?.parentElement).toHaveClass('right-[572px]', 'lg:block');
  });

  const IMAGE = '/api/v1/branding/images/login-visual?v=0a1b';
  it.each([
    ['image', { 'login-visual': IMAGE }, `img[src="${IMAGE}"]`],
    // No image uploaded yet, or an address that is not the API's: the desktop.
    ['image', {}, DESKTOP],
    ['image', { 'login-visual': 'https://evil.example/x.png' }, DESKTOP],
    ['plain', { 'login-visual': IMAGE }, '.bg-tint.inset-0'],
    ['desktop', { 'login-visual': IMAGE }, DESKTOP],
  ])('shows the picture the admin chose: %s with %j', async (visual, images, shown) => {
    apiMock.route(BRANDING, { login: { ...login, visual }, images });
    open();
    const whole = await page();
    await waitFor(() => {
      const picture = whole.firstElementChild;
      expect(picture?.matches(shown) || picture?.querySelector(shown)).toBeTruthy();
    });
    // Beside the panel, and one at a time.
    expect(whole.children).toHaveLength(2);
  });
});

describe('LoginPage methods', () => {
  it('offers the company account first, then the local form and a way back', async () => {
    const user = open();

    const sso = await screen.findByRole('button', { name: SSO });
    expect(sso).toHaveClass('btn-primary');
    expect(screen.queryByLabelText('Username')).toBeNull();

    await user.click(screen.getByRole('button', { name: USE_LOCAL }));
    expect(screen.getByLabelText('Username')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveClass('btn-primary');
    expect(screen.queryByRole('button', { name: SSO })).toBeNull();

    await user.click(screen.getByRole('button', { name: BACK }));
    expect(screen.getByRole('button', { name: SSO })).toHaveFocus();
    expect(screen.queryByLabelText('Username')).toBeNull();
  });

  it('shows only the company account when local is disabled', async () => {
    open({ local: false });
    expect(await screen.findByRole('button', { name: SSO })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows only the local form without a company account', async () => {
    open({ oidc: NO_SSO });
    expect(await screen.findByLabelText('Username')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['', 'Sign in']);
  });

  it('renders no form while the providers request is in flight (no flash)', () => {
    apiMock.api.get.mockReturnValueOnce(new Promise(() => {}));
    open();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Username')).toBeNull();
  });

  it('shows an error state with retry when the providers request fails', async () => {
    // Never fall back to the local form: providers and login share the
    // same api-server, so a blind form would fail too — and on an
    // OIDC-only deployment its 404 would read as "wrong credentials".
    apiMock.api.get.mockRejectedValueOnce(new Error('providers down'));
    const user = open();

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.queryByLabelText('Username')).toBeNull();

    await user.click(retry);
    expect(await screen.findByRole('button', { name: SSO })).toBeInTheDocument();
  });
});

describe('LoginPage local form', () => {
  async function submit(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'secret{Enter}');
  }

  it.each([
    ['admin', '/admin'],
    ['user', '/'],
  ])('sends a signed-in %s to %s', async (role, path) => {
    const user = open({ oidc: NO_SSO });
    apiMock.api.post.mockResolvedValueOnce({ data: { user: { id: 'u1', role } } });
    await submit(user);

    expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/auth/login', {
      username: 'alice',
      password: 'secret',
    });
    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalledWith(path, { replace: true }));
    expect(useAuthStore.getState().user).toMatchObject({ role });
  });

  it('shows the password on demand and hides it again on submit', async () => {
    const user = open({ oidc: NO_SSO });
    apiMock.api.post.mockReturnValueOnce(new Promise(() => {}));
    const password = await screen.findByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeInTheDocument();

    await submit(user);
    expect(password).toHaveAttribute('type', 'password');
  });

  it('forgets the password and its error when switching method', async () => {
    const user = open();
    apiMock.api.post.mockRejectedValueOnce({ problem: { status: 401 } });
    await user.click(await screen.findByRole('button', { name: USE_LOCAL }));
    await submit(user);
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Show password' }));

    await user.click(screen.getByRole('button', { name: BACK }));
    await user.click(screen.getByRole('button', { name: USE_LOCAL }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });

  it('cannot switch method while signing in', async () => {
    const user = open();
    apiMock.api.post.mockReturnValueOnce(new Promise(() => {}));
    await user.click(await screen.findByRole('button', { name: USE_LOCAL }));
    await submit(user);
    expect(screen.getByRole('button', { name: BACK })).toBeDisabled();
  });

  it.each([
    ['bad credentials', { problem: { status: 401 } }, /Check your username and password/],
    ['a rate limit', { problem: { status: 429 } }, /not possible right now/],
    ['an unreachable server', new TypeError('Failed to fetch'), /not possible right now/],
  ])('names %s, until the user types', async (_, error, message) => {
    const user = open({ oidc: NO_SSO });
    apiMock.api.post.mockRejectedValueOnce(error);
    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await user.type(screen.getByLabelText('Password'), 'x');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('LoginPage failed SSO', () => {
  it('shows the reason next to the company account, gone with the local form', async () => {
    router.state = { ssoError: 'access_denied' };
    useAuthStore.setState({ signedOutReason: 'rejected' });
    const user = open();

    expect(await screen.findByRole('alert')).toHaveTextContent('SSO login failed: access_denied');
    // The precise reason replaces the generic notice, even once cleared.
    expect(screen.queryByText(/session has ended/)).toBeNull();
    await user.click(screen.getByRole('button', { name: USE_LOCAL }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/session has ended/)).toBeNull();
  });

  it('clears when typing in a local-only form', async () => {
    router.state = { ssoError: 'access_denied' };
    const user = open({ oidc: NO_SSO });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Username'), 'a');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// Landing on the login page after your own password change is the
// expected outcome of a deliberate action, not a failure: the generic
// "session ended" reads like something went wrong (audit 3, F9).
describe('LoginPage signed-out notice', () => {
  it.each([
    ['password-changed', 'Your password has been changed. Sign in again with your new password.'],
    ['rights-changed', 'Your own account changed, which ended your session. Sign in again.'],
    ['rejected', 'Your session has ended. Please sign in again.'],
  ] as const)('%s', async (signedOutReason, notice) => {
    useAuthStore.setState({ user: null, ready: true, signedOutReason });
    open();
    expect(await screen.findByText(notice)).toBeInTheDocument();
    if (signedOutReason === 'password-changed') {
      expect(screen.queryByText(/session has ended/)).toBeNull();
    }
  });

  it('opens the local form after a password change, the company account one click away', async () => {
    useAuthStore.setState({ signedOutReason: 'password-changed' });
    const user = open();

    expect(await screen.findByLabelText('Password')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: BACK }));
    expect(screen.getByRole('button', { name: SSO })).toHaveFocus();
  });

  it('lets a failed SSO reason win over a password change', async () => {
    router.state = { ssoError: 'access_denied' };
    useAuthStore.setState({ signedOutReason: 'password-changed' });
    open();

    expect(await screen.findByRole('button', { name: SSO })).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });
});
