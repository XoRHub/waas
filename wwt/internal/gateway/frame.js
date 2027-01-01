// The script of the wrapper page (frame.go). The page sits between the
// portal and the desktop's own web client, which it frames on its own
// origin: the portal never reads the client's document, it exchanges the
// closed list of messages below with this page, and takes every one as a
// hint, never as a fact.
(() => {
  const frame = document.getElementById('client');
  // The portal is on this very origin, unless wwt names another: the
  // desktops then have a hostname of their own.
  const portal = frame.dataset.portal || location.origin;
  const toPortal = (msg) => parent.postMessage(msg, portal);

  // The client's messages the portal has a use for (KasmVNC's), as is.
  const RELAYED = [
    'connection_state',
    'idle_session_timeout',
    'fullscreen',
    'clipboardrx',
    'enable_audio',
  ];
  // Input that says the user is there, as the portal counts it on its own
  // surfaces. Output does not count.
  const ACTIVITY = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart', 'touchmove'];

  // The shortcuts the portal takes, as it last said: Ctrl+Alt+M where a
  // session menu exists, Escape while a surface it closes is open. The
  // rest of the time they are the desktop's.
  let taken = { menu: false, escape: false };
  let lastActive = 0;
  // What holds the keyboard in the client, or last asked for it
  // (guardFocus): it drops it when the page takes the focus away.
  let held = null;

  // The user's key remap, for a KasmVNC client: keysym to keysym, null
  // until the portal sends a rule (it never does for another client, and
  // a user without rules has none: their sockets are left alone). The
  // Windows key is Meta in the portal's rules (guacd's name for it) and
  // Super on this wire.
  const SUPER = { 0xffe7: 0xffeb, 0xffe8: 0xffec };
  let remap = null;
  // A character outside Latin-1 is its Unicode keysym in the portal's
  // rules (0x1000000 + code point) and, for those X11 named before
  // Unicode, the older keysym on this wire: the euro sign is 0x20ac. The
  // client's own table (KasmVNC 1.5.1, noVNC's keysymdef.js), as
  // "code point, keysym, how many in a row" in hexadecimal.
  const LEGACY = new Map();
  for (const run of `
    100 3c0,101 3e0,102 1c3,103 1e3,104 1a1,105 1b1,106 1c6,107 1e6,108 2c6,109 2e6,10a 2c5,
    10b 2e5,10c 1c8,10d 1e8,10e 1cf,10f 1ef,110 1d0,111 1f0,112 3aa,113 3ba,116 3cc,117 3ec,
    118 1ca,119 1ea,11a 1cc,11b 1ec,11c 2d8,11d 2f8,11e 2ab,11f 2bb,120 2d5,121 2f5,122 3ab,
    123 3bb,124 2a6,125 2b6,126 2a1,127 2b1,128 3a5,129 3b5,12a 3cf,12b 3ef,12e 3c7,12f 3e7,
    130 2a9,131 2b9,134 2ac,135 2bc,136 3d3,137 3f3,138 3a2,139 1c5,13a 1e5,13b 3a6,13c 3b6,
    13d 1a5,13e 1b5,141 1a3,142 1b3,143 1d1,144 1f1,145 3d1,146 3f1,147 1d2,148 1f2,14a 3bd,
    14b 3bf,14c 3d2,14d 3f2,150 1d5,151 1f5,152 13bc 2,154 1c0,155 1e0,156 3a3,157 3b3,
    158 1d8,159 1f8,15a 1a6,15b 1b6,15c 2de,15d 2fe,15e 1aa,15f 1ba,160 1a9,161 1b9,162 1de,
    163 1fe,164 1ab,165 1bb,166 3ac,167 3bc,168 3dd,169 3fd,16a 3de,16b 3fe,16c 2dd,16d 2fd,
    16e 1d9,16f 1f9,170 1db,171 1fb,172 3d9,173 3f9,178 13be,179 1ac,17a 1bc,17b 1af,17c 1bf,
    17d 1ae,17e 1be,192 8f6,1d2 10001d1,2c7 1b7,2d8 1a2,2d9 1ff,2db 1b2,2dd 1bd,385 7ae,
    386 7a1,388 7a2 3,38c 7a7,38e 7a8,38f 7ab,390 7b6,391 7c1 11,3a3 7d2,3a4 7d4 6,3aa 7a5,
    3ab 7a9,3ac 7b1 4,3b0 7ba,3b1 7e1 11,3c2 7f3,3c3 7f2,3c4 7f4 6,3ca 7b5,3cb 7b9,3cc 7b7 2,
    3ce 7bb,401 6b3,402 6b1 2,404 6b4 9,40e 6be 2,410 6e1 2,412 6f7,413 6e7,414 6e4 2,
    416 6f6,417 6fa,418 6e9 8,420 6f2 4,424 6e6,425 6e8,426 6e3,427 6fe,428 6fb,429 6fd,
    42a 6ff,42b 6f9,42c 6f8,42d 6fc,42e 6e0,42f 6f1,430 6c1 2,432 6d7,433 6c7,434 6c4 2,
    436 6d6,437 6da,438 6c9 8,440 6d2 4,444 6c6,445 6c8,446 6c3,447 6de,448 6db,449 6dd,
    44a 6df,44b 6d9,44c 6d8,44d 6dc,44e 6c0,44f 6d1,451 6a3,452 6a1 2,454 6a4 9,45e 6ae 2,
    490 6bd,491 6ad,5d0 ce0 1b,60c 5ac,61b 5bb,61f 5bf,621 5c1 1a,640 5e0 13,e01 da1 3a,
    e3f ddf f,e50 df0 a,2002 aa2,2003 aa1,2004 aa3 2,2007 aa5 4,2012 abb,2013 aaa,2014 aa9,
    2015 7af,2017 cdf,2018 ad0 2,201a afd,201c ad2 2,201e afe,2020 af1 2,2022 ae6,2025 aaf,
    2026 aae,2030 ad5,2032 ad6 2,2038 afc,203e 47e,20a9 eff,20ac 20ac,2105 ab8,2116 6b0,
    2117 afb,211e ad4,2122 ac9,2153 ab0 8,215b ac3 4,2190 8fb 4,21d2 8ce,21d4 8cd,2202 8ef,
    2207 8c5,2218 bca,221a 8d6,221d 8c1 2,2227 8de 2,2229 8dc 2,222b 8bf,2234 8c0,223c 8c8,
    2243 8c9,2245 1002248,2260 8bd,2261 8cf,2264 8bc,2265 8be,2282 8da 2,22a2 bfc,22a3 bdc,
    22a4 bc2,22a5 bce,2308 bd3,230a bc4,2315 afa,2320 8a4 2,2395 bcc,239b 8ab,239d 8ac 2,
    23a0 8ae,23a1 8a7,23a3 8a8 2,23a6 8aa,23a8 8af,23ac 8b0,23b7 8a1,23ba 9ef 2,23bc 9f2 2,
    2409 9e2,240a 9e5,240b 9e9,240c 9e3 2,2423 aac,2424 9e8,2500 8a3,2502 8a6,250c 8a2,
    2510 9eb,2514 9ed,2518 9ea,251c 9f4,2524 9f5,252c 9f7,2534 9f6,253c 9ee,2592 9e1,
    25aa ae7,25ab ae1,25ac adb,25ad ae2,25ae adf,25af acf,25b2 ae8,25b3 ae3,25b6 add,
    25b7 acd,25bc ae9,25bd ae4,25c0 adc,25c1 acc,25c6 9e0,25cb ace,25cf ade,25e6 ae0,
    2606 ae5,260e af9,2613 aca,261c aea,261e aeb,2640 af8,2642 af7,2663 aec,2665 aee,
    2666 aed,266d af6,266f af5,2713 af3,2717 af4,271d ad9,2720 af0,27e8 abc,27e9 abe,
    3001 4a4,3002 4a1,300c 4a2 2,309b 4de 2,30a1 4a7,30a2 4b1,30a3 4a8,30a4 4b2,30a5 4a9,
    30a6 4b3,30a7 4aa,30a8 4b4,30a9 4ab,30aa 4b5 2,30ad 4b7,30af 4b8,30b1 4b9,30b3 4ba,
    30b5 4bb,30b7 4bc,30b9 4bd,30bb 4be,30bd 4bf,30bf 4c0,30c1 4c1,30c3 4af,30c4 4c2,
    30c6 4c3,30c8 4c4,30ca 4c5 6,30d2 4cb,30d5 4cc,30d8 4cd,30db 4ce,30de 4cf 5,30e3 4ac,
    30e4 4d4,30e5 4ad,30e6 4d5,30e7 4ae,30e8 4d6 6,30ef 4dc,30f2 4a6,30f3 4dd,30fb 4a5,
    30fc 4b0`.split(',')) {
    const [cp, keysym, count = 1] = run.split(' ').map((n) => parseInt(n, 16));
    for (let i = 0; i < count; i++) LEGACY.set(0x1000000 + cp + i, keysym + i);
  }
  // A rule's key as the client sends it.
  const wire = (keysym) => SUPER[keysym] ?? LEGACY.get(keysym) ?? keysym;
  // Keysym the client pressed, to the one sent: a key is released as what
  // it was pressed as, whatever the rules became meanwhile.
  const pressed = new Map();
  let patched;

  // The client's bell (KasmVNC plays an audio element at each bell of the
  // desktop): silent until the portal says the session's sound is on.
  let bell = false;
  const applyBell = () => {
    try {
      const el = frame.contentDocument.getElementById('noVNC_bell');
      if (el) el.muted = !bell;
    } catch {
      // not the client's document
    }
  };

  const setRemap = (table) => {
    const next = new Map();
    for (const [from, to] of Object.entries(table)) {
      const f = parseInt(from, 16);
      const t = parseInt(to, 16);
      if (!(f > 0 && t > 0)) continue;
      next.set(f, wire(t));
      // Both forms of a character: the client sends the older one.
      if (LEGACY.has(f)) next.set(LEGACY.get(f), wire(t));
    }
    // A rule on Meta is one on Super, and on Super only: X11 also names
    // Meta what Shift+Alt sends, which is no Windows key. A rule on Super
    // itself wins.
    for (const [meta, sup] of Object.entries(SUPER)) {
      const to = next.get(Number(meta));
      next.delete(Number(meta));
      if (to && !next.has(sup)) next.set(sup, to);
    }
    // Once there has been a rule the table is kept, empty too: the
    // sockets are patched by then, and the rules are gone.
    if (remap || next.size) remap = next;
  };

  // The KasmVNC client writes a key as one message, sent alone (1.5.1):
  // KeyEvent [4, down, 0, 0, keysym u32], or QEMUExtendedKeyEvent
  // [255, 0, down u16, keysym u32, scancode u32]. A remapped key leaves
  // as a KeyEvent: with a scancode, a desktop in raw_keyboard mode would
  // follow the physical key and not the keysym. Anything else, and a key
  // no rule touches, goes as the client wrote it. Every fixed byte is
  // checked: the client also sends raw data (the end of a large clipboard)
  // in messages of any length.
  const rewriteKey = (data) => {
    if (!ArrayBuffer.isView(data)) return data;
    const b = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let down;
    if (b.length === 8 && b[0] === 4 && b[1] <= 1 && !b[2] && !b[3]) down = b[1];
    else if (b.length === 12 && b[0] === 255 && !b[1] && !b[2] && b[3] <= 1) down = b[3];
    else return data;
    const keysym = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) >>> 0;
    if (!keysym) return data;
    // An auto-repeat is a press of a key already down: as first pressed.
    const sent = pressed.get(keysym) ?? (down ? (remap.get(keysym) ?? keysym) : keysym);
    if (down) pressed.set(keysym, sent);
    else pressed.delete(keysym);
    if (sent === keysym) return data;
    return Uint8Array.of(4, down ? 1 : 0, 0, 0, sent >>> 24, sent >>> 16, sent >>> 8, sent);
  };

  // Outgoing messages only, where the client has already turned the
  // browser's events into keysyms: no event is forged. Once per document;
  // the client's secondary displays send through this one's socket.
  const patchSend = () => {
    if (!remap) return;
    try {
      const proto = frame.contentWindow.WebSocket.prototype;
      if (proto === patched) return;
      const send = proto.send;
      proto.send = function (data) {
        return send.call(this, rewriteKey(data));
      };
      patched = proto;
    } catch {
      // not the client's window
    }
  };

  // The desktop's first picture, told once per document of the client.
  // Neither client says it to its parent, so it is taken where the picture
  // lands: KasmVNC (1.5.1) draws every rectangle on its canvas; Selkies
  // (2.3.1) draws on #videoCanvas too, or hides that canvas once its other
  // sink (a video element, a worker's canvas) has rendered a frame.
  const SCREEN = '#noVNC_container canvas, #videoCanvas';
  const DRAWS = [
    ['CanvasRenderingContext2D', 'drawImage'],
    ['CanvasRenderingContext2D', 'fillRect'],
    ['CanvasRenderingContext2D', 'putImageData'],
    ['WebGLRenderingContext', 'drawArrays'],
    ['WebGL2RenderingContext', 'drawArrays'],
  ];
  // KasmVNC resizing its canvas puts back what it held, black before the
  // first frame.
  const isBlack = ({ data }) => {
    for (let i = 0; i < data.length; i++) if (data[i] && i % 4 !== 3) return false;
    return true;
  };
  let watched;
  let unwatch = () => {};
  const watchFirstFrame = () => {
    try {
      const win = frame.contentWindow;
      const doc = frame.contentDocument;
      if (!doc || doc === watched) return;
      // The window may be the last document's (about:blank): never patched twice.
      unwatch();
      watched = doc;
      const undo = [];
      unwatch = () => undo.splice(0).forEach((fn) => fn());
      const drawn = () => {
        unwatch();
        toPortal({ waas: 'frame' });
      };
      const sink = new MutationObserver((changes) => {
        const hidden = ({ target: el }) => el.id === 'videoCanvas' && el.style.display === 'none';
        if (changes.some(hidden)) drawn();
      });
      sink.observe(doc, { subtree: true, attributeFilter: ['style'] });
      undo.push(() => sink.disconnect());
      for (const [type, name] of DRAWS) {
        const proto = win[type]?.prototype;
        const draw = proto?.[name];
        if (!draw) continue;
        proto[name] = function (...args) {
          draw.apply(this, args);
          if (!undo.length || !this.canvas.matches?.(SCREEN)) return;
          if (name !== 'putImageData' || !isBlack(args[0])) drawn();
        };
        undo.push(() => (proto[name] = draw));
      }
    } catch {
      // not the client's document
    }
  };

  // A client focuses itself once connected (KasmVNC 1.5.1: its canvas, or
  // the text field of its IME mode), which takes the keyboard from wherever
  // the user is, another pane of the split view included. It may while this
  // page has the focus, or on a press: a client that prevents the press's
  // default (KasmVNC on its canvas) has only its own focus() to get it.
  // Not navigator.userActivation: a click elsewhere in the portal sets it
  // here too.
  const PRESS = /^((pointer|mouse)(down|up)|touch(start|end)|click)$/;
  // The browser window coming back to the front may focus the client's
  // window directly, without a word to this page.
  const resume = () =>
    setTimeout(() => {
      const doc = held?.ownerDocument;
      if (doc && doc.activeElement === doc.body) held.focus();
    });
  let guarded;
  const guardFocus = () => {
    try {
      const win = frame.contentWindow;
      const proto = win.HTMLElement.prototype;
      if (proto === guarded) return;
      const focus = proto.focus;
      proto.focus = function (...args) {
        // Given or not: before the load event, no focusin tells of it.
        held = this;
        if (document.hasFocus() || PRESS.test(win.event?.type)) return focus.apply(this, args);
        win.addEventListener('focus', resume, { once: true });
      };
      guarded = proto;
    } catch {
      // not the client's window
    }
  };

  // The portal's two shortcuts, and nothing else: they are kept from the
  // desktop, its listeners on the window included, and named to the
  // portal. No other key ever leaves this page.
  const onKey = (e) => {
    let key;
    if (e.ctrlKey && e.altKey && (e.key === 'm' || e.key === 'M')) key = 'menu';
    else if (e.key === 'Escape') key = 'escape';
    if (!key || !taken[key]) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toPortal({ waas: 'key', key });
  };

  // A client may take its keys on its window, in the capture phase
  // (Selkies), where the listener added first runs first and is the only
  // one that can keep a key from the others. This one is therefore added
  // as soon as the client's window exists, ahead of its scripts: asked
  // again and again while a document loads, which adds it once.
  // shortcut: a script the client runs within a tick of its document's
  // creation still gets ahead (neither client has one: theirs run once
  // the page is parsed); wwt adding the listener to the client's page
  // itself is the upgrade.
  let binding;
  const bindKeys = () => {
    try {
      frame.contentWindow.addEventListener('keydown', onKey, true);
    } catch {
      // not the client's window yet
    }
    // As early: the client may connect, and a frame be drawn, before the
    // load event.
    guardFocus();
    watchFirstFrame();
  };
  const bindEarly = () => {
    clearInterval(binding);
    bindKeys();
    // Until the load event, or for half a minute: a document that never
    // finishes loading must not keep the page awake for good.
    const until = Date.now() + 30000;
    binding = setInterval(() => (Date.now() < until ? bindKeys() : clearInterval(binding)), 4);
  };
  bindEarly();

  // One a second is all the portal's idle timer can tell apart.
  const onActivity = () => {
    const now = Date.now();
    if (now - lastActive < 1000) return;
    lastActive = now;
    toPortal({ waas: 'active' });
  };

  // Every load, the client's own reloads included: the listeners die with
  // the document they were bound on.
  frame.addEventListener('load', () => {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (held?.ownerDocument !== doc) held = null;
    pressed.clear();
    clearInterval(binding);
    // A page that is not the client is an error page: wwt refusing the
    // request in plain text, an ingress 502/503.
    if (doc?.contentType !== 'text/html' || !doc.querySelector(frame.dataset.ready)) {
      toPortal({ waas: 'failed' });
      try {
        win?.removeEventListener('keydown', onKey, true);
      } catch {
        // a page of another origin (a browser's error page): nothing bound
      }
      return;
    }
    // Capture phase: the clients stop the propagation of what they consume.
    bindKeys();
    // The client reloading itself: its next document, as early.
    win.addEventListener('pagehide', bindEarly);
    for (const type of ACTIVITY) {
      win.addEventListener(type, onActivity, { capture: true, passive: true });
    }
    win.addEventListener('focusin', (e) => (held = e.target), true);
    patchSend();
    applyBell();
    toPortal({ waas: 'ready' });
  });

  addEventListener('message', (e) => {
    const data = e.data ?? {};
    if (e.source === parent && e.origin === portal) {
      if (data.waas === 'keys') {
        taken = { menu: data.menu === true, escape: data.escape === true };
      } else if (data.waas === 'remap' && data.table && typeof data.table === 'object') {
        setRemap(data.table);
        patchSend();
      } else if (data.waas === 'bell') {
        bell = data.on === true;
        applyBell();
      } else if (data.waas === 'clipboard' && typeof data.text === 'string') {
        frame.contentWindow.postMessage(
          { action: 'clipboardsnd', value: data.text },
          location.origin,
        );
      }
    } else if (e.source === frame.contentWindow && e.origin === location.origin) {
      if (!RELAYED.includes(data.action)) return;
      const value = typeof data.value === 'string' ? data.value : undefined;
      toPortal({ waas: 'client', action: data.action, value });
    }
  });

  // The portal focused this page (on connect, after one of its banners):
  // the keyboard is the client's. Not when the client already has it: a
  // browser may tell this window of a focus that went straight there.
  // In a task of its own: Chrome drops a focus() made while it is still
  // dispatching the focus event, and has not settled who has the focus.
  addEventListener('focus', () =>
    setTimeout(() => {
      if (frame.contentDocument?.hasFocus()) return;
      frame.focus();
      held?.focus();
    }),
  );
})();
