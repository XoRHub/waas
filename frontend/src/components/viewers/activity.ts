// Input that says the user is there. Output does not count: a video
// playing in the desktop leaves the session idle.
const ACTIVITY_EVENTS = [
  'keydown',
  'pointerdown',
  'pointermove',
  'wheel',
  'touchstart',
  'touchmove',
];

/**
 * Report user input on `target` (the pane, or a same-origin viewer
 * iframe's window, whose events never reach the portal document). Capture
 * phase: the desktop clients stop the propagation of what they consume.
 */
export function watchActivity(target: EventTarget, onActivity: (e: Event) => void): () => void {
  for (const type of ACTIVITY_EVENTS) {
    target.addEventListener(type, onActivity, { capture: true, passive: true });
  }
  return () => {
    for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onActivity, true);
  };
}
