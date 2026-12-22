import type { TemplateInput } from '@/hooks/useApi';

type Tree = Record<string, unknown>;

function setIn(tree: Tree | undefined, [key, ...rest]: string[], value: unknown): Tree | undefined {
  const next: Tree = { ...tree };
  const child = rest.length > 0 ? setIn(next[key] as Tree | undefined, rest, value) : value;
  if (child === undefined) delete next[key];
  else next[key] = child;
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * The template's homeVolume with one nested key set, or removed when the
 * value is undefined. Every other key is carried as received: the block
 * holds claim fields the form has no control for (accessModes,
 * volumeName, selector, ...). A removal takes the containers it empties
 * with it, on its own path only (an empty object elsewhere may be
 * meaningful, like `selector: {}`), so an entirely emptied block is
 * undefined, never a persisted {}.
 */
export function setHomeVolumeKey(
  homeVolume: TemplateInput['homeVolume'],
  path: string[],
  value: unknown,
): TemplateInput['homeVolume'] {
  return setIn(homeVolume as Tree | undefined, path, value);
}
