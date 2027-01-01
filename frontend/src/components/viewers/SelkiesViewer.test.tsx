// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import '@/i18n';
import type { ConnectResult, SessionCapabilities } from '@/types';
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

const mount = (
  autoFocus = false,
  capabilities?: Partial<SessionCapabilities>,
  desktopsHost?: string,
) => {
  const onStateChange = vi.fn();
  const onEnd = vi.fn();
  const ref = createRef<ViewerHandle>();
  const props = {
    result: {
      sessionId: 's 1',
      connectionToken: 'tok+1',
      protocol: 'selkies',
      capabilities,
      desktopsHost,
    } as ConnectResult,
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

/** What the session's wrapper page posts about the page it framed. */
const report = async (
  frame: HTMLIFrameElement,
  waas: 'ready' | 'frame' | 'failed',
  origin = window.location.origin,
) => {
  // The iframe is in the DOM at commit, before the passive effect that
  // listens to it has run: settle it first.
  await act(async () => {});
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { waas },
        source: frame.contentWindow,
        origin,
      }),
    );
  });
};

describe('SelkiesViewer', () => {
  it('sets the session cookie first, then loads the wrapper page without the token', async () => {
    const { frame } = mount();
    // Not before wwt holds the cookie: the client URL carries no token.
    expect(frame()).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/p/selkies/s%201/waas/session?token=tok%2B1',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    await waitFor(() => expect(frame()).not.toBeNull());
    const url = new URL(frame()!.src);
    expect(url.pathname + url.search).toBe('/p/selkies/s%201/waas/frame');
    expect(url.origin).toBe(window.location.origin);
    expect(frame()!.hasAttribute('sandbox')).toBe(false);
  });

  // The desktops' own hostname, on the portal's scheme and port; the
  // cookie is then a cross-origin credential.
  it('sets the cookie and loads the page on the desktops host', async () => {
    const there = `http://desktops.example.com:${window.location.port}`;
    const { frame, onStateChange } = mount(false, undefined, 'desktops.example.com');
    expect(fetchMock).toHaveBeenCalledWith(
      `${there}/p/selkies/s%201/waas/session?token=tok%2B1`,
      expect.objectContaining({ credentials: 'include' }),
    );
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()!.src).toBe(`${there}/p/selkies/s%201/waas/frame`);
    // No sandbox: it breaks printing and KasmVNC's second display.
    expect(frame()!.hasAttribute('sandbox')).toBe(false);

    // Only that origin is listened to: not the portal's own any more.
    await report(frame()!, 'frame');
    expect(onStateChange).not.toHaveBeenCalled();
    await report(frame()!, 'frame', there);
    expect(onStateChange).toHaveBeenCalledWith('connected');
  });

  it('delegates to the iframe what the policy grants of the clipboard and the microphone', async () => {
    const all = mount(false, {
      clipboardCopy: true,
      clipboardPaste: true,
      microphone: true,
      audioPlayback: true,
    });
    await waitFor(() => expect(all.frame()).not.toBeNull());
    expect(all.frame()!.getAttribute('allow')).toBe(
      'clipboard-read; clipboard-write; microphone; autoplay; camera; gamepad; fullscreen; keyboard-map; screen-wake-lock',
    );
    cleanup();
    const none = mount(false, { clipboardCopy: false, clipboardPaste: false, microphone: false });
    await waitFor(() => expect(none.frame()).not.toBeNull());
    expect(none.frame()!.getAttribute('allow')).toBe(
      'camera; gamepad; fullscreen; keyboard-map; screen-wake-lock',
    );
  });

  it('reports connected, and takes the keyboard when asked to, once the desktop shows', async () => {
    const { frame, onStateChange, onEnd } = mount(true);
    await waitFor(() => expect(frame()).not.toBeNull());
    await report(frame()!, 'ready');
    expect(onStateChange).not.toHaveBeenCalled();
    await report(frame()!, 'frame');
    expect(onStateChange).toHaveBeenCalledWith('connected');
    expect(onEnd).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(frame());

    // The client reloads itself (or the desktop repeats the message): the
    // keyboard is not taken back from where the user has put it since.
    const elsewhere = document.body.appendChild(document.createElement('button'));
    elsewhere.focus();
    await report(frame()!, 'ready');
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('shows the desktop 10 s after the client is ready when no first frame is told', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { frame, onStateChange } = mount();
      await waitFor(() => expect(frame()).not.toBeNull());
      await report(frame()!, 'ready');
      expect(onStateChange).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(onStateChange).toHaveBeenCalledWith('connected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails on a page that is not the client instead of showing it as a desktop', async () => {
    const { frame, onStateChange, onEnd } = mount();
    await waitFor(() => expect(frame()).not.toBeNull());
    await report(frame()!, 'failed');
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

  it('explains the failure outside a secure context instead of framing a client that refuses to run', async () => {
    vi.stubGlobal('isSecureContext', false);
    const { frame, onEnd } = mount();
    await act(async () => {});
    expect(onEnd).toHaveBeenCalledWith('failed', false, expect.stringMatching(/HTTPS/));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(frame()).toBeNull();
  });
});
