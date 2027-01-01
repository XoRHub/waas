import { useState } from 'react';

/**
 * Whether the desktop may show. It waits while the opening transition runs: the
 * small screen it comes out of must stay the landing surface until the end.
 * Once shown it stays, so that leaving finds it on the page to shrink it.
 */
export function useRevealed(connected: boolean, moving: boolean) {
  const [revealed, setRevealed] = useState(connected && !moving);
  const next = connected && (revealed || !moving);
  if (next !== revealed) setRevealed(next);
  return next;
}
