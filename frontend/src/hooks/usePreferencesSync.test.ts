// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createApiMock } from '@/test/apiMock';
import { useAuthStore } from '@/stores/authStore';
import { broadcastPreferences, usePreferencesSync } from './usePreferencesSync';
import type { User } from '@/types';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

// Minimal in-memory BroadcastChannel (jsdom has none): delivers to every
// OTHER instance of the same name, like the real one.
class FakeChannel extends EventTarget {
  static all: FakeChannel[] = [];
  closed = false;
  constructor(public name: string) {
    super();
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) {
      if (c !== this && !c.closed) c.dispatchEvent(new MessageEvent('message', { data }));
    }
  }
  close() {
    this.closed = true;
  }
}

const user = {
  id: 'u-1',
  username: 'alice',
  preferences: { keyRemap: { '0xffeb': '0xffe9' } },
} as unknown as User;
const prefs = () => useAuthStore.getState().user?.preferences;
/** What another tab would post. */
const remote = () => new FakeChannel('waas-preferences');
const flush = () => act(async () => {});
const show = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

beforeEach(() => {
  FakeChannel.all = [];
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  useAuthStore.setState({ user, ready: true, signedOutReason: null });
  apiMock.api.get.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('applies a message for the current user', () => {
  renderHook(() => usePreferencesSync());
  act(() => remote().postMessage({ userId: 'u-1', preferences: { keyRemap: { c: 'd' } } }));
  expect(prefs()).toEqual({ keyRemap: { c: 'd' } });
});

it('ignores another user and malformed payloads', () => {
  renderHook(() => usePreferencesSync());
  const r = remote();
  act(() => {
    r.postMessage({ userId: 'u-2', preferences: { keyRemap: {} } });
    r.postMessage({ userId: 'u-1', preferences: 'nope' });
    r.postMessage({ userId: 'u-1', preferences: [1] });
    r.postMessage(null);
    r.postMessage('x');
  });
  expect(prefs()).toEqual({ keyRemap: { '0xffeb': '0xffe9' } });
});

it('refetches once when the tab becomes visible, and applies the change', async () => {
  apiMock.api.get.mockResolvedValue({ data: { ...user, preferences: { keyRemap: { z: 'y' } } } });
  renderHook(() => usePreferencesSync());
  show();
  show(); // in flight: ignored
  await flush();
  expect(apiMock.api.get).toHaveBeenCalledTimes(1);
  expect(apiMock.api.get).toHaveBeenCalledWith('/api/v1/auth/me');
  expect(prefs()).toEqual({ keyRemap: { z: 'y' } });
  show(); // settled: a new trigger fetches again
  await flush();
  expect(apiMock.api.get).toHaveBeenCalledTimes(2);
});

it('drops a refetch that overlapped a newer change', async () => {
  let resolve!: (v: { data: User }) => void;
  apiMock.api.get.mockReturnValueOnce(new Promise((r) => (resolve = r)));
  renderHook(() => usePreferencesSync());
  show();
  const newer = { keyRemap: { n: 'w' } };
  act(() => useAuthStore.getState().setUser({ ...user, preferences: newer } as User));
  resolve({ data: user }); // served before the save: old preferences
  await flush();
  expect(prefs()).toEqual(newer);
});

it('treats missing preferences like an empty object', async () => {
  useAuthStore.setState({ user: { ...user, preferences: undefined } as unknown as User });
  renderHook(() => usePreferencesSync());
  const before = useAuthStore.getState();
  apiMock.api.get.mockResolvedValueOnce({ data: { ...user, preferences: undefined } });
  show();
  await flush();
  expect(useAuthStore.getState()).toBe(before);
});

it('leaves the state untouched when identical, for another user, or on error', async () => {
  renderHook(() => usePreferencesSync());
  const before = useAuthStore.getState();
  apiMock.api.get.mockResolvedValueOnce({ data: user });
  show();
  await flush();
  apiMock.api.get.mockResolvedValueOnce({ data: { ...user, id: 'u-2', preferences: {} } });
  show();
  await flush();
  apiMock.api.get.mockRejectedValueOnce(new Error('offline'));
  show();
  await flush();
  expect(useAuthStore.getState()).toBe(before);
});

it('broadcastPreferences reaches other tabs', () => {
  renderHook(() => usePreferencesSync());
  const got = vi.fn();
  remote().addEventListener('message', (e) => got((e as MessageEvent).data));
  broadcastPreferences(user);
  expect(got).toHaveBeenCalledWith({
    userId: 'u-1',
    preferences: { keyRemap: { '0xffeb': '0xffe9' } },
  });
});

it('cleans up listeners and the channel, and is inert when signed out', async () => {
  const view = renderHook(() => usePreferencesSync());
  const mine = FakeChannel.all[0];
  view.unmount();
  expect(mine.closed).toBe(true);
  show();
  await flush();
  expect(apiMock.api.get).not.toHaveBeenCalled();

  useAuthStore.setState({ user: null });
  renderHook(() => usePreferencesSync());
  show();
  await flush();
  expect(apiMock.api.get).not.toHaveBeenCalled();
});

it('works without BroadcastChannel', async () => {
  vi.stubGlobal('BroadcastChannel', undefined);
  apiMock.api.get.mockResolvedValue({ data: { ...user, preferences: { keyRemap: {} } } });
  renderHook(() => usePreferencesSync());
  expect(() => broadcastPreferences(user)).not.toThrow();
  show();
  await flush();
  expect(prefs()).toEqual({ keyRemap: {} });
});
