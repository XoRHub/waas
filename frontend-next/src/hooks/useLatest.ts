import { useEffect, useRef } from 'react';

/**
 * A ref that always holds the last rendered `value`. For a callback prop
 * read from a long-lived effect or a stable handler: the caller may pass
 * a new closure every render without re-running or re-creating either.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}
