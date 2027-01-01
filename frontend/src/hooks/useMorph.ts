import { useState } from 'react';
import { useViewTransitionState } from 'react-router';

/**
 * The view-transition-name of the card and of its desktop page (`url`), while a
 * transition opens that page or leaves it; undefined otherwise. Opening and
 * leaving have a name each: the picture to keep visible on the way is not on the
 * same side (index.css). The card is there before an opening, the desktop
 * before a leave; the other one of the two is mounted by the transition.
 */
export function useMorph(url: string, side: 'card' | 'desktop') {
  const moving = useViewTransitionState(url);
  const [arriving, setArriving] = useState(moving);
  if (arriving && !moving) setArriving(false);
  if (!moving) return undefined;
  return arriving === (side === 'desktop') ? 'workspace-open' : 'workspace-leave';
}

/** The same for the card and the icon next to the title of a page it opens. One
 * name both ways: the two pictures fade into each other. */
export const useTitleMorph = (url: string) =>
  useViewTransitionState(url) ? 'card-title' : undefined;
