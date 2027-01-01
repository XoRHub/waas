// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import type { User } from '@/types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError, api } from './api';

const user = { id: 'u1', username: 'marc', role: 'user' } as User;

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const unauthorized = () =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'Unauthorized', status: 401 }), {
    status: 401,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  fetchMock.mockReset();
  useAuthStore.setState({ user: null, ready: false, signedOutReason: null });
});

describe('api 401 handling', () => {
  it('drops the local session when the server rejects the one we hold', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(unauthorized());

    await expect(api.get('/api/v1/workspaces')).rejects.toBeInstanceOf(ApiError);

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().signedOutReason).toBe('rejected');
  });

  it('ignores a 401 about a session that has since been replaced', async () => {
    // The boot probe leaves before anyone is signed in, so it is bound to
    // 401. On a cold server it can land after the user has signed in — and
    // acting on it would sign them straight back out of a valid session.
    let release: (r: Response) => void = () => {};
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    );

    const probe = api.get<User>('/api/v1/auth/me');
    useAuthStore.getState().setUser(user); // the login wins the race
    release(unauthorized());

    await expect(probe).rejects.toBeInstanceOf(ApiError);

    expect(useAuthStore.getState().user).toEqual(user);
    expect(useAuthStore.getState().signedOutReason).toBeNull();
  });

  it('leaves a signed-out browser alone', async () => {
    fetchMock.mockResolvedValue(unauthorized());
    await expect(api.get('/api/v1/auth/me')).rejects.toBeInstanceOf(ApiError);
    expect(useAuthStore.getState().signedOutReason).toBeNull();
  });

  it('never touches the session on a server failure', async () => {
    // A 503 says the server could not answer, not that the session died.
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(new Response('nope', { status: 503 }));

    await expect(api.get('/api/v1/workspaces')).rejects.toBeInstanceOf(ApiError);

    expect(useAuthStore.getState().user).toEqual(user);
  });
});

// A browser cannot observe the server expiring its session: the cookie is
// HttpOnly and `Set-Cookie` is unreadable from JavaScript. The server
// therefore announces it in a header, which this layer is the single
// reader of — every endpoint that revokes its own caller is covered at
// once, and none of them has to duplicate the rule client-side.
describe('api session-ended announcements', () => {
  const announcing = (reason: string) =>
    new Response(JSON.stringify({ data: user }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Waas-Session-Ended': reason },
    });

  it('signs out with the reason the server named', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(announcing('password-changed'));

    const res = await api.patch<User>('/api/v1/me', { newPassword: 'x' });

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().signedOutReason).toBe('password-changed');
    // Surfaced on the envelope too, so a caller about to store the body
    // can tell it describes an account it may no longer act as.
    expect(res.sessionEnded).toBe('password-changed');
  });

  it('carries the admin path reason as well', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(announcing('rights-changed'));

    await api.patch<User>('/api/v1/users/u1', { role: 'user' });

    expect(useAuthStore.getState().signedOutReason).toBe('rights-changed');
  });

  it('ignores a reason it does not know', async () => {
    // Never widen the union from a string off the wire.
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(announcing('something-else'));

    const res = await api.patch<User>('/api/v1/me', {});

    expect(useAuthStore.getState().user).toEqual(user);
    expect(res.sessionEnded).toBeUndefined();
  });

  it('leaves an ordinary response alone', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: user }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await api.patch<User>('/api/v1/me', { displayName: 'Marc' });

    expect(useAuthStore.getState().user).toEqual(user);
    expect(res.sessionEnded).toBeUndefined();
  });
});

// 204 has no body to parse, and it is the shape logout answers with —
// the one response that both ends a session and carries nothing.
describe('api empty responses', () => {
  it('returns no data and still reports a session the server ended', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(
      new Response(null, { status: 204, headers: { 'X-Waas-Session-Ended': 'rights-changed' } }),
    );

    const res = await api.delete('/api/v1/remote-workspaces/rw1');

    expect(res.data).toBeUndefined();
    expect(res.sessionEnded).toBe('rights-changed');
    expect(useAuthStore.getState().signedOutReason).toBe('rights-changed');
  });

  it('returns no data on a plain 204', async () => {
    useAuthStore.getState().setUser(user);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const res = await api.delete('/api/v1/remote-workspaces/rw1');

    expect(res.data).toBeUndefined();
    expect(useAuthStore.getState().user).toEqual(user);
  });
});

it('sends a file as it is, and anything else as JSON', async () => {
  fetchMock.mockImplementation(() => Promise.resolve(new Response('{"data":{}}')));
  const file = new File(['png'], 'logo.png', { type: 'image/png' });
  await api.put('/api/v1/admin/branding/images/logo-light', file);
  await api.put('/api/v1/admin/branding', { productName: 'ACME' });

  const [[, sentFile], [, sentJson]] = fetchMock.mock.calls as [string, RequestInit][];
  expect(sentFile.body).toBe(file);
  // Left to the browser: the type of the file.
  expect(new Headers(sentFile.headers).has('Content-Type')).toBe(false);
  expect(sentJson.body).toBe('{"productName":"ACME"}');
  expect(new Headers(sentJson.headers).get('Content-Type')).toBe('application/json');
});

it('hands the signal of a PATCH to fetch', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  const { signal } = new AbortController();
  await api.patch('/api/v1/me', {}, signal);
  expect(fetchMock.mock.calls[0][1].signal).toBe(signal);
});

describe('api error message', () => {
  it('is never empty when the error body has neither detail nor title', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(api.get('/api/v1/workspaces')).rejects.toThrow('Something went wrong');
  });
});

// Tabs share the session cookie: the session can become another account's
// while a tab still shows the first one. Every request names the account
// its tab shows, and the server answers only for that one.
describe('api requests name the account the tab shows', () => {
  const other = { id: 'u2', username: 'lea', role: 'user' } as User;
  const sent = (call: number) =>
    new Headers((fetchMock.mock.calls[call] as [string, RequestInit])[1].headers).get(
      'X-Waas-User',
    );

  it('sends its id once the tab shows an account, and nothing before', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{"data":{}}')));
    await api.get('/api/v1/auth/me');
    await api.post('/api/v1/auth/login', { username: 'marc', password: 'x' });
    useAuthStore.getState().setUser(user);
    await api.patch('/api/v1/me', {});
    useAuthStore.getState().setUser(other);
    await api.post('/api/v1/workspaces', {});

    expect([sent(0), sent(1), sent(2), sent(3)]).toEqual([null, null, 'u1', 'u2']);
  });

  it('with two accounts in one browser, serves each tab its own account only', async () => {
    // The server's side of it: one session, and what was written under it.
    const session = other;
    const written: string[] = [];
    let signedOut = false;
    fetchMock.mockImplementation((path: string, init: RequestInit = {}) => {
      const named = new Headers(init.headers).get('X-Waas-User');
      if (named && named !== session.id) return Promise.resolve(unauthorized());
      if (path === '/api/v1/auth/logout') signedOut = true;
      else if (init.method && init.method !== 'GET') written.push(path);
      return Promise.resolve(new Response(JSON.stringify({ data: session })));
    });

    // This tab still shows the first account.
    useAuthStore.getState().setUser(user);
    await expect(api.patch('/api/v1/me', { preferences: {} })).rejects.toBeInstanceOf(ApiError);

    // Nothing was written, and the tab only forgot what it showed: the
    // session was not signed out.
    expect(written).toEqual([]);
    expect(useAuthStore.getState()).toMatchObject({ user: null, signedOutReason: 'rejected' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Nor does signing out from a tab that shows the first account.
    useAuthStore.getState().setUser(user);
    useAuthStore.getState().logout();
    await Promise.resolve();
    expect(signedOut).toBe(false);

    // Asking who the session is for names no one, and what follows is
    // that account's.
    const { data } = await api.get<User>('/api/v1/auth/me');
    useAuthStore.getState().setUser(data);
    await api.patch('/api/v1/me', { preferences: {} });
    expect(useAuthStore.getState().user).toEqual(other);
    expect(written).toEqual(['/api/v1/me']);
  });
});
