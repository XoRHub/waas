// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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

describe('ProfilePage SSO account lockdown', () => {
  beforeEach(() => {
    apiMock.api.patch.mockClear();
    apiMock.route('/api/v1/auth/providers', { local: true, oidc: { enabled: true } });
    // The hook writes the PATCH response back into the auth store — echo
    // the signed-in user so downstream renders keep a real one.
    apiMock.api.patch.mockImplementation(() =>
      Promise.resolve({ data: useAuthStore.getState().user }),
    );
  });

  it('disables identity and password editing for an SSO account', () => {
    signIn({ username: 'alice', sso: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    expect(screen.getByLabelText('Display name')).toBeDisabled();
    expect(screen.getByLabelText('Email')).toBeDisabled();
    expect(screen.getByLabelText('Current password')).toBeDisabled();
    expect(screen.getByLabelText('New password')).toBeDisabled();
    expect(screen.getByLabelText('Confirm new password')).toBeDisabled();
    for (const save of screen.getAllByRole('button', { name: 'Save' })) {
      expect(save).toBeDisabled();
    }
    expect(
      screen.getByText(
        'Your identity is managed by your identity provider and cannot be edited here.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'You sign in through your identity provider — there is no local password to change here.',
      ),
    ).toBeInTheDocument();
  });

  it('lets a linked account change the local password it kept', async () => {
    signIn({ username: 'alice', sso: true, hasPassword: true, preferences: {} });
    renderWithProviders(<ProfilePage />);

    expect(screen.getByLabelText('Display name')).toBeDisabled();
    const current = screen.getByLabelText('Current password');
    expect(current).toBeEnabled();
    expect(
      screen.queryByText(
        'You sign in through your identity provider — there is no local password to change here.',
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
        'You sign in through your identity provider — there is no local password to change here.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeDisabled();
    expect(screen.getByLabelText('New password')).toBeDisabled();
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
});
