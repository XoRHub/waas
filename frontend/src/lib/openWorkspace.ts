import type { NavigateFunction } from 'react-router';

/** No matchMedia (jsdom): motion is allowed. */
export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Whether a navigation may animate. Feature-detecting here (not only in
 * react-router) also keeps unsupported browsers warning-free. */
export const canMorph = () =>
  typeof document.startViewTransition === 'function' && !reducedMotion();

// openWorkspace applies the user's tab preference for one workspace; the
// settings, events and creation pages always open in the same tab.
// A same-tab open asks for a view transition (the clicked card's screen morphs
// into the connect screen — see index.css `workspace-open`) when the
// browser supports it and the user allows motion; new-tab opens and
// non-supporting browsers stay instant.
export function openWorkspace(url: string, newTab: boolean, navigate: NavigateFunction) {
  if (newTab) {
    window.open(url, '_blank');
    return;
  }
  void navigate(url, { viewTransition: canMorph() });
}
