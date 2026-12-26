// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import '@/i18n';
import type { ConnectResult } from '@/types';
import { forwardKey } from './forwardKey';
import { SelkiesViewer } from './SelkiesViewer';
import type { ViewerHandle, ViewerProps } from './types';

const fetchMock = vi.fn<typeof fetch>();
const stopRefresh = vi.fn();
const keepFresh = vi.fn<(...args: unknown[]) => () => void>(() => stopRefresh);
vi.mock('@/lib/annexCookie', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/annexCookie')>()),
  keepAnnexCookieFresh: (...args: unknown[]) => keepFresh(...args),
}));

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  stopRefresh.mockClear();
  keepFresh.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  // jsdom has no secure context; the portal is served over HTTPS.
  vi.stubGlobal('isSecureContext', true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (autoFocus = false) => {
  const onStateChange = vi.fn();
  const onEnd = vi.fn();
  const ref = createRef<ViewerHandle>();
  const props = {
    result: { sessionId: 's 1', connectionToken: 'tok+1', protocol: 'selkies' } as ConnectResult,
    workspaceId: 'w1',
    kind: 'workspace',
    onStateChange,
    onEnd,
    onActivity: vi.fn(),
    autoFocus,
  } as unknown as ViewerProps;
  const { container, unmount } = render(<SelkiesViewer ref={ref} {...props} />);
  const frame = () => container.querySelector('iframe');
  return { container, frame, onStateChange, onEnd, ref, unmount };
};

/** Fires the iframe's load on a document of the given shape. */
const load = (frame: HTMLIFrameElement, contentType: string, scripts: number) => {
  Object.defineProperty(frame, 'contentDocument', {
    configurable: true,
    value: { contentType, scripts: { length: scripts } },
  });
  fireEvent.load(frame);
};

describe('SelkiesViewer', () => {
  it('sets the session cookie first, then loads the client without the token', async () => {
    const { frame } = mount();
    // Not before wwt holds the cookie: the client URL carries no token.
    expect(frame()).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/p/selkies/s%201/waas/session?token=tok%2B1',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    await waitFor(() => expect(frame()).not.toBeNull());
    const url = new URL(frame()!.src);
    // Trailing slash: the client reads its route prefix from its own URL.
    expect(url.pathname + url.search).toBe('/p/selkies/s%201/');
  });

  it('reports connected once the client page loaded', async () => {
    const { frame, onStateChange, onEnd } = mount();
    await waitFor(() => expect(frame()).not.toBeNull());
    load(frame()!, 'text/html', 2);
    expect(onStateChange).toHaveBeenCalledWith('connected');
    expect(onEnd).not.toHaveBeenCalled();
  });

  it.each([
    ['a wwt refusal (plain text)', 'text/plain', 0],
    ['an ingress error page (no client script)', 'text/html', 0],
  ])('fails on %s instead of showing it as a desktop', async (_name, contentType, scripts) => {
    const { frame, onStateChange, onEnd } = mount();
    await waitFor(() => expect(frame()).not.toBeNull());
    load(frame()!, contentType, scripts);
    expect(onEnd).toHaveBeenCalledWith('failed');
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it('fails when wwt refuses the token, without loading anything', async () => {
    fetchMock.mockResolvedValue(new Response('no', { status: 401 }));
    const { frame, onEnd } = mount();
    await waitFor(() => expect(onEnd).toHaveBeenCalledWith('failed'));
    expect(frame()).toBeNull();
  });

  it('disconnects by ending the session: unmounting the iframe closes its socket', async () => {
    const { ref, onEnd } = mount();
    await act(async () => {});
    ref.current!.disconnect();
    expect(onEnd).toHaveBeenCalledWith('disconnected');
  });

  it('keeps the cookie fresh while mounted, and stops at unmount', async () => {
    const { frame, unmount } = mount();
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(keepFresh).toHaveBeenCalledWith('p/selkies/s%201', 'w1', 's 1', 'tok+1');
    expect(stopRefresh).not.toHaveBeenCalled();
    unmount();
    expect(stopRefresh).toHaveBeenCalledTimes(1);
  });

  it('never starts the refresh when unmounted before wwt answered', async () => {
    const { unmount } = mount();
    unmount();
    await act(async () => {});
    expect(keepFresh).not.toHaveBeenCalled();
  });

  it("forwards the client's keystrokes to the portal, a binding that goes with the iframe", async () => {
    const { container, frame, unmount } = mount();
    await waitFor(() => expect(frame()).not.toBeNull());
    const addEventListener = vi.fn();
    Object.defineProperty(frame()!, 'contentWindow', {
      configurable: true,
      value: { addEventListener },
    });
    load(frame()!, 'text/html', 2);
    // Capture phase, on the iframe's own window: nothing to unbind, the
    // listener dies with the document the unmount removes.
    expect(addEventListener).toHaveBeenCalledWith('keydown', forwardKey, true);
    unmount();
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('explains the failure outside a secure context instead of framing a client that refuses to run', async () => {
    vi.stubGlobal('isSecureContext', false);
    const { frame, onEnd } = mount();
    await act(async () => {});
    expect(onEnd).toHaveBeenCalledWith('failed', false, expect.stringMatching(/HTTPS/));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(frame()).toBeNull();
  });
});
