import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { UNSAFE_DataRouterContext, useLocation, useViewTransitionState } from 'react-router';

/** The address under `area`, piece by piece: the section, then what it opens. */
const partsOf = (area: string, pathname: string) =>
  pathname.slice(area.length).split('/').filter(Boolean);

/**
 * Slides the element it is given to between the pages of `area` (an address,
 * whose layout holds the element) on the navigations that ask for a view
 * transition (SlideLink). It says which way in `data-slide`, which names the
 * element too (index.css), for the length of the transition only: the router
 * tells its end whatever it was, and a refused leave never starts one.
 *
 * The router also replays a transition on the browser's Back and Forward, and
 * more widely than asked: those between two sections, or within one page (its
 * steps), are `none`, which shows at once.
 */
export function useSlide<T extends HTMLElement>(area: string) {
  const element = useRef<T>(null);
  const location = useLocation();
  const running = useViewTransitionState(`${area}/*`);
  const from = useRef<{ pathname: string; index: number }>(undefined);
  // The state of the router itself: useNavigationType is a render late here.
  const router = useContext(UNSAFE_DataRouterContext)?.router;

  // Before the browser takes its picture of the page being left. The address
  // is already the next one: the router changes it first.
  useLayoutEffect(() => {
    const slid = element.current;
    const { pathname } = window.location;
    if (!running || !slid || !from.current || !`${pathname}/`.startsWith(`${area}/`)) return;
    const prev = partsOf(area, from.current.pathname);
    const next = partsOf(area, pathname);
    const index: number = window.history.state?.idx ?? 0;
    const samePage = prev.join('/') === next.join('/');
    const related = prev[0] === next[0] || (prev.length > 1 && next.length > 1);
    const back =
      router?.state.historyAction === 'POP'
        ? index < from.current.index
        : next.length < prev.length;
    slid.dataset.slide = samePage || !related ? 'none' : back ? 'back' : 'forward';
    return () => {
      delete slid.dataset.slide;
      delete slid.dataset.slideIn;
    };
  }, [running, area, router]);

  // Between the two pictures: on the page coming in only, its height is held
  // (index.css). The browser's Back and Forward restore a scroll: not clipped.
  useLayoutEffect(() => {
    const slid = element.current;
    const way = slid?.dataset.slide;
    if (!slid || !way || way === 'none') return;
    const pushed = way === 'forward' && router?.state.historyAction !== 'POP';
    slid.dataset.slideIn = pushed ? 'clip' : 'hold';
  }, [location, router]);

  useEffect(() => {
    from.current = { pathname: location.pathname, index: window.history.state?.idx ?? 0 };
  }, [location]);

  return element;
}
