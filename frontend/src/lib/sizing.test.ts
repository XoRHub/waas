import { describe, expect, it } from 'vitest';
import type { CatalogImage, QuotaStatus } from '@/types';
import {
  clampRange,
  computeQuota,
  limitsFit,
  overCaps,
  sizingBounds,
  templateSizeIssue,
  templateSizing,
  withSidecars,
} from './sizing';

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

describe('sizingBounds', () => {
  const image = { name: 'i', defaults: { cpu: '2' } } as unknown as CatalogImage;
  const quota = { policy: 'p', defaults: { cpu: '3', memory: '3Gi' } } as unknown as QuotaStatus;
  const requests = { cpu: '4', memory: '4Gi' };

  // Without current (creation): image > policy > template.
  it('seeds from image, then policy, then template requests', () => {
    const b = sizingBounds({ image, quota, requests, left: {} });
    expect([b.cpu.initial, b.memory.initial]).toEqual([2000, 3 * 1024 ** 3]);
    expect(sizingBounds({ requests, left: {} }).cpu.initial).toBe(4000);
  });

  it('lets the current sizing win over image and policy', () => {
    const b = sizingBounds({ image, quota, current: { cpu: '1' }, left: {} });
    expect(b.cpu.initial).toBe(1000);
  });

  it('bounds the current sizing by the real caps only, not by the slider range', () => {
    const at = (cpu: string, left = {}) => sizingBounds({ current: { cpu }, left }).cpu;
    expect(at('100m')).toEqual({ min: 100, max: 4000, initial: 100 });
    expect(at('8')).toEqual({ min: 250, max: 8000, initial: 8000 });
    expect(at('8', { cpu: 2000 })).toEqual({ min: 250, max: 2000, initial: 2000 });
    expect(at('?')).toEqual({ min: 250, max: 4000, initial: 250 });
  });

  it('caps each resource at its own remaining room, never below the floor', () => {
    const b = sizingBounds({ left: { cpu: 1500, memory: -1 } });
    expect(b.cpu.max).toBe(1500);
    expect(b.memory).toEqual({
      min: 512 * 1024 ** 2,
      max: 512 * 1024 ** 2,
      initial: 512 * 1024 ** 2,
    });
  });
});

describe('templateSizeIssue', () => {
  const image = { min: { cpu: '1' }, max: { cpu: '2' } } as unknown as CatalogImage;
  it.each([
    ['no limits', undefined, 'noLimit', false],
    ['one limit only', { cpu: '1' }, 'noLimit', false],
    ['below the image minimum', { cpu: '500m', memory: '1Gi' }, 'belowMin', false],
    ['within the bounds', { cpu: '1', memory: '1Gi' }, undefined, true],
    ['over a maximum only', { cpu: '3', memory: '1Gi' }, undefined, false],
  ])('%s', (_what, limits, issue, fits) => {
    const size = limits as Record<string, string> | undefined;
    expect(templateSizeIssue(image, size)).toBe(issue);
    expect(limitsFit({ image, limits: size, left: {} })).toBe(fits);
  });
});

describe('a size known in part', () => {
  const sidecars = { cpu: 500, memory: 10 };
  const partly = { cpu: 2000, memory: NaN };

  it('takes no sidecars', () => {
    expect(withSidecars(partly, sidecars)).toEqual(partly);
    expect(withSidecars({ cpu: 2000, memory: 5 }, sidecars)).toEqual({ cpu: 2500, memory: 15 });
  });

  it('gives back to the quota only the amount that is known', () => {
    const quota = {
      limits: { cpu: '8', memory: '100' },
      used: { cpu: '5', memory: '40' },
    } as unknown as QuotaStatus;
    expect(computeQuota(quota, sidecars, partly)).toEqual({
      shares: { cpu: { limit: 8000, others: 3000 }, memory: { limit: 100, others: 40 } },
      left: { cpu: 4500, memory: 50 },
    });
  });
});

describe('overCaps', () => {
  it('reports what passes its tightest cap, and leaves the unknown to the server', () => {
    const caps = { cpu: [undefined, 2000, 1000], memory: [NaN], storage: [-5] };
    expect(overCaps({ cpu: 1000, memory: 8, storage: NaN }, caps)).toEqual([]);
    expect(overCaps({ cpu: 1001, memory: 8, storage: 1 }, caps)).toEqual([
      { kind: 'cpu', need: 1001, max: 1000 },
      { kind: 'storage', need: 1, max: 0 },
    ]);
  });
});

describe('templateSizing', () => {
  it('takes each limit, else the request', () => {
    expect(templateSizing({ requests: { cpu: '1', memory: '1Gi' }, limits: { cpu: '2' } })).toEqual(
      {
        cpu: '2',
        memory: '1Gi',
      },
    );
  });
});
