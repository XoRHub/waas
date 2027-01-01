// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderWithProviders, signIn } from '@/test/render';
import { createApiMock } from '@/test/apiMock';
import { ApiError } from '@/lib/api';
import {
  useDeleteTemplate,
  useDeleteVolume,
  useDeleteWorkspace,
  useUpdateProfile,
} from '@/hooks/useApi';
import { useAuthStore } from '@/stores/authStore';
import { toastMutationCache, toastSuccess, useToastStore } from '@/stores/toastStore';
import { SUCCESS_MS, successMs, Toast } from './Toast';

const apiMock = createApiMock();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

// The app's client: a mutation that starts takes the last failure away.
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ mutationCache: toastMutationCache() })}>
    {children}
  </QueryClientProvider>
);

const shown = () => useToastStore.getState().toast?.message;

afterEach(() => {
  useToastStore.getState().dismiss();
  apiMock.api.delete.mockReset();
  apiMock.api.patch.mockReset();
});

it('shows the failure until dismissed', async () => {
  renderWithProviders(<Toast />);
  expect(screen.queryByRole('alert')).toBeNull();

  act(() => useToastStore.getState().show('volume is in use'));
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
  renderWithProviders(<Toast />);
  act(() => useToastStore.getState().show('volume is in use'));
  const classes = screen.getByRole('alert').className.split(' ');
  expect(classes).toEqual(
    expect.arrayContaining(['fixed', 'right-4', 'top-[max(5rem,var(--header-height,0px)+0.5rem)]']),
  );
  expect(classes.filter((c) => /^(bottom-|left-|-translate-x)/.test(c))).toEqual([]);
});

// The same failure twice is two failures: a new alert, announced again.
it('replaces the alert by a new one on each failure, same message or not', () => {
  renderWithProviders(<Toast />);
  act(() => useToastStore.getState().show('volume is in use'));
  const first = screen.getByRole('alert');
  act(() => useToastStore.getState().show('volume is in use'));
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
  useToastStore.getState().show('volume is in use');
  // Not every change of the auth store is a sign-out.
  useAuthStore.getState().setPreferences({ theme: 'dark' });
  expect(shown()).toBe('volume is in use');

  useAuthStore.getState().clearLocal('rejected');
  expect(shown()).toBeUndefined();
});

it('goes away when the next mutation starts', async () => {
  useToastStore.getState().show('volume is in use');
  const { result } = renderHook(() => useDeleteVolume(), { wrapper });
  result.current.mutate({ namespace: 'waas-marc', name: 'home-old' });
  await waitFor(() => expect(shown()).toBeUndefined());
});

// ---- The word that an action went through ----

it('says a success politely, takes no click nor focus, and leaves on its own', () => {
  vi.useFakeTimers();
  try {
    renderWithProviders(<Toast />);
    // The live region is there before what it reads out.
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    act(() => toastSuccess('Template deleted'));
    expect(region).toHaveTextContent('Template deleted');
    expect(screen.queryByRole('alert')).toBeNull();
    // Over a running desktop: nothing to click or to focus, and clicks go through.
    expect(within(region).queryByRole('button')).toBeNull();
    expect(region).toHaveClass('pointer-events-none', 'right-4');

    act(() => void vi.advanceTimersByTime(SUCCESS_MS - 1));
    expect(region).toHaveTextContent('Template deleted');
    act(() => void vi.advanceTimersByTime(1));
    expect(region).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it('leaves a longer message up longer', () => {
  vi.useFakeTimers();
  try {
    renderWithProviders(<Toast />);
    const long = 'Saved. Restart the desktop to apply it.';
    act(() => toastSuccess(long));
    act(() => void vi.advanceTimersByTime(SUCCESS_MS));
    expect(screen.getByRole('status')).toHaveTextContent(long);
    act(() => void vi.advanceTimersByTime(successMs(long) - SUCCESS_MS));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it('says a deleted workspace even once its caller is gone', async () => {
  apiMock.api.delete.mockResolvedValue({ data: undefined });
  const { result, unmount } = renderHook(() => useDeleteWorkspace(), { wrapper });
  result.current.mutate({ id: 'w1', keepVolume: true, said: 'Workspace deleted' });
  unmount();
  await waitFor(() => expect(shown()).toBe('Workspace deleted'));
});

it('a failure does not leave on its own', () => {
  vi.useFakeTimers();
  try {
    renderWithProviders(<Toast />);
    act(() => useToastStore.getState().show('volume is in use'));
    act(() => void vi.advanceTimersByTime(SUCCESS_MS * 10));
    expect(screen.getByRole('alert')).toHaveTextContent('volume is in use');
  } finally {
    vi.useRealTimers();
  }
});

it('a success never takes the place of a failure, a failure takes its place at once', () => {
  renderWithProviders(<Toast />);
  act(() => useToastStore.getState().show('volume is in use'));
  act(() => toastSuccess('Saved'));
  expect(screen.getByRole('alert')).toHaveTextContent('volume is in use');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();

  act(() => useToastStore.getState().dismiss());
  act(() => toastSuccess('Saved'));
  expect(screen.getByRole('status')).toHaveTextContent('Saved');
  act(() => useToastStore.getState().show('denied'));
  expect(screen.getByRole('alert')).toHaveTextContent('denied');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('a success is said once the server answered, not before, and outlives the next mutation', async () => {
  let answer = () => {};
  apiMock.api.delete.mockImplementationOnce(
    () => new Promise((resolve) => (answer = () => resolve({ data: undefined }))),
  );
  const { result } = renderHook(() => useDeleteTemplate(), { wrapper });
  result.current.mutate('xfce');
  await waitFor(() => expect(apiMock.api.delete).toHaveBeenCalled());
  expect(shown()).toBeUndefined();
  answer();
  await waitFor(() => expect(shown()).toBe('Template deleted'));
  expect(useToastStore.getState().toast?.tone).toBe('success');

  // A save that follows another must not take its word away.
  apiMock.api.delete.mockImplementationOnce(() => new Promise(() => {}));
  result.current.mutate('kde');
  await waitFor(() => expect(apiMock.api.delete).toHaveBeenCalledTimes(2));
  expect(shown()).toBe('Template deleted');
});

it('a success goes away with the session too', () => {
  signIn({ username: 'marc' });
  toastSuccess('Saved');
  useAuthStore.getState().clearLocal('rejected');
  expect(shown()).toBeUndefined();
});
