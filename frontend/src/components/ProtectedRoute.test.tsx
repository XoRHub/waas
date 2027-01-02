// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { User } from '@/types';
import { useAuthStore } from '@/stores/authStore';
import { createApiMock } from '@/test/apiMock';
import { ProtectedRoute } from './ProtectedRoute';

// The footer reads the appearance: no answer here, it shows the product's own.
const apiMock = createApiMock();
vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));

const marc = { id: 'u1', username: 'marc', role: 'user' } as User;
const root = { id: 'u2', username: 'root', role: 'admin' } as User;

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null, ready: false, signedOutReason: null });
});

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<p>portal</p>} />
          </Route>
          <Route element={<ProtectedRoute adminOnly />}>
            <Route path="/admin" element={<p>admin</p>} />
          </Route>
          <Route path="/login" element={<p>login</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ProtectedRoute', () => {
  // The session is an httpOnly cookie the app cannot read, so a page load
  // starts out not knowing whether it is signed in. Redirecting during
  // that window would bounce every valid session to the login page on
  // every reload — the one regression this whole change could introduce.
  it('waits for the boot probe instead of redirecting', () => {
    renderAt('/');
    expect(screen.queryByText('login')).toBeNull();
    expect(screen.queryByText('portal')).toBeNull();
  });

  it('renders the route once the probe found a session', () => {
    useAuthStore.setState({ user: marc, ready: true });
    renderAt('/');
    expect(screen.getByText('portal')).toBeTruthy();
  });

  it('redirects to the login page once the probe came back empty', () => {
    useAuthStore.setState({ user: null, ready: true, signedOutReason: 'no-session' });
    renderAt('/');
    expect(screen.getByText('login')).toBeTruthy();
  });

  // A probe that could not get a verdict is not a signed-out user. Sending
  // them to the login page during a database failover or a rolling restart
  // discards a cookie that is probably still valid, and asks them to fix it
  // by re-authenticating — which is not what is broken.
  it('offers a retry instead of the login page when the server could not answer', () => {
    useAuthStore.setState({ user: null, ready: true, signedOutReason: 'unavailable' });
    renderAt('/');
    expect(screen.queryByText('login')).toBeNull();
    expect(screen.getByRole('button')).toBeTruthy();
    expect(screen.getByRole('contentinfo')).toBeTruthy();
  });

  it('keeps a non-admin out of the admin console', () => {
    useAuthStore.setState({ user: marc, ready: true });
    renderAt('/admin');
    expect(screen.queryByText('admin')).toBeNull();
    expect(screen.getByText('portal')).toBeTruthy();
  });

  it('lets an admin through', () => {
    useAuthStore.setState({ user: root, ready: true });
    renderAt('/admin');
    expect(screen.getByText('admin')).toBeTruthy();
  });
});
