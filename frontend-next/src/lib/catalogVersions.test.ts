import { describe, expect, it } from 'vitest';
import type { CatalogImage, DiscoveredImage } from '@/types';
import { catalogEntries, groupDiscovered } from './catalogVersions';

const row = (image: string, defaultImage?: string): DiscoveredImage => ({ image, defaultImage });

describe('groupDiscovered', () => {
  it('groups rows sharing a defaultImage, in order of first appearance', () => {
    const edge = row('ff:1.2', 'ff:1.1');
    const stable = row('ff:1.1', 'ff:1.1');
    const old = row('ff:1.0', 'ff:1.1');
    const chromium = row('chromium:126');
    const groups = groupDiscovered([edge, chromium, stable, old]);
    expect(groups).toEqual([
      { defaultRow: stable, rows: [edge, stable, old] },
      { defaultRow: chromium, rows: [chromium] },
    ]);
  });

  it('keeps rows without defaultImage as singleton groups', () => {
    const a = row('a:1');
    const b = row('b:1');
    expect(groupDiscovered([a, b])).toEqual([
      { defaultRow: a, rows: [a] },
      { defaultRow: b, rows: [b] },
    ]);
  });

  it('falls back to the first row when no row is the default image', () => {
    const first = row('x:2', 'x:missing');
    const second = row('x:1', 'x:missing');
    expect(groupDiscovered([first, second])).toEqual([
      { defaultRow: first, rows: [first, second] },
    ]);
  });
});

describe('catalogEntries', () => {
  const catalog = (name: string, rest: Partial<CatalogImage>): CatalogImage => ({
    name,
    displayName: name,
    enabled: true,
    ...rest,
  });

  it('groups per catalog, and makes a single-image catalog one entry', () => {
    const versions = [row('ff:1.1', 'ff:1.1'), row('ff:1.0', 'ff:1.1')];
    const a = catalog('a', { discovered: versions });
    const b = catalog('b', { discovered: versions });
    const single = catalog('single', { image: 'x:1' });
    const unsynced = catalog('unsynced', { registry: 'ghcr.io/acme/' });
    const entries = catalogEntries([a, b, single, unsynced]);
    expect(entries.map((e) => [e.catalog.name, e.rows.map((r) => r.image)])).toEqual([
      ['a', ['ff:1.1', 'ff:1.0']],
      ['b', ['ff:1.1', 'ff:1.0']],
      ['single', ['x:1']],
    ]);
  });
});
