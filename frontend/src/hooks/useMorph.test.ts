// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useMorph } from './useMorph';
import { useRevealed } from './useRevealed';

const transition = vi.hoisted(() => ({ running: false }));
vi.mock('react-router', () => ({ useViewTransitionState: () => transition.running }));
beforeEach(() => {
  transition.running = false;
});

it.each([
  ['card', 'workspace-open', 'workspace-leave'],
  ['desktop', 'workspace-leave', 'workspace-open'],
] as const)('names the %s by the way it moves', (side, there, mounted) => {
  const first = renderHook(() => useMorph('/x', side));
  expect(first.result.current).toBeUndefined();
  transition.running = true;
  first.rerender();
  expect(first.result.current).toBe(there);

  // Mounted by the transition, then there for the next one.
  const second = renderHook(() => useMorph('/x', side));
  expect(second.result.current).toBe(mounted);
  transition.running = false;
  second.rerender();
  expect(second.result.current).toBeUndefined();
  transition.running = true;
  second.rerender();
  expect(second.result.current).toBe(there);
});

it('shows the desktop once the opening is over, and keeps it while it is left', () => {
  const { result, rerender } = renderHook(
    ({ connected, moving }) => useRevealed(connected, moving),
    { initialProps: { connected: false, moving: true } },
  );
  rerender({ connected: true, moving: true });
  expect(result.current).toBe(false);
  rerender({ connected: true, moving: false });
  expect(result.current).toBe(true);
  rerender({ connected: true, moving: true });
  expect(result.current).toBe(true);
  rerender({ connected: false, moving: false });
  expect(result.current).toBe(false);
});
