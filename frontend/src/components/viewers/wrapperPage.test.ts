// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The script of the wrapper page wwt serves, the other end of DesktopFrame.
import script from '../../../../wwt/internal/gateway/frame.js?raw';
import { ACTIVITY_EVENTS } from './activity';

const origin = window.location.origin;

/** A window of its own for each party: the portal above, the client below. */
const newFrame = (attrs: Record<string, string> = {}) => {
  const el = document.createElement('iframe');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return document.body.appendChild(el);
};

const setup = (marker = '#noVNC_container', attrs: Record<string, string> = {}) => {
  const portal = newFrame().contentWindow!;
  const toPortal = vi.spyOn(portal, 'postMessage').mockImplementation(() => {});
  const frame = newFrame({ id: 'client', 'data-ready': marker, ...attrs });
  const client = frame.contentWindow! as Window & typeof globalThis;
  // jsdom has no canvas contexts: the calls the clients draw with.
  const paint = vi.fn();
  class Context {
    constructor(readonly canvas: HTMLCanvasElement) {}
  }
  class Context2D extends Context {}
  class ContextGL extends Context {}
  for (const name of ['drawImage', 'fillRect', 'putImageData', 'clearRect'])
    Object.assign(Context2D.prototype, { [name]: paint });
  Object.assign(ContextGL.prototype, { drawArrays: paint });
  Object.assign(client, { CanvasRenderingContext2D: Context2D, WebGL2RenderingContext: ContextGL });
  /** A drawing call of the client on one of its canvases. */
  const draw = (canvas: HTMLCanvasElement, name: string, ...args: unknown[]) => {
    const context = new (name === 'drawArrays' ? ContextGL : Context2D)(canvas);
    (context as unknown as Record<string, (...a: unknown[]) => void>)[name](...args);
  };
  const listeners: [string, EventListener][] = [];
  const addEventListener = (type: string, fn: EventListener) => {
    listeners.push([type, fn]);
    window.addEventListener(type, fn);
  };
  // The page's globals: its parent is the portal's window.
  new Function('parent', 'addEventListener', script)(portal, addEventListener);
  const message = (data: unknown, source: Window, from = origin) =>
    window.dispatchEvent(new MessageEvent('message', { data, source, origin: from }));
  /** The client page as served: its marker element, then the load. */
  const loadClient = () => {
    const doc = frame.contentDocument!;
    doc.body.appendChild(doc.createElement('div')).id = 'noVNC_container';
    doc.body.appendChild(doc.createElement('script'));
    frame.dispatchEvent(new Event('load'));
  };
  const press = (init: KeyboardEventInit) => {
    const desktop = vi.fn();
    client.document.addEventListener('keydown', desktop);
    const ev = new client.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
    client.document.dispatchEvent(ev);
    client.document.removeEventListener('keydown', desktop);
    return { withheld: ev.defaultPrevented && desktop.mock.calls.length === 0 };
  };
  const stop = () => listeners.forEach(([type, fn]) => window.removeEventListener(type, fn));
  /** What was posted to the portal, the activity reports aside. */
  const posted = () => toPortal.mock.calls.filter(([msg]) => msg.waas !== 'active');
  return {
    portal,
    toPortal,
    posted,
    frame,
    client,
    paint,
    draw,
    message,
    loadClient,
    press,
    stop,
  };
};

describe('wrapper page script (wwt frame.js)', () => {
  let page: ReturnType<typeof setup>;
  /** The client reloading itself: the window of its next document, not loaded yet. */
  const nextClient = () => {
    const next = newFrame();
    const win = next.contentWindow! as Window & typeof globalThis;
    Object.defineProperty(page.frame, 'contentWindow', { get: () => win });
    Object.defineProperty(page.frame, 'contentDocument', { get: () => next.contentDocument });
    page.client.dispatchEvent(new Event('pagehide'));
    return win;
  };
  beforeEach(() => {
    page = setup();
  });
  afterEach(() => {
    page.stop();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it('says ready for the client page, to the portal origin only', () => {
    page.loadClient();
    expect(page.toPortal.mock.calls).toEqual([[{ waas: 'ready' }, origin]]);
  });

  it('says failed for a page without the client marker, and binds nothing on it', () => {
    page.frame.dispatchEvent(new Event('load'));
    expect(page.toPortal.mock.calls).toEqual([[{ waas: 'failed' }, origin]]);
    page.message({ waas: 'keys', menu: true, escape: true }, page.portal);
    expect(page.press({ key: 'm', ctrlKey: true, altKey: true }).withheld).toBe(false);
  });

  // A browser's own error page, or one of another origin: its window
  // refuses every call, and the portal must still be told.
  it('says failed for a page it cannot touch', () => {
    vi.spyOn(page.client, 'removeEventListener').mockImplementation(() => {
      throw new DOMException('cross-origin', 'SecurityError');
    });
    Object.defineProperty(page.frame, 'contentDocument', { get: () => null });
    page.frame.dispatchEvent(new Event('load'));
    expect(page.toPortal.mock.calls).toEqual([[{ waas: 'failed' }, origin]]);
  });

  describe("the desktop's first frame", () => {
    const frames = () => page.posted().filter(([msg]) => msg.waas === 'frame');
    /** A canvas of the client: KasmVNC's screen, unless put elsewhere. */
    const canvasIn = (parent: Element, id = '') => {
      const canvas = page.client.document.createElement('canvas');
      canvas.id = id;
      return parent.appendChild(canvas);
    };
    const screen = () =>
      canvasIn(page.client.document.getElementById('noVNC_container') as HTMLElement);
    const pixels = (...data: number[]) => ({ data: Uint8ClampedArray.from(data) });

    it.each([
      ['drawImage', {}],
      ['fillRect', 0],
      ['drawArrays', 0],
      ['putImageData', pixels(0, 0, 0, 255, 0, 9, 0, 255)],
    ])('is told once, when the KasmVNC client draws it with %s', (name, arg) => {
      const proto = page.client.CanvasRenderingContext2D.prototype;
      page.loadClient();
      const canvas = screen();
      expect(frames()).toEqual([]);
      page.draw(canvas, name, arg, 1, 2);
      page.draw(canvas, name, arg, 1, 2);
      expect(frames()).toEqual([[{ waas: 'frame' }, origin]]);
      // Every call went through, and the client has its own methods back.
      expect(page.paint.mock.calls).toEqual([
        [arg, 1, 2],
        [arg, 1, 2],
      ]);
      expect(proto.drawImage).toBe(page.paint);
    });

    it('is not what the client draws elsewhere, clears, or puts back while still black', () => {
      page.loadClient();
      const canvas = screen();
      page.draw(page.client.document.createElement('canvas'), 'drawImage', {});
      page.draw(canvasIn(page.client.document.body), 'drawImage', {}); // its cursor
      page.draw(canvas, 'clearRect', 0, 0, 1, 1);
      page.draw(canvas, 'putImageData', pixels(0, 0, 0, 255), 0, 0);
      expect(frames()).toEqual([]);
      page.draw(canvas, 'drawImage', {});
      expect(frames()).toHaveLength(1);
    });

    it('is told when it comes before the load event', () => {
      const container = page.client.document.createElement('div');
      container.id = 'noVNC_container';
      page.client.document.body.appendChild(container);
      page.draw(canvasIn(container), 'drawImage', {});
      expect(page.posted()).toEqual([[{ waas: 'frame' }, origin]]);
    });

    it('is told when the Selkies client draws it on its canvas, or hides that canvas behind its video', async () => {
      page.loadClient();
      const canvas = canvasIn(page.client.document.body, 'videoCanvas');
      canvas.style.display = 'block';
      canvasIn(page.client.document.body, 'videoWorkerCanvas').style.display = 'none';
      await Promise.resolve();
      expect(frames()).toEqual([]);
      canvas.style.display = 'none';
      await Promise.resolve();
      expect(frames()).toEqual([[{ waas: 'frame' }, origin]]);
      page.draw(canvas, 'drawImage', {});
      expect(frames()).toHaveLength(1);

      page.stop();
      document.body.replaceChildren();
      page = setup('script');
      page.loadClient();
      page.draw(canvasIn(page.client.document.body, 'videoCanvas'), 'drawImage', {});
      expect(frames()).toHaveLength(1);
    });

    it('is told again for the next document of the client', () => {
      page.loadClient();
      page.draw(screen(), 'drawImage', {});
      const next = page.client.document.implementation.createHTMLDocument();
      Object.defineProperty(page.frame, 'contentDocument', { get: () => next });
      page.loadClient();
      page.draw(canvasIn(next.getElementById('noVNC_container')!), 'drawImage', {});
      expect(frames()).toHaveLength(2);
    });
  });

  it('stops asking for the window of a client that never loads', () => {
    page.stop();
    document.body.replaceChildren();
    vi.useFakeTimers();
    page = setup();
    const bound = vi.spyOn(page.client, 'addEventListener');
    vi.advanceTimersByTime(1000);
    expect(bound).toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    bound.mockClear();
    vi.advanceTimersByTime(1000);
    expect(bound).not.toHaveBeenCalled();
  });

  it('tells the selkies client, which has no element of its own, by its scripts', () => {
    page.stop();
    document.body.replaceChildren();
    page = setup('script');
    page.frame.dispatchEvent(new Event('load'));
    expect(page.toPortal).toHaveBeenLastCalledWith({ waas: 'failed' }, origin);
    page.loadClient();
    expect(page.toPortal).toHaveBeenLastCalledWith({ waas: 'ready' }, origin);
  });

  it.each([
    ['menu', { key: 'm', ctrlKey: true, altKey: true }],
    ['menu', { key: 'M', ctrlKey: true, altKey: true }],
    ['escape', { key: 'Escape' }],
  ] as const)(
    'leaves the %s shortcut to the desktop unless the portal says it takes it',
    (key, init) => {
      const other = key === 'menu' ? 'escape' : 'menu';
      page.loadClient();
      page.toPortal.mockClear();
      // Nothing said yet, then the other shortcut only: the split view
      // has no session menu, and its desktops keep Ctrl+Alt+M.
      expect(page.press(init).withheld).toBe(false);
      page.message({ waas: 'keys', [other]: true }, page.portal);
      expect(page.press(init).withheld).toBe(false);
      expect(page.posted()).toEqual([]);

      page.message({ waas: 'keys', [key]: true }, page.portal);
      expect(page.press(init).withheld).toBe(true);
      expect(page.posted()).toEqual([[{ waas: 'key', key }, origin]]);

      // Not the client's to say, and taken back as given.
      page.message({ waas: 'keys', [key]: false }, page.client);
      expect(page.press(init).withheld).toBe(true);
      page.message({ waas: 'keys', [key]: false }, page.portal);
      expect(page.press(init).withheld).toBe(false);
    },
  );

  // Selkies: the client's script, run before the page's load event, takes
  // its keys on the window itself, in the capture phase.
  it("keeps a taken shortcut from the client's own listener on its window", () => {
    const desktop = vi.fn();
    page.client.addEventListener('keydown', desktop, true);
    page.loadClient();
    page.message({ waas: 'keys', menu: true, escape: true }, page.portal);

    expect(page.press({ key: 'Escape' }).withheld).toBe(true);
    expect(page.press({ key: 'm', ctrlKey: true, altKey: true }).withheld).toBe(true);
    expect(desktop).not.toHaveBeenCalled();
    page.press({ key: 'a' });
    expect(desktop).toHaveBeenCalledOnce();
  });

  it('talks to the portal wwt names, where the desktops have a hostname of their own', () => {
    page.stop();
    document.body.replaceChildren();
    const there = 'https://waas.example.com';
    page = setup('#noVNC_container', { 'data-portal': there });
    page.loadClient();
    expect(page.toPortal.mock.calls).toEqual([[{ waas: 'ready' }, there]]);

    // The page's own origin is the desktops': not the portal's any more.
    page.message({ waas: 'keys', escape: true }, page.portal);
    expect(page.press({ key: 'Escape' }).withheld).toBe(false);
    page.message({ waas: 'keys', escape: true }, page.portal, there);
    expect(page.press({ key: 'Escape' }).withheld).toBe(true);
    // The client is still on the page's origin.
    page.message({ action: 'connection_state', value: 'connected' }, page.client);
    expect(page.toPortal).toHaveBeenLastCalledWith(
      { waas: 'client', action: 'connection_state', value: 'connected' },
      there,
    );
  });

  it('never relays another key: what the user types stays in the desktop', () => {
    page.loadClient();
    page.message({ waas: 'keys', menu: true, escape: true }, page.portal);
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const init of [{ key: 'a' }, { key: 'm', ctrlKey: true }, { key: 'Enter' }]) {
      expect(page.press(init).withheld).toBe(false);
      vi.advanceTimersByTime(2000);
    }
    // Only that there was input, never which.
    expect(page.toPortal.mock.calls.slice(1)).toEqual(
      Array.from({ length: 3 }, () => [{ waas: 'active' }, origin]),
    );
  });

  it("counts as activity the pane's own list of events", () => {
    const list = /const ACTIVITY = (\[[^\]]*\]);/.exec(script)?.[1];
    expect(JSON.parse(list!.replaceAll("'", '"'))).toEqual(ACTIVITY_EVENTS);
  });

  it('reports activity once a second at most', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    page.loadClient();
    page.toPortal.mockClear();
    for (let i = 0; i < 50; i++) page.client.dispatchEvent(new Event('pointermove'));
    expect(page.toPortal.mock.calls).toEqual([[{ waas: 'active' }, origin]]);
    vi.advanceTimersByTime(1000);
    page.client.dispatchEvent(new Event('wheel'));
    expect(page.toPortal).toHaveBeenCalledTimes(2);
  });

  it("relays the client's listed messages only, from the client only", () => {
    page.loadClient();
    page.toPortal.mockClear();
    page.message({ action: 'connection_state', value: 'connected' }, page.client);
    page.message({ action: 'clipboardrx', value: 'text' }, page.client);
    page.message({ action: 'enable_audio', value: null }, page.client);
    // Not on the list, not a string, not from the client, not this origin.
    page.message({ action: 'terminate', value: 'x' }, page.client);
    page.message({ waas: 'key', key: 'menu' }, page.client);
    page.message({ action: 'clipboardrx', value: { evil: true } }, page.client);
    page.message({ action: 'connection_state', value: 'connected' }, window);
    page.message({ action: 'connection_state', value: 'connected' }, page.client, 'https://x.test');
    expect(page.toPortal.mock.calls).toEqual([
      [{ waas: 'client', action: 'connection_state', value: 'connected' }, origin],
      [{ waas: 'client', action: 'clipboardrx', value: 'text' }, origin],
      [{ waas: 'client', action: 'enable_audio', value: undefined }, origin],
      [{ waas: 'client', action: 'clipboardrx', value: undefined }, origin],
    ]);
  });

  it("hands the portal's clipboard text to the client, from the portal only", () => {
    page.loadClient();
    const toClient = vi.spyOn(page.client, 'postMessage').mockImplementation(() => {});
    page.message({ waas: 'clipboard', text: 'to desktop' }, page.portal);
    page.message({ waas: 'clipboard', text: 'forged' }, page.client);
    page.message({ waas: 'clipboard', text: 'forged' }, page.portal, 'https://x.test');
    page.message({ waas: 'clipboard', text: { not: 'text' } }, page.portal);
    expect(toClient.mock.calls).toEqual([
      [{ action: 'clipboardsnd', value: 'to desktop' }, origin],
    ]);
  });

  describe("the user's key remap (KasmVNC key messages)", () => {
    const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    /** A key as the KasmVNC client writes it: with its scancode, or plain. */
    const qemu = (keysym: number, down: 0 | 1) =>
      Uint8Array.of(255, 0, 0, down, ...be32(keysym), 0, 0, 0, 30);
    const plain = (keysym: number, down: 0 | 1) => Uint8Array.of(4, down, 0, 0, ...be32(keysym));
    /** The client's socket: what reaches the desktop for what the client sends. */
    const socket = (table?: Record<string, string>) => {
      const wire = vi.fn();
      page.client.WebSocket.prototype.send = wire;
      page.loadClient();
      if (table) page.message({ waas: 'remap', table }, page.portal);
      const send = (data: unknown) => {
        page.client.WebSocket.prototype.send(data as string);
        return wire.mock.lastCall![0] as unknown;
      };
      const bytes = (data: Uint8Array) => [...(send(data) as Uint8Array)];
      return { wire, send, bytes };
    };

    it("leaves a client's sockets alone until the portal sends a rule (selkies never gets any)", () => {
      const { wire, send, bytes } = socket();
      expect(page.client.WebSocket.prototype.send).toBe(wire);
      // Not the client's to say.
      page.message({ waas: 'remap', table: { '0x61': '0x62' } }, page.client);
      expect(page.client.WebSocket.prototype.send).toBe(wire);
      // A user without rules.
      page.message({ waas: 'remap', table: {} }, page.portal);
      expect(page.client.WebSocket.prototype.send).toBe(wire);

      page.message({ waas: 'remap', table: { '0x61': '0x62' } }, page.portal);
      expect(bytes(qemu(0x61, 1))).toEqual([...plain(0x62, 1)]);
      bytes(qemu(0x61, 0));
      // The last rule removed: the keys as typed again.
      page.message({ waas: 'remap', table: {} }, page.portal);
      const a = qemu(0x61, 1);
      expect(send(a)).toBe(a);
    });

    it('patches the socket of each document the client loads, once, and forgets the keys held in the last', () => {
      const rules = (table: Record<string, string>) =>
        page.message({ waas: 'remap', table }, page.portal);
      const { bytes } = socket({ '0x61': '0x62', '0x62': '0x63' });
      // Held when the client reloads itself: its release is never sent.
      bytes(qemu(0x61, 1));

      const win = nextClient();
      const wire = vi.fn();
      win.WebSocket.prototype.send = wire;
      page.loadClient();
      const sent = (data: Uint8Array) => {
        win.WebSocket.prototype.send(data as unknown as string);
        return [...(wire.mock.lastCall![0] as Uint8Array)];
      };

      // The rules the page already has, before the portal says them again.
      expect(sent(qemu(0x62, 1))).toEqual([...plain(0x63, 1)]);
      rules({ '0x61': '0x64', '0x64': '0x65' });
      rules({ '0x61': '0x64', '0x64': '0x65' });
      // One rule applied, once, and not what the key was pressed as before.
      expect(sent(qemu(0x61, 1))).toEqual([...plain(0x64, 1)]);
    });

    it('sends a remapped key as a plain key event, press and release, whichever way the client wrote it', () => {
      const { bytes } = socket({ '0x61': '0x62' });
      expect(bytes(qemu(0x61, 1))).toEqual([...plain(0x62, 1)]);
      expect(bytes(qemu(0x61, 0))).toEqual([...plain(0x62, 0)]);
      expect(bytes(plain(0x61, 1))).toEqual([...plain(0x62, 1)]);
      expect(bytes(plain(0x61, 0))).toEqual([...plain(0x62, 0)]);
    });

    it('passes on untouched a key no rule names and everything that is not a key', () => {
      const { send } = socket({ '0x61': '0x62' });
      const others = [
        qemu(0x63, 1), // its scancode goes with it
        plain(0x63, 0),
        qemu(0, 1), // a scancode alone
        Uint8Array.of(5, 0, 0, 0, 0, 0, 0, 0x61), // a pointer event of a key's length
        Uint8Array.of(255, 1, 0, 1, 0, 0, 0, 0x61, 0, 0, 0, 30), // another 255 message
        // Raw data of a key's length: a byte a key never has.
        Uint8Array.of(4, 2, 0, 0, 0, 0, 0, 0x61),
        Uint8Array.of(4, 1, 1, 0, 0, 0, 0, 0x61),
        Uint8Array.of(4, 1, 0, 1, 0, 0, 0, 0x61),
        Uint8Array.of(255, 0, 1, 1, 0, 0, 0, 0x61, 0, 0, 0, 30),
        Uint8Array.of(255, 0, 0, 2, 0, 0, 0, 0x61, 0, 0, 0, 30),
        Uint8Array.of(4, 1, 0, 0, 0, 0, 0, 0x61, 0), // two messages in one
        'text',
      ];
      for (const data of others) expect(send(data)).toBe(data);
    });

    it('reads a key from a view into a larger buffer, as the client sends them', () => {
      const { bytes } = socket({ '0x61': '0x62' });
      const queue = new Uint8Array(64);
      queue.set(plain(0x63, 1), 0);
      queue.set(plain(0x61, 1), 8);
      expect(bytes(new Uint8Array(queue.buffer, 8, 8))).toEqual([...plain(0x62, 1)]);
    });

    // The portal's editor captures the Windows key as Meta (guacd); the
    // KasmVNC client sends Super for it.
    it('applies a rule on Meta to the Super key, and sends Super for a Meta target', () => {
      const { send, bytes } = socket({
        '0xffe7': '0xffe3',
        '0xffe8': '0xffe4',
        '0xff67': '0xffe7',
      });
      expect(bytes(qemu(0xffeb, 1))).toEqual([...plain(0xffe3, 1)]);
      expect(bytes(qemu(0xffec, 1))).toEqual([...plain(0xffe4, 1)]);
      expect(bytes(qemu(0xff67, 1))).toEqual([...plain(0xffeb, 1)]);
      // Meta on this wire is Shift+Alt on X11, not the Windows key.
      const meta = qemu(0xffe7, 1);
      expect(send(meta)).toBe(meta);
    });

    it('prefers a rule on Super itself to the one on Meta', () => {
      const { bytes } = socket({ '0xffe7': '0xffe3', '0xffeb': '0xffe9' });
      expect(bytes(qemu(0xffeb, 1))).toEqual([...plain(0xffe9, 1)]);
    });

    it('releases a key as it was pressed when the rules change meanwhile: no key stays down', () => {
      const { send, bytes } = socket({ '0x61': '0x62' });
      const rules = (table: Record<string, string>) =>
        page.message({ waas: 'remap', table }, page.portal);
      bytes(qemu(0x61, 1));
      rules({ '0x61': '0x63' });
      // The auto-repeat of the held key, then its release.
      expect(bytes(qemu(0x61, 1))).toEqual([...plain(0x62, 1)]);
      expect(bytes(qemu(0x61, 0))).toEqual([...plain(0x62, 0)]);
      expect(bytes(qemu(0x61, 1))).toEqual([...plain(0x63, 1)]);
      rules({});
      expect(bytes(qemu(0x61, 0))).toEqual([...plain(0x63, 0)]);
      // Pressed before its rule: released as itself.
      const down = qemu(0x78, 1);
      const up = qemu(0x78, 0);
      expect(send(down)).toBe(down);
      rules({ '0x78': '0x79' });
      expect(send(up)).toBe(up);
      expect(bytes(qemu(0x78, 1))).toEqual([...plain(0x79, 1)]);
    });

    it('matches a character under the keysym the client sends for it, not only its Unicode one', () => {
      // The portal stores € and œ as Unicode keysyms; the client sends X11's older ones.
      const { bytes } = socket({
        '0x10020ac': '0x62',
        '0x1000153': '0x1000152',
        '0x10003c9': '0x10020ac',
        '0x1002603': '0x63',
      });
      expect(bytes(qemu(0x20ac, 1))).toEqual([...plain(0x62, 1)]);
      expect(bytes(qemu(0x10020ac, 1))).toEqual([...plain(0x62, 1)]);
      // The target too, as the client would have sent it: œ to Œ, ω to €.
      expect(bytes(qemu(0x13bd, 1))).toEqual([...plain(0x13bc, 1)]);
      expect(bytes(qemu(0x7f9, 1))).toEqual([...plain(0x20ac, 1)]);
      // A character X11 never named has its Unicode keysym only.
      expect(bytes(qemu(0x1002603, 1))).toEqual([...plain(0x63, 1)]);
    });

    it('drops a rule that is not a pair of keysyms', () => {
      const { send, bytes } = socket({ '0x61': 'none', zz: '0x62', '0x63': '0x64' });
      const a = qemu(0x61, 1);
      expect(send(a)).toBe(a);
      expect(bytes(qemu(0x63, 1))).toEqual([...plain(0x64, 1)]);
    });
  });

  it("keeps the client's bell silent until the portal says the session's sound is on", () => {
    const bell = page.client.document.createElement('audio');
    bell.id = 'noVNC_bell';
    page.client.document.body.appendChild(bell);
    page.loadClient();
    expect(bell.muted).toBe(true);

    // Not the client's to say.
    page.message({ waas: 'bell', on: true }, page.client);
    expect(bell.muted).toBe(true);
    page.message({ waas: 'bell', on: true }, page.portal);
    expect(bell.muted).toBe(false);
    // The client reloading itself: what the portal last said holds.
    bell.muted = true;
    page.loadClient();
    expect(bell.muted).toBe(false);
    page.message({ waas: 'bell', on: false }, page.portal);
    expect(bell.muted).toBe(true);
  });

  const focusableCanvas = (doc = page.client.document) => {
    const canvas = doc.createElement('canvas');
    canvas.tabIndex = -1;
    return doc.body.appendChild(canvas);
  };
  /** The client's canvas, which held the keyboard and lost it. */
  const heldCanvas = () => {
    const canvas = focusableCanvas();
    vi.spyOn(document, 'hasFocus').mockReturnValueOnce(true);
    canvas.focus();
    // The client drops its focus when the page takes it away.
    canvas.blur();
    return canvas;
  };

  it('passes the focus the portal gives it on to what held the keyboard in the client, once the focus event is over', async () => {
    page.loadClient();
    const canvas = heldCanvas();
    // Chrome while it dispatches the focus event: focus() is dropped, and
    // the client document may still pass for focused.
    let dispatching = true;
    vi.spyOn(page.client.document, 'hasFocus').mockImplementation(() => dispatching);
    const focus = page.frame.focus.bind(page.frame);
    vi.spyOn(page.frame, 'focus').mockImplementation(() => {
      if (!dispatching) focus();
    });

    window.dispatchEvent(new Event('focus'));
    dispatching = false;
    expect(document.activeElement).not.toBe(page.frame);
    await new Promise((resolve) => setTimeout(resolve));

    expect(document.activeElement).toBe(page.frame);
    expect(page.client.document.activeElement).toBe(canvas);
  });

  it('leaves the focus alone when the client already has it', async () => {
    page.loadClient();
    const canvas = heldCanvas();
    vi.spyOn(page.client.document, 'hasFocus').mockReturnValue(true);

    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve));

    expect(document.activeElement).not.toBe(page.frame);
    expect(page.client.document.activeElement).not.toBe(canvas);
  });

  describe('a focus the client takes by itself', () => {
    const active = () => page.client.document.activeElement;
    let pageFocused: boolean;
    beforeEach(() => {
      pageFocused = false;
      vi.spyOn(document, 'hasFocus').mockImplementation(() => pageFocused);
    });
    afterEach(() => vi.restoreAllMocks());

    it.each(['before', 'after'])(
      'is refused while the keyboard is elsewhere, and given once the portal hands it over (asked %s the load event)',
      async (when) => {
        if (when === 'after') page.loadClient();
        const canvas = focusableCanvas();
        canvas.focus();
        expect(active()).not.toBe(canvas);
        if (when === 'before') page.loadClient();

        pageFocused = true;
        window.dispatchEvent(new Event('focus'));
        await vi.waitFor(() => expect(active()).toBe(canvas));
      },
    );

    it('is given when the browser focuses the client directly, unless something there has it', async () => {
      page.loadClient();
      const canvas = focusableCanvas();
      const other = focusableCanvas();
      canvas.focus();
      pageFocused = true;
      page.client.dispatchEvent(new Event('focus'));
      await vi.waitFor(() => expect(active()).toBe(canvas));

      canvas.blur();
      pageFocused = false;
      canvas.focus();
      pageFocused = true;
      page.client.dispatchEvent(new Event('focus'));
      other.focus();
      await new Promise((resolve) => setTimeout(resolve));
      expect(active()).toBe(other);
    });

    it('is remembered when given before the load event, for the portal to hand the keyboard back', async () => {
      pageFocused = true;
      const canvas = focusableCanvas();
      canvas.focus();
      expect(active()).toBe(canvas);
      canvas.blur();
      page.loadClient();

      window.dispatchEvent(new Event('focus'));
      await vi.waitFor(() => expect(active()).toBe(canvas));
    });

    it('is guarded in the next document too when the client reloads itself, and goes through while the page has the keyboard', () => {
      page.loadClient();
      const { document: doc } = nextClient();
      const canvas = focusableCanvas(doc);
      canvas.focus();
      expect(doc.activeElement).not.toBe(canvas);
      pageFocused = true;
      canvas.focus();
      expect(doc.activeElement).toBe(canvas);
    });

    it.each([
      ['mousedown', true],
      ['touchstart', true],
      ['mousemove', false],
    ])('asked on a %s in the client: given is %s', (type, given) => {
      page.loadClient();
      const canvas = focusableCanvas();
      canvas.addEventListener(type, () => canvas.focus());
      canvas.dispatchEvent(new page.client.Event(type));
      expect(active() === canvas).toBe(given);
    });
  });
});
