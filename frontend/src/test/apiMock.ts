import { beforeEach, vi } from 'vitest';

// Not a plain import: vi.mock('@/lib/api') factories import this module.
const { ApiError } = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');

/** The error of a request the server refused. */
export const refused = (status: number, title = 'refused') =>
  new ApiError({ type: 'about:blank', title, status });

/**
 * Test double for `@/lib/api` — the single funnel every hook's request
 * goes through:
 *
 *   const apiMock = createApiMock();
 *   vi.mock('@/lib/api', async () => (await import('@/test/apiMock')).mockApi(() => apiMock));
 *
 * GET routes are declared as `path -> data`; mutations resolve with
 * `{ data: {} }` by default and record their calls for payload
 * assertions (`apiMock.api.post.mock.calls`).
 *
 * Every test starts from the routes given here: a route or an answer set by
 * a test, or by a `beforeEach`, needs no undoing.
 */
export function createApiMock(routes: Record<string, unknown> = {}) {
  let table = { ...routes };
  const get = vi.fn((path: string) => {
    if (path in table) {
      return Promise.resolve({ data: table[path] });
    }
    return Promise.reject(new Error(`unmocked GET ${path}`));
  });
  // Same (path, body, signal) shape as the real api, so tests can replace the
  // implementation with a handler that reads its arguments.
  const mutate = () =>
    vi.fn<(path: string, body?: unknown, signal?: AbortSignal) => Promise<{ data: unknown }>>(() =>
      Promise.resolve({ data: {} }),
    );
  const api = {
    get,
    post: mutate(),
    put: mutate(),
    patch: mutate(),
    delete: mutate(),
  };
  /** Back to the routes and answers of the creation, no call recorded. */
  const reset = () => {
    table = { ...routes };
    for (const method of Object.values(api)) method.mockReset();
  };
  beforeEach(reset);
  return {
    /** Add or replace a GET route, until the end of the test. */
    route(path: string, data: unknown) {
      table[path] = data;
    },
    reset,
    api,
  };
}

/**
 * The module `@/lib/api` with its client replaced; the other exports
 * (ApiError, …) stay the real ones. Read late, and imported from within
 * vi.mock's factory: that one runs before the test file's own imports.
 */
export const mockApi = async (mock: () => Pick<ReturnType<typeof createApiMock>, 'api'>) => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  get api() {
    return mock().api;
  },
});
