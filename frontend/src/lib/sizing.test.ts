import { describe, expect, it } from 'vitest';
import { clampRange } from './sizing';

describe('clampRange', () => {
  it('caps the max at the tightest of image/policy/remaining', () => {
    const b = clampRange({ min: 500, maxes: [4000, 2000, 3000], defaults: [] }, 250);
    expect(b).toEqual({ min: 500, max: 2000, initial: 500 });
  });

  it('never lets the max fall below the min (over-consumed quota)', () => {
    const b = clampRange({ min: 1000, maxes: [500], defaults: [] }, 250);
    expect(b.max).toBe(1000);
  });

  it('first defined default wins, clamped but not rounded to the slider step', () => {
    const b = clampRange({ maxes: [2000], defaults: [undefined, 1100] }, 250);
    expect(b.initial).toBe(1100);
  });

  it('falls back to floor*16 when nothing caps the resource', () => {
    expect(clampRange({ maxes: [], defaults: [] }, 250).max).toBe(4000);
  });
});
