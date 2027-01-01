// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import '@/i18n';
import { useEscape, useMenuShortcut } from '@/hooks/useEscape';
// The script of the wrapper page wwt serves, the other end of DesktopFrame.
import script from '../../../../wwt/internal/gateway/frame.js?raw';
import { DesktopFrame, type DesktopFrameHandle } from './DesktopFrame';

const origin = window.location.origin;

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/**
 * DesktopFrame and the real wrapper script, one in front of the other:
 * the script runs in the pane's iframe, around a client of its own, and
 * what each end posts is delivered to the other as the browser would.
 */
const mount = async (keyRemap?: Record<string, string>) => {
  const on = {
    onReady: vi.fn(),
    onDrawn: vi.fn(),
    onFailed: vi.fn(),
    onActivity: vi.fn(),
    onClientMessage: vi.fn(),
  };
  const ref = createRef<DesktopFrameHandle>();
  const frame = (table = keyRemap) => (
    <DesktopFrame ref={ref} path="p/kasmvnc/s1" keyRemap={table} {...on} />
  );
  const { container, rerender } = render(frame());
  await act(async () => {});
  const wrapper = container.querySelector('iframe')!.contentWindow!;
  // jsdom does not load the wrapper page: its one element stands here.
  const inner = document.body.appendChild(document.createElement('iframe'));
  inner.dataset.ready = '#noVNC_container';
  const client = inner.contentWindow! as Window & typeof globalThis;
  client.document.body.appendChild(client.document.createElement('div')).id = 'noVNC_container';
  // What the client's socket puts on the wire.
  const wire = vi.fn();
  client.WebSocket.prototype.send = wire;

  // The page's own listeners (message), called as the browser would.
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const deliver = (data: unknown, source: object) =>
    listeners.message.forEach((fn) => fn({ data, source, origin }));
  const toClient = vi.spyOn(client, 'postMessage').mockImplementation(() => {});
  const portal = {
    postMessage: (data: unknown, to: string) =>
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { data, source: wrapper, origin: to }));
      }),
  };
  vi.spyOn(wrapper, 'postMessage').mockImplementation((data: unknown) => deliver(data, portal));
  new Function('parent', 'document', 'addEventListener', script)(
    portal,
    { getElementById: () => inner },
    (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
  );
  act(() => {
    inner.dispatchEvent(new Event('load'));
  });

  /** The desktop's first frame, on the sink of a Selkies client. */
  const showVideo = async () => {
    const canvas = client.document.body.appendChild(client.document.createElement('canvas'));
    canvas.id = 'videoCanvas';
    canvas.style.display = 'none';
    await act(async () => {});
  };
  /** A message of the client's own protocol, posted to its parent. */
  const fromClient = (action: string, value?: unknown) => deliver({ action, value }, client);
  /** A key pressed in the desktop: whether it was kept from it. */
  const press = (init: KeyboardEventInit) => {
    const ev = new client.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
    client.document.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  /** A key the client sends: the keysym that leaves for the desktop. */
  const type = (keysym: number) => {
    client.WebSocket.prototype.send(Uint8Array.of(4, 1, 0, 0, 0, 0, keysym >> 8, keysym & 255));
    const sent = wire.mock.lastCall![0] as Uint8Array;
    client.WebSocket.prototype.send(Uint8Array.of(4, 0, 0, 0, 0, 0, keysym >> 8, keysym & 255));
    return (sent[6] << 8) | sent[7];
  };
  return {
    on,
    ref,
    client,
    toClient,
    showVideo,
    fromClient,
    press,
    wire,
    type,
    setRemap: (t: Record<string, string>) => rerender(frame(t)),
  };
};

describe('DesktopFrame and the wrapper page script, end to end', () => {
  it('hears that the client loaded, and that the user is there', async () => {
    const { on, client } = await mount();
    expect(on.onReady).toHaveBeenCalledOnce();
    expect(on.onFailed).not.toHaveBeenCalled();
    client.dispatchEvent(new Event('pointerdown'));
    expect(on.onActivity).toHaveBeenCalledOnce();
  });

  it("hears of the desktop's first frame, whether asked to wait for it before or after", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { on, ref, showVideo } = await mount();
      ref.current!.awaitFrame();
      vi.advanceTimersByTime(9_000);
      expect(on.onDrawn).not.toHaveBeenCalled();
      await showVideo();
      expect(on.onDrawn).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(60_000);
      expect(on.onDrawn).toHaveBeenCalledOnce();
      // The client reloading itself, say: the desktop has shown already.
      ref.current!.awaitFrame();
      expect(on.onDrawn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait for a frame nobody tells (an older wwt, a background tab) for ever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { on, ref } = await mount();
      ref.current!.awaitFrame();
      vi.advanceTimersByTime(10_000);
      expect(on.onDrawn).toHaveBeenCalledOnce();

      ref.current!.awaitFrame();
      cleanup();
      vi.advanceTimersByTime(60_000);
      expect(on.onDrawn).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gets every message of the client's the viewers act on, and no other", async () => {
    const { on, fromClient } = await mount();
    const acted: [string, unknown][] = [
      ['connection_state', 'connected'],
      ['idle_session_timeout', 'Idle session timeout exceeded'],
      ['fullscreen', 'Fullscreen clicked'],
      ['clipboardrx', 'from desktop'],
      ['enable_audio', undefined],
    ];
    for (const [action, value] of acted) fromClient(action, value);
    fromClient('terminate', 'x');
    fromClient('connection_state', { not: 'text' });
    expect(on.onClientMessage.mock.calls).toEqual([...acted, ['connection_state', undefined]]);
  });

  it("hands the portal's clipboard text to the client", async () => {
    const { ref, toClient } = await mount();
    ref.current!.sendClipboard('to desktop');
    expect(toClient.mock.calls).toEqual([
      [{ action: 'clipboardsnd', value: 'to desktop' }, origin],
    ]);
  });

  it("has the page apply the user's key remap, from the next key after an edit", async () => {
    const { type, setRemap } = await mount({ '0x61': '0x62' });
    expect(type(0x61)).toBe(0x62);
    setRemap({ '0x61': '0x63', '0xffe7': '0xffe3' });
    expect(type(0x61)).toBe(0x63);
    // The Windows key: Meta in the rule, Super from the KasmVNC client.
    expect(type(0xffeb)).toBe(0xffe3);
    setRemap({});
    expect(type(0x61)).toBe(0x61);
  });

  it('leaves the sockets of a client without key remap alone (selkies)', async () => {
    const { client, wire } = await mount();
    expect(client.WebSocket.prototype.send).toBe(wire);
  });

  it('takes its two shortcuts from the desktop only while it has a use for them, and replays them', async () => {
    const { press } = await mount();
    const menuKey = { key: 'm', ctrlKey: true, altKey: true };
    const toggled = vi.fn();
    const closed = vi.fn();
    const Menu = () => {
      useMenuShortcut(toggled);
      return null;
    };
    const Surface = () => {
      useEscape(true, closed);
      return null;
    };

    // No session menu, no open surface: both keys are the desktop's.
    expect(press(menuKey)).toBe(false);
    expect(press({ key: 'Escape' })).toBe(false);

    const menu = render(<Menu />);
    expect(press(menuKey)).toBe(true);
    expect(toggled).toHaveBeenCalledOnce();
    expect(press({ key: 'Escape' })).toBe(false);

    const surface = render(<Surface />);
    expect(press({ key: 'Escape' })).toBe(true);
    expect(closed).toHaveBeenCalledOnce();

    surface.unmount();
    menu.unmount();
    expect(press(menuKey)).toBe(false);
    expect(press({ key: 'Escape' })).toBe(false);
    expect(toggled).toHaveBeenCalledOnce();
  });
});
