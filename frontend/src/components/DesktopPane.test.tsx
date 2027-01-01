// @vitest-environment jsdom
import { createRef, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createApiMock } from '@/test/apiMock';
import { useEscape, useMenuShortcut } from '@/hooks/useEscape';
import { ApiError } from '@/lib/api';
import { DESKTOP_GESTURE } from '@/lib/kasmAudio';
import { useAuthStore } from '@/stores/authStore';
import type { ConnectResult, SessionCapabilities, User } from '@/types';
import { DesktopPane, type DesktopPaneHandle } from './DesktopPane';

const apiMock = createApiMock();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  get api() {
    return apiMock.api;
  },
}));

/** jsdom has no ResizeObserver; the pane never fires it in this test. */
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', FakeResizeObserver);

// Fake guacamole-common-js: just enough surface for DesktopPane to connect
// and for the test to grab the Client it creates and drive its Display's
// onresize hook. `instances` is exposed via vi.hoisted so the test (which
// runs after the mock factory, due to hoisting) can read the Client the
// component created.
const guac = vi.hoisted(() => {
  class FakeDisplay {
    width = 0;
    height = 0;
    scale = vi.fn();
    /** The size guacd sent: applied, like the rest, when its frame is drawn. */
    sent = [0, 0];
    /** Images still being decoded hold the frames back, until draw(). */
    decoding = false;
    private frames: (() => void)[] = [];
    flush(drawn: () => void) {
      const size = this.sent;
      this.frames.push(() => {
        [this.width, this.height] = size;
        drawn();
      });
      if (!this.decoding) this.draw();
    }
    draw() {
      for (const frame of this.frames.splice(0)) frame();
    }
    onresize: ((width: number, height: number) => void) | null = null;
    getWidth() {
      return this.width;
    }
    getHeight() {
      return this.height;
    }
    getScale() {
      return 1;
    }
    getElement() {
      return document.createElement('div');
    }
  }
  const instances: FakeClient[] = [];
  class FakeClient {
    display = new FakeDisplay();
    onstatechange: ((state: number) => void) | null = null;
    onsync: (() => void) | null = null;
    onerror: ((status: { code: number }) => void) | null = null;
    onclipboard: unknown = null;
    constructor(public tunnel: FakeTunnel) {
      instances.push(this);
    }
    getDisplay() {
      return this.display;
    }
    connect() {}
    disconnect() {}
    /** The desktop's size, then the end of its first frame. */
    showFrame() {
      this.display.sent = [800, 600];
      this.onsync?.();
    }
    sendMouseState() {}
    sendKeyEvent() {}
    createClipboardStream() {
      return { sendBlob: vi.fn(), sendEnd: vi.fn() };
    }
  }
  class FakeTunnel {
    onstatechange: ((state: number) => void) | null = null;
    onerror: ((status: { code: number }) => void) | null = null;
    sendMessage() {}
  }
  const mice: FakeMouse[] = [];
  class FakeMouse {
    static State = class {
      constructor(
        public x: number,
        public y: number,
        public left = false,
      ) {}
    };
    onmousedown: ((state: InstanceType<typeof FakeMouse.State>) => void) | null = null;
    onmouseup: unknown = null;
    onmousemove: unknown = null;
    constructor() {
      mice.push(this);
    }
  }
  const keyboards: FakeKeyboard[] = [];
  class FakeKeyboard {
    onkeydown: ((keysym: number) => void) | null = null;
    onkeyup: ((keysym: number) => void) | null = null;
    constructor() {
      keyboards.push(this);
    }
    reset() {}
  }
  class FakeStringWriter {
    sendText() {}
    sendEnd() {}
  }
  return {
    instances,
    keyboards,
    mice,
    FakeClient,
    FakeTunnel,
    FakeMouse,
    FakeKeyboard,
    FakeStringWriter,
  };
});

vi.mock('guacamole-common-js', () => ({
  default: {
    WebSocketTunnel: guac.FakeTunnel,
    Client: guac.FakeClient,
    Mouse: guac.FakeMouse,
    Keyboard: guac.FakeKeyboard,
    StringWriter: guac.FakeStringWriter,
  },
}));

const connectResult: ConnectResult = {
  sessionId: 's1',
  connectionToken: 'tok',
  protocol: 'vnc',
};

afterEach(() => {
  cleanup();
  guac.instances.length = 0;
  guac.keyboards.length = 0;
  guac.mice.length = 0;
  apiMock.api.post.mockClear();
  vi.restoreAllMocks();
});

describe('DesktopPane', () => {
  it('rescales when the remote display reports a size (display.onresize), not only on pane resize', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });

    render(<DesktopPane workspaceId="w1" />);

    await waitFor(() => expect(guac.instances).toHaveLength(1));
    const client = guac.instances[0];
    const display = client.getDisplay();

    // The wiring under test: DesktopPane must have set this hook so a
    // guacd-driven size change (first `size` instruction, or a
    // server-side RandR resize) triggers a rescale even though no pane
    // ResizeObserver event fired.
    expect(display.onresize).toBeTypeOf('function');

    const container = screen.getByRole('application');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });

    display.width = 1000;
    display.height = 500;
    display.onresize?.(1000, 500);

    expect(display.scale).toHaveBeenCalledWith(Math.min(800 / 1000, 600 / 500));
  });

  it('announces the connection state in one status region that stays mounted', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });

    render(<DesktopPane workspaceId="w1" />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('connect.connecting');
    expect(status.className).not.toContain('sr-only');

    await waitFor(() => expect(guac.instances).toHaveLength(1));
    act(() => guac.instances[0].showFrame());
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe('connect.connected');
    expect(status.className).toBe('sr-only');

    act(() => guac.instances[0].onstatechange?.(5));
    expect(status.textContent).toBe('connect.disconnected');
  });

  it('connects behind a held loader, which leaves the keyboard to the desktop', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    const ui = (hold: boolean) => (
      <DesktopPane workspaceId="w1" onStateChange={onStateChange} hold={hold} />
    );
    const { rerender } = render(ui(true));
    const status = screen.getByRole('status');
    // Still connecting: a press may take the keyboard from another pane.
    expect(fireEvent.mouseDown(status)).toBe(true);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    act(() => guac.instances[0].showFrame());
    expect(onStateChange).toHaveBeenLastCalledWith('connected');
    expect(status.textContent).toBe('connect.connecting');
    // Its default prevented, a press moves no focus.
    expect(fireEvent.mouseDown(status)).toBe(false);

    rerender(ui(false));
    expect(status.textContent).toBe('connect.connected');
    expect(fireEvent.mouseDown(status)).toBe(false);
    expect(guac.instances).toHaveLength(1);
  });

  it('hands the session menu the protocol /connect answered, with the capabilities', async () => {
    const capabilities: SessionCapabilities = {
      clipboardCopy: true,
      clipboardPaste: false,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    };
    // Whatever the preference asked for, the server answered rdp.
    apiMock.api.post.mockResolvedValue({
      data: { ...connectResult, protocol: 'rdp', capabilities },
    });
    const onCapabilities = vi.fn();

    render(<DesktopPane workspaceId="w1" onCapabilities={onCapabilities} />);

    await waitFor(() => expect(onCapabilities).toHaveBeenCalledWith(capabilities, 'rdp'));
  });

  it('shows why /connect refused the session, and does not retry', async () => {
    vi.useFakeTimers();
    try {
      const detail = 'kasmvnc desktops are not enabled on this platform';
      apiMock.api.post.mockRejectedValue(
        new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, detail }),
      );
      render(<DesktopPane workspaceId="w1" />);
      await act(() => vi.advanceTimersByTimeAsync(60_000));

      expect(screen.getByText(detail)).toBeTruthy();
      expect(apiMock.api.post.mock.calls).toEqual([['/api/v1/workspaces/w1/connect', undefined]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the warnings of /connect over the session until dismissed', async () => {
    const answer = {
      data: connectResult,
      warnings: ['connection parameters not applied: enable-audio'],
    };
    apiMock.api.post.mockResolvedValue(answer);

    render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    act(() => guac.instances[0].showFrame());

    // Two status regions: the pane's own state (visually hidden once connected) first.
    const notice = screen.getAllByRole('status')[1];
    expect(notice.textContent).toContain('not applied: enable-audio');
    // Not the desktop's, and a press on it leaves the keyboard there.
    expect(screen.getByRole('application').contains(notice)).toBe(false);
    expect(fireEvent.mouseDown(notice)).toBe(false);
    // Clear of the session menu's handle, on the top edge.
    expect(notice.parentElement!.className).toContain('top-8');
    fireEvent.click(screen.getByRole('button', { name: 'app.close' }));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });
});

describe('DesktopPane idle disconnect (policy lifecycle.idleDisconnectAfter)', () => {
  const caps = (idleDisconnectSeconds?: number): SessionCapabilities => ({
    clipboardCopy: true,
    clipboardPaste: true,
    fileUpload: false,
    fileDownload: false,
    audioPlayback: false,
    microphone: false,
    idleDisconnectSeconds,
  });
  // A connected guacd session under fake timers.
  const renderConnected = async (capabilities: SessionCapabilities) => {
    vi.useFakeTimers();
    apiMock.api.post.mockResolvedValue({ data: { ...connectResult, capabilities } });
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => guac.instances[0].showFrame());
    expect(onStateChange).toHaveBeenLastCalledWith('connected');
    return onStateChange;
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never disconnects for inactivity when the policy declares nothing', async () => {
    const onStateChange = await renderConnected(caps());

    await act(() => vi.advanceTimersByTimeAsync(48 * 3600_000));

    expect(onStateChange).toHaveBeenLastCalledWith('connected');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warns one minute before, then ends the session as idle', async () => {
    const onStateChange = await renderConnected(caps(300));

    await act(() => vi.advanceTimersByTimeAsync(239_000));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('connect.idleWarning');
    // Outside the pane's stacking context, above the connect warnings (z-20).
    expect(screen.getByRole('application').contains(alert)).toBe(false);
    expect(alert.className).toContain('z-30');
    expect(onStateChange).toHaveBeenLastCalledWith('connected');

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
    expect(screen.getByText('connect.idleTimeout')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts over on input in the pane and on the stay button', async () => {
    const onStateChange = await renderConnected(caps(300));

    await act(() => vi.advanceTimersByTimeAsync(250_000));
    fireEvent.keyDown(screen.getByRole('application'));
    expect(screen.queryByRole('alert')).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(250_000));
    const stay = screen.getByRole('button', { name: 'connect.idleStay' });
    stay.focus();
    fireEvent.click(stay);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('application'));

    await act(() => vi.advanceTimersByTimeAsync(250_000));
    expect(onStateChange).toHaveBeenLastCalledWith('connected');
    await act(() => vi.advanceTimersByTimeAsync(51_000));
    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
  });

  // A press that removed the warning would land its click on the desktop.
  it('leaves a press on the warning to its button', async () => {
    await renderConnected(caps(300));
    await act(() => vi.advanceTimersByTimeAsync(250_000));

    fireEvent.pointerDown(screen.getByRole('button', { name: 'connect.idleStay' }));

    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('counts input outside the pane through its handle, and forgets the warning with the session', async () => {
    vi.useFakeTimers();
    apiMock.api.post.mockResolvedValue({ data: { ...connectResult, capabilities: caps(300) } });
    const onStateChange = vi.fn();
    const ref = createRef<DesktopPaneHandle>();
    render(<DesktopPane ref={ref} workspaceId="w1" onStateChange={onStateChange} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => guac.instances[0].showFrame());

    await act(() => vi.advanceTimersByTimeAsync(250_000));
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => ref.current!.markActive());
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(250_000));
    expect(onStateChange).toHaveBeenLastCalledWith('connected');

    // The session drops under the warning, then comes back: no stale warning.
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => guac.instances[0].onstatechange?.(5));
    act(() => guac.instances[0].showFrame());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('follows the clock, not the number of ticks (a background tab throttles timers)', async () => {
    const onStateChange = await renderConnected(caps(300));

    vi.setSystemTime(Date.now() + 301_000);
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
  });
});

describe('DesktopPane key remap', () => {
  afterEach(() => useAuthStore.setState({ user: null }));
  const setRemap = (keyRemap: Record<string, string>) =>
    useAuthStore.setState({ user: { id: 'u1', preferences: { keyRemap } } as User });

  it('sends the remapped keysym and releases what it pressed, even if the table changed', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    setRemap({ '0xffeb': '0xffe9' });
    render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const send = vi.spyOn(guac.instances[0], 'sendKeyEvent');
    const kb = guac.keyboards[0];

    kb.onkeydown!(0xffeb);
    // Edited mid-press: the held key must still release as Alt_L.
    setRemap({});
    kb.onkeyup!(0xffeb);
    kb.onkeydown!(0xffeb);
    kb.onkeyup!(0xffeb);

    expect(send.mock.calls).toEqual([
      [1, 0xffe9],
      [0, 0xffe9],
      [1, 0xffeb],
      [0, 0xffeb],
    ]);
  });

  it('releases held keys as what they were pressed as on unmount', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    setRemap({ '0xffeb': '0xffe9' });
    const { unmount } = render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const send = vi.spyOn(guac.instances[0], 'sendKeyEvent');
    const kb = guac.keyboards[0];
    // Guacamole's reset() fires onkeyup for every held key.
    const reset = vi.spyOn(kb, 'reset').mockImplementation(() => kb.onkeyup?.(0xffeb));

    kb.onkeydown!(0xffeb);
    unmount();

    expect(reset).toHaveBeenCalled();
    expect(send.mock.calls).toEqual([
      [1, 0xffe9],
      [0, 0xffe9],
    ]);
  });

  it('releases held keys when the keyboard goes elsewhere', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const reset = vi.spyOn(guac.keyboards[0], 'reset');

    fireEvent.blur(screen.getByRole('application'));

    expect(reset).toHaveBeenCalledOnce();
  });
});

describe('DesktopPane guacamole viewer lifecycle', () => {
  // A real Guacamole.Client reports DISCONNECTED synchronously from disconnect().
  const reportDisconnect = (events: string[]) =>
    vi.spyOn(guac.FakeClient.prototype, 'disconnect').mockImplementation(function (
      this: InstanceType<typeof guac.FakeClient>,
    ) {
      events.push('disconnect');
      this.onstatechange?.(5);
    });

  it('tears the old session down before the reconnect opens a new one', async () => {
    const events: string[] = [];
    apiMock.api.post.mockImplementation(async () => {
      events.push('post');
      return { data: connectResult };
    });
    reportDisconnect(events);
    vi.spyOn(guac.FakeKeyboard.prototype, 'reset').mockImplementation(() => {
      events.push('reset');
    });
    const pane = createRef<DesktopPaneHandle>();
    const onStateChange = vi.fn();
    render(<DesktopPane ref={pane} workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    const first = guac.instances[0];
    act(() => first.showFrame());
    onStateChange.mockClear();

    act(() => pane.current!.reconnect());

    // The old client's own DISCONNECTED must not outlive the new attempt.
    expect(onStateChange).toHaveBeenLastCalledWith('connecting');
    expect(first.onclipboard).toBeNull();
    await waitFor(() => expect(guac.instances).toHaveLength(2));
    expect(events).toEqual(['post', 'reset', 'disconnect', 'post']);
    expect(onStateChange.mock.calls).toEqual([['connecting']]);
  });

  it('never reports its own teardown under StrictMode, so the pane keeps connecting', async () => {
    const events: string[] = [];
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    reportDisconnect(events);
    const onStateChange = vi.fn();
    render(
      <StrictMode>
        <DesktopPane workspaceId="w1" onStateChange={onStateChange} />
      </StrictMode>,
    );
    await waitFor(() => expect(guac.keyboards.length).toBeGreaterThan(0));
    await act(async () => {});

    // Dev StrictMode remounts the viewer once: its throwaway client is
    // closed (one disposable extra tunnel), silently.
    expect(events).toHaveLength(guac.instances.length - 1);
    expect(onStateChange).not.toHaveBeenCalledWith('disconnected');
    expect(onStateChange).toHaveBeenLastCalledWith('connecting');
    expect(screen.queryByText('connect.disconnected')).toBeNull();
    act(() => guac.instances.at(-1)!.showFrame());
    expect(onStateChange).toHaveBeenLastCalledWith('connected');
  });

  it('still reports a disconnect from the live session while mounted', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));

    act(() => guac.instances[0].onstatechange?.(5));

    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
  });

  // Guacamole.Client never watches its tunnel: without the viewer's
  // handler a closed socket leaves the client CONNECTED.
  const closeTunnelWhenConnected = async (error: boolean) => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    reportDisconnect([]);
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    act(() => guac.instances[0].showFrame());
    expect(onStateChange).toHaveBeenLastCalledWith('connected');

    act(() => {
      const { tunnel } = guac.instances[0];
      if (error) tunnel.onerror?.({ code: 0x0207 });
      // Guacamole.Tunnel.State.CLOSED
      tunnel.onstatechange?.(2);
    });
    return onStateChange;
  };

  it('reports a socket dropped under a connected client as failed', async () => {
    // What the library does when the socket dies without an instruction
    // (proxy gone, network drop; wwt sends no close frame): the browser
    // reports 1006, the tunnel errors with UPSTREAM_NOT_FOUND, then closes.
    const onStateChange = await closeTunnelWhenConnected(true);

    expect(onStateChange).toHaveBeenLastCalledWith('failed');
    expect(screen.getByText('connect.failed')).toBeTruthy();
  });

  it('reports a tunnel that closed without any error as a disconnect', async () => {
    const onStateChange = await closeTunnelWhenConnected(false);

    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
    expect(screen.getByText('connect.disconnected')).toBeTruthy();
  });

  it('keeps a client error as failed although the library then disconnects', async () => {
    // guacamole-common-js calls onerror, then disconnect(), which reports
    // DISCONNECTED synchronously: that must not overwrite `failed`.
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    reportDisconnect([]);
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));

    act(() => {
      guac.instances[0].onerror?.({ code: 0x0203 });
      guac.instances[0].disconnect();
    });

    expect(onStateChange).toHaveBeenLastCalledWith('failed');
    expect(onStateChange).not.toHaveBeenCalledWith('disconnected');
  });

  const failWith = async (code: number) => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    const onUpstreamUnreachable = vi.fn();
    render(
      <DesktopPane
        workspaceId="w1"
        onStateChange={onStateChange}
        onUpstreamUnreachable={onUpstreamUnreachable}
      />,
    );
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    act(() => guac.instances[0].onerror?.({ code }));
    expect(onStateChange).toHaveBeenLastCalledWith('failed');
    return onUpstreamUnreachable;
  };

  // UPSTREAM_TIMEOUT, UPSTREAM_NOT_FOUND: the host did not answer guacd.
  it.each([0x0202, 0x0207])('reports guacd status %i as an unreachable upstream', async (code) => {
    expect(await failWith(code)).toHaveBeenCalledTimes(1);
  });

  // SUCCESS, UPSTREAM_ERROR, UPSTREAM_UNAVAILABLE, SESSION_CONFLICT,
  // SESSION_TIMEOUT, SESSION_CLOSED, and a code nobody knows: the host
  // answered, or the session simply ended.
  it.each([0x0000, 0x0203, 0x0208, 0x0209, 0x020a, 0x020b, 0x0300])(
    'reports guacd status %i as failed, not as an unreachable upstream',
    async (code) => {
      expect(await failWith(code)).not.toHaveBeenCalled();
    },
  );

  // A restarted viewer would reopen the tunnel on the token it already
  // spent, with no fresh /connect.
  it('keeps the live session when the unreachable callback changes identity', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const disconnect = vi.spyOn(guac.FakeClient.prototype, 'disconnect');
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<DesktopPane workspaceId="w1" onUpstreamUnreachable={first} />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));

    rerender(<DesktopPane workspaceId="w1" onUpstreamUnreachable={second} />);

    expect(guac.instances).toHaveLength(1);
    expect(disconnect).not.toHaveBeenCalled();
    act(() => guac.instances[0].onerror?.({ code: 0x0207 }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps a tunnel error as failed when the tunnel then closes', async () => {
    // A refusal before the WebSocket upgrade: onerror, then CLOSED.
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    reportDisconnect([]);
    const onStateChange = vi.fn();
    const onUpstreamUnreachable = vi.fn();
    render(
      <DesktopPane
        workspaceId="w1"
        onStateChange={onStateChange}
        onUpstreamUnreachable={onUpstreamUnreachable}
      />,
    );
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));

    act(() => {
      // The library's own code for a socket the browser closed (1006):
      // it says nothing about the desktop host.
      guac.instances[0].tunnel.onerror?.({ code: 0x0207 });
      guac.instances[0].tunnel.onstatechange?.(2);
    });

    expect(onStateChange).toHaveBeenLastCalledWith('failed');
    expect(onStateChange).not.toHaveBeenCalledWith('disconnected');
    expect(onUpstreamUnreachable).not.toHaveBeenCalled();
  });

  it('primes the desktop with the local clipboard once connected', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: vi.fn().mockResolvedValue('local'), writeText: vi.fn() },
      configurable: true,
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const sendText = vi.spyOn(guac.FakeStringWriter.prototype, 'sendText');
    try {
      render(<DesktopPane workspaceId="w1" />);
      await waitFor(() => expect(guac.keyboards).toHaveLength(1));
      expect(sendText).not.toHaveBeenCalled();

      await act(async () => guac.instances[0].showFrame());

      expect(sendText).toHaveBeenCalledWith('local');
    } finally {
      // @ts-expect-error -- drop the own property, back to jsdom's (none)
      delete navigator.clipboard;
    }
  });

  it('sends the overlay clipboard text even when it repeats the last send', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const pane = createRef<DesktopPaneHandle>();
    render(<DesktopPane ref={pane} workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const createStream = vi.spyOn(guac.instances[0], 'createClipboardStream');

    pane.current!.sendClipboard('again');
    pane.current!.sendClipboard('again');

    expect(createStream).toHaveBeenCalledTimes(2);
  });

  it('focuses the pane on a click into the desktop', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.mice).toHaveLength(1));
    const pane = screen.getByRole('application');
    expect(document.activeElement).not.toBe(pane);

    guac.mice[0].onmousedown!(new guac.FakeMouse.State(0, 0, true));

    expect(document.activeElement).toBe(pane);
  });

  it('leaves no live mouse handlers on the display host after a reconnect or unmount', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const pane = createRef<DesktopPaneHandle>();
    const { unmount } = render(<DesktopPane ref={pane} workspaceId="w1" />);
    await waitFor(() => expect(guac.mice).toHaveLength(1));
    const unbound = (m: (typeof guac.mice)[number]) =>
      [m.onmousedown, m.onmouseup, m.onmousemove].every((h) => h === null);

    act(() => pane.current!.reconnect());
    await waitFor(() => expect(guac.mice).toHaveLength(2));
    expect(unbound(guac.mice[0])).toBe(true);
    expect(unbound(guac.mice[1])).toBe(false);

    unmount();
    expect(unbound(guac.mice[1])).toBe(true);
  });

  it('releases the keys, then disconnects, then empties the display host on unmount', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const events: string[] = [];
    const { container, unmount } = render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const client = guac.instances[0];
    vi.spyOn(guac.keyboards[0], 'reset').mockImplementation(() => events.push('reset'));
    vi.spyOn(client, 'disconnect').mockImplementation(() => {
      // The clipboard bridge is already detached when the client goes.
      events.push(client.onclipboard === null ? 'disconnect' : 'disconnect-attached');
    });
    const host = container.querySelector('[role=application] > div')!;
    expect(host.childElementCount).toBe(1);

    unmount();

    expect(events).toEqual(['reset', 'disconnect']);
    expect(host.childElementCount).toBe(0);
  });

  it('never mounts a session whose /connect answered after a newer attempt', async () => {
    const answers: ((v: { data: ConnectResult }) => void)[] = [];
    apiMock.api.post.mockImplementation(
      () => new Promise<{ data: unknown }>((resolve) => answers.push(resolve)),
    );
    const disconnect = vi.spyOn(guac.FakeClient.prototype, 'disconnect');
    const pane = createRef<DesktopPaneHandle>();
    render(<DesktopPane ref={pane} workspaceId="w1" />);
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => pane.current!.reconnect());
    await waitFor(() => expect(answers).toHaveLength(2));

    await act(async () => answers[1]({ data: { ...connectResult, sessionId: 'new' } }));
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    await act(async () => answers[0]({ data: { ...connectResult, sessionId: 'stale' } }));

    // The live session survives the stale answer, which mounts nothing.
    expect(guac.instances).toHaveLength(1);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('mounts nothing when unmounted before /connect answers', async () => {
    let answer!: (v: { data: ConnectResult }) => void;
    apiMock.api.post.mockImplementation(
      () => new Promise<{ data: unknown }>((resolve) => (answer = resolve)),
    );
    const { unmount } = render(<DesktopPane workspaceId="w1" />);
    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalled());

    unmount();
    await act(async () => answer({ data: connectResult }));

    expect(guac.instances).toHaveLength(0);
  });

  it('stays connecting until the first frame is drawn', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    const client = guac.instances[0];

    // The library's CONNECTED, then a keep-alive of a desktop without a size.
    act(() => client.onstatechange?.(3));
    act(() => client.onsync?.());
    client.display.decoding = true;
    act(() => client.showFrame());
    act(() => client.showFrame());
    expect(onStateChange).toHaveBeenLastCalledWith('connecting');

    onStateChange.mockClear();
    act(() => client.display.draw());
    expect(onStateChange.mock.calls).toEqual([['connected']]);
  });

  // A static desktop sends one frame, then nothing: its size is still 0 when
  // that frame's sync arrives, as long as an image is being decoded.
  it('connects on a single frame whose image is still being decoded', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    const client = guac.instances[0];
    client.display.decoding = true;

    act(() => client.showFrame());
    expect(client.display.getWidth()).toBe(0);
    act(() => client.display.draw());

    expect(onStateChange).toHaveBeenLastCalledWith('connected');
  });

  it('does not come back to life on a frame drawn after the session ended', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const onStateChange = vi.fn();
    render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(guac.instances).toHaveLength(1));
    const client = guac.instances[0];
    client.display.decoding = true;
    act(() => client.showFrame());
    act(() => client.onerror?.({ code: 0x0203 }));
    act(() => client.display.draw());
    expect(onStateChange).toHaveBeenLastCalledWith('failed');
  });

  it('shows the display host only once connected, and focuses the pane on autoFocus', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    // eslint-disable-next-line jsx-a11y/no-autofocus -- the prop under test
    render(<DesktopPane workspaceId="w1" autoFocus />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const pane = screen.getByRole('application');
    const host = pane.firstElementChild!;

    // Until then the pane is no Tab stop: it would keep the loader's Back
    // out of reach.
    expect(pane.tabIndex).toBe(-1);
    expect(document.activeElement).not.toBe(pane);
    expect(host.className).toBe('hidden');
    act(() => guac.instances[0].showFrame());
    expect(pane.tabIndex).toBe(0);
    expect(document.activeElement).toBe(pane);
    expect(host.className).toBe('h-full w-full');
  });

  it('routes the handle to the live guacamole session', async () => {
    apiMock.api.post.mockResolvedValue({ data: connectResult });
    const sendMessage = vi.spyOn(guac.FakeTunnel.prototype, 'sendMessage');
    const disconnect = vi.spyOn(guac.FakeClient.prototype, 'disconnect');
    const pane = createRef<DesktopPaneHandle>();
    render(<DesktopPane ref={pane} workspaceId="w1" />);
    await waitFor(() => expect(guac.keyboards).toHaveLength(1));
    const stream = { sendBlob: vi.fn(), sendEnd: vi.fn() };
    const createStream = vi
      .spyOn(guac.instances[0], 'createClipboardStream')
      .mockReturnValue(stream);

    pane.current!.setClipboard('paste', false);
    pane.current!.sendClipboard('to desktop');
    pane.current!.disconnect();

    expect(sendMessage).toHaveBeenCalledWith('', 'waas-clipboard', 'paste', '0');
    expect(createStream).toHaveBeenCalledWith('text/plain');
    expect(disconnect).toHaveBeenCalledOnce();
    // The overlay's Files section addresses the session's waas-agent.
    expect(pane.current!.readSessionId()).toBe('s1');
  });
});

describe('DesktopPane kasmvnc (KasmVNC client in an iframe)', () => {
  // wwt answering the session cookie, which the viewer sets first.
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const renderKasm = async (
    capabilities: SessionCapabilities = {
      clipboardCopy: true,
      clipboardPaste: true,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    },
    autoFocus = false,
    connectionToken = 'tok',
  ) => {
    apiMock.api.post.mockResolvedValue({
      data: { sessionId: 's1', connectionToken, protocol: 'kasmvnc', capabilities },
    });
    const pane = createRef<DesktopPaneHandle>();
    const onStateChange = vi.fn();
    const ui = (sound?: boolean) => (
      <DesktopPane
        ref={pane}
        workspaceId="w1"
        onStateChange={onStateChange}
        sound={sound}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the prop under test
        autoFocus={autoFocus}
      />
    );
    const { container, rerender: again } = render(ui());
    const rerender = (sound: boolean) => again(ui(sound));
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    // The iframe is in the DOM at commit, before the viewer's passive
    // effect (its message listener, its cookie timer) has run: settle it,
    // or the first client message can be dispatched to nobody.
    await act(async () => {});
    const frame = container.querySelector('iframe')!;
    // What the session's wrapper page posts (the iframe's own window).
    const fromFrame = (data: unknown, opts: { source?: Window; origin?: string } = {}) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: opts.source ?? frame.contentWindow,
            origin: opts.origin ?? window.location.origin,
          }),
        );
      });
    // A message of the KasmVNC client, as the wrapper page relays it.
    const fromClient = (
      data: { action: string; value?: unknown },
      opts?: { source?: Window; origin?: string },
    ) => fromFrame({ waas: 'client', ...data }, opts);
    // The served vnc.html, as the wrapper page reports it.
    const loadClient = () => fromFrame({ waas: 'ready' });
    // The client connected, then the desktop's first frame.
    const connect = () => {
      fromClient({ action: 'connection_state', value: 'connected' });
      fromFrame({ waas: 'frame' });
    };
    return {
      pane,
      onStateChange,
      container,
      frame,
      fromFrame,
      fromClient,
      loadClient,
      connect,
      rerender,
    };
  };

  it("sets the session cookie, then loads the wrapper page of the session's kasmvnc route with the client's settings and no token", async () => {
    const { frame } = await renderKasm();
    expect(fetchMock.mock.calls).toEqual([
      ['/p/kasmvnc/s1/waas/session?token=tok', expect.anything()],
    ]);
    expect(new URL(frame.src).pathname).toBe('/p/kasmvnc/s1/waas/frame');
    // The page's URL never carries the token.
    expect(frame.src).not.toContain('tok');
    const q = new URL(frame.src).searchParams;
    expect(q.get('autoconnect')).toBe('1');
    // The last connection wins: the evicted client must not take it back.
    expect(q.get('reconnect')).toBe('0');
    // The client's own 20-minute idle cut is pushed out of reach (it has
    // no "never"): idleness is the pane's, and only under a policy.
    expect(q.get('idle_disconnect')).toBe('525600');
    expect(q.get('resize')).toBe('remote');
    expect(q.get('clipboard_up')).toBe('1');
    expect(q.get('clipboard_down')).toBe('1');
    expect(q.get('clipboard_seamless')).toBe('1');
    // The client WebSocket, in the same subtree. KasmVNC prefixes this
    // with the origin root itself: no leading slash.
    expect(q.get('path')).toBe('p/kasmvnc/s1/websockify');
    // Pinned: a stored client preference must not turn lossless on.
    expect(q.get('video_quality')).toBe('2');
  });

  it('keeps the native sidebar query absent by default', async () => {
    const { frame } = await renderKasm();
    expect(new URL(frame.src).searchParams.has('show_control_bar')).toBe(false);
  });

  it('shows the native sidebar only on template opt-in', async () => {
    const { frame } = await renderKasm({
      extras: { showSidebar: 'true' },
      clipboardCopy: false,
      clipboardPaste: false,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    });
    const q = new URL(frame.src).searchParams;
    expect(q.get('show_control_bar')).toBe('1');
    // With its control bar the client has a default per browser: off in
    // Firefox, which asks the user to confirm each read of the clipboard.
    expect(q.has('clipboard_seamless')).toBe(false);
  });

  it("tells the wrapper page whether the session's sound is on, for the client's bell", async () => {
    const { frame, loadClient, rerender } = await renderKasm();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const told = (on: boolean) => {
      expect(post).toHaveBeenCalledWith({ waas: 'bell', on }, window.location.origin);
      post.mockClear();
    };
    loadClient();
    told(false);
    rerender(true);
    told(true);
    rerender(false);
    told(false);
  });

  it('ignores the native fullscreen message without the template opt-in', async () => {
    const { fromClient } = await renderKasm();
    const restore = (target: object, key: string, value: unknown) => {
      const current = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true });
      return () =>
        current ? Object.defineProperty(target, key, current) : Reflect.deleteProperty(target, key);
    };
    const activation = { isActive: true };
    const enter = vi.fn(async () => {});
    const clean = [
      restore(navigator, 'userActivation', activation),
      restore(document, 'fullscreenEnabled', true),
      restore(document.documentElement, 'requestFullscreen', enter),
    ];
    try {
      fromClient({ action: 'fullscreen', value: 'Fullscreen clicked' });
      expect(enter).not.toHaveBeenCalled();
    } finally {
      clean.reverse().forEach((fn) => fn());
    }
  });

  it('honors native fullscreen only from the opted-in iframe and a user gesture', async () => {
    const { fromClient } = await renderKasm({
      extras: { showSidebar: 'true' },
      clipboardCopy: false,
      clipboardPaste: false,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    });
    const restore = (target: object, key: string, value: unknown) => {
      const current = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true });
      return () =>
        current ? Object.defineProperty(target, key, current) : Reflect.deleteProperty(target, key);
    };
    const activation = { isActive: false };
    const enter = vi.fn(async () => {});
    const exit = vi.fn(async () => {});
    const clean = [
      restore(navigator, 'userActivation', activation),
      restore(document, 'fullscreenEnabled', true),
      restore(document, 'exitFullscreen', exit),
      restore(document.documentElement, 'requestFullscreen', enter),
    ];
    try {
      const message = { action: 'fullscreen', value: 'Fullscreen clicked' };
      fromClient(message);
      expect(enter).not.toHaveBeenCalled();
      activation.isActive = true;
      fromClient(message, { origin: 'https://other.invalid' });
      fromClient(message, { source: window });
      expect(enter).not.toHaveBeenCalled();
      fromClient(message);
      expect(enter).toHaveBeenCalledOnce();
      clean.push(restore(document, 'fullscreenElement', document.documentElement));
      fromClient(message);
      expect(exit).toHaveBeenCalledOnce();
    } finally {
      clean.reverse().forEach((fn) => fn());
    }
  });

  it('fails at once when wwt refuses the token, without loading anything', async () => {
    fetchMock.mockImplementation(async () => new Response('no', { status: 401 }));
    apiMock.api.post.mockResolvedValue({
      data: { sessionId: 's1', connectionToken: 'tok', protocol: 'kasmvnc' },
    });
    const onStateChange = vi.fn();
    const { container } = render(<DesktopPane workspaceId="w1" onStateChange={onStateChange} />);
    await waitFor(() => expect(onStateChange).toHaveBeenLastCalledWith('failed'));
    expect(container.querySelector('iframe')).toBeNull();
  });

  it("drives the pane state from the client connection_state and the desktop's first frame, not from onLoad", async () => {
    const { onStateChange, container, fromFrame, fromClient, loadClient } = await renderKasm();

    loadClient();
    expect(onStateChange).not.toHaveBeenCalledWith('connected');

    // Connected, but nothing to show yet: the loader stays.
    fromClient({ action: 'connection_state', value: 'connected' });
    expect(onStateChange).not.toHaveBeenCalledWith('connected');
    expect(screen.getByText('connect.connecting')).toBeTruthy();
    fromFrame({ waas: 'frame' });
    expect(onStateChange).toHaveBeenLastCalledWith('connected');

    // The client's own auto-reconnect is transient: back to connecting.
    fromClient({ action: 'connection_state', value: 'reconnecting' });
    expect(onStateChange).toHaveBeenLastCalledWith('connecting');

    // 'disconnected' is final: the iframe goes, the session is over.
    fromClient({ action: 'connection_state', value: 'disconnected' });
    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('shows the desktop 10 s after the connection when no first frame is told', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { onStateChange, fromClient } = await renderKasm();
      fromClient({ action: 'connection_state', value: 'connected' });
      // A connection lost in the meantime takes its wait with it.
      fromClient({ action: 'connection_state', value: 'reconnecting' });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(onStateChange).not.toHaveBeenCalledWith('connected');

      fromClient({ action: 'connection_state', value: 'connected' });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(onStateChange).toHaveBeenLastCalledWith('connected');
    } finally {
      vi.useRealTimers();
    }
  });

  // Files and sound ride the agent route's own cookie: left to expire,
  // they die a few minutes into the session.
  it.each(['fileUpload', 'fileDownload', 'audioPlayback', 'microphone'] as const)(
    "also re-sets the agent route's cookie on a session granted %s",
    async (grant) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const exp = Math.floor(Date.now() / 1000) + 600;
        const token = `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.s`;
        const none = {
          clipboardCopy: true,
          clipboardPaste: true,
          fileUpload: false,
          fileDownload: false,
          audioPlayback: false,
          microphone: false,
        };
        await renderKasm({ ...none, [grant]: true }, false, token);
        apiMock.api.post.mockClear();
        fetchMock.mockClear();

        await vi.advanceTimersByTimeAsync(301_000);
        expect(apiMock.api.post).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
          `/p/kasmvnc/s1/waas/session?token=${encodeURIComponent(token)}`,
          `/p/agent/s1/waas/session?token=${encodeURIComponent(token)}`,
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('re-sets the session cookie at half the token life while the session is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // A token good for 10 minutes: the first refresh is due at 5.
      const exp = Math.floor(Date.now() / 1000) + 600;
      const token = `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.s`;
      const { container, fromClient } = await renderKasm(undefined, false, token);
      apiMock.api.post.mockClear();
      fetchMock.mockClear();

      // Seconds of slack either side: exp is whole seconds and the fake
      // clock also follows real time.
      await vi.advanceTimersByTimeAsync(295_000);
      expect(apiMock.api.post).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(apiMock.api.post).toHaveBeenCalledWith('/api/v1/workspaces/w1/sessions/s1/token');
      expect(fetchMock).toHaveBeenCalledWith(
        `/p/kasmvnc/s1/waas/session?token=${encodeURIComponent(token)}`,
        expect.anything(),
      );

      // No agent right on this session: its route is left alone.
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // The session is over: no more refreshes.
      fromClient({ action: 'connection_state', value: 'disconnected' });
      expect(container.querySelector('iframe')).toBeNull();
      apiMock.api.post.mockClear();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(apiMock.api.post).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the iframe visible while connecting (the client focuses itself on connect)', async () => {
    const { frame } = await renderKasm();

    expect(frame.className).not.toContain('invisible');
    expect(getComputedStyle(frame).visibility).not.toBe('hidden');
    expect(screen.getByText('connect.connecting')).toBeTruthy();
  });

  it('focuses the iframe on the first frame when autoFocus is set', async () => {
    const { frame, connect } = await renderKasm(undefined, true);

    connect();
    expect(document.activeElement).toBe(frame);

    // A desktop repeating the message does not take the keyboard back.
    const elsewhere = document.body.appendChild(document.createElement('button'));
    elsewhere.focus();
    connect();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('takes a connection_state that is no state of the client for nothing', async () => {
    const { onStateChange, fromClient } = await renderKasm();
    onStateChange.mockClear();
    for (const value of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      fromClient({ action: 'connection_state', value });
    }
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it('counts the input the wrapper page reports as activity', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const { onStateChange, frame, fromFrame, connect, loadClient } = await renderKasm({
        clipboardCopy: true,
        clipboardPaste: true,
        fileUpload: false,
        fileDownload: false,
        audioPlayback: false,
        microphone: false,
        idleDisconnectSeconds: 300,
      });
      loadClient();
      connect();

      await act(() => vi.advanceTimersByTimeAsync(250_000));
      expect(screen.getByRole('alert')).toBeTruthy();
      fromFrame({ waas: 'active' });
      expect(screen.queryByRole('alert')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(250_000));
      expect(onStateChange).toHaveBeenLastCalledWith('connected');

      // The stay button hands the keyboard back to the iframe: its page
      // passes it on to the client.
      const stay = screen.getByRole('button', { name: 'connect.idleStay' });
      stay.focus();
      const blur = vi.spyOn(stay, 'blur');
      fireEvent.click(stay);
      expect(document.activeElement).toBe(frame);
      // Without it Firefox sends the keys nowhere.
      expect(blur).toHaveBeenCalledOnce();

      await act(() => vi.advanceTimersByTimeAsync(301_000));
      expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
      expect(screen.getByText('connect.idleTimeout')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the session on idle_session_timeout', async () => {
    const { onStateChange, container, fromClient } = await renderKasm();

    fromClient({ action: 'idle_session_timeout', value: 'Idle session timeout exceeded' });

    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByText('connect.idleTimeout')).toBeTruthy();
    expect(screen.queryByText('connect.openedElsewhere')).toBeNull();
  });

  it('reports exhausted retries as a plain disconnect, not as idle', async () => {
    const { fromClient } = await renderKasm();

    // The client's order once auto-reconnect gave up.
    fromClient({ action: 'connection_state', value: 'disconnected' });
    fromClient({ action: 'idle_session_timeout', value: 'Idle session timeout exceeded' });

    expect(screen.getByText('connect.disconnected')).toBeTruthy();
    expect(screen.getByText('connect.openedElsewhere')).toBeTruthy();
  });

  it('ignores messages from another window or another origin', async () => {
    const { onStateChange, fromFrame } = await renderKasm();

    fromFrame({ waas: 'frame' }, { source: window });
    fromFrame({ waas: 'frame' }, { origin: 'https://evil.example' });

    expect(onStateChange).not.toHaveBeenCalledWith('connected');
  });

  it('fails when the wrapper page did not find the client (an error page in its place)', async () => {
    const { onStateChange, container, fromFrame } = await renderKasm();

    fromFrame({ waas: 'failed' });

    expect(onStateChange).toHaveBeenLastCalledWith('failed');
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('fails when the iframe loaded a page that says nothing (wwt or ingress error page)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { onStateChange, container, frame } = await renderKasm();
      fireEvent.load(frame);
      await act(() => vi.advanceTimersByTimeAsync(2_900));
      expect(container.querySelector('iframe')).not.toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(onStateChange).toHaveBeenLastCalledWith('failed');
      expect(container.querySelector('iframe')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a session whose wrapper page answered, however long the desktop takes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { onStateChange, frame, loadClient } = await renderKasm();
      // Either order: the page's answer and the iframe's load are two tasks.
      fireEvent.load(frame);
      loadClient();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(onStateChange).not.toHaveBeenCalledWith('failed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('delegates to the iframe the clipboard directions the policy grants and the extra displays, nothing else', async () => {
    const none = { fileUpload: false, fileDownload: false, audioPlayback: true, microphone: true };
    const both = await renderKasm({ ...none, clipboardCopy: true, clipboardPaste: true });
    expect(both.frame.getAttribute('allow')).toBe(
      'clipboard-read; clipboard-write; window-management; keyboard-map; screen-wake-lock',
    );
    cleanup();
    const copy = await renderKasm({ ...none, clipboardCopy: true, clipboardPaste: false });
    expect(copy.frame.getAttribute('allow')).toBe(
      'clipboard-write; window-management; keyboard-map; screen-wake-lock',
    );
  });

  it('cues the playback link on a click in the desktop (enable_audio)', async () => {
    const { fromClient } = await renderKasm();
    const gesture = vi.fn();
    window.addEventListener(DESKTOP_GESTURE, gesture);
    try {
      fromClient({ action: 'enable_audio' });
      expect(gesture).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(DESKTOP_GESTURE, gesture);
    }
  });

  it.each([true, false])('relays clipboardrx only when copy is allowed (%s)', async (allowed) => {
    const { pane, fromClient } = await renderKasm({
      clipboardCopy: allowed,
      clipboardPaste: true,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    });

    fromClient({ action: 'clipboardrx', value: 'from desktop' });

    expect(pane.current!.readRemoteClipboard()).toBe(allowed ? 'from desktop' : '');
  });

  it("hands the user's key remap to the wrapper page, at each load of the client and at each edit", async () => {
    const remap = (keyRemap: Record<string, string>) =>
      act(() => useAuthStore.setState({ user: { id: 'u1', preferences: { keyRemap } } as User }));
    remap({ '0xffe7': '0xffe3' });
    try {
      const { frame, loadClient } = await renderKasm();
      const post = vi.spyOn(frame.contentWindow!, 'postMessage');
      const told = (table: Record<string, string>) => {
        expect(post).toHaveBeenCalledWith({ waas: 'remap', table }, window.location.origin);
        post.mockClear();
      };
      loadClient();
      told({ '0xffe7': '0xffe3' });
      remap({ '0x61': '0x62' });
      told({ '0x61': '0x62' });
      remap({});
      told({});
    } finally {
      useAuthStore.setState({ user: null });
    }
  });

  it.each([true, false])('sends clipboardsnd only when paste is allowed (%s)', async (allowed) => {
    const { pane, frame } = await renderKasm({
      clipboardCopy: true,
      clipboardPaste: allowed,
      fileUpload: false,
      fileDownload: false,
      audioPlayback: false,
      microphone: false,
    });
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');

    pane.current!.sendClipboard('to desktop');

    if (allowed) {
      expect(post).toHaveBeenCalledWith(
        { waas: 'clipboard', text: 'to desktop' },
        window.location.origin,
      );
    } else {
      expect(post).not.toHaveBeenCalled();
    }
  });

  it('reconnect after a final disconnect opens a fresh session', async () => {
    const { pane, onStateChange, container, fromClient } = await renderKasm();
    fromClient({ action: 'connection_state', value: 'disconnected' });
    expect(container.querySelector('iframe')).toBeNull();

    act(() => pane.current!.reconnect());
    expect(onStateChange).toHaveBeenLastCalledWith('connecting');

    await waitFor(() => expect(apiMock.api.post).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
  });

  it('replays the two shortcuts the wrapper page names on the portal window, and no other key', async () => {
    const { fromFrame } = await renderKasm();
    const keys: string[] = [];
    const onKey = (e: KeyboardEvent) =>
      keys.push(`${e.ctrlKey && e.altKey ? 'Ctrl+Alt+' : ''}${e.key}`);
    window.addEventListener('keydown', onKey);
    try {
      fromFrame({ waas: 'key', key: 'menu' });
      fromFrame({ waas: 'key', key: 'escape' });
      // No other key is replayed.
      fromFrame({ waas: 'key', key: 'a' });
      fromFrame({ waas: 'key', key: 'Enter', ctrlKey: true });
      fromFrame({ waas: 'key', key: 'menu' }, { source: window });
      fromFrame({ waas: 'key', key: 'menu' }, { origin: 'https://evil.example' });
      expect(keys).toEqual(['Ctrl+Alt+m', 'Escape']);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('tells the wrapper page which shortcuts it takes, so that the desktop keeps them otherwise', async () => {
    const { frame, loadClient } = await renderKasm();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const told = (menu: boolean, escape: boolean) =>
      expect(post).toHaveBeenLastCalledWith({ waas: 'keys', menu, escape }, window.location.origin);
    const Surface = () => {
      useEscape(true, () => {});
      return null;
    };
    const Menu = () => {
      useMenuShortcut(() => {});
      return null;
    };

    // A pane without a session menu (the split view): Ctrl+Alt+M is the
    // desktop's.
    loadClient();
    told(false, false);
    const surface = render(<Surface />);
    told(false, true);
    const menu = render(<Menu />);
    told(true, true);
    surface.unmount();
    told(true, false);
    menu.unmount();
    told(false, false);
  });

  it('routes the handle to the live kasm session, and disconnect ends it', async () => {
    const { pane, onStateChange, container } = await renderKasm();
    expect(pane.current!.readSessionId()).toBe('s1');

    act(() => pane.current!.disconnect());

    expect(onStateChange).toHaveBeenLastCalledWith('disconnected');
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByText('connect.disconnected')).toBeTruthy();
    expect(pane.current!.readSessionId()).toBeNull();
  });

  it('tears the iframe session down before the reconnect opens a new one', async () => {
    const { pane, onStateChange, container, frame, connect } = await renderKasm();
    connect();
    onStateChange.mockClear();
    const events: string[] = [];
    const remove = window.removeEventListener.bind(window);
    vi.spyOn(window, 'removeEventListener').mockImplementation((...args) => {
      if (args[0] === 'message') events.push('unlisten');
      remove(...args);
    });
    apiMock.api.post.mockImplementation(async () => {
      events.push(frame.isConnected ? 'post-with-old-iframe' : 'post');
      return { data: { sessionId: 's2', connectionToken: 'tok', protocol: 'kasmvnc' } };
    });

    act(() => pane.current!.reconnect());

    expect(onStateChange).toHaveBeenLastCalledWith('connecting');
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    expect(events).toEqual(['unlisten', 'post']);
    expect(onStateChange.mock.calls).toEqual([['connecting']]);
    expect(pane.current!.readSessionId()).toBe('s2');
  });

  it('refreshes the cookie no faster than every 30 s, and stops once the pane is gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // 'tok' carries no readable exp: only the floor paces the loop.
      await renderKasm();
      const refreshes = () =>
        apiMock.api.post.mock.calls.filter(([url]) => String(url).endsWith('/token')).length;
      expect(refreshes()).toBe(0);

      // 3 s of slack either side: the fake clock also follows real time.
      await vi.advanceTimersByTimeAsync(27_000);
      expect(refreshes()).toBe(0);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(refreshes()).toBe(1);
      await vi.advanceTimersByTimeAsync(26_000);
      expect(refreshes()).toBe(1);

      cleanup();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(refreshes()).toBe(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('schedules no further refresh when the pane goes while a refresh is in flight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await renderKasm();
      let answer!: (v: { data: unknown }) => void;
      apiMock.api.post.mockImplementation(
        () => new Promise<{ data: unknown }>((resolve) => (answer = resolve)),
      );
      apiMock.api.post.mockClear();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(apiMock.api.post).toHaveBeenCalledOnce();

      // Unmounted mid-refresh: its answer must not restart the loop.
      cleanup();
      // jsdom arms a (faked) frame timer on the DOM removal; left pending,
      // it fires on real time during the await below and skews the count.
      vi.runOnlyPendingTimers();
      const timers = vi.getTimerCount();
      await act(async () => answer({ data: { connectionToken: 'tok' } }));

      // Not even a dead timer is left behind.
      expect(vi.getTimerCount()).toBe(timers);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(apiMock.api.post).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('keeps one message listener and one cookie loop under StrictMode, reporting no teardown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      apiMock.api.post.mockResolvedValue({
        data: { sessionId: 's1', connectionToken: 'tok', protocol: 'kasmvnc' },
      });
      const onStateChange = vi.fn();
      const { container } = render(
        <StrictMode>
          <DesktopPane workspaceId="w1" onStateChange={onStateChange} />
        </StrictMode>,
      );
      await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
      await act(async () => {});

      expect(onStateChange).not.toHaveBeenCalledWith('disconnected');
      expect(onStateChange).toHaveBeenLastCalledWith('connecting');

      apiMock.api.post.mockClear();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(apiMock.api.post).toHaveBeenCalledOnce();

      // One live listener: a stale one would report the state twice.
      const frame = container.querySelector('iframe')!;
      onStateChange.mockClear();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { waas: 'frame' },
            source: frame.contentWindow,
            origin: window.location.origin,
          }),
        );
      });
      expect(onStateChange.mock.calls).toEqual([['connected']]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
