/**
 * Remembers every window `win` opens (the KasmVNC client opens one per extra
 * display), so the portal can close them with the session. The original
 * `open` still runs synchronously with the same arguments and `this`, which
 * keeps the popup blocker's user-activation rules intact. Call once per
 * loaded document: a WindowProxy keeps its identity across navigations but
 * each new document gets the native `open` back.
 */
export function trackPopups(win: Window, popups: Set<Window>): void {
  const open = win.open;
  win.open = function (this: unknown, ...args: Parameters<Window['open']>) {
    const opened = open.apply(this, args);
    if (opened) popups.add(opened);
    return opened;
  };
}

/** Closes the tracked windows (already-closed ones are a no-op) and forgets them. */
export function closePopups(popups: Set<Window>): void {
  popups.forEach((w) => w.close());
  popups.clear();
}
