// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createApiMock } from '@/test/apiMock';
import { signIn } from '@/test/render';
import type { SessionTarget } from '@/lib/target';
import type { User, WorkspaceConnectionPrefs } from '@/types';
import { useProtocolSwitch } from './useProtocolSwitch';

const apiMock = createApiMock();
vi.mock('@/lib/api', () => ({
  get api() {
    return apiMock.api;
  },
}));

const target = {
  id: 'w1',
  kind: 'workspace',
  protocols: [{ name: 'vnc', default: true, resolvedUserParams: ['color-depth'] }, { name: 'rdp' }],
  defaultProtocol: 'vnc',
} as SessionTarget;

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: queryClient }, children);

const renderSwitch = (saved: WorkspaceConnectionPrefs | undefined, live?: string) => {
  signIn({
    username: 'marc',
    preferences: saved ? { workspaceSettings: { w1: saved } } : undefined,
  });
  return renderHook(() => useProtocolSwitch(target, { live }), { wrapper }).result;
};
const patchedSettings = () =>
  (apiMock.api.patch.mock.calls[0][1] as { preferences: User['preferences'] }).preferences!
    .workspaceSettings!.w1;

afterEach(() => {
  apiMock.api.patch.mockClear();
});

it('without a live session, the stored preference is the active protocol (cards)', () => {
  expect(renderSwitch({ protocol: 'rdp' }).current.active).toBe('rdp');
  expect(renderSwitch(undefined).current.active).toBe('vnc');
});

it('runs a saved protocol the target no longer offers as the default', async () => {
  const result = renderSwitch({ protocol: 'ssh', params: { 'color-depth': '16' } });
  expect(result.current.active).toBe('vnc');

  act(() => result.current.switchTo('rdp'));

  await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledOnce());
  expect(patchedSettings().paramsByProtocol).toEqual({ ssh: { 'color-depth': '16' } });
});

// The preference and the session only part ways on a stale default: no
// stored choice, a cached workspace still naming vnc as the default, and
// /connect answering rdp — so the live-session tests below start from no choice.
it('follows the live protocol over the default the preference resolves to', () => {
  const result = renderSwitch(undefined, 'rdp');
  expect(result.current.active).toBe('rdp');
  expect(result.current.preferred).toBe('vnc');

  // Already running it: nothing to switch.
  act(() => result.current.switchTo('rdp'));
  expect(apiMock.api.patch).not.toHaveBeenCalled();
});

it('pins the default explicitly when the live session runs another protocol', async () => {
  // No preference, yet /connect answered rdp: dropping the choice as
  // "the default" would leave the preference unchanged — no reconnect.
  const result = renderSwitch(undefined, 'rdp');

  act(() => result.current.switchTo('vnc'));

  await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledOnce());
  expect(patchedSettings().protocol).toBe('vnc');
});

it('files the saved params under the protocol they were saved for, not the live one', async () => {
  // Saved with no protocol: they are the default's (vnc), not rdp's.
  const result = renderSwitch({ params: { 'color-depth': '16' } }, 'rdp');

  act(() => result.current.switchTo('vnc'));

  await waitFor(() => expect(apiMock.api.patch).toHaveBeenCalledOnce());
  expect(patchedSettings().paramsByProtocol).toEqual({ vnc: { 'color-depth': '16' } });
  expect(patchedSettings().params).toEqual({ 'color-depth': '16' });
});
