import { useEffect } from 'react';
import { useLatest } from '@/hooks/useLatest';

// Active surfaces, in opening order: Escape only ever closes the
// TOP-MOST one, so a dropdown inside a dialog closes without taking
// the dialog down with it (every surface registers on window; without
// the stack one keypress fired every handler at once).
const stack: (() => void)[] = [];

// The session menus mounted: a page without one (the split view) has no
// use for Ctrl+Alt+M.
let menus = 0;

/** The shortcuts the portal has a use for right now. */
export interface TakenKeys {
  /** Ctrl+Alt+M: a session menu exists. */
  menu: boolean;
  /** Escape: a surface it closes is open. */
  escape: boolean;
}

const watchers = new Set<(taken: TakenKeys) => void>();
const taken = (): TakenKeys => ({ menu: menus > 0, escape: stack.length > 0 });
const notify = () => watchers.forEach((w) => w(taken()));

/**
 * Tells `onChange` which shortcuts the portal takes, now and at every
 * change: what a desktop client in another document needs to know to
 * leave them to the portal, and keep them otherwise. Returns the stop
 * function.
 */
export function watchTakenKeys(onChange: (taken: TakenKeys) => void): () => void {
  watchers.add(onChange);
  onChange(taken());
  return () => void watchers.delete(onChange);
}

/** Ctrl+Alt+M toggles the session menu of the page, while it is mounted. */
export function useMenuShortcut(onToggle: () => void) {
  const toggleRef = useLatest(onToggle);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        toggleRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    menus++;
    notify();
    return () => {
      window.removeEventListener('keydown', onKey);
      menus--;
      notify();
    };
  }, [toggleRef]);
}

/**
 * Global Escape behavior: EVERY dismissible surface (context menus,
 * dropdowns, dialogs, overlays) registers through this hook, so "Escape
 * closes it" is one mechanism, not a per-component afterthought.
 * Layered surfaces close outside-in, one keypress each.
 */
export function useEscape(active: boolean, onClose: () => void) {
  // Ref'd so the registration effect runs once per active-transition —
  // the stack keeps the true opening order even when callers pass a
  // new closure every render.
  const closeRef = useLatest(onClose);
  useEffect(() => {
    if (!active) return;
    const entry = () => closeRef.current();
    stack.push(entry);
    notify();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && stack[stack.length - 1] === entry) {
        e.preventDefault();
        entry();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      notify();
      window.removeEventListener('keydown', onKey);
    };
  }, [active, closeRef]);
}
