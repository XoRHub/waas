import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { UNSAFE_DataRouterContext, useLocation, useViewTransitionState } from 'react-router';

/** The address under `area`, piece by piece: the section, then what it opens. */
const partsOf = (area: string, pathname: string) =>
  pathname.slice(area.length).split('/').filter(Boolean);

const release = (slid: HTMLElement) => {
  delete slid.dataset.slideIn;
  slid.style.minHeight = '';
};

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
      release(slid);
    };
  }, [running, area, router]);

  // Between the two pictures: the next page is there, its height is held as it
  // is (index.css), so a scroll found again still fits in it.
  useLayoutEffect(() => {
    const slid = element.current;
    if (!slid?.dataset.slide || slid.dataset.slide === 'none') return;
    slid.style.minHeight = `${slid.getBoundingClientRect().height}px`;
    slid.dataset.slideIn = '';
    // A move without a transition can cut in: its scroll and height are its own.
    return () => release(slid);
  }, [location]);

  useEffect(() => {
    from.current = { pathname: location.pathname, index: window.history.state?.idx ?? 0 };
  }, [location]);

  return element;
}
