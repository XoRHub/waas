/**
 * Keystrokes inside a same-origin viewer iframe never reach the portal
 * window: replay each one there so the portal's shortcuts (Ctrl+Alt+M,
 * Escape) keep working, and keep from the desktop the ones the portal
 * consumed. Bind it on the iframe's window, in the capture phase.
 */
export function forwardKey(e: KeyboardEvent) {
  if (!window.dispatchEvent(new KeyboardEvent(e.type, e))) {
    e.preventDefault();
    e.stopPropagation();
  }
}
