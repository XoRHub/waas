// Input that says the user is there. Output does not count: a video
// playing in the desktop leaves the session idle. The wrapper page of a
// desktop client (wwt frame.js) counts the same list: a test compares them.
export const ACTIVITY_EVENTS = [
  'keydown',
  'pointerdown',
  'pointermove',
  'wheel',
  'touchstart',
  'touchmove',
];

/**
 * Report user input on `target` (the pane, the session menu). Capture
 * phase: a viewer may stop the propagation of what it consumes.
 */
export function watchActivity(target: EventTarget, onActivity: (e: Event) => void): () => void {
  for (const type of ACTIVITY_EVENTS) {
    target.addEventListener(type, onActivity, { capture: true, passive: true });
  }
  return () => {
    for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onActivity, true);
  };
}
