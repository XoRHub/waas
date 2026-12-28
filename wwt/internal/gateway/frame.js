// The script of the wrapper page (frame.go). The page sits between the
// portal and the desktop's own web client, which it frames on its own
// origin: the portal never reads the client's document, it exchanges the
// closed list of messages below with this page. The client shares this
// page's origin and can forge anything sent from here: the portal takes
// every message as a hint, never as a fact.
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
  // What holds the keyboard in the client: it drops it when the page
  // takes the focus away.
  let held = null;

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
    held = null;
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
    toPortal({ waas: 'ready' });
  });

  addEventListener('message', (e) => {
    const data = e.data ?? {};
    if (e.source === parent && e.origin === portal) {
      if (data.waas === 'keys') {
        taken = { menu: data.menu === true, escape: data.escape === true };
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
