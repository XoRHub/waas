import type { ReactNode } from 'react';

/** A ref that keeps the height of its bar in a CSS variable of the page, for
 * what makes room for it (index.css). */
const publishHeight = (name: `--${string}`) => (element: HTMLElement | null) => {
  if (!element) return;
  const { style } = document.documentElement;
  const publish = () => style.setProperty(name, `${element.getBoundingClientRect().height}px`);
  publish();
  const observer = new ResizeObserver(publish);
  observer.observe(element);
  return () => {
    observer.disconnect();
    style.removeProperty(name);
  };
};

// The header is above what a page lays over itself (z-10), so that its menu is
// too, and under the menus of the page and their backdrop (z-15, z-20).
const BARS = {
  header: {
    Bar: 'header',
    ref: publishHeight('--header-height'),
    place: 'page-header top-0 z-12',
  },
  footer: {
    Bar: 'footer',
    ref: publishHeight('--footer-height'),
    place: 'page-footer bottom-0 z-10',
  },
  formFooter: {
    Bar: 'div',
    ref: publishHeight('--form-footer-height'),
    place: 'form-page-footer bottom-(--footer-height) z-10',
  },
} as const;

/** A bar that stays in sight at an edge of the window, the page scrolls behind
 * it. One of each at most on a page. What makes room for them, and the windows
 * too short for them, are in index.css. */
export function PageBar({
  bar,
  className,
  children,
}: {
  bar: keyof typeof BARS;
  className: string;
  children: ReactNode;
}) {
  const { Bar, ref, place } = BARS[bar];
  return (
    <Bar ref={ref} className={`sticky bg-surface ${place} ${className}`}>
      {children}
    </Bar>
  );
}
