// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createApiMock } from '@/test/apiMock';
import { useAuthStore } from '@/stores/authStore';
import { useUpdateProfile } from './useApi';
import * as sync from './usePreferencesSync';
import type { User } from '@/types';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const user: User = {
  id: 'u-1',
  username: 'alice',
  role: 'user',
  active: true,
  maxWorkspaces: 3,
} as User;

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: queryClient }, children);

beforeEach(() => {
  useAuthStore.setState({ user, ready: true, signedOutReason: null });
  apiMock.api.patch.mockResolvedValue({ data: { ...user, displayName: 'Alice' } });
});
afterEach(() => {
  cleanup();
  apiMock.api.patch.mockReset();
});

// The sign-out itself belongs to the api layer, which reads the server's
// announcement (see lib/api.test.ts). What this hook must not do is put
// the user back from a body describing an account they just lost — the
// response still carries the updated profile, and storing it would
// resurrect a session the server has ended (audit 3, F9).
it('does not resurrect the user when the server ended the session', async () => {
  apiMock.api.patch.mockImplementation(async () => {
    // What the real api layer does before this hook's onSuccess runs.
    useAuthStore.getState().clearLocal('password-changed');
    return { data: user, sessionEnded: 'password-changed' };
  });
  const { result } = renderHook(() => useUpdateProfile(), { wrapper });

  await act(async () => {
    result.current.mutate({ currentPassword: 'old-one', newPassword: 'a-new-one' });
  });

  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(useAuthStore.getState().user).toBeNull();
  expect(useAuthStore.getState().signedOutReason).toBe('password-changed');
});

it('keeps the session and refreshes the user on an ordinary profile edit', async () => {
  const { result } = renderHook(() => useUpdateProfile(), { wrapper });

  await act(async () => {
    result.current.mutate({ displayName: 'Alice' });
  });

  await waitFor(() => expect(useAuthStore.getState().user?.displayName).toBe('Alice'));
  expect(useAuthStore.getState().signedOutReason).toBeNull();
});

it('broadcasts the updated preferences, but not when the session ended', async () => {
  const spy = vi.spyOn(sync, 'broadcastPreferences').mockImplementation(() => {});
  const { result } = renderHook(() => useUpdateProfile(), { wrapper });
  await act(async () => {
    result.current.mutate({ displayName: 'Alice' });
  });
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  expect(spy.mock.calls[0][0].displayName).toBe('Alice');

  spy.mockClear();
  apiMock.api.patch.mockImplementation(async () => ({
    data: user,
    sessionEnded: 'password-changed',
  }));
  await act(async () => {
    result.current.mutate({ currentPassword: 'a', newPassword: 'b' });
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

describe('overlapping saves', () => {
  type Preferences = NonNullable<User['preferences']>;
  const prefs = () => useAuthStore.getState().user?.preferences;
  const body = (call: number) =>
    (apiMock.api.patch.mock.calls[call][1] as { preferences: Preferences }).preferences;
  /** The answers, given by hand; without one the server takes the body. */
  let answers: { ok: (preferences?: Preferences, as?: User) => void; fail: () => void }[];
  const settle = (action: () => void) => act(async () => action());
  /** One hook per caller, as in the app. */
  const caller = () => {
    const { result } = renderHook(() => useUpdateProfile({ inlineError: true }), { wrapper });
    // Like every caller: the change over what the store shows.
    return (change: Preferences) =>
      act(async () => result.current.mutate({ preferences: { ...prefs(), ...change } }));
  };

  beforeEach(() => {
    answers = [];
    useAuthStore.setState({ user: { ...user, preferences: { theme: 'dark' } }, saves: [] });
    apiMock.api.patch.mockImplementation(
      (_path, input) =>
        new Promise((resolve, reject) =>
          answers.push({
            ok: (preferences = (input as { preferences: Preferences }).preferences, as = user) =>
              resolve({ data: { ...as, preferences } }),
            fail: () => reject(new Error('nope')),
          }),
        ),
    );
  });

  it('keeps both changes, one request at a time', async () => {
    const [one, two] = [caller(), caller()];
    await one({ workspaceFolders: { a: 'API' } });
    await two({ workspaceFolders: { ...prefs()?.workspaceFolders, b: 'Lab' } });
    expect(prefs()?.workspaceFolders).toEqual({ a: 'API', b: 'Lab' });
    expect(answers).toHaveLength(1);

    await settle(() => answers[0].ok());
    // The first answer does not take the second choice back.
    expect(prefs()?.workspaceFolders).toEqual({ a: 'API', b: 'Lab' });
    expect(body(1)).toEqual({ theme: 'dark', workspaceFolders: { a: 'API', b: 'Lab' } });
    await settle(() => answers[1].ok());
    expect(prefs()).toEqual(body(1));
  });

  it('takes back a failed save, and only that one', async () => {
    const [one, two] = [caller(), caller()];
    await one({ workspaceFolders: { a: 'API' } });
    await two({ workspaceFolders: { ...prefs()?.workspaceFolders, b: 'Lab' } });
    await settle(() => answers[0].fail());
    expect(prefs()?.workspaceFolders).toEqual({ b: 'Lab' });
    expect(body(1)).toEqual({ theme: 'dark', workspaceFolders: { b: 'Lab' } });
    await settle(() => answers[1].fail());
    expect(prefs()).toEqual({ theme: 'dark' });
  });

  it('goes back to what the server holds when a choice and its undoing both fail', async () => {
    const save = caller();
    await save({ theme: 'light' });
    await save({ theme: 'dark' });
    await settle(() => answers[0].fail());
    await settle(() => answers[1].fail());
    expect(prefs()).toEqual({ theme: 'dark' });
  });

  it('deletes a map entry while another save is pending', async () => {
    const workspaceFolders = { a: 'API', b: 'Lab' };
    act(() => useAuthStore.getState().setPreferences({ workspaceFolders }));
    const [one, two] = [caller(), caller()];
    await one({ workspaceFolders: { ...workspaceFolders, c: 'Ops' } });
    await two({ workspaceFolders: { b: 'Lab', c: 'Ops' } });
    expect(prefs()?.workspaceFolders).toEqual({ b: 'Lab', c: 'Ops' });
    await settle(() => answers[0].ok());
    expect(prefs()?.workspaceFolders).toEqual({ b: 'Lab', c: 'Ops' });
    expect(body(1)).toEqual({ workspaceFolders: { b: 'Lab', c: 'Ops' } });
    await settle(() => answers[1].ok());
    expect(prefs()).toEqual(body(1));
  });

  // An open session reconnects when they change.
  it('shows connection settings only once saved, and still loses none', async () => {
    const [one, two] = [caller(), caller()];
    await one({ workspaceSettings: { a: { protocol: 'vnc' } } });
    await two({ workspaceSettings: { b: { protocol: 'rdp' } } });
    expect(prefs()?.workspaceSettings).toBeUndefined();
    await settle(() => answers[0].ok());
    expect(prefs()?.workspaceSettings).toEqual({ a: { protocol: 'vnc' } });
    await settle(() => answers[1].ok());
    expect(prefs()?.workspaceSettings).toEqual({ a: { protocol: 'vnc' }, b: { protocol: 'rdp' } });
  });

  it("puts another tab's change under the pending ones, and tells the tabs only what is saved", async () => {
    const spy = vi.spyOn(sync, 'broadcastPreferences').mockImplementation(() => {});
    const [one, two] = [caller(), caller()];
    await one({ portalView: 'list' });
    await two({ language: 'fr' });
    act(() => useAuthStore.getState().setPreferences({ theme: 'light' }));
    expect(prefs()).toEqual({ theme: 'light', portalView: 'list', language: 'fr' });
    expect(spy).not.toHaveBeenCalled();

    await settle(() => answers[0].ok({ theme: 'light', portalView: 'list' }));
    expect(spy.mock.calls.at(-1)![0].preferences).toEqual({ theme: 'light', portalView: 'list' });
    expect(body(1)).toEqual({ theme: 'light', portalView: 'list', language: 'fr' });
    await settle(() => answers[1].ok());
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it('leaves the next user alone', async () => {
    const [one, two] = [caller(), caller()];
    await one({ theme: 'light' });
    await two({ language: 'fr' });
    const bob = { ...user, id: 'u-2', username: 'bob' };
    act(() => {
      useAuthStore.getState().clearLocal('rejected');
      useAuthStore.getState().setUser(bob);
    });
    await settle(() => answers[0].ok());
    expect(useAuthStore.getState().user).toEqual(bob);
    expect(answers).toHaveLength(1);
  });

  it('adopts a changed account through setUser and clears the queue', async () => {
    const spy = vi.spyOn(sync, 'broadcastPreferences').mockImplementation(() => {});
    const bob = { ...user, id: 'u-2', username: 'bob', preferences: { theme: 'light' } };
    const { epoch } = useAuthStore.getState();
    const { result: queued } = renderHook(() => useUpdateProfile({ inlineError: true }), {
      wrapper,
    });
    const one = caller();
    await one({ portalView: 'list' });
    await act(async () => queued.current.mutate({ preferences: { ...prefs(), language: 'fr' } }));
    expect(queued.current.isPending).toBe(true);

    apiMock.api.patch.mockClear();
    await settle(() => answers[0].ok(bob.preferences, bob));
    expect(useAuthStore.getState()).toMatchObject({ user: bob, saves: [], epoch: epoch + 1 });
    expect(spy).not.toHaveBeenCalled();
    expect(apiMock.api.patch).not.toHaveBeenCalled();
    expect(queued.current.isPending).toBe(false);
    // Dropped, not left waiting in the cache.
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    spy.mockRestore();
  });

  it('starts a new queue with each session', async () => {
    const save = caller();
    await save({ theme: 'light' });
    const bob = { ...user, id: 'u-2', username: 'bob' };
    act(() => useAuthStore.getState().setUser(bob));
    await save({ language: 'fr' });
    expect(answers).toHaveLength(2);
    expect(body(1)).toEqual({ language: 'fr' });
    await settle(() => answers[0].fail());
    expect(prefs()).toEqual({ language: 'fr' });
    await settle(() => answers[1].ok(undefined, bob));
  });

  it('gives up on a request that hangs, and sends the next one', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    apiMock.api.patch.mockImplementationOnce(
      (_path, _input, signal) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener('abort', () => reject(new Error('timed out'))),
        ),
    );
    const [one, two] = [caller(), caller()];
    await one({ theme: 'light' });
    await two({ language: 'fr' });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
    expect(answers).toHaveLength(0);
    await settle(() => limit.abort());
    expect(body(1)).toEqual({ theme: 'dark', language: 'fr' });
    await settle(() => answers[0].ok());
    expect(prefs()).toEqual({ theme: 'dark', language: 'fr' });
    timeout.mockRestore();
  });
});
