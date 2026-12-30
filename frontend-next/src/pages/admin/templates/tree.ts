export type Tree = Record<string, unknown>;

/**
 * `tree` with one nested key set, or removed when the value is undefined.
 * Every other key is carried as received. A removal takes the containers
 * it empties with it, on its own path only (an empty object elsewhere
 * may be meaningful, like `selector: {}`), so an entirely emptied tree is
 * undefined, never a persisted {}.
 */
export function setIn(
  tree: Tree | undefined,
  [key, ...rest]: string[],
  value: unknown,
): Tree | undefined {
  const next: Tree = { ...tree };
  const child = rest.length > 0 ? setIn(next[key] as Tree | undefined, rest, value) : value;
  if (child === undefined) delete next[key];
  else next[key] = child;
  return Object.keys(next).length > 0 ? next : undefined;
}
