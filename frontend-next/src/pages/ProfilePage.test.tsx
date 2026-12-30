// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { useAuthStore } from '@/stores/authStore';
import { ProfilePage } from './ProfilePage';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// theme.ts calls window.matchMedia at module load; jsdom has no matchMedia.
vi.mock('@/lib/theme', () => ({
  applyTheme: vi.fn(),
  storedTheme: vi.fn(() => 'system'),
  watchSystemTheme: vi.fn(() => () => {}),
}));

describe('ProfilePage', () => {
  beforeEach(() => {
    apiMock.api.patch.mockClear();
    apiMock.route('/api/v1/auth/providers', { local: true, oidc: { enabled: true } });
    apiMock.route('/api/v1/me/quota', { features: {} });
    // The hook writes the PATCH response back into the auth store — echo
    // the signed-in user so downstream renders keep a real one.
    apiMock.api.patch.mockImplementation(() =>
      Promise.resolve({ data: useAuthStore.getState().user }),
    );
  });

  it('shows an SSO account its identity, with nothing to edit nor password', () => {
    signIn({
      username: 'alice',
      displayName: 'Alice Martin',
      email: 'alice@example.com',
      role: 'admin',
      groups: ['dev', 'ops'],
      sso: true,
      preferences: {},
    });
    renderWithProviders(<ProfilePage />);

    expect(screen.getByText('Alice Martin', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByText('Administrator, groups dev, ops')).toBeInTheDocument();
    expect(screen.queryByLabelText('Display name')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Managed by your identity provider. It cannot be edited here.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'You sign in with your identity provider. There is no WaaS password to change here.',
      ),
    ).toBeInTheDocument();
  });

  it('lets a linked account change the local password it kept', async () => {
    signIn({ username: 'alice', sso: true, hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    expect(screen.queryByLabelText('Display name')).not.toBeInTheDocument();
    const current = screen.getByLabelText('Current password');
    expect(current).toBeEnabled();
    expect(
      screen.queryByText(
        'You sign in with your identity provider. There is no WaaS password to change here.',
      ),
    ).not.toBeInTheDocument();

    fireEvent.change(current, { target: { value: 'old-password' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-password' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'new-password' },
    });
    fireEvent.submit(current.closest('form')!);
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        {
          currentPassword: 'old-password',
          newPassword: 'new-password',
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it('offers no password change when SSO is the only way in', async () => {
    apiMock.route('/api/v1/auth/providers', { local: false, oidc: { enabled: true } });
    signIn({ username: 'alice', sso: true, hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    expect(
      await screen.findByText(
        'You sign in with your identity provider. There is no WaaS password to change here.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
  });

  it('keeps preferences editable for an SSO account', async () => {
    signIn({ username: 'alice', sso: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    const theme = screen.getByLabelText('Theme');
    expect(theme).toBeEnabled();
    fireEvent.change(theme, { target: { value: 'dark' } });
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        {
          preferences: { theme: 'dark' },
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it('keeps everything editable for a local account', async () => {
    signIn({ username: 'bob', sso: false, hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    const displayName = screen.getByLabelText('Display name');
    expect(displayName).toBeEnabled();
    expect(screen.getByLabelText('Email')).toBeEnabled();
    expect(screen.getByLabelText('Current password')).toBeEnabled();
    expect(
      screen.getByText(
        'These fields will be managed by your identity provider once SSO is enabled.',
      ),
    ).toBeInTheDocument();

    fireEvent.change(displayName, { target: { value: 'Bob' } });
    fireEvent.submit(displayName.closest('form')!);
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        {
          displayName: 'Bob',
          email: '',
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it('saves the side of the session menu with the other preferences', async () => {
    signIn({ username: 'bob', preferences: { theme: 'dark' } });
    renderWithProviders(<ProfilePage />);

    expect(screen.getByRole('radio', { name: 'On the right' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'At the top' }));
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        { preferences: { theme: 'dark', sessionMenuSide: 'top' } },
        expect.any(AbortSignal),
      ),
    );
  });

  it('saves the key remap with the other preferences', async () => {
    signIn({ username: 'bob', preferences: { theme: 'dark', keyRemap: { '0xffeb': '0xffe9' } } });
    renderWithProviders(<ProfilePage />);

    expect(screen.getByLabelText('Send instead of Super_L')).toHaveValue('0xffe9');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(apiMock.api.patch).toHaveBeenCalledWith(
        '/api/v1/me',
        {
          preferences: { theme: 'dark', keyRemap: {} },
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it('holds back a password that is not confirmed', () => {
    signIn({ username: 'bob', hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    const confirm = screen.getByLabelText('Confirm new password');
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-password' } });
    fireEvent.change(confirm, { target: { value: 'other' } });
    expect(confirm).toHaveAccessibleDescription('Passwords do not match.');
    fireEvent.submit(confirm.closest('form')!);
    expect(apiMock.api.patch).not.toHaveBeenCalled();
  });

  it('answers next to the preference that could not be saved', async () => {
    apiMock.api.patch.mockRejectedValue(new Error('refused'));
    signIn({ username: 'bob', preferences: {} });
    renderWithProviders(<ProfilePage />);

    expect(
      screen.getByText('Not chosen yet. You will be asked the first time you open one.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'New tab' }));
    const group = screen.getByRole('radiogroup', { name: 'Workspace opening' });
    expect(await within(group).findByRole('alert')).toHaveTextContent('refused');
  });

  it('asks before leaving what is typed and not saved', async () => {
    signIn({ username: 'bob', displayName: 'Bob', hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />, '/profile');
    const back = screen.getByRole('button', { name: 'Back to portal' });

    for (const [label, value, saved] of [
      ['Display name', 'Bobby', 'Bob'],
      ['New password', 'new-password', ''],
      ['Source key', '0xffeb', ''],
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.click(back);
      const dialog = await screen.findByRole('dialog', {
        name: 'Leave without saving your profile?',
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.getByLabelText(label)).toHaveValue(value);
      fireEvent.change(screen.getByLabelText(label), { target: { value: saved } });
    }
    fireEvent.click(back);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
