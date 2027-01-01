import { useEffect, useLayoutEffect, useRef } from 'react';
import { ScrollRestoration, useLocation, type Location } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { keep, kept } from '@/lib/kept';
import { useAuthStore } from '@/stores/authStore';

// By address, not by history entry: whatever leads back to a list finds it
// where it was. The tabs of the portal share one. A form still opens at its
// title (FormPanel). By account too: the router keeps its positions across them.
const keyOf = ({ pathname, state }: Pick<Location, 'pathname' | 'state'>) =>
  `${useAuthStore.getState().user?.id} ${pathname} ${state?.tab ?? 'workspaces'}`;

/** Finds the pages of a layout scrolled as they were left, on the way in from
 * outside too: ScrollRestoration only knows of the moves made while it is
 * there, and it must not be outside, where it would send every navigation to
 * the top. */
export function ScrollMemory() {
  const queryClient = useQueryClient();
  const key = keyOf(useLocation());
  const entry = useRef(key);
  useLayoutEffect(() => {
    const y = kept<number>(queryClient, `scroll ${entry.current}`);
    if (y) window.scrollTo(0, y);
  }, [queryClient]);
  useEffect(() => {
    const onScroll = () => {
      // Another page: the browser is already scrolling for the next one. The
      // router files the state of an address under `usr`.
      const { pathname } = window.location;
      if (keyOf({ pathname, state: window.history.state?.usr }) === key)
        keep(queryClient, `scroll ${key}`, window.scrollY);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [queryClient, key]);
  return <ScrollRestoration getKey={keyOf} />;
}
