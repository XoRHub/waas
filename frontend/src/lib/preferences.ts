import type { UserPreferences } from '@/types';

type Tree = Record<string, unknown>;

const isMap = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function merge(base: Tree, before: Tree, after: Tree, nested: boolean): Tree {
  const out = { ...base };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, is] = [before[key], after[key]];
    if (same(was, is)) continue;
    if (is === undefined) delete out[key];
    else if (nested && isMap(is))
      out[key] = merge((base[key] ?? {}) as Tree, (was ?? {}) as Tree, is, false);
    else out[key] = is;
  }
  return out;
}

/**
 * Redoes on `base` what turned `before` into `after`, and nothing else: per
 * preference, and per entry of the maps (folders, connection settings, remap).
 * Two overlapping changes to the same entry are not merged: the last one wins.
 */
export const applyChange = (
  base: UserPreferences,
  before: UserPreferences,
  after: UserPreferences,
): UserPreferences => merge(base as Tree, before as Tree, after as Tree, true);
