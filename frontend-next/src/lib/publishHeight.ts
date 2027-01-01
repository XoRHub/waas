/**
 * A ref that keeps the height of its element in a CSS variable of the page,
 * for what makes room for it (index.css). Made once, outside the components.
 */
export const publishHeight = (name: `--${string}`) => (element: HTMLElement | null) => {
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
