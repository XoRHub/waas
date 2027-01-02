import { createContext, use, useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, expect, type Mock } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, useRouteError } from 'react-router';
import '@testing-library/jest-dom/vitest';
import i18n from '@/i18n';
import { useAuthStore } from '@/stores/authStore';
import type { User } from '@/types';

// Component tests assert on English strings; the language detector must
// not pick the developer's locale.
void i18n.changeLanguage('en');

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null, saves: [], ready: false });
});

// A data router, like the app's: the cards read the view transition state,
// which only exists there. It renders one page whatever the path.
const Page = createContext<ReactNode>(null);
const CurrentPage = () => use(Page);
// The router's default error page would hide a render crash from the test.
const Rethrow = () => {
  throw useRouteError();
};
function TestRouter({ path, children }: { path: string | string[]; children: ReactNode }) {
  const [router] = useState(() =>
    createMemoryRouter([{ path: '*', element: <CurrentPage />, errorElement: <Rethrow /> }], {
      initialEntries: [path].flat(),
    }),
  );
  return (
    <Page value={children}>
      <RouterProvider router={router} />
    </Page>
  );
}

/**
 * renderWithProviders wraps a component in the app's real providers
 * (router, TanStack Query with retries off so errors surface
 * immediately). The API layer is NOT provided here: tests mock
 * `@/lib/api` per file — the point where every request funnels through.
 * The providers are a wrapper, so `rerender` keeps them (and the state
 * below them). Several paths are a history, opened on the last one.
 */
export function renderWithProviders(ui: ReactElement, path: string | string[] = '/') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestRouter path={path}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </TestRouter>
    ),
  });
}

/** Once the answer to a GET is on screen: what is absent then stays absent. */
export const answered = async (get: Mock, path: string) => {
  await waitFor(() => expect(get).toHaveBeenCalledWith(path));
  await act(() => new Promise((resolve) => setTimeout(resolve)));
};

/** The tab row as read: each label, `[locked]` after a tab wearing the lock. */
export const tabTexts = () =>
  Array.from(
    document.querySelectorAll('[data-tab]'),
    (tab) => `${tab.textContent}${tab.querySelector('[role="img"] svg') ? '[locked]' : ''}`,
  );

/**
 * signIn seeds the auth store the way a real login does. No credential:
 * the session is an httpOnly cookie, so the store only ever holds the
 * profile — `ready` marks the boot probe as settled.
 */
export function signIn(user: Partial<User> & { username: string }) {
  useAuthStore.setState({
    ready: true,
    user: {
      id: 'u1',
      role: 'user',
      ...user,
    } as User,
  });
}
