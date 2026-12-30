// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { ApiError } from '@/lib/api';
import { useDeleteVolume, useUpdateProfile } from '@/hooks/useApi';
import { useAuthStore } from '@/stores/authStore';
import { errorToastMutationCache, useErrorToastStore } from '@/stores/errorToastStore';
import { ErrorToast } from './ErrorToast';

const apiMock = createApiMock();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

// The app's client: a mutation that starts takes the last failure away.
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ mutationCache: errorToastMutationCache() })}>
    {children}
  </QueryClientProvider>
);

const shown = () => useErrorToastStore.getState().toast?.message;

afterEach(() => {
  useErrorToastStore.getState().dismiss();
  apiMock.api.delete.mockReset();
  apiMock.api.patch.mockReset();
});

it('shows the failure until dismissed', async () => {
  renderWithProviders(<ErrorToast />);
  expect(screen.queryByRole('alert')).toBeNull();

  act(() => useErrorToastStore.getState().show('volume is in use'));
  expect(screen.getByRole('alert')).toHaveTextContent('volume is in use');

  const close = screen.getByRole('button', { name: 'Close' });
  // Inside a form, it must not submit it.
  expect(close).toHaveAttribute('type', 'button');
  await userEvent.click(close);
  expect(screen.queryByRole('alert')).toBeNull();
});

// The bottom centre of a session is the idle warning ("Stay connected"),
// its top centre the connect warnings, and a page's top its header.
it('sits top right, below the header', () => {
  renderWithProviders(<ErrorToast />);
  act(() => useErrorToastStore.getState().show('volume is in use'));
  const classes = screen.getByRole('alert').className.split(' ');
  expect(classes).toEqual(expect.arrayContaining(['fixed', 'right-4', 'top-20']));
  expect(classes.filter((c) => /^(bottom-|left-|-translate-x)/.test(c))).toEqual([]);
});

// The same failure twice is two failures: a new alert, announced again.
it('replaces the alert by a new one on each failure, same message or not', () => {
  renderWithProviders(<ErrorToast />);
  act(() => useErrorToastStore.getState().show('volume is in use'));
  const first = screen.getByRole('alert');
  act(() => useErrorToastStore.getState().show('volume is in use'));
  expect(screen.getByRole('alert')).not.toBe(first);
  expect(first).not.toBeInTheDocument();
});

// A mutation whose callers render no error sends it to the toast, even
// once the component that fired it is gone (a menu, a closed dialog).
it('a mutation with no error display of its own reaches the toast, unmounted or not', async () => {
  apiMock.api.delete.mockRejectedValue(new Error('volume is in use'));
  const { result, unmount } = renderHook(() => useDeleteVolume(), { wrapper });
  result.current.mutate({ namespace: 'waas-marc', name: 'home-old' });
  unmount();

  await waitFor(() => expect(shown()).toBe('volume is in use'));
});

it('a hook used both ways toasts unless its caller renders the error', async () => {
  apiMock.api.patch.mockRejectedValue(new Error('preferences too large'));
  const inline = renderHook(() => useUpdateProfile({ inlineError: true }), { wrapper });
  inline.result.current.mutate({ displayName: 'Marc' });
  await waitFor(() => expect(inline.result.current.isError).toBe(true));
  expect(shown()).toBeUndefined();

  const silent = renderHook(() => useUpdateProfile(), { wrapper });
  silent.result.current.mutate({ displayName: 'Marc' });
  await waitFor(() => expect(shown()).toBe('preferences too large'));
});

// An expired session sends the user to the login page, which says why.
it('leaves a 401 to the sign-out it causes', async () => {
  apiMock.api.delete.mockRejectedValue(
    new ApiError({ type: 'about:blank', title: 'Unauthorized', status: 401 }),
  );
  const { result } = renderHook(() => useDeleteVolume(), { wrapper });
  result.current.mutate({ namespace: 'waas-marc', name: 'home-old' });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(shown()).toBeUndefined();
});

it('goes away when the user is signed out', () => {
  signIn({ username: 'marc' });
  useErrorToastStore.getState().show('volume is in use');
  // Not every change of the auth store is a sign-out.
  useAuthStore.getState().setPreferences({ theme: 'dark' });
  expect(shown()).toBe('volume is in use');

  useAuthStore.getState().clearLocal('rejected');
  expect(shown()).toBeUndefined();
});

it('goes away when the next mutation starts', async () => {
  useErrorToastStore.getState().show('volume is in use');
  const { result } = renderHook(() => useDeleteVolume(), { wrapper });
  result.current.mutate({ namespace: 'waas-marc', name: 'home-old' });
  await waitFor(() => expect(shown()).toBeUndefined());
});
